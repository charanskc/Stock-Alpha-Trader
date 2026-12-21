import tempfile
import unittest
from dataclasses import asdict, replace
from datetime import datetime, timezone
from pathlib import Path

from fastapi.testclient import TestClient

from execution_service.api import create_app
from execution_service.config import Config
from execution_service.engine import ExecutionEngine
from execution_service.store import Store
from test_execution import signal


class ApiTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.config = Config(token="x" * 32, database=str(Path(self.directory.name) / "test.db"))
        self.store = Store(self.config.database)
        self.now = datetime(2026, 10, 30, 5, 0, tzinfo=timezone.utc)
        self.engine = ExecutionEngine(self.config, self.store, clock=lambda: self.now)
        self.client = TestClient(create_app(self.config, self.engine, run_worker=False))
        self.auth = {"Authorization": "Bearer " + self.config.token}

    def test_authentication(self):
        self.assertEqual(self.client.get("/health").status_code, 200)
        self.assertEqual(self.client.get("/status").status_code, 401)
        self.assertEqual(self.client.get("/status", headers=self.auth).status_code, 200)

    def test_ingest_publish_and_poll(self):
        candle = {"symbol": "INFY", "timestamp": self.now.isoformat(), "open": 100, "high": 102, "low": 98, "close": 100, "volume": 1000}
        self.assertEqual(self.client.post("/market-data", json=[candle], headers=self.auth).status_code, 201)
        payload = asdict(signal(timestamp=self.now.isoformat()))
        self.assertEqual(self.client.post("/signals", json=payload, headers=self.auth).status_code, 202)
        self.engine.tick()
        result = self.client.get("/signals/" + payload["trade_id"], headers=self.auth).json()
        self.assertEqual(result["state"], "filled")
        self.assertEqual(result["order"]["filled_qty"], 10)
        self.assertEqual(self.client.get("/session", headers=self.auth).json()["mode"], "paper")
        self.assertIn("alpha_trader_open_positions 1.0", self.client.get("/metrics", headers=self.auth).text)
        self.assertEqual(self.client.get("/positions", headers=self.auth).json()["net"][0]["quantity"], 10)
        self.assertEqual(self.client.get("/funds", headers=self.auth).json()["available"]["live_balance"], 99000)
        self.assertEqual(self.client.get("/quotes?i=NSE:INFY", headers=self.auth).json()["NSE:INFY"]["last_price"], 100)
        self.assertEqual(self.client.post("/signals", json={**payload, "qty": 11}, headers=self.auth).status_code, 422)

    def test_invalid_signal_and_future_data(self):
        self.assertEqual(self.client.post("/signals", json={"action": "BUY"}, headers=self.auth).status_code, 422)
        candle = {"symbol": "INFY", "timestamp": "2099-01-01T00:00:00Z", "open": 100, "high": 100, "low": 100, "close": 100, "volume": 1}
        self.assertEqual(self.client.post("/market-data", json=[candle], headers=self.auth).status_code, 422)

    def test_mode_check_ledger_unknown_and_operator_guards(self):
        self.assertEqual(self.client.get("/session", headers={**self.auth, "X-Trading-Mode": "live"}).status_code, 409)
        self.assertEqual(self.client.get("/signals/unknown", headers=self.auth).status_code, 404)
        self.assertEqual(self.client.get("/login-url", headers=self.auth).status_code, 409)
        self.assertEqual(self.client.get("/holdings", headers=self.auth).json(), [])
        self.assertEqual(self.client.get("/ledger", headers=self.auth).json(), [])
        self.assertEqual(self.client.post("/orders/unknown/cancel", headers=self.auth).status_code, 409)
        self.assertEqual(self.client.post("/orders/unknown/modify", json={"price": 99}, headers=self.auth).status_code, 409)
        self.assertTrue(self.client.post("/session", json={}, headers=self.auth).json()["isConnected"])
        self.assertTrue(self.client.delete("/session", headers=self.auth).json()["isConnected"])

    def test_live_endpoints(self):
        from unittest.mock import Mock
        from execution_service.broker import BrokerError

        config = replace(self.config, mode="live", database=str(Path(self.directory.name) / "live.db"), api_key="key", api_secret="secret", holidays=("2026-01-26",))
        broker = Mock()
        broker.session.return_value = {"isConnected": True, "mode": "live"}
        broker.connect.return_value = broker.session.return_value
        broker.modify.return_value = {"order_id": "broker-1"}
        broker.cancel.return_value = {"order_id": "broker-1"}
        broker.login_url.return_value = "https://kite.zerodha.com/connect/login"
        broker.positions.return_value = {"net": []}
        broker.holdings.return_value, broker.funds.return_value = [], {"net": 10000}
        broker.quotes.return_value = {"NSE:INFY": {"last_price": 100}}
        engine = ExecutionEngine(config, Store(config.database), broker, clock=lambda: self.now)
        client = TestClient(create_app(config, engine, run_worker=False))
        auth = {**self.auth, "X-Trading-Mode": "live"}
        self.assertEqual(client.get("/login-url", headers=auth).status_code, 200)
        self.assertEqual(client.get("/session", headers=auth).status_code, 200)
        self.assertEqual(client.post("/session", json={"requestToken": "request"}, headers=auth).status_code, 200)
        self.assertEqual(client.post("/session", json={}, headers=auth).status_code, 422)
        for path in ("/positions", "/holdings", "/funds", "/quotes?i=NSE:INFY"):
            self.assertEqual(client.get(path, headers=auth).status_code, 200)
        self.assertEqual(client.post("/market-data", json=[], headers=auth).status_code, 409)
        trade = signal(timestamp=self.now.isoformat())
        engine.submit(trade)
        engine._claim(trade, 100)
        with engine.store.transaction() as connection:
            connection.execute("UPDATE orders SET state='submitted',broker_id='broker-1'")
        self.assertEqual(client.delete("/session", headers=auth).status_code, 409)
        self.assertEqual(client.post(f"/orders/{trade.trade_id}/modify", json={"price": 101}, headers=auth).status_code, 422)
        self.assertEqual(client.post(f"/orders/{trade.trade_id}/modify", json={"price": 99}, headers=auth).status_code, 200)
        self.assertEqual(client.post(f"/orders/{trade.trade_id}/cancel", headers=auth).status_code, 200)
        broker.positions.side_effect = BrokerError("offline")
        self.assertEqual(client.get("/positions", headers=auth).status_code, 503)
        engine._state(trade.trade_id, "cancelled")
        self.assertEqual(client.delete("/session", headers=auth).status_code, 200)

    def test_lifespan_and_process_lock(self):
        from execution_service.api import ProcessLock

        with TestClient(create_app(self.config, self.engine, run_worker=True)) as client:
            self.assertEqual(client.get("/health").status_code, 200)
            with self.assertRaises(RuntimeError):
                with ProcessLock(self.config.database + ".lock"):
                    pass

    def test_reject_mode_reuse(self):
        with self.assertRaisesRegex(ValueError, "same database"):
            create_app(replace(self.config, mode="live", api_key="key", api_secret="secret", holidays=("2026-01-26",)))


if __name__ == "__main__":
    unittest.main()