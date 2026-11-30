import { isTreeLogName, raceTimeout } from './constants.js';
import { LOG_TO_PLANKS } from '../crafting_recipes.js';
import { PICK_TIERS, requiredPickTier } from '../readiness.js';

const TOOL_COOLDOWN_MS = 15_000;
const _craftCooldowns = new WeakMap();

const TIER_RANK = {
  wooden: 1,
  stone: 2,
  golden: 3,
  iron: 4,
  diamond: 5,
  netherite: 6,
};

const TOOL_SPEC = {
  shovel: { head: 1, sticks: 2 },
  axe: { head: 3, sticks: 2 },
  pickaxe: { head: 3, sticks: 2 },
  sword: { head: 2, sticks: 1 },
};

const SHOVEL_EXACT = new Set([
  'dirt',
  'grass_block',
  'coarse_dirt',
  'rooted_dirt',
  'podzol',
  'mycelium',
  'mud',
  'muddy_mangrove_roots',
  'clay',
  'gravel',
  'sand',
  'red_sand',
  'suspicious_sand',
  'suspicious_gravel',
  'soul_sand',
  'soul_soil',
  'snow',
  'snow_block',
  'top_snow',
  'farmland',
  'dirt_path',
]);

const AXE_EXACT = new Set([
  'crafting_table',
  'chest',
  'trapped_chest',
  'barrel',
  'bookshelf',
  'chiseled_bookshelf',
  'lectern',
  'loom',
  'composter',
  'cartography_table',
  'fletching_table',
  'smithing_table',
  'melon',
  'pumpkin',
  'carved_pumpkin',
  'jack_o_lantern',
  'bamboo',
  'bamboo_block',
  'stripped_bamboo_block',
  'ladder',
  'scaffolding',
  'campfire',
  'soul_campfire',
  'note_block',
  'jukebox',
  'beehive',
  'bee_nest',
]);

const WOOD_PREFIXES = [
  'oak_',
  'birch_',
  'spruce_',
  'jungle_',
  'acacia_',
  'dark_oak_',
  'mangrove_',
  'cherry_',
  'bamboo_',
  'crimson_',
  'warped_',
  'pale_oak_',
];

const PICKAXE_EXACT = new Set([
  'stone',
  'cobblestone',
  'mossy_cobblestone',
  'smooth_stone',
  'deepslate',
  'cobbled_deepslate',
  'polished_deepslate',
  'andesite',
  'polished_andesite',
  'diorite',
  'polished_diorite',
  'granite',
  'polished_granite',
  'tuff',
  'calcite',
  'basalt',
  'smooth_basalt',
  'polished_basalt',
  'blackstone',
  'gilded_blackstone',
  'netherrack',
  'nether_bricks',
  'red_nether_bricks',
  'end_stone',
  'end_stone_bricks',
  'obsidian',
  'crying_obsidian',
  'sandstone',
  'red_sandstone',
  'terracotta',
  'prismarine',
  'dark_prismarine',
  'prismarine_bricks',
  'furnace',
  'blast_furnace',
  'smoker',
  'stonecutter',
  'anvil',
  'chipped_anvil',
  'damaged_anvil',
  'iron_block',
  'gold_block',
  'diamond_block',
  'coal_block',
  'emerald_block',
  'lapis_block',
  'redstone_block',
  'copper_block',
  'raw_iron_block',
  'raw_copper_block',
  'raw_gold_block',
  'iron_bars',
  'iron_door',
  'iron_trapdoor',
  'amethyst_block',
  'budding_amethyst',
  'dripstone_block',
  'pointed_dripstone',
  'magma_block',
  'ancient_debris',
  'bricks',
  'mud_bricks',
]);

function stripNs(name) {
  return String(name ?? '').replace(/^minecraft:/i, '').toLowerCase();
}

function getTierRank(itemName) {
  const clean = stripNs(itemName);
  const idx = clean.indexOf('_');
  if (idx <= 0) return 0;
  return TIER_RANK[clean.slice(0, idx)] ?? 0;
}

export function getToolTierRank(itemOrName) {
  const name = typeof itemOrName === 'string' ? itemOrName : itemOrName?.name;
  return getTierRank(name);
}

