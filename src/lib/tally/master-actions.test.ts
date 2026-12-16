import { strict as assert } from "node:assert";
import { test } from "node:test";
import { missingTallyStockLineNumbers, normalizeTallyMasterKey } from "./master-actions.ts";

test("Tally master keys normalize case, punctuation, and repeated spacing", () => {
  assert.equal(normalizeTallyMasterKey("  Tea—Powder   500 GM "), "tea powder 500 gm");
  assert.equal(normalizeTallyMasterKey("Tea Powder 500 GM"), "tea powder 500 gm");
});

test("master normalization does not collapse distinct product tokens", () => {
  assert.notEqual(normalizeTallyMasterKey("Tea Powder 500 GM"), normalizeTallyMasterKey("Tea Powder 50 GM"));
});

test("purchase review requires a selected or verified Tally Stock Item for every line", () => {
  assert.deepEqual(missingTallyStockLineNumbers([
    { tally_stock_item_name: "Rice 1 kg" },
    { tally_stock_item_name: null },
    {},
    { tally_stock_item_name: "  " },
  ]), [2, 3, 4]);
});