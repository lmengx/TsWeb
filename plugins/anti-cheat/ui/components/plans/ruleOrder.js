import { computed, ref } from "vue";
import { names as defaultNames } from "./rules.js";

export function useRuleOrder(plan, stageFilter, names = defaultNames) {
  const manual = ref(false);
  const dragging = ref(null);
  const over = ref(null);
  const moved = ref(null);
  const blocks = computed(() => {
    const grouped = new Map();
    for (const r of plan.value.rules) {
      if (!grouped.has(r.stage)) grouped.set(r.stage, []);
      grouped.get(r.stage).push(r);
    }
    return Array.from(grouped, ([stage, rows]) => ({ stage, rows }));
  });
  const visible = computed(() =>
    blocks.value.filter(
      (b) => stageFilter.value === null || b.stage === stageFilter.value,
    ),
  );
  const canMove = computed(() => visible.value.some((b) => b.rows.length > 1));

  function resetOrder() {
    manual.value = false;
    moved.value = null;
    endDrag();
  }
  function move(block, from, to) {
    if (!manual.value || from === to || !block.rows[from] || !block.rows[to])
      return;
    const rows = block.rows.slice();
    moved.value = rows[from];
    rows.splice(to, 0, rows.splice(from, 1)[0]);
    // 仅替换此时段占用的位置，其他时段即使交错存储也保持原位。
    let index = 0;
    plan.value.rules = plan.value.rules.map((r) =>
      r.stage === block.stage ? rows[index++] : r,
    );
  }
  function startDrag(event, row) {
    dragging.value = row;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", names(row.target));
    const element = event.currentTarget.closest(".rule-row");
    if (element && event.dataTransfer.setDragImage) {
      const box = element.getBoundingClientRect();
      event.dataTransfer.setDragImage(
        element,
        event.clientX - box.left,
        event.clientY - box.top,
      );
    }
  }
  function trackDrag(event, row) {
    if (!dragging.value || dragging.value.stage !== row.stage) {
      over.value = null;
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    over.value = row;
  }
  function endDrag() {
    dragging.value = null;
    over.value = null;
  }
  function drop(event, block, index) {
    if (!dragging.value) return;
    event.preventDefault();
    move(block, block.rows.indexOf(dragging.value), index);
    endDrag();
  }
  return {
    blocks,
    visible,
    canMove,
    manual,
    resetOrder,
    move,
    moved,
    startDrag,
    trackDrag,
    drop,
    endDrag,
    dragging,
    over,
  };
}
