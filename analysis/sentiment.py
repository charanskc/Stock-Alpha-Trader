import hashlib
import math
import re
from dataclasses import dataclass
from datetime import datetime, timezone

import httpx


SOURCE_WEIGHTS = {"company": 1.0, "earnings": 1.4, "broker": 0.7, "nse": 1.3}


@dataclass(frozen=True)
class NewsArticle:
    headline: str
    source: str
    timestamp: str
    score: float
    confidence: float

    def __post_init__(self):
        if not self.headline.strip() or len(self.headline) > 2000 or self.source not in SOURCE_WEIGHTS:
            raise ValueError("Headline and supported source required")
        if not math.isfinite(self.score) or not -1 <= self.score <= 1 or not math.isfinite(self.confidence) or not 0 <= self.confidence <= 1:
            raise ValueError("Invalid sentiment score/confidence")
        if self.published_at.tzinfo is None:
            raise ValueError("News timestamps require timezone")

    @property
    def published_at(self):
        return datetime.fromisoformat(self.timestamp.replace("Z", "+00:00"))

    @property
    def fingerprint(self):
        return hashlib.sha256(re.sub(r"[^a-z0-9]+", " ", self.headline.lower()).strip().encode()).hexdigest()


def weighted_sentiment(articles, validity_hours=24, now=None):
    if not math.isfinite(validity_hours) or validity_hours <= 0:
        raise ValueError("News validity must be positive")
    now = now or datetime.now(timezone.utc)
    unique = {}
    for article in articles:
        age = (now - article.published_at).total_seconds() / 3600
        if not 0 <= age < validity_hours:
            continue
        weight = SOURCE_WEIGHTS[article.source] * article.confidence * (1-age/validity_hours)
        previous = unique.get(article.fingerprint)
        if not previous or previous[1] < weight:
            unique[article.fingerprint] = article, weight
    denominator = sum(weight for article, weight in unique.values())
    return {"score": sum(article.score*weight for article, weight in unique.values()) / denominator if denominator else 0,
            "confidence": sum(article.confidence*weight for article, weight in unique.values()) / denominator if denominator else 0,
            "articles": len(unique), "headlines": [article.headline for article, weight in unique.values()]}


def collect_news(url, api_key="", client=None):
    if not url.startswith("https://"):
        raise ValueError("News feed must use HTTPS")
    def fetch(transport):
        response = transport.get(url, headers={"Authorization": "Bearer " + api_key} if api_key else {}, timeout=10)
        response.raise_for_status()
        rows = response.json()
        if not isinstance(rows, list) or len(rows) > 1000:
            raise ValueError("Expected at most 1000 normalized news articles")
        return [NewsArticle(**row) for row in rows]
    if client:
        return fetch(client)
    with httpx.Client(follow_redirects=False) as transport:
        return fetch(transport)


def store_news(store, articles):
    with store.transaction() as connection:
        for article in articles:
            connection.execute("INSERT OR IGNORE INTO sentiment VALUES(?,?,?,?,?,?)",
                               (article.fingerprint, article.headline, article.source,
                                article.published_at.astimezone(timezone.utc).isoformat(), article.score, article.confidence))