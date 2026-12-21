# File-By-File Change Inventory

Changes preserve the existing application and reporting schema while removing broker access from analysis. New modules are executable code, not pseudocode. Generated outputs were regenerated from OpenAPI/Orval configuration. Build artifacts, local smoke databases, dependency installs and local report screenshots are ignored and are not source changes.

## Existing Files Modified

| File | Modification / Rationale |
| --- | --- |
| `.gitignore` | Excludes env secrets, Python caches/environments, SQLite state and generated reports |
| `artifacts/api-server/package.json` | Portable dev command and root `.env` loading on Node startup |
| `artifacts/api-server/src/app.ts` | Startup execution config validation, live bearer access gate and restricted live CORS; starts reporting projection rather than broker watcher |
| `artifacts/api-server/src/lib/logger.ts` | Structured JSON by default; pretty logs only by explicit opt-in |
| `artifacts/api-server/src/lib/mis-reconciliation.ts` | Removes competing broker exits; paginated execution-ledger projection under PostgreSQL transaction advisory lock |
| `artifacts/api-server/src/lib/trading-engine.ts` | Publishes persisted UUID signals rather than broker orders; strict AI JSON; owned SELL sizing; uncertain publication state; start/scan/stop guards; no false auto-exit fill claims |
| `artifacts/api-server/src/lib/zerodha-client.ts` | Compatibility re-export plus existing watchlist; removes all direct Kite requests and secrets |
| `artifacts/api-server/src/routes/capital.ts` | Positive finite capital validation and selected-record update |
| `artifacts/api-server/src/routes/performance.ts` | Realized exits, not zero-P&L entries, determine win rate |
| `artifacts/api-server/src/routes/portfolio.ts` | Async remote session/account access, actual position day P&L aggregation and ledger-based total P&L (realized sells plus unrealized), replacing an account-value-versus-allocation comparison that reported false profits |
| `artifacts/api-server/src/routes/risk-settings.ts` | Fixes undefined take-profit variable, validates ranges/integers and returns both previously omitted settings |
| `artifacts/api-server/src/routes/trades.ts` | Bounds pagination and rejects partial/invalid numeric IDs |
| `artifacts/api-server/src/routes/trading.ts` | Rejects invalid start bodies/nonpositive capital instead of silently falling back |
| `artifacts/api-server/src/routes/watchlist.ts` | Remote market data; removes unlabeled random-price fallback |
| `artifacts/api-server/src/routes/zerodha.ts` | Async execution OAuth/session facade and explicit mode response; no local broker credential check |
| `artifacts/trading-ai/src/components/layout/AppLayout.tsx` | Authoritative PAPER/LIVE/UNAVAILABLE status indicator in the established layout |
| `artifacts/trading-ai/src/pages/settings.tsx` | Adds take-profit and daily-trade fields to the existing handwritten risk type |
| `artifacts/trading-ai/vite.config.ts` | Local `/api` proxy with configurable target |
| `cloudflare-worker/kite-proxy.js` | Retires unauthenticated broker forwarding and false static-IP promise; returns HTTP 410 |
| `lib/api-client-react/src/generated/api.schemas.ts` | Regenerated risk contract, additional trade states and broker mode |
| `lib/api-client-react/src/generated/api.ts` | Regenerated React Query v5-compatible hooks and risk endpoints |
| `lib/api-spec/openapi.yaml` | Source contract for risk settings, pending/unknown trade states and paper/live account mode |
| `lib/api-spec/orval.config.ts` | Explicit React Query v5 generation so caller options do not require an explicit query key |
| `lib/api-zod/src/generated/api.ts` | Regenerated request/response validators from the corrected API |
| `lib/api-zod/src/generated/types/index.ts` | Exports regenerated/new contract types |
| `lib/api-zod/src/generated/types/tradeStatus.ts` | Pending-fill and unknown trade states |
| `lib/api-zod/src/generated/types/zerodhaStatus.ts` | Optional mode field |
| `lib/integrations-anthropic-ai/src/client.ts` | Direct local Anthropic credential support while retaining Replit integration, including empty-env fallback; lazy `getAnthropic()` so the API starts without an AI key |
| `artifacts/api-server/src/lib/safety-utils.ts` | `calcTotalPnl` helper for allocation-relative total P&L |
| `artifacts/api-server/src/__tests__/safety.test.ts` | Total P&L calculation tests |
| `pnpm-workspace.yaml` | Removes native dependency exclusions blocking Windows and Linux ARM64; drops the placeholder `scripts` package |
| `pnpm-lock.yaml` | Mechanical lock update for restored optional platform packages |
| `replit.md` | Adds explicit execution separation, required env and guide links |

## Files Removed

| File | Rationale |
| --- | --- |
| `cloudflare-worker/` | Unauthenticated broker proxy that falsely promised fixed egress; retired |
| `.replit`, `.replitignore`, `replit.md` | Hosting-platform configuration not needed to build or run the project |
| `scripts/` | Placeholder `hello` package and platform post-merge hook |
| `attached_assets/` | Platform chat screenshots, unused by the app |

## Files Added

| File | Responsibility |
| --- | --- |
| `README.md` | Project overview, screenshots, architecture, safety design, test and backtest results, free Docker startup |
| `LICENSE` | MIT license |
| `tools/backtest_study.py` | Reproducible 5-stock walk-forward study; writes `summary.json` and draws `docs/images/backtest-results.png` from computed results |
| `docs/images/*.png` | Dashboard screenshots from a local paper-mode Docker run |
| `.env.example` | Nonsecret configuration template with blank required secrets |
| `.coveragerc` | 86% Python core coverage gate and explicit CLI exclusion |
| `.dockerignore` | Prevents secrets/state/assets/dependencies from entering build context |
| `.github/workflows/safety.yml` | Windows/Linux Python coverage gate and Linux API type/test/build gates |
| `requirements.txt` | Pinned direct Python runtime, TA/numerical and test dependencies |
| `Dockerfile` | Nonroot, independently runnable execution/analysis/backtest Python image |
| `Dockerfile.node` | Optional existing API and static UI build/runtime stages |
| `docker-compose.yml` | One-command execution startup and explicit full-stack/schema profiles with durable volumes |
| `deploy/nginx.conf` | Loopback-oriented existing UI/API proxy, SPA routing and basic headers |
| `deploy/alpha-execution.service` | Restricted Linux/Pi single-worker service startup/restart configuration |
| `execution_service/__init__.py` | Independent execution package |
| `execution_service/config.py` | Paper default, env loading/validation, limits and separate broker-versus-analysis startup requirements |
| `execution_service/models.py` | Strict TradeSignal and timestamp/price/risk validation |
| `execution_service/store.py` | Required relational tables/indexes, WAL/FULL durability, transactions and persistent queue deduplication |
| `execution_service/broker.py` | Only direct Zerodha client; bounded GET backoff/circuit, mutation nonretry, OAuth, account/quote/order controls |
| `execution_service/risk.py` | IST market gates, cooldown/day boundaries and stop-distance sizing |
| `execution_service/engine.py` | Durable claims/tags, safe paper/live dispatch, fills/recovery, exposure checks, partial/trailing/break-even protection and readiness |
| `execution_service/api.py` | REST queue/account/operator endpoints, authentication/mode guards, market-data ingestion, metrics/logging and process lock |
| `execution_service/__main__.py` | Validated JSON-logged service startup |
| `analysis/__init__.py` | Broker-independent analysis package |
| `analysis/indicators.py` | Validated causal RSI/MACD/EMA/SMA/ATR/VWAP/Bollinger/approximate volume profile |
| `analysis/patterns.py` | Hammer/Doji/stars/engulfing confidence and deterministic pattern identities |
| `analysis/sentiment.py` | Normalized HTTPS news collection, canonical deduplication, age/source/confidence weighting and persistence |
| `analysis/pipeline.py` | Validated direction-only AI or deterministic strategy; trusted signal construction |
| `analysis/__main__.py` | One-shot CSV/news analysis and optional REST publication; no Zerodha secret requirement |
| `backtest/__init__.py` | Historical testing package |
| `backtest/runner.py` | Next-bar/costed replay, training-only walk-forward selection, six metrics and report export |
| `backtest/__main__.py` | CSV replay CLI and persistent backtest records |
| `tests/test_execution.py` | Contracts, mode default, sizing, duplicate concurrency, restart/tag/unknown recovery, broker failures, fill/protection tests |
| `tests/test_api.py` | Authentication, mode, live mocked endpoints, queue flow, metrics, process lock and database-mode isolation |
| `tests/test_analysis.py` | Numerical/causality checks, all requested patterns, news weighting and mocked AI/feed tests |
| `tests/test_backtest.py` | Metric/export checks, next-open fills/costs and walk-forward leakage tests |
| `artifacts/api-server/src/lib/execution-client.ts` | Authenticated remote-only account/market-data/signal client; no broker fallback |
| `artifacts/api-server/src/lib/decision-validation.ts` | Strict untrusted AI decision parsing and conflict/quantity rejection |
| `artifacts/api-server/src/__tests__/execution.test.ts` | AI contract, mode mismatch, transport, failure nonretry and remote signal tests |
| `lib/api-zod/src/generated/types/riskSettings.ts` | Generated risk-settings contract |
| `lib/api-zod/src/generated/types/zerodhaStatusMode.ts` | Generated mode enum |
| `docs/ARCHITECTURE.md` | Diagram, folder map, contracts, state ownership and model limitations |
| `docs/OPERATIONS.md` | Migration; local, split-host, zero-hosting-cost, Pi, Docker and live acceptance/recovery guides |
| `docs/RISK_REGISTER.md` | Severity-ranked fixed findings and residual production/security risks |
| `docs/CHANGES.md` | This complete source-change inventory |

## Verification Record

- Python core tests and coverage pass. The measured coverage covers `analysis`, `backtest` and `execution_service`, not the entire legacy repository; CLI entry points are excluded by configuration.
- Existing/new TypeScript API tests pass (51 tests), and complete workspace typechecking passes after contract regeneration.
- Production API and UI builds pass. UI build emits sourcemap and bundle-size warnings that remain documented, not suppressed.
- The full Docker Compose stack (database, schema, execution, API, web) builds and runs locally in paper mode; the UI loads at http://localhost:8080.
- A real paper-only service process starts on loopback and returns `{"status":"alive","mode":"paper"}` at `/health`. It uses an isolated local smoke database and ephemeral token, not a broker account.
- Browser runtime renders the existing dashboard and EXECUTION UNAVAILABLE without an analysis API. Mocked connected-mode browser acceptance was inconclusive and is not claimed as passed.
- No real broker order, production PostgreSQL migration, Pi hardware run, licensed market/news feed or public identity/TLS deployment was performed. These require the documented acceptance process.