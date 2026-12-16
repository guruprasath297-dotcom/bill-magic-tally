export function normalizeTallyMasterKey(value: string) {
  return value.normalize("NFKC").toLocaleLowerCase()
    .replace(/[\p{P}\p{S}]+/gu, " ").replace(/\s+/g, " ").trim();
}

export function missingTallyStockLineNumbers(items: readonly { tally_stock_item_name?: string | null }[]) {
  return items.flatMap((item, index) => item.tally_stock_item_name?.trim() ? [] : [index + 1]);
}