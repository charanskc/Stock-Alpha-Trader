import { afterEach, describe, expect, test, vi } from "vitest";
import { parseAiDecisions } from "../lib/decision-validation";
import { getOrderStatus, getZerodhaSession, publishTradeSignal, validateExecutionConfig } from "../lib/execution-client";

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

const decision = { symbol: "INFY", action: "BUY", confidence: 0.89, reasoning: "Positive earnings" };

describe("AI output validation", () => {
  test("accepts direction-only JSON and fenced JSON", () => {
    const json = JSON.stringify({ decisions: [decision] });
    expect(parseAiDecisions(json).decisions[0]).toEqual(decision);
    expect(parseAiDecisions("```json\n" + json + "\n```").decisions).toHaveLength(1);
  });
  test.each([{ ...decision, confidence: null }, { ...decision, action: "DELETE" },
    { ...decision, qty: 100 }, { ...decision, confidence: 1.1 }])("rejects unsafe output %j", invalid => {
    expect(() => parseAiDecisions(JSON.stringify({ decisions: [invalid] }))).toThrow();
  });
  test("rejects repeated or conflicting symbols", () => {
    expect(() => parseAiDecisions(JSON.stringify({ decisions: [decision, { ...decision, action: "SELL" }] }))).toThrow();
  });
});

describe("remote-only execution client", () => {
  function configure() {
    vi.stubEnv("EXECUTION_API_TOKEN", "x".repeat(32));
    vi.stubEnv("EXECUTION_SERVICE_URL", "http://127.0.0.1:8787");
    vi.stubEnv("TRADING_MODE", "paper");
  }
  test("paper default and fail-fast secrets", () => {
    configure();
    expect(validateExecutionConfig().mode).toBe("paper");
    vi.stubEnv("EXECUTION_API_TOKEN", "");
    expect(validateExecutionConfig).toThrow();
  });
  test("requires secure transport outside loopback", () => {
    configure();
    vi.stubEnv("EXECUTION_SERVICE_URL", "http://public.example");
    vi.stubEnv("EXECUTION_ALLOW_PRIVATE_HTTP", "false");
    expect(validateExecutionConfig).toThrow();
  });
  test("publishes a stable ID without broker calls", async () => {
    configure();
    const fetch = vi.fn().mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", fetch);
    const signal = { trade_id: "test-trade-001", ...decision, action: "BUY" as const, qty: 10,
      reference_price: 100, stop_loss: 95, target: 110, timestamp: "2026-10-30T05:00:00Z" };
    expect(await publishTradeSignal(signal)).toBe(signal.trade_id);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toBe("http://127.0.0.1:8787/signals");
  });
  test("rejects mode mismatch", async () => {
    configure();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ mode: "live" }))));
    await expect(getZerodhaSession()).rejects.toThrow("mode mismatch");
  });
  test("does not blindly retry publication timeouts", async () => {
    configure();
    const fetch = vi.fn().mockRejectedValue(new Error("timeout"));
    vi.stubGlobal("fetch", fetch);
    await expect(publishTradeSignal({} as never)).rejects.toThrow("timeout");
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  test("maps confirmed cumulative fill status", async () => {
    configure();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      state: "filled", order: { qty: 10, filled_qty: 10, average_price: 100 },
    }))));
    expect(await getOrderStatus("test-trade-001")).toMatchObject({ status: "COMPLETE", filledQuantity: 10 });
  });
});