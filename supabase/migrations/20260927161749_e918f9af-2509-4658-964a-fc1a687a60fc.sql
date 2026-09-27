ALTER TABLE public.suppliers ADD COLUMN IF NOT EXISTS payment_terms text;

UPDATE public.suppliers SET gstin = upper(trim(gstin)) WHERE gstin IS NOT NULL;
UPDATE public.suppliers SET gstin = NULL WHERE gstin = '';

CREATE UNIQUE INDEX IF NOT EXISTS suppliers_company_gstin_unique
  ON public.suppliers(company_id, gstin) WHERE gstin IS NOT NULL;

CREATE OR REPLACE FUNCTION public.normalize_supplier()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  NEW.name := trim(NEW.name);
  IF NEW.name = '' THEN RAISE EXCEPTION 'Supplier name is required'; END IF;
  NEW.gstin := upper(nullif(trim(coalesce(NEW.gstin, '')), ''));
  IF NEW.gstin IS NOT NULL AND NEW.gstin !~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$' THEN
    RAISE EXCEPTION 'Invalid GSTIN format';
  END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER trg_suppliers_normalize BEFORE INSERT OR UPDATE ON public.suppliers
  FOR EACH ROW EXECUTE FUNCTION public.normalize_supplier();

CREATE UNIQUE INDEX IF NOT EXISTS product_aliases_unique
  ON public.product_aliases(company_id, coalesce(supplier_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(alias_name));