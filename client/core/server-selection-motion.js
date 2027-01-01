// Keep selection local; the caller commits it only after the host's leave guards allow it.
export async function animateServerSelection(source, target, signal) {
  if (
    !source?.isConnected ||
    !target?.isConnected ||
    !source.animate ||
    signal?.aborted ||
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  )
    return;
  const from = source.getBoundingClientRect(),
    to = target.getBoundingClientRect();
  if (!from.width || !to.width) return;
  const originalVisibility = source.style.visibility;
  const computed = window.getComputedStyle(source);
  const flight = document.createElement("div"),
    clone = source.cloneNode(true);
  flight.className = "server-selection-flight";
  flight.setAttribute("aria-hidden", "true");
  Object.assign(flight.style, {
    position: "fixed",
    left: "0",
    top: "0",
    width: source.offsetWidth + "px",
    height: source.offsetHeight + "px",
    zIndex: "10003",
    pointerEvents: "none",
  });
  for (const key of ["--card-start", "--card-mid", "--card-end"])
    flight.style.setProperty(key, computed.getPropertyValue(key));
  Object.assign(clone.style, {
    position: "relative",
    left: "0",
    right: "auto",
    top: "0",
    bottom: "auto",
    margin: "0",
    width: source.offsetWidth + "px",
    height: source.offsetHeight + "px",
    transform: "none",
    transition: "none",
    visibility: "visible",
  });
  flight.append(clone);
  const overlay = document.getElementById("tsweb-overlays");
  if (!overlay) return;
  overlay.append(flight);
  source.style.visibility = "hidden";
  const x = from.left + from.width / 2 - source.offsetWidth / 2,
    y = from.top + from.height / 2 - source.offsetHeight / 2;
  const endX = to.left + to.width / 2 - source.offsetWidth / 2,
    endY = to.top + to.height / 2 - source.offsetHeight / 2;
  const animations = [];
  const cancel = () => animations.forEach((animation) => animation.cancel());
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    animations.push(
      flight.animate(
        [
          {
            transform: `translate3d(${x}px,${y}px,0) ${computed.transform === "none" ? "" : computed.transform}`,
            opacity: 1,
            offset: 0,
          },
          {
            transform: `translate3d(${x + (endX - x) * 0.35}px,${Math.min(y, endY) - 45}px,0) rotate(-18deg) scale(1.15)`,
            opacity: 1,
            offset: 0.4,
          },
          {
            transform: `translate3d(${endX}px,${endY}px,0) rotate(-5deg) scale(.16)`,
            opacity: 0,
            offset: 1,
          },
        ],
        {
          duration: 560,
          easing: "cubic-bezier(.22,1,.36,1)",
          fill: "forwards",
        },
      ),
    );
    animations.push(
      target.animate(
        [
          { transform: "scale(1)", offset: 0 },
          { transform: "scale(1)", offset: 0.55 },
          { transform: "scale(1.055)", offset: 0.78 },
          { transform: "scale(1)", offset: 1 },
        ],
        { duration: 720, easing: "ease-out" },
      ),
    );
    await Promise.all(
      animations.map((animation) => animation.finished.catch(() => {})),
    );
  } finally {
    cancel();
    signal?.removeEventListener("abort", cancel);
    source.style.visibility = originalVisibility;
    flight.remove();
  }
}
