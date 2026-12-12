CREATE OR REPLACE FUNCTION public.upsert_tally_master_batch(_company uuid, _sync_id uuid, _master_type text, _rows jsonb)
RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  affected_rows integer;
BEGIN
  IF jsonb_typeof(_rows) <> 'array' OR jsonb_array_length(_rows) > 200 THEN
    RAISE EXCEPTION 'Master batch must be an array of at most 200 rows';
  END IF;

  IF _master_type = 'STOCK_ITEM' THEN
    INSERT INTO public.tally_stock_items(company_id, name, parent_group, base_unit, hsn_code, gst_rate, description, tally_guid, alter_id, is_active, last_seen_sync_id, synced_at)
    SELECT _company, x.name, x.parent_group, x.base_unit, x.hsn_code, x.gst_rate, x.description, x.tally_guid, x.alter_id, false, _sync_id, now()
    FROM jsonb_to_recordset(_rows) AS x(name text, parent_group text, base_unit text, hsn_code text, gst_rate numeric, description text, tally_guid text, alter_id bigint)
    WHERE nullif(trim(x.name), '') IS NOT NULL
    ON CONFLICT (company_id, name) DO UPDATE SET parent_group = EXCLUDED.parent_group, base_unit = EXCLUDED.base_unit, hsn_code = EXCLUDED.hsn_code, gst_rate = EXCLUDED.gst_rate, description = EXCLUDED.description, tally_guid = EXCLUDED.tally_guid, alter_id = EXCLUDED.alter_id, last_seen_sync_id = _sync_id, synced_at = now();
  ELSIF _master_type = 'LEDGER' THEN
    INSERT INTO public.tally_ledgers(company_id, name, parent_group, gstin, tally_guid, alter_id, is_active, last_seen_sync_id, synced_at)
    SELECT _company, x.name, x.parent_group, x.gstin, x.tally_guid, x.alter_id, false, _sync_id, now()
    FROM jsonb_to_recordset(_rows) AS x(name text, parent_group text, gstin text, tally_guid text, alter_id bigint)
    WHERE nullif(trim(x.name), '') IS NOT NULL
    ON CONFLICT (company_id, name) DO UPDATE SET parent_group = EXCLUDED.parent_group, gstin = EXCLUDED.gstin, tally_guid = EXCLUDED.tally_guid, alter_id = EXCLUDED.alter_id, last_seen_sync_id = _sync_id, synced_at = now();
  ELSIF _master_type = 'UNIT' THEN
    INSERT INTO public.tally_units(company_id, symbol, formal_name, decimal_places, tally_guid, alter_id, is_active, last_seen_sync_id, synced_at)
    SELECT _company, x.name, x.formal_name, coalesce(x.decimal_places, 0), x.tally_guid, x.alter_id, false, _sync_id, now()
    FROM jsonb_to_recordset(_rows) AS x(name text, formal_name text, decimal_places integer, tally_guid text, alter_id bigint)
    WHERE nullif(trim(x.name), '') IS NOT NULL
    ON CONFLICT (company_id, symbol) DO UPDATE SET formal_name = EXCLUDED.formal_name, decimal_places = EXCLUDED.decimal_places, tally_guid = EXCLUDED.tally_guid, alter_id = EXCLUDED.alter_id, last_seen_sync_id = _sync_id, synced_at = now();
  ELSIF _master_type = 'STOCK_GROUP' THEN
    INSERT INTO public.tally_stock_groups(company_id, name, parent_group, tally_guid, alter_id, is_active, last_seen_sync_id, synced_at)
    SELECT _company, x.name, x.parent_group, x.tally_guid, x.alter_id, false, _sync_id, now()
    FROM jsonb_to_recordset(_rows) AS x(name text, parent_group text, tally_guid text, alter_id bigint)
    WHERE nullif(trim(x.name), '') IS NOT NULL
    ON CONFLICT (company_id, name) DO UPDATE SET parent_group = EXCLUDED.parent_group, tally_guid = EXCLUDED.tally_guid, alter_id = EXCLUDED.alter_id, last_seen_sync_id = _sync_id, synced_at = now();
  ELSIF _master_type = 'LEDGER_GROUP' THEN
    INSERT INTO public.tally_ledger_groups(company_id, name, parent_group, tally_guid, alter_id, is_active, last_seen_sync_id, synced_at)
    SELECT _company, x.name, x.parent_group, x.tally_guid, x.alter_id, false, _sync_id, now()
    FROM jsonb_to_recordset(_rows) AS x(name text, parent_group text, tally_guid text, alter_id bigint)
    WHERE nullif(trim(x.name), '') IS NOT NULL
    ON CONFLICT (company_id, name) DO UPDATE SET parent_group = EXCLUDED.parent_group, tally_guid = EXCLUDED.tally_guid, alter_id = EXCLUDED.alter_id, last_seen_sync_id = _sync_id, synced_at = now();
  ELSIF _master_type = 'GODOWN' THEN
    INSERT INTO public.tally_godowns(company_id, name, parent_group, tally_guid, alter_id, is_active, last_seen_sync_id, synced_at)
    SELECT _company, x.name, x.parent_group, x.tally_guid, x.alter_id, false, _sync_id, now()
    FROM jsonb_to_recordset(_rows) AS x(name text, parent_group text, tally_guid text, alter_id bigint)
    WHERE nullif(trim(x.name), '') IS NOT NULL
    ON CONFLICT (company_id, name) DO UPDATE SET parent_group = EXCLUDED.parent_group, tally_guid = EXCLUDED.tally_guid, alter_id = EXCLUDED.alter_id, last_seen_sync_id = _sync_id, synced_at = now();
  ELSE
    RAISE EXCEPTION 'Unsupported Tally master type: %', _master_type;
  END IF;

  GET DIAGNOSTICS affected_rows = ROW_COUNT;
  RETURN affected_rows;
