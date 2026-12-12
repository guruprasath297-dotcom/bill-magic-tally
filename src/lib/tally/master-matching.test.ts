import { strict as assert } from "node:assert";
import { test } from "node:test";
import { rankTallyMasterMatches } from "./master-matching.ts";

test("an exact normalized Tally master wins without fuzzy suggestions", () => {
  const matches = rankTallyMasterMatches("m/s Fresh Foods Ltd", [
    { name: "Fresh Foods" },
    { name: "Fresh Food Supply" },
  ]);

  assert.equal(matches.exact?.name, "Fresh Foods");
  assert.deepEqual(matches.suggestions, []);
});

test("a close name is offered as a scored suggestion without being auto-selected", () => {
  const matches = rankTallyMasterMatches("Dazzy Bolivia Box 5/30pcs 18*1", [
    { name: "Dazzy Bolivia Box 5/30pcs" },
    { name: "Loose Green Tea" },
  ]);

  assert.equal(matches.exact, null);
  assert.equal(matches.suggestions[0]?.master.name, "Dazzy Bolivia Box 5/30pcs");
  assert.ok((matches.suggestions[0]?.score ?? 0) >= 0.4);
});

test("unrelated Tally masters are not suggested", () => {
  const matches = rankTallyMasterMatches("Rice", [{ name: "Motor Oil" }, { name: "Steel Screws" }]);

  assert.deepEqual(matches.suggestions, []);
});