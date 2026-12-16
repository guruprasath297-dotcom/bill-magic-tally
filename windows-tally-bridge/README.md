# PurchaseFlow Tally Bridge for Windows

The bridge runs on the same Windows PC as TallyPrime. It checks in to PurchaseFlow, verifies user-approved supplier and Stock Item creation requests while a bill is under review, then retrieves confirmed purchases, sends each voucher to the local TallyPrime HTTP server, and reports the result. It never marks a purchase as synced unless TallyPrime reports at least one created or altered voucher and no import errors.

## What is included

- `PurchaseFlow-Tally-Bridge-Setup.exe`: x64 Windows installer for Program Files, with Start Menu and desktop shortcuts plus an uninstall entry.
- `PurchaseFlow-Tally-Bridge.exe`: x64 portable Electron application; it is a packaged app, not a renamed Electron runtime.
- Token storage encrypted with Windows secure storage (Electron `safeStorage`). The token is never returned to the interface after saving and is never written to activity logs.
- PurchaseFlow keeps company-specific mappings for its standard purchase, GST, and round-off Ledgers and reuses them on later vouchers.
- A persistent pending-result record so a purchase already accepted by TallyPrime can still be reported to PurchaseFlow after a temporary network interruption. If the program restarts during a send, it resumes the same voucher with its original remote id.
- Optional Windows startup, disabled by default. When enabled, the bridge starts in the system tray after sign-in; closing the window while running hides it instead of stopping sync.
- When Tally reports a missing Stock Item or Ledger, the bridge returns a structured “not found” result and leaves the purchase waiting in PurchaseFlow. It never creates a master on its own.
- A master is created only after an authorized user approves it in PurchaseFlow and supplies the required group/unit details. The Bridge first checks for an exact existing master, validates Tally’s import reply, verifies the created master, and only then retries the original purchase once with the same idempotency reference.
- During bill review, the Bridge also processes separately approved Supplier Ledger and Stock Item requests. It verifies the result before the item can be selected and before PurchaseFlow allows the purchase to be confirmed.
- Version 1.2.1 reports each purchase import's exact outgoing payload, local Tally host/port, selected company, HTTP status, response timing, raw Tally reply and parsed counters. Unexplained exceptions remain **Verification Required**; check Tally's Purchase Register before any retry.
- Version 1.2.2 counts real XML elements (not comment text), detects namespace-prefixed master records, and saves the complete request and response locally when counts differ, a record is not parsed, or Stock Item XML is malformed. The summary includes XML token counts, parser errors, and unpaired or unnamed record locations; these diagnostic files are not uploaded to PurchaseFlow.

## Setup

1. Open TallyPrime on the Windows PC. Keep the correct company open.
2. In TallyPrime, enable the HTTP/ODBC server and note its port (usually `9000`). The port must match **Tally Integration → Tally port** in PurchaseFlow. Local traffic stays on this PC (`127.0.0.1`).
3. In PurchaseFlow, open **Tally Integration → Bridge management → Register Bridge**. Name this PC and copy the one-time token. Keep the token private; if it is lost, revoke this bridge and register another.
4. Install from `PurchaseFlow-Tally-Bridge-Setup.exe`, or run `PurchaseFlow-Tally-Bridge.exe` directly. Paste the PurchaseFlow app address and one-time token, then choose **Save settings**. The saved token is encrypted on this Windows PC.
5. Choose **Start bridge**. The bridge checks PurchaseFlow's configured local Tally port, recognizes the standard TallyPrime HTTP health response, and verifies the company list using Tally's Export/Collection XML request. Recent activity includes the actual HTTP, XML, timeout, or network diagnostic if a check fails.
6. In bill review, select existing Tally masters or explicitly approve any missing Supplier Ledger or Stock Item. Wait until PurchaseFlow shows TallyPrime confirmed each creation, then confirm the purchase. It appears in the sync queue; after TallyPrime confirms the voucher, its state becomes **Synced** and the voucher number is shown.
7. If desired, enable **Start bridge when Windows starts** before saving settings. It is off by default.

If an import needs a missing Ledger or Stock Item after review, open the purchase in PurchaseFlow and choose an existing master or explicitly approve a new one. The Bridge never creates masters from a Tally error alone. Tally rejection details remain visible, the purchase stays pending for resolution, and a purchase is never reported successful just because the network request returned HTTP 200.

The bridge reports distinct local check outcomes including **CONNECTED**, **TALLY_ERROR**, **HTTP_ERROR**, **INVALID_RESPONSE**, and **CONNECTION_FAILED**. The configured PurchaseFlow port is used; `9000` is only the default when no port is configured.

If a Stock Item export is rejected as incomplete, choose **Open diagnostics folder** in the Bridge. The latest request, complete Tally response, and record-count/location summary are saved under the Bridge's local diagnostics folder. Share those files only with a trusted reviewer; they contain the company's Tally master data.

## Security and operation

- The bridge token is encrypted through Windows-protected secure storage and is only sent to the configured HTTPS PurchaseFlow address.
- Only loopback `127.0.0.1` is used for Tally traffic; the bridge does not expose a local server port.
- Closing the window while running keeps the bridge active in the system tray. Use the tray menu to reopen, stop, or exit. Closing the window while stopped exits the app.
- Keep TallyPrime open with its HTTP server enabled while syncing. PurchaseFlow shows the bridge online only while it receives real heartbeats.
- For a missing or replaced token, revoke the old entry in PurchaseFlow and register a new one.

## Build the Windows installer and portable app

Building requires Node.js 20+ and npm. Run these commands from `windows-tally-bridge` on Windows:

```sh
npm.cmd install
npm.cmd test
npm.cmd run build:windows
```

The output is written to `dist/`:

- `dist/PurchaseFlow-Tally-Bridge-Setup.exe` — per-machine Windows x64 installer; creates a desktop shortcut, Start Menu shortcut, and uninstall entry.
- `dist/PurchaseFlow-Tally-Bridge.exe` — standalone portable Windows x64 app.

The packaged apps include their Electron runtime and do not require Node.js, npm, or PowerShell on the destination PC. The executables are currently unsigned, so Windows may show an unknown-publisher warning. Real purchase sync still requires the installed app to reach PurchaseFlow and a correctly configured local TallyPrime instance.

## Tally response rule

Success requires `CREATED > 0` or `ALTERED > 0`, no `LINEERROR`, and no reported import errors. The existing PurchaseFlow job id is sent as Tally's remote idempotency reference so retries reuse the same purchase identity.

User-approved master creation uses Tally's `All Masters` import envelope, the fields confirmed in PurchaseFlow, and the configured company/port. An import response without a successful count, or with a non-success Tally status, is rejected before the follow-up lookup and purchase retry. A missing Ledger or Stock Item never triggers creation without a new user-approved action.
