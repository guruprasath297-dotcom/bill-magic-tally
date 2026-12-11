import { strict as assert } from "node:assert";
import { test } from "node:test";
import { resolveTallyUnit } from "./load.ts";

test("uses the product's Tally unit first, then the captured purchase-line unit", () => {
  assert.equal(resolveTallyUnit("PCS", "BOX"), "PCS");
  assert.equal(resolveTallyUnit(null, "BOX"), "BOX");
  assert.equal(resolveTallyUnit("  ", "BOX"), "BOX");
  assert.equal(resolveTallyUnit(null, null), null);
});