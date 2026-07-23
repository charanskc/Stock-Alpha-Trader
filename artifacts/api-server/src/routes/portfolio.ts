import { Router, type IRouter } from "express";
import { db, capitalTable } from "@workspace/db";
import { getZerodhaSession, getPositions, getFunds } from "../lib/zerodha-client";

const router: IRouter = Router();

router.get("/portfolio", async (req, res): Promise<void> => {
  const capitalRows = await db.select().from(capitalTable).limit(1);
  const capital = capitalRows[0];
  const initialCapital = capital ? parseFloat(capital.initialAmount) : 0;
  const currentCapital = capital ? parseFloat(capital.currentAmount) : 0;

  const session = getZerodhaSession();

  if (!session.isConnected) {
    res.json({
      initialCapital,
      currentValue: currentCapital,
      availableCash: currentCapital,
      investedValue: 0,
      totalPnl: 0,
      totalPnlPercent: 0,
      todayPnl: 0,
      positionCount: 0,
    });
    return;
  }

  try {
    const [funds, posData] = await Promise.all([getFunds(), getPositions()]);
    const positions = posData.net.filter((p) => p.quantity > 0);
    const investedValue = positions.reduce((sum, p) => sum + p.average_price * p.quantity, 0);
    const currentValue = positions.reduce((sum, p) => sum + p.last_price * p.quantity, 0);
    const positionPnl = positions.reduce((sum, p) => sum + p.pnl, 0);
    const todayPnl = positions.reduce((sum, p) => sum + p.day_change * p.quantity, 0);
    const availableCash = funds.available?.live_balance ?? currentCapital;
    const totalValue = availableCash + currentValue;
    const totalPnl = totalValue - initialCapital;
    const totalPnlPercent = initialCapital > 0 ? (totalPnl / initialCapital) * 100 : 0;

    res.json({
      initialCapital,
      currentValue: totalValue,
      availableCash,
      investedValue,
      totalPnl,
      totalPnlPercent,
      todayPnl,
      positionCount: positions.length,
    });
  } catch (e) {
    req.log.error({ err: e }, "Portfolio fetch error");
    res.json({
      initialCapital,
      currentValue: currentCapital,
      availableCash: currentCapital,
      investedValue: 0,
      totalPnl: 0,
      totalPnlPercent: 0,
      todayPnl: 0,
      positionCount: 0,
    });
  }
});

router.get("/positions", async (req, res): Promise<void> => {
  const session = getZerodhaSession();

  if (!session.isConnected) {
    res.json([]);
    return;
  }

  try {
    const posData = await getPositions();
    const positions = posData.net.filter((p) => p.quantity > 0);

    res.json(positions.map((p) => ({
      symbol: p.tradingsymbol,
      tradingSymbol: p.tradingsymbol,
      quantity: p.quantity,
      avgPrice: p.average_price,
      currentPrice: p.last_price,
      pnl: p.pnl,
      pnlPercent: p.average_price > 0 ? ((p.last_price - p.average_price) / p.average_price) * 100 : 0,
      value: p.last_price * p.quantity,
      dayChange: p.day_change,
      dayChangePercent: p.day_change_percentage,
    })));
  } catch (e) {
    req.log.error({ err: e }, "Positions fetch error");
    res.json([]);
  }
});

export default router;
