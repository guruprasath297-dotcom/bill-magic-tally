CREATE OR REPLACE FUNCTION public.prevent_cancel_with_active_tally_master_action()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $function$
BEGIN
  IF NEW.status = 'CANCELLED' AND OLD.status IS DISTINCT FROM 'CANCELLED'
     AND EXISTS (
       SELECT 1 FROM public.tally_master_action_queue a
       WHERE a.company_id = OLD.company_id
         AND a.purchase_id = OLD.id
         AND a.status IN ('QUEUED', 'PROCESSING')
     ) THEN
    RAISE EXCEPTION 'Cancel the waiting Tally master request first, or wait for the Bridge to finish it, before cancelling this bill.';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.prevent_cancel_with_active_tally_master_action() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.prevent_cancel_with_active_tally_master_action() TO authenticated, service_role;
CREATE TRIGGER purchase_master_action_cancel_guard
  BEFORE UPDATE OF status ON public.purchase_invoices
  FOR EACH ROW EXECUTE FUNCTION public.prevent_cancel_with_active_tally_master_action();