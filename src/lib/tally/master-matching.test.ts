import { strict as assert } from "node:assert";
import { test } from "node:test";
import { rankTallyMasterMatches } from "./master-matching.ts";

test("spacing, punctuation, and case variants are exact Tally master matches", () => {
  const result = rankTallyMasterMatches("Tea—Powder 500 GM", [{ name: "tea powder 500 gm" }]);
  assert.equal(result.exact?.name, "tea powder 500 gm");
  assert.equal(result.suggestions.length, 0);
});

test("a similar but different Stock Item remains a suggestion, never an exact match", () => {
  const result = rankTallyMasterMatches("Tea Powder 500 GM", [{ name: "Tea Powder 50 GM" }]);
  assert.equal(result.exact, null);
  assert.equal(result.suggestions[0]?.master.name, "Tea Powder 50 GM");
});