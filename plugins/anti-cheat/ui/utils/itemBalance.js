const coins = [
  { id: 74, name: "铂金币", value: 1000000 },
  { id: 73, name: "金币", value: 10000 },
  { id: 72, name: "银币", value: 100 },
  { id: 71, name: "铜币", value: 1 },
];

// The ledger uses copper equivalents. Older records may omit the unit marker.
export function coinDisplay(itemId, quantity) {
  const unit = coins.find(c => c.id === itemId);
  if (!unit || !Number.isSafeInteger(quantity)) return null;
  let rest = BigInt(Math.abs(quantity)) * BigInt(unit.value);
  const parts = [];
  for (const coin of coins) {
    const count = rest / BigInt(coin.value);
    rest %= BigInt(coin.value);
    if (count || (coin.id === 71 && !parts.length)) parts.push({ ...coin, count: String(count) });
  }
  const sign = quantity < 0 ? "−" : quantity > 0 ? "+" : "";
  return {
    text: sign + parts.map(c => c.count + " " + c.name).join(" "),
    icon: parts[0].id,
    name: parts[0].name,
    badge: parts[0].count + (parts.length > 1 ? "…" : ""),
  };
}

// Historical balance logs store their source totals as readable text. Keep the
// original detail available whenever a field cannot be recovered unambiguously.
export function parseItemBalance(record) {
  const detail = String(record.detail || "");
  const quantity = detail.match(/净变化：[ \t]*([+-]?\d+)/);
  const sourceText = detail.match(/；来源：([\s\S]*?)(?:；结算：|$)/)?.[1] || "";
  const sources = sourceText.split("；").flatMap((text) => {
    const match = text.trim().match(/^(.+)：[ \t]*([+-]?\d+)$/);
    if (!match) return [];
    const value = Number(match[2]);
    if (!Number.isSafeInteger(value) || value === 0) return [];
    const label = match[1];
    const slotMatch = label.match(/^背包\/装备\/银行槽 (\d+)$/);
    const slot = slotMatch ? Number(slotMatch[1]) : null;
    const bag = slot !== null && slot >= 0 && slot < 50;
    const column = bag ? (slot % 10) + 1 : null;
    const row = bag ? Math.floor(slot / 10) + 1 : null;
    let title = label;
    if (bag) title = `背包（${column}，${row}）`;
    else if (label === "新丢出物品") title = "丢出";
    else if (/^地面物品 \d+（拾取移除）$/.test(label)) title = "拾取";
    else if (/^地面物品 \d+$/.test(label)) title = value < 0 ? "拾取 / 地面减少" : "丢出 / 地面增加";
    return [{ label, title, value, slot, bag, column, row }];
  });
  const value = quantity ? Number(quantity[1]) : null;
  const itemId = Number(record.itemId) || Number(detail.match(/；ID：(\d+)/)?.[1]) || 0;
  const unit = /净变化：[ \t]*[+-]?\d+（铜币当量）/.test(detail) ? "铜币当量" : "";
  const displayId = unit ? 71 : itemId;
  for (const source of sources) source.amount = coinDisplay(displayId, source.value)?.text;
  return {
    displayId,
    amount: coinDisplay(displayId, value)?.text,
    value: Number.isSafeInteger(value) ? value : null,
    itemId,
    itemName: record.itemName || detail.match(/；物品：([^；]+)/)?.[1] || "未知物品",
    prefix: detail.match(/；前缀：(\d+)/)?.[1] ?? null,
    unit,
    sources,
    slots: Array.from({ length: 50 }, (_, slot) => sources.find((s) => s.bag && s.slot === slot) || null),
    otherSources: sources.filter((s) => !s.bag),
  };
}
