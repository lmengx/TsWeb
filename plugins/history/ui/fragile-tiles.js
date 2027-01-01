// Terraria v1.4.5.8 (release 326), Main.Initialize tileCut assignments.
// Source: tmp/particle-audit-20261018/client-types/Terraria.Main.cs in the
// TsWeb workspace, lines 7544-10430. This is the complete source classification.
// Re-extract this list from Main.tileCut when upgrading the game version.
export const cuttableTileIds = Object.freeze([
  3, 24, 28, 32, 51, 52, 61, 62, 69, 71, 73, 74, 82, 83, 84, 110, 113, 115, 184,
  201, 205, 231, 236, 254, 352, 382, 444, 454, 484, 485, 518, 519, 528, 529,
  549, 636, 637, 638, 654, 655, 711,
]);
// Keep progression objects and hazards visible even though the game cuts them:
// queen bee larva, life fruit, hive, pigronata, rolling cactus, antlion larva,
// TNT barrel and rainbow boulder. This exclusion is a review UI policy.
const importantTiles = new Set([231, 236, 444, 454, 484, 485, 654, 711]);
export const fragileTileIds = Object.freeze(
  cuttableTileIds.filter((id) => !importantTiles.has(id)),
);
export const isFragileTile = (id) => fragileTileIds.includes(id);
