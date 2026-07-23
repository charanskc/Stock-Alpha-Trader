import { AppLayout } from "@/components/layout/AppLayout";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { 
  useGetPortfolio, 
  useGetPositions, 
  useGetTradingStatus,
  useGetAiLog 
} from "@workspace/api-client-react";
import { formatCurrency, formatPercent, cn, formatTime } from "@/lib/utils";
import { Activity, ArrowUpRight, ArrowDownRight, Briefcase, IndianRupee, Bot } from "lucide-react";

export default function Dashboard() {
  const { data: portfolio } = useGetPortfolio({
    query: { refetchInterval: 60000 }
  });
  
  const { data: positions } = useGetPositions({
    query: { refetchInterval: 60000 }
  });

  const { data: status } = useGetTradingStatus({
    query: { refetchInterval: 5000 }
  });

  const { data: aiLog } = useGetAiLog({ limit: 5 }, {
    query: { refetchInterval: 10000 }
  });

  const isProfitable = (portfolio?.totalPnl || 0) >= 0;
  const isTodayProfitable = (portfolio?.todayPnl || 0) >= 0;

  return (
    <AppLayout>
      <div className="flex flex-col gap-6">
        <div className="flex items-center justify-between">
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <Activity className="text-primary" /> System Overview
          </h1>
          <div className="flex items-center gap-3 font-mono text-sm">
            <span className="text-muted-foreground">ENGINE:</span>
            {status?.status === 'running' ? (
              <Badge variant="success" className="animate-pulse">RUNNING</Badge>
            ) : status?.status === 'paused' ? (
              <Badge variant="warning">PAUSED</Badge>
            ) : (
              <Badge variant="secondary">IDLE</Badge>
            )}
          </div>
        </div>

        {/* TOP METRICS */}
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          <Card className="bg-card/50 border-border">
            <CardContent className="p-6">
              <div className="flex flex-row items-center justify-between space-y-0 pb-2">
                <p className="text-xs font-mono text-muted-foreground">NET LIQUIDITY</p>
                <IndianRupee className="h-4 w-4 text-muted-foreground" />
              </div>
              <div className="text-2xl font-bold font-mono">
                {formatCurrency(portfolio?.currentValue)}
              </div>
              <p className="text-xs text-muted-foreground mt-1 font-mono">
                Avail: {formatCurrency(portfolio?.availableCash)}
              </p>
            </CardContent>
          </Card>

          <Card className="bg-card/50 border-border">
            <CardContent className="p-6">
              <div className="flex flex-row items-center justify-between space-y-0 pb-2">
                <p className="text-xs font-mono text-muted-foreground">TOTAL P&L</p>
                {isProfitable ? <ArrowUpRight className="h-4 w-4 text-success" /> : <ArrowDownRight className="h-4 w-4 text-destructive" />}
              </div>
              <div className={cn(
                "text-2xl font-bold font-mono",
                isProfitable ? "text-success glow-text-success" : "text-destructive glow-text-danger"
              )}>
                {formatCurrency(portfolio?.totalPnl)}
              </div>
              <p className={cn("text-xs mt-1 font-mono", isProfitable ? "text-success" : "text-destructive")}>
                {formatPercent(portfolio?.totalPnlPercent)}
              </p>
            </CardContent>
          </Card>

          <Card className="bg-card/50 border-border">
            <CardContent className="p-6">
              <div className="flex flex-row items-center justify-between space-y-0 pb-2">
                <p className="text-xs font-mono text-muted-foreground">TODAY'S P&L</p>
                {isTodayProfitable ? <ArrowUpRight className="h-4 w-4 text-success" /> : <ArrowDownRight className="h-4 w-4 text-destructive" />}
              </div>
              <div className={cn(
                "text-2xl font-bold font-mono",
                isTodayProfitable ? "text-success glow-text-success" : "text-destructive glow-text-danger"
              )}>
                {formatCurrency(portfolio?.todayPnl)}
              </div>
              <p className="text-xs text-muted-foreground mt-1 font-mono">
                Trades today: {status?.tradesCount || 0}
              </p>
            </CardContent>
          </Card>

          <Card className="bg-card/50 border-border">
            <CardContent className="p-6">
              <div className="flex flex-row items-center justify-between space-y-0 pb-2">
                <p className="text-xs font-mono text-muted-foreground">ACTIVE POSITIONS</p>
                <Briefcase className="h-4 w-4 text-muted-foreground" />
              </div>
              <div className="text-2xl font-bold font-mono">
                {portfolio?.positionCount || 0}
              </div>
              <p className="text-xs text-muted-foreground mt-1 font-mono">
                Invested: {formatCurrency(portfolio?.investedValue)}
              </p>
            </CardContent>
          </Card>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* ACTIVE POSITIONS */}
          <Card className="lg:col-span-2 bg-card/50 border-border flex flex-col">
            <CardHeader className="border-b border-border/50 pb-4">
              <CardTitle className="text-sm font-mono text-muted-foreground flex items-center gap-2">
                <Briefcase size={16} />
                CURRENT POSITIONS
              </CardTitle>
            </CardHeader>
            <CardContent className="p-0 flex-1 overflow-auto">
              <Table>
                <TableHeader>
                  <TableRow className="border-border/50 hover:bg-transparent">
                    <TableHead>SYMBOL</TableHead>
                    <TableHead className="text-right">QTY</TableHead>
                    <TableHead className="text-right">AVG</TableHead>
                    <TableHead className="text-right">LTP</TableHead>
                    <TableHead className="text-right">P&L</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {positions?.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={5} className="text-center text-muted-foreground h-24">
                        No active positions
                      </TableCell>
                    </TableRow>
                  ) : (
                    positions?.map((pos) => {
                      const posProfitable = pos.pnl >= 0;
                      return (
                        <TableRow key={pos.symbol} className="border-border/50">
                          <TableCell className="font-bold text-foreground">{pos.symbol}</TableCell>
                          <TableCell className="text-right">{pos.quantity}</TableCell>
                          <TableCell className="text-right">{formatCurrency(pos.avgPrice)}</TableCell>
                          <TableCell className="text-right">{formatCurrency(pos.currentPrice)}</TableCell>
                          <TableCell className={cn(
                            "text-right font-bold",
                            posProfitable ? "text-success" : "text-destructive"
                          )}>
                            <div>{formatCurrency(pos.pnl)}</div>
                            <div className="text-[10px]">{formatPercent(pos.pnlPercent)}</div>
                          </TableCell>
                        </TableRow>
                      );
                    })
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>

          {/* LIVE AI FEED MINIFIED */}
          <Card className="bg-card/50 border-border flex flex-col">
            <CardHeader className="border-b border-border/50 pb-4">
              <CardTitle className="text-sm font-mono text-primary flex items-center gap-2 glow-text-primary">
                <Bot size={16} />
                LIVE THOUGHT STREAM
              </CardTitle>
            </CardHeader>
            <CardContent className="p-4 flex-1 overflow-auto space-y-4">
              {aiLog?.length === 0 ? (
                <div className="text-center text-muted-foreground text-sm py-8 font-mono">
                  Silence on the wire...
                </div>
              ) : (
                aiLog?.map((log) => (
                  <div key={log.id} className="border-l-2 border-primary/30 pl-3 py-1 space-y-1">
                    <div className="flex justify-between items-start text-xs font-mono">
                      <span className="text-muted-foreground">{formatTime(log.createdAt)}</span>
                      <Badge variant="outline" className="text-[10px] border-border/50 text-muted-foreground">
                        {log.eventType.replace('_', ' ').toUpperCase()}
                      </Badge>
                    </div>
                    {log.symbol && <div className="text-xs font-bold text-foreground">{log.symbol}</div>}
                    <div className="text-xs text-muted-foreground line-clamp-2">
                      {log.analysis}
                    </div>
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </AppLayout>
  );
}
