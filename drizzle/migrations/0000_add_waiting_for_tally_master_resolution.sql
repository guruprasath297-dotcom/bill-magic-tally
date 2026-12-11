ALTER TABLE public.tally_sync_queue DROP CONSTRAINT IF EXISTS tally_sync_queue_status_check;
ALTER TABLE public.tally_sync_queue ADD CONSTRAINT tally_sync_queue_status_check CHECK (status IN ('READY','SYNCING','SYNCED','FAILED','WAITING_FOR_MASTER_RESOLUTION'));
ALTER TABLE public.purchase_invoices DROP CONSTRAINT IF EXISTS purchase_invoices_tally_status_check;
ALTER TABLE public.purchase_invoices ADD CONSTRAINT purchase_invoices_tally_status_check CHECK (tally_status IN ('NOT_SENT','READY','SYNCING','SYNCED','FAILED','WAITING_FOR_MASTER_RESOLUTION'));