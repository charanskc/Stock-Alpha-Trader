import { Router, type IRouter } from "express";
import { getZerodhaSession, getQuotes, NSE_WATCHLIST } from "../lib/zerodha-client";

const router: IRouter = Router();

router.get("/watchlist", async (req, res): Promise<void> => {
  const session = await getZerodhaSession();

  if (!session.isConnected) {
    res.status(503).json({ error: "Execution market data unavailable" });
    return;
  }

  try {
    const kiteSymbols = NSE_WATCHLIST.map((s) => `NSE:${s.symbol}`);
    const quotes = await getQuotes(kiteSymbols);

    const watchlist = NSE_WATCHLIST.map((stock) => {
      const q = quotes[`NSE:${stock.symbol}`];
      if (!q) return null;
      return {
        symbol: stock.symbol,
        name: stock.name,
        currentPrice: q.last_price,
        change: q.net_change,
        changePercent: q.change,
        volume: q.volume,
        high: q.ohlc.high,
        low: q.ohlc.low,
        open: q.ohlc.open,
      };
    }).filter(Boolean);

    res.json(watchlist);
  } catch (e) {
    req.log.error({ err: e }, "Watchlist fetch error");
    res.status(500).json({ error: "Failed to fetch watchlist" });
  }
});

export default router;
