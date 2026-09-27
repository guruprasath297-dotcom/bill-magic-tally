UPDATE public.purchase_invoices SET tally_status = CASE tally_status WHEN 'QUEUED' THEN 'READY' WHEN 'SENT' THEN 'SYNCED' ELSE tally_status END;
ALTER TABLE public.purchase_invoices DROP CONSTRAINT IF EXISTS purchase_invoices_tally_status_check;
ALTER TABLE public.purchase_invoices ADD CONSTRAINT purchase_invoices_tally_status_check CHECK (tally_status IN ('NOT_SENT','READY','SYNCING','SYNCED','FAILED'));

CREATE TABLE public.tally_settings (
  company_id uuid PRIMARY KEY REFERENCES public.companies(id) ON DELETE CASCADE,
  connection_mode text NOT NULL DEFAULT 'JSON' CHECK (connection_mode IN ('JSON','JSONEX','XML')),
  port integer NOT NULL DEFAULT 9000 CHECK (port BETWEEN 1 AND 65535),
  tally_version text,
  tally_company_name text,
  bridge_last_seen_at timestamptz,
  last_sync_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE ON public.tally_settings TO authenticated;
GRANT ALL ON public.tally_settings TO service_role;
ALTER TABLE public.tally_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Members view tally settings" ON public.tally_settings FOR SELECT TO authenticated USING (company_id = public.current_company_id());
CREATE POLICY "Admins add tally settings" ON public.tally_settings FOR INSERT TO authenticated WITH CHECK (company_id = public.current_company_id() AND public.has_company_role(company_id, ARRAY['SUPER_ADMIN','ADMIN','ACCOUNTANT']::public.app_role[]));
CREATE POLICY "Admins edit tally settings" ON public.tally_settings FOR UPDATE TO authenticated USING (company_id = public.current_company_id() AND public.has_company_role(company_id, ARRAY['SUPER_ADMIN','ADMIN','ACCOUNTANT']::public.app_role[])) WITH CHECK (company_id = public.current_company_id());
CREATE TRIGGER tally_settings_updated BEFORE UPDATE ON public.tally_settings FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TABLE public.tally_sync_queue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  purchase_id uuid NOT NULL REFERENCES public.purchase_invoices(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'READY' CHECK (status IN ('READY','SYNCING','SYNCED','FAILED')),
  attempts integer NOT NULL DEFAULT 0,
  idempotency_key text NOT NULL UNIQUE,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (purchase_id)
);
CREATE INDEX tally_sync_queue_company_status_idx ON public.tally_sync_queue(company_id, status);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.tally_sync_queue TO authenticated;
GRANT ALL ON public.tally_sync_queue TO service_role;
ALTER TABLE public.tally_sync_queue ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Members view sync queue" ON public.tally_sync_queue FOR SELECT TO authenticated USING (company_id = public.current_company_id());
CREATE POLICY "Writers add to sync queue" ON public.tally_sync_queue FOR INSERT TO authenticated WITH CHECK (public.can_write(company_id));
CREATE POLICY "Writers update sync queue" ON public.tally_sync_queue FOR UPDATE TO authenticated USING (public.can_write(company_id)) WITH CHECK (public.can_write(company_id));
CREATE POLICY "Writers remove unsynced queue" ON public.tally_sync_queue FOR DELETE TO authenticated USING (public.can_write(company_id) AND status IN ('READY','FAILED'));
CREATE TRIGGER tally_sync_queue_updated BEFORE UPDATE ON public.tally_sync_queue FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Keep purchase tally_status mirrored from the queue.
CREATE OR REPLACE FUNCTION public.mirror_tally_status() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    UPDATE public.purchase_invoices SET tally_status = 'NOT_SENT' WHERE id = OLD.purchase_id;
    RETURN OLD;
  END IF;
  UPDATE public.purchase_invoices SET tally_status = NEW.status WHERE id = NEW.purchase_id;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.mirror_tally_status() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER tally_sync_queue_mirror AFTER INSERT OR UPDATE OF status OR DELETE ON public.tally_sync_queue FOR EACH ROW EXECUTE FUNCTION public.mirror_tally_status();

-- Tally masters (structure only)
CREATE TABLE public.tally_ledgers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  name text NOT NULL, parent_group text, gstin text, tally_guid text, synced_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, name)
);
CREATE TABLE public.tally_units (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  symbol text NOT NULL, formal_name text, decimal_places integer NOT NULL DEFAULT 0, tally_guid text, synced_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, symbol)
);
CREATE TABLE public.tally_stock_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  name text NOT NULL, parent_group text, base_unit text, hsn_code text, gst_rate numeric, tally_guid text, synced_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, name)
);
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['tally_ledgers','tally_units','tally_stock_items'] LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY "Members view" ON public.%I FOR SELECT TO authenticated USING (company_id = public.current_company_id())', t);
    EXECUTE format('CREATE POLICY "Admins manage" ON public.%I FOR ALL TO authenticated USING (company_id = public.current_company_id() AND public.has_company_role(company_id, ARRAY[''SUPER_ADMIN'',''ADMIN'',''ACCOUNTANT'']::public.app_role[])) WITH CHECK (company_id = public.current_company_id() AND public.has_company_role(company_id, ARRAY[''SUPER_ADMIN'',''ADMIN'',''ACCOUNTANT'']::public.app_role[]))', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column()', t || '_updated', t);
  END LOOP;
END $$;

-- Queue confirmed purchases (idempotency key = company:purchase)
CREATE OR REPLACE FUNCTION public.enqueue_tally_on_confirm() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
BEGIN
  IF NEW.status = 'CONFIRMED' AND OLD.status IS DISTINCT FROM 'CONFIRMED' THEN
    INSERT INTO public.tally_sync_queue(company_id, purchase_id, status, idempotency_key)
      VALUES (NEW.company_id, NEW.id, 'READY', NEW.company_id::text || ':' || NEW.id::text)
      ON CONFLICT (purchase_id) DO NOTHING;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER purchase_enqueue_tally AFTER UPDATE OF status ON public.purchase_invoices FOR EACH ROW EXECUTE FUNCTION public.enqueue_tally_on_confirm();

-- Backfill already-confirmed purchases
INSERT INTO public.tally_sync_queue(company_id, purchase_id, status, idempotency_key)
SELECT company_id, id, 'READY', company_id::text || ':' || id::text FROM public.purchase_invoices
WHERE status = 'CONFIRMED' AND tally_status IN ('NOT_SENT','READY')
ON CONFLICT (purchase_id) DO NOTHING;

-- Cancel: block if syncing/synced; otherwise drop from queue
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
  INSERT INTO public.audit_logs(company_id, action, entity_type, entity_id, metadata)
    VALUES (inv.company_id, 'PURCHASE_CANCELLED', 'purchase', _purchase, jsonb_build_object('stock_reversed', inv.status = 'CONFIRMED'));
  RETURN jsonb_build_object('ok', true);
END $$;