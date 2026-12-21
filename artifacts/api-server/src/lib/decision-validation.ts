export function parseAiDecisions(raw: string): {
  marketSummary?: string;
  decisions: Array<{ symbol: string; action: "BUY" | "SELL" | "HOLD"; confidence: number; reasoning: string }>;
} {
  const text = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const parsed = JSON.parse(text) as Record<string, unknown>;
  if (!parsed || !Array.isArray(parsed.decisions) || parsed.decisions.length > 50) throw new Error("Invalid AI decisions");
  const seen = new Set<string>();
  const decisions = parsed.decisions.map((value: unknown) => {
    if (!value || typeof value !== "object") throw new Error("Invalid AI decision");
    const decision = value as Record<string, unknown>;
    if (typeof decision.symbol !== "string" || !/^[A-Z0-9&-]{1,30}$/.test(decision.symbol) ||
        !["BUY", "SELL", "HOLD"].includes(String(decision.action)) ||
        typeof decision.confidence !== "number" || !Number.isFinite(decision.confidence) ||
        decision.confidence < 0 || decision.confidence > 1 || typeof decision.reasoning !== "string" ||
        decision.reasoning.length < 1 || decision.reasoning.length > 4000 || "qty" in decision || "quantity" in decision || seen.has(decision.symbol)) {
      throw new Error("Unsafe, duplicated, or malformed AI decision");
    }
    seen.add(decision.symbol);
    return { symbol: decision.symbol, action: decision.action as "BUY" | "SELL" | "HOLD",
      confidence: decision.confidence, reasoning: decision.reasoning };
  });
  return { marketSummary: typeof parsed.marketSummary === "string" ? parsed.marketSummary.slice(0, 4000) : undefined, decisions };
}