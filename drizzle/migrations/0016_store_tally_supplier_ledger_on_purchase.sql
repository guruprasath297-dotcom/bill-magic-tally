ALTER TABLE public.purchase_invoices
  ADD COLUMN IF NOT EXISTS tally_supplier_ledger_name text,
  ADD COLUMN IF NOT EXISTS tally_supplier_gstin text;

COMMENT ON COLUMN public.purchase_invoices.tally_supplier_ledger_name IS 'Company-scoped snapshot of the exact Tally Sundry Creditors Ledger selected for this purchase; DEPRECATED only if replaced by a normalized master reference.';
COMMENT ON COLUMN public.purchase_invoices.tally_supplier_gstin IS 'GSTIN snapshot associated with the selected Tally supplier Ledger at bill review time.';

CREATE INDEX IF NOT EXISTS purchase_invoices_company_tally_supplier_ledger_idx
  ON public.purchase_invoices (company_id, tally_supplier_ledger_name)
  WHERE tally_supplier_ledger_name IS NOT NULL;

CREATE OR REPLACE FUNCTION public.confirm_purchase(_purchase uuid, _allow_duplicate boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $function$
DECLARE
  inv public.purchase_invoices%ROWTYPE;
  it record;
  before_qty numeric;
  add_qty numeric;
  dup uuid;
  n int := 0;
  supplier_ledger text;
BEGIN
  SELECT * INTO inv FROM public.purchase_invoices WHERE id = _purchase FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Purchase not found.'; END IF;
  IF NOT public.can_write(inv.company_id) THEN RAISE EXCEPTION 'Your role cannot confirm purchases.'; END IF;
  IF inv.status IN ('CONFIRMED','CANCELLED','APPROVED') THEN RAISE EXCEPTION 'This purchase is already %.', lower(inv.status); END IF;

  supplier_ledger := NULLIF(trim(inv.tally_supplier_ledger_name), '');
  IF supplier_ledger IS NULL AND inv.supplier_id IS NOT NULL THEN
    SELECT COALESCE(NULLIF(trim(s.tally_ledger_name), ''), NULLIF(trim(s.name), ''))
      INTO supplier_ledger
      FROM public.suppliers s
     WHERE s.id = inv.supplier_id AND s.company_id = inv.company_id;
  END IF;
  IF supplier_ledger IS NULL THEN
    RAISE EXCEPTION 'Select an existing Tally supplier Ledger under Sundry Creditors.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.tally_settings ts
      JOIN public.tally_master_sync_runs r
        ON r.company_id = ts.company_id
       AND r.status = 'COMPLETED'
       AND lower(trim(r.source_company)) = lower(trim(ts.tally_company_name))
      JOIN public.tally_ledgers l
        ON l.company_id = ts.company_id
       AND l.name = supplier_ledger
       AND l.is_active = true
       AND upper(trim(l.parent_group)) = 'SUNDRY CREDITORS'
     WHERE ts.company_id = inv.company_id
       AND r.completed_at = (
         SELECT max(r2.completed_at)
           FROM public.tally_master_sync_runs r2
          WHERE r2.company_id = ts.company_id
            AND r2.status = 'COMPLETED'
            AND lower(trim(r2.source_company)) = lower(trim(ts.tally_company_name))
       )
  ) THEN
    RAISE EXCEPTION 'Choose an active Tally supplier Ledger from the latest completed snapshot for the selected company.';
  END IF;

  IF coalesce(trim(inv.invoice_number),'') = '' THEN RAISE EXCEPTION 'Enter the invoice number.'; END IF;
  IF inv.invoice_date IS NULL THEN RAISE EXCEPTION 'Enter the invoice date.'; END IF;
  IF inv.grand_total <= 0 THEN RAISE EXCEPTION 'Enter the invoice grand total.'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.purchase_items WHERE purchase_id = _purchase) THEN RAISE EXCEPTION 'Add at least one item.'; END IF;
  IF EXISTS (SELECT 1 FROM public.purchase_items WHERE purchase_id = _purchase AND product_id IS NULL) THEN RAISE EXCEPTION 'Every item needs a product.'; END IF;
  IF EXISTS (SELECT 1 FROM public.purchase_items WHERE purchase_id = _purchase AND (quantity <= 0 OR rate <= 0)) THEN RAISE EXCEPTION 'Every item needs a quantity and rate above zero.'; END IF;

  IF NOT _allow_duplicate THEN
    SELECT p.id INTO dup
      FROM public.purchase_invoices p
      LEFT JOIN public.suppliers ps ON ps.id = p.supplier_id AND ps.company_id = p.company_id
     WHERE p.company_id = inv.company_id
       AND p.id <> inv.id
       AND p.status <> 'CANCELLED'
       AND (
         (inv.supplier_id IS NOT NULL AND p.supplier_id = inv.supplier_id)
         OR lower(trim(COALESCE(NULLIF(trim(p.tally_supplier_ledger_name), ''), NULLIF(trim(ps.tally_ledger_name), ''), NULLIF(trim(ps.name), ''), ''))) = lower(trim(supplier_ledger))
       )
       AND (upper(trim(p.invoice_number)) = upper(trim(inv.invoice_number))
            OR (p.invoice_date = inv.invoice_date AND abs(p.grand_total - inv.grand_total) < 1))
     LIMIT 1;
    IF dup IS NOT NULL THEN RAISE EXCEPTION 'DUPLICATE:%', dup; END IF;
  END IF;

  PERFORM set_config('app.trusted_purchase_op', 'on', true);
  FOR it IN SELECT product_id, sum(quantity + free_quantity) AS q FROM public.purchase_items WHERE purchase_id = _purchase GROUP BY product_id LOOP
    SELECT current_stock INTO before_qty FROM public.products WHERE id = it.product_id AND company_id = inv.company_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'A selected product no longer exists.'; END IF;
    add_qty := it.q;
    UPDATE public.products SET current_stock = before_qty + add_qty WHERE id = it.product_id;
    INSERT INTO public.stock_movements(company_id, product_id, purchase_id, movement_type, quantity, balance_before, balance_after)
      VALUES (inv.company_id, it.product_id, _purchase, 'PURCHASE', add_qty, before_qty, before_qty + add_qty);
    n := n + 1;
  END LOOP;

  UPDATE public.purchase_invoices SET status = 'CONFIRMED', confirmed_at = now(), confirmed_by = auth.uid() WHERE id = _purchase;
  INSERT INTO public.audit_logs(company_id, user_id, action, entity_type, entity_id, metadata) VALUES
    (inv.company_id, auth.uid(), 'PURCHASE_CONFIRMED', 'purchase', _purchase, jsonb_build_object('invoice_number', inv.invoice_number, 'grand_total', inv.grand_total, 'duplicate_override', _allow_duplicate, 'tally_supplier_ledger_name', supplier_ledger)),
    (inv.company_id, auth.uid(), 'STOCK_UPDATED', 'purchase', _purchase, jsonb_build_object('products', n));
  PERFORM set_config('app.trusted_purchase_op', '', true);
  RETURN jsonb_build_object('ok', true, 'products', n);
END $function$;