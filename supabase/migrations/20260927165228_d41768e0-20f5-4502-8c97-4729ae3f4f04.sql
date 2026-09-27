CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

CREATE TABLE public.tally_bridges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  name text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  token_prefix text NOT NULL,
  computer_name text,
  status text NOT NULL DEFAULT 'DISCONNECTED' CHECK (status IN ('CONNECTED','DISCONNECTED','TALLY_NOT_RUNNING','ERROR')),
  tally_running boolean NOT NULL DEFAULT false,
  tally_company text,
  tally_version text,
  bridge_version text,
  last_error text,
  last_heartbeat_at timestamptz,
  revoked_at timestamptz,
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX tally_bridges_company_idx ON public.tally_bridges(company_id);
GRANT SELECT (id, company_id, name, token_prefix, computer_name, status, tally_running, tally_company, tally_version, bridge_version, last_error, last_heartbeat_at, revoked_at, created_by, created_at, updated_at) ON public.tally_bridges TO authenticated;
GRANT ALL ON public.tally_bridges TO service_role;
ALTER TABLE public.tally_bridges ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Members view bridges" ON public.tally_bridges FOR SELECT TO authenticated USING (company_id = public.current_company_id());
CREATE TRIGGER tally_bridges_updated BEFORE UPDATE ON public.tally_bridges FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.tally_sync_queue ADD COLUMN bridge_id uuid REFERENCES public.tally_bridges(id) ON DELETE SET NULL,
  ADD COLUMN locked_at timestamptz, ADD COLUMN tally_response jsonb, ADD COLUMN synced_at timestamptz;
ALTER TABLE public.purchase_invoices ADD COLUMN tally_response jsonb, ADD COLUMN synced_at timestamptz;

-- Register: returns the plain token once; only its hash is stored.
CREATE OR REPLACE FUNCTION public.register_tally_bridge(_name text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE c uuid := public.current_company_id(); tok text; bid uuid;
BEGIN
  IF c IS NULL OR NOT public.has_company_role(c, ARRAY['SUPER_ADMIN','ADMIN','ACCOUNTANT']::public.app_role[]) THEN
    RAISE EXCEPTION 'Only admins or accountants can register a bridge.';
  END IF;
  IF coalesce(trim(_name),'') = '' OR length(_name) > 80 THEN RAISE EXCEPTION 'Enter a bridge name (up to 80 characters).'; END IF;
  tok := 'tb_' || encode(gen_random_bytes(32), 'hex');
  INSERT INTO public.tally_bridges(company_id, name, token_hash, token_prefix, created_by)
    VALUES (c, trim(_name), encode(digest(tok, 'sha256'), 'hex'), left(tok, 10), auth.uid()) RETURNING id INTO bid;
  INSERT INTO public.audit_logs(company_id, action, entity_type, entity_id, metadata)
    VALUES (c, 'TALLY_BRIDGE_REGISTERED', 'tally_bridge', bid, jsonb_build_object('name', trim(_name)));
  RETURN jsonb_build_object('id', bid, 'token', tok);
END $$;

CREATE OR REPLACE FUNCTION public.revoke_tally_bridge(_bridge uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c uuid := public.current_company_id();
BEGIN
  IF c IS NULL OR NOT public.has_company_role(c, ARRAY['SUPER_ADMIN','ADMIN','ACCOUNTANT']::public.app_role[]) THEN
    RAISE EXCEPTION 'Only admins or accountants can revoke a bridge.';
  END IF;
  UPDATE public.tally_bridges SET revoked_at = now(), status = 'DISCONNECTED' WHERE id = _bridge AND company_id = c AND revoked_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Bridge not found.'; END IF;
  -- Release any jobs it was holding
  UPDATE public.tally_sync_queue SET status = 'READY', bridge_id = NULL, locked_at = NULL WHERE bridge_id = _bridge AND status = 'SYNCING';
  INSERT INTO public.audit_logs(company_id, action, entity_type, entity_id, metadata) VALUES (c, 'TALLY_BRIDGE_REVOKED', 'tally_bridge', _bridge, '{}'::jsonb);
END $$;

REVOKE ALL ON FUNCTION public.register_tally_bridge(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.revoke_tally_bridge(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.register_tally_bridge(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_tally_bridge(uuid) TO authenticated;