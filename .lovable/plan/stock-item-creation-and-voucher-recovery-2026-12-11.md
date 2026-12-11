# Stock Item creation and voucher recovery

## Build
- Limit the Stock Item create form to Item Name, Units, HSN Code, and Description. Prefill values from the pending bill/product where available, allow editing, and preserve the existing Ledger resolution form and actions.
- Validate the requested unit against the selected Tally company before creation. Use a deterministic default Stock Group only when that group is confirmed to exist; otherwise show a clear corrective message. Never create units or groups.
- Send the approved name, canonical Tally unit, optional HSN, and description through the existing queue and Bridge path. Keep creation verification and duplicate checks before resuming the original voucher.
- Preserve the same purchase, voucher payload, company, and idempotency key through retries. Add focused Bridge tests for field mapping, missing unit/group, failed/uncertain creation, duplicate prevention, purchase identity, and unchanged Ledger behavior.

## Technical details
- Update the authenticated resolution function and database function validation/storage only as needed for the four Stock Item fields; do not change the Ledger resolution branch.
- Extend the Electron Bridge's company-scoped master lookups and XML mapping, and update its package version if a new executable is built.
- Automated tests can use simulated Tally responses. A real Windows/TallyPrime sync still requires the user's PC and active company.