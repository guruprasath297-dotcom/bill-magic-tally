CREATE TABLE public.tally_purchase_sync_diagnostics (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  purchase_id uuid NOT NULL REFERENCES public.purchase_invoices(id) ON DELETE CASCADE,
  queue_id uuid NOT NULL,
  attempt_number integer NOT NULL CHECK (attempt_number > 0),
  bridge_id uuid,
  bridge_name text,
  bridge_version text,
  requested_at timestamptz NOT NULL DEFAULT now(),
  request_started_at timestamptz,
  response_received_at timestamptz,
  completed_at timestamptz,
  tally_host text NOT NULL DEFAULT '127.0.0.1',
  tally_port integer NOT NULL DEFAULT 9000 CHECK (tally_port BETWEEN 1 AND 65535),
  target_company text,
  bridge_active_company text,
  connection_status text NOT NULL DEFAULT 'UNKNOWN' CHECK (connection_status IN ('CONNECTED', 'FAILED', 'UNKNOWN')),
  request_format text NOT NULL CHECK (request_format IN ('XML', 'JSON', 'JSONEX')),
  request_payload text,
  http_status integer CHECK (http_status IS NULL OR http_status BETWEEN 100 AND 599),
  raw_response text,
  response_truncated boolean NOT NULL DEFAULT false,
  import_results jsonb,
  voucher_number text,
  status text NOT NULL DEFAULT 'VERIFICATION_REQUIRED' CHECK (status IN ('BRIDGE_CONNECTION_FAILED', 'TALLY_COMPANY_NOT_FOUND', 'XML_IMPORT_FAILED', 'SUPPLIER_LEDGER_ERROR', 'STOCK_ITEM_ERROR', 'UNIT_ERROR', 'VOUCHER_CREATED', 'VERIFICATION_REQUIRED')),
  failure_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tally_purchase_sync_diagnostics_attempt_unique UNIQUE (company_id, purchase_id, attempt_number)
);
CREATE INDEX tally_purchase_sync_diagnostics_purchase_idx ON public.tally_purchase_sync_diagnostics (company_id, purchase_id, attempt_number DESC);
CREATE INDEX tally_purchase_sync_diagnostics_queue_idx ON public.tally_purchase_sync_diagnostics (queue_id);
GRANT SELECT ON public.tally_purchase_sync_diagnostics TO authenticated;
GRANT ALL ON public.tally_purchase_sync_diagnostics TO service_role;
ALTER TABLE public.tally_purchase_sync_diagnostics ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Company members view Tally purchase diagnostics" ON public.tally_purchase_sync_diagnostics FOR SELECT TO authenticated USING (company_id = public.current_company_id());
COMMENT ON TABLE public.tally_purchase_sync_diagnostics IS 'Private, per-attempt records of PurchaseFlow to TallyPrime purchase voucher imports.';
COMMENT ON COLUMN public.tally_purchase_sync_diagnostics.request_payload IS 'Exact serialized request sent by the Windows Bridge to TallyPrime when available.';
COMMENT ON COLUMN public.tally_purchase_sync_diagnostics.raw_response IS 'Raw TallyPrime response up to the Bridge capture limit; response_truncated indicates when the captured response is incomplete.';