function _isCooldownActive(bot, key, cooldownMs = TOOL_COOLDOWN_MS) {
  if (!bot || typeof bot !== 'object') return false;
  const map = _craftCooldowns.get(bot);
  if (!map) return false;
  const until = map.get(key) ?? 0;
  return Date.now() < until;
}

function _markCooldown(bot, key, cooldownMs = TOOL_COOLDOWN_MS) {
  if (!bot || typeof bot !== 'object') return;
  let map = _craftCooldowns.get(bot);
  if (!map) {
    map = new Map();
    _craftCooldowns.set(bot, map);
  }
  map.set(key, Date.now() + cooldownMs);
}

export function classifyBlockTool(blockOrName) {
  const name = typeof blockOrName === 'string'
    ? stripNs(blockOrName)
    : stripNs(blockOrName?.name);
  if (!name || name === 'air' || name === 'cave_air' || name === 'void_air') return null;

  if (SHOVEL_EXACT.has(name) || name.endsWith('_concrete_powder')) {
    return 'shovel';
  }

  if (
    isTreeLogName(name) ||
    AXE_EXACT.has(name) ||
    name.endsWith('_log') ||
    name.endsWith('_wood') ||
    name.endsWith('_stem') ||
    name.endsWith('_hyphae') ||
    name.endsWith('_planks') ||
    (WOOD_PREFIXES.some((p) => name.startsWith(p)) &&
      (name.endsWith('_fence') ||
        name.endsWith('_fence_gate') ||
        name.endsWith('_stairs') ||
        name.endsWith('_slab') ||
        name.endsWith('_door') ||
        name.endsWith('_trapdoor') ||
        name.endsWith('_sign')))
  ) {
    return 'axe';
  }

  if (
    PICKAXE_EXACT.has(name) ||
    name.endsWith('_ore') ||
    name.endsWith('_terracotta') ||
    name.endsWith('_concrete') ||
    name.endsWith('stone_bricks') ||
    name.endsWith('_stone') ||
    name.endsWith('_deepslate')
  ) {
    return 'pickaxe';
  }

  return null;
}

export function findBestToolInInventory(bot, toolKind) {
  if (!bot || !toolKind) return null;
  const suffix = `_${toolKind}`;
  const invItems = typeof bot.inventory?.items === 'function' ? (bot.inventory.items() ?? []) : [];
  const candidates = bot.heldItem ? [bot.heldItem, ...invItems] : [...invItems];
  let best = null;
  let bestRank = -1;
  for (const item of candidates) {
    const name = stripNs(item?.name);
    if (!name.endsWith(suffix)) continue;
    const rank = getTierRank(name);
    if (rank > bestRank) {
      best = item;
      bestRank = rank;
    }
  }
  return best;
}

function summarizeCraftResources(inventoryItems = []) {
  let planks = 0;
  let logs = 0;
  let sticks = 0;
  let cobble = 0;
  let iron = 0;
  let diamond = 0;
  let coal = 0;
  let hasTable = false;

  for (const item of inventoryItems) {
    const name = stripNs(item?.name);
    const cnt = item?.count ?? 1;
    if (!name || cnt <= 0) continue;
    if (name === 'crafting_table') hasTable = true;
    else if (name === 'stick') sticks += cnt;
    else if (name === 'cobblestone') cobble += cnt;
    else if (name === 'iron_ingot') iron += cnt;
    else if (name === 'diamond') diamond += cnt;
    else if (name === 'coal' || name === 'charcoal') coal += cnt;
    else if (name.endsWith('_planks')) planks += cnt;
    else if (LOG_TO_PLANKS[name]) logs += cnt;
  }

  const totalPlanks = planks + logs * 4;
  return { planks, logs, totalPlanks, sticks, cobble, iron, diamond, coal, hasTable };
}

function hasPlacedCraftingTableNearby(bot) {
  if (typeof bot?.findBlock !== 'function') return false;
  try {
    return Boolean(
      bot.findBlock({
        matching: (b) => b?.name === 'crafting_table',
        maxDistance: 6,
      })
    );
  } catch {
    return false;
  }
}

