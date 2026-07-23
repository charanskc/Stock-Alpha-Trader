import { Link, useLocation } from "wouter";
import { cn } from "@/lib/utils";
import {
  Activity,
  History,
  Brain,
  Eye,
  Settings,
  Terminal,
  Zap,
} from "lucide-react";
import { useGetMarketStatus } from "@workspace/api-client-react";

export function Sidebar() {
  const [location] = useLocation();
  const { data: marketStatus } = useGetMarketStatus({
    query: { refetchInterval: 30000 },
  });

  const links = [
    { href: "/", label: "Dashboard", icon: Activity },
    { href: "/trades", label: "Trade History", icon: History },
    { href: "/ai-log", label: "AI Brain", icon: Brain },
    { href: "/watchlist", label: "Live Watchlist", icon: Eye },
    { href: "/settings", label: "Settings", icon: Settings },
  ];

  return (
    <div className="w-64 border-r border-border bg-sidebar h-screen flex flex-col flex-shrink-0">
      <div className="p-6 flex items-center gap-3 border-b border-border">
        <div className="h-8 w-8 bg-primary/20 flex items-center justify-center rounded glow-box-primary text-primary">
          <Terminal size={18} />
        </div>
        <div className="font-bold text-lg tracking-tight">
          KITE<span className="text-primary glow-text-primary">.AI</span>
        </div>
      </div>

      <div className="p-4 border-b border-border flex items-center justify-between text-xs font-mono">
        <span className="text-muted-foreground">MARKET STATUS</span>
        {marketStatus?.isOpen ? (
          <span className="text-success glow-text-success flex items-center gap-1.5">
            <span className="h-1.5 w-1.5 rounded-full bg-success animate-pulse" />
            OPEN
          </span>
        ) : (
          <span className="text-destructive glow-text-danger flex items-center gap-1.5">
            <span className="h-1.5 w-1.5 rounded-full bg-destructive" />
            CLOSED
          </span>
        )}
      </div>

      <div className="flex-1 py-6 px-3 flex flex-col gap-1 overflow-y-auto">
        {links.map((link) => {
          const isActive = location === link.href;
          const Icon = link.icon;
          return (
            <Link
              key={link.href}
              href={link.href}
              className={cn(
                "flex items-center gap-3 px-3 py-2.5 rounded-md text-sm transition-colors",
                isActive
                  ? "bg-accent/10 text-accent glow-box-primary border border-accent/20"
                  : "text-sidebar-foreground hover:bg-secondary hover:text-foreground"
              )}
            >
              <Icon size={16} className={cn(isActive && "text-primary")} />
              {link.label}
            </Link>
          );
        })}
      </div>

      <div className="p-4 border-t border-border mt-auto">
        <div className="bg-secondary/50 rounded p-3 text-xs flex items-center gap-2">
          <Zap size={14} className="text-warning" />
          <span className="text-muted-foreground font-mono">SYSTEM ONLINE</span>
        </div>
      </div>
    </div>
  );
}
