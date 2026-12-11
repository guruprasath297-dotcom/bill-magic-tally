import { strict as assert } from "node:assert";
import { test } from "node:test";
import { TALLY_STATUSES, tallyLabel } from "./tally-status.ts";

test("a missing Tally master remains in the queue as a resolvable pending state", () => {
  assert.ok(TALLY_STATUSES.includes("WAITING_FOR_MASTER_RESOLUTION"));
  assert.equal(tallyLabel("WAITING_FOR_MASTER_RESOLUTION"), "Needs master resolution");
});