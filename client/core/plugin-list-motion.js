// Measure before Vue patches either group, then move the new rows from their old
// screen positions. A plugin keeps its identity even when it changes columns.
export function createPluginListMotion() {
  const animations = new Set();
  const flights = new Set();
  function cancel() {
    for (const animation of animations) animation.cancel();
    animations.clear();
    for (const cleanup of flights) cleanup();
    flights.clear();
  }
  function measure(root) {
    cancel();
    return new Map([...root?.querySelectorAll('[data-plugin]') || []]
      .map(el => [el.dataset.plugin, {
        rect: el.getBoundingClientRect(),
        group: el.closest('[data-group]')?.dataset.group,
        clone: el.cloneNode(true),
      }]));
  }
  function play(root, previous) {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    for (const el of root?.querySelectorAll('[data-plugin]') || []) {
      if (!el.animate) continue;
      const entry = previous.get(el.dataset.plugin), from = entry?.rect, to = el.getBoundingClientRect();
      if (!to.width || !to.height) continue;
      const x = from ? from.left - to.left : 0, y = from ? from.top - to.top : 8;
      if (from && Math.abs(x) < 1 && Math.abs(y) < 1) continue;
      if (from && entry.group !== el.closest('[data-group]')?.dataset.group) {
        // Fly above both scroll viewports so the cross-column move is not clipped.
        const clone = entry.clone;
        clone.removeAttribute('data-plugin');
        clone.dataset.pluginFlight = el.dataset.plugin;
        clone.setAttribute('aria-hidden', 'true');
        clone.inert = true;
        Object.assign(clone.style, { position: 'fixed', left: `${from.left}px`, top: `${from.top}px`, width: `${from.width}px`, margin: '0', zIndex: '3', pointerEvents: 'none', transition: 'none' });
        root.append(clone);
        const visibility = el.style.visibility;
        el.style.visibility = 'hidden';
        let cleaned = false;
        const cleanup = () => { if (cleaned) return; cleaned = true; el.style.visibility = visibility; clone.remove(); flights.delete(cleanup); };
        flights.add(cleanup);
        const flight = clone.animate([
          { transform: 'translate(0, 0)', opacity: 1 },
          { transform: `translate(${-x}px, ${-y}px)`, width: `${to.width}px`, opacity: 1 },
        ], { duration: 300, easing: 'cubic-bezier(.22,1,.36,1)' });
        animations.add(flight);
        flight.finished.catch(() => {}).finally(() => { animations.delete(flight); cleanup(); });
        continue;
      }
      const animation = el.animate([
        { transform: `translate(${x}px, ${y}px)`, opacity: from ? 1 : 0 },
        { transform: 'translate(0, 0)', opacity: 1 },
      ], { duration: from ? 300 : 180, easing: 'cubic-bezier(.22,1,.36,1)' });
      animations.add(animation);
      animation.finished.catch(() => {}).finally(() => animations.delete(animation));
    }
  }
  return { measure, play, cancel };
}
