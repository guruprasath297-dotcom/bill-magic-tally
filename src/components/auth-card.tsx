import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { APP_NAME, APP_TAGLINE } from "@/lib/app-config";

export function AuthCard({ title, subtitle, children, footer }: {
  title: string;
  subtitle: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className="grid min-h-screen lg:grid-cols-2">
      <aside className="hidden flex-col justify-between bg-sidebar p-12 text-sidebar-foreground lg:flex">
        <Link to="/" className="font-display text-2xl font-semibold">{APP_NAME}</Link>
        <div className="space-y-4">
          <p className="font-display text-4xl leading-tight">
            Every bill, <em className="text-sidebar-primary">checked</em> and ready for your books.
          </p>
          <p className="max-w-sm text-sidebar-foreground/70">{APP_TAGLINE}</p>
        </div>
        <p className="text-xs text-sidebar-foreground/50">Your data stays private to your company.</p>
      </aside>
      <main className="flex items-center justify-center px-6 py-12">
        <div className="w-full max-w-sm space-y-6">
          <div className="lg:hidden font-display text-xl font-semibold text-primary">{APP_NAME}</div>
          <div className="space-y-1">
            <h1 className="text-3xl font-semibold">{title}</h1>
            <p className="text-sm text-muted-foreground">{subtitle}</p>
          </div>
          {children}
          {footer && <div className="text-sm text-muted-foreground">{footer}</div>}
        </div>
      </main>
    </div>
  );
}
