-- 1. Stock movements are append-only
DROP POLICY IF EXISTS "Company writers update" ON public.stock_movements;
DROP POLICY IF EXISTS "Company writers delete" ON public.stock_movements;
REVOKE UPDATE, DELETE ON public.stock_movements FROM authenticated;

-- 2. Guard purchase invoices
CREATE OR REPLACE FUNCTION public.guard_purchase_invoice() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE trusted boolean := coalesce(current_setting('app.trusted_purchase_op', true), '') = 'on' OR current_user <> 'authenticated';
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status IN ('CONFIRMED','CANCELLED') AND NOT trusted THEN RAISE EXCEPTION 'Confirmed or cancelled purchases cannot be deleted.'; END IF;
    RETURN OLD;
  END IF;
  IF trusted THEN RETURN NEW; END IF;
  IF NEW.tally_status IS DISTINCT FROM OLD.tally_status OR NEW.tally_voucher_number IS DISTINCT FROM OLD.tally_voucher_number
     OR NEW.tally_response IS DISTINCT FROM OLD.tally_response OR NEW.synced_at IS DISTINCT FROM OLD.synced_at THEN
    RAISE EXCEPTION 'Tally details are set only by the Tally Bridge.';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('CONFIRMED','CANCELLED','APPROVED') THEN
    RAISE EXCEPTION 'Use the Confirm or Cancel button.';
  END IF;
  IF NEW.confirmed_at IS DISTINCT FROM OLD.confirmed_at OR NEW.confirmed_by IS DISTINCT FROM OLD.confirmed_by THEN
    RAISE EXCEPTION 'Confirmation details cannot be changed.';
  END IF;
  IF OLD.status IN ('CONFIRMED','CANCELLED') THEN RAISE EXCEPTION 'This purchase is locked because it is %.', lower(OLD.status); END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER purchase_invoices_guard BEFORE UPDATE OR DELETE ON public.purchase_invoices FOR EACH ROW EXECUTE FUNCTION public.guard_purchase_invoice();

-- 3. Guard purchase items of locked purchases
CREATE OR REPLACE FUNCTION public.guard_purchase_item() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE st text;
BEGIN
  IF current_user <> 'authenticated' OR coalesce(current_setting('app.trusted_purchase_op', true), '') = 'on' THEN RETURN coalesce(NEW, OLD); END IF;
  SELECT status INTO st FROM public.purchase_invoices WHERE id = coalesce(NEW.purchase_id, OLD.purchase_id);
  IF st IN ('CONFIRMED','CANCELLED') THEN RAISE EXCEPTION 'Items of a % purchase cannot be changed.', lower(st); END IF;
  IF TG_OP = 'UPDATE' AND NEW.purchase_id <> OLD.purchase_id THEN
    SELECT status INTO st FROM public.purchase_invoices WHERE id = OLD.purchase_id;
    IF st IN ('CONFIRMED','CANCELLED') THEN RAISE EXCEPTION 'Items of a % purchase cannot be changed.', lower(st); END IF;
  END IF;
  RETURN coalesce(NEW, OLD);
END $$;
CREATE TRIGGER purchase_items_guard BEFORE INSERT OR UPDATE OR DELETE ON public.purchase_items FOR EACH ROW EXECUTE FUNCTION public.guard_purchase_item();

-- 4. Guard Tally queue: users may only retry FAILED -> READY; inserts only as READY
CREATE OR REPLACE FUNCTION public.guard_tally_queue() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF current_user <> 'authenticated' OR coalesce(current_setting('app.trusted_purchase_op', true), '') = 'on' THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'READY' OR NEW.attempts <> 0 OR NEW.bridge_id IS NOT NULL OR NEW.tally_response IS NOT NULL OR NEW.synced_at IS NOT NULL
       OR NEW.idempotency_key <> NEW.company_id::text || ':' || NEW.purchase_id::text THEN
      RAISE EXCEPTION 'Invalid Tally queue entry.';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT (OLD.status = 'FAILED' AND NEW.status = 'READY') OR NEW.idempotency_key <> OLD.idempotency_key OR NEW.attempts <> OLD.attempts
     OR NEW.tally_response IS DISTINCT FROM OLD.tally_response OR NEW.synced_at IS DISTINCT FROM OLD.synced_at OR NEW.purchase_id <> OLD.purchase_id THEN
    RAISE EXCEPTION 'Only failed Tally syncs can be retried.';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tally_sync_queue_guard BEFORE INSERT OR UPDATE ON public.tally_sync_queue FOR EACH ROW EXECUTE FUNCTION public.guard_tally_queue();

-- 5. Manual stock edits get an ADJUSTMENT movement
CREATE OR REPLACE FUNCTION public.log_manual_stock_change() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.current_stock IS DISTINCT FROM OLD.current_stock
     AND coalesce(current_setting('app.trusted_purchase_op', true), '') <> 'on' THEN
    INSERT INTO public.stock_movements(company_id, product_id, movement_type, quantity, balance_before, balance_after)
      VALUES (NEW.company_id, NEW.id, 'ADJUSTMENT', NEW.current_stock - OLD.current_stock, OLD.current_stock, NEW.current_stock);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER products_stock_adjustment AFTER UPDATE OF current_stock ON public.products FOR EACH ROW EXECUTE FUNCTION public.log_manual_stock_change();

-- 6. Confirm / cancel mark themselves as trusted for this transaction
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
    (inv.company_id, auth.uid(), 'PURCHASE_CONFIRMED', 'purchase', _purchase, jsonb_build_object('invoice_number', inv.invoice_number, 'grand_total', inv.grand_total, 'duplicate_override', _allow_duplicate)),
    (inv.company_id, auth.uid(), 'STOCK_UPDATED', 'purchase', _purchase, jsonb_build_object('products', n));
  PERFORM set_config('app.trusted_purchase_op', '', true);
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
  IF inv.tally_status IN ('SYNCED','SYNCING') THEN RAISE EXCEPTION 'This purchase is already in Tally.'; END IF;
  PERFORM set_config('app.trusted_purchase_op', 'on', true);
  IF inv.status = 'CONFIRMED' THEN
    FOR mv IN SELECT product_id, sum(quantity) q FROM public.stock_movements WHERE purchase_id = _purchase GROUP BY product_id LOOP
      SELECT current_stock INTO before_qty FROM public.products WHERE id = mv.product_id FOR UPDATE;
      UPDATE public.products SET current_stock = before_qty - mv.q WHERE id = mv.product_id;
      INSERT INTO public.stock_movements(company_id, product_id, purchase_id, movement_type, quantity, balance_before, balance_after)
        VALUES (inv.company_id, mv.product_id, _purchase, 'ADJUSTMENT', -mv.q, before_qty, before_qty - mv.q);
    END LOOP;
  END IF;
  DELETE FROM public.tally_sync_queue WHERE purchase_id = _purchase;
  UPDATE public.purchase_invoices SET status = 'CANCELLED', tally_status = 'NOT_SENT' WHERE id = _purchase;
  INSERT INTO public.audit_logs(company_id, user_id, action, entity_type, entity_id, metadata)
    VALUES (inv.company_id, auth.uid(), 'PURCHASE_CANCELLED', 'purchase', _purchase, jsonb_build_object('stock_reversed', inv.status = 'CONFIRMED'));
  PERFORM set_config('app.trusted_purchase_op', '', true);
  RETURN jsonb_build_object('ok', true);
END $$;