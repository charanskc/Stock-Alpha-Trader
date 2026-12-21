import csv
import html
import json
import math
from pathlib import Path

import numpy as np
import pandas as pd

from analysis.indicators import indicators
from execution_service.risk import position_size


def metrics(equity, trades, initial_capital):
    values = np.array([point["equity"] for point in equity], dtype=float)
    if not len(values) or initial_capital <= 0 or not np.isfinite(values).all():
        raise ValueError("Finite equity history and positive initial capital required")
    peaks = np.maximum.accumulate(np.r_[initial_capital, values])[1:]
    drawdown = (values-peaks)/peaks
    wins = [trade["pnl"] for trade in trades if trade["pnl"] > 0]
    losses = [-trade["pnl"] for trade in trades if trade["pnl"] < 0]
    series = pd.Series(values, index=pd.to_datetime([point["timestamp"] for point in equity], utc=True))
    returns = series.resample("1D").last().dropna().pct_change().dropna()
    deviation = float(returns.std(ddof=1)) if len(returns) >= 2 else 0
    sharpe = float(returns.mean()) / deviation * math.sqrt(252) if deviation > 0 else None
    years = (series.index[-1]-series.index[0]).total_seconds()/(365.25*86400)
    cagr = None
    if years > 0 and values[-1] > 0:
        exponent = math.log(values[-1]/initial_capital)/years
        cagr = math.expm1(exponent) if exponent < 700 else None
    return {"win_rate": len(wins)/len(trades) if trades else 0,
            "profit_factor": sum(wins)/sum(losses) if losses else None,
            "cagr": cagr, "max_drawdown": float(-drawdown.min()), "sharpe_ratio": sharpe,
            "expectancy": sum(trade["pnl"] for trade in trades)/len(trades) if trades else 0,
            "total_trades": len(trades), "initial_capital": initial_capital,
            "final_equity": float(values[-1]), "return": float(values[-1]/initial_capital-1)}


def replay(candles, initial_capital=100000, threshold=35, risk_fraction=0.01,
           cost_bps=10, slippage_bps=5, start=35):
    if initial_capital <= 0 or not 0 < risk_fraction <= 0.02 or not 0 <= cost_bps <= 100 or not 0 <= slippage_bps <= 100:
        raise ValueError("Invalid replay capital/risk/cost assumptions")
    frame = indicators(candles)
    if start < 35 or start >= len(frame):
        raise ValueError("Replay must have warmup and at least one test bar")
    cash, position = initial_capital, None
    trades, equity = [], []
    fee, slip = cost_bps/10000, slippage_bps/10000

    def exit_position(price, stamp, reason):
        nonlocal cash, position
        fill = price*(1-slip)
        proceeds = fill*position["qty"]*(1-fee)
        cash += proceeds
        trades.append({"entry_time": position["timestamp"], "exit_time": stamp,
                       "entry": position["entry"], "exit": fill, "qty": position["qty"],
                       "pnl": proceeds-position["entry_cost"], "reason": reason})
        position = None

    for index in range(start, len(frame)):
        previous, current = frame.iloc[index-1], frame.iloc[index]
        stamp = current.timestamp.isoformat()
        if position is None and previous.rsi < threshold and previous.atr > 0:
            entry = current.open*(1+slip)
            stop, target = previous.close-2*previous.atr, previous.close+4*previous.atr
            if 0 < stop < entry < target:
                qty = position_size(cash, risk_fraction, entry, stop, cash*0.2, cash/(1+fee))
                if qty:
                    entry_cost = entry*qty*(1+fee)
                    cash -= entry_cost
                    position = {"qty": qty, "entry": entry, "entry_cost": entry_cost,
                                "stop": stop, "target": target, "timestamp": stamp}
        if position:
            if current.open <= position["stop"]:
                exit_position(current.open, stamp, "gap_stop")
            elif current.low <= position["stop"]:
                exit_position(position["stop"], stamp, "stop")
            elif current.high >= position["target"]:
                exit_position(position["target"], stamp, "target")
            elif previous.rsi > 65:
                exit_position(current.open, stamp, "signal")
        if index == len(frame)-1 and position:
            exit_position(current.close, stamp, "end_of_replay")
        value = cash + (position["qty"]*current.close if position else 0)
        equity.append({"timestamp": stamp, "equity": float(value)})
    return {"metrics": metrics(equity, trades, initial_capital), "trades": trades, "equity": equity,
            "parameters": {"threshold": threshold, "risk_fraction": risk_fraction, "cost_bps": cost_bps,
                           "slippage_bps": slippage_bps, "fill_policy": "next-open; stop-first on ambiguous OHLC bars"}}


