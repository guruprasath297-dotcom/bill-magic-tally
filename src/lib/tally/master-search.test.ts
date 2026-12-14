import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  getNextTallyMasterPage,
  getTallyMasterMatches,
  getTallyMasterSearchTerms,
  isCurrentTallyMasterSnapshot,
  keepActiveMastersForCompany,
  TALLY_MASTER_PAGE_SIZE,
  type TallyMasterSearchPage,
} from "./master-search.ts";

test("master selection requires a completed snapshot for the selected Tally company", () => {
  assert.equal(isCurrentTallyMasterSnapshot("THAMARAI STORE", "THAMARAI STORE"), true);
  assert.equal(isCurrentTallyMasterSnapshot("THAMARAI STORE", "OLD TALLY COMPANY"), false);
  assert.equal(isCurrentTallyMasterSnapshot(null, "THAMARAI STORE"), false);
});

test("master rows from another organization or an inactive snapshot are excluded", () => {
  const rows = [
    { company_id: "company-a", is_active: true, name: "Current item" },
    { company_id: "company-a", is_active: false, name: "Old company item" },
    { company_id: "company-b", is_active: true, name: "Other organization item" },
  ];

  assert.deepEqual(keepActiveMastersForCompany(rows, "company-a"), [rows[0]]);
});

test("search terms escape SQL wildcard characters while allowing multiple words", () => {
  assert.deepEqual(getTallyMasterSearchTerms(" mango  juice% box_ "), ["mango", "juice\\%", "box\\_"]);
});

test("all pages remain reachable for a master list larger than the database response cap", () => {
  const allPages: TallyMasterSearchPage<number>[] = [];
  const total = 2_648;
  let nextPage: number | undefined = 0;

  while (nextPage !== undefined) {
    const remaining = total - nextPage * TALLY_MASTER_PAGE_SIZE;
    const options = Array.from({ length: Math.min(TALLY_MASTER_PAGE_SIZE, remaining) }, (_, index) => index);
    const page: TallyMasterSearchPage<number> = { options, count: total, page: nextPage };
    allPages.push(page);
    nextPage = getNextTallyMasterPage(page, allPages);
  }

  assert.equal(allPages.reduce((count, page) => count + page.options.length, 0), total);
  assert.equal(allPages.length, 27);
});

test("server search results remain selectable even when outside the local suggestion sample", () => {
  const remoteMatch = { name: "MANGO JUICE 200ML" };
  const matches = getTallyMasterMatches("mango juice", [{ name: "Rice" }], [remoteMatch]);

  assert.deepEqual(matches, [remoteMatch]);
});