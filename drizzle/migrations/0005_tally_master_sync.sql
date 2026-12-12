ALTER TABLE public.tally_settings
  ADD COLUMN IF NOT EXISTS master_last_sync_at timestamptz,
  ADD COLUMN IF NOT EXISTS master_full_sync_at timestamptz,
  ADD COLUMN IF NOT EXISTS master_last_alter_id bigint NOT NULL DEFAULT 0;

ALTER TABLE public.tally_stock_items
  ADD COLUMN IF NOT EXISTS alter_id bigint,
  ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS last_seen_sync_id uuid,
  ADD COLUMN IF NOT EXISTS description text;

ALTER TABLE public.tally_ledgers
  ADD COLUMN IF NOT EXISTS alter_id bigint,
  ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS last_seen_sync_id uuid;

ALTER TABLE public.tally_units
  ADD COLUMN IF NOT EXISTS alter_id bigint,
  ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS last_seen_sync_id uuid;

CREATE TABLE public.tally_master_sync_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  bridge_id uuid REFERENCES public.tally_bridges(id) ON DELETE SET NULL,
  requested_by uuid,
  source_company text,
  sync_mode text NOT NULL DEFAULT 'INCREMENTAL' CHECK (sync_mode IN ('FULL', 'INCREMENTAL')),
  status text NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED', 'RUNNING', 'COMPLETED', 'FAILED')),
  since_alter_id bigint NOT NULL DEFAULT 0,
  max_alter_id bigint,
  counts jsonb NOT NULL DEFAULT '{}'::jsonb,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  completed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON public.tally_master_sync_runs TO authenticated;
GRANT ALL ON public.tally_master_sync_runs TO service_role;
ALTER TABLE public.tally_master_sync_runs ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Members view Tally master sync" ON public.tally_master_sync_runs
  FOR SELECT TO authenticated USING (company_id = public.current_company_id());
CREATE INDEX tally_master_sync_runs_company_created_idx ON public.tally_master_sync_runs(company_id, created_at DESC);
CREATE UNIQUE INDEX tally_master_sync_runs_one_active_per_company_idx ON public.tally_master_sync_runs(company_id)
  WHERE status IN ('QUEUED', 'RUNNING');
CREATE TRIGGER tally_master_sync_runs_updated BEFORE UPDATE ON public.tally_master_sync_runs
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TABLE public.tally_stock_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  name text NOT NULL,
  parent_group text,
  tally_guid text,
  alter_id bigint,
  is_active boolean NOT NULL DEFAULT true,
  last_seen_sync_id uuid,
  synced_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, name)
);
GRANT SELECT ON public.tally_stock_groups TO authenticated;
GRANT ALL ON public.tally_stock_groups TO service_role;
ALTER TABLE public.tally_stock_groups ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Members view Tally stock groups" ON public.tally_stock_groups
  FOR SELECT TO authenticated USING (company_id = public.current_company_id());
CREATE INDEX tally_stock_groups_company_active_name_idx ON public.tally_stock_groups(company_id, is_active, name);
CREATE TRIGGER tally_stock_groups_updated BEFORE UPDATE ON public.tally_stock_groups
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TABLE public.tally_ledger_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  name text NOT NULL,
  parent_group text,
  tally_guid text,
  alter_id bigint,
  is_active boolean NOT NULL DEFAULT true,
  last_seen_sync_id uuid,
  synced_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, name)
);
GRANT SELECT ON public.tally_ledger_groups TO authenticated;
GRANT ALL ON public.tally_ledger_groups TO service_role;
ALTER TABLE public.tally_ledger_groups ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Members view Tally ledger groups" ON public.tally_ledger_groups
  FOR SELECT TO authenticated USING (company_id = public.current_company_id());
CREATE INDEX tally_ledger_groups_company_active_name_idx ON public.tally_ledger_groups(company_id, is_active, name);
CREATE TRIGGER tally_ledger_groups_updated BEFORE UPDATE ON public.tally_ledger_groups
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TABLE public.tally_godowns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  name text NOT NULL,
  parent_group text,
  tally_guid text,
  alter_id bigint,
  is_active boolean NOT NULL DEFAULT true,
  last_seen_sync_id uuid,
  synced_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, name)
);
GRANT SELECT ON public.tally_godowns TO authenticated;
GRANT ALL ON public.tally_godowns TO service_role;
ALTER TABLE public.tally_godowns ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Members view Tally godowns" ON public.tally_godowns
  FOR SELECT TO authenticated USING (company_id = public.current_company_id());
CREATE INDEX tally_godowns_company_active_name_idx ON public.tally_godowns(company_id, is_active, name);
CREATE TRIGGER tally_godowns_updated BEFORE UPDATE ON public.tally_godowns
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();