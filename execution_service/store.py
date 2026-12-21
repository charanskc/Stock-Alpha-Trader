import sqlite3
from contextlib import closing, contextmanager
from pathlib import Path

from .models import TradeSignal


SCHEMA = """
CREATE TABLE IF NOT EXISTS signals (
 trade_id TEXT PRIMARY KEY, payload TEXT NOT NULL, symbol TEXT NOT NULL,
 action TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'queued', reason TEXT,
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS signals_state ON signals(state, created_at);
CREATE INDEX IF NOT EXISTS signals_symbol ON signals(symbol, created_at);
CREATE TABLE IF NOT EXISTS orders (
 trade_id TEXT PRIMARY KEY REFERENCES signals(trade_id), broker_id TEXT UNIQUE,
 state TEXT NOT NULL, qty INTEGER NOT NULL, filled_qty INTEGER NOT NULL DEFAULT 0,
 average_price REAL NOT NULL DEFAULT 0, tag TEXT NOT NULL UNIQUE,
 mode TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS positions (
 symbol TEXT PRIMARY KEY, qty INTEGER NOT NULL, average_price REAL NOT NULL,
 last_price REAL NOT NULL, stop_loss REAL NOT NULL, target REAL NOT NULL,
 high_water REAL NOT NULL, partial_taken INTEGER NOT NULL DEFAULT 0,
 stop_mode TEXT NOT NULL, stop_distance REAL NOT NULL, origin_id TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS executions (
 id INTEGER PRIMARY KEY, trade_id TEXT NOT NULL REFERENCES orders(trade_id),
 cumulative_qty INTEGER NOT NULL, qty INTEGER NOT NULL, price REAL NOT NULL,
 pnl REAL NOT NULL, created_at TEXT NOT NULL, UNIQUE(trade_id, cumulative_qty)
);
CREATE INDEX IF NOT EXISTS executions_date ON executions(created_at);
CREATE TABLE IF NOT EXISTS sentiment (
 fingerprint TEXT PRIMARY KEY, headline TEXT NOT NULL, source TEXT NOT NULL,
 timestamp TEXT NOT NULL, score REAL NOT NULL, confidence REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS sentiment_time ON sentiment(timestamp);
CREATE TABLE IF NOT EXISTS backtests (
 id TEXT PRIMARY KEY, parameters TEXT NOT NULL, report TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS market_data (
 symbol TEXT NOT NULL, timestamp TEXT NOT NULL, open REAL NOT NULL, high REAL NOT NULL,
 low REAL NOT NULL, close REAL NOT NULL, volume REAL NOT NULL,
 PRIMARY KEY(symbol, timestamp)
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
"""


class Store:
    def __init__(self, path):
        self.path = str(path)
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        with closing(self.connect()) as connection:
            connection.executescript(SCHEMA)

    def connect(self):
        connection = sqlite3.connect(self.path, timeout=15)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys=ON")
        connection.execute("PRAGMA journal_mode=WAL")
        connection.execute("PRAGMA synchronous=FULL")
        return connection

    @contextmanager
    def transaction(self):
        connection = self.connect()
        try:
            connection.execute("BEGIN IMMEDIATE")
            yield connection
            connection.commit()
        except BaseException:
            connection.rollback()
            raise
        finally:
            connection.close()

    def enqueue(self, signal: TradeSignal):
        with self.transaction() as connection:
            previous = connection.execute("SELECT * FROM signals WHERE trade_id=?", (signal.trade_id,)).fetchone()
            if previous:
                if previous["payload"] != signal.payload():
                    raise ValueError("trade_id already belongs to a different payload")
                return dict(previous)
            connection.execute(
                "INSERT INTO signals(trade_id,payload,symbol,action,created_at) VALUES(?,?,?,?,?)",
                (signal.trade_id, signal.payload(), signal.symbol, signal.action, signal.timestamp),
            )
        return self.signal(signal.trade_id)

    def signal(self, trade_id):
        with closing(self.connect()) as connection:
            row = connection.execute("SELECT * FROM signals WHERE trade_id=?", (trade_id,)).fetchone()
            return dict(row) if row else None

    def rows(self, query, parameters=()):
        with closing(self.connect()) as connection:
            return [dict(row) for row in connection.execute(query, parameters)]