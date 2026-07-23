import { Router, type IRouter } from "express";
import {
  getZerodhaSession,
  getLoginUrl,
  generateAccessToken,
  clearZerodhaSession,
} from "../lib/zerodha-client";
import { ConnectZerodhaBody } from "@workspace/api-zod";

const router: IRouter = Router();

router.get("/zerodha/login-url", async (req, res): Promise<void> => {
  try {
    const url = getLoginUrl();
    res.json({ url });
  } catch (e) {
    req.log.warn({ err: e }, "Cannot generate Zerodha login URL");
    res.status(400).json({ error: String(e) });
  }
});

router.get("/zerodha/status", async (_req, res): Promise<void> => {
  const session = getZerodhaSession();
  res.json({
    isConnected: session.isConnected,
    userId: session.userId,
    userName: session.userName,
    expiresAt: session.expiresAt?.toISOString() ?? null,
    apiConfigured: session.apiConfigured,
  });
});

router.post("/zerodha/connect", async (req, res): Promise<void> => {
  const parsed = ConnectZerodhaBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  try {
    const { userId, userName } = await generateAccessToken(parsed.data.requestToken);
    res.json({
      isConnected: true,
      userId,
      userName,
      expiresAt: new Date().toISOString(),
      apiConfigured: true,
    });
  } catch (e) {
    req.log.error({ err: e }, "Zerodha connect failed");
    res.status(400).json({ error: String(e) });
  }
});

router.post("/zerodha/disconnect", async (_req, res): Promise<void> => {
  clearZerodhaSession();
  res.json({
    isConnected: false,
    userId: null,
    userName: null,
    expiresAt: null,
    apiConfigured: !!(process.env.ZERODHA_API_KEY && process.env.ZERODHA_API_SECRET),
  });
});

export default router;
