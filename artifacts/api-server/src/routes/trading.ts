import { Router, type IRouter } from "express";
import { getEngineState, startEngine, stopEngine } from "../lib/trading-engine";
import { StartTradingBody } from "@workspace/api-zod";

const router: IRouter = Router();

router.get("/trading/status", async (_req, res): Promise<void> => {
  res.json(getEngineState());
});

router.post("/trading/start", async (req, res): Promise<void> => {
  const parsed = StartTradingBody.safeParse(req.body ?? {});
  if (!parsed.success || (parsed.data.capitalAmount !== undefined && (!Number.isFinite(parsed.data.capitalAmount) || parsed.data.capitalAmount <= 0))) {
    res.status(400).json({ error: "capitalAmount must be finite and positive" });
    return;
  }
  const capitalAmount = parsed.data.capitalAmount;

  try {
    await startEngine(capitalAmount);
    res.json(getEngineState());
  } catch (e) {
    res.status(400).json({ error: String(e) });
  }
});

router.post("/trading/stop", async (_req, res): Promise<void> => {
  await stopEngine("User requested stop");
  res.json(getEngineState());
});

export default router;
