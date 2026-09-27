DROP TABLE IF EXISTS public.purchase_entries;

CREATE TYPE public.app_role AS ENUM ('SUPER_ADMIN','ADMIN','ACCOUNTANT','STAFF','VIEWER');

CREATE OR REPLACE FUNCTION public.update_updated_at_column()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN NEW.updated_at = now(); RETURN NEW; END; $$;

-- companies
CREATE TABLE public.companies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  business_name text,
  gstin text,
  address text,
  state text,
  state_code text,
  financial_year text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, UPDATE ON public.companies TO authenticated;
GRANT ALL ON public.companies TO service_role;
ALTER TABLE public.companies ENABLE ROW LEVEL SECURITY;

-- profiles
CREATE TABLE public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  company_id uuid REFERENCES public.companies(id) ON DELETE SET NULL,
  full_name text,
  email text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, UPDATE ON public.profiles TO authenticated;
GRANT ALL ON public.profiles TO service_role;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

-- roles (separate table for safety)
CREATE TABLE public.user_roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  role public.app_role NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, company_id, role)
);
GRANT SELECT ON public.user_roles TO authenticated;
GRANT ALL ON public.user_roles TO service_role;
ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;

-- helpers
CREATE OR REPLACE FUNCTION public.current_company_id()
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT company_id FROM public.profiles WHERE id = auth.uid()
$$;

CREATE OR REPLACE FUNCTION public.has_company_role(_company uuid, _roles public.app_role[])
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.user_roles
    WHERE user_id = auth.uid() AND company_id = _company AND role = ANY(_roles))
$$;

CREATE OR REPLACE FUNCTION public.can_write(_company uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT _company IS NOT NULL AND _company = public.current_company_id()
    AND public.has_company_role(_company, ARRAY['SUPER_ADMIN','ADMIN','ACCOUNTANT','STAFF']::public.app_role[])
$$;

CREATE POLICY "Members view their company" ON public.companies FOR SELECT TO authenticated
  USING (id = public.current_company_id());
CREATE POLICY "Admins update their company" ON public.companies FOR UPDATE TO authenticated
  USING (id = public.current_company_id() AND public.has_company_role(id, ARRAY['SUPER_ADMIN','ADMIN']::public.app_role[]))
  WITH CHECK (id = public.current_company_id());

CREATE POLICY "View own or company profiles" ON public.profiles FOR SELECT TO authenticated
  USING (id = auth.uid() OR (company_id IS NOT NULL AND company_id = public.current_company_id()));
CREATE POLICY "Update own profile" ON public.profiles FOR UPDATE TO authenticated
  USING (id = auth.uid())
  WITH CHECK (id = auth.uid() AND company_id IS NOT DISTINCT FROM public.current_company_id());

CREATE POLICY "View company roles" ON public.user_roles FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR company_id = public.current_company_id());

