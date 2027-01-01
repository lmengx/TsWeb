import catalog from './assets/game-emotes/catalog.json' with { type: 'json' };
import { searchEmotes } from './search.js';
export const GAME_EMOTES = catalog.emotes;
export const GAME_CATEGORIES = catalog.categories;
export const GAME_ATLAS = catalog.atlas;
const byId = new Map(GAME_EMOTES.map(item => [item.id, item]));
export const gameEmote = id => byId.get(Number(id));
export function searchGameEmotes(keyword) {
  const word = String(keyword).trim().toLowerCase();
  if (!word) return GAME_EMOTES;
  const exact = GAME_EMOTES.filter(item => item.name.includes(word) || String(item.id).includes(word) || item.englishName.toLowerCase().includes(word) || item.key.toLowerCase().includes(word));
  return exact.length ? exact : searchEmotes(word).map(item => byId.get(item.id));
}
export function groupGameEmotes(items) {
  const ids = new Set(items.map(item => item.id));
  return GAME_CATEGORIES.map(group => ({ ...group, items: group.ids.filter(id => ids.has(id)).map(id => byId.get(id)) })).filter(group => group.items.length);
}
