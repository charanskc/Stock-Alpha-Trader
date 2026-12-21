# Operations And Migration

## Migration Guide

1. Stop the old analysis scanner and old deployment. Check Kite manually for open, pending, partially filled and scheduled orders. This migration must start with no managed MIS exposure; do not silently import or liquidate an existing account.
2. Back up PostgreSQL and any current credentials/configuration. Export order/trade history for audit. Preserve the existing UI database; no destructive PostgreSQL migration is required for the refactor.
3. Choose exactly one execution host and a verified stable public IPv4/NAT egress address. Whitelist that address using current Zerodha procedures. Changing the analysis host must not change this path.
4. Configure execution with a separate durable local database, `TRADING_MODE=paper`, and a random bearer token. Keep Zerodha credentials exclusively on the execution host, not the analysis host, frontend `VITE_*` variables, images or git.
5. Start the execution service and check `/health` and authenticated `/status`. Supply fresh paper quotes. Complete the restart/duplicate tests before any live deployment.
6. Configure the analysis app with only `EXECUTION_SERVICE_URL`, `EXECUTION_API_TOKEN`, `TRADING_MODE=paper`, its existing database and its AI/news credentials. Remove `KITE_PROXY_URL` and Zerodha credentials from analysis. No direct broker fallback remains.
7. Keep the existing momentum scanner, or choose the Python strategy CLI; do not run uncoordinated producers for the same account. Existing PostgreSQL records stay readable. The ledger projector imports confirmed remote orders, including independent exits.
8. Rebuild generated clients and run the test gates below. Validate the existing UI against your database and chosen feed in paper mode.
9. For live acceptance, use a **new, separate live execution database/volume**. The service refuses mode changes in an existing database. Both analysis and execution must explicitly select live; the analysis API additionally requires `CONTROL_API_TOKEN`.
10. Delete any previously deployed Cloudflare broker proxy Worker; its source has been removed from this repository, which does not remove a deployed Worker. Rotate any credentials that were exposed through the old deployment, and revoke old sessions as appropriate.

Rollback: stop signal producers, inspect/reconcile actual broker exposure, stop execution only after there is no exposure or a human has taken over protection, restore code/database backups deliberately, and never start the old direct-order engine concurrently. Do not roll back only the execution database while the broker may still hold newer orders.

## Local Execution

Python 3.12 is the tested runtime. From the repository root on Windows:

```powershell
python -m venv .venv
.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
Copy-Item .env.example .env
```

On Linux/macOS, activate with `. .venv/bin/activate` and use `cp .env.example .env`. Populate secrets privately in your editor/environment. `python-dotenv` loads the root `.env` without overriding already set environment variables. Invalid mode, short execution token, nonfinite budgets or missing live API credentials/calendar fail startup. Access tokens may be absent initially to permit the daily interactive OAuth login; trading remains unready until authentication succeeds.

Generate a bearer token locally without sending it to a chat or log aggregation system:

```sh
python -c "import secrets; print(secrets.token_urlsafe(48))"
```

Set `EXECUTION_API_TOKEN` and keep paper mode. Then:

```sh
python -m execution_service
```

Default URL is http://127.0.0.1:8787. The service does not depend on Node, PostgreSQL, AI or news credentials in paper mode.

PowerShell health/status and current paper quote ingestion:

```powershell
$headers = @{ Authorization = "Bearer $env:EXECUTION_API_TOKEN" }
Invoke-RestMethod http://127.0.0.1:8787/health
Invoke-RestMethod http://127.0.0.1:8787/status -Headers $headers
$candle = @(@{symbol="INFY"; timestamp=[DateTimeOffset]::UtcNow.ToString("o"); open=100; high=101; low=99; close=100; volume=1000})
Invoke-RestMethod http://127.0.0.1:8787/market-data -Method Post -Headers $headers -ContentType application/json -Body (ConvertTo-Json -InputObject $candle)
```

These are deliberately labeled paper demonstration prices, not a feed. For useful paper results continuously ingest licensed/current OHLCV data for the intended symbols. Broker-free paper mode never fetches live data automatically. Quotes expire after `QUOTE_VALIDITY_SECONDS`; a one-time example is not enough for continuous operation.

Load the token into the shell environment separately if it exists only in `.env`; PowerShell does not automatically import `.env`. Never print a complete environment or pass real secrets as command-line literals.