-- onboarding: creates company, profile, and first admin role for caller
CREATE OR REPLACE FUNCTION public.create_company_for_user(
  _name text, _business_name text, _gstin text, _address text,
  _state text, _state_code text, _financial_year text, _full_name text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _uid uuid := auth.uid(); _cid uuid;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'Not signed in'; END IF;
  IF EXISTS (SELECT 1 FROM public.profiles WHERE id = _uid AND company_id IS NOT NULL) THEN
    RAISE EXCEPTION 'You already belong to a company';
  END IF;
  IF coalesce(trim(_name),'') = '' THEN RAISE EXCEPTION 'Company name is required'; END IF;
  INSERT INTO public.companies(name, business_name, gstin, address, state, state_code, financial_year)
  VALUES (trim(_name), _business_name, upper(nullif(trim(_gstin),'')), _address, _state, _state_code, _financial_year)
  RETURNING id INTO _cid;
  INSERT INTO public.profiles(id, company_id, full_name, email)
  VALUES (_uid, _cid, _full_name, (SELECT email FROM auth.users WHERE id = _uid))
  ON CONFLICT (id) DO UPDATE SET company_id = EXCLUDED.company_id, full_name = EXCLUDED.full_name;
  INSERT INTO public.user_roles(user_id, company_id, role) VALUES (_uid, _cid, 'SUPER_ADMIN');
  RETURN _cid;
END; $$;
REVOKE ALL ON FUNCTION public.create_company_for_user(text,text,text,text,text,text,text,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_company_for_user(text,text,text,text,text,text,text,text) TO authenticated;

-- suppliers
CREATE TABLE public.suppliers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  name text NOT NULL,
  gstin text, phone text, email text, address text, state text, state_code text,
  tally_ledger_name text,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON public.suppliers(company_id);

-- products
CREATE TABLE public.products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  name text NOT NULL,
  sku text, barcode text, hsn text, category text, brand text, unit text,
  purchase_rate numeric(14,2) NOT NULL DEFAULT 0,
  selling_rate numeric(14,2) NOT NULL DEFAULT 0,
  gst_percent numeric(5,2) NOT NULL DEFAULT 0,
  current_stock numeric(14,3) NOT NULL DEFAULT 0,
  minimum_stock numeric(14,3) NOT NULL DEFAULT 0,
  tally_stock_item_name text,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON public.products(company_id);

-- purchase invoices
CREATE TABLE public.purchase_invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  supplier_id uuid REFERENCES public.suppliers(id) ON DELETE SET NULL,
  invoice_number text,
  invoice_date date,
  due_date date,
  source_image_url text,
  source_pdf_url text,
  subtotal numeric(14,2) NOT NULL DEFAULT 0,
  discount numeric(14,2) NOT NULL DEFAULT 0,
  taxable_amount numeric(14,2) NOT NULL DEFAULT 0,
  cgst numeric(14,2) NOT NULL DEFAULT 0,
  sgst numeric(14,2) NOT NULL DEFAULT 0,
  igst numeric(14,2) NOT NULL DEFAULT 0,
  cess numeric(14,2) NOT NULL DEFAULT 0,
  round_off numeric(14,2) NOT NULL DEFAULT 0,
  grand_total numeric(14,2) NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','PENDING_REVIEW','APPROVED','REJECTED')),
  tally_status text NOT NULL DEFAULT 'NOT_SENT' CHECK (tally_status IN ('NOT_SENT','QUEUED','SENT','FAILED')),
  tally_voucher_number text,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON public.purchase_invoices(company_id, invoice_date);

-- purchase items (company via parent invoice)
CREATE TABLE public.purchase_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_id uuid NOT NULL REFERENCES public.purchase_invoices(id) ON DELETE CASCADE,
  product_id uuid REFERENCES public.products(id) ON DELETE SET NULL,
  raw_product_name text,
  quantity numeric(14,3) NOT NULL DEFAULT 0,
  free_quantity numeric(14,3) NOT NULL DEFAULT 0,
  unit text,
  rate numeric(14,2) NOT NULL DEFAULT 0,
  discount_percent numeric(5,2) NOT NULL DEFAULT 0,
  discount_amount numeric(14,2) NOT NULL DEFAULT 0,
  taxable_amount numeric(14,2) NOT NULL DEFAULT 0,
  gst_percent numeric(5,2) NOT NULL DEFAULT 0,
  cgst_amount numeric(14,2) NOT NULL DEFAULT 0,
  sgst_amount numeric(14,2) NOT NULL DEFAULT 0,
  igst_amount numeric(14,2) NOT NULL DEFAULT 0,
  cess_amount numeric(14,2) NOT NULL DEFAULT 0,
  total_amount numeric(14,2) NOT NULL DEFAULT 0,
  ai_confidence numeric(4,3),
  manually_verified boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON public.purchase_items(purchase_id);

CREATE TABLE public.product_aliases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  supplier_id uuid REFERENCES public.suppliers(id) ON DELETE CASCADE,
  alias_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON public.product_aliases(company_id);

CREATE TABLE public.stock_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  purchase_id uuid REFERENCES public.purchase_invoices(id) ON DELETE SET NULL,
  movement_type text NOT NULL CHECK (movement_type IN ('PURCHASE','SALE','ADJUSTMENT','RETURN')),
  quantity numeric(14,3) NOT NULL,
  balance_before numeric(14,3) NOT NULL DEFAULT 0,
  balance_after numeric(14,3) NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON public.stock_movements(company_id, product_id);

CREATE TABLE public.audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL DEFAULT auth.uid(),
  action text NOT NULL,
  entity_type text,
  entity_id uuid,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON public.audit_logs(company_id, created_at DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.suppliers, public.products, public.purchase_invoices,
  public.purchase_items, public.product_aliases, public.stock_movements TO authenticated;
GRANT SELECT, INSERT ON public.audit_logs TO authenticated;
GRANT ALL ON public.suppliers, public.products, public.purchase_invoices, public.purchase_items,
  public.product_aliases, public.stock_movements, public.audit_logs TO service_role;

ALTER TABLE public.suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_aliases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['suppliers','products','purchase_invoices','product_aliases','stock_movements'] LOOP
    EXECUTE format('CREATE POLICY "Company members view" ON public.%I FOR SELECT TO authenticated USING (company_id = public.current_company_id())', t);
    EXECUTE format('CREATE POLICY "Company writers insert" ON public.%I FOR INSERT TO authenticated WITH CHECK (public.can_write(company_id))', t);
    EXECUTE format('CREATE POLICY "Company writers update" ON public.%I FOR UPDATE TO authenticated USING (public.can_write(company_id)) WITH CHECK (public.can_write(company_id))', t);
    EXECUTE format('CREATE POLICY "Company writers delete" ON public.%I FOR DELETE TO authenticated USING (public.can_write(company_id))', t);
  END LOOP;
END $$;

CREATE POLICY "Company members view" ON public.purchase_items FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.purchase_invoices p WHERE p.id = purchase_id AND p.company_id = public.current_company_id()));
CREATE POLICY "Company writers insert" ON public.purchase_items FOR INSERT TO authenticated
  WITH CHECK (EXISTS (SELECT 1 FROM public.purchase_invoices p WHERE p.id = purchase_id AND public.can_write(p.company_id)));
CREATE POLICY "Company writers update" ON public.purchase_items FOR UPDATE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.purchase_invoices p WHERE p.id = purchase_id AND public.can_write(p.company_id)))
  WITH CHECK (EXISTS (SELECT 1 FROM public.purchase_invoices p WHERE p.id = purchase_id AND public.can_write(p.company_id)));