END;
$$;
REVOKE ALL ON FUNCTION public.upsert_tally_master_batch(uuid, uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_tally_master_batch(uuid, uuid, text, jsonb) TO service_role;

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
BEGIN
  SELECT * INTO sync_run FROM public.tally_master_sync_runs
  WHERE id = _sync_id AND company_id = _company FOR UPDATE;
  IF NOT FOUND OR sync_run.status <> 'RUNNING' THEN
    RAISE EXCEPTION 'Tally master sync run is not active';
  END IF;

  FOREACH required_type IN ARRAY expected_types LOOP
    IF NOT (sync_run.counts ? required_type) THEN
      RAISE EXCEPTION 'Tally master sync is incomplete: % was not confirmed', required_type;
    END IF;
  END LOOP;
  IF (sync_run.counts->'STOCK_ITEM'->>'count')::integer <> (SELECT count(*)::integer FROM public.tally_stock_items WHERE company_id = _company AND last_seen_sync_id = _sync_id)
    OR (sync_run.counts->'LEDGER'->>'count')::integer <> (SELECT count(*)::integer FROM public.tally_ledgers WHERE company_id = _company AND last_seen_sync_id = _sync_id)
    OR (sync_run.counts->'UNIT'->>'count')::integer <> (SELECT count(*)::integer FROM public.tally_units WHERE company_id = _company AND last_seen_sync_id = _sync_id)
    OR (sync_run.counts->'STOCK_GROUP'->>'count')::integer <> (SELECT count(*)::integer FROM public.tally_stock_groups WHERE company_id = _company AND last_seen_sync_id = _sync_id)
    OR (sync_run.counts->'LEDGER_GROUP'->>'count')::integer <> (SELECT count(*)::integer FROM public.tally_ledger_groups WHERE company_id = _company AND last_seen_sync_id = _sync_id)
    OR (sync_run.counts->'GODOWN'->>'count')::integer <> (SELECT count(*)::integer FROM public.tally_godowns WHERE company_id = _company AND last_seen_sync_id = _sync_id) THEN
    RAISE EXCEPTION 'Tally master batches do not match their confirmed counts';
  END IF;

  IF sync_run.sync_mode = 'FULL' THEN
    IF (sync_run.counts->'STOCK_ITEM'->>'count')::integer = 0 AND EXISTS (SELECT 1 FROM public.tally_stock_items WHERE company_id = _company AND is_active) THEN RAISE EXCEPTION 'Full sync returned no Stock Items while saved Stock Items exist'; END IF;
    IF (sync_run.counts->'LEDGER'->>'count')::integer = 0 AND EXISTS (SELECT 1 FROM public.tally_ledgers WHERE company_id = _company AND is_active) THEN RAISE EXCEPTION 'Full sync returned no Ledgers while saved Ledgers exist'; END IF;
    IF (sync_run.counts->'UNIT'->>'count')::integer = 0 AND EXISTS (SELECT 1 FROM public.tally_units WHERE company_id = _company AND is_active) THEN RAISE EXCEPTION 'Full sync returned no Units while saved Units exist'; END IF;
    IF (sync_run.counts->'STOCK_GROUP'->>'count')::integer = 0 AND EXISTS (SELECT 1 FROM public.tally_stock_groups WHERE company_id = _company AND is_active) THEN RAISE EXCEPTION 'Full sync returned no Stock Groups while saved Stock Groups exist'; END IF;
    IF (sync_run.counts->'LEDGER_GROUP'->>'count')::integer = 0 AND EXISTS (SELECT 1 FROM public.tally_ledger_groups WHERE company_id = _company AND is_active) THEN RAISE EXCEPTION 'Full sync returned no Ledger Groups while saved Ledger Groups exist'; END IF;
    IF (sync_run.counts->'GODOWN'->>'count')::integer = 0 AND EXISTS (SELECT 1 FROM public.tally_godowns WHERE company_id = _company AND is_active) THEN RAISE EXCEPTION 'Full sync returned no Godowns while saved Godowns exist'; END IF;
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

  UPDATE public.tally_settings SET master_last_sync_at = now(),
    master_full_sync_at = CASE WHEN sync_run.sync_mode = 'FULL' THEN now() ELSE master_full_sync_at END,
    master_last_alter_id = greatest(master_last_alter_id, coalesce(_max_alter_id, 0))
  WHERE company_id = _company;
  UPDATE public.tally_master_sync_runs SET status = 'COMPLETED', max_alter_id = _max_alter_id, completed_at = now(), error_message = NULL
  WHERE id = _sync_id AND company_id = _company AND status = 'RUNNING';
END;
$$;
REVOKE ALL ON FUNCTION public.finalize_tally_master_sync(uuid, uuid, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_tally_master_sync(uuid, uuid, bigint) TO service_role;