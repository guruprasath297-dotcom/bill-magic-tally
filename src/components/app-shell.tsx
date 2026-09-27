import { Link, useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  LayoutDashboard, ScanLine, ReceiptText, Truck, Package, Link2, BarChart3, Settings, LogOut, Menu, History, WifiOff,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { APP_NAME } from "@/lib/app-config";
import type { Membership } from "@/lib/company";

export const NAV = [
  { to: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  { to: "/scan", label: "Scan Purchase", icon: ScanLine },
  { to: "/purchases", label: "Purchases", icon: ReceiptText },
  { to: "/suppliers", label: "Suppliers", icon: Truck },
  { to: "/products", label: "Products", icon: Package },
  { to: "/tally", label: "Tally", icon: Link2 },
  { to: "/reports", label: "Reports", icon: BarChart3 },
  { to: "/audit", label: "Audit Logs", icon: History },
  { to: "/settings", label: "Settings", icon: Settings },
] as const;

const MOBILE_TABS = ["/dashboard", "/scan", "/purchases", "/settings"];

function NavLinks({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <nav className="flex flex-col gap-1">
      {NAV.map(({ to, label, icon: Icon }) => (
        <Link
          key={to}
          to={to}
          onClick={onNavigate}
          className="flex items-center gap-3 rounded-md px-3 py-2 text-sm text-sidebar-foreground/80 transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
          activeProps={{ className: "bg-sidebar-accent text-sidebar-primary font-medium" }}
        >
          <Icon className="h-4 w-4" />
          {label}
        </Link>
      ))}
    </nav>
  );
}

export function AppShell({ membership, children }: { membership: Membership; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const qc = useQueryClient();

  async function logout() {
    await supabase.auth.signOut();
    qc.clear();
    navigate({ to: "/login" });
  }

  const brand = (
    <div className="px-3">
      <div className="font-display text-xl font-semibold text-sidebar-foreground">{APP_NAME}</div>
      <div className="truncate text-xs text-sidebar-foreground/60">{membership.company?.name}</div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-background">
      <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col gap-6 bg-sidebar py-6 px-3 md:flex">
        {brand}
        <NavLinks />
      </aside>

      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="left" className="w-64 border-sidebar-border bg-sidebar p-4">
          <SheetTitle className="sr-only">Menu</SheetTitle>
          <div className="mb-6 mt-2">{brand}</div>
          <NavLinks onNavigate={() => setOpen(false)} />
        </SheetContent>
      </Sheet>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b bg-background/90 px-4 backdrop-blur md:px-8">
          <Button variant="ghost" size="icon" className="md:hidden" onClick={() => setOpen(true)} aria-label="Open menu">
            <Menu className="h-5 w-5" />
          </Button>
          <span className="font-display text-lg font-semibold md:hidden">{APP_NAME}</span>
          <div className="ml-auto flex items-center gap-3">
            <div className="hidden text-right sm:block">
              <div className="text-sm font-medium">{membership.fullName ?? membership.email}</div>
              <div className="text-xs text-muted-foreground">{membership.roles[0]?.replace("_", " ") ?? ""}</div>
            </div>
            <Button variant="outline" size="sm" onClick={logout}>
              <LogOut className="h-4 w-4" /> <span className="hidden sm:inline">Log out</span>
            </Button>
          </div>
        </header>
        <OfflineBanner />
        <main className="flex-1 px-4 pb-24 pt-6 md:px-8 md:pb-10">{children}</main>
      </div>

      <nav className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-4 border-t bg-card md:hidden">
        {NAV.filter((n) => MOBILE_TABS.includes(n.to)).map(({ to, label, icon: Icon }) => (
          <Link
            key={to}
            to={to}
            className="flex flex-col items-center gap-1 py-2 text-[11px] text-muted-foreground"
            activeProps={{ className: "text-primary font-medium" }}
          >
            <Icon className="h-5 w-5" />
            {label.replace(" Purchase", "")}
          </Link>
        ))}
      </nav>
    </div>
  );
}

function OfflineBanner() {
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    const update = () => setOffline(!navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => { window.removeEventListener("online", update); window.removeEventListener("offline", update); };
  }, []);
  if (!offline) return null;
  return (
    <div role="alert" className="flex items-center gap-2 bg-destructive px-4 py-2 text-sm text-destructive-foreground md:px-8">
      <WifiOff className="h-4 w-4" /> You are offline. Nothing will be saved until your internet is back — keep this page open and try again.
    </div>
  );
}
