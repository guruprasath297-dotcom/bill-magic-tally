# Windows Tally Bridge

Build a Windows desktop bridge that connects the existing registered-bridge token to TallyPrime on the same PC. It will check in, show whether Tally is reachable, securely fetch queued purchases, submit each voucher using the selected integration mode, and report success or a clear failure back to PurchaseFlow. Duplicate-safe processing and visible logs/status are essential; never report success unless Tally confirms the import.

Deliver a runnable Windows x64 package plus its source and concise setup steps. Update the Tally page with the download/setup entry point only if it fits the existing screen. Validate the bridge protocol and package locally; a successful real voucher import still requires access to the user's Windows PC and TallyPrime company, which are not available in this workspace.

## Technical details
- Keep the bridge as a separate Windows desktop project; it uses only the existing public heartbeat/jobs/result endpoints and the one-time registered bearer token.
- Follow the existing JSON, JSONEx, or XML voucher payload mode and configured local Tally port.
- Add a lightweight Windows client with explicit start/stop, connection state, and recent activity; store credentials using Windows-protected storage and never log the token.
- Create a self-contained Windows x64 distributable and document TallyPrime HTTP setup, token registration, and the first sync checks.
- Record the separate Windows client boundary in `AGENTS.md` and keep the roadmap accurate.
