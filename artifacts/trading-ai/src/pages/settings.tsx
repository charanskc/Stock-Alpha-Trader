import { AppLayout } from "@/components/layout/AppLayout";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { 
  useGetTradingStatus, 
  useStartTrading, 
  useStopTrading,
  useGetZerodhaStatus,
  useGetZerodhaLoginUrl,
  useConnectZerodha,
  useGetCapital,
  useUpdateCapital,
  getGetTradingStatusQueryKey, 
  getGetZerodhaStatusQueryKey,
  getGetCapitalQueryKey
} from "@workspace/api-client-react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Settings as SettingsIcon, Shield, Power, Link2, LogOut, Info, ArrowUpRight, AlertTriangle } from "lucide-react";
import { useState, useEffect } from "react";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

interface RiskSettings {
  stopLossPercent: number;
  maxDailyLossPercent: number;
  maxPositionPercent: number;
  maxConcurrentPositions: number;
  minConfidence: number;
  takeProfitPercent: number;
  maxTradesPerDay: number;
}

function useRiskSettings() {
  return useQuery<RiskSettings>({
    queryKey: ["risk-settings"],
    queryFn: async () => {
      const res = await fetch(`${BASE}/api/risk-settings`);
      return res.json();
    },
  });
}

function useUpdateRiskSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (data: Partial<RiskSettings>) => {
      const res = await fetch(`${BASE}/api/risk-settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      return res.json();
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["risk-settings"] }),
  });
}

export default function Settings() {
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const { data: status } = useGetTradingStatus({ query: { refetchInterval: 5000 } });
  const { data: zStatus } = useGetZerodhaStatus();
  const { data: loginUrl } = useGetZerodhaLoginUrl({ query: { enabled: !zStatus?.isConnected } });
  const { data: capital } = useGetCapital();
  const { data: risk } = useRiskSettings();

  const startTrading = useStartTrading();
  const stopTrading = useStopTrading();
  const connectZerodha = useConnectZerodha();
  const updateCapital = useUpdateCapital();
  const updateRisk = useUpdateRiskSettings();

  const [requestToken, setRequestToken] = useState("");
  const [capitalInput, setCapitalInput] = useState("");
  const [riskForm, setRiskForm] = useState<RiskSettings>({
    stopLossPercent: 2,
    maxDailyLossPercent: 3,
    maxPositionPercent: 20,
    maxConcurrentPositions: 3,
    minConfidence: 0.65,
    takeProfitPercent: 1.5,
    maxTradesPerDay: 10,
  });

  useEffect(() => {
    if (capital?.currentAmount) setCapitalInput(capital.currentAmount.toString());
  }, [capital?.currentAmount]);

  useEffect(() => {
    if (risk) setRiskForm(risk);
  }, [risk]);

  const handleConnect = () => {
    if (!requestToken) return;
    connectZerodha.mutate({ data: { requestToken } }, {
      onSuccess: () => {
        toast({ title: "Connected", description: "Successfully connected to Zerodha" });
        setRequestToken("");
        queryClient.invalidateQueries({ queryKey: getGetZerodhaStatusQueryKey() });
      },
      onError: () => {
        toast({ variant: "destructive", title: "Connection Failed", description: "Invalid request token or API error" });
      }
    });
  };

  const handleUpdateCapital = () => {
    const amount = parseFloat(capitalInput);
    if (isNaN(amount) || amount <= 0) return;
    updateCapital.mutate({ data: { amount } }, {
      onSuccess: () => {
        toast({ title: "Capital Updated", description: `Trading capital set to ₹${amount}` });
        queryClient.invalidateQueries({ queryKey: getGetCapitalQueryKey() });
      }
    });
  };

  const handleSaveRisk = () => {
    updateRisk.mutate(riskForm, {
      onSuccess: () => toast({ title: "Risk Settings Saved", description: "Safety parameters updated." }),
      onError: () => toast({ variant: "destructive", title: "Save Failed", description: "Could not update risk settings." }),
    });
  };

  const handleToggleEngine = () => {
    if (status?.isRunning) {
      stopTrading.mutate(undefined, {
        onSuccess: () => {
          toast({ title: "Engine Stopped", description: "AI trading engine has been halted." });
          queryClient.invalidateQueries({ queryKey: getGetTradingStatusQueryKey() });
        }
      });
    } else {
      if (!zStatus?.isConnected) {
        toast({ variant: "destructive", title: "Cannot start", description: "Please connect to Zerodha first." });
        return;
      }
      startTrading.mutate({ data: { capitalAmount: parseFloat(capitalInput) || undefined } }, {
        onSuccess: () => {
          toast({ title: "Engine Started", description: "AI is now actively monitoring markets." });
          queryClient.invalidateQueries({ queryKey: getGetTradingStatusQueryKey() });
        }
      });
    }
  };

  const riskField = (
    key: keyof RiskSettings,
    label: string,
    hint: string,
    min: number,
    max: number,
    step = 0.5,
  ) => (
    <div className="space-y-1">
      <div className="flex justify-between items-center">
        <Label className="font-mono text-xs text-muted-foreground">{label}</Label>
        <span className="font-mono text-xs text-primary font-bold">{riskForm[key]}</span>
      </div>
      <Input
        type="number"
        min={min}
        max={max}
        step={step}
        value={riskForm[key]}
        onChange={(e) => setRiskForm((f) => ({ ...f, [key]: parseFloat(e.target.value) || 0 }))}
        className="font-mono bg-background text-sm h-8"
      />
      <p className="text-[11px] text-muted-foreground">{hint}</p>
    </div>
  );

  return (
    <AppLayout>
      <div className="flex flex-col gap-6 max-w-4xl mx-auto">
        <div className="flex items-center justify-between">
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <SettingsIcon className="text-primary" /> Configuration
          </h1>
        </div>

        {/* ENGINE CONTROLS */}
        <Card className="bg-card/50 border-border">
          <CardHeader className="border-b border-border/50">
            <CardTitle className="flex items-center gap-2 font-mono">
              <Power className="text-primary" /> AI TRADING ENGINE
            </CardTitle>
          </CardHeader>
          <CardContent className="p-6 flex flex-col md:flex-row items-center justify-between gap-6">
            <div className="space-y-2">
              <div className="flex items-center gap-3 font-mono">
                <span className="text-muted-foreground">STATUS:</span>
                {status?.isRunning ? (
                  <Badge variant="success" className="animate-pulse shadow-[0_0_10px_rgba(57,255,20,0.5)]">ONLINE</Badge>
                ) : (
                  <Badge variant="secondary">OFFLINE</Badge>
                )}
              </div>
              <p className="text-sm text-muted-foreground font-mono">
                {status?.isRunning
                  ? "AI is actively analyzing markets and managing positions."
                  : "Engine halted. No new trades will be executed."}
              </p>
              {status?.lastAction && (
                <p className="text-xs text-primary/70 font-mono truncate max-w-xs">↳ {status.lastAction}</p>
              )}
            </div>
            <Button
              size="lg"
              variant={status?.isRunning ? "destructive" : "default"}
              onClick={handleToggleEngine}
              disabled={startTrading.isPending || stopTrading.isPending}
              className="w-full md:w-auto font-mono tracking-widest min-w-[200px]"
            >
              {status?.isRunning ? "HALT ENGINE" : "ENGAGE ENGINE"}
            </Button>
          </CardContent>
        </Card>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {/* BROKER CONNECTION */}
          <Card className="bg-card/50 border-border flex flex-col">
            <CardHeader className="border-b border-border/50">
              <CardTitle className="flex items-center gap-2 font-mono">
                <Link2 className="text-primary" /> BROKER CONNECTION
              </CardTitle>
              <CardDescription className="font-mono text-xs">Zerodha Kite API Integration</CardDescription>
            </CardHeader>
            <CardContent className="p-6 flex-1 space-y-6">
              <div className="flex items-center justify-between p-4 bg-secondary/20 rounded border border-border/50">
                <div className="space-y-1">
                  <div className="text-sm font-mono text-muted-foreground">STATUS</div>
                  <div className="font-bold flex items-center gap-2">
                    {zStatus?.isConnected ? (
                      <span className="text-success glow-text-success">Connected to {zStatus.userName || "Kite"}</span>
                    ) : (
                      <span className="text-destructive">Disconnected</span>
                    )}
                  </div>
                </div>
                {zStatus?.isConnected && (
                  <Badge variant="outline" className="border-success text-success">VERIFIED</Badge>
                )}
              </div>

              {!zStatus?.isConnected ? (
                <div className="space-y-4">
                  <div className="bg-primary/10 border border-primary/20 p-3 rounded text-xs text-primary flex items-start gap-2">
                    <Info size={16} className="shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <p>Click login to open Zerodha in a new tab. After logging in, copy the <code className="bg-black/30 px-1 rounded">request_token</code> from the redirect URL and paste it below.</p>
                      <p className="text-yellow-400/80">⚠ If button doesn't open, copy the URL below and paste it into a new browser tab.</p>
                    </div>
                  </div>

                  {loginUrl?.url && (
                    <div className="space-y-2">
                      <Button
                        variant="outline"
                        className="w-full border-primary/50 text-primary hover:bg-primary/10"
                        onClick={() => window.open(loginUrl.url, '_blank', 'noopener,noreferrer')}
                      >
                        Open Zerodha Login <ArrowUpRight className="ml-2 h-4 w-4" />
                      </Button>
                      <div className="flex items-center gap-2">
                        <Input
                          readOnly
                          value={loginUrl.url}
                          className="font-mono text-xs bg-black/30 text-muted-foreground border-border/30"
                        />
                        <Button
                          size="sm"
                          variant="ghost"
                          className="shrink-0 text-xs"
                          onClick={() => {
                            navigator.clipboard.writeText(loginUrl.url);
                            toast({ title: "Copied", description: "Login URL copied to clipboard" });
                          }}
                        >
                          Copy
                        </Button>
                      </div>
                    </div>
                  )}

                  <div className="space-y-2">
                    <Label htmlFor="requestToken" className="font-mono text-xs">REQUEST TOKEN</Label>
                    <div className="flex gap-2">
                      <Input
                        id="requestToken"
                        value={requestToken}
                        onChange={(e) => setRequestToken(e.target.value)}
                        placeholder="Paste token here..."
                        className="font-mono bg-background"
                      />
                      <Button onClick={handleConnect} disabled={!requestToken || connectZerodha.isPending}>
                        Connect
                      </Button>
                    </div>
                  </div>
                </div>
              ) : (
                <Button
                  variant="outline"
                  className="w-full border-destructive/50 text-destructive hover:bg-destructive/10"
                  onClick={() => {
                    fetch(`${BASE}/api/zerodha/disconnect`, { method: "POST" }).then(() => {
                      queryClient.invalidateQueries({ queryKey: getGetZerodhaStatusQueryKey() });
                      toast({ title: "Disconnected", description: "Zerodha session ended." });
                    });
                  }}
                >
                  <LogOut className="mr-2 h-4 w-4" /> Disconnect
                </Button>
              )}
            </CardContent>
          </Card>

          {/* CAPITAL */}
          <Card className="bg-card/50 border-border flex flex-col">
            <CardHeader className="border-b border-border/50">
              <CardTitle className="flex items-center gap-2 font-mono text-warning">
                <Shield className="text-warning" /> CAPITAL ALLOCATION
              </CardTitle>
              <CardDescription className="font-mono text-xs">Maximum funds the AI can deploy</CardDescription>
            </CardHeader>
            <CardContent className="p-6 flex-1 space-y-4">
              <div className="space-y-2">
                <Label htmlFor="capital" className="font-mono text-xs text-muted-foreground">ALLOCATED CAPITAL (₹)</Label>
                <div className="flex gap-2">
                  <Input
                    id="capital"
                    type="number"
                    value={capitalInput}
                    onChange={(e) => setCapitalInput(e.target.value)}
                    className="font-mono text-lg font-bold bg-background text-foreground"
                  />
                  <Button variant="outline" onClick={handleUpdateCapital} disabled={updateCapital.isPending}>
                    Update
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground font-mono">
                  AI will never deploy more than this amount across all positions combined.
                </p>
              </div>
              {risk && capitalInput && (
                <div className="bg-secondary/20 rounded p-3 space-y-1 text-xs font-mono border border-border/30">
                  <div className="text-muted-foreground mb-1">DERIVED LIMITS</div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Max per position</span>
                    <span className="text-foreground">₹{(parseFloat(capitalInput) * risk.maxPositionPercent / 100).toFixed(0)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Daily loss cap</span>
                    <span className="text-destructive">₹{(parseFloat(capitalInput) * risk.maxDailyLossPercent / 100).toFixed(0)}</span>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        {/* RISK MANAGEMENT */}
        <Card className="bg-card/50 border-border">
          <CardHeader className="border-b border-border/50">
            <CardTitle className="flex items-center gap-2 font-mono text-destructive">
              <AlertTriangle className="text-destructive" /> RISK MANAGEMENT
            </CardTitle>
            <CardDescription className="font-mono text-xs">
              Safety guardrails — these limits are enforced automatically by the engine
            </CardDescription>
          </CardHeader>
          <CardContent className="p-6">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 mb-6">
              {riskField(
                "stopLossPercent",
                "STOP-LOSS (%)",
                "Auto-sell any position that drops this % below entry price.",
                0.5, 10, 0.5
              )}
              {riskField(
                "maxDailyLossPercent",
                "MAX DAILY LOSS (%)",
                "Engine shuts down automatically if total day loss exceeds this % of capital.",
                1, 20, 0.5
              )}
              {riskField(
                "maxPositionPercent",
                "MAX POSITION SIZE (%)",
                "Maximum % of total capital deployed in any single stock.",
                5, 50, 5
              )}
              {riskField(
                "maxConcurrentPositions",
                "MAX OPEN POSITIONS",
                "AI will not open new positions beyond this count.",
                1, 10, 1
              )}
              {riskField(
                "minConfidence",
                "MIN AI CONFIDENCE (0–1)",
                "Trades below this confidence score are skipped entirely.",
                0.5, 0.99, 0.05
              )}
              {riskField(
                "takeProfitPercent",
                "TAKE PROFIT %",
                "Auto-sell a position when it gains this percentage. Locks in profits automatically.",
                0.5, 10, 0.25
              )}
              {riskField(
                "maxTradesPerDay",
                "MAX TRADES PER DAY",
                "Engine stops placing new orders once this many trades are executed today.",
                1, 50, 1
              )}
            </div>

            <div className="flex flex-col sm:flex-row gap-3 items-start sm:items-center justify-between border-t border-border/50 pt-4">
              <p className="text-xs text-muted-foreground font-mono max-w-md">
                ⚠ Changes take effect on the next scan cycle. Stop-loss and circuit breaker run on every scan, independent of Claude's decisions.
              </p>
              <Button
                onClick={handleSaveRisk}
                disabled={updateRisk.isPending}
                className="font-mono tracking-wide shrink-0"
              >
                {updateRisk.isPending ? "SAVING..." : "SAVE RISK SETTINGS"}
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    </AppLayout>
  );
}
