CREATE TABLE public.tally_master_sync_staging (
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  sync_id uuid NOT NULL REFERENCES public.tally_master_sync_runs(id) ON DELETE CASCADE,
  master_type text NOT NULL CHECK (master_type IN ('STOCK_ITEM','LEDGER','UNIT','STOCK_GROUP','LEDGER_GROUP','GODOWN')),
  record_name text NOT NULL,
  record jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (sync_id, master_type, record_name)
);
GRANT ALL ON public.tally_master_sync_staging TO service_role;
ALTER TABLE public.tally_master_sync_staging ENABLE ROW LEVEL SECURITY;
CREATE INDEX tally_master_sync_staging_company_run_idx ON public.tally_master_sync_staging(company_id, sync_id);

CREATE OR REPLACE FUNCTION public.stage_tally_master_batch(_company uuid, _sync_id uuid, _master_type text, _rows jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  run_counts jsonb;
  metric jsonb;
  received_rows integer;
  updated_rows integer := 0;
  invalid_rows integer;
  duplicate_rows integer;
BEGIN
  IF _master_type IS NULL OR _master_type NOT IN ('STOCK_ITEM','LEDGER','UNIT','STOCK_GROUP','LEDGER_GROUP','GODOWN') THEN
    RAISE EXCEPTION 'Unsupported Tally master type';
  END IF;
  IF jsonb_typeof(_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(_rows) > 200 THEN
    RAISE EXCEPTION 'Master batch must be an array of at most 200 rows';
  END IF;

  SELECT counts INTO run_counts FROM public.tally_master_sync_runs
  WHERE id = _sync_id AND company_id = _company AND status = 'RUNNING'
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Tally master sync run is not active'; END IF;

  SELECT count(*) INTO invalid_rows
  FROM jsonb_array_elements(_rows) AS e(value)
  WHERE jsonb_typeof(e.value) IS DISTINCT FROM 'object'
    OR nullif(trim(e.value->>'name'), '') IS NULL;
  IF invalid_rows > 0 THEN RAISE EXCEPTION 'Tally returned a master row without a name'; END IF;

  SELECT count(*) INTO duplicate_rows FROM (
    SELECT trim(e.value->>'name') AS record_name
    FROM jsonb_array_elements(_rows) AS e(value)
    GROUP BY trim(e.value->>'name')
    HAVING count(*) > 1
  ) duplicates;
  IF duplicate_rows > 0 THEN RAISE EXCEPTION 'Tally returned duplicate master names in one batch'; END IF;

  IF EXISTS (
    SELECT 1 FROM public.tally_master_sync_staging staged
    JOIN jsonb_array_elements(_rows) AS e(value)
      ON staged.record_name = trim(e.value->>'name')
    WHERE staged.company_id = _company AND staged.sync_id = _sync_id AND staged.master_type = _master_type
  ) THEN
    RAISE EXCEPTION 'Tally repeated a master name across batches';
  END IF;

  received_rows := jsonb_array_length(_rows);
  IF _master_type = 'STOCK_ITEM' THEN
    SELECT count(*) INTO updated_rows FROM public.tally_stock_items existing
    JOIN jsonb_array_elements(_rows) AS e(value) ON existing.name = trim(e.value->>'name')
    WHERE existing.company_id = _company;
  ELSIF _master_type = 'LEDGER' THEN
    SELECT count(*) INTO updated_rows FROM public.tally_ledgers existing
    JOIN jsonb_array_elements(_rows) AS e(value) ON existing.name = trim(e.value->>'name')
    WHERE existing.company_id = _company;
  ELSIF _master_type = 'UNIT' THEN
    SELECT count(*) INTO updated_rows FROM public.tally_units existing
    JOIN jsonb_array_elements(_rows) AS e(value) ON existing.symbol = trim(e.value->>'name')
    WHERE existing.company_id = _company;
  ELSIF _master_type = 'STOCK_GROUP' THEN
    SELECT count(*) INTO updated_rows FROM public.tally_stock_groups existing
    JOIN jsonb_array_elements(_rows) AS e(value) ON existing.name = trim(e.value->>'name')
    WHERE existing.company_id = _company;
  ELSIF _master_type = 'LEDGER_GROUP' THEN
    SELECT count(*) INTO updated_rows FROM public.tally_ledger_groups existing
    JOIN jsonb_array_elements(_rows) AS e(value) ON existing.name = trim(e.value->>'name')
    WHERE existing.company_id = _company;
  ELSE
    SELECT count(*) INTO updated_rows FROM public.tally_godowns existing
    JOIN jsonb_array_elements(_rows) AS e(value) ON existing.name = trim(e.value->>'name')
    WHERE existing.company_id = _company;
  END IF;

  INSERT INTO public.tally_master_sync_staging(company_id, sync_id, master_type, record_name, record)
  SELECT _company, _sync_id, _master_type, trim(e.value->>'name'),
    jsonb_set(e.value, '{name}', to_jsonb(trim(e.value->>'name')), true)
  FROM jsonb_array_elements(_rows) AS e(value);

  metric := coalesce(run_counts->_master_type, '{}'::jsonb);
  metric := metric || jsonb_build_object(
    'status', 'SYNCHRONIZING',
    'records_received', coalesce(nullif(metric->>'records_received','')::integer, 0) + received_rows,
    'staged_new', coalesce(nullif(metric->>'staged_new','')::integer, 0) + received_rows - updated_rows,
    'staged_updated', coalesce(nullif(metric->>'staged_updated','')::integer, 0) + updated_rows
  );
  run_counts := jsonb_set(run_counts, ARRAY[_master_type], metric, true);
  UPDATE public.tally_master_sync_runs SET counts = run_counts
  WHERE id = _sync_id AND company_id = _company AND status = 'RUNNING';

  RETURN jsonb_build_object('records_received', received_rows, 'records_new', received_rows - updated_rows, 'records_updated', updated_rows);
END;
$$;
REVOKE ALL ON FUNCTION public.stage_tally_master_batch(uuid, uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.stage_tally_master_batch(uuid, uuid, text, jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.reset_tally_master_sync(_company uuid, _sync_id uuid, _sync_mode text, _since_alter_id bigint)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF _sync_mode NOT IN ('FULL','INCREMENTAL') OR _since_alter_id < 0 OR (_sync_mode = 'FULL' AND _since_alter_id <> 0) THEN
    RAISE EXCEPTION 'Tally master sync restart parameters are invalid';
  END IF;
  PERFORM 1 FROM public.tally_master_sync_runs
  WHERE id = _sync_id AND company_id = _company AND status = 'RUNNING'
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Tally master sync run is not active'; END IF;
  DELETE FROM public.tally_master_sync_staging WHERE company_id = _company AND sync_id = _sync_id;
  UPDATE public.tally_master_sync_runs SET status = 'QUEUED', bridge_id = NULL, started_at = NULL,
    sync_mode = _sync_mode, since_alter_id = _since_alter_id, max_alter_id = NULL,
    counts = '{}'::jsonb, error_message = 'Restarting an interrupted Tally master refresh.'
  WHERE id = _sync_id AND company_id = _company AND status = 'RUNNING';
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.reset_tally_master_sync(uuid, uuid, text, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reset_tally_master_sync(uuid, uuid, text, bigint) TO service_role;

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
  IF _master_type IS NOT NULL AND _master_type NOT IN ('STOCK_ITEM','LEDGER','UNIT','STOCK_GROUP','LEDGER_GROUP','GODOWN') THEN
    RAISE EXCEPTION 'Unsupported Tally master type';
  END IF;
  SELECT counts INTO run_counts FROM public.tally_master_sync_runs
  WHERE id = _sync_id AND company_id = _company AND status = 'RUNNING'
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Tally master sync run is not active'; END IF;

  IF _master_type IS NOT NULL THEN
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

CREATE OR REPLACE FUNCTION public.finalize_tally_master_sync(_company uuid, _sync_id uuid, _max_alter_id bigint)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  sync_run public.tally_master_sync_runs%ROWTYPE;
  required_type text;
  expected_types text[] := ARRAY['STOCK_ITEM','LEDGER','UNIT','STOCK_GROUP','LEDGER_GROUP','GODOWN'];
  metric jsonb;
  run_counts jsonb;
  received_count integer;
  staged_count integer;
  payload jsonb;
  synced_at timestamptz := now();
BEGIN
  SELECT * INTO sync_run FROM public.tally_master_sync_runs
  WHERE id = _sync_id AND company_id = _company FOR UPDATE;
  IF NOT FOUND OR sync_run.status <> 'RUNNING' THEN RAISE EXCEPTION 'Tally master sync run is not active'; END IF;
  run_counts := sync_run.counts;

  FOREACH required_type IN ARRAY expected_types LOOP
    metric := run_counts->required_type;
    IF metric IS NULL OR metric->>'status' <> 'SYNCHRONIZING' OR metric->>'count' IS NULL THEN
      RAISE EXCEPTION 'Tally master sync is incomplete: % was not confirmed', required_type;
    END IF;
    received_count := (metric->>'count')::integer;
    IF received_count <> coalesce((metric->>'records_received')::integer, 0) THEN
      RAISE EXCEPTION 'Tally % export count did not match the records received', required_type;
    END IF;
    SELECT count(*) INTO staged_count FROM public.tally_master_sync_staging
    WHERE company_id = _company AND sync_id = _sync_id AND master_type = required_type;
    IF staged_count <> received_count THEN
      RAISE EXCEPTION 'Tally % export count did not match the complete staged records', required_type;
    END IF;
  END LOOP;

  IF sync_run.sync_mode = 'FULL' THEN
    IF (run_counts->'STOCK_ITEM'->>'count')::integer = 0 AND EXISTS (SELECT 1 FROM public.tally_stock_items WHERE company_id = _company AND is_active) THEN RAISE EXCEPTION 'Full sync returned no Stock Items while saved Stock Items exist'; END IF;
    IF (run_counts->'LEDGER'->>'count')::integer = 0 AND EXISTS (SELECT 1 FROM public.tally_ledgers WHERE company_id = _company AND is_active) THEN RAISE EXCEPTION 'Full sync returned no Ledgers while saved Ledgers exist'; END IF;
    IF (run_counts->'UNIT'->>'count')::integer = 0 AND EXISTS (SELECT 1 FROM public.tally_units WHERE company_id = _company AND is_active) THEN RAISE EXCEPTION 'Full sync returned no Units while saved Units exist'; END IF;
    IF (run_counts->'STOCK_GROUP'->>'count')::integer = 0 AND EXISTS (SELECT 1 FROM public.tally_stock_groups WHERE company_id = _company AND is_active) THEN RAISE EXCEPTION 'Full sync returned no Stock Groups while saved Stock Groups exist'; END IF;
    IF (run_counts->'LEDGER_GROUP'->>'count')::integer = 0 AND EXISTS (SELECT 1 FROM public.tally_ledger_groups WHERE company_id = _company AND is_active) THEN RAISE EXCEPTION 'Full sync returned no Ledger Groups while saved Ledger Groups exist'; END IF;
    IF (run_counts->'GODOWN'->>'count')::integer = 0 AND EXISTS (SELECT 1 FROM public.tally_godowns WHERE company_id = _company AND is_active) THEN RAISE EXCEPTION 'Full sync returned no Godowns while saved Godowns exist'; END IF;
  END IF;

  FOREACH required_type IN ARRAY expected_types LOOP
    SELECT coalesce(jsonb_agg(record ORDER BY record_name), '[]'::jsonb) INTO payload
    FROM public.tally_master_sync_staging
    WHERE company_id = _company AND sync_id = _sync_id AND master_type = required_type;
    PERFORM public.upsert_tally_master_batch(_company, _sync_id, required_type, payload);
  END LOOP;

  IF (run_counts->'STOCK_ITEM'->>'count')::integer <> (SELECT count(*)::integer FROM public.tally_stock_items WHERE company_id = _company AND last_seen_sync_id = _sync_id)
    OR (run_counts->'LEDGER'->>'count')::integer <> (SELECT count(*)::integer FROM public.tally_ledgers WHERE company_id = _company AND last_seen_sync_id = _sync_id)
    OR (run_counts->'UNIT'->>'count')::integer <> (SELECT count(*)::integer FROM public.tally_units WHERE company_id = _company AND last_seen_sync_id = _sync_id)
    OR (run_counts->'STOCK_GROUP'->>'count')::integer <> (SELECT count(*)::integer FROM public.tally_stock_groups WHERE company_id = _company AND last_seen_sync_id = _sync_id)
    OR (run_counts->'LEDGER_GROUP'->>'count')::integer <> (SELECT count(*)::integer FROM public.tally_ledger_groups WHERE company_id = _company AND last_seen_sync_id = _sync_id)
    OR (run_counts->'GODOWN'->>'count')::integer <> (SELECT count(*)::integer FROM public.tally_godowns WHERE company_id = _company AND last_seen_sync_id = _sync_id) THEN
    RAISE EXCEPTION 'Tally master batches do not match their confirmed counts';
  END IF;

  UPDATE public.tally_stock_items SET is_active = true WHERE company_id = _company AND last_seen_sync_id = _sync_id;
  UPDATE public.tally_ledgers SET is_active = true WHERE company_id = _company AND last_seen_sync_id = _sync_id;
  UPDATE public.tally_units SET is_active = true WHERE company_id = _company AND last_seen_sync_id = _sync_id;
  UPDATE public.tally_stock_groups SET is_active = true WHERE company_id = _company AND last_seen_sync_id = _sync_id;
  UPDATE public.tally_ledger_groups SET is_active = true WHERE company_id = _company AND last_seen_sync_id = _sync_id;
  UPDATE public.tally_godowns SET is_active = true WHERE company_id = _company AND last_seen_sync_id = _sync_id;

  UPDATE public.products p SET tally_stock_item_name = fresh.name
  FROM public.tally_stock_items old
  JOIN public.tally_stock_items fresh ON fresh.company_id = old.company_id AND fresh.tally_guid = old.tally_guid AND fresh.id <> old.id
  WHERE fresh.company_id = _company AND fresh.last_seen_sync_id = _sync_id AND old.is_active AND p.company_id = _company AND p.tally_stock_item_name = old.name;
  UPDATE public.suppliers p SET tally_ledger_name = fresh.name
  FROM public.tally_ledgers old
  JOIN public.tally_ledgers fresh ON fresh.company_id = old.company_id AND fresh.tally_guid = old.tally_guid AND fresh.id <> old.id
  WHERE fresh.company_id = _company AND fresh.last_seen_sync_id = _sync_id AND old.is_active AND p.company_id = _company AND p.tally_ledger_name = old.name;

  UPDATE public.tally_stock_items old SET is_active = false WHERE old.company_id = _company AND old.is_active AND EXISTS (SELECT 1 FROM public.tally_stock_items fresh WHERE fresh.company_id = old.company_id AND fresh.tally_guid = old.tally_guid AND fresh.id <> old.id AND fresh.last_seen_sync_id = _sync_id);
  UPDATE public.tally_ledgers old SET is_active = false WHERE old.company_id = _company AND old.is_active AND EXISTS (SELECT 1 FROM public.tally_ledgers fresh WHERE fresh.company_id = old.company_id AND fresh.tally_guid = old.tally_guid AND fresh.id <> old.id AND fresh.last_seen_sync_id = _sync_id);
  UPDATE public.tally_units old SET is_active = false WHERE old.company_id = _company AND old.is_active AND EXISTS (SELECT 1 FROM public.tally_units fresh WHERE fresh.company_id = old.company_id AND fresh.tally_guid = old.tally_guid AND fresh.id <> old.id AND fresh.last_seen_sync_id = _sync_id);
  UPDATE public.tally_stock_groups old SET is_active = false WHERE old.company_id = _company AND old.is_active AND EXISTS (SELECT 1 FROM public.tally_stock_groups fresh WHERE fresh.company_id = old.company_id AND fresh.tally_guid = old.tally_guid AND fresh.id <> old.id AND fresh.last_seen_sync_id = _sync_id);
  UPDATE public.tally_ledger_groups old SET is_active = false WHERE old.company_id = _company AND old.is_active AND EXISTS (SELECT 1 FROM public.tally_ledger_groups fresh WHERE fresh.company_id = old.company_id AND fresh.tally_guid = old.tally_guid AND fresh.id <> old.id AND fresh.last_seen_sync_id = _sync_id);
  UPDATE public.tally_godowns old SET is_active = false WHERE old.company_id = _company AND old.is_active AND EXISTS (SELECT 1 FROM public.tally_godowns fresh WHERE fresh.company_id = old.company_id AND fresh.tally_guid = old.tally_guid AND fresh.id <> old.id AND fresh.last_seen_sync_id = _sync_id);

  IF sync_run.sync_mode = 'FULL' THEN
    UPDATE public.tally_stock_items SET is_active = false WHERE company_id = _company AND is_active AND last_seen_sync_id IS DISTINCT FROM _sync_id;
    UPDATE public.tally_ledgers SET is_active = false WHERE company_id = _company AND is_active AND last_seen_sync_id IS DISTINCT FROM _sync_id;
    UPDATE public.tally_units SET is_active = false WHERE company_id = _company AND is_active AND last_seen_sync_id IS DISTINCT FROM _sync_id;
    UPDATE public.tally_stock_groups SET is_active = false WHERE company_id = _company AND is_active AND last_seen_sync_id IS DISTINCT FROM _sync_id;
    UPDATE public.tally_ledger_groups SET is_active = false WHERE company_id = _company AND is_active AND last_seen_sync_id IS DISTINCT FROM _sync_id;
    UPDATE public.tally_godowns SET is_active = false WHERE company_id = _company AND is_active AND last_seen_sync_id IS DISTINCT FROM _sync_id;
  END IF;

  FOREACH required_type IN ARRAY expected_types LOOP
    metric := coalesce(run_counts->required_type, '{}'::jsonb) || jsonb_build_object(
      'status', 'SYNCHRONIZED',
      'records_saved', coalesce((run_counts->required_type->>'staged_new')::integer, 0),
      'records_updated', coalesce((run_counts->required_type->>'staged_updated')::integer, 0),
      'last_successful_sync_at', synced_at
    );
    run_counts := jsonb_set(run_counts, ARRAY[required_type], metric, true);
  END LOOP;

  UPDATE public.tally_settings SET master_last_sync_at = synced_at,
    master_full_sync_at = CASE WHEN sync_run.sync_mode = 'FULL' THEN synced_at ELSE master_full_sync_at END,
    master_last_alter_id = greatest(master_last_alter_id, coalesce(_max_alter_id, 0))
  WHERE company_id = _company;
  DELETE FROM public.tally_master_sync_staging WHERE company_id = _company AND sync_id = _sync_id;
  UPDATE public.tally_master_sync_runs SET status = 'COMPLETED', counts = run_counts,
    max_alter_id = _max_alter_id, completed_at = synced_at, error_message = NULL
  WHERE id = _sync_id AND company_id = _company AND status = 'RUNNING';
END;
$$;
REVOKE ALL ON FUNCTION public.finalize_tally_master_sync(uuid, uuid, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_tally_master_sync(uuid, uuid, bigint) TO service_role;

COMMENT ON FUNCTION public.stage_tally_master_batch(uuid, uuid, text, jsonb) IS 'Stages validated Tally master rows and accumulates received/new/existing counts without changing live master records.';
COMMENT ON FUNCTION public.finalize_tally_master_sync(uuid, uuid, bigint) IS 'Atomically applies all staged Tally master types only after all six exports and saved row counts validate.';