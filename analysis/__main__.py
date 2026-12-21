import argparse
import json
import os
from dataclasses import asdict

import httpx
import pandas as pd

from execution_service.config import Config, load_environment
from execution_service.store import Store
from .pipeline import analyze, decide_with_ai
from .sentiment import NewsArticle, collect_news, store_news


def main():
    parser = argparse.ArgumentParser(description="Analyze completed candles without contacting Zerodha")
    parser.add_argument("--candles", required=True)
    parser.add_argument("--symbol", required=True)
    parser.add_argument("--news")
    parser.add_argument("--ai", action="store_true")
    parser.add_argument("--publish", action="store_true")
    args = parser.parse_args()
    load_environment()
    config = Config.from_env(require_broker_secrets=False, require_api_token=args.publish)
    articles = []
    if args.news:
        with open(args.news, encoding="utf-8") as source:
            articles = [NewsArticle(**row) for row in json.load(source)]
    elif os.getenv("NEWS_FEED_URL"):
        articles = collect_news(os.environ["NEWS_FEED_URL"], os.getenv("NEWS_API_KEY", ""))
    store = Store(os.getenv("ANALYSIS_DATABASE", "data/analysis.sqlite3"))
    store_news(store, articles)
    decide = None
    if args.ai:
        key = os.environ.get("ANTHROPIC_API_KEY")
        if not key:
            raise ValueError("ANTHROPIC_API_KEY required for --ai")
        decide = lambda context: decide_with_ai(context, key, os.getenv("AI_MODEL", "claude-sonnet-4-6"))
    url = os.getenv("EXECUTION_SERVICE_URL", "http://127.0.0.1:8787").rstrip("/")
    from urllib.parse import urlparse

    parsed = urlparse(url)
    if parsed.scheme != "https" and parsed.hostname not in ("127.0.0.1", "localhost", "::1"):
        raise ValueError("Remote execution requires HTTPS")
    headers = {"Authorization": "Bearer " + config.token, "X-Trading-Mode": config.mode}
    with httpx.Client(headers=headers, timeout=15, follow_redirects=False) as client:
        held = 0
        if args.publish:
            response = client.get(url + "/positions")
            response.raise_for_status()
            held = next((position["quantity"] for position in response.json()["net"] if position["tradingsymbol"] == args.symbol), 0)
        trade, context = analyze(args.symbol, pd.read_csv(args.candles), articles, config, decide, held)
        print(json.dumps({"signal": asdict(trade) if trade else None, "context": context}, default=str, allow_nan=False))
        if args.publish and trade:
            response = client.post(url + "/signals", json=asdict(trade))
            response.raise_for_status()
            print(json.dumps(response.json()))


if __name__ == "__main__":
    main()