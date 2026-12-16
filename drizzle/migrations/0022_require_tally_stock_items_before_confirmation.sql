CREATE OR REPLACE FUNCTION public.require_tally_stock_items_before_purchase_confirm()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $function$
BEGIN
  IF NEW.status = 'CONFIRMED' AND OLD.status IS DISTINCT FROM 'CONFIRMED' THEN
    IF EXISTS (
      SELECT 1
      FROM public.purchase_items pi
      JOIN public.products p ON p.id = pi.product_id AND p.company_id = NEW.company_id
      WHERE pi.purchase_id = NEW.id
        AND NULLIF(trim(p.tally_stock_item_name), '') IS NULL
    ) THEN
      RAISE EXCEPTION 'Select a Tally Stock Item for every purchase line before confirming.';
    END IF;
    IF EXISTS (
      SELECT 1
      FROM public.purchase_items pi
      JOIN public.products p ON p.id = pi.product_id AND p.company_id = NEW.company_id
      WHERE pi.purchase_id = NEW.id
        AND NOT EXISTS (
          SELECT 1 FROM public.tally_stock_items t
          WHERE t.company_id = NEW.company_id
            AND t.name = p.tally_stock_item_name
            AND t.is_active = true
        )
    ) THEN
      RAISE EXCEPTION 'Choose an active Tally Stock Item from the selected company before confirming.';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.require_tally_stock_items_before_purchase_confirm() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.require_tally_stock_items_before_purchase_confirm() TO service_role;
CREATE TRIGGER purchase_tally_stock_mapping_guard
  BEFORE UPDATE OF status ON public.purchase_invoices
  FOR EACH ROW EXECUTE FUNCTION public.require_tally_stock_items_before_purchase_confirm();