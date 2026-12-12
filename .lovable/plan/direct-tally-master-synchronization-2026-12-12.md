# Direct Tally master synchronization

## Outcome
PurchaseFlow will keep a searchable, company-scoped copy of the selected TallyPrime company's masters and use it to suggest correct Stock Items and supplier Ledgers during bill review.

## Build
1. Add durable company-scoped sync status and storage for the existing master families plus Stock Groups, Ledger Groups, and Godowns. Preserve existing mappings; retain deleted/renamed master history safely rather than silently treating old names as current.
2. Extend the authenticated Windows Bridge with XML collection exports for master identity, alteration IDs, names, groups, units, GST and HSN data. Use a first full sync, incremental refreshes where Tally alteration IDs permit, and periodic full reconciliation for renames/deletions; no cloud-to-localhost calls or exposed credentials.
3. Add protected cloud endpoints and a durable sync queue so PurchaseFlow can request a manual sync while the Bridge claims work, sends bounded batches, and reports completion only after a validated Tally response. Keep purchase queue/idempotency behavior untouched.
4. Add a Tally Data view with connection/company, last sync, counts, status, manual sync, searchable Stock Items/Ledgers, and browsable Units/Groups/Godowns.
5. Add exact and fuzzy suggestions to scanned bill review; let users choose a Tally Stock Item or supplier Ledger and save the mapping for later bills.
6. Add focused Bridge, matching, migration/security tests and run them. Real-company Tally verification remains a Windows-PC step because TallyPrime is local.

## Technical details
- Use existing company RLS and authenticated Bridge bearer-token checks; only the Bridge may read/write sync jobs using server-side privileges.
- Match stable Tally GUIDs first, then names when a GUID is unavailable. Reconcile only after a complete export; never deactivate records after a partial or failed sync.
- Keep XML export parsing and Tally communication in the Bridge's existing core module; keep database orchestration in authenticated cloud functions/routes.
- Automatic refresh defaults to incremental checks with a scheduled full reconciliation; the Bridge remains opt-in and must be running for local data exchange.