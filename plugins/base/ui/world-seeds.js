// Catalog labels adapted from the user-selected reference (2026-02-13).
// Encoding is verified against Terraria 1.4.5.8 WorldFileData.TryApplyingCopiedSeed.
export const seedFlags = [
  [1, '醉酒世界'], [2, '不要蜜蜂'], [4, '勇者世界'], [8, '十周年庆典'],
  [16, '饥荒联动'], [32, '颠倒世界'], [64, '更多机关（无机关世界）'],
  [255, '天顶世界'], [256, '空岛世界'],
].map(([value, name]) => ({ value, name }))
export { default as seedEffects } from '../world-seeds.json' with { type: 'json' }
export function buildSeed({ size, difficulty, evil, flags = [], effects = [], baseSeed }) {
  const flag = flags.reduce((mask, n) => mask | Number(n), 0)
  return `${size}.${Number(difficulty) + 1}.${evil}.${flag}.${[...effects, baseSeed].join('|')}`
}
export function randomSeed() {
  return String(crypto.getRandomValues(new Uint32Array(1))[0] % 2147483646 + 1)
}
