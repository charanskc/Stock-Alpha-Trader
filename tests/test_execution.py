import tempfile
import unittest
from dataclasses import asdict, replace
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

from execution_service.config import Config
from execution_service.models import TradeSignal
from execution_service.store import Store
from execution_service.engine import ExecutionEngine
from execution_service.broker import BrokerError, KiteBroker
from execution_service.risk import position_size
import httpx


def signal(**changes):
    values = dict(trade_id="test-trade-001", symbol="INFY", action="BUY", confidence=0.9,
                  qty=10, stop_loss=95, target=110, reference_price=100,
                  timestamp=datetime.now(timezone.utc).isoformat(), reasoning="Test strategy")
    values.update(changes)
    return TradeSignal(**values)


class ContractTests(unittest.TestCase):
    def test_paper_default(self):
        with patch.dict("os.environ", {"EXECUTION_API_TOKEN": "x" * 32}, clear=True):
            self.assertEqual(Config.from_env().mode, "paper")

    def test_invalid_configuration(self):
        for config in (Config(), Config(mode="LIVE", token="x" * 32),
                       Config(mode="live", token="x" * 32),
                       Config(token="x" * 32, risk_per_trade=1)):
            with self.assertRaises(ValueError):
                config.validate()

    def test_signal_validation(self):
        for change in (dict(qty=0), dict(qty=True), dict(action="HOLD"),
                       dict(confidence=float("nan")), dict(stop_loss=101),
                       dict(timestamp="2026-01-01"), dict(symbol="../INFY")):
            with self.assertRaises(ValueError):
                signal(**change)

    def test_analysis_does_not_require_broker_secrets(self):
        with patch.dict("os.environ", {"TRADING_MODE": "live", "EXECUTION_API_TOKEN": "x"*32}, clear=True):
            self.assertEqual(Config.from_env(require_broker_secrets=False).mode, "live")
            with self.assertRaises(ValueError):
                Config.from_env()
        with patch.dict("os.environ", {}, clear=True):
            self.assertEqual(Config.from_env(require_broker_secrets=False, require_api_token=False).mode, "paper")

    def test_durable_idempotency_and_conflict(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "test.db"
            original = signal()
            Store(path).enqueue(original)
            restarted = Store(path)
            self.assertEqual(restarted.enqueue(original)["state"], "queued")
            self.assertEqual(len(restarted.rows("SELECT * FROM signals")), 1)
            with self.assertRaises(ValueError):
                restarted.enqueue(replace(original, qty=11))


class EngineTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.store = Store(Path(self.directory.name) / "test.db")
        self.now = datetime(2026, 10, 30, 5, 0, tzinfo=timezone.utc)
        self.config = Config(token="x" * 32)
        self.engine = ExecutionEngine(self.config, self.store, clock=lambda: self.now)
        with self.store.transaction() as connection:
            connection.execute("INSERT INTO market_data VALUES(?,?,?,?,?,?,?)", ("INFY", self.now.isoformat(), 100, 100, 100, 100, 1000))

    def trade(self, **changes):
        return signal(timestamp=self.now.isoformat(), **changes)

    def execute(self, trade):
        self.engine.submit(trade)
        return self.engine.process(trade)

    def test_paper_fill_and_restart(self):
        trade = self.trade()
        self.assertEqual(self.execute(trade)["state"], "filled")
        self.engine = ExecutionEngine(self.config, Store(self.store.path), clock=lambda: self.now)
        self.assertEqual(self.execute(trade)["state"], "filled")
        self.assertEqual(len(self.store.rows("SELECT * FROM executions")), 1)
        self.assertEqual(self.engine.status()["open_positions"], 1)

    def test_repeated_buy_and_oversell(self):
        self.execute(self.trade())
        self.assertEqual(self.execute(self.trade(trade_id="test-trade-002"))["state"], "rejected")
        self.assertEqual(self.execute(self.trade(trade_id="test-trade-003", action="SELL", qty=11))["state"], "rejected")
        self.assertEqual(self.execute(self.trade(trade_id="test-trade-004", action="SELL", qty=10))["state"], "filled")

    def test_position_sizing(self):
        self.assertEqual(position_size(10000, 0.01, 100, 95, 10000, 10000), 20)
        self.assertEqual(position_size(10000, 0.01, 100, 95, 500, 300), 3)
        with self.assertRaises(ValueError):
            position_size(10000, 0.01, 100, 100, 500, 300)

    def test_stale_future_confidence_and_holiday(self):
        for changes in (dict(timestamp="2026-10-29T05:00:00+00:00"),
                        dict(timestamp="2026-10-31T05:00:00+00:00"), dict(confidence=0.1)):
            trade = signal(**{**asdict(self.trade()), **changes})
            self.assertEqual(self.execute(trade)["state"], "rejected")
            with self.store.transaction() as connection:
                connection.execute("DELETE FROM signals")
        self.engine.config = replace(self.config, holidays=("2026-10-30",))
        self.assertEqual(self.execute(self.trade())["state"], "rejected")

    def test_uncertain_submission_never_replayed(self):
        from unittest.mock import Mock

        broker = Mock()
        broker.quotes.return_value = {"NSE:INFY": {"last_price": 100, "timestamp": self.now.isoformat()}}
        broker.funds.return_value = {"available": {"live_balance": 100000}}
        broker.holdings.return_value = []
        broker.positions.return_value = {"net": []}
        broker.place.side_effect = BrokerError("timeout", ambiguous=True)
        self.engine.config = replace(self.config, mode="live")
        self.engine.broker = broker
        trade = self.trade()
        self.assertEqual(self.execute(trade)["state"], "unknown")
        self.engine.process(trade)
        self.assertEqual(broker.place.call_count, 1)

    def test_partial_fill_accounting(self):
        trade = self.trade()
        self.engine.submit(trade)
        self.engine._claim(trade, 100)
        self.engine.apply_fill(trade.trade_id, 4, 100, "OPEN")
        self.engine.apply_fill(trade.trade_id, 10, 103, "COMPLETE")
        self.engine.apply_fill(trade.trade_id, 10, 103, "COMPLETE")
        positions = self.store.rows("SELECT * FROM positions")
        self.assertEqual(positions[0]["qty"], 10)
        self.assertEqual(positions[0]["average_price"], 103)
        self.assertEqual(len(self.store.rows("SELECT * FROM executions")), 2)

    def test_get_retry_but_not_post(self):
        requests = []

        def transport(request):
            requests.append(request.method)
            raise httpx.ReadTimeout("disconnect")

        broker = KiteBroker(replace(self.config, access_token="test"),
                            client=httpx.Client(transport=httpx.MockTransport(transport)), sleep=lambda delay: None)
        with self.assertRaises(BrokerError):
            broker.orders()
        self.assertEqual(len(requests), 3)
        broker.open_until = 0
        with self.assertRaises(BrokerError) as result:
            broker.place(self.trade(), 1, "test", 100)
        self.assertTrue(result.exception.ambiguous)
        self.assertEqual(requests.count("POST"), 1)

    def test_concurrent_duplicate_submissions(self):
        from concurrent.futures import ThreadPoolExecutor

        trade = self.trade()
        with ThreadPoolExecutor(max_workers=8) as pool:
            list(pool.map(lambda index: self.execute(trade), range(16)))
        self.assertEqual(len(self.store.rows("SELECT * FROM orders")), 1)
        self.assertEqual(len(self.store.rows("SELECT * FROM executions")), 1)

    def test_reopened_symbol_resets_protection(self):
        from datetime import timedelta

        self.execute(self.trade())
        self.execute(self.trade(trade_id="test-exit-001", action="SELL"))
        self.now += timedelta(minutes=10)
        with self.store.transaction() as connection:
            connection.execute("UPDATE market_data SET timestamp=?", (self.now.isoformat(),))
        self.execute(self.trade(trade_id="test-entry-002", stop_loss=96, target=115))
        position = self.store.rows("SELECT * FROM positions")[0]
        self.assertEqual(position["origin_id"], "test-entry-002")
        self.assertEqual(position["target"], 115)
        self.assertEqual(position["stop_loss"], 96)
        self.assertEqual(position["partial_taken"], 0)

    def test_external_concentration_and_target_drift(self):
        trade = self.trade()
        self.engine.submit(trade)
        with self.assertRaisesRegex(ValueError, "outside"):
            self.engine._claim(trade, 100, external_symbols={"INFY"})
        with self.assertRaisesRegex(ValueError, "fund one"):
            self.engine._claim(trade, 100, external_exposure=60000)
        with self.assertRaisesRegex(ValueError, "bounds"):
            self.engine._claim(trade, 111)

    def test_limits_and_loss_exits(self):
        self.engine.config = replace(self.config, max_trades_per_day=1)
        self.execute(self.trade())
        self.execute(self.trade(trade_id="test-exit-001", action="SELL"))
        from datetime import timedelta

        self.now += timedelta(minutes=10)
        with self.store.transaction() as connection:
            connection.execute("UPDATE market_data SET timestamp=?", (self.now.isoformat(),))
        result = self.execute(self.trade(trade_id="test-trade-002"))
        self.assertIn("MAX_TRADES", result["reason"])

    def test_exposure_budget(self):
        self.engine.config = replace(self.config, max_portfolio_exposure=50)
        self.assertIn("fund one", self.execute(self.trade())["reason"])

    def test_stale_and_unknown_symbol_quotes(self):
        self.assertIn("ingested", self.execute(self.trade(symbol="TCS"))["reason"])
        with self.store.transaction() as connection:
            connection.execute("UPDATE market_data SET timestamp='2020-01-01T00:00:00+00:00'")
        self.assertIn("stale", self.execute(self.trade(trade_id="test-trade-002"))["reason"])

    def test_profit_protection_and_trailing(self):
        self.execute(self.trade(stop_mode="trailing"))
        with self.store.transaction() as connection:
            connection.execute("UPDATE market_data SET open=111,high=112,low=110,close=111")
        self.engine.tick()
        position = self.store.rows("SELECT * FROM positions")[0]
        self.assertEqual(position["qty"], 5)
        self.assertEqual(position["partial_taken"], 1)
        self.engine.tick()
        self.assertEqual(self.store.rows("SELECT * FROM positions")[0]["qty"], 5)
        with self.store.transaction() as connection:
            connection.execute("UPDATE market_data SET open=104,high=105,low=103,close=104")
        self.engine.tick()
        self.assertEqual(self.store.rows("SELECT * FROM positions")[0]["qty"], 0)
        self.assertGreater(self.engine.status()["realized_pnl"], 0)

    def test_daily_loss_forces_risk_reducing_exit(self):
        self.engine.config = replace(self.config, daily_max_loss=10)
        self.execute(self.trade())
        with self.store.transaction() as connection:
            connection.execute("UPDATE market_data SET close=98,low=97")
        self.engine.tick()
        self.assertEqual(self.store.rows("SELECT * FROM positions")[0]["qty"], 0)

    def test_live_restart_tag_reconciliation(self):
        from unittest.mock import Mock

        trade = self.trade()
        self.engine.submit(trade)
        self.engine._claim(trade, 100)
        order = self.store.rows("SELECT * FROM orders")[0]
        broker = Mock()
        broker.orders.return_value = [{"order_id": "broker-1", "tag": order["tag"], "tradingsymbol": "INFY", "transaction_type": "BUY",
                                       "quantity": 10, "product": "MIS", "filled_quantity": 10, "average_price": 100, "status": "COMPLETE"}]
        broker.positions.return_value = {"net": [{"tradingsymbol": "INFY", "quantity": 10, "product": "MIS"}]}
        engine = ExecutionEngine(replace(self.config, mode="live"), self.store, broker, clock=lambda: self.now)
        engine.reconcile()
        self.assertEqual(self.store.signal(trade.trade_id)["state"], "filled")
        broker.place.assert_not_called()
        broker.positions.return_value = {"net": []}
        with self.assertRaisesRegex(ValueError, "mismatch"):
            engine.reconcile()

    def test_missing_order_stays_quarantined(self):
        from unittest.mock import Mock

        trade = self.trade()
        self.engine.submit(trade)
        self.engine._claim(trade, 100)
        broker = Mock()
        broker.orders.return_value, broker.positions.return_value = [], {"net": []}
        engine = ExecutionEngine(replace(self.config, mode="live"), self.store, broker, clock=lambda: self.now)
        engine.reconcile()
        self.assertEqual(self.store.signal(trade.trade_id)["state"], "unknown")
        self.assertFalse(engine.status()["ready"])
        broker.place.assert_not_called()


class BrokerTests(unittest.TestCase):
    def broker(self, handler):
        return KiteBroker(Config(token="x"*32, api_key="test", api_secret="secret", access_token="token"),
                          httpx.Client(transport=httpx.MockTransport(handler)), sleep=lambda delay: None)

    def test_authentication_expiry_rejection_and_circuit(self):
        broker = self.broker(lambda request: httpx.Response(403, json={"message": "Token expired"}))
        with self.assertRaises(BrokerError) as result:
            broker.orders()
        self.assertEqual(result.exception.kind, "authentication")
        self.assertEqual(broker.token, "")
        with self.assertRaises(BrokerError):
            broker.orders()
        broker = self.broker(lambda request: httpx.Response(400, json={"message": "Insufficient funds", "status": "error"}))
        with self.assertRaises(BrokerError) as result:
            broker.place(signal(), 1, "tag", 100)
        self.assertFalse(result.exception.ambiguous)
        broker = self.broker(lambda request: httpx.Response(429, json={}))
        with self.assertRaises(BrokerError):
            broker.orders()
        with self.assertRaises(BrokerError) as result:
            broker.orders()
        self.assertEqual(result.exception.kind, "circuit")

    def test_successful_broker_operations_and_no_token_leak(self):
        def response(request):
            if request.url.path == "/session/token":
                data = {"access_token": "secret-token", "user_id": "test", "user_name": "Test"}
            elif request.url.path == "/user/profile":
                data = {"user_id": "test", "user_name": "Test"}
            else:
                data = {"order_id": "broker-001"}
            return httpx.Response(200, json={"status": "success", "data": data})
        broker = self.broker(response)
        self.assertIn("kite.zerodha.com", broker.login_url())
        self.assertEqual(broker.session()["userId"], "test")
        self.assertNotIn("access_token", broker.connect("request-token"))
        self.assertEqual(broker.place(signal(), 1, "tag", 100), "broker-001")
        for operation in (lambda: broker.quotes(["NSE:INFY"]), broker.positions, broker.holdings, broker.funds,
                          lambda: broker.modify("broker-001", 99), lambda: broker.cancel("broker-001")):
            self.assertEqual(operation()["order_id"], "broker-001")
        broker.close()


if __name__ == "__main__":
    unittest.main()