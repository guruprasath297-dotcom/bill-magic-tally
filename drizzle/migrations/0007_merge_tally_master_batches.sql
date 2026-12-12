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
    SELECT _company, x.name, x.parent_group, x.base_unit, x.hsn_code, x.gst_rate, x.description, x.tally_guid, x.alter_id, true, _sync_id, now()
    FROM jsonb_to_recordset(_rows) AS x(name text, parent_group text, base_unit text, hsn_code text, gst_rate numeric, description text, tally_guid text, alter_id bigint)
    WHERE nullif(trim(x.name), '') IS NOT NULL
    ON CONFLICT (company_id, name) DO UPDATE SET parent_group = EXCLUDED.parent_group, base_unit = EXCLUDED.base_unit, hsn_code = EXCLUDED.hsn_code, gst_rate = EXCLUDED.gst_rate, description = EXCLUDED.description, tally_guid = EXCLUDED.tally_guid, alter_id = EXCLUDED.alter_id, is_active = true, last_seen_sync_id = _sync_id, synced_at = now();
  ELSIF _master_type = 'LEDGER' THEN
    INSERT INTO public.tally_ledgers(company_id, name, parent_group, gstin, tally_guid, alter_id, is_active, last_seen_sync_id, synced_at)
    SELECT _company, x.name, x.parent_group, x.gstin, x.tally_guid, x.alter_id, true, _sync_id, now()
    FROM jsonb_to_recordset(_rows) AS x(name text, parent_group text, gstin text, tally_guid text, alter_id bigint)
    WHERE nullif(trim(x.name), '') IS NOT NULL
    ON CONFLICT (company_id, name) DO UPDATE SET parent_group = EXCLUDED.parent_group, gstin = EXCLUDED.gstin, tally_guid = EXCLUDED.tally_guid, alter_id = EXCLUDED.alter_id, is_active = true, last_seen_sync_id = _sync_id, synced_at = now();
  ELSIF _master_type = 'UNIT' THEN
    INSERT INTO public.tally_units(company_id, symbol, formal_name, decimal_places, tally_guid, alter_id, is_active, last_seen_sync_id, synced_at)
    SELECT _company, x.name, x.formal_name, coalesce(x.decimal_places, 0), x.tally_guid, x.alter_id, true, _sync_id, now()
    FROM jsonb_to_recordset(_rows) AS x(name text, formal_name text, decimal_places integer, tally_guid text, alter_id bigint)
    WHERE nullif(trim(x.name), '') IS NOT NULL
    ON CONFLICT (company_id, symbol) DO UPDATE SET formal_name = EXCLUDED.formal_name, decimal_places = EXCLUDED.decimal_places, tally_guid = EXCLUDED.tally_guid, alter_id = EXCLUDED.alter_id, is_active = true, last_seen_sync_id = _sync_id, synced_at = now();
  ELSIF _master_type = 'STOCK_GROUP' THEN
    INSERT INTO public.tally_stock_groups(company_id, name, parent_group, tally_guid, alter_id, is_active, last_seen_sync_id, synced_at)
    SELECT _company, x.name, x.parent_group, x.tally_guid, x.alter_id, true, _sync_id, now()
    FROM jsonb_to_recordset(_rows) AS x(name text, parent_group text, tally_guid text, alter_id bigint)
    WHERE nullif(trim(x.name), '') IS NOT NULL
    ON CONFLICT (company_id, name) DO UPDATE SET parent_group = EXCLUDED.parent_group, tally_guid = EXCLUDED.tally_guid, alter_id = EXCLUDED.alter_id, is_active = true, last_seen_sync_id = _sync_id, synced_at = now();
  ELSIF _master_type = 'LEDGER_GROUP' THEN
    INSERT INTO public.tally_ledger_groups(company_id, name, parent_group, tally_guid, alter_id, is_active, last_seen_sync_id, synced_at)
    SELECT _company, x.name, x.parent_group, x.tally_guid, x.alter_id, true, _sync_id, now()
    FROM jsonb_to_recordset(_rows) AS x(name text, parent_group text, tally_guid text, alter_id bigint)
    WHERE nullif(trim(x.name), '') IS NOT NULL
    ON CONFLICT (company_id, name) DO UPDATE SET parent_group = EXCLUDED.parent_group, tally_guid = EXCLUDED.tally_guid, alter_id = EXCLUDED.alter_id, is_active = true, last_seen_sync_id = _sync_id, synced_at = now();
  ELSIF _master_type = 'GODOWN' THEN
    INSERT INTO public.tally_godowns(company_id, name, parent_group, tally_guid, alter_id, is_active, last_seen_sync_id, synced_at)
    SELECT _company, x.name, x.parent_group, x.tally_guid, x.alter_id, true, _sync_id, now()
    FROM jsonb_to_recordset(_rows) AS x(name text, parent_group text, tally_guid text, alter_id bigint)
    WHERE nullif(trim(x.name), '') IS NOT NULL
    ON CONFLICT (company_id, name) DO UPDATE SET parent_group = EXCLUDED.parent_group, tally_guid = EXCLUDED.tally_guid, alter_id = EXCLUDED.alter_id, is_active = true, last_seen_sync_id = _sync_id, synced_at = now();
  ELSE
    RAISE EXCEPTION 'Unsupported Tally master type: %', _master_type;
  END IF;

  GET DIAGNOSTICS affected_rows = ROW_COUNT;
  RETURN affected_rows;
END;
$$;
REVOKE ALL ON FUNCTION public.upsert_tally_master_batch(uuid, uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_tally_master_batch(uuid, uuid, text, jsonb) TO service_role;