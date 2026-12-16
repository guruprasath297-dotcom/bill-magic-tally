ALTER TABLE public.tally_master_action_queue ADD COLUMN source_company text;

CREATE OR REPLACE FUNCTION public.switch_tally_master_company(_company_id uuid, _user_id uuid, _company_name text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  current_name text;
  available jsonb;
BEGIN
  SELECT tally_company_name, tally_companies INTO current_name, available
  FROM public.tally_settings WHERE company_id = _company_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tally settings are not available';
  END IF;
  IF NOT (coalesce(available, '[]'::jsonb) @> jsonb_build_array(_company_name)) THEN
    RAISE EXCEPTION 'The selected TallyPrime company is not currently reported by the Windows Bridge';
  END IF;
  IF current_name = _company_name THEN
    RETURN true;
  END IF;
  IF EXISTS (SELECT 1 FROM public.tally_master_sync_runs WHERE company_id = _company_id AND status IN ('QUEUED','RUNNING')) THEN
    RAISE EXCEPTION 'Wait for the current Tally master refresh to finish before changing companies';
  END IF;
  IF EXISTS (SELECT 1 FROM public.tally_sync_queue WHERE company_id = _company_id AND status <> 'SYNCED') THEN
    RAISE EXCEPTION 'Finish or resolve the waiting Tally purchases before changing companies';
  END IF;
  IF EXISTS (SELECT 1 FROM public.tally_master_action_queue WHERE company_id = _company_id AND status IN ('QUEUED','PROCESSING')) THEN
    RAISE EXCEPTION 'Wait for the approved Tally master creation to finish before changing companies';
  END IF;

  UPDATE public.tally_settings SET tally_company_name = _company_name, master_last_sync_at = NULL,
    master_full_sync_at = NULL, master_last_alter_id = 0
  WHERE company_id = _company_id;
  UPDATE public.tally_stock_items SET is_active = false WHERE company_id = _company_id;
  UPDATE public.tally_ledgers SET is_active = false WHERE company_id = _company_id;
  UPDATE public.tally_units SET is_active = false WHERE company_id = _company_id;
  UPDATE public.tally_stock_groups SET is_active = false WHERE company_id = _company_id;
  UPDATE public.tally_ledger_groups SET is_active = false WHERE company_id = _company_id;
  UPDATE public.tally_godowns SET is_active = false WHERE company_id = _company_id;
  INSERT INTO public.tally_master_sync_runs(company_id, requested_by, source_company, sync_mode, status, since_alter_id)
  VALUES (_company_id, _user_id, _company_name, 'FULL', 'QUEUED', 0);
  INSERT INTO public.audit_logs(company_id, user_id, action, entity_type, entity_id, metadata)
  VALUES (_company_id, _user_id, 'TALLY_COMPANY_SELECTED', 'tally_settings', _company_id, jsonb_build_object('company_name', _company_name));
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.switch_tally_master_company(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.switch_tally_master_company(uuid, uuid, text) TO service_role;