import { AppLayout } from "@/components/layout/AppLayout";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useGetWatchlist } from "@workspace/api-client-react";
import { formatCurrency, formatPercent, cn } from "@/lib/utils";
import { Eye, TrendingUp, TrendingDown } from "lucide-react";

export default function Watchlist() {
  const { data: watchlist, isLoading } = useGetWatchlist({
    query: { refetchInterval: 30000 }
  });

  return (
    <AppLayout>
      <div className="flex flex-col gap-6">
        <div className="flex items-center justify-between">
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <Eye className="text-primary" /> Live Watchlist
          </h1>
          <div className="text-xs font-mono text-muted-foreground animate-pulse">
            UPDATING EVERY 30S
          </div>
        </div>

        <Card className="bg-card/50 border-border">
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow className="border-border/50 hover:bg-transparent">
                  <TableHead>SYMBOL</TableHead>
                  <TableHead>COMPANY</TableHead>
                  <TableHead className="text-right">LTP</TableHead>
                  <TableHead className="text-right">CHANGE</TableHead>
                  <TableHead className="text-right">% CHANGE</TableHead>
                  <TableHead className="text-right">VOLUME</TableHead>
                  <TableHead className="text-right text-muted-foreground">HIGH/LOW</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {isLoading ? (
                  <TableRow>
                    <TableCell colSpan={7} className="text-center h-24 text-muted-foreground">Fetching market data...</TableCell>
                  </TableRow>
                ) : watchlist?.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={7} className="text-center h-24 text-muted-foreground">Watchlist is empty</TableCell>
                  </TableRow>
                ) : (
                  watchlist?.map((item) => {
                    const isUp = item.change >= 0;
                    return (
                      <TableRow key={item.symbol} className="border-border/50 group">
                        <TableCell className="font-bold text-foreground">
                          {item.symbol}
                        </TableCell>
                        <TableCell className="text-muted-foreground text-xs truncate max-w-[150px]">
                          {item.name}
                        </TableCell>
                        <TableCell className="text-right font-bold text-foreground">
                          {formatCurrency(item.currentPrice)}
                        </TableCell>
                        <TableCell className={cn(
                          "text-right",
                          isUp ? "text-success" : "text-destructive"
                        )}>
                          <div className="flex items-center justify-end gap-1">
                            {isUp ? <TrendingUp size={14} /> : <TrendingDown size={14} />}
                            {formatCurrency(item.change)}
                          </div>
                        </TableCell>
                        <TableCell className={cn(
                          "text-right font-bold",
                          isUp ? "text-success glow-text-success" : "text-destructive glow-text-danger"
                        )}>
                          {formatPercent(item.changePercent)}
                        </TableCell>
                        <TableCell className="text-right font-mono text-xs">
                          {item.volume.toLocaleString()}
                        </TableCell>
                        <TableCell className="text-right text-xs text-muted-foreground space-y-1">
                          <div>H: {formatCurrency(item.high)}</div>
                          <div>L: {formatCurrency(item.low)}</div>
                        </TableCell>
                      </TableRow>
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
