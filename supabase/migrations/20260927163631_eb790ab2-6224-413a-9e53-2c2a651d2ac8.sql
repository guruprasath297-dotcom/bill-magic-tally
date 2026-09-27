ALTER TABLE public.purchase_invoices DROP CONSTRAINT IF EXISTS purchase_invoices_status_check;
ALTER TABLE public.purchase_invoices ADD CONSTRAINT purchase_invoices_status_check
  CHECK (status IN ('DRAFT','AI_PROCESSING','AI_PROCESSING_FAILED','PENDING_REVIEW','CONFIRMED','CANCELLED','APPROVED','REJECTED'));
ALTER TABLE public.purchase_invoices ADD COLUMN IF NOT EXISTS confirmed_at timestamptz, ADD COLUMN IF NOT EXISTS confirmed_by uuid;
CREATE INDEX IF NOT EXISTS stock_movements_purchase_idx ON public.stock_movements(purchase_id);
CREATE INDEX IF NOT EXISTS audit_logs_entity_idx ON public.audit_logs(entity_id);

-- Runs as the caller (RLS applies); everything happens in one transaction.
CREATE OR REPLACE FUNCTION public.confirm_purchase(_purchase uuid, _allow_duplicate boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE
  inv public.purchase_invoices%ROWTYPE;
  it record;
  before_qty numeric;
  add_qty numeric;
  dup uuid;
  n int := 0;
BEGIN
  SELECT * INTO inv FROM public.purchase_invoices WHERE id = _purchase FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Purchase not found.'; END IF;
  IF NOT public.can_write(inv.company_id) THEN RAISE EXCEPTION 'Your role cannot confirm purchases.'; END IF;
  IF inv.status IN ('CONFIRMED','CANCELLED','APPROVED') THEN RAISE EXCEPTION 'This purchase is already %.', lower(inv.status); END IF;
  IF inv.supplier_id IS NULL THEN RAISE EXCEPTION 'Select a supplier.'; END IF;
  IF coalesce(trim(inv.invoice_number),'') = '' THEN RAISE EXCEPTION 'Enter the invoice number.'; END IF;
  IF inv.invoice_date IS NULL THEN RAISE EXCEPTION 'Enter the invoice date.'; END IF;
  IF inv.grand_total <= 0 THEN RAISE EXCEPTION 'Enter the invoice grand total.'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.purchase_items WHERE purchase_id = _purchase) THEN RAISE EXCEPTION 'Add at least one item.'; END IF;
  IF EXISTS (SELECT 1 FROM public.purchase_items WHERE purchase_id = _purchase AND product_id IS NULL) THEN RAISE EXCEPTION 'Every item needs a product.'; END IF;
  IF EXISTS (SELECT 1 FROM public.purchase_items WHERE purchase_id = _purchase AND (quantity <= 0 OR rate <= 0)) THEN RAISE EXCEPTION 'Every item needs a quantity and rate above zero.'; END IF;

  IF NOT _allow_duplicate THEN
    SELECT id INTO dup FROM public.purchase_invoices
     WHERE company_id = inv.company_id AND id <> inv.id AND status NOT IN ('CANCELLED')
       AND supplier_id = inv.supplier_id
       AND (upper(trim(invoice_number)) = upper(trim(inv.invoice_number))
            OR (invoice_date = inv.invoice_date AND abs(grand_total - inv.grand_total) < 1))
     LIMIT 1;
    IF dup IS NOT NULL THEN RAISE EXCEPTION 'DUPLICATE:%', dup; END IF;
  END IF;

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
  INSERT INTO public.audit_logs(company_id, action, entity_type, entity_id, metadata) VALUES
    (inv.company_id, 'PURCHASE_CONFIRMED', 'purchase', _purchase, jsonb_build_object('invoice_number', inv.invoice_number, 'grand_total', inv.grand_total, 'duplicate_override', _allow_duplicate)),
    (inv.company_id, 'STOCK_UPDATED', 'purchase', _purchase, jsonb_build_object('products', n));
  RETURN jsonb_build_object('ok', true, 'products', n);
END $$;

CREATE OR REPLACE FUNCTION public.cancel_purchase(_purchase uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE
  inv public.purchase_invoices%ROWTYPE;
  mv record;
  before_qty numeric;
BEGIN
  SELECT * INTO inv FROM public.purchase_invoices WHERE id = _purchase FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Purchase not found.'; END IF;
  IF NOT public.can_write(inv.company_id) THEN RAISE EXCEPTION 'Your role cannot cancel purchases.'; END IF;
  IF inv.status = 'CANCELLED' THEN RAISE EXCEPTION 'Already cancelled.'; END IF;
  IF inv.tally_status = 'SENT' THEN RAISE EXCEPTION 'This purchase is already in Tally.'; END IF;
  IF inv.status = 'CONFIRMED' THEN
    FOR mv IN SELECT product_id, sum(quantity) q FROM public.stock_movements WHERE purchase_id = _purchase GROUP BY product_id LOOP
      SELECT current_stock INTO before_qty FROM public.products WHERE id = mv.product_id FOR UPDATE;
      UPDATE public.products SET current_stock = before_qty - mv.q WHERE id = mv.product_id;
      INSERT INTO public.stock_movements(company_id, product_id, purchase_id, movement_type, quantity, balance_before, balance_after)
        VALUES (inv.company_id, mv.product_id, _purchase, 'ADJUSTMENT', -mv.q, before_qty, before_qty - mv.q);
    END LOOP;
  END IF;
  UPDATE public.purchase_invoices SET status = 'CANCELLED' WHERE id = _purchase;
  INSERT INTO public.audit_logs(company_id, action, entity_type, entity_id, metadata)
    VALUES (inv.company_id, 'PURCHASE_CANCELLED', 'purchase', _purchase, jsonb_build_object('stock_reversed', inv.status = 'CONFIRMED'));
  RETURN jsonb_build_object('ok', true);
END $$;

REVOKE ALL ON FUNCTION public.confirm_purchase(uuid, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.cancel_purchase(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_purchase(uuid, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_purchase(uuid) TO authenticated;