import assert from "node:assert/strict";
import { test } from "node:test";
import { createManualMasterSyncPlan } from "./master-sync-policy";

test("Sync Now always requests every master from the beginning", () => {
  assert.deepEqual(createManualMasterSyncPlan(), { syncMode: "FULL", sinceAlterId: 0 });
});