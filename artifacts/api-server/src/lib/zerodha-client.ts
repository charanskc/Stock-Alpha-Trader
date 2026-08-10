import { logger } from "./logger";

// Zerodha Kite Connect API client wrapper
// Docs: https://kite.trade/docs/connect/v3/

const API_KEY = process.env.ZERODHA_API_KEY;
const API_SECRET = process.env.ZERODHA_API_SECRET;

// If KITE_PROXY_URL is set (e.g. a Cloudflare Worker), all API calls go through it.
// This gives a stable outbound IP regardless of Replit container restarts.
// Otherwise falls back to direct Kite API — useful in local dev.
const BASE_URL = process.env.KITE_PROXY_URL?.replace(/\/$/, "") ?? "https://api.kite.trade";

// In-memory session store (persists across requests in same process)
let accessToken: string | null = null;
let sessionUserId: string | null = null;
let sessionUserName: string | null = null;
let sessionExpiresAt: Date | null = null;

export function getZerodhaSession() {
  return {
    accessToken,
    userId: sessionUserId,
    userName: sessionUserName,
    expiresAt: sessionExpiresAt,
    isConnected: !!accessToken,
    apiConfigured: !!(API_KEY && API_SECRET),
  };
}

export function clearZerodhaSession() {
  accessToken = null;
  sessionUserId = null;
  sessionUserName = null;
  sessionExpiresAt = null;
}

export function getLoginUrl(): string {
  if (!API_KEY) throw new Error("ZERODHA_API_KEY not configured");
  return `https://kite.zerodha.com/connect/login?api_key=${API_KEY}&v=3`;
}

async function kiteRequest(
  method: "GET" | "POST" | "DELETE",
  path: string,
  body?: Record<string, unknown>
): Promise<unknown> {
  if (!API_KEY) throw new Error("ZERODHA_API_KEY not configured");
  if (!accessToken) throw new Error("Not authenticated with Zerodha");

  const url = `${BASE_URL}${path}`;
  const headers: Record<string, string> = {
    "X-Kite-Version": "3",
    Authorization: `token ${API_KEY}:${accessToken}`,
  };

  let fetchBody: string | undefined;
  if (body) {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    fetchBody = new URLSearchParams(body as Record<string, string>).toString();
  }

  const res = await fetch(url, { method, headers, body: fetchBody });
  const data = await res.json() as { status: string; data?: unknown; message?: string; error_type?: string };

  if (!res.ok || data.status !== "success") {
    throw new Error(data.message ?? `Kite API error: ${res.status}`);
  }
  return data.data;
}

export async function generateAccessToken(requestToken: string): Promise<{
  userId: string;
  userName: string;
  accessToken: string;
}> {
  if (!API_KEY || !API_SECRET) throw new Error("Zerodha API credentials not configured");

  // Generate checksum: SHA-256(api_key + request_token + api_secret)
  const { createHash } = await import("crypto");
  const checksum = createHash("sha256")
    .update(API_KEY + requestToken + API_SECRET)
    .digest("hex");

  const res = await fetch(`${BASE_URL}/session/token`, {
    method: "POST",
    headers: {
      "X-Kite-Version": "3",
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      api_key: API_KEY,
      request_token: requestToken,
      checksum,
    }).toString(),
  });

  const data = await res.json() as {
    status: string;
    data?: { user_id: string; user_name: string; access_token: string };
    message?: string;
  };

  if (!res.ok || data.status !== "success" || !data.data) {
    throw new Error(data.message ?? "Failed to generate access token");
  }

  // Store session
  accessToken = data.data.access_token;
  sessionUserId = data.data.user_id;
  sessionUserName = data.data.user_name;
  // Kite tokens expire at end of trading day
  const expiry = new Date();
  expiry.setHours(23, 59, 59, 999);
  sessionExpiresAt = expiry;

  logger.info({ userId: sessionUserId }, "Zerodha session established");

  return {
    userId: data.data.user_id,
    userName: data.data.user_name,
    accessToken: data.data.access_token,
  };
}

export interface KiteQuote {
  instrument_token: number;
  last_price: number;
  net_change: number;
  ohlc: { open: number; high: number; low: number; close: number };
  volume: number;
  change: number;
}

