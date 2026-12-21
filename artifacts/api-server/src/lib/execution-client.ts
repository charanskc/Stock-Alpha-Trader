export interface TradeSignal {
  trade_id: string;
  symbol: string;
  action: "BUY" | "SELL";
  confidence: number;
  qty: number;
  stop_loss: number;
  target: number;
  timestamp: string;
  reasoning: string;
  reference_price: number;
  order_type?: "LIMIT" | "MARKET";
  stop_mode?: "fixed" | "atr" | "trailing";
  atr?: number;
}

export interface ExecutionRecord {
  trade_id: string; payload: string; state: string; reason: string | null;
  created_at: string; updated_at: string;
  order: { broker_id: string | null; qty: number; filled_qty: number; average_price: number; state: string } | null;
}

export function validateExecutionConfig() {
  const endpoint = new URL(process.env.EXECUTION_SERVICE_URL ?? "http://127.0.0.1:8787");
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname);
  if ((!loopback && endpoint.protocol !== "https:" && process.env.EXECUTION_ALLOW_PRIVATE_HTTP !== "true") ||
      !["http:", "https:"].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    throw new Error("Execution URL requires HTTPS outside loopback; private Docker networking requires explicit opt-in");
  }
  if ((process.env.EXECUTION_API_TOKEN?.length ?? 0) < 32) throw new Error("EXECUTION_API_TOKEN must contain at least 32 characters");
  const mode = process.env.TRADING_MODE ?? "paper";
  if (!["paper", "live"].includes(mode)) throw new Error("TRADING_MODE must be paper or live");
  if (mode === "live" && (process.env.CONTROL_API_TOKEN?.length ?? 0) < 32) throw new Error("Live analysis API requires CONTROL_API_TOKEN (at least 32 characters)");
  return { endpoint: endpoint.toString().replace(/\/$/, ""), mode };
}

export async function executionRequest<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const { endpoint, mode } = validateExecutionConfig();
  const response = await fetch(endpoint + path, {
    method,
    headers: { Authorization: `Bearer ${process.env.EXECUTION_API_TOKEN}`, "Content-Type": "application/json", "X-Trading-Mode": mode },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15000), redirect: "error",
  });
  if (!response.ok) throw new Error(`Execution service ${response.status}: ${await response.text()}`);
  return response.json() as Promise<T>;
}

export async function getZerodhaSession() {
  const session = await executionRequest<{
    isConnected: boolean; apiConfigured: boolean; userId: string | null;
    userName: string | null; expiresAt: string | null; mode: "paper" | "live";
  }>("/session");
  if (session.mode !== (process.env.TRADING_MODE ?? "paper")) throw new Error("Execution/analysis mode mismatch");
  return { ...session, expiresAt: session.expiresAt ? new Date(session.expiresAt) : null };
}

export async function clearZerodhaSession() { return executionRequest("/session", "DELETE"); }
export async function getLoginUrl() { return (await executionRequest<{ url: string }>("/login-url")).url; }
export async function generateAccessToken(requestToken: string) {
  return executionRequest<{ userId: string; userName: string; expiresAt: string | null }>("/session", "POST", { requestToken });
}
export async function publishTradeSignal(signal: TradeSignal) {
  await executionRequest<ExecutionRecord>("/signals", "POST", signal);
  return signal.trade_id;
}

export interface KiteQuote {
  instrument_token: number; last_price: number; net_change: number;
  ohlc: { open: number; high: number; low: number; close: number }; volume: number; change: number;
}
export interface KitePosition {
  tradingsymbol: string; average_price: number; quantity: number; last_price: number;
  pnl: number; day_change: number; day_change_percentage: number;
}
export type KiteHolding = KitePosition;
export async function getQuotes(symbols: string[]) {
  return executionRequest<Record<string, KiteQuote>>("/quotes?" + new URLSearchParams(symbols.map(symbol => ["i", symbol])));
}
export async function getPositions() { return executionRequest<{ net: KitePosition[]; day: KitePosition[] }>("/positions"); }
export async function getHoldings() { return executionRequest<KiteHolding[]>("/holdings"); }
export async function getFunds() { return executionRequest<{ available: { live_balance: number }; net: number }>("/funds"); }
export interface KiteOrderStatus {
  status: string; filledQuantity: number; pendingQuantity: number; averagePrice: number; statusMessage: string;
}
export async function getOrderStatus(tradeId: string): Promise<KiteOrderStatus> {
  const record = await executionRequest<ExecutionRecord>("/signals/" + encodeURIComponent(tradeId));
  const status = ({ filled: "COMPLETE", rejected: "REJECTED", cancelled: "CANCELLED", unknown: "UNKNOWN", partial: "PARTIAL" } as Record<string, string>)[record.state] ?? "OPEN";
  return { status, filledQuantity: record.order?.filled_qty ?? 0,
    pendingQuantity: (record.order?.qty ?? 0) - (record.order?.filled_qty ?? 0),
    averagePrice: record.order?.average_price ?? 0, statusMessage: record.reason ?? "" };
}