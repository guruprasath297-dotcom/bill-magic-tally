CREATE TABLE public.tally_master_action_queue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  purchase_id uuid NOT NULL REFERENCES public.purchase_invoices(id) ON DELETE CASCADE,
  master_type text NOT NULL CHECK (master_type IN ('STOCK_ITEM', 'LEDGER')),
  master_name text NOT NULL CHECK (length(trim(master_name)) BETWEEN 1 AND 200),
  master_key text NOT NULL CHECK (length(trim(master_key)) BETWEEN 1 AND 200),
  action jsonb NOT NULL,
  status text NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED', 'PROCESSING', 'CREATED', 'FAILED')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  bridge_id uuid REFERENCES public.tally_bridges(id) ON DELETE SET NULL,
  claimed_at timestamptz,
  result jsonb,
  last_error text,
  requested_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

CREATE INDEX tally_master_action_company_purchase_idx ON public.tally_master_action_queue (company_id, purchase_id, created_at DESC);
CREATE INDEX tally_master_action_company_status_idx ON public.tally_master_action_queue (company_id, status, created_at);
CREATE INDEX tally_master_action_bridge_idx ON public.tally_master_action_queue (bridge_id, status) WHERE status = 'PROCESSING';
CREATE UNIQUE INDEX tally_master_action_active_name_idx ON public.tally_master_action_queue (company_id, master_type, master_key) WHERE status IN ('QUEUED', 'PROCESSING', 'CREATED');

GRANT SELECT, INSERT ON public.tally_master_action_queue TO authenticated;
GRANT ALL ON public.tally_master_action_queue TO service_role;
ALTER TABLE public.tally_master_action_queue ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Members view Tally master action requests" ON public.tally_master_action_queue
  FOR SELECT TO authenticated USING (company_id = public.current_company_id());
CREATE POLICY "Writers request Tally master creation" ON public.tally_master_action_queue
  FOR INSERT TO authenticated WITH CHECK (
    company_id = public.current_company_id()
    AND public.can_write(company_id)
    AND requested_by = auth.uid()
  );