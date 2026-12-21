import json
import tempfile
import unittest
from pathlib import Path

import numpy as np
import pandas as pd

from backtest.runner import export_reports, metrics, replay, walk_forward
from test_analysis import candles


class BacktestTests(unittest.TestCase):
    def test_metrics_and_exports(self):
        equity = [{"timestamp": f"2026-01-{day:02d}T10:00:00Z", "equity": value} for day, value in enumerate([100, 110, 99, 120], 1)]
        result = metrics(equity, [{"pnl": 20}, {"pnl": -10}], 100)
        self.assertEqual(result["win_rate"], 0.5)
        self.assertEqual(result["profit_factor"], 2)
        self.assertAlmostEqual(result["max_drawdown"], 0.1)
        self.assertEqual(result["expectancy"], 5)
        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory) / "report"
            export_reports({"metrics": result, "trades": [{"pnl": 20}], "equity": equity}, base)
            self.assertEqual(json.loads(base.with_suffix(".json").read_text())["metrics"]["win_rate"], 0.5)
            self.assertIn("Alpha Trader", base.with_suffix(".html").read_text())
            self.assertTrue(base.with_suffix(".csv").exists())

    def test_replay_next_bar_fills_and_costs(self):
        data = candles(80)
        result = replay(data, threshold=100)
        self.assertGreater(result["metrics"]["total_trades"], 0)
        first = result["trades"][0]
        self.assertEqual(first["entry_time"], data.iloc[35].timestamp.isoformat())
        self.assertAlmostEqual(first["entry"], data.iloc[35].open*1.0005)
        self.assertTrue(np.isfinite([point["equity"] for point in result["equity"]]).all())

    def test_walk_forward_never_trains_on_test(self):
        data = candles(110)
        result = walk_forward(data, train_bars=50, test_bars=20, thresholds=(35, 60))
        for fold in result["folds"]:
            self.assertLess(pd.Timestamp(fold["train_end"]), pd.Timestamp(fold["test_start"]))
        changed = data.copy()
        changed.loc[90:, "close"] += 100
        changed.loc[90:, "high"] += 101
        self.assertEqual(result["folds"][0]["selected_threshold"], walk_forward(changed, 50, 20, (35, 60))["folds"][0]["selected_threshold"])

    def test_invalid_assumptions(self):
        for options in (dict(initial_capital=0), dict(risk_fraction=0.9), dict(start=1)):
            with self.assertRaises(ValueError):
                replay(candles(), **options)
        with self.assertRaises(ValueError):
            walk_forward(candles(), train_bars=10)


if __name__ == "__main__":
    unittest.main()