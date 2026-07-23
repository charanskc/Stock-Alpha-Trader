import { Router, type IRouter } from "express";
import { getNSEMarketStatus } from "../lib/market-utils";

const router: IRouter = Router();

router.get("/market/status", async (_req, res): Promise<void> => {
  res.json(getNSEMarketStatus());
});

export default router;
