import numpy as np
import pandas as pd
from ta.momentum import RSIIndicator
from ta.trend import EMAIndicator, MACD, SMAIndicator
from ta.volatility import AverageTrueRange, BollingerBands


def validate_candles(candles):
    frame = pd.DataFrame(candles).copy()
    required = ("timestamp", "open", "high", "low", "close", "volume")
    if any(column not in frame for column in required) or len(frame) < 35:
        raise ValueError("At least 35 completed OHLCV candles required")
    if any(pd.Timestamp(value).tzinfo is None for value in frame["timestamp"]):
        raise ValueError("Candle timestamps must include timezone")
    frame["timestamp"] = pd.to_datetime(frame["timestamp"], utc=True)
    if not frame.timestamp.is_monotonic_increasing or frame.timestamp.duplicated().any():
        raise ValueError("Candles must be chronological and unique")
    for column in required[1:]:
        frame[column] = pd.to_numeric(frame[column], errors="raise")
    if not np.isfinite(frame[list(required[1:])].to_numpy()).all():
        raise ValueError("Non-finite market data")
    if ((frame.low <= 0) | (frame.volume < 0) | (frame.low > frame[["open", "close"]].min(axis=1)) |
            (frame.high < frame[["open", "close"]].max(axis=1))).any():
        raise ValueError("Invalid OHLCV range")
    return frame.reset_index(drop=True)


def volume_profile(candles, bins=20):
    frame = pd.DataFrame(candles)
    if frame.empty or not 1 <= bins <= 100:
        raise ValueError("Invalid volume profile inputs")
    prices = (frame.high + frame.low + frame.close) / 3
    volumes, edges = np.histogram(prices, bins=bins, weights=frame.volume)
    index = int(np.argmax(volumes))
    return {"poc": float((edges[index] + edges[index+1]) / 2),
            "prices": ((edges[:-1] + edges[1:]) / 2).tolist(), "volume": volumes.tolist()}


def indicators(candles):
    frame = validate_candles(candles)
    close, high, low = frame.close, frame.high, frame.low
    frame["rsi"] = RSIIndicator(close, window=14, fillna=False).rsi()
    macd = MACD(close, window_slow=26, window_fast=12, window_sign=9, fillna=False)
    frame["macd"], frame["macd_signal"], frame["macd_hist"] = macd.macd(), macd.macd_signal(), macd.macd_diff()
    frame["ema"] = EMAIndicator(close, window=20, fillna=False).ema_indicator()
    frame["sma"] = SMAIndicator(close, window=20, fillna=False).sma_indicator()
    frame["atr"] = AverageTrueRange(high, low, close, window=14, fillna=False).average_true_range()
    frame.loc[:12, "atr"] = np.nan
    typical = (high + low + close) / 3
    sessions = frame.timestamp.dt.tz_convert("Asia/Kolkata").dt.date
    frame["vwap"] = (typical * frame.volume).groupby(sessions).cumsum() / frame.volume.groupby(sessions).cumsum().replace(0, np.nan)
    bands = BollingerBands(close, window=20, window_dev=2, fillna=False)
    frame["bb_upper"], frame["bb_lower"] = bands.bollinger_hband(), bands.bollinger_lband()
    frame["volume_profile_poc"] = [volume_profile(frame.iloc[max(0, index-49):index+1])["poc"] for index in range(len(frame))]
    return frame