# PurchaseFlow Tally Bridge for Windows

The bridge runs on the same Windows PC as TallyPrime. It checks in to PurchaseFlow, retrieves confirmed purchases from that company's queue, sends each voucher to the local TallyPrime HTTP server, and reports the result. It never marks a purchase as synced unless TallyPrime reports at least one created or altered voucher and no import errors.

## What is included

- `PurchaseFlow-Tally-Bridge.exe` in the Windows x64 package: desktop interface for setup, start/stop, connection status, and recent activity.
- Token storage encrypted with Windows secure storage (Electron `safeStorage`). The token is never returned to the interface after saving and is never written to activity logs.
- A persistent pending-result record so a purchase already accepted by TallyPrime can still be reported to PurchaseFlow after a temporary network interruption. If the program restarts during a send, it resumes the same voucher with its original remote id.

## Setup

1. Open TallyPrime on the Windows PC. Keep the correct company open.
2. In TallyPrime, enable the HTTP/ODBC server and note its port (usually `9000`). The port must match **Tally Integration → Tally port** in PurchaseFlow. Local traffic stays on this PC (`127.0.0.1`).
3. In PurchaseFlow, open **Tally Integration → Bridge management → Register Bridge**. Name this PC and copy the one-time token. Keep the token private; if it is lost, revoke this bridge and register another.
4. Start `PurchaseFlow-Tally-Bridge.exe`. Paste the PurchaseFlow app address and the one-time token, then choose **Save settings**. The saved token is encrypted on this Windows PC.
5. Choose **Start bridge**. The bridge checks PurchaseFlow's configured local Tally port, recognizes the standard TallyPrime HTTP health response, and verifies the existing XML company-list request. Recent activity includes the actual HTTP, XML, timeout, or network diagnostic if a check fails.
6. Confirm a reviewed purchase in PurchaseFlow. It appears in the sync queue; after TallyPrime confirms the voucher, its state becomes **Synced** and the voucher number is shown.

If an import fails, open **Recent activity** and the purchase queue's failure reason. Correct the supplier, stock item, ledger, or Tally settings before using **Retry**. A purchase is never reported successful just because the network request returned HTTP 200.

The bridge reports distinct local check outcomes including **CONNECTED**, **TALLY_ERROR**, **HTTP_ERROR**, **INVALID_RESPONSE**, and **CONNECTION_FAILED**. The configured PurchaseFlow port is used; `9000` is only the default when no port is configured.

## Security and operation

- The bridge token is encrypted through Windows-protected secure storage and is only sent to the configured HTTPS PurchaseFlow address.
- Only loopback `127.0.0.1` is used for Tally traffic; the bridge does not expose a local server port.
- Closing the window stops the bridge. Reopen it and press **Start bridge** to resume.
- Keep TallyPrime open with its HTTP server enabled while syncing. PurchaseFlow shows the bridge online only while it receives real heartbeats.
- For a missing or replaced token, revoke the old entry in PurchaseFlow and register a new one.

## Building from source

Requires Node.js 20+ on Windows or Linux. In PowerShell, use the commands below; in other terminals, replace `npm.cmd` with `npm`.

```sh
npm.cmd install
npm.cmd test
npm.cmd run package:windows
```

The packaged app folder is created at `release/PurchaseFlow-Tally-Bridge-win32-x64/`. This is a portable Windows x64 app folder containing `PurchaseFlow-Tally-Bridge.exe`; zip the entire folder when transferring it to a Windows PC.

## Tally response rule

Success requires `CREATED > 0` or `ALTERED > 0`, no `LINEERROR`, and no reported import errors. The existing PurchaseFlow job id is sent as Tally's remote idempotency reference so retries reuse the same purchase identity.
