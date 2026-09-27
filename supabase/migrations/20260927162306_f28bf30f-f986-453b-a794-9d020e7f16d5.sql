DROP POLICY IF EXISTS "Company members read invoice files" ON storage.objects;
DROP POLICY IF EXISTS "Company writers upload invoice files" ON storage.objects;
DROP POLICY IF EXISTS "Company writers delete invoice files" ON storage.objects;

-- path: company/<company_id>/purchases/<purchase_id>/<file>
CREATE POLICY "Company members read invoice files" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'purchase-invoices' AND (storage.foldername(name))[1] = 'company'
    AND (storage.foldername(name))[2] = public.current_company_id()::text);
CREATE POLICY "Company writers upload invoice files" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'purchase-invoices' AND (storage.foldername(name))[1] = 'company'
    AND (storage.foldername(name))[2] = public.current_company_id()::text
    AND (storage.foldername(name))[3] = 'purchases'
    AND public.can_write(public.current_company_id()));
CREATE POLICY "Company writers delete invoice files" ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'purchase-invoices' AND (storage.foldername(name))[1] = 'company'
    AND (storage.foldername(name))[2] = public.current_company_id()::text
    AND public.can_write(public.current_company_id()));

CREATE TABLE public.purchase_invoice_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  purchase_id uuid NOT NULL REFERENCES public.purchase_invoices(id) ON DELETE CASCADE,
  page_number int NOT NULL CHECK (page_number > 0),
  storage_path text NOT NULL,
  file_name text,
  mime_type text NOT NULL,
  size_bytes bigint NOT NULL DEFAULT 0,
  page_count int,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (purchase_id, page_number)
);
CREATE INDEX ON public.purchase_invoice_files(company_id);
GRANT SELECT, INSERT, DELETE ON public.purchase_invoice_files TO authenticated;
GRANT ALL ON public.purchase_invoice_files TO service_role;
ALTER TABLE public.purchase_invoice_files ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Company members view" ON public.purchase_invoice_files FOR SELECT TO authenticated
  USING (company_id = public.current_company_id());
CREATE POLICY "Company writers insert" ON public.purchase_invoice_files FOR INSERT TO authenticated
  WITH CHECK (public.can_write(company_id)
    AND EXISTS (SELECT 1 FROM public.purchase_invoices p WHERE p.id = purchase_id AND p.company_id = purchase_invoice_files.company_id));
CREATE POLICY "Company writers delete" ON public.purchase_invoice_files FOR DELETE TO authenticated
  USING (public.can_write(company_id));