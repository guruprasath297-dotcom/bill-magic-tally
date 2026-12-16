<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.
<!-- LOVABLE:END -->

## Architecture rules
- Data is scoped per company via `profiles.company_id` + `current_company_id()` RLS helper; why: brief requires strict company isolation.
- Roles live in `user_roles` (company-scoped), never on profiles; why: prevents privilege escalation.
- New users create their company via the `create_company_for_user` RPC on first sign-in (no auth.users triggers); why: auth schema is off-limits.
- App name lives in `src/lib/app-config.ts`; why: brief wants it easy to rename.
- Bill files go in private bucket `purchase-invoices` at `company/<company_id>/purchases/<purchase_id>/`, one `purchase_invoice_files` row per page; why: storage RLS checks folder 1 = company, folder 2 = company id.
- AI bill reading runs in server function `processPurchaseInvoice` (Responses API, strict JSON schema, zod-validated, one retry, logged to `ai_processing_logs`); why: keeps the AI key server-side and never saves unvalidated AI text.
- Purchase confirmation and cancellation run in database functions `confirm_purchase` / `cancel_purchase` (caller permissions apply, one transaction); why: stock and its movement record must never get out of sync.
- Tally logic lives in `src/lib/tally/` (voucherBuilder, json/jsonex/xml, validators, responseParser, client) and is called only from `src/lib/tally.functions.ts`; why: keeps Tally out of React and swappable per mode.
- Company-specific aliases for the standard purchase, GST, and round-off Ledgers live in `tally_default_ledger_mappings` and are applied by the voucher builder; why: each Tally company can use its own account names without changing supplier mappings.
- Confirming a purchase enqueues a READY `tally_sync_queue` row via DB trigger with idempotency key `company_id:purchase_id`; queue status is mirrored to `purchase_invoices.tally_status`; why: one source of truth, no duplicate vouchers. Pre-post Tally master approvals use a separate company-scoped queue and block company changes while active; why: master creation stays review-gated and bound to the selected company.
- Windows Bridge talks to `/api/public/tally-bridge/{heartbeat,config,jobs,result,master-actions}` with a revocable bearer token; the authenticated config endpoint supplies the company's configured Tally port for health checks and voucher delivery; only its SHA-256 hash is stored, all queries are company-filtered, and both bridge and result endpoint require a parsed Tally confirmation before marking a purchase synced; why: the bridge never gets a permanent secret or cross-company access, and unconfirmed imports must never appear successful.
- Connection is shown as online only from a real bridge heartbeat under 2 minutes old; why: brief forbids faking a Tally connection.
- Windows Bridge Tally communication and response parsing live in `windows-tally-bridge/electron/core.cjs` behind injected fetch; matching, approval, and master-creation decisions belong to PurchaseFlow, and the Bridge creates masters only on explicit approval, verifies Stock Item units and the deterministic default group in the selected company, then caches verified base units for pending voucher retries; why: the Bridge must not make accounting decisions or silently create masters and resumed quantities must use the confirmed unit.
- Database migrations are applied through Lovable's Drizzle migration workflow and kept in `drizzle/migrations`; why: queue status checks, authorization functions, and the live database must remain versioned together.
- The standalone Windows Bridge is packaged with electron-builder into x64 NSIS installer and portable targets, while runtime logic stays in its Electron project; why: installation must not duplicate or fork the tested bridge behavior.
- Confirmed/cancelled purchases, their items, Tally fields and the sync queue are guarded by DB triggers; only `confirm_purchase`/`cancel_purchase` (via `app.trusted_purchase_op`), the bridge (service role) and the mirror trigger may change them; stock_movements is append-only; why: stock, history and Tally state must not be tampered with from the browser.
- Reports run in the browser under RLS from confirmed data only, capped at 5000 rows with a visible warning; exports (CSV/xlsx/jsPDF) are generated client-side from the same rows; why: no fake or partial values without telling the user.
- Tally master sync uses durable company-scoped runs and private staging; full or incremental exports are validated into staging, then applied with one atomic finalizer that records per-type status and write metrics; why: failed exports cannot overwrite saved masters or appear current.
- Bridge import results retain Tally response details, reject exceptions as success, and require a Purchase Register check before retry; why: prevent silent success and duplicate vouchers.
- Purchase selectors use active `tally_stock_items` and `tally_ledgers` filtered to the company and latest successful selected Tally company; search server-side with pagination, never a 1,000-row sample, so every current master remains selectable without mixing companies.
- Invoice matching uses exact Tally matches as defaults and fuzzy matches only as review suggestions; chosen Tally names persist on existing products and suppliers; why: accounting mappings must remain user-confirmed and reusable.
- Tally company changes use a privileged operation that blocks while purchases or master syncs are pending, hides the previous company's masters, and queues a full refresh; why: confirmed bills must not be redirected into a different Tally company.
- Purchase bills save the exact active Sundry Creditors Ledger from the selected completed Tally snapshot and post against that name; local supplier links are optional and never auto-created, why: Tally remains the supplier source of truth.
- Per-attempt Tally import diagnostics live in `tally_purchase_sync_diagnostics`; RLS allows company members to read while only trusted Bridge code writes, because raw voucher details are private financial data.
