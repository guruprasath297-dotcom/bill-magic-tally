ALTER TABLE public.purchase_invoices DROP CONSTRAINT IF EXISTS purchase_invoices_status_check;
ALTER TABLE public.purchase_invoices ADD CONSTRAINT purchase_invoices_status_check
  CHECK (status IN ('DRAFT','AI_PROCESSING','AI_PROCESSING_FAILED','PENDING_REVIEW','APPROVED','REJECTED'));
ALTER TABLE public.purchase_invoices
  ADD COLUMN IF NOT EXISTS extraction jsonb,
  ADD COLUMN IF NOT EXISTS ai_processed_at timestamptz;
ALTER TABLE public.purchase_items
  ADD COLUMN IF NOT EXISTS hsn text,
  ADD COLUMN IF NOT EXISTS unit_extracted text,
  ADD COLUMN IF NOT EXISTS field_confidence jsonb,
  ADD COLUMN IF NOT EXISTS match_status text,
  ADD COLUMN IF NOT EXISTS match_method text,
  ADD COLUMN IF NOT EXISTS line_number integer;

CREATE TABLE public.ai_processing_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  purchase_id uuid NOT NULL REFERENCES public.purchase_invoices(id) ON DELETE CASCADE,
  status text NOT NULL,
  provider text NOT NULL,
  model text NOT NULL,
  extraction_result jsonb,
  error text,
  processing_ms integer,
  attempts integer NOT NULL DEFAULT 1,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON public.ai_processing_logs(purchase_id);
GRANT SELECT, INSERT ON public.ai_processing_logs TO authenticated;
GRANT ALL ON public.ai_processing_logs TO service_role;
ALTER TABLE public.ai_processing_logs ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Members view company AI logs" ON public.ai_processing_logs FOR SELECT TO authenticated
  USING (company_id = public.current_company_id());
CREATE POLICY "Writers add company AI logs" ON public.ai_processing_logs FOR INSERT TO authenticated
  WITH CHECK (company_id = public.current_company_id() AND public.can_write(company_id));