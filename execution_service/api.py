import hmac
import json
import logging
import math
import os
import re
import threading
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.responses import PlainTextResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from .broker import BrokerError, KiteBroker
from .config import Config, load_environment
from .engine import ExecutionEngine
from .models import TradeSignal
from .risk import daily_start
from .store import Store


class JsonFormatter(logging.Formatter):
    def format(self, record):
        return json.dumps({"timestamp": datetime.now(timezone.utc).isoformat(), "level": record.levelname,
                           "event": record.getMessage(), **{key: getattr(record, key, None) for key in
                           ("trade_id", "symbol", "action", "reason", "latency")}})


class ProcessLock:
    def __init__(self, path):
        self.path = path
        self.file = None

    def __enter__(self):
        self.file = open(self.path, "a+b")
        self.file.write(b"0")
        self.file.flush()
        self.file.seek(0)
        try:
            if os.name == "nt":
                import msvcrt

                msvcrt.locking(self.file.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl

                fcntl.flock(self.file.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            self.file.close()
            raise RuntimeError("Another execution worker owns this database") from None
        return self

    def __exit__(self, *args):
        self.file.close()


def create_app(config=None, engine=None, run_worker=True):
    if config is None:
        load_environment()
        config = Config.from_env()
    config.validate()
    store = engine.store if engine else Store(config.database)
    with store.transaction() as connection:
        previous = connection.execute("SELECT value FROM settings WHERE key='mode'").fetchone()
        if previous and previous[0] != config.mode:
            raise ValueError("Never reuse the same database for paper and live modes")
        connection.execute("INSERT OR IGNORE INTO settings VALUES('mode',?)", (config.mode,))
    engine = engine or ExecutionEngine(config, store, KiteBroker(config) if config.mode == "live" else None)

    @asynccontextmanager
    async def lifespan(app):
        stop = threading.Event()

        def worker():
            while not stop.is_set():
                engine.tick()
                stop.wait(2)

        with ProcessLock(str(store.path) + ".lock"):
            thread = threading.Thread(target=worker, name="execution-worker", daemon=False)
            if run_worker:
                thread.start()
            try:
                yield
            finally:
                stop.set()
                if run_worker:
                    thread.join()
                if engine.broker:
                    engine.broker.close()

    app = FastAPI(title="Alpha Trader Execution", version="1.0.0", lifespan=lifespan,
                  docs_url=None, redoc_url=None, openapi_url=None)
    app.state.engine = engine
    bearer = HTTPBearer(auto_error=False)

    def authorize(request: Request, credentials: HTTPAuthorizationCredentials | None = Depends(bearer)):
        if not credentials or not hmac.compare_digest(credentials.credentials, config.token):
            raise HTTPException(401, "Invalid execution credentials")
        if request.headers.get("X-Trading-Mode", "paper") != config.mode:
            raise HTTPException(409, "Explicit matching X-Trading-Mode header required")

    secured = [Depends(authorize)]

    @app.exception_handler(BrokerError)
    async def broker_error(request, error):
        from fastapi.responses import JSONResponse

        return JSONResponse(status_code=503, content={"error": error.kind, "detail": "Broker unavailable; inspect execution status"})

    @app.exception_handler(ValueError)
    async def invalid_input(request, error):
        from fastapi.responses import JSONResponse

        return JSONResponse(status_code=422, content={"detail": str(error)[:300]})

    @app.get("/health")
    def health():
        store.rows("SELECT 1")
        return {"status": "alive", "mode": config.mode}

    @app.get("/status", dependencies=secured)
    def status():
        return engine.status()

    @app.get("/metrics", dependencies=secured, response_class=PlainTextResponse)
    def metrics():
        status = engine.status()
        names = ("open_positions", "realized_pnl", "unrealized_pnl", "win_rate", "execution_failures", "api_errors", "ready")
        return "".join(f"# TYPE alpha_trader_{name} gauge\nalpha_trader_{name} {float(status[name])}\n" for name in names)

    @app.post("/signals", dependencies=secured, status_code=202)
    async def publish(request: Request):
        if len(await request.body()) > 16384:
            raise HTTPException(413, "Signal too large")
        try:
            signal = TradeSignal(**await request.json())
        except (TypeError, KeyError) as error:
            raise HTTPException(422, "Invalid TradeSignal fields") from error
        return engine.submit(signal)

    @app.get("/signals/{trade_id}", dependencies=secured)
    def signal_status(trade_id: str):
        result = store.signal(trade_id)
        if not result:
            raise HTTPException(404, "Unknown trade ID")
        orders = store.rows("SELECT * FROM orders WHERE trade_id=?", (trade_id,))
        return {**result, "order": orders[0] if orders else None}

    @app.get("/ledger", dependencies=secured)
    def ledger(after: str = ""):
        return store.rows("SELECT s.trade_id,s.payload,o.state,o.qty,o.filled_qty,o.average_price,o.updated_at,"
                          "COALESCE((SELECT SUM(e.pnl) FROM executions e WHERE e.trade_id=o.trade_id),0) AS pnl "
                          "FROM orders o JOIN signals s USING(trade_id) WHERE s.trade_id>? ORDER BY s.trade_id LIMIT 200", (after,))

    @app.get("/session", dependencies=secured)
    def session():
        with engine.lock:
            if config.mode == "paper":
                return {"isConnected": True, "apiConfigured": True, "userId": "paper", "userName": "Paper Account", "expiresAt": None, "mode": "paper"}
            return engine.broker.session()

    @app.get("/login-url", dependencies=secured)
    def login_url():
        if config.mode != "live":
            raise HTTPException(409, "Paper mode does not authenticate with Zerodha")
        return {"url": engine.broker.login_url()}

    @app.post("/session", dependencies=secured)
    async def connect(request: Request):
        if config.mode != "live":
            return session()
        body = await request.json()
        token = body.get("requestToken")
        if not isinstance(token, str) or not 1 <= len(token) <= 512:
            raise HTTPException(422, "requestToken required")
        with engine.lock:
            return engine.broker.connect(token)

    @app.delete("/session", dependencies=secured)
    def disconnect():
        with engine.lock:
            if config.mode == "live":
                if store.rows("SELECT * FROM positions WHERE qty>0") or store.rows("SELECT * FROM orders WHERE state IN ('submitting','unknown','submitted','partial','cancel_pending')"):
                    raise HTTPException(409, "Cannot disconnect while managed exposure or unresolved orders exist")
                engine.broker.token, engine.broker.user = "", None
        return {"isConnected": config.mode == "paper"}

    @app.get("/positions", dependencies=secured)
    def positions():
        with engine.lock:
            if config.mode == "live":
                return engine.broker.positions()
            rows = store.rows("SELECT * FROM positions")
            result = []
            for position in rows:
                realized = store.rows("SELECT COALESCE(SUM(e.pnl),0) AS pnl FROM executions e JOIN signals s USING(trade_id) WHERE s.symbol=? AND e.created_at>=?",
                                      (position["symbol"], daily_start(engine.clock())))[0]["pnl"]
                result.append({"tradingsymbol": position["symbol"], "quantity": position["qty"],
                               "average_price": position["average_price"], "last_price": position["last_price"],
                               "pnl": realized + (position["last_price"]-position["average_price"])*position["qty"],
                               "day_change": 0, "day_change_percentage": 0, "product": "MIS"})
            return {"net": result, "day": result}

    @app.get("/holdings", dependencies=secured)
    def holdings():
        with engine.lock:
            return engine.broker.holdings() if config.mode == "live" else []

    @app.get("/funds", dependencies=secured)
    def funds():
        with engine.lock:
            if config.mode == "live":
                return engine.broker.funds()
            status = engine.status()
            exposure = sum(item["qty"] * item["average_price"] for item in status["positions"])
            return {"net": config.capital + status["realized_pnl"] + status["unrealized_pnl"],
                    "available": {"live_balance": max(0, config.capital + status["realized_pnl"] - exposure)}}

    @app.get("/quotes", dependencies=secured)
    def quotes(request: Request):
        symbols = request.query_params.getlist("i")
        if not 1 <= len(symbols) <= 50 or any(not item.startswith("NSE:") for item in symbols):
            raise HTTPException(422, "Provide 1 to 50 NSE symbols")
        with engine.lock:
            if config.mode == "live":
                return engine.broker.quotes(symbols)
            result = {}
            for key in symbols:
                symbol = key.removeprefix("NSE:")
                rows = store.rows("SELECT * FROM market_data WHERE symbol=? ORDER BY timestamp DESC LIMIT 1", (symbol,))
                if rows:
                    candle = rows[0]
                    price = engine.quote(symbol)
                    result[key] = {"instrument_token": 0, "last_price": price, "net_change": price-candle["open"],
                                   "change": (price/candle["open"]-1)*100,
                                   "ohlc": {name: candle[name] for name in ("open", "high", "low", "close")}, "volume": candle["volume"]}
            return result

    @app.post("/market-data", dependencies=secured, status_code=201)
    async def ingest(request: Request):
        if config.mode != "paper":
            raise HTTPException(409, "Live execution only trusts broker quotes")
        if len(await request.body()) > 1048576:
            raise HTTPException(413, "Market data batch too large")
        rows = await request.json()
        if not isinstance(rows, list) or not 1 <= len(rows) <= 1000:
            raise HTTPException(422, "Expected 1 to 1000 candles")
        with store.transaction() as connection:
            for row in rows:
                if not re.fullmatch(r"[A-Z0-9&-]{1,30}", row.get("symbol", "")):
                    raise ValueError("Invalid market data symbol")
                stamp = datetime.fromisoformat(row["timestamp"].replace("Z", "+00:00"))
                if stamp.tzinfo is None or stamp > engine.clock():
                    raise ValueError("Timezone required; future candles prohibited")
                values = [float(row[key]) for key in ("open", "high", "low", "close", "volume")]
                opening, high, low, close, volume = values
                if any(not math.isfinite(value) for value in values) or not 0 < low <= min(opening, close) <= max(opening, close) <= high or volume < 0:
                    raise ValueError("Invalid OHLCV candle")
                connection.execute("INSERT OR IGNORE INTO market_data VALUES(?,?,?,?,?,?,?)",
                                   (row["symbol"], stamp.astimezone(timezone.utc).isoformat(), *values))
        return {"accepted": len(rows)}

    @app.post("/orders/{trade_id}/cancel", dependencies=secured)
    def cancel(trade_id: str):
        with engine.lock:
            rows = store.rows("SELECT * FROM orders WHERE trade_id=?", (trade_id,))
            if not rows or rows[0]["state"] not in ("submitted", "partial"):
                raise HTTPException(409, "Only acknowledged open orders may be cancelled")
            if config.mode == "live":
                return engine.broker.cancel(rows[0]["broker_id"])
            engine._state(trade_id, "cancelled", "Operator cancelled")
            return {"trade_id": trade_id}

    @app.post("/orders/{trade_id}/modify", dependencies=secured)
    async def modify(trade_id: str, request: Request):
        body = await request.json()
        price = float(body.get("price", 0))
        with engine.lock:
            rows = store.rows("SELECT o.*,s.payload FROM orders o JOIN signals s USING(trade_id) WHERE trade_id=?", (trade_id,))
            if not rows or rows[0]["state"] not in ("submitted", "partial"):
                raise HTTPException(409, "Only acknowledged open limit orders may be modified")
            original = TradeSignal(**json.loads(rows[0]["payload"]))
            if original.order_type != "LIMIT" or not math.isfinite(price) or price <= 0:
                raise ValueError("Invalid limit price")
            if original.action == "BUY" and price > original.reference_price or original.action == "SELL" and price < original.reference_price:
                raise ValueError("Modification cannot increase accepted price risk")
            if config.mode == "live":
                return engine.broker.modify(rows[0]["broker_id"], price)
            return {"trade_id": trade_id}

    return app