CREATE POLICY "Company writers delete" ON public.purchase_items FOR DELETE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.purchase_invoices p WHERE p.id = purchase_id AND public.can_write(p.company_id)));

CREATE POLICY "Company members view logs" ON public.audit_logs FOR SELECT TO authenticated
  USING (company_id = public.current_company_id());
CREATE POLICY "Members add own logs" ON public.audit_logs FOR INSERT TO authenticated
  WITH CHECK (company_id = public.current_company_id() AND user_id = auth.uid());

CREATE TRIGGER trg_companies_updated BEFORE UPDATE ON public.companies FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE TRIGGER trg_profiles_updated BEFORE UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE TRIGGER trg_suppliers_updated BEFORE UPDATE ON public.suppliers FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE TRIGGER trg_products_updated BEFORE UPDATE ON public.products FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE TRIGGER trg_invoices_updated BEFORE UPDATE ON public.purchase_invoices FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- private storage for invoice files, path: <company_id>/...
CREATE POLICY "Company members read invoice files" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'purchase-invoices' AND (storage.foldername(name))[1] = public.current_company_id()::text);
CREATE POLICY "Company writers upload invoice files" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'purchase-invoices' AND (storage.foldername(name))[1] = public.current_company_id()::text AND public.can_write(public.current_company_id()));
CREATE POLICY "Company writers delete invoice files" ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'purchase-invoices' AND (storage.foldername(name))[1] = public.current_company_id()::text AND public.can_write(public.current_company_id()));