import { Card, CardContent } from "@/components/ui/card";
import { AppLayout } from "@/components/layout/AppLayout";
import { AlertTriangle } from "lucide-react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";

export default function NotFound() {
  return (
    <AppLayout>
      <div className="flex items-center justify-center min-h-[calc(100vh-8rem)]">
        <Card className="w-full max-w-md bg-card/50 border-border">
          <CardContent className="pt-6 flex flex-col items-center text-center space-y-4">
            <AlertTriangle className="h-12 w-12 text-warning" />
            <h1 className="text-2xl font-bold font-mono tracking-tight">404 - SECTOR NOT FOUND</h1>
            <p className="text-muted-foreground font-mono text-sm">
              The neural pathway you are trying to access does not exist or has been archived.
            </p>
            <Button asChild variant="outline" className="mt-4 border-primary/50 text-primary">
              <Link href="/">RETURN TO DASHBOARD</Link>
            </Button>
          </CardContent>
        </Card>
      </div>
    </AppLayout>
  );
}
