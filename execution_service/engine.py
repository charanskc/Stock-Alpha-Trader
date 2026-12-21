import hashlib
import json
import logging
import math
import threading
import time
from datetime import datetime, time as wall_time, timezone

from .broker import BrokerError, IST
from .models import TradeSignal
from .risk import daily_start, market_open, position_size, validate_signal


logger = logging.getLogger("execution")
ACTIVE = ("submitting", "unknown", "submitted", "partial", "cancel_pending")


class ExecutionEngine:
    def __init__(self, config, store, broker=None, clock=None):
        self.config, self.store, self.broker = config, store, broker
        self.clock = clock or (lambda: datetime.now(timezone.utc))
        self.lock = threading.RLock()
        self.last_error = None
        self.last_tick = None
        self.execution_failures = 0

    def submit(self, signal):
        return self.store.enqueue(signal)

    def quote(self, symbol):
        if self.config.mode == "live":
            key = "NSE:" + symbol
            result = self.broker.quotes([key]).get(key)
            if not result:
                raise ValueError("Invalid symbol or missing quote")
            price = float(result["last_price"])
            timestamp = result.get("timestamp")
            if not timestamp:
                raise ValueError("Broker quote missing timestamp")
            quote_time = datetime.fromisoformat(str(timestamp).replace("Z", "+00:00"))
            if quote_time.tzinfo is None:
                quote_time = quote_time.replace(tzinfo=IST)
        else:
            rows = self.store.rows("SELECT * FROM market_data WHERE symbol=? ORDER BY timestamp DESC LIMIT 1", (symbol,))
            if not rows:
                raise ValueError("Paper mode requires ingested market data")
            price = rows[0]["close"]
            quote_time = datetime.fromisoformat(rows[0]["timestamp"])
        age = (self.clock() - quote_time).total_seconds()
        if not math.isfinite(price) or price <= 0 or not -5 <= age <= self.config.quote_validity_seconds:
            raise ValueError("Invalid or stale quote")
        return price

    def _claim(self, signal, price, broker_cash=None, external_exposure=0, external_symbols=()):
        now = self.clock()
        with self.store.transaction() as connection:
            current = connection.execute("SELECT state FROM signals WHERE trade_id=?", (signal.trade_id,)).fetchone()
            if not current or current["state"] != "queued":
                return None
            validate_signal(signal, self.config, now)
            positions = [dict(row) for row in connection.execute("SELECT * FROM positions WHERE qty>0")]
            held = next((position for position in positions if position["symbol"] == signal.symbol), None)
            pending = connection.execute(
                "SELECT s.symbol,o.state FROM orders o JOIN signals s USING(trade_id) "
                "WHERE o.state IN ('submitting','unknown','submitted','partial','cancel_pending')").fetchall()
            if any(row["symbol"] == signal.symbol for row in pending):
                raise ValueError("Conflicting or unresolved order for symbol")
            if signal.action == "SELL":
                if not held or signal.qty > held["qty"]:
                    raise ValueError("SELL exceeds owned position; short selling prohibited")
                qty = signal.qty
            else:
                if any(row["state"] in ("unknown", "submitting") for row in pending):
                    raise ValueError("Uncertain broker outcome; new entries paused")
                if held:
                    raise ValueError("Repeated BUY or averaging prohibited")
                if signal.symbol in external_symbols:
                    raise ValueError("Symbol already held outside the managed strategy")
                if pending:
                    raise ValueError("Wait for outstanding entry/exit reconciliation")
                recent = connection.execute(
                    "SELECT MAX(e.created_at) AS latest FROM executions e JOIN signals s USING(trade_id) WHERE s.symbol=?",
                    (signal.symbol,)).fetchone()["latest"]
                if recent and (now - datetime.fromisoformat(recent)).total_seconds() < self.config.cooldown_seconds:
                    raise ValueError("Symbol cooldown active")
                start = daily_start(now)
                count = connection.execute("SELECT COUNT(*) FROM orders o JOIN signals s USING(trade_id) WHERE s.created_at>=?", (start,)).fetchone()[0]
                if count >= self.config.max_trades_per_day:
                    raise ValueError("MAX_TRADES_PER_DAY reached; risk-reducing SELL remains allowed")
                realized = connection.execute("SELECT COALESCE(SUM(pnl),0) FROM executions WHERE created_at>=?", (start,)).fetchone()[0]
                unrealized = sum((position["last_price"] - position["average_price"]) * position["qty"] for position in positions)
                if realized + unrealized <= -self.config.daily_max_loss:
                    raise ValueError("DAILY_MAX_LOSS reached")
                lifetime_pnl = connection.execute("SELECT COALESCE(SUM(pnl),0) FROM executions").fetchone()[0]
                equity = self.config.capital + lifetime_pnl + unrealized
                exposure = sum(max(position["average_price"], position["last_price"]) * position["qty"] for position in positions)
                available = min(equity-exposure, self.config.max_portfolio_exposure-exposure-external_exposure)
                if broker_cash is not None:
                    available = min(available, broker_cash)
                sizing_price = max(price, signal.reference_price)
                stop = max(signal.stop_loss, sizing_price - 2 * signal.atr) if signal.stop_mode == "atr" else signal.stop_loss
                if not stop < sizing_price < signal.target:
                    raise ValueError("Current entry price outside stop/target bounds")
                qty = min(signal.qty, position_size(equity, self.config.risk_per_trade, sizing_price, stop,
                                                    self.config.max_position_value, available))
                if qty < 1:
                    raise ValueError("Risk budget cannot fund one share")
                if abs(price / signal.reference_price - 1) > 0.01:
                    raise ValueError("Price moved more than 1% since analysis")
            tag = "at" + hashlib.sha256(signal.trade_id.encode()).hexdigest()[:18]
            connection.execute("INSERT INTO orders(trade_id,state,qty,tag,mode) VALUES(?,?,?,?,?)",
                               (signal.trade_id, "submitting", qty, tag, self.config.mode))
            connection.execute("UPDATE signals SET state='submitting',updated_at=? WHERE trade_id=?", (now.isoformat(), signal.trade_id))
            return qty, tag

    def process(self, signal):
        started = time.monotonic()
        with self.lock:
            row = self.store.signal(signal.trade_id)
            if row["state"] != "queued":
                return row
            try:
                price = self.quote(signal.symbol)
                cash = None
                external_exposure, external_symbols = 0, set()
                if self.config.mode == "live" and signal.action == "BUY":
                    cash = float(self.broker.funds()["available"]["live_balance"])
                    if not math.isfinite(cash) or cash < 0:
                        raise ValueError("Invalid broker available funds")
                    outside = list(self.broker.holdings()) + [item for item in self.broker.positions()["net"] if item.get("product") != "MIS"]
                    for holding in outside:
                        quantity = abs(int(holding.get("quantity", 0)))
                        if quantity:
                            value = max(float(holding["last_price"]), float(holding["average_price"])) * quantity
                            if not math.isfinite(value) or value <= 0:
                                raise ValueError("Invalid external exposure")
                            external_exposure += value
                            external_symbols.add(holding["tradingsymbol"])
                claimed = self._claim(signal, price, cash, external_exposure, external_symbols)
                if not claimed:
                    return self.store.signal(signal.trade_id)
                qty, tag = claimed
                if self.config.mode == "paper":
                    limit_crosses = signal.action == "BUY" and price <= signal.reference_price or signal.action == "SELL" and price >= signal.reference_price
                    if signal.order_type == "LIMIT" and not limit_crosses:
                        self._state(signal.trade_id, "cancelled", "Paper IOC limit not marketable")
                        return self.store.signal(signal.trade_id)
                    broker_id = "paper-" + signal.trade_id
                else:
                    broker_id = self.broker.place(signal, qty, tag, signal.reference_price)
                with self.store.transaction() as connection:
                    connection.execute("UPDATE orders SET broker_id=?,state='submitted' WHERE trade_id=?", (broker_id, signal.trade_id))
                    connection.execute("UPDATE signals SET state='submitted' WHERE trade_id=?", (signal.trade_id,))
                if self.config.mode == "paper":
                    self.apply_fill(signal.trade_id, qty, price, "COMPLETE")
            except (ValueError, BrokerError) as error:
                orders = self.store.rows("SELECT * FROM orders WHERE trade_id=?", (signal.trade_id,))
                uncertain = bool(orders) and (not isinstance(error, BrokerError) or error.ambiguous)
                self._state(signal.trade_id, "unknown" if uncertain else "rejected", str(error))
                self.execution_failures += 1
            except Exception:
                self._state(signal.trade_id, "unknown", "Unexpected failure; reconcile before operator action")
                self.execution_failures += 1
                logger.exception("execution_failure", extra={"trade_id": signal.trade_id, "symbol": signal.symbol})
            result = self.store.signal(signal.trade_id)
            logger.info("signal_processed", extra={"trade_id": signal.trade_id, "symbol": signal.symbol,
                        "action": signal.action, "reason": result["reason"] or result["state"],
                        "latency": round((time.monotonic() - started) * 1000, 2)})
            return result

    def _state(self, trade_id, state, reason=None):
        with self.store.transaction() as connection:
            connection.execute("UPDATE signals SET state=?,reason=?,updated_at=? WHERE trade_id=?",
                               (state, reason, self.clock().isoformat(), trade_id))
            connection.execute("UPDATE orders SET state=?,updated_at=? WHERE trade_id=?",
                               (state, self.clock().isoformat(), trade_id))

    def apply_fill(self, trade_id, cumulative, average_price, broker_status):
        with self.store.transaction() as connection:
            order = connection.execute("SELECT * FROM orders WHERE trade_id=?", (trade_id,)).fetchone()
            signal = TradeSignal(**json.loads(connection.execute("SELECT payload FROM signals WHERE trade_id=?", (trade_id,)).fetchone()[0]))
            if type(cumulative) is not int or not order["filled_qty"] <= cumulative <= order["qty"]:
                raise ValueError("Invalid or regressing broker fill")
            if broker_status == "COMPLETE" and cumulative != order["qty"]:
                raise ValueError("COMPLETE broker order has incomplete quantity")
            delta = cumulative - order["filled_qty"]
            if delta:
                if not math.isfinite(average_price) or average_price <= 0:
                    raise ValueError("Invalid fill price")
                price = (average_price * cumulative - order["average_price"] * order["filled_qty"]) / delta
                if not math.isfinite(price) or price <= 0:
                    raise ValueError("Invalid incremental fill price")
                position = connection.execute("SELECT * FROM positions WHERE symbol=?", (signal.symbol,)).fetchone()
                pnl = 0.0
                if signal.action == "BUY":
                    previous_qty = position["qty"] if position else 0
                    previous_value = previous_qty * position["average_price"] if position else 0
                    new_qty = previous_qty + delta
                    entry = (previous_value + price * delta) / new_qty
                    stop = max(signal.stop_loss, entry - 2 * signal.atr) if signal.stop_mode == "atr" else signal.stop_loss
                    connection.execute(
                        "INSERT INTO positions(symbol,qty,average_price,last_price,stop_loss,target,high_water,stop_mode,stop_distance,origin_id) "
                        "VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(symbol) DO UPDATE SET qty=excluded.qty,average_price=excluded.average_price,"
                        "last_price=excluded.last_price,stop_loss=excluded.stop_loss,target=excluded.target,"
                        "high_water=CASE WHEN positions.qty=0 THEN excluded.high_water ELSE MAX(positions.high_water,excluded.high_water) END,"
                        "partial_taken=CASE WHEN positions.qty=0 THEN 0 ELSE positions.partial_taken END,"
                        "stop_mode=excluded.stop_mode,stop_distance=excluded.stop_distance,origin_id=excluded.origin_id",
                        (signal.symbol, new_qty, entry, price, stop, signal.target, price, signal.stop_mode, max(0.01, entry-stop), trade_id))
                else:
                    if not position or position["qty"] < delta:
                        raise ValueError("Broker fill exceeds managed position")
                    pnl = (price - position["average_price"]) * delta
                    connection.execute("UPDATE positions SET qty=qty-?,last_price=?,partial_taken=1 WHERE symbol=?", (delta, price, signal.symbol))
                connection.execute("INSERT INTO executions(trade_id,cumulative_qty,qty,price,pnl,created_at) VALUES(?,?,?,?,?,?)",
                                   (trade_id, cumulative, delta, price, pnl, self.clock().isoformat()))
            state = {"COMPLETE": "filled", "REJECTED": "rejected", "CANCELLED": "cancelled"}.get(broker_status, "partial" if cumulative else "submitted")
            connection.execute("UPDATE orders SET filled_qty=?,average_price=?,state=?,updated_at=? WHERE trade_id=?",
                               (cumulative, average_price, state, self.clock().isoformat(), trade_id))
            connection.execute("UPDATE signals SET state=?,updated_at=? WHERE trade_id=?", (state, self.clock().isoformat(), trade_id))

    def reconcile(self):
        if self.config.mode != "live":
            return
        outstanding = self.store.rows("SELECT * FROM orders WHERE state IN ('submitting','unknown','submitted','partial','cancel_pending')")
        if outstanding:
            broker_orders = self.broker.orders()
            for order in outstanding:
                matches = [item for item in broker_orders if item.get("order_id") == order["broker_id"] or item.get("tag") == order["tag"]]
                if len(matches) != 1:
                    self._state(order["trade_id"], "unknown", "Order absent or ambiguous in broker order book; never resubmit")
                    continue
                match = matches[0]
                signal = TradeSignal(**json.loads(self.store.signal(order["trade_id"])["payload"]))
                if (match.get("tradingsymbol") != signal.symbol or match.get("transaction_type") != signal.action
                        or int(match.get("quantity", -1)) != order["qty"] or match.get("product") != "MIS"):
                    raise ValueError("Broker order identity mismatch")
                with self.store.transaction() as connection:
                    connection.execute("UPDATE orders SET broker_id=? WHERE trade_id=?", (str(match["order_id"]), order["trade_id"]))
                self.apply_fill(order["trade_id"], int(match["filled_quantity"]), float(match["average_price"]), match["status"])
        actual = {item["tradingsymbol"]: int(item["quantity"]) for item in self.broker.positions()["net"] if item.get("product") == "MIS" and item["quantity"]}
        expected = {item["symbol"]: item["qty"] for item in self.store.rows("SELECT * FROM positions WHERE qty>0")}
        if actual != expected:
            raise ValueError("Broker/local position mismatch; manual reconciliation required; trading paused")

    def monitor(self):
        if not market_open(self.clock(), self.config.holidays):
            return
        positions = self.store.rows("SELECT * FROM positions WHERE qty>0")
        prices = {position["symbol"]: self.quote(position["symbol"]) for position in positions}
        realized_today = self.store.rows("SELECT COALESCE(SUM(pnl),0) AS pnl FROM executions WHERE created_at>=?", (daily_start(self.clock()),))[0]["pnl"]
        daily_loss = realized_today + sum((prices[position["symbol"]]-position["average_price"])*position["qty"] for position in positions) <= -self.config.daily_max_loss
        for position in positions:
            price = prices[position["symbol"]]
            high_water = max(price, position["high_water"])
            stop = position["stop_loss"]
            if high_water >= position["average_price"] + position["stop_distance"]:
                stop = max(stop, position["average_price"])
            if position["stop_mode"] == "trailing" or position["partial_taken"]:
                stop = max(stop, high_water - position["stop_distance"])
            with self.store.transaction() as connection:
                connection.execute("UPDATE positions SET last_price=?,high_water=?,stop_loss=? WHERE symbol=?",
                                   (price, high_water, stop, position["symbol"]))
            closing = self.clock().astimezone(IST).time().replace(tzinfo=None) >= wall_time(15, 10)
            reason = "close" if closing else "daily-loss" if daily_loss else "stop" if price <= stop else "target" if price >= position["target"] and not position["partial_taken"] else None
            if not reason:
                continue
            pending = self.store.rows("SELECT o.*,s.action FROM orders o JOIN signals s USING(trade_id) WHERE s.symbol=? AND o.state IN ('submitting','unknown','submitted','partial','cancel_pending')", (position["symbol"],))
            if pending:
                for order in pending:
                    if self.config.mode == "live" and order["action"] == "BUY" and order["state"] in ("submitted", "partial"):
                        self._state(order["trade_id"], "cancel_pending", "Protection requires cancelling unfilled entry remainder")
                        self.broker.cancel(order["broker_id"])
                continue
            qty = position["qty"]
            if reason == "target" and not position["partial_taken"] and qty > 1:
                qty = max(1, qty // 2)
            identifier = hashlib.sha256(f"{position['origin_id']}:{reason}:{position['qty']}".encode()).hexdigest()
            previous = self.store.signal(identifier)
            if previous:
                if previous["state"] in ("rejected", "cancelled", "unknown"):
                    raise ValueError("Protective exit unresolved or rejected; immediate operator action required")
                continue
            exit_signal = TradeSignal(trade_id=identifier, symbol=position["symbol"], action="SELL", confidence=1,
                                      qty=qty, stop_loss=0, target=0, timestamp=self.clock().isoformat(),
                                      reasoning="Execution protection: " + reason, reference_price=price, order_type="MARKET")
            self.submit(exit_signal)

    def tick(self):
        with self.lock:
            try:
                self.reconcile()
                self.monitor()
                for row in self.store.rows("SELECT * FROM signals WHERE state='queued' ORDER BY created_at LIMIT 100"):
                    self.process(TradeSignal(**json.loads(row["payload"])))
                self.last_error = None
                self.last_tick = self.clock().isoformat()
            except Exception as error:
                self.last_error = str(error)[:300]
                logger.error("worker_degraded", extra={"reason": self.last_error})

    def status(self):
        positions = self.store.rows("SELECT * FROM positions WHERE qty>0")
        executions = self.store.rows("SELECT e.*,s.action FROM executions e JOIN signals s USING(trade_id)")
        exits = [item for item in executions if item["action"] == "SELL"]
        realized = sum(item["pnl"] for item in executions)
        unrealized = sum((item["last_price"]-item["average_price"])*item["qty"] for item in positions)
        unresolved = self.store.rows("SELECT trade_id,state FROM orders WHERE state IN ('submitting','unknown')")
        recent = self.last_tick is not None and (self.clock()-datetime.fromisoformat(self.last_tick)).total_seconds() < 30
        return {"mode": self.config.mode, "ready": not self.last_error and not unresolved and recent,
                "last_error": self.last_error, "last_tick": self.last_tick, "open_positions": len(positions),
                "positions": positions, "realized_pnl": realized, "unrealized_pnl": unrealized,
                "win_rate": sum(item["pnl"] > 0 for item in exits)/len(exits) if exits else 0,
                "unresolved_orders": unresolved, "execution_failures": self.execution_failures,
                "api_errors": self.broker.api_errors if self.broker else 0}