function missingArmorCostForTier(bot, inventoryItems = [], tierRank = 4) {
  const slots = bot?.inventory?.slots ?? [];
  const all = [
    ...inventoryItems,
    ...[slots[5], slots[6], slots[7], slots[8]].filter(Boolean),
  ];
  const armorDefs = [
    { suffix: '_chestplate', cost: 8 },
    { suffix: '_leggings', cost: 7 },
    { suffix: '_helmet', cost: 5 },
    { suffix: '_boots', cost: 4 },
  ];
  let total = 0;
  for (const def of armorDefs) {
    const bestSlotRank = all.reduce((best, it) => {
      const n = stripNs(it?.name);
      return n.endsWith(def.suffix) ? Math.max(best, getTierRank(n)) : best;
    }, 0);
    if (bestSlotRank < tierRank) total += def.cost;
  }
  return total;
}

export function pickCraftableToolName(toolKind, inventoryItems = [], { bot = null, minTierRank = 1 } = {}) {
  const spec = TOOL_SPEC[toolKind];
  if (!spec) return null;
  const res = summarizeCraftResources(inventoryItems);
  const tableReady = res.hasTable || hasPlacedCraftingTableNearby(bot);
  const tablePlanks = tableReady ? 0 : 4;

  const missingSticks = Math.max(0, spec.sticks - res.sticks);
  const planksForSticks = missingSticks > 0 ? Math.ceil(missingSticks / 4) * 2 : 0;

  const owned = [...(bot?.heldItem ? [bot.heldItem] : []), ...inventoryItems];
  const bestKindRank = (kind) =>
    owned.reduce((best, it) => {
      const n = stripNs(it?.name);
      return n.endsWith(`_${kind}`) ? Math.max(best, getTierRank(n)) : best;
    }, 0);
  const pickRank = bestKindRank('pickaxe');
  const swordRank = bestKindRank('sword');
  const axeRank = bestKindRank('axe');

  const reservedBefore = (kind, tierRank) => {
    if (kind === 'pickaxe') return 0;
    if (kind === 'sword') return pickRank < tierRank ? 3 : 0;
    if (kind === 'axe') return (pickRank < tierRank ? 3 : 0) + (swordRank < tierRank ? 2 : 0);
    if (kind === 'shovel') {
      return (
        (pickRank < tierRank ? 3 : 0) +
        (swordRank < tierRank ? 2 : 0) +
        (axeRank < tierRank ? 3 : 0) +
        (tierRank >= TIER_RANK.iron ? missingArmorCostForTier(bot, inventoryItems, tierRank) : 0)
      );
    }
    return 0;
  };

  if (
    TIER_RANK.diamond >= minTierRank &&
    res.diamond >= spec.head + reservedBefore(toolKind, TIER_RANK.diamond) &&
    res.totalPlanks >= tablePlanks + planksForSticks
  ) {
    return `diamond_${toolKind}`;
  }
  if (
    TIER_RANK.iron >= minTierRank &&
    res.iron >= spec.head + reservedBefore(toolKind, TIER_RANK.iron) &&
    res.totalPlanks >= tablePlanks + planksForSticks
  ) {
    return `iron_${toolKind}`;
  }
  const stoneReserve = toolKind !== 'pickaxe' && pickRank < TIER_RANK.stone && res.cobble === 3 ? 3 : 0;
  if (
    TIER_RANK.stone >= minTierRank &&
    res.cobble >= spec.head + stoneReserve &&
    res.totalPlanks >= tablePlanks + planksForSticks
  ) {
    return `stone_${toolKind}`;
  }
  if (TIER_RANK.wooden >= minTierRank && res.totalPlanks >= tablePlanks + planksForSticks + spec.head) {
    return `wooden_${toolKind}`;
  }
  return null;
}

async function swapAwayWrongTool(bot, equipMs = 3000) {
  const heldName = stripNs(bot?.heldItem?.name);
  const isTool =
    heldName.endsWith('_pickaxe') ||
    heldName.endsWith('_axe') ||
    heldName.endsWith('_sword') ||
    heldName.endsWith('_shovel');
  if (!isTool) return;

  const invItems = typeof bot.inventory?.items === 'function' ? (bot.inventory.items() ?? []) : [];
  const safeItem = invItems.find((item) => {
    const n = stripNs(item?.name);
    return (
      n &&
      n !== heldName &&
      !n.endsWith('_pickaxe') &&
      !n.endsWith('_axe') &&
      !n.endsWith('_sword') &&
      !n.endsWith('_shovel')
    );
  });

  if (safeItem && typeof bot.equip === 'function') {
    await raceTimeout(bot.equip(safeItem, 'hand'), equipMs).catch(() => {});
  } else if (typeof bot.unequip === 'function') {
    await raceTimeout(bot.unequip('hand'), equipMs).catch(() => {});
  }
}

export async function ensureAndEquipToolForBlock(
  bot,
  block,
  {
    crafting = null,
    signal = null,
    allowAutoCraft = true,
    preferUnequipIfWrongTool = true,
    equipMs = 3500,
    minTier = null,
  } = {}
) {
  if (!bot || !block) return { toolKind: null, equipped: null, crafted: false };

  const toolKind = classifyBlockTool(block);
  if (!toolKind) return { toolKind: null, equipped: null, crafted: false };

  const reqTierName = toolKind === 'pickaxe' ? (minTier || requiredPickTier(block.name)) : 'none';
  const reqRank = reqTierName && reqTierName !== 'none' ? (PICK_TIERS[reqTierName] ?? 1) : 1;

  let best = findBestToolInInventory(bot, toolKind);
  let crafted = false;

  const bestRank = best ? getTierRank(best.name) : 0;
  const needsToolOrUpgrade =
    !best ||
    bestRank < TIER_RANK.diamond ||
    (toolKind === 'pickaxe' && bestRank < reqRank);

  if (needsToolOrUpgrade && allowAutoCraft && crafting?.craftItem && !_isCooldownActive(bot, `tool:${toolKind}`)) {
    const invItems = typeof bot.inventory?.items === 'function' ? (bot.inventory.items() ?? []) : [];
    const craftTarget = pickCraftableToolName(toolKind, invItems, {
      bot,
      minTierRank: best ? Math.max(reqRank, bestRank + 1) : 1,
    });
    if (craftTarget) {
      _markCooldown(bot, `tool:${toolKind}`, 5_000);
      try {
        await crafting.craftItem(craftTarget, 1, signal);
        crafted = true;
        best = findBestToolInInventory(bot, toolKind);
      } catch {
        _markCooldown(bot, `tool:${toolKind}`, TOOL_COOLDOWN_MS);
      }
    }
  }

  if (best) {
    const alreadyHeld = stripNs(bot.heldItem?.name) === stripNs(best.name);
    if (!alreadyHeld && typeof bot.equip === 'function') {
      await raceTimeout(bot.equip(best, 'hand'), equipMs).catch(() => {});
    }
    return { toolKind, equipped: best, crafted };
  }

  if (toolKind === 'pickaxe' && typeof bot.tool?.equipForBlock === 'function') {
    await raceTimeout(
      bot.tool.equipForBlock(block, { requireHarvest: false, getFromChest: false }),
      equipMs
    ).catch(() => {});
  } else if (preferUnequipIfWrongTool) {
    await swapAwayWrongTool(bot, equipMs);
  }

  return { toolKind, equipped: null, crafted };
}

export async function ensureTorchAvailable(
  bot,
  crafting = null,
  { minCount = 1, craftCount = 4, signal = null } = {}
) {
  if (!bot) return false;
  const invItems = typeof bot.inventory?.items === 'function' ? (bot.inventory.items() ?? []) : [];
  const currentTorches = invItems
    .filter((i) => stripNs(i?.name) === 'torch')
    .reduce((sum, i) => sum + (i?.count ?? 1), 0);
  if (currentTorches >= minCount) return true;

  if (!crafting?.craftItem || _isCooldownActive(bot, 'torch')) return currentTorches >= 1;

  const res = summarizeCraftResources(invItems);
  const batches = Math.max(1, Math.ceil(craftCount / 4));
  const missingSticks = Math.max(0, batches - res.sticks);
  const planksForSticks = missingSticks > 0 ? Math.ceil(missingSticks / 4) * 2 : 0;

  if (res.coal < batches || res.totalPlanks < planksForSticks) {
    _markCooldown(bot, 'torch', TOOL_COOLDOWN_MS);
    return currentTorches >= 1;
  }

  _markCooldown(bot, 'torch', 4_000);
  try {
    await crafting.craftItem('torch', batches * 4, signal);
  } catch {
    _markCooldown(bot, 'torch', TOOL_COOLDOWN_MS);
  }

  const afterItems = typeof bot.inventory?.items === 'function' ? (bot.inventory.items() ?? []) : [];
  return afterItems.some((i) => stripNs(i?.name) === 'torch' && (i?.count ?? 1) > 0);
}