def walk_forward(candles, train_bars=100, test_bars=30, thresholds=(25, 35, 45), initial_capital=100000):
    frame = pd.DataFrame(candles)
    if train_bars < 36 or test_bars < 1 or len(frame) <= train_bars or not thresholds:
        raise ValueError("Insufficient walk-forward history")
    capital, folds, trades, equity = initial_capital, [], [], []
    for boundary in range(train_bars, len(frame), test_bars):
        training = frame.iloc[boundary-train_bars:boundary]
        scored = [(replay(training, threshold=threshold)["metrics"]["return"], threshold) for threshold in thresholds]
        selected = max(scored)[1]
        end = min(boundary+test_bars, len(frame))
        result = replay(frame.iloc[:end], initial_capital=capital, threshold=selected, start=boundary)
        folds.append({"train_end": str(frame.iloc[boundary-1].timestamp), "test_start": str(frame.iloc[boundary].timestamp),
                      "test_end": str(frame.iloc[end-1].timestamp), "selected_threshold": selected})
        trades.extend(result["trades"])
        equity.extend(result["equity"])
        capital = result["metrics"]["final_equity"]
    return {"metrics": metrics(equity, trades, initial_capital), "trades": trades, "equity": equity,
            "folds": folds, "parameters": {"train_bars": train_bars, "test_bars": test_bars, "thresholds": thresholds}}


def export_reports(report, destination):
    base = Path(destination)
    base.parent.mkdir(parents=True, exist_ok=True)
    with base.with_suffix(".json").open("w", encoding="utf-8") as output:
        json.dump(report, output, indent=2, allow_nan=False)
    with base.with_suffix(".csv").open("w", newline="", encoding="utf-8") as output:
        writer = csv.writer(output)
        writer.writerow(["metric", "value"])
        writer.writerows(report["metrics"].items())
    pd.DataFrame(report["trades"]).to_csv(str(base) + ".trades.csv", index=False)
    pd.DataFrame(report["equity"]).to_csv(str(base) + ".equity.csv", index=False)
    style = "body{font-family:Georgia,serif;max-width:1100px;margin:32px auto;padding:16px}a{text-decoration:none;color:#464feb}table{border-collapse:collapse}tr th,tr td{border:1px solid #e6e6e6;padding:8px}tr th{background-color:#f5f5f5}"
    content = ("<!doctype html><html lang='en'><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'>"
               "<title>Alpha Trader Backtest</title><style>" + style + "</style><h1>Alpha Trader Backtest</h1>"
               "<p>Historical simulation, not a prediction. Includes configured costs and slippage. Volume profile uses candle-level approximations.</p>"
               + pd.DataFrame(list(report["metrics"].items()), columns=["Metric", "Value"]).to_html(index=False, escape=True)
               + "<h2>Assumptions</h2><pre>" + html.escape(json.dumps(report.get("parameters", {}), indent=2)) + "</pre>"
               + "<h2>Trades</h2><div style='overflow:auto'>" + pd.DataFrame(report["trades"]).to_html(index=False, escape=True) + "</div></html>")
    base.with_suffix(".html").write_text(content, encoding="utf-8")