# Architecture

## Boundaries

```mermaid
flowchart LR
    F[Existing React UI] --> A[Existing Express AI analysis]
    N[Normalized company / earnings / broker / NSE news] --> P[Optional Python analysis]
    C[Completed historical candles] --> P
    A -->|Authenticated REST TradeSignal| Q[(Execution SQLite durable queue)]
    P -->|Authenticated REST TradeSignal| Q
    Q --> E[Single execution worker]
    E --> R[Independent final risk validation]
    R --> M{Explicit execution mode}
    M -->|Default paper| S[Paper fills and ledger]
    M -->|Explicit live| K[Zerodha adapter on stable egress host]
    K --> Z[Zerodha / exchange]
    E --> D[(Orders / positions / executions)]
    D -->|Read-only ledger projection| G[(Existing PostgreSQL reporting)]
    G --> A
    E --> O[JSON logs / health / status / Prometheus]
    C --> B[Replay and walk-forward backtests]
```

The TypeScript module named `zerodha-client` remains an import compatibility facade. It contains no broker credentials or broker HTTP calls. It delegates to `execution-client`, which sends signals and requests account/market-data views from execution. Neither the TypeScript engine nor Python analysis can place a broker order directly.

The original Claude momentum scan, database/UI routes and capital/risk settings remain available. Python analysis is a separate, optional strategy runner with actual causal OHLCV indicators, scored patterns and weighted news. It does not silently replace the existing momentum strategy. Select one signal producer per strategy/account to avoid contradictory advice. The final execution gates remain authoritative regardless of producer.

## Folder Structure

```text
analysis/                  Independent indicators, patterns, news and strategy CLI
backtest/                  Historical replay, walk-forward and export CLI
execution_service/
  config.py                Environment validation, paper default
  models.py                Validated TradeSignal contract
  store.py                 SQLite WAL schema and atomic transactions
  broker.py                Only direct Zerodha integration
  risk.py                  Market calendar and risk-based sizing
  engine.py                Claims, reconciliation, fills, stops and monitoring
  api.py                   Authenticated REST and single-worker ownership
  __main__.py              Service startup
tests/                     Python unit/integration/chaos tests
artifacts/api-server/      Existing analysis API and reporting projection
artifacts/trading-ai/      Existing UI, with execution-mode indicator
lib/api-spec/              OpenAPI source and client generator
lib/db/                    Existing PostgreSQL schema, preserved
deploy/                    Nginx and Linux/systemd configuration
docs/                      Architecture, operations, risks and change inventory
```

## Signal Contract

```json
{
  "trade_id": "548c56dd-299a-4b72-a19a-532d00f8ab09",
  "symbol": "INFY",
  "action": "BUY",
  "confidence": 0.89,
  "qty": 10,
  "stop_loss": 1490,
  "target": 1540,
  "timestamp": "2026-10-30T05:00:00+00:00",
  "reasoning": "Positive earnings and bullish engulfing",
  "reference_price": 1500,
  "order_type": "LIMIT",
  "stop_mode": "atr",
  "atr": 5
}
```

The first nine requested business fields are preserved. `trade_id` supplies durable idempotency; `reference_price` lets execution reject drift. Optional `order_type`, `stop_mode`, and `atr` control deterministic execution. `qty` is a requested ceiling, not an instruction to bypass sizing. SELL cannot exceed the managed long position. NSE equity/MIS long-only trading is intentionally retained; shorting, derivatives and automated holdings liquidation are not enabled.

The AI itself outputs only `action`, `confidence`, and `reasoning` (plus symbol in the existing multi-symbol scanner). Trusted analysis code supplies sizing/stop metadata. Unknown actions, NaN, missing fields, quantities in AI output, repeated/conflicting decisions, stale signals and invalid timestamps fail validation.

## Durable Execution

```mermaid
stateDiagram-v2
    [*] --> queued: persist unique trade_id and payload
    queued --> rejected: final validation fails
    queued --> submitting: commit risk reservation and tag
    submitting --> submitted: broker acknowledgement
    submitting --> unknown: timeout / crash / malformed response
    unknown --> submitted: unique broker tag match
    unknown --> filled: matched confirmed fill
    submitted --> partial: cumulative fill increases
    partial --> partial: additional confirmed fills
    submitted --> filled: full fill
    partial --> filled: full fill
    submitted --> cancelled: broker confirms cancellation
    submitted --> rejected: broker confirms rejection
```

`cancel_pending` is also persisted when a protective exit requires cancellation of the unfilled entry remainder. Its status is reconciled from the broker before another exit is allowed.

SQLite primary keys and `BEGIN IMMEDIATE` make duplicate publication/claim atomic. A file lock restricts each database to one worker process. A submission claim and deterministic broker tag are committed **before** the broker call. No mutation is automatically retried. A restart reloads managed positions and reconciles broker orders by ID/tag before processing queued signals. Missing or ambiguous broker results stay `unknown`; absence from an order book is not proof that an order was never accepted. Unknown exposure blocks new entries. Broker/local MIS position mismatch pauses automated trading.

There is deliberately no promise of distributed exactly-once exchange execution. Kite does not supply an atomic transaction spanning the local database and exchange. The design prioritizes avoiding a second submission, even when that means no automatic recovery of an uncertain order. Never run two different execution databases against the same strategy/account, clone an active volume, or clear a deduplication record to retry.

## Risk And Fills

