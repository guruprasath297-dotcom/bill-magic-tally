# PurchaseFlow Tally Bridge for Windows

The bridge runs on the same Windows PC as TallyPrime. It checks in to PurchaseFlow, retrieves confirmed purchases from that company's queue, sends each voucher to the local TallyPrime HTTP server, and reports the result. It never marks a purchase as synced unless TallyPrime reports at least one created or altered voucher and no import errors.

## What is included

- `PurchaseFlow-Tally-Bridge-Setup.exe`: x64 Windows installer for Program Files, with Start Menu and desktop shortcuts plus an uninstall entry.
- `PurchaseFlow-Tally-Bridge.exe`: x64 portable Electron application; it is a packaged app, not a renamed Electron runtime.
- Token storage encrypted with Windows secure storage (Electron `safeStorage`). The token is never returned to the interface after saving and is never written to activity logs.
- A persistent pending-result record so a purchase already accepted by TallyPrime can still be reported to PurchaseFlow after a temporary network interruption. If the program restarts during a send, it resumes the same voucher with its original remote id.
- Optional Windows startup, disabled by default. When enabled, the bridge starts in the system tray after sign-in; closing the window while running hides it instead of stopping sync.
- If a purchase response names a missing Stock Item, the bridge confirms the item is absent, creates only its exact name and supplied unit, verifies it, then retries the original voucher once with the same idempotency reference. It never creates units, stock groups, tax settings, godowns, or opening balances.
- During Stock Item recovery, Recent activity shows a sanitized import summary with HTTP status, Tally status, created/altered/error counts, and any Tally line error. The purchase is not retried unless Tally confirms the master import and a follow-up lookup finds the exact item and unit.

## Setup

1. Open TallyPrime on the Windows PC. Keep the correct company open.
2. In TallyPrime, enable the HTTP/ODBC server and note its port (usually `9000`). The port must match **Tally Integration → Tally port** in PurchaseFlow. Local traffic stays on this PC (`127.0.0.1`).
3. In PurchaseFlow, open **Tally Integration → Bridge management → Register Bridge**. Name this PC and copy the one-time token. Keep the token private; if it is lost, revoke this bridge and register another.
4. Install from `PurchaseFlow-Tally-Bridge-Setup.exe`, or run `PurchaseFlow-Tally-Bridge.exe` directly. Paste the PurchaseFlow app address and one-time token, then choose **Save settings**. The saved token is encrypted on this Windows PC.
5. Choose **Start bridge**. The bridge checks PurchaseFlow's configured local Tally port, recognizes the standard TallyPrime HTTP health response, and verifies the company list using Tally's Export/Collection XML request. Recent activity includes the actual HTTP, XML, timeout, or network diagnostic if a check fails.
6. Confirm a reviewed purchase in PurchaseFlow. It appears in the sync queue; after TallyPrime confirms the voucher, its state becomes **Synced** and the voucher number is shown.
7. If desired, enable **Start bridge when Windows starts** before saving settings. It is off by default.

If an import fails, open **Recent activity** and the purchase queue's failure reason. Missing-item recovery stops if the product unit is absent, a similar name exists, or Tally rejects the master. Correct the supplier, stock item, ledger, or Tally settings before using **Retry**. A purchase is never reported successful just because the network request returned HTTP 200.

The bridge reports distinct local check outcomes including **CONNECTED**, **TALLY_ERROR**, **HTTP_ERROR**, **INVALID_RESPONSE**, and **CONNECTION_FAILED**. The configured PurchaseFlow port is used; `9000` is only the default when no port is configured.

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

Stock Item recovery uses Tally's `All Masters` import envelope and only the item name and supplied base unit. An import response without a successful count, or with a non-success Tally status, is rejected before the follow-up lookup and purchase retry.
