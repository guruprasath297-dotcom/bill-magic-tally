CREATE OR REPLACE FUNCTION public.fail_tally_master_sync(_company uuid, _sync_id uuid, _master_type text, _message text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  run_counts jsonb;
  metric jsonb;
BEGIN
  IF length(trim(coalesce(_message,''))) = 0 OR length(_message) > 2000 THEN
    RAISE EXCEPTION 'Tally master sync failure detail is invalid';
  END IF;
  IF _master_type IS NOT NULL AND trim(_master_type) <> '' AND _master_type NOT IN ('STOCK_ITEM','LEDGER','UNIT','STOCK_GROUP','LEDGER_GROUP','GODOWN') THEN
    RAISE EXCEPTION 'Unsupported Tally master type';
  END IF;
  SELECT counts INTO run_counts FROM public.tally_master_sync_runs
  WHERE id = _sync_id AND company_id = _company AND status = 'RUNNING'
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Tally master sync run is not active'; END IF;

  IF _master_type IS NOT NULL AND trim(_master_type) <> '' THEN
    metric := coalesce(run_counts->_master_type, '{}'::jsonb) || jsonb_build_object(
      'status', 'FAILED', 'error', _message, 'records_saved', 0, 'records_updated', 0,
      'staged_new', 0, 'staged_updated', 0
    );
    run_counts := jsonb_set(run_counts, ARRAY[_master_type], metric, true);
  END IF;
  DELETE FROM public.tally_master_sync_staging WHERE company_id = _company AND sync_id = _sync_id;
  UPDATE public.tally_master_sync_runs SET status = 'FAILED', counts = run_counts,
    error_message = _message, completed_at = now()
  WHERE id = _sync_id AND company_id = _company AND status = 'RUNNING';
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.fail_tally_master_sync(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fail_tally_master_sync(uuid, uuid, text, text) TO service_role;