Quantity is capped by all of account risk divided by stop distance, requested quantity, maximum position value, available cash, and portfolio exposure. Live entries also account conservatively for other holdings/non-MIS exposure and disallow re-entering those symbols. Analysis UI capital is not permission to increase execution limits. Configure `ACCOUNT_CAPITAL` and the executor's environment independently.

The executor refuses averaging down, conflicting open orders, stale/future data, entry after 15:00 IST, configured holidays, cooldown violations and invalid confidence. Daily entry limits/counts and realized P&L survive restart. Limits do not prevent risk-reducing SELLs. Intraday protection targets 15:10 IST exits, but this is not a guaranteed exchange square-off time.

Fixed stops use the supplied stop; ATR stops use the tighter of the supplied stop and two ATRs. Trailing stops track the high-water mark. At one initial risk unit of profit the stop moves to break-even. The first target books half when quantity permits; the rest trails. Daily-loss breaches request risk-reducing exits. Closed symbols reset all stop/target/origin/partial-profit state on a new entry.

Order acceptance is not a fill. Only confirmed cumulative fills update positions, cash/P&L and executions. Cumulative quantity and average price are converted into incremental fills, protected by `(trade_id, cumulative_qty)` uniqueness. Cancelled/rejected orders may still have partial fills, which remain owned positions.

Paper mode uses supplied current prices only. Market fills use the observed price; marketable limits fill there and nonmarketable limits cancel under a simple simulated IOC policy. It has no realistic depth/queue/latency/fee model. Backtests separately expose explicit fees and slippage assumptions. Do not compare idealized paper returns with actual post-tax brokerage returns.

## Data Ownership

Execution SQLite owns `signals`, `orders`, `positions`, `executions`, `market_data` and mode metadata. The shared store schema also supplies `sentiment` and `backtests` for the separate analysis database. Symbol/time, state/time, execution/time and sentiment/time indexes support reads. Primary/unique keys prevent duplicate signals, broker IDs, cumulative fills, headlines, backtests and candles.

Existing PostgreSQL tables are not destructively migrated. Its `trades` table is a reporting projection of the execution ledger, synchronized with a transaction advisory lock; it is not an order-sending queue. A service-only protective exit is also projected, so UI reports need not depend on the analysis host being online at exit time. Historical broker IDs remain historical; they are not adopted or resent automatically.

## Analysis And Backtesting

Indicators use `ta` plus pandas/numpy: RSI(14), MACD(12/26/9), EMA/SMA(20), Wilder ATR(14), session-reset IST VWAP, Bollinger Bands(20,2), and a trailing 50-candle typical-price volume-profile approximation. Warmup remains missing, never future-filled. True tick volume-at-price cannot be reconstructed from OHLCV; the profile is explicitly an approximation. Input candles must be completed, timezone-aware, unique and chronological. Timestamps mean the candle's availability/completion time.

Hammer, Doji, Morning/Evening Star and bullish/bearish engulfing return bounded confidence and deterministic per-symbol/candle/pattern IDs. Shapes are heuristics, not calibrated probabilities. Trend and body/wick checks are explicit. The pipeline publishes at most one action per evaluated symbol/candle; the execution queue remains the final duplicate guard.

News collection consumes an HTTPS **normalized JSON** feed or local JSON, not fabricated provider access. Providers supply scored articles from `company`, `earnings`, `broker`, and `nse`. Weights combine source reliability, confidence and linear age decay. Canonical headline fingerprints collapse syndication; future and expired items are ignored. `NEWS_VALIDITY_HOURS` controls expiry. A zero score with zero articles is neutral/missing evidence, not proof of positive news. Provider licensing, NLP scoring quality, entity attribution and feed availability must be validated independently.

The historical reference strategy is explicitly RSI/ATR, not a reconstruction of past Claude decisions. Replay uses previous-bar indicators and next-open entries; ambiguous bars take the stop first, gap stops use the worse opening price, and fees/slippage are charged. Walk-forward thresholds are selected only from the training window. Reports include win rate, profit factor, CAGR, max drawdown, Sharpe and expectancy; mathematically undefined metrics are JSON null. Sharpe uses daily observations/252 annualization and may be undefined for short intraday samples.

## REST Surface

Only `/health` is public. All other endpoints require `Authorization: Bearer ...`; live calls also require `X-Trading-Mode: live`. A missing mode header means paper, preventing accidental live use by legacy clients.

| Endpoint | Purpose |
| --- | --- |
| `GET /health` | Process/database liveness, not broker readiness |
| `GET /status` | Mode, worker freshness, degraded reason, positions, P&L, errors, unresolved IDs |
| `GET /metrics` | Prometheus-compatible gauges |
| `POST /signals` | Persist queue item; HTTP 202 is not execution confirmation |
| `GET /signals/{trade_id}` | Durable signal and cumulative order status |
| `GET /ledger?after=...` | Lexically paginated, 200-order reporting projection |
| `GET/POST/DELETE /session` | Account state, OAuth token exchange, guarded disconnect |
| `GET /login-url` | Live-only broker login URL |
| `GET /quotes?i=NSE:INFY` | Execution-provided market-data gateway |
| `GET /positions`, `/holdings`, `/funds` | Read-only account views |
| `POST /market-data` | Authenticated paper-only normalized OHLCV batches |
| `POST /orders/{trade_id}/cancel` | Cancel a known acknowledged open order |
| `POST /orders/{trade_id}/modify` | Modify a known limit without increasing accepted price risk |