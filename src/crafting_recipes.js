import { cleanTargetPhrase, normalizeText } from './commands.js';

export const CRAFT_ALIASES = {
  'ban che tao': 'crafting_table',
  'ban ghep': 'crafting_table',
  'crafting table': 'crafting_table',
  table: 'crafting_table',
  'lo nung': 'furnace',
  furnace: 'furnace',
  ruong: 'chest',
  chest: 'chest',
  giuong: 'white_bed',
  bed: 'white_bed',
  duoc: 'torch',
  'cay duoc': 'torch',
  torch: 'torch',
  gay: 'stick',
  que: 'stick',
  stick: 'stick',
  'van go': 'oak_planks',
  van: 'oak_planks',
  planks: 'oak_planks',
  'van soi': 'oak_planks',
  'van go soi': 'oak_planks',
  'van bach duong': 'birch_planks',
  'van go bach duong': 'birch_planks',
  'van thong': 'spruce_planks',
  'van go thong': 'spruce_planks',
  'van van sam': 'spruce_planks',
  'van go van sam': 'spruce_planks',
  'van rung': 'jungle_planks',
  'van go rung': 'jungle_planks',
  'van keo': 'acacia_planks',
  'van go keo': 'acacia_planks',
  'van soi sam': 'dark_oak_planks',
  'van go soi sam': 'dark_oak_planks',
  'van anh dao': 'cherry_planks',
  'van go anh dao': 'cherry_planks',
  'van duoc': 'mangrove_planks',
  'van go duoc': 'mangrove_planks',
  khien: 'shield',
  shield: 'shield',
  cung: 'bow',
  bow: 'bow',
  ten: 'arrow',
  arrow: 'arrow',
  xo: 'bucket',
  bucket: 'bucket',
  'banh mi': 'bread',
  bread: 'bread',
  'cuoc go': 'wooden_pickaxe',
  'cup go': 'wooden_pickaxe',
  'cuoc da': 'stone_pickaxe',
  'cup da': 'stone_pickaxe',
  'cuoc sat': 'iron_pickaxe',
  'cup sat': 'iron_pickaxe',
  'cuoc kim cuong': 'diamond_pickaxe',
  'cup kim cuong': 'diamond_pickaxe',
  'kiem go': 'wooden_sword',
  'kiem da': 'stone_sword',
  'kiem sat': 'iron_sword',
  'kiem kim cuong': 'diamond_sword',
  'riu go': 'wooden_axe',
  'riu da': 'stone_axe',
  'riu sat': 'iron_axe',
  'riu kim cuong': 'diamond_axe',
  'xeng': 'stone_shovel',
  'seng': 'stone_shovel',
  'shovel': 'stone_shovel',
  'xeng go': 'wooden_shovel',
  'seng go': 'wooden_shovel',
  'xeng da': 'stone_shovel',
  'seng da': 'stone_shovel',
  'xeng sat': 'iron_shovel',
  'seng sat': 'iron_shovel',
  'xeng kim cuong': 'diamond_shovel',
  'seng kim cuong': 'diamond_shovel',
  'mu sat': 'iron_helmet',
  'giap sat': 'iron_chestplate',
  'quan sat': 'iron_leggings',
  'giay sat': 'iron_boots',
  'mu kim cuong': 'diamond_helmet',
  'giap kim cuong': 'diamond_chestplate',
  'quan kim cuong': 'diamond_leggings',
  'giay kim cuong': 'diamond_boots',
  'mu vang': 'golden_helmet',
  'kien rom': 'hay_block',
  'lua mi': 'wheat',
};

export const SMELT_ALIASES = {
  sat: ['raw_iron', 'iron_ore', 'deepslate_iron_ore'],
  iron: ['raw_iron', 'iron_ore', 'deepslate_iron_ore'],
  vang: ['raw_gold', 'gold_ore', 'deepslate_gold_ore'],
  gold: ['raw_gold', 'gold_ore', 'deepslate_gold_ore'],
  dong: ['raw_copper', 'copper_ore'],
  copper: ['raw_copper', 'copper_ore'],
  thit: ['beef', 'porkchop', 'chicken', 'mutton', 'rabbit'],
  bo: ['beef'],
  cooked_beef: ['beef'],
  heo: ['porkchop'],
  cooked_porkchop: ['porkchop'],
  ga: ['chicken'],
  cooked_chicken: ['chicken'],
  cuu: ['mutton'],
  cooked_mutton: ['mutton'],
  cooked_rabbit: ['rabbit'],
  ca: ['cod', 'salmon'],
  cooked_cod: ['cod'],
  cooked_salmon: ['salmon'],
  potato: ['potato'],
  'khoai tay': ['potato'],
  baked_potato: ['potato'],
  cat: ['sand', 'red_sand'],
  sand: ['sand', 'red_sand'],
  da: ['cobblestone', 'stone'],
  cuoi: ['cobblestone'],
  cobblestone: ['cobblestone'],
  go: ['oak_log', 'birch_log', 'spruce_log', 'dark_oak_log', 'acacia_log', 'jungle_log'],
  'than go': ['oak_log', 'birch_log', 'spruce_log'],
};

export const FUEL_VALUES = [
  { match: n => n === 'coal' || n === 'charcoal', per: 8 },
  { match: n => n.endsWith('_planks'), per: 1.5 },
  { match: n => /_(log|wood|stem|hyphae)$/.test(n), per: 1.5 },
  { match: n => n === 'stick', per: 0.5 },
  { match: n => n === 'blaze_rod', per: 12 },
  { match: n => n === 'coal_block', per: 80 },
];

export const LOG_TO_PLANKS = {
  oak_log: 'oak_planks',
  oak_wood: 'oak_planks',
  stripped_oak_log: 'oak_planks',
  stripped_oak_wood: 'oak_planks',
  birch_log: 'birch_planks',
  birch_wood: 'birch_planks',
  stripped_birch_log: 'birch_planks',
  stripped_birch_wood: 'birch_planks',
  spruce_log: 'spruce_planks',
  spruce_wood: 'spruce_planks',
  stripped_spruce_log: 'spruce_planks',
  stripped_spruce_wood: 'spruce_planks',
  jungle_log: 'jungle_planks',
  jungle_wood: 'jungle_planks',
  stripped_jungle_log: 'jungle_planks',
  stripped_jungle_wood: 'jungle_planks',
  acacia_log: 'acacia_planks',
  acacia_wood: 'acacia_planks',
  stripped_acacia_log: 'acacia_planks',
  stripped_acacia_wood: 'acacia_planks',
  dark_oak_log: 'dark_oak_planks',
  dark_oak_wood: 'dark_oak_planks',
  stripped_dark_oak_log: 'dark_oak_planks',
  stripped_dark_oak_wood: 'dark_oak_planks',
  cherry_log: 'cherry_planks',
  cherry_wood: 'cherry_planks',
  stripped_cherry_log: 'cherry_planks',
  stripped_cherry_wood: 'cherry_planks',
  mangrove_log: 'mangrove_planks',
  mangrove_wood: 'mangrove_planks',
  stripped_mangrove_log: 'mangrove_planks',
  stripped_mangrove_wood: 'mangrove_planks',
  pale_oak_log: 'pale_oak_planks',
  pale_oak_wood: 'pale_oak_planks',
  stripped_pale_oak_log: 'pale_oak_planks',
  stripped_pale_oak_wood: 'pale_oak_planks',
  crimson_stem: 'crimson_planks',
  crimson_hyphae: 'crimson_planks',
  stripped_crimson_stem: 'crimson_planks',
  stripped_crimson_hyphae: 'crimson_planks',
  warped_stem: 'warped_planks',
  warped_hyphae: 'warped_planks',
  stripped_warped_stem: 'warped_planks',
  stripped_warped_hyphae: 'warped_planks',
  bamboo_block: 'bamboo_planks',
  stripped_bamboo_block: 'bamboo_planks',
};

