import { Router, type IRouter } from "express";
import https from "https";
import { HealthCheckResponse } from "@workspace/api-zod";

const router: IRouter = Router();

router.get("/healthz", (_req, res) => {
  const data = HealthCheckResponse.parse({ status: "ok" });
  res.json(data);
});

// Returns this server's outbound IPv4 address — use this after deployment
// to know exactly which IP to whitelist on Zerodha's developer console
router.get("/myip", (_req, res) => {
  https.get("https://api.ipify.org", (resp) => {
    let ip = "";
    resp.on("data", (chunk) => { ip += chunk; });
    resp.on("end", () => res.json({ ip: ip.trim() }));
  }).on("error", (e) => res.status(500).json({ error: String(e) }));
});

export default router;
