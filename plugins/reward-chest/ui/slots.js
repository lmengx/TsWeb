const bySlot = (a, b) => a.slot - b.slot;
export const invalidStack = (i) =>
  !Number.isInteger(i.stack) || i.stack < 1 || i.stack > 32767;

export function moveItem(items, from, to) {
  if (from === to || !items.some((i) => i.slot === from)) return items;
  return items
    .map((i) => {
      if (i.slot === from) return { ...i, slot: to };
      if (i.slot === to) return { ...i, slot: from };
      return i;
    })
    .sort(bySlot);
}

export function setItem(items, slot, id) {
  if (id !== undefined && items.some((i) => i.slot === slot && i.id === id))
    return items;
  const next = items.filter((i) => i.slot !== slot);
  if (id !== undefined) next.push({ id, stack: 1, prefix: 0, slot });
  return next.sort(bySlot);
}