const PLANK_SOURCES = (() => {
  const map = new Map();
  for (const [logName, plankName] of Object.entries(LOG_TO_PLANKS)) {
    if (!map.has(plankName)) map.set(plankName, []);
    map.get(plankName).push(logName);
  }
  return map;
})();

function plankYieldForLog(logName) {
  return logName === 'bamboo_block' || logName === 'stripped_bamboo_block' ? 2 : 4;
}

function selectBestPlankVariant(inventoryItems = []) {
  const totals = new Map();
  for (const item of inventoryItems ?? []) {
    const rawName = item?.name?.toLowerCase?.();
    const count = Math.max(0, Number(item?.count ?? 0));
    if (!rawName || count <= 0) continue;
    if (LOG_TO_PLANKS[rawName]) {
      const plank = LOG_TO_PLANKS[rawName];
      totals.set(plank, (totals.get(plank) ?? 0) + count * plankYieldForLog(rawName));
    } else if (rawName.endsWith('_planks')) {
      totals.set(rawName, (totals.get(rawName) ?? 0) + count);
    }
  }
  let bestPlank = null;
  let bestUnits = 0;
  for (const [plank, units] of totals.entries()) {
    if (units > bestUnits) {
      bestUnits = units;
      bestPlank = plank;
    }
  }
  return bestPlank ?? 'oak_planks';
}

export const SMELT_OUTPUT_TO_INPUT = Object.freeze({
  iron_ingot: { smeltTarget: 'sat', inputs: ['raw_iron', 'iron_ore', 'deepslate_iron_ore'] },
  gold_ingot: { smeltTarget: 'vang', inputs: ['raw_gold', 'gold_ore', 'deepslate_gold_ore'] },
  copper_ingot: { smeltTarget: 'dong', inputs: ['raw_copper', 'copper_ore'] },
  glass: { smeltTarget: 'cat', inputs: ['sand', 'red_sand'] },
  stone: { smeltTarget: 'da', inputs: ['cobblestone'] },
  charcoal: { smeltTarget: 'than go', inputs: ['oak_log', 'birch_log', 'spruce_log'] },
});

export const STANDARD_RECIPES = {
  oak_planks: { yields: 4, table: false, ingredients: { oak_log: 1 } },
  stick: { yields: 4, table: false, ingredients: { oak_planks: 2 } },
  crafting_table: { yields: 1, table: false, ingredients: { oak_planks: 4 } },
  furnace: { yields: 1, table: true, ingredients: { cobblestone: 8 } },
  chest: { yields: 1, table: true, ingredients: { oak_planks: 8 } },
  torch: { yields: 4, table: false, ingredients: { coal: 1, stick: 1 } },
  shield: { yields: 1, table: true, ingredients: { oak_planks: 6, iron_ingot: 1 } },
  bucket: { yields: 1, table: true, ingredients: { iron_ingot: 3 } },
  bread: { yields: 1, table: true, ingredients: { wheat: 3 } },
  wooden_pickaxe: { yields: 1, table: true, ingredients: { oak_planks: 3, stick: 2 } },
  stone_pickaxe: { yields: 1, table: true, ingredients: { cobblestone: 3, stick: 2 } },
  iron_pickaxe: { yields: 1, table: true, ingredients: { iron_ingot: 3, stick: 2 } },
  diamond_pickaxe: { yields: 1, table: true, ingredients: { diamond: 3, stick: 2 } },
  wooden_sword: { yields: 1, table: true, ingredients: { oak_planks: 2, stick: 1 } },
  stone_sword: { yields: 1, table: true, ingredients: { cobblestone: 2, stick: 1 } },
  iron_sword: { yields: 1, table: true, ingredients: { iron_ingot: 2, stick: 1 } },
  diamond_sword: { yields: 1, table: true, ingredients: { diamond: 2, stick: 1 } },
  wooden_axe: { yields: 1, table: true, ingredients: { oak_planks: 3, stick: 2 } },
  stone_axe: { yields: 1, table: true, ingredients: { cobblestone: 3, stick: 2 } },
  iron_axe: { yields: 1, table: true, ingredients: { iron_ingot: 3, stick: 2 } },
  diamond_axe: { yields: 1, table: true, ingredients: { diamond: 3, stick: 2 } },
  wooden_shovel: { yields: 1, table: true, ingredients: { oak_planks: 1, stick: 2 } },
  stone_shovel: { yields: 1, table: true, ingredients: { cobblestone: 1, stick: 2 } },
  iron_shovel: { yields: 1, table: true, ingredients: { iron_ingot: 1, stick: 2 } },
  diamond_shovel: { yields: 1, table: true, ingredients: { diamond: 1, stick: 2 } },
  iron_helmet: { yields: 1, table: true, ingredients: { iron_ingot: 5 } },
  iron_chestplate: { yields: 1, table: true, ingredients: { iron_ingot: 8 } },
  iron_leggings: { yields: 1, table: true, ingredients: { iron_ingot: 7 } },
  iron_boots: { yields: 1, table: true, ingredients: { iron_ingot: 4 } },
  golden_helmet: { yields: 1, table: true, ingredients: { gold_ingot: 5 } },
  diamond_helmet: { yields: 1, table: true, ingredients: { diamond: 5 } },
  diamond_chestplate: { yields: 1, table: true, ingredients: { diamond: 8 } },
  diamond_leggings: { yields: 1, table: true, ingredients: { diamond: 7 } },
  diamond_boots: { yields: 1, table: true, ingredients: { diamond: 4 } },
  wheat: { yields: 9, table: false, ingredients: { hay_block: 1 } },
};

export function resolveCraftName(targetText, botRegistry = null, inventoryItems = []) {
  const norm = cleanTargetPhrase(normalizeText(targetText).replace(/^\d+\s+(?=\S)/, ''));
  if (!norm) return null;
  if (norm === 'van go' || norm === 'van' || norm === 'planks') {
    return selectBestPlankVariant(inventoryItems);
  }
  if (CRAFT_ALIASES[norm]) return CRAFT_ALIASES[norm];
  const snake = norm.replace(/\s+/g, '_');
  if (botRegistry?.itemsByName?.[snake]) return snake;
  const match = Object.keys(botRegistry?.itemsByName ?? {}).find(n => n === snake || n.includes(snake));
  return match ?? snake;
}

export function resolveSmeltInputs(targetText) {
  const norm = cleanTargetPhrase(normalizeText(targetText).replace(/^\d+\s+(?=\S)/, ''));
  if (!norm) return [];
  if (SMELT_ALIASES[norm]) return SMELT_ALIASES[norm];
  const snake = norm.replace(/\s+/g, '_');
  if (SMELT_ALIASES[snake]) return SMELT_ALIASES[snake];
  if (SMELT_OUTPUT_TO_INPUT[snake]) return SMELT_OUTPUT_TO_INPUT[snake].inputs;
  return [snake];
}

export function planCraftDependencies(targetName, count = 1, inventoryItems = []) {
  const have = new Map();
  for (const item of inventoryItems) {
    if (!item?.name) continue;
    const key = String(item.name).toLowerCase();
    have.set(key, (have.get(key) ?? 0) + (item.count ?? 1));
  }

  const preferredPlank = selectBestPlankVariant(inventoryItems);
  const resolvePlankRecipe = (plankName) => {
    const sources = PLANK_SOURCES.get(plankName) ?? ['oak_log'];
    const bestLog = sources.find(src => (have.get(src) ?? 0) > 0) ?? sources[0];
    return {
      yields: plankYieldForLog(bestLog),
      table: false,
      ingredients: { [bestLog]: 1 },
    };
  };

  let hasTable = (have.get('crafting_table') ?? 0) > 0;
  let hasFurnace = (have.get('furnace') ?? 0) > 0;
  const steps = [];
  const visiting = new Set();

  function ensure(item, qty) {
    if (qty <= 0) return;
    const avail = have.get(item) ?? 0;
    const take = Math.min(avail, qty);
    if (take > 0) have.set(item, avail - take);
    const missing = qty - take;
    if (missing <= 0) return;

    if (visiting.has(item)) {
      steps.push({ action: 'missing', item, count: missing });
      return;
    }
    visiting.add(item);

    const baseRecipe = item.endsWith('_planks') && PLANK_SOURCES.has(item)
      ? resolvePlankRecipe(item)
      : STANDARD_RECIPES[item];
    const recipe = baseRecipe && baseRecipe.ingredients?.oak_planks && item !== 'oak_planks'
      ? {
          ...baseRecipe,
          ingredients: Object.fromEntries(
            Object.entries(baseRecipe.ingredients).map(([k, v]) => [k === 'oak_planks' ? preferredPlank : k, v])
          ),
        }
      : baseRecipe;
    if (recipe) {
      const batches = Math.ceil(missing / recipe.yields);
      if (recipe.table && !hasTable) {
        ensure('crafting_table', 1);
        hasTable = true;
      }
      for (const [ing, amt] of Object.entries(recipe.ingredients)) {
        ensure(ing, amt * batches);
      }
      const produced = batches * recipe.yields;
      steps.push({ action: 'craft', item, count: produced });
      const leftover = produced - missing;
      if (leftover > 0) have.set(item, (have.get(item) ?? 0) + leftover);
    } else if (SMELT_OUTPUT_TO_INPUT[item]) {
      const rule = SMELT_OUTPUT_TO_INPUT[item];
      if (!hasFurnace) {
        ensure('furnace', 1);
        hasFurnace = true;
      }
      const inputItem = rule.inputs.find(n => (have.get(n) ?? 0) > 0) ?? rule.inputs[0];
      ensure(inputItem, missing);
      steps.push({ action: 'smelt', item, input: inputItem, count: missing });
    } else {
      steps.push({ action: 'missing', item, count: missing });
    }

    visiting.delete(item);
  }

  const resolved = resolveCraftName(targetName, null, inventoryItems) ?? String(targetName).toLowerCase();
  ensure(resolved, Math.max(1, count));
  return steps;
}

const SMELT_FUEL_ITEMS_PER_UNIT = {
  coal: 8,
  charcoal: 8,
  oak_planks: 1.5,
  spruce_planks: 1.5,
  birch_planks: 1.5,
  jungle_planks: 1.5,
  acacia_planks: 1.5,
  dark_oak_planks: 1.5,
  oak_log: 1.5,
  stick: 0.5,
};

/**
 * Computes a combined, deduplicated dependency plan across multiple requested outputs
 * while sharing virtual inventory, planks, sticks, crafting_table, furnace, and fuel.
 */
export function planBatchCraftDependencies(requests = [], inventoryItems = []) {
  const list = Array.isArray(requests) ? requests : [];
  const have = new Map();
  for (const item of inventoryItems ?? []) {
    if (!item?.name) continue;
    const key = String(item.name).toLowerCase();
    have.set(key, (have.get(key) ?? 0) + (item.count ?? 1));
  }

  const preferredPlank = selectBestPlankVariant(inventoryItems);
  const resolvePlankRecipe = (plankName) => {
    const sources = PLANK_SOURCES.get(plankName) ?? ['oak_log'];
    const bestLog = sources.find(src => (have.get(src) ?? 0) > 0) ?? sources[0];
    return {
      yields: plankYieldForLog(bestLog),
      table: false,
      ingredients: { [bestLog]: 1 },
    };
  };

  let hasTable = (have.get('crafting_table') ?? 0) > 0;
  let hasFurnace = (have.get('furnace') ?? 0) > 0;
  const rawSteps = [];
  const visiting = new Set();

  function ensure(item, qty) {
    if (qty <= 0) return;
    const avail = have.get(item) ?? 0;
    const take = Math.min(avail, qty);
    if (take > 0) have.set(item, avail - take);
    const missing = qty - take;
    if (missing <= 0) return;

    if (visiting.has(item)) {
      rawSteps.push({ action: 'missing', item, count: missing });
      return;
    }
    visiting.add(item);

    const baseRecipe = item.endsWith('_planks') && PLANK_SOURCES.has(item)
      ? resolvePlankRecipe(item)
      : STANDARD_RECIPES[item];
    const recipe = baseRecipe && baseRecipe.ingredients?.oak_planks && item !== 'oak_planks'
      ? {
          ...baseRecipe,
          ingredients: Object.fromEntries(
            Object.entries(baseRecipe.ingredients).map(([k, v]) => [k === 'oak_planks' ? preferredPlank : k, v])
          ),
        }
      : baseRecipe;

    if (recipe) {
      const batches = Math.ceil(missing / recipe.yields);
      if (recipe.table && !hasTable) {
        ensure('crafting_table', 1);
        hasTable = true;
      }
      for (const [ing, amt] of Object.entries(recipe.ingredients)) {
        ensure(ing, amt * batches);
      }
      const produced = batches * recipe.yields;
      rawSteps.push({ action: 'craft', item, count: produced });
      const leftover = produced - missing;
      if (leftover > 0) have.set(item, (have.get(item) ?? 0) + leftover);
    } else if (SMELT_OUTPUT_TO_INPUT[item]) {
      const rule = SMELT_OUTPUT_TO_INPUT[item];
      if (!hasFurnace) {
        ensure('furnace', 1);
        hasFurnace = true;
      }
      const inputItem = rule.inputs.find(n => (have.get(n) ?? 0) > 0) ?? rule.inputs[0];
      ensure(inputItem, missing);
      rawSteps.push({ action: 'smelt', item, input: inputItem, count: missing });
    } else {
      rawSteps.push({ action: 'missing', item, count: missing });
    }

    visiting.delete(item);
  }

  const normalizedTargets = [];
  for (const req of list) {
    if (!req?.target) continue;
    const count = Math.max(1, Number(req.count ?? 1));
    const resolved = resolveCraftName(req.target, null, inventoryItems) ?? String(req.target).toLowerCase();
    normalizedTargets.push({ item: resolved, count });
    ensure(resolved, count);
  }

  // Merge adjacent/compatible missing/smelt steps cleanly while preserving dependency order
  const merged = [];
  const missingTotals = new Map();
  let totalSmeltItems = 0;

  for (const step of rawSteps) {
    if (step.action === 'missing') {
      missingTotals.set(step.item, (missingTotals.get(step.item) ?? 0) + step.count);
      continue;
    }
    if (step.action === 'smelt') {
      totalSmeltItems += step.count;
      const existing = merged.find((s) => s.action === 'smelt' && s.item === step.item && s.input === step.input);
      if (existing) {
        existing.count += step.count;
        continue;
      }
    }
    merged.push({ ...step });
  }

  const missingSteps = [...missingTotals.entries()].map(([item, count]) => ({ action: 'missing', item, count }));
  const steps = [...missingSteps, ...merged];
  const coalNeeded = totalSmeltItems > 0 ? Math.ceil(totalSmeltItems / SMELT_FUEL_ITEMS_PER_UNIT.coal) : 0;

  return {
    targets: normalizedTargets,
    steps,
    missing: missingSteps,
    totalSmeltItems,
    coalNeeded,
  };
}
