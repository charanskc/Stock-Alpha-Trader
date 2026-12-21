import unittest
from dataclasses import replace
from datetime import datetime, timedelta, timezone

import httpx
import numpy as np
import pandas as pd

from analysis.indicators import indicators, volume_profile
from analysis.patterns import detect_patterns
from analysis.pipeline import analyze, decide_with_ai
from analysis.sentiment import NewsArticle, collect_news, weighted_sentiment
from execution_service.config import Config


def candles(count=80):
    timestamps = pd.date_range("2026-10-28T04:00:00Z", periods=count, freq="5min")
    close = 100 + np.arange(count)*0.1 + np.sin(np.arange(count))
    return pd.DataFrame({"timestamp": timestamps, "open": close-0.1, "high": close+1,
                         "low": close-1, "close": close, "volume": np.arange(count)+100})


class IndicatorTests(unittest.TestCase):
    def test_prefix_invariance(self):
        full = indicators(candles())
        prefix = indicators(candles().iloc[:50])
        pd.testing.assert_frame_equal(full.iloc[:50], prefix)

    def test_numerical_values(self):
        data = candles(40)
        data["open"] = data["close"] = 100.0
        data["high"], data["low"] = 101.0, 99.0
        result = indicators(data).iloc[-1]
        for key in ("ema", "sma", "vwap", "bb_upper", "bb_lower"):
            self.assertAlmostEqual(result[key], 100)
        self.assertAlmostEqual(result.atr, 2)
        self.assertAlmostEqual(result.macd, 0)
        self.assertAlmostEqual(sum(volume_profile(data)["volume"]), data.volume.sum())

    def test_invalid_inputs(self):
        for frame in (candles(10), candles().iloc[::-1], pd.concat([candles(), candles().iloc[-1:]])):
            with self.assertRaises(ValueError):
                indicators(frame)
        for value in (float("nan"), float("inf"), -1):
            data = candles()
            data.loc[10, "close"] = value
            with self.assertRaises(ValueError):
                indicators(data)

    def test_pattern_determinism(self):
        data = [dict(open=105, close=100, high=106, low=99, timestamp="2026-10-30T05:00:00Z"),
                dict(open=99, close=107, high=108, low=98, timestamp="2026-10-30T05:05:00Z")]
        result = detect_patterns(data, "INFY")
        self.assertEqual(result[0]["pattern"], "Bullish Engulfing")
        self.assertEqual(result, detect_patterns(data, "INFY"))
        self.assertTrue(all(0 <= item["confidence"] <= 1 for item in result))

    def test_all_requested_patterns(self):
        def candle(opening, close, high=None, low=None):
            return {"open": opening, "close": close, "high": high if high is not None else max(opening, close)+0.1,
                    "low": low if low is not None else min(opening, close)-0.1, "timestamp": "2026-10-30T05:00:00Z"}
        cases = [([candle(100, 100, 102, 98)], "Doji"),
                 ([candle(110, 108), candle(106, 104), candle(103, 101), candle(99, 100, 100.2, 95)], "Hammer"),
                 ([candle(110, 100), candle(99, 100), candle(100, 108)], "Morning Star"),
                 ([candle(100, 110), candle(111, 110), candle(110, 102)], "Evening Star"),
                 ([candle(100, 105), candle(106, 99)], "Bearish Engulfing")]
        for data, expected in cases:
            self.assertIn(expected, [item["pattern"] for item in detect_patterns(data)])
        self.assertEqual(detect_patterns([]), [])
        self.assertEqual(detect_patterns([candle(100, 100, 100, 100)]), [])

    def test_pipeline_hold_and_malformed_ai(self):
        trade, context = analyze("INFY", candles(), [], Config(), decide=lambda context: {"action": "HOLD", "confidence": 1, "reasoning": "Wait"})
        self.assertIsNone(trade)
        trade, context = analyze("INFY", candles(), [], Config())
        self.assertIsNone(trade)
        import json

        for decision in ({"action": "BUY", "confidence": 0.9, "reasoning": "Buy", "qty": 100},
                         {"action": "BUY", "confidence": 2, "reasoning": "Buy"}):
            client = httpx.Client(transport=httpx.MockTransport(lambda request: httpx.Response(200, json={"content": [{"type": "text", "text": json.dumps(decision)}]})))
            with self.assertRaises(ValueError):
                decide_with_ai({}, "mock-key", client=client)


class SentimentTests(unittest.TestCase):
    def test_weighting_duplicates_and_expiry(self):
        now = datetime.now(timezone.utc)
        articles = [NewsArticle("Record earnings!", "earnings", now.isoformat(), 1, 0.9),
                    NewsArticle("Record earnings", "company", now.isoformat(), 1, 0.6),
                    NewsArticle("Broker warning", "broker", now.isoformat(), -1, 0.5),
                    NewsArticle("Old loss", "nse", (now-timedelta(hours=48)).isoformat(), -1, 1)]
        result = weighted_sentiment(articles, now=now)
        self.assertEqual(result["articles"], 2)
        self.assertGreater(result["score"], 0)
        self.assertEqual(weighted_sentiment([], now=now)["score"], 0)
        self.assertEqual(weighted_sentiment([replace(articles[0], timestamp=(now+timedelta(hours=1)).isoformat())], now=now)["articles"], 0)

    def test_validation(self):
        for changes in (dict(source="unknown"), dict(score=2), dict(confidence=float("nan")), dict(timestamp="2026-01-01")):
            with self.assertRaises(ValueError):
                NewsArticle(**{**dict(headline="News", source="nse", timestamp=datetime.now(timezone.utc).isoformat(), score=1, confidence=1), **changes})

    def test_mock_news_and_ai(self):
        article = dict(headline="NSE earnings", source="nse", timestamp=datetime.now(timezone.utc).isoformat(), score=0.8, confidence=0.9)
        client = httpx.Client(transport=httpx.MockTransport(lambda request: httpx.Response(200, json=[article])))
        self.assertEqual(len(collect_news("https://feed.example", client=client)), 1)
        with self.assertRaises(ValueError):
            collect_news("http://feed.example", client=client)
        decision = {"action": "BUY", "confidence": 0.9, "reasoning": "Bullish confirmation"}
        import json

        client = httpx.Client(transport=httpx.MockTransport(lambda request: httpx.Response(200, json={"content": [{"type": "text", "text": json.dumps(decision)}]})))
        self.assertEqual(decide_with_ai({}, "mock-key", client=client), decision)
        trade, context = analyze("INFY", candles(), [], Config(), decide=lambda context: decision)
        self.assertEqual(trade.action, "BUY")
        self.assertGreater(trade.qty, 0)
        self.assertIn("rsi", context["indicators"])


if __name__ == "__main__":
    unittest.main()