import { h } from "vue";
import { icons } from "../../../../../client/core/nav-icons.js";
const marks = {
  ...icons,
  shieldBolt:
    '<path d="M12 2 3.5 5v6c0 5 3.8 8.6 8.5 11 4.7-2.4 8.5-6 8.5-11V5L12 2Z"/><path d="m13.5 7-4 5h5l-4 5"/>',
  arrowUp: '<path d="M12 20V4M5 11l7-7 7 7"/>',
  arrowDown: '<path d="M12 4v16m-7-7 7 7 7-7"/>',
  reorder: '<path d="M7 20V4m-4 4 4-4 4 4m6-4v16m-4-4 4 4 4-4"/>',
  grip: '<path stroke-width="3" d="M8 5h.01M16 5h.01M8 12h.01M16 12h.01M8 19h.01M16 19h.01"/>',
  transfer: '<path d="M7 4v16m-5-5 5 5 5-5m5 5V4m-5 5 5-5 5 5"/>',
  groupBox: '<path d="m12 3 9 5v9l-9 5-9-5V8zM3 8l9 5 9-5m-9 5v9M8 5l9 5"/>',
  scan: '<path d="M3 8V4h5m8 0h5v4M3 16v4h5m8 0h5v-4M2 12h20"/>',
  command: '<path d="m4 5 7 7-7 7m9-1h7"/>',
  batch:
    '<rect x="3" y="3" width="18" height="18" rx="4"/><path d="m7.5 12 3 3 6-6"/>',
  undo: '<path d="m8 4-5 5 5 5M3 9h11a6 6 0 0 1 0 12h-3"/>',
  redo: '<path d="m16 4 5 5-5 5m5-5H10a6 6 0 0 0 0 12h3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  edit: '<path d="m15 5 4 4M4 20l5-1L21 7a2.8 2.8 0 0 0-4-4L5 15z"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  right: '<path d="m9 6 6 6-6 6"/>',
  trash: '<path d="M3 6h18m-13 0V3h8v3M5 6l1 15h12l1-15m-9 4v7m4-7v7"/>',
  save: '<path d="M4 3h13l4 4v14H3V3zM8 3v6h8V3M7 21v-8h10v8"/>',
  globe:
    '<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4.2" ry="9"/><path d="M3 12h18"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 16v-5m0-3v-.1"/>',
};
export default ({ name }) =>
  h("svg", {
    width: 17,
    height: 17,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": 1.8,
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": true,
    innerHTML: marks[name],
  });
