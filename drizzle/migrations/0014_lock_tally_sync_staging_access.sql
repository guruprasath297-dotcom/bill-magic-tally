REVOKE ALL ON TABLE public.tally_master_sync_staging FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.tally_master_sync_staging TO service_role;