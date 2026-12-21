# Alpha Trader

[![Trading safety](https://github.com/charanskc/Stock-Alpha-Trader/actions/workflows/safety.yml/badge.svg)](https://github.com/charanskc/Stock-Alpha-Trader/actions/workflows/safety.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

An automated intraday trading system for Indian equities (NSE) with an AI analysis layer, an independent execution service and a real-time dashboard. It connects to Zerodha's Kite Connect API, but **defaults to paper trading** and never places a real order unless live mode is explicitly configured on both sides.

The focus of this project is **engineering a trading system that fails safely**: durable order state, crash recovery, independent risk checks and an honest backtester. It is not a promise of profit. See [Backtest results](#backtest-results).

![Dashboard](docs/images/dashboard.png)

## Contents

- [Features](#features)
- [Screenshots](#screenshots)
- [Architecture](#architecture)
- [Safety design](#safety-design)
- [Test results](#test-results)
- [Backtest results](#backtest-results)
- [Run it locally (free)](#run-it-locally-free)
- [Project structure](#project-structure)
- [Limits](#limits)
- [License](#license)

## Features

- **Paper trading by default.** Runs end to end without a broker account, an AI key or any paid service.
- **Independent execution service** (Python, FastAPI, SQLite) that alone may contact the broker. The UI, API and AI can only *propose* trades.
- **Durable, idempotent order pipeline.** Every signal has a unique ID; crashes and restarts never resend an order.
- **Layered risk controls:** position sizing from account risk, daily loss limit, exposure caps, stale-data rejection, end-of-day exits and a kill switch.
- **Technical analysis:** RSI, MACD, EMA/SMA, ATR, VWAP, Bollinger Bands, candlestick patterns and weighted news sentiment.
- **Walk-forward backtester** with fees, slippage and pessimistic fill rules.
- **Dashboard** (React, Vite, Tailwind) for portfolio, trades, AI reasoning, watchlist and risk settings.
- **Optional AI analysis** with Anthropic Claude. Without a key, a deterministic strategy is used.
- **CI** on every push: Python tests on Linux and Windows, TypeScript typecheck, tests and build.

## Screenshots

| Dashboard | Settings and risk limits |
| --- | --- |
| ![Dashboard](docs/images/dashboard.png) | ![Settings](docs/images/settings.png) |
| **AI reasoning log** | **Trade history** |
| ![AI Brain](docs/images/ai-brain.png) | ![Trade history](docs/images/trade-history.png) |

The AI log shows a safety behavior: the engine was started outside market hours and **shut itself down** ("Session ended. Reason: Market closed") instead of trading.

## Architecture

```mermaid
flowchart LR
    UI[React dashboard] --> API[Node/Express API]
    API --> PG[(PostgreSQL<br/>reporting)]
    API -->|AI analysis, optional| AI[Claude]
    PY[Python analysis<br/>indicators, patterns, news] -->|TradeSignal| EX
    API -->|Authenticated REST<br/>TradeSignal| EX[Execution service<br/>Python, FastAPI]
    EX --> Q[(SQLite durable queue<br/>and ledger)]
    EX --> RISK[Final risk validation]
    RISK -->|Paper, default| PAPER[Simulated fills]
    RISK -->|Live, explicit| KITE[Zerodha Kite Connect]
    Q -->|Read-only projection| PG
```

| Component | Stack | Role |
| --- | --- | --- |
| [`artifacts/trading-ai`](artifacts/trading-ai) | React, Vite, Tailwind, TanStack Query | Dashboard UI |
| [`artifacts/api-server`](artifacts/api-server) | Node 24, Express 5, Drizzle ORM | AI analysis, reporting and settings API |
| [`execution_service`](execution_service) | Python 3.12, FastAPI, SQLite (WAL) | The only component that can place orders |
| [`analysis`](analysis) | pandas, numpy, `ta` | Indicators, candlestick patterns, news sentiment |
| [`backtest`](backtest) | pandas | Replay and walk-forward backtests |
| [`lib/api-spec`](lib/api-spec) | OpenAPI, Orval | Generates the typed client and Zod schemas |

More detail: [Architecture](docs/ARCHITECTURE.md), [Operations](docs/OPERATIONS.md), [Risk register](docs/RISK_REGISTER.md).

## Safety design

Trading software can lose real money in seconds, so most of this project is about what happens when things go wrong.

**Separation of powers**
- Only the execution service holds broker credentials. The dashboard, API and AI cannot place orders directly.
- The AI outputs only an action, a confidence and its reasoning. Quantity, stops and sizing come from deterministic code, and malformed or conflicting AI output is rejected.
- Live trading must be selected explicitly on both the analysis API and the execution service, and live API requests need a separate control token. Anything missing means paper.

**No duplicate orders**
- Every signal carries a unique `trade_id`. Database constraints make duplicate submissions impossible, even under concurrency.
- The intent to submit is saved **before** calling the broker. Order placement is never retried automatically.
- If the result of a submission is unknown (timeout, crash), the order is **quarantined**, not resent. After a restart, orders are reconciled with the broker by ID and tag before anything new runs.

**Risk limits enforced at execution time**
- Position size is the smallest of: account risk divided by stop distance, max position value, available cash and portfolio exposure.
- Daily loss limit, max trades per day, cooldowns and minimum confidence.
- Rejects stale or future-dated prices and signals, new entries after 15:00 IST and market holidays.
- No averaging down, no short selling and no derivatives.
- Trailing stops, break-even moves and partial profit booking. Breaching the daily loss limit triggers risk-reducing exits.

**Honest accounting**
- An accepted order is not treated as filled. Only confirmed fills update positions and P&L, including partial fills.
- Dashboard P&L comes from the trade ledger, not from the account balance.

## Test results

All suites pass locally and in CI.

| Suite | Tests | Result |
| --- | --- | --- |
| Python: execution, risk, API, analysis, backtest | 44 | Pass, **92% coverage** of core modules |
| TypeScript: API safety rules and execution client | 51 | Pass |
| TypeScript typecheck (all workspace packages) | – | Pass |

Selected scenarios covered by the tests:
- Concurrent duplicate submissions create one order.
- An uncertain submission is never replayed; a missing order stays quarantined.
- Restart recovery reconciles live orders by tag.
- Partial fills are accounted correctly; overselling is refused.
- The daily loss limit forces risk-reducing exits.
- Stale quotes, unknown symbols, future timestamps and holidays are rejected.
- A timed-out order publication is not blindly retried.

Run them yourself:

```sh
python -m coverage run -m unittest discover -s tests -v
python -m coverage report
pnpm run typecheck
pnpm --filter @workspace/api-server test
```

## Backtest results

The reference strategy (RSI and ATR, long only) was tested with a **walk-forward** method: settings are chosen on the previous 250 trading days, then tested on the next 60 unseen days, repeatedly. Costs are 0.10% per trade plus 0.05% slippage. Data is daily candles from Yahoo Finance, 22 Dec 2022 to 18 Dec 2026, starting capital ₹1,00,000.

![Backtest results](docs/images/backtest-results.png)

| Stock | Strategy return | Buy and hold | Max drawdown | Trades | Win rate |
| --- | ---: | ---: | ---: | ---: | ---: |
| INFY | −6.2% | −27.8% | 8.2% | 17 | 29% |
| TCS | −5.0% | −22.9% | 5.0% | 19 | 26% |
| RELIANCE | −2.3% | +3.9% | 5.6% | 18 | 39% |
| HDFCBANK | −1.7% | +8.1% | 5.0% | 27 | 48% |
| ICICIBANK | +6.4% | +81.7% | 3.0% | 30 | 50% |

**What this shows:**
- **The strategy has no profitable edge.** It lost money on 4 of 5 stocks and trailed buy and hold in rising markets.
- **The risk controls work.** Drawdowns stayed between 3% and 8%, so it lost far less than holding the stocks that fell 23–28%.

These results are why the system defaults to paper trading. A strategy should beat a simple benchmark after costs before real money is involved. The backtester exists to say "no" cheaply.

The backtest uses the daily reference strategy, not the intraday AI strategy. The table and chart are produced by [`tools/backtest_study.py`](tools/backtest_study.py). It downloads the candles, runs the walk-forward backtest for each stock, then writes `summary.json` and redraws the chart from those results. Yahoo data is revised over time, so a fresh download can differ slightly.

```sh
pip install matplotlib
python tools/backtest_study.py --data-dir reports/study
```

To backtest your own data, export candles as CSV with columns `timestamp,open,high,low,close,volume` (timezone-aware timestamps), then run:

```sh
python -m backtest INFY.csv --walk-forward --train-bars 250 --test-bars 60 --output reports/infy
```

## Run it locally (free)

Needs only [Docker](https://www.docker.com/). No broker account, AI key or paid service.

```sh
git clone https://github.com/charanskc/Stock-Alpha-Trader.git
cd Stock-Alpha-Trader
cp .env.example .env
```

In `.env`, set `EXECUTION_API_TOKEN` and `CONTROL_API_TOKEN` to random strings of at least 32 characters, and set a `POSTGRES_PASSWORD`. Leave `TRADING_MODE=paper`. Then:

```sh
docker compose --profile full up -d database
docker compose --profile full --profile setup run --rm schema
docker compose --profile full up --build -d
```

Open <http://localhost:8080>. The banner should read **PAPER TRADING**.

To run only the Python execution service without Docker, see [Local Execution](docs/OPERATIONS.md#local-execution). Paper mode needs market data to be supplied; it never invents prices.

## Project structure

```text
analysis/            Indicators, candlestick patterns, news sentiment, strategy CLI
backtest/            Replay and walk-forward backtester
execution_service/   Order execution: config, models, store, broker, risk, engine, API
tests/               Python unit, integration and failure-scenario tests
artifacts/
  api-server/        Node/Express API with AI analysis and reporting
  trading-ai/        React dashboard
lib/                 OpenAPI spec, generated client and schemas, database schema
deploy/              systemd and Nginx configuration
docs/                Architecture, operations, risk register, change log
```

## Limits

- **Not financial advice.** This is an engineering project. Trading carries a high risk of loss.
- Paper fills are simplified: no order-book depth, queue position or latency.
- A home machine, Docker container or Cloudflare Worker does not provide the fixed public IP that Zerodha requires for order placement.
- Software stops cannot guarantee an exit during a broker or network outage.
- Do not enable live mode before completing the [live acceptance checklist](docs/OPERATIONS.md#live-acceptance-checklist).

## License

[MIT](LICENSE) © 2026 Vayigandla Sai Charan