export async function getQuotes(symbols: string[]): Promise<Record<string, KiteQuote>> {
  // symbols format: NSE:INFY, NSE:TCS, etc.
  const params = symbols.map((s) => `i=${encodeURIComponent(s)}`).join("&");
  const res = await fetch(`${BASE_URL}/quote?${params}`, {
    headers: {
      "X-Kite-Version": "3",
      Authorization: `token ${API_KEY}:${accessToken}`,
    },
  });
  const data = await res.json() as { status: string; data?: Record<string, KiteQuote>; message?: string };
  if (!res.ok || data.status !== "success") throw new Error(data.message ?? "Quote fetch failed");
  return data.data ?? {};
}

export interface KitePosition {
  tradingsymbol: string;
  average_price: number;
  quantity: number;
  last_price: number;
  pnl: number;
  day_change: number;
  day_change_percentage: number;
}

export async function getPositions(): Promise<{ net: KitePosition[]; day: KitePosition[] }> {
  const data = await kiteRequest("GET", "/portfolio/positions") as { net: KitePosition[]; day: KitePosition[] };
  return data;
}

export interface KiteHolding {
  tradingsymbol: string;
  average_price: number;
  quantity: number;
  last_price: number;
  pnl: number;
  day_change: number;
  day_change_percentage: number;
}

export async function getHoldings(): Promise<KiteHolding[]> {
  const data = await kiteRequest("GET", "/portfolio/holdings") as KiteHolding[];
  return data;
}

export async function getFunds(): Promise<{
  available: { live_balance: number };
  net: number;
}> {
  const data = await kiteRequest("GET", "/user/margins/equity") as {
    available: { live_balance: number };
    net: number;
  };
  return data;
}

export async function placeOrder(params: {
  tradingsymbol: string;
  exchange: string;
  transaction_type: "BUY" | "SELL";
  quantity: number;
  order_type: "MARKET" | "LIMIT";
  product: "MIS" | "CNC";
  price?: number;
  validity?: "DAY" | "IOC";
}): Promise<string> {
  // Kite requires validity; DAY is correct for all MIS intraday orders
  const payload = { validity: "DAY", ...params };
  const data = await kiteRequest("POST", "/orders/regular", payload as unknown as Record<string, unknown>) as { order_id: string };
  return data.order_id;
}

export interface KiteOrderStatus {
  status: string;          // COMPLETE | REJECTED | CANCELLED | OPEN | TRIGGER PENDING
  filledQuantity: number;
  pendingQuantity: number;
  averagePrice: number;
  statusMessage: string;   // Zerodha's rejection reason or status detail
}

/**
 * Check fill status of a placed order.
 * Returns null if the order cannot be found or the API call fails.
 * Use after a short delay (2–3 s) to allow the exchange to process.
 */
export async function getOrderStatus(orderId: string): Promise<KiteOrderStatus | null> {
  try {
    const orders = await kiteRequest("GET", "/orders") as Array<{
      order_id: string;
      status: string;
      status_message: string;
      filled_quantity: number;
      pending_quantity: number;
      average_price: number;
    }>;
    const order = Array.isArray(orders) ? orders.find((o) => o.order_id === orderId) : null;
    if (!order) return null;
    return {
      status: order.status,
      filledQuantity: order.filled_quantity,
      pendingQuantity: order.pending_quantity,
      averagePrice: order.average_price,
      statusMessage: order.status_message ?? "",
    };
  } catch {
    return null; // non-fatal — caller logs and continues
  }
}

// NSE large-cap watchlist symbols for AI analysis
export const NSE_WATCHLIST = [
  { symbol: "RELIANCE", name: "Reliance Industries" },
  { symbol: "TCS", name: "Tata Consultancy Services" },
  { symbol: "HDFCBANK", name: "HDFC Bank" },
  { symbol: "INFY", name: "Infosys" },
  { symbol: "HINDUNILVR", name: "Hindustan Unilever" },
  { symbol: "ICICIBANK", name: "ICICI Bank" },
  { symbol: "SBIN", name: "State Bank of India" },
  { symbol: "BHARTIARTL", name: "Bharti Airtel" },
  { symbol: "KOTAKBANK", name: "Kotak Mahindra Bank" },
  { symbol: "LT", name: "Larsen & Toubro" },
  { symbol: "ITC", name: "ITC Limited" },
  { symbol: "AXISBANK", name: "Axis Bank" },
  { symbol: "WIPRO", name: "Wipro" },
  { symbol: "ASIANPAINT", name: "Asian Paints" },
  { symbol: "MARUTI", name: "Maruti Suzuki" },
];
