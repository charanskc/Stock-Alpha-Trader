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
  useUpdateCapital
} from "@workspace/api-client-react";
import { Settings as SettingsIcon, Shield, Power, Link2, LogOut, Info } from "lucide-react";
import { useState, useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { 
  getGetTradingStatusQueryKey, 
  getGetZerodhaStatusQueryKey,
  getGetCapitalQueryKey
} from "@workspace/api-client-react";

export default function Settings() {
  const { toast } = useToast();
  const queryClient = useQueryClient();

  // Queries
  const { data: status } = useGetTradingStatus({ query: { refetchInterval: 5000 } });
  const { data: zStatus } = useGetZerodhaStatus();
  const { data: loginUrl } = useGetZerodhaLoginUrl({ query: { enabled: !zStatus?.isConnected } });
  const { data: capital } = useGetCapital();

  // Mutations
  const startTrading = useStartTrading();
  const stopTrading = useStopTrading();
  const connectZerodha = useConnectZerodha();
  const updateCapital = useUpdateCapital();

  // Local State
  const [requestToken, setRequestToken] = useState("");
  const [capitalInput, setCapitalInput] = useState("");

  // Sync capital input
  useEffect(() => {
    if (capital?.currentAmount) {
      setCapitalInput(capital.currentAmount.toString());
    }
  }, [capital?.currentAmount]);

  const handleConnect = () => {
    if (!requestToken) return;
    connectZerodha.mutate({ data: { requestToken } }, {
      onSuccess: () => {
        toast({ title: "Connected", description: "Successfully connected to Zerodha" });
        setRequestToken("");
        queryClient.invalidateQueries({ queryKey: getGetZerodhaStatusQueryKey() });
      },
      onError: (err) => {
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

  return (
    <AppLayout>
      <div className="flex flex-col gap-6 max-w-4xl mx-auto">
        <div className="flex items-center justify-between">
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <SettingsIcon className="text-primary" /> Configuration
          </h1>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {/* ENGINE CONTROLS */}
          <Card className="bg-card/50 border-border md:col-span-2">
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
                    ? "The AI is currently analyzing markets and managing positions autonomously." 
                    : "The engine is halted. No new trades will be executed."}
                </p>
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
                      <span className="text-success glow-text-success flex items-center gap-1">Connected to {zStatus.userName || "Kite"}</span>
                    ) : (
                      <span className="text-destructive">Disconnected</span>
                    )}
                  </div>
                </div>
                {zStatus?.isConnected && (
                  <Badge variant="outline" className="border-success text-success">VERIFIED</Badge>
                )}
              </div>

              {!zStatus?.isConnected && (
                <div className="space-y-4">
                  <div className="bg-primary/10 border border-primary/20 p-3 rounded text-xs text-primary flex items-start gap-2">
                    <Info size={16} className="shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <p>Click login to open Zerodha in a new tab. After logging in, Zerodha will redirect you back — copy the <code className="bg-black/30 px-1 rounded">request_token</code> from the redirect URL and paste it below.</p>
                      <p className="text-yellow-400/80">⚠ If the button doesn't open a new tab, copy the URL below and paste it into a new browser tab manually.</p>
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
              )}
            </CardContent>
          </Card>

          {/* RISK MANAGEMENT */}
          <Card className="bg-card/50 border-border flex flex-col">
            <CardHeader className="border-b border-border/50">
              <CardTitle className="flex items-center gap-2 font-mono text-warning">
                <Shield className="text-warning" /> RISK MANAGEMENT
              </CardTitle>
              <CardDescription className="font-mono text-xs">Capital Allocation</CardDescription>
            </CardHeader>
            <CardContent className="p-6 flex-1 space-y-6">
              <div className="space-y-4">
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
                    Maximum amount the AI is authorized to utilize across all active positions.
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>
        </div>
      </div>
    </AppLayout>
  );
}

// Temporary import for the icon used above
import { ArrowUpRight } from "lucide-react";
