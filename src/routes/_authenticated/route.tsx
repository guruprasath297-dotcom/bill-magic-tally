import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { supabase } from "@/integrations/supabase/client";
import { AppShell } from "@/components/app-shell";
import { CompanySetup } from "@/components/company-setup";
import { useMembership } from "@/lib/company";

export const Route = createFileRoute("/_authenticated")({
  ssr: false,
  beforeLoad: async () => {
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) throw redirect({ to: "/login" });
    return { user: data.user };
  },
  component: AuthedLayout,
});

function AuthedLayout() {
  const { data, isLoading, error } = useMembership();
  if (isLoading) return <div className="flex min-h-screen items-center justify-center text-muted-foreground">Loading…</div>;
  if (error || !data) return <div className="p-8 text-destructive">Couldn't load your account. Please refresh.</div>;
  if (!data.company) return <CompanySetup defaultName={data.fullName} />;
  return (
    <AppShell membership={data}>
      <Outlet />
    </AppShell>
  );
}
