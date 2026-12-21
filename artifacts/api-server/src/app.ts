import dns from "dns";
// Force IPv4 for all outbound connections — Zerodha's IP whitelist is IPv4-only
// and GCP/Replit may otherwise connect over IPv6 (a different address entirely)
dns.setDefaultResultOrder("ipv4first");

import express, { type Express } from "express";
import cors from "cors";
import pinoHttp from "pino-http";
import router from "./routes";
import { logger } from "./lib/logger";
import { startMISReconciliationWatcher } from "./lib/mis-reconciliation";
import { validateExecutionConfig } from "./lib/execution-client";
import { createHash, timingSafeEqual } from "node:crypto";

const executionConfig = validateExecutionConfig();
const app: Express = express();

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
app.use(cors(executionConfig.mode === "live" ? { origin: (process.env.ALLOWED_ORIGINS ?? "").split(",").filter(Boolean) } : {}));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use("/api", (req, res, next) => {
  if (executionConfig.mode === "live") {
    const supplied = createHash("sha256").update(req.headers.authorization ?? "").digest();
    const expected = createHash("sha256").update(`Bearer ${process.env.CONTROL_API_TOKEN}`).digest();
    if (!timingSafeEqual(supplied, expected)) {
      res.status(401).json({ error: "Live API requires authenticated access" });
      return;
    }
  }
  next();
}, router);

startMISReconciliationWatcher();

export default app;
