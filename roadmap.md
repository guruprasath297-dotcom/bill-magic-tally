# PurchaseFlow roadmap

- [x] Phase 1: layout, email auth, company data rules, private bill storage
- [x] Phase 2: suppliers, products, detail pages, invoice name aliases
- [x] Phase 3: bill capture (camera, image, PDF, multi-page, rotate/crop), drafts
- [x] Phase 4: AI bill reading, checks, supplier/product matching, AI log
- [x] Phase 5: verification editor, duplicate check, confirm + stock movements, purchase history, audit log
- [x] Phase 6: Tally settings, test connection (honest), sync queue, adapter (JSON/JSONEx/XML), idempotency, masters tables
- [x] Phase 7: bridge registration/revoke, heartbeat, job fetch, result reporting, retry (cloud side)
- [x] Phase 8: reports + exports, audit log page, security locks, pagination/search, photo shrinking, offline banner, mobile flow test
- [x] Phase 9: Windows Bridge Tally health/XML diagnostics, status details, version 1.0.1, and automated coverage
- [x] Phase 10: Configure Windows x64 installer/portable builds, secure optional startup, and tray operation for the Windows Bridge
- [x] Build portable Windows x64 Bridge 1.0.7 with explicit-approval-only master creation and verified packaging
- [x] Replace automatic missing-master creation with user-approved Stock Item and Ledger resolution, company-scoped standard-ledger mapping, pending queue state, and preserved idempotency
- [x] Update Stock Item approval to four fields, verify the Tally company unit and safe default group, map HSN/description, and resume the same purchase; test Bridge recovery
- [x] Implement authenticated Tally master synchronization, selectable Tally company, searchable data, persistent bill-to-master matching, and safe periodic reconciliation
- [x] Package portable Windows x64 Bridge 1.0.9 with Tally master synchronization
- [x] Package portable Windows x64 Bridge 1.1.0 with corrected incremental and full master sync
- [x] Fix Tally master export validation and expose per-type sync status, freshness, and database write counts without treating cached totals as current
- [ ] Verify master sync and purchase flow against the user's live TallyPrime company (requires the user's Windows PC and TallyPrime)
