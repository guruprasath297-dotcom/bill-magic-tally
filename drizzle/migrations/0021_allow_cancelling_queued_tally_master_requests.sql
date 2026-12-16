GRANT DELETE ON public.tally_master_action_queue TO authenticated;
CREATE POLICY "Writers cancel queued Tally master requests" ON public.tally_master_action_queue
  FOR DELETE TO authenticated USING (
    company_id = (select public.current_company_id())
    AND public.can_write(company_id)
    AND status = 'QUEUED'
  );