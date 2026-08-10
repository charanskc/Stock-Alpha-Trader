/**
 * Cloudflare Worker — Kite Connect API Proxy
 *
 * Forwards all requests from our trading bot to api.kite.trade.
 * This gives us a stable outbound IP (Cloudflare's) so Zerodha's
 * IP whitelist never needs to change when Replit restarts.
 *
 * Deploy: https://workers.cloudflare.com
 * Route:  workers.dev subdomain (free plan is fine)
 */

const KITE_BASE = "https://api.kite.trade";

// Set this to your trading bot's Replit domain to block other callers
// e.g. "my-bot.replit.app"  — leave empty to allow any caller (less secure)
const ALLOWED_ORIGIN = "";

export default {
  async fetch(request) {
    // CORS preflight
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(request) });
    }

    // Optional origin check
    if (ALLOWED_ORIGIN) {
      const origin = request.headers.get("origin") || request.headers.get("referer") || "";
      if (!origin.includes(ALLOWED_ORIGIN)) {
        return new Response("Forbidden", { status: 403 });
      }
    }

    const url = new URL(request.url);
    // Strip the worker path prefix and forward the rest to Kite
    const kitePath = url.pathname + url.search;
    const kiteUrl = KITE_BASE + kitePath;

    // Forward the request with all original headers
    const proxyRequest = new Request(kiteUrl, {
      method: request.method,
      headers: request.headers,
      body: ["GET", "HEAD"].includes(request.method) ? undefined : request.body,
      redirect: "follow",
    });

    const response = await fetch(proxyRequest);

    // Forward the response back with CORS headers added
    const newHeaders = new Headers(response.headers);
    const ch = corsHeaders(request);
    for (const [k, v] of Object.entries(ch)) newHeaders.set(k, v);

    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: newHeaders,
    });
  },
};

function corsHeaders(request) {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,PUT,DELETE,OPTIONS",
    "Access-Control-Allow-Headers": request.headers.get("Access-Control-Request-Headers") || "*",
  };
}
