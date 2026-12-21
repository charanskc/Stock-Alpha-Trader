import { ReactNode } from "react";
import { Sidebar } from "./Sidebar";
import { useGetZerodhaStatus } from "@workspace/api-client-react";

export function AppLayout({ children }: { children: ReactNode }) {
  const { data: execution, isError } = useGetZerodhaStatus({ query: { refetchInterval: 10000 } });
  const mode = isError ? undefined : execution?.mode;
  return (
    <div className="flex min-h-screen bg-background text-foreground overflow-hidden terminal-scanline">
      <Sidebar />
      <main className="flex-1 h-screen overflow-y-auto bg-background/50 relative z-10">
        <div role="status" className={`border-b border-border px-6 py-2 text-xs font-mono ${mode === "live" ? "text-destructive" : "text-muted-foreground"}`}>
          {mode === "paper" ? "PAPER TRADING" : mode === "live" ? "LIVE TRADING" : "EXECUTION UNAVAILABLE"}
        </div>
        <div className="p-6 md:p-8 max-w-7xl mx-auto">{children}</div>
      </main>
    </div>
  );
}
