import { Router, type IRouter } from "express";
import healthRouter from "./health";
import marketRouter from "./market";
import zerodhaRouter from "./zerodha";
import capitalRouter from "./capital";
import tradesRouter from "./trades";
import portfolioRouter from "./portfolio";
import tradingRouter from "./trading";
import ailogRouter from "./ailog";
import performanceRouter from "./performance";
import watchlistRouter from "./watchlist";
import riskSettingsRouter from "./risk-settings";

const router: IRouter = Router();

router.use(healthRouter);
router.use(marketRouter);
router.use(zerodhaRouter);
router.use(capitalRouter);
router.use(tradesRouter);
router.use(portfolioRouter);
router.use(tradingRouter);
router.use(ailogRouter);
router.use(performanceRouter);
router.use(watchlistRouter);
router.use(riskSettingsRouter);

export default router;
