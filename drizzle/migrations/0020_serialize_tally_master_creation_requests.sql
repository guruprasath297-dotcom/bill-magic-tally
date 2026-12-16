DROP INDEX public.tally_master_action_active_name_idx;
CREATE UNIQUE INDEX tally_master_action_active_name_company_idx
  ON public.tally_master_action_queue (company_id, source_company, master_type, master_key)
  WHERE status IN ('QUEUED', 'PROCESSING', 'CREATED') AND source_company IS NOT NULL;
CREATE UNIQUE INDEX tally_master_action_one_processing_company_idx
  ON public.tally_master_action_queue (company_id)
  WHERE status = 'PROCESSING';