# Review And Risk Register

This is a scoped engineering review of order creation, session/configuration boundaries, persistence, risk gates, reporting, analysis causality and deployment paths. It is not a guarantee of correctness, profitability, a complete penetration test or an exhaustive enumeration of all production failures.

## Findings Addressed

| Severity | Finding | Change |
| --- | --- | --- |
| Critical | Analysis held broker credentials and directly placed orders | Broker-only Python service; REST signal facade in TypeScript |
| Critical | Ordinary Cloudflare Worker advertised permanent fixed egress and forwarded credentials with permissive access | Proxy source removed; stable public/NAT egress explicitly required |
| Critical | No explicit paper/live boundary | Paper default in both runtimes; explicit live mode/header; database mode isolation |
| Critical | No live API access control | Fail-fast control token; live `/api` bearer gate; no secret embedded in UI |
| Critical | Acknowledgement was recorded as completed exit | Cumulative fill ledger; reporting projection; pending/unknown states |
| High | In-memory session counts/dedupe did not survive process loss | Durable claims/order IDs, SQLite uniqueness and daily execution checks |
| High | Two independent square-off processes could race | Former MIS watcher becomes a read-only ledger projector; executor owns broker calls |
| High | Timeout could lead to a replacement order | Pre-submit persistent claim/tag and unknown quarantine; no mutation retries |
| High | AI response shape not strictly validated | Direction/confidence/reason validation; duplicate/conflicting symbol rejection |
| High | SELL quantity derived from capital budget, not owned quantity | Held-quantity ceiling in analysis and independent executor validation |
| High | Scan intervals could overlap; failed initial scan could leave an unnecessary timer | Start/scan guards and lifecycle repair |
| High | Reopened symbol could retain old protection in new implementation | Regression test; reset stop/target/high-water/partial/origin on fresh entry |
| High | Partial fills could be double counted after restart | Incremental cumulative-fill reconciliation and unique cumulative quantity key |
| High | Risk settings accepted nonfinite/out-of-range values and referenced an undefined variable | Validated bounds/integers, fixed take-profit field, complete response/schema |
| Medium | Fake watchlist prices could look like real market data | No random-price fallback; current paper feed required |
| Medium | Entire capital table updated by one request | Update targets selected record; reject nonpositive capital |
| Medium | Trade queries allowed invalid/unbounded pagination and partial numeric IDs | Bounded pagination, strict IDs |
| Medium | Buy entries with zero realized P&L distorted win rate | Realized-exit denominator |
| Medium | Repository excluded Windows/Linux ARM64 native tool binaries | Platform overrides corrected and lockfile updated |
| Medium | Generated React Query hooks mismatched v5 options | Generator explicitly targets v5; regenerated source contracts |
| Medium | Local runtime required Replit-only AI configuration | Direct Anthropic env support and portable Node start/env loading |
| Medium | No tested causal indicator/backtest path existed in inspected scanner | Independent indicator/pattern/news pipeline plus next-bar reference replay |
| Medium | Mode not visible in shared UI layout | Authoritative PAPER/LIVE/UNAVAILABLE indicator |

## Residual Risks

| Priority | Risk | Mitigation / Acceptance Requirement |
| --- | --- | --- |
| Critical | Exactly-once broker submission cannot be proved across a crash/network partition | Never resend uncertain claims; reconcile IDs/tags; operator review; no cloned active volumes |
| Critical | Stops are software polling, not exchange-hosted guarantees | Maintain human broker access; alert outages; consider separately designed broker-native protection before unattended exposure |
| Critical | Local/Pi/Docker or inbound tunnel may still use changing public egress | Verify stable public IPv4/NAT with ISP/host and current broker policy |
| High | Token expiry while positions are open | Readiness alerts, legitimate daily reauthentication, official broker fallback; no password/TOTP automation |
| High | Broker order history expires; tag collision or absent history | Fail closed; confirm positions/trades/contract notes manually; preserve audit records |
| High | Rejected protective exit or disconnected internet | Do not blindly retry; immediate operator response; no guarantee of stop execution or exit price |
| High | Manual/other-strategy orders race the executor | Dedicated account/operational isolation; mismatch halt; external exposure gate is conservative but not an atomic broker-wide lock |
| High | SQLite is single-host, not a highly available distributed queue | One worker, local durable volume, reliable disk, consistent backup; multi-host HA requires a separate design |
| High | Restore/deletion of a newer execution ledger can replay older decisions | Never restore while broker state is newer without manual reconciliation; retain immutable off-host audit copies |
| High | Public browser identity/TLS gateway not implemented | Live API remains bearer-gated; provide a trusted authenticated proxy; never expose tokens in browser bundles |
| High | Costs, gaps, taxes, exchange rejections and market impact exceed budget | Conservative position sizing, supervised acceptance, explicit backtest cost assumptions; account loss limits are not guaranteed loss caps |
| High | News provenance, provider rights, ticker mapping and NLP calibration | Supply validated normalized scored feed; do not present weights/pattern confidences as calibrated probabilities |
| High | Historical data leakage through opening timestamps, revisions, corporate actions or survivorship | Use point-in-time completed candles and split-adjusted universe data; reference engine cannot fix provider provenance |
| Medium | Polling quotes per position can hit broker rate limits for large universes | Keep managed universe/position count small; monitor 429/circuit; load-test/batch/pacing before scale-up |
| Medium | HOLIDAYS is manually maintained, not authoritative real-time calendar | Update annually/special sessions; fail live startup without a configured list; review exchange notices |
| Medium | Legacy UI session charts/counts and timezone boundaries remain session-oriented | Use execution ledger/status for authoritative risk; reconcile PostgreSQL projection; reports are not regulatory books |
| Medium | Legacy capital/risk singleton rows are not schema-enforced singletons | Validate existing data and avoid concurrent administrative changes; executor has independent stricter limits |
| Medium | Original trades date parameter/filtering and large historical reporting scans need further product work | API pagination is bounded; use ledger/backtest exports; no claim of complete reporting modernization |
| Medium | Idealized paper fills differ from live queue/fees/partial fills | Do not approve live solely from paper profit; use explicit costed backtests and supervised broker acceptance |
| Medium | Python technical strategy is optional, not silently integrated into the old Claude momentum prompt | Select producer deliberately; supply real candle/news feeds; compare strategies separately |
| Medium | New API uses shared privileged server token, not per-action RBAC | Keep service private/TLS; rotate token; separate operator authorization is future hardening |
| Medium | No automatic alert-delivery provider or log retention policy | Configure private Prometheus, operational alerts and centralized retained logs before unattended operation |
| Medium | Container/Pi and real PostgreSQL/broker acceptance not exercised here | Run platform-specific builds and paper acceptance in the target environment |
| Medium | Existing dependencies/browser surface not exhaustively audited | Run organizational SCA, image scans, SBOM and penetration review; pinned direct dependencies are not a complete supply-chain lock |

## Verification Scope

Unit/integration/chaos tests exercise validated contracts, paper defaults, durable idempotency, concurrent duplicate submissions, restart tag recovery, partial fills, missing order quarantine, auth expiry, transport timeouts, rate-limit circuit behavior, risk sizing/limits, profit protection, every requested pattern, news weighting/expiry, mocked news/AI, causal indicators and train/test separation. Mocked tests do not send real orders.

Coverage is measured for new Python core code only, with an 86% gate; CLI entry points, the existing frontend and the complete existing server are not covered by that claim. See the operations guide for acceptance gates and the final implementation report for checks actually run in this workspace.