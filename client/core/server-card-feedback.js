export const STEP_FEEDBACKS = [
  "side-turn",
  "soft-lean",
  "gentle-sway",
  "light-sweep",
  "data-write",
  "edge-light",
];

export function createStepFeedbackPicker(random = Math.random) {
  let bag = [],
    previous = "";
  return () => {
    if (!bag.length) {
      bag = [...STEP_FEEDBACKS];
      for (let i = bag.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [bag[i], bag[j]] = [bag[j], bag[i]];
      }
      if (bag[0] === previous) [bag[0], bag[1]] = [bag[1], bag[0]];
    }
    previous = bag.shift();
    return previous;
  };
}

export async function animateStepFeedback(element, type, play) {
  if (!element) return;
  const idle = "perspective(700px) rotateX(0deg) rotateY(0deg) rotateZ(0deg)";
  const direction = Math.random() < 0.5 ? -1 : 1;
  if (type === "side-turn")
    await play(
      element,
      [
        { transform: idle },
        {
          transform: `perspective(700px) rotateY(${direction * 17}deg)`,
          offset: 0.42,
        },
        { transform: idle },
      ],
      680,
    );
  else if (type === "soft-lean")
    await play(
      element,
      [
        { transform: idle },
        {
          transform: `perspective(700px) rotateX(${direction * 10}deg)`,
          offset: 0.45,
        },
        { transform: idle },
      ],
      660,
    );
  else if (type === "gentle-sway")
    await play(
      element,
      [
        { transform: idle },
        { transform: `rotate(${direction * 2.5}deg)`, offset: 0.32 },
        { transform: `rotate(${-direction * 0.8}deg)`, offset: 0.72 },
        { transform: idle },
      ],
      740,
    );
  else if (type === "light-sweep")
    await play(
      element.querySelector(".pack-card-sheen"),
      [
        { transform: "translateX(-100%)", opacity: 0 },
        { transform: "translateX(-35%)", opacity: 0.9, offset: 0.25 },
        { transform: "translateX(40%)", opacity: 0.8, offset: 0.65 },
        { transform: "translateX(100%)", opacity: 0 },
      ],
      720,
    );
  else if (type === "data-write")
    await Promise.all(
      [...element.querySelectorAll(".pack-card-writing i")].map((line, index) =>
        play(
          line,
          [
            { transform: "scaleX(0)", opacity: 0 },
            { transform: "scaleX(0)", opacity: 1, offset: index * 0.12 + 0.05 },
            {
              transform: `scaleX(${1 - index * 0.15})`,
              opacity: 1,
              offset: 0.72,
            },
            { transform: `scaleX(${1 - index * 0.15})`, opacity: 0 },
          ],
          640,
        ),
      ),
    );
  else
    await play(
      element.querySelector(".pack-card-edge"),
      [
        { opacity: 0 },
        { opacity: 0.9, offset: 0.38 },
        { opacity: 0.45, offset: 0.7 },
        { opacity: 0 },
      ],
      690,
    );
}

export async function sweepServerArrival(element, play) {
  const sheen = element?.querySelector(".server-arrival-sheen");
  if (!sheen) return;
  await play(
    sheen,
    [
      { transform: "translateX(-120%) skewX(-18deg)", opacity: 0 },
      {
        transform: "translateX(-50%) skewX(-18deg)",
        opacity: 0.85,
        offset: 0.2,
      },
      {
        transform: "translateX(75%) skewX(-18deg)",
        opacity: 0.85,
        offset: 0.72,
      },
      { transform: "translateX(150%) skewX(-18deg)", opacity: 0 },
    ],
    860,
  );
}
