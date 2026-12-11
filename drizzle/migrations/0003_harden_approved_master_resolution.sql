CREATE OR REPLACE FUNCTION public.resolve_tally_sync_master(_purchase uuid, _resolution jsonb)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  q public.tally_sync_queue%ROWTYPE;
  stored jsonb;
  master_type text;
  action_kind text;
  master_name text;
  parent_group text;
  source_text text;
  source_id uuid;
  unit_name text;
  gst_rate_text text;
  taxability text;
  effective_date text;
  gstin_value text;
BEGIN
  SELECT * INTO q FROM public.tally_sync_queue WHERE purchase_id = _purchase FOR UPDATE;
  IF NOT FOUND OR q.status <> 'WAITING_FOR_MASTER_RESOLUTION' THEN
    RAISE EXCEPTION 'This purchase is not waiting for Tally master resolution.';
  END IF;
  IF NOT public.can_write(q.company_id) THEN RAISE EXCEPTION 'Your role cannot resolve Tally masters.'; END IF;

  stored := q.tally_response->'master_resolution';
  IF stored IS NULL THEN RAISE EXCEPTION 'The Tally master error details are missing.'; END IF;
  master_type := upper(coalesce(_resolution->>'master_type', ''));
  action_kind := upper(coalesce(_resolution->>'action', ''));
  master_name := trim(coalesce(_resolution->>'master_name', ''));
  parent_group := trim(coalesce(_resolution->>'parent_group', ''));
  source_text := stored->>'source_id';

  IF master_type NOT IN ('STOCK_ITEM','LEDGER') OR master_type <> (stored->>'master_type') THEN
    RAISE EXCEPTION 'The selected master type does not match the Tally error.';
  END IF;
  IF action_kind NOT IN ('MAP_EXISTING','CREATE_NEW') THEN RAISE EXCEPTION 'Choose an existing master or create a new one.'; END IF;
  IF master_name = '' OR length(master_name) > 200 THEN RAISE EXCEPTION 'Enter a master name up to 200 characters.'; END IF;
  IF parent_group = '' AND action_kind = 'CREATE_NEW' THEN RAISE EXCEPTION 'Enter the Tally group for the new master.'; END IF;
  IF source_text IS NULL OR source_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'PurchaseFlow could not identify the supplier or product to map.';
  END IF;
  source_id := source_text::uuid;

  IF master_type = 'STOCK_ITEM' THEN
    IF action_kind = 'CREATE_NEW' THEN
      unit_name := trim(coalesce(_resolution->>'unit', ''));
      IF unit_name = '' OR length(unit_name) > 60 THEN RAISE EXCEPTION 'Enter the existing Tally unit for the new Stock Item.'; END IF;
      IF length(coalesce(_resolution->>'hsn_code', '')) > 32 THEN RAISE EXCEPTION 'HSN code must be 32 characters or fewer.'; END IF;
      gst_rate_text := nullif(trim(coalesce(_resolution->>'gst_rate', '')), '');
      taxability := nullif(trim(coalesce(_resolution->>'taxability', '')), '');
      IF gst_rate_text IS NOT NULL THEN
        IF gst_rate_text !~ '^([0-9]{1,3})(\.[0-9]{1,4})?$' THEN RAISE EXCEPTION 'GST rate must be a number between 0 and 100.'; END IF;
        IF gst_rate_text::numeric < 0 OR gst_rate_text::numeric > 100 THEN RAISE EXCEPTION 'GST rate must be between 0 and 100.'; END IF;
        IF taxability NOT IN ('Taxable','Exempt','Nil Rated','Non-GST') THEN RAISE EXCEPTION 'Choose the Stock Item taxability.'; END IF;
        IF taxability <> 'Taxable' AND gst_rate_text::numeric <> 0 THEN RAISE EXCEPTION 'Only Taxable items can have a non-zero GST rate.'; END IF;
      END IF;
      effective_date := nullif(trim(coalesce(_resolution->>'applicable_from', '')), '');
      IF (gst_rate_text IS NOT NULL OR coalesce(_resolution->>'hsn_code','') <> '') AND effective_date IS NULL THEN
        RAISE EXCEPTION 'Confirm the HSN/GST effective date.';
      END IF;
      IF effective_date IS NOT NULL THEN
        IF effective_date !~ '^\d{4}-\d{2}-\d{2}$' OR to_char(to_date(effective_date, 'YYYY-MM-DD'), 'YYYY-MM-DD') <> effective_date THEN
          RAISE EXCEPTION 'Enter a valid HSN/GST effective date.';
        END IF;
      END IF;
      UPDATE public.products SET tally_stock_item_name = master_name
        WHERE id = source_id AND company_id = q.company_id;
    ELSE
      UPDATE public.products SET tally_stock_item_name = master_name
        WHERE id = source_id AND company_id = q.company_id;
    END IF;
  ELSE
    IF action_kind = 'CREATE_NEW' THEN
      gstin_value := upper(trim(coalesce(_resolution->>'gstin','')));
      IF length(gstin_value) > 15 THEN RAISE EXCEPTION 'GSTIN must be 15 characters or fewer.'; END IF;
      IF gstin_value <> '' AND gstin_value !~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$' THEN RAISE EXCEPTION 'Enter a valid GSTIN or leave the field blank.'; END IF;
      IF length(coalesce(_resolution->>'address','')) > 250 OR length(coalesce(_resolution->>'state','')) > 100 OR length(coalesce(_resolution->>'phone','')) > 40 THEN
        RAISE EXCEPTION 'Ledger address, state, or phone details exceed the allowed length.';
      END IF;
    END IF;
    UPDATE public.suppliers SET tally_ledger_name = master_name
      WHERE id = source_id AND company_id = q.company_id;
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'The linked product or supplier no longer exists in this company.'; END IF;

  PERFORM set_config('app.trusted_purchase_op', 'on', true);
  UPDATE public.tally_sync_queue
    SET status = 'READY', bridge_id = NULL, locked_at = NULL, last_error = NULL,
        tally_response = CASE WHEN action_kind = 'CREATE_NEW'
          THEN jsonb_build_object('approved_master_action', _resolution - 'action')
          ELSE NULL END
    WHERE id = q.id AND company_id = q.company_id;
  PERFORM set_config('app.trusted_purchase_op', '', true);
  RETURN true;
EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('app.trusted_purchase_op', '', true);
  RAISE;
END;
$$;
REVOKE ALL ON FUNCTION public.resolve_tally_sync_master(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolve_tally_sync_master(uuid, jsonb) TO authenticated;