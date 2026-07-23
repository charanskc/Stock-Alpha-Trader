import { AppLayout } from "@/components/layout/AppLayout";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { useGetAiLog } from "@workspace/api-client-react";
import { formatTime, cn } from "@/lib/utils";
import { Brain, TerminalSquare, AlertTriangle, ScanEye, TrendingUp, Lightbulb } from "lucide-react";
import { Progress } from "@/components/ui/progress";

export default function AiLog() {
  const { data: aiLog, isLoading } = useGetAiLog({ limit: 100 }, {
    query: { refetchInterval: 10000 }
  });

  const getEventIcon = (type: string) => {
    switch(type) {
      case 'market_scan': return <ScanEye size={16} />;
      case 'trade_decision': return <TrendingUp size={16} />;
      case 'error': return <AlertTriangle size={16} />;
      case 'learning': return <Lightbulb size={16} />;
      default: return <TerminalSquare size={16} />;
    }
  };

  const getEventColor = (type: string) => {
    switch(type) {
      case 'market_scan': return 'text-primary border-primary/50';
      case 'trade_decision': return 'text-success border-success/50';
      case 'error': return 'text-destructive border-destructive/50';
      case 'learning': return 'text-warning border-warning/50';
      default: return 'text-muted-foreground border-border';
    }
  };

  return (
    <AppLayout>
      <div className="flex flex-col gap-6 h-[calc(100vh-6rem)]">
        <div className="flex items-center justify-between shrink-0">
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <Brain className="text-primary" /> AI Brain Log
          </h1>
          <div className="flex items-center gap-2 text-xs font-mono text-muted-foreground">
            <span className="relative flex h-2 w-2">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-success opacity-75"></span>
              <span className="relative inline-flex rounded-full h-2 w-2 bg-success"></span>
            </span>
            STREAMING
          </div>
        </div>

        <Card className="bg-[#050505] border-border flex-1 overflow-hidden flex flex-col font-mono relative">
          <div className="absolute inset-0 pointer-events-none opacity-5 bg-[linear-gradient(rgba(255,255,255,0.05)_1px,transparent_1px)] bg-[length:100%_4px]" />
          
          <CardContent className="p-0 flex-1 overflow-y-auto flex flex-col-reverse">
            <div className="p-6 space-y-4">
              {isLoading ? (
                <div className="text-primary animate-pulse text-sm">Initializing connection to AI core...</div>
              ) : aiLog?.length === 0 ? (
                <div className="text-muted-foreground text-sm">Waiting for neural activity...</div>
              ) : (
                aiLog?.map((log) => (
                  <div key={log.id} className={cn("border-l-2 pl-4 py-2 relative group transition-colors", getEventColor(log.eventType))}>
                    <div className="absolute -left-[5px] top-3 h-2 w-2 rounded-full bg-background border-2 border-inherit" />
                    
                    <div className="flex items-center gap-3 mb-2">
                      <span className="text-xs opacity-70">[{formatTime(log.createdAt)}]</span>
                      <span className="flex items-center gap-1 text-xs font-bold tracking-wider">
                        {getEventIcon(log.eventType)}
                        {log.eventType.toUpperCase()}
                      </span>
                      {log.symbol && (
                        <Badge variant="outline" className="h-5 rounded-sm bg-background">
                          {log.symbol}
                        </Badge>
                      )}
                    </div>
                    
                    <div className="text-sm text-foreground/90 leading-relaxed mb-3">
                      {log.analysis}
                    </div>

                    {log.decision && (
                      <div className="bg-secondary/30 p-2 rounded text-xs border border-border/50 mt-2 mb-2">
                        <span className="opacity-50">DECISION:</span> {log.decision}
                      </div>
                    )}

                    {log.confidence && (
                      <div className="flex items-center gap-3 max-w-xs mt-2">
                        <span className="text-xs opacity-50">CONFIDENCE:</span>
                        <Progress value={log.confidence * 100} className="h-1.5 flex-1" indicatorClassName={log.confidence > 0.8 ? "bg-success" : "bg-primary"} />
                        <span className="text-xs">{(log.confidence * 100).toFixed(0)}%</span>
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </CardContent>
        </Card>
      </div>
    </AppLayout>
  );
}
