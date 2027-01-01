import { EMOTE_PRESETS } from './emotes.js';
export const emoteName = id => EMOTE_PRESETS.find(p => p.id === Number(id))?.name || '自定义表情';
function distance(a, b) {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) current[j] = Math.min(current[j - 1] + 1, previous[j] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    previous = current;
  }
  return previous[b.length];
}
export function searchEmotes(keyword) {
  const word = String(keyword).trim().toLowerCase();
  if (!word) return EMOTE_PRESETS;
  const matches = EMOTE_PRESETS.filter(p => p.name.toLowerCase().includes(word) || String(p.id).includes(word));
  if (matches.length >= 5) return matches;
  const fuzzy = EMOTE_PRESETS.filter(p => !matches.includes(p)).map(p => ({ p, distance: Math.min(distance(word, p.name.toLowerCase()), distance(word, String(p.id))) }))
    .filter(x => x.distance <= 3).sort((a, b) => a.distance - b.distance || a.p.id - b.p.id).slice(0, 5).map(x => x.p);
  return [...matches, ...fuzzy];
}
