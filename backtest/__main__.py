import argparse
import json
import uuid
from datetime import datetime, timezone

import pandas as pd

from execution_service.store import Store
from .runner import export_reports, replay, walk_forward


def main():
    parser = argparse.ArgumentParser(description="Causal Alpha Trader OHLCV replay")
    parser.add_argument("csv")
    parser.add_argument("--output", default="reports/backtest")
    parser.add_argument("--walk-forward", action="store_true")
    parser.add_argument("--train-bars", type=int, default=100)
    parser.add_argument("--test-bars", type=int, default=30)
    parser.add_argument("--database", default="data/analysis.sqlite3")
    args = parser.parse_args()
    candles = pd.read_csv(args.csv)
    result = walk_forward(candles, args.train_bars, args.test_bars) if args.walk_forward else replay(candles)
    export_reports(result, args.output)
    with Store(args.database).transaction() as connection:
        connection.execute("INSERT INTO backtests VALUES(?,?,?,?)", (str(uuid.uuid4()), json.dumps(result["parameters"]), json.dumps(result, allow_nan=False), datetime.now(timezone.utc).isoformat()))
    print(json.dumps(result["metrics"], indent=2, allow_nan=False))


if __name__ == "__main__":
    main()