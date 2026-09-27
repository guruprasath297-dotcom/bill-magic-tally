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
