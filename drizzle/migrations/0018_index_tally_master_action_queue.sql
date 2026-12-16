CREATE INDEX tally_master_action_purchase_fk_idx ON public.tally_master_action_queue (purchase_id);
CREATE INDEX tally_master_action_requester_fk_idx ON public.tally_master_action_queue (requested_by);

DROP POLICY "Members view Tally master action requests" ON public.tally_master_action_queue;
CREATE POLICY "Members view Tally master action requests" ON public.tally_master_action_queue
  FOR SELECT TO authenticated USING (company_id = (select public.current_company_id()));

DROP POLICY "Writers request Tally master creation" ON public.tally_master_action_queue;
CREATE POLICY "Writers request Tally master creation" ON public.tally_master_action_queue
  FOR INSERT TO authenticated WITH CHECK (
    company_id = (select public.current_company_id())
    AND public.can_write(company_id)
    AND requested_by = (select auth.uid())
  );