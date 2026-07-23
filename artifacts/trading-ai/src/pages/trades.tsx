import { AppLayout } from "@/components/layout/AppLayout";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useListTrades } from "@workspace/api-client-react";
import { formatCurrency, formatDate, formatTime, cn } from "@/lib/utils";
import { History, Target } from "lucide-react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";

export default function Trades() {
  const { data: tradeList, isLoading } = useListTrades({ limit: 100 });

  return (
    <AppLayout>
      <div className="flex flex-col gap-6">
        <div className="flex items-center justify-between">
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <History className="text-primary" /> Trade History
          </h1>
        </div>

        <Card className="bg-card/50 border-border">
          <CardHeader className="border-b border-border/50">
            <CardTitle className="text-sm font-mono text-muted-foreground flex justify-between">
              <span>ALL EXECUTED TRADES</span>
              <span>{tradeList?.total || 0} TOTAL</span>
            </CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow className="border-border/50 hover:bg-transparent">
                  <TableHead>TIME</TableHead>
                  <TableHead>SYMBOL</TableHead>
                  <TableHead>ACTION</TableHead>
                  <TableHead className="text-right">QTY</TableHead>
                  <TableHead className="text-right">PRICE</TableHead>
                  <TableHead className="text-right">P&L</TableHead>
                  <TableHead className="text-center">STATUS</TableHead>
                  <TableHead></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {isLoading ? (
                  <TableRow>
                    <TableCell colSpan={8} className="text-center h-24 text-muted-foreground">Loading...</TableCell>
                  </TableRow>
                ) : tradeList?.trades.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={8} className="text-center h-24 text-muted-foreground">No trades executed yet.</TableCell>
                  </TableRow>
                ) : (
                  tradeList?.trades.map((trade) => {
                    const isProfitable = trade.pnl && trade.pnl > 0;
                    return (
                      <Collapsible key={trade.id} asChild>
                        <>
                          <TableRow className="border-border/50">
                            <TableCell className="text-muted-foreground">
                              {formatDate(trade.createdAt)} {formatTime(trade.createdAt)}
                            </TableCell>
                            <TableCell className="font-bold">{trade.symbol}</TableCell>
                            <TableCell>
                              <Badge variant={trade.action === 'buy' ? 'success' : 'destructive'} className="text-[10px]">
                                {trade.action.toUpperCase()}
                              </Badge>
                            </TableCell>
                            <TableCell className="text-right">{trade.quantity}</TableCell>
                            <TableCell className="text-right">{formatCurrency(trade.price)}</TableCell>
                            <TableCell className={cn(
                              "text-right font-bold",
                              trade.pnl ? (isProfitable ? "text-success" : "text-destructive") : "text-muted-foreground"
                            )}>
                              {trade.pnl ? formatCurrency(trade.pnl) : '-'}
                            </TableCell>
                            <TableCell className="text-center">
                              <Badge variant="outline" className="text-[10px] border-border/50">
                                {trade.status.toUpperCase()}
                              </Badge>
                            </TableCell>
                            <TableCell className="text-right">
                              <CollapsibleTrigger className="text-xs text-primary hover:underline flex items-center gap-1 ml-auto">
                                <Target size={12} /> AI Logic
                              </CollapsibleTrigger>
                            </TableCell>
                          </TableRow>
                          <CollapsibleContent asChild>
                            <TableRow className="bg-secondary/20 border-border/50">
                              <TableCell colSpan={8} className="p-4">
                                <div className="grid grid-cols-1 md:grid-cols-4 gap-4 bg-background/50 p-4 rounded border border-border/50">
                                  <div className="md:col-span-3 space-y-2">
                                    <div className="text-xs font-mono text-primary flex items-center gap-2">
                                      <Target size={14} /> REASONING
                                    </div>
                                    <p className="text-sm text-muted-foreground font-mono leading-relaxed">
                                      {trade.aiReasoning}
                                    </p>
                                  </div>
                                  <div className="space-y-2 flex flex-col items-end justify-center border-l border-border/50 pl-4">
                                    <div className="text-xs font-mono text-muted-foreground">CONFIDENCE SCORE</div>
                                    <div className="text-2xl font-bold text-primary glow-text-primary">
                                      {(trade.confidence * 100).toFixed(1)}%
                                    </div>
                                  </div>
                                </div>
                              </TableCell>
                            </TableRow>
                          </CollapsibleContent>
                        </>
                      </Collapsible>
                    );
                  })
                )}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </div>
    </AppLayout>
  );
}