Existing TypeScript application requires Node 24, pnpm 10.32.1 and PostgreSQL. Set `DATABASE_URL`, the execution client variables and optionally `ANTHROPIC_API_KEY`. Then:

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm run typecheck:libs
pnpm --filter @workspace/db push
pnpm --filter @workspace/api-server dev
```

`db push` is for a new/development database. Review and apply a proper migration for production changes; never use `push-force` against real history. For the frontend in a second shell:

```powershell
$env:PORT="5173"
$env:BASE_PATH="/"
pnpm --filter @workspace/trading-ai dev
```

Open http://localhost:5173. Vite forwards `/api` to port 5000 or `API_PROXY_TARGET`. The API's start script loads root `.env`. The mode indicator must say PAPER TRADING, not an assumed mode inferred from a connection icon.

## Split-Host Execution Guide

The Node/React/PostgreSQL analysis application can run on any host or PaaS. Run the Python executor on a different stable-egress host. In the analysis host's secret store set:

```text
TRADING_MODE=paper
EXECUTION_SERVICE_URL=https://your-authenticated-execution-endpoint
EXECUTION_API_TOKEN=<same private server-to-server token>
DATABASE_URL=<existing analysis database>
```

Optionally set `ANTHROPIC_API_KEY` for AI analysis. Do not put Zerodha keys/access tokens on the analysis host. Analysis host restarts do not reset execution positions or change executor broker egress. A temporary analysis outage can prevent new signals, but existing executor stops continue while execution itself remains healthy.

Make the executor reachable through TLS plus firewall/VPN/access-control rules. An inbound HTTPS tunnel can reach a local service without exposing the router, but is **not** a broker egress proxy and does not make ISP egress static. The analysis host must be able to access the chosen private/TLS endpoint. Do not enable `EXECUTION_ALLOW_PRIVATE_HTTP` for public internet traffic; that override exists only for trusted Docker/private networks.

## Zero-Cost Local Deployment Guide

Execution, SQLite, the technical analysis strategy and CSV backtests can run on existing hardware without hosting charges. Use paper mode and your own local data:

```sh
python -m analysis --candles candles.csv --symbol INFY
python -m backtest candles.csv --output reports/local
```

No AI key is required unless `--ai` is selected. Licensed real-time data, AI calls, brokerage, a static ISP address, reliable power and network connectivity are not guaranteed free. A laptop with a dynamically assigned public ISP IP is not a permanent solution to whitelisting. A stable LAN address is not a stable public address. Existing VM/free-tier availability and egress costs must be checked, not assumed.

## Raspberry Pi Deployment Guide

Use a Pi 4/5 with a **64-bit** Debian-compatible OS, Python 3.12, an SSD/durable storage, reliable networking and preferably a UPS. ARM64 numerical-library wheels may require a newer OS/Python; unsupported 32-bit images are not the target.

Install the repository under `/opt/alpha-trader` with a dedicated `alpha` user/group. Create `.venv`, install requirements, create a writable `data` directory and configure a private `.env` (`chmod 600`). Set `EXECUTION_DATABASE=/opt/alpha-trader/data/execution.sqlite3` and keep `EXECUTION_HOST=127.0.0.1`. Have an administrator install `deploy/alpha-execution.service` under systemd and enable it using normal local administrative procedures. No elevation is performed by the application.

The provided unit expects the `alpha` user, `.venv` and directory permissions to exist. It restarts on failure, restricts writes to `data`, and uses a private temporary directory. Review status and JSON journal logs after installation. Keep one instance only. Test a power-loss/restart in paper mode and verify the volume is still present. The Pi still needs stable **public** egress for live Zerodha calls.

Docker on ARM64 can use the same Python image/build, but actual Pi/ARM64 image builds were not exercised in this workspace.

## Docker Deployment Guide

Requires a running Docker daemon and Compose 2.24+ for optional env-file support. Configure `.env` first; the execution token is deliberately not given an insecure default.

```sh
docker compose up --build -d
docker compose ps
docker compose logs execution
```

The default stack contains only execution, bound to host loopback on port 8787. It runs nonroot with a read-only root filesystem, a dedicated writable volume, dropped capabilities, no-new-privileges and a memory limit. A liveness healthcheck does not guarantee broker readiness; monitor authenticated `/status` as well. A restart policy restarts a failed process, not an unhealthy-but-running one.

Do not delete `execution-state`, use `down -v`, clone an active volume or scale the worker. Use distinct Compose project names and distinct volumes for paper/live deployments. `docker compose restart` does not apply changed environment settings; recreate deliberately after reviewing exposure. Container networking alone does not make the host's public egress fixed.

Optional complete existing UI/API/database stack, after setting a strong `POSTGRES_PASSWORD` and analysis variables. AI credentials are optional; without `ANTHROPIC_API_KEY` the API starts normally and AI analysis calls are logged as unavailable:

```sh
docker compose --profile full up -d database
docker compose --profile full --profile setup run --rm schema
docker compose --profile full up --build -d
```

The schema command is an explicit, reviewed development initialization step and may prompt when an existing schema would change. Do not accept destructive changes in production. Once initialized, subsequent `docker compose --profile full up -d` is the full-stack startup. UI: http://localhost:8080. PostgreSQL and the internal API are not published to host ports. Production public access needs an independently configured TLS/authentication proxy; the supplied Nginx configuration is loopback-only local HTTP.

## Python Analysis And News

CSV columns: `timestamp,open,high,low,close,volume`. Supply at least 35 completed candles in chronological order with timezone-aware completion timestamps. Do not label candle opening timestamps as completed/available data. Point-in-time adjusted/survivorship-safe data and instrument changes remain data-provider responsibilities.

```sh
python -m analysis --candles candles.csv --symbol INFY --news news.json
python -m analysis --candles candles.csv --symbol INFY --news news.json --ai
python -m analysis --candles candles.csv --symbol INFY --news news.json --publish
```

Without `--publish`, analysis does not contact the execution service. With it, analysis first reads positions from execution and publishes a `TradeSignal` over REST; it never contacts Zerodha. `--ai` requires `ANTHROPIC_API_KEY`. Without it, a deterministic pattern/RSI/news strategy is available. The CLI is a single evaluation, not a hidden daemon: schedule it against your completed-candle feed using your existing orchestrator. Stale signals are rejected by execution rather than backdated into live orders.

News JSON is a list of objects with `headline`, `source`, `timestamp`, `score` (-1..1), `confidence` (0..1). Source must be `company`, `earnings`, `broker` or `nse`. `NEWS_FEED_URL` can supply the same normalized JSON over HTTPS, using `NEWS_API_KEY` as a bearer token where needed. It is an adapter contract, not an implementation of every vendor's proprietary API. Data and news ingest errors fail the run; no stale synthetic replacement is published.

Scored news persists in `ANALYSIS_DATABASE`. Regenerate/update the input feed continuously. The legacy TypeScript momentum scanner does not automatically fetch this Python CLI's features; choosing the Python producer activates these additional indicators/news/patterns without changing existing scanner behavior.

## Backtesting

```sh
python -m backtest candles.csv --output reports/replay
python -m backtest candles.csv --walk-forward --train-bars 100 --test-bars 30 --output reports/walk-forward
```

Exports: summary CSV, trades CSV, equity CSV, JSON and HTML. Parameters/reports persist in the analysis database's `backtests` table. Example data are not bundled as alleged market history. This is a causal reference RSI/ATR strategy, not an historical simulation of the current Claude model or a guarantee of live profit. Backtest exchange halts, auctions, corporate actions, taxes, queue priority, borrowability and broker rejections require richer data/models before strategy approval.

## Live Acceptance Checklist

1. Have the account owner verify exchange/broker terms, instrument eligibility, current product policies, IP-whitelisting requirements and actual square-off timing. No order has been sent to validate these against a real account during this implementation.
2. Prove stable public egress from the execution host, including after host/container reboot. Do not rely on an ordinary Worker, a VPN with a rotating exit, or a changing residential address.
3. Use a separate live database/volume. Set `TRADING_MODE=live` explicitly on both sides, set `ZERODHA_API_KEY`/`ZERODHA_API_SECRET` only on execution, and configure the complete current-year `MARKET_HOLIDAYS` comma-separated ISO-date list. Exchange special sessions/emergency holidays need manual updates; this is not an authoritative exchange-calendar subscription.
4. Set a distinct random `CONTROL_API_TOKEN` on the analysis API. Every live `/api` request must provide this bearer token. The existing browser client deliberately has no embedded secret: use a trusted authenticated reverse proxy that injects it after user authentication, or an authenticated API client. Do not put it in `VITE_*`, local storage or a public Nginx config. Public turnkey multi-user authentication is not implemented.
5. Authenticate using `GET /login-url` and `POST /session` with the returned `requestToken`. Never automate password/TOTP handling or bypass the official login. API responses never return the broker access token. An existing daily token may be supplied by a protected `ZERODHA_ACCESS_TOKEN` environment variable after an operator obtains it legitimately. An exchanged in-memory token is intentionally not written into the trade database; restart may require login again.
6. Verify broker/local positions are flat/matched, current quotes are fresh, `/status.ready` is true, the UI indicates LIVE TRADING, and unknown orders are absent. Review risk limits against real cash, fees, slippage and gaps. Start with a supervised, permitted minimum-size acceptance test only after owner approval.
7. Exercise restart, token-expiry, network-outage, rejected-exit and lost-response runbooks in paper/mocked tests. Confirm alerts and a human-operated broker terminal are available before real exposure.

## Fault And Recovery Runbooks

**Expired/invalid token:** reads stop retrying authentication errors; the token is cleared. Stop new producers, log in through the official flow, inspect orders/positions, and confirm reconciliation before resuming. Never treat a lost order response as an authentication-only failure without checking the order book.

**429, DNS, timeout, dropped connection, outage:** only GET requests receive bounded exponential backoff/jitter. Three transient failures open the broker circuit for 30 seconds. Mutations are never automatically retried. For uncertain placement, preserve the original trade ID and payload and inspect `/signals/{id}` plus Kite orders. Repeating the same payload/ID is idempotent at the queue; generating a fresh ID to bypass uncertainty is prohibited.

**Unknown after restart:** the worker searches broker ID/tag; a unique matching identity/fill is recovered. Missing or multiple matches remain quarantined. Kite's order book may not retain prior-day history. Verify exchange/broker contract notes, positions, trades and outstanding orders with the account owner. Resolve external exposure manually through official broker tools; do not delete the database or mark an unknown order unexecuted merely because a GET returned no match. There is intentionally no unaudited HTTP 'clear unknown and retry' button.

**Rejected/insufficient funds/exchange closed/invalid symbol:** rejection details are recorded where available and no blind retry occurs. Fix the cause and review a new strategy decision only after broker reconciliation. Daily entry limits remain persistent. Failed protective exits require immediate human action; stopping analysis is not the same as flattening positions.

**Partial fill:** the confirmed portion is owned and remains subject to protection. If protection triggers while an entry remainder is open, cancellation is requested and reconciled before an exit. A cancellation acknowledgement is not proof that no additional fill occurred.

**Broker/local mismatch or external manual trading:** automation pauses. Do not silently adopt or liquidate unrelated holdings. Reconcile with the owner and broker. External holdings/non-MIS exposure are included conservatively in new-entry budgets, but manual changes, pledged/T1 quantities, derivative exposure and simultaneous external terminals are outside the tested account model. Prefer a dedicated, operationally isolated strategy account.

**Disk full/corruption/permissions failure:** do not call the broker when a submission claim cannot be durably committed. Stop/reconcile manually if protection cannot persist. Restore using SQLite's backup API or an offline consistent snapshot including WAL state; copying only the main file during writes is unsafe. Back up PostgreSQL separately. Retain the original execution volume and audit records.

**Process/host failure:** restart the same database with one worker. Check state and broker reconciliation before readiness. Hardware/internet/power loss makes software stops unavailable; maintain a separate official broker terminal and operational response. The service uses REST polling, not a websocket, so there is no unimplemented websocket reconnect path to rely on.

## Monitoring

Collect JSON logs from stdout/journald/Docker; signal processing includes `trade_id`, symbol, action, reason and latency in milliseconds. Never log bearer or broker credentials. Collect authenticated `/metrics` with Prometheus bearer-token configuration over a private/TLS path. Authentication headers and execution mode are needed for live metrics requests as well.

Alert on `ready=0`, stale `last_tick`, unresolved order IDs, rising API/execution failures, unexpected open positions after planned close, daily loss, missing market data and failed ledger projection. Metrics use gauges; API/failure counts reset on process restart and are not an immutable audit log. Persist orders/executions and central logs for audit. No alert-delivery integration or PagerDuty/email credential is silently configured.

## Verification And Limits

```sh
python -m coverage run -m unittest discover -s tests -v
python -m coverage report
pnpm run typecheck
pnpm --filter @workspace/api-server test
pnpm --filter @workspace/api-server build
```

For UI builds set `PORT` and `BASE_PATH`, then `pnpm --filter @workspace/trading-ai build`. Generate contracts with `pnpm --filter @workspace/api-spec codegen` after OpenAPI changes. CI runs Python tests on Windows/Linux and API tests/typecheck/build on Linux. Core coverage excludes CLI entry points and is not whole-repository coverage.

Actual Zerodha orders, PostgreSQL-backed end-to-end migration, Raspberry Pi hardware, Docker daemon builds and a licensed live news/data feed require environment-specific acceptance. Mocked tests cannot certify exchange behavior, a dedicated IP, execution economics, security of your hosting environment, or every possible production failure.