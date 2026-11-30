import { FOOD_POINTS, bestPickTier, foodSupply, hasPickaxeTier } from './readiness.js';
import { getOwnedWolves, isEntityAngryWolf, isEntityTamedWolf, isSheepSheared } from './world_awareness.js';
import { BREED_FOODS } from './coop_mechanics.js';

const RAW_COOKABLES = ['beef', 'porkchop', 'mutton', 'chicken', 'rabbit', 'salmon', 'cod', 'potato'];
const FURNACE_NAMES = ['furnace', 'smoker', 'blast_furnace'];
const LOG_NAMES = [
  'oak_log', 'birch_log', 'spruce_log', 'dark_oak_log', 'acacia_log',
  'jungle_log', 'mangrove_log', 'cherry_log', 'pale_oak_log',
  'crimson_stem', 'warped_stem',
];

const ENCHANTABLE_GEAR_RE = /^((iron|diamond|netherite)_(sword|pickaxe|axe|shovel|helmet|chestplate|leggings|boots)|bow)$/;

function isItemUnenchanted(item) {
  if (!item?.name || !ENCHANTABLE_GEAR_RE.test(String(item.name).toLowerCase())) return false;
  if (Array.isArray(item.enchants) && item.enchants.length > 0) return false;
  if (item.componentMap instanceof Map && item.componentMap.has('enchantments')) return false;
  return true;
}

function isPlanTargetSatisfied(ctx, items, matchNames = [], invPredicate = null) {
  const rawTargets = ctx?.state?.activePlan?.targets;
  if (!rawTargets) return false;
  const entries = rawTargets instanceof Map
    ? [...rawTargets.entries()]
    : Array.isArray(rawTargets)
      ? rawTargets.map((t) => [t?.name ?? t?.item ?? '', t?.count ?? t?.target ?? 1])
      : typeof rawTargets === 'object'
        ? Object.entries(rawTargets)
        : [];
  const nameSet = new Set(matchNames.map((n) => String(n).toLowerCase()));
  for (const [rawKey, rawNeed] of entries) {
    const key = String(rawKey ?? '').toLowerCase().trim();
    const need = Math.max(1, Number(rawNeed) || 1);
    if (!key || !nameSet.has(key)) continue;
    const have = countBy(items, invPredicate || ((n) => n === key || nameSet.has(n)));
    if (have >= need) return true;
  }
  return false;
}

function countBy(items = [], pred) {
  let sum = 0;
  for (const item of items ?? []) {
    const n = String(item?.name ?? '').toLowerCase();
    if (pred(n)) sum += Math.max(0, Number(item?.count ?? 1));
  }
  return sum;
}

function findNearestBlockDistance(bot, blockNames = [], maxDistance = 24) {
  if (!bot || !bot.entity?.position || typeof bot.findBlocks !== 'function') return null;
  const byName = bot.registry?.blocksByName ?? {};
  const ids = blockNames.map((n) => byName[n]?.id).filter(Boolean);
  if (ids.length === 0) return null;
  try {
    const hits = bot.findBlocks({ matching: ids, maxDistance, count: 6 }) ?? [];
    if (hits.length === 0) return null;
    const p = bot.entity.position;
    let best = Infinity;
    for (const h of hits) {
      const d = Math.hypot(h.x - p.x, h.y - p.y, h.z - p.z);
      if (d < best) best = d;
    }
    return Number.isFinite(best) ? Math.round(best) : null;
  } catch {
    return null;
  }
}

/**
 * Enumerates currently feasible, precondition-checked, priced options for System 2 / Jev
 * so invalid or exhausted actions are never offered.
 */
export function buildExecutableOptions(ctx = {}, { maxOptions = 8, now = Date.now() } = {}) {
  const bot = ctx?.bot;
  if (!bot?.entity?.position) return [];

  const items = bot.inventory?.items?.() ?? [];
  const held = bot.heldItem ? [bot.heldItem] : [];
  const allOwned = [...items, ...held];
  const health = Number(bot.health ?? 20);
  const food = Number(bot.food ?? 20);
  const pos = bot.entity.position;
  const dimension = bot.game?.dimension ?? 'overworld';
  const pickTier = bestPickTier(allOwned);
  const foodPoints = foodSupply(items);
  const emptySlots = typeof bot.inventory?.emptySlotCount === 'function' ? bot.inventory.emptySlotCount() : 12;

  const options = [];

  const hasEdibleFood = items.some((i) => Boolean(FOOD_POINTS[String(i?.name ?? '').toLowerCase()]));
  if ((food < 18 || health < 16) && hasEdibleFood) {
    options.push({
      key: 'eat_carried_food',
      category: 'survival',
      command: 'ăn',
      description: `Ăn thức ăn mang theo ngay (đói ${Math.round(food)}/20, máu ${Math.round(health)}/20).`,
      cost: '~2s',
      gain: 'hồi độ no và kích hoạt hồi máu',
    });
  }

  const hayCount = countBy(items, (n) => n === 'hay_block');
  const wheatCount = countBy(items, (n) => n === 'wheat');
  const potentialBread = Math.floor((wheatCount + hayCount * 9) / 3);
  if (potentialBread >= 1) {
    const targetBread = Math.min(potentialBread, 8);
    options.push({
      key: 'craft_bread',
      category: 'food',
      command: `chế tạo ${targetBread} bánh mì`,
      description: `Đổi rơm/lúa mì sẵn có thành ${targetBread} bánh mì (+${targetBread * 5} điểm thức ăn).`,
      cost: '~3s',
      gain: `+${targetBread * 5} điểm thức ăn`,
    });
  }

  const rawStack = items
    .filter((i) => RAW_COOKABLES.includes(String(i?.name ?? '').toLowerCase()))
    .sort((a, b) => (b.count ?? 1) - (a.count ?? 1))[0];
  const hasFuel = countBy(items, (n) => n === 'coal' || n === 'charcoal' || n.endsWith('_planks') || n === 'planks' || n.endsWith('_log')) >= 1;
  const cobbleCount = countBy(items, (n) => n === 'cobblestone' || n === 'cobbled_deepslate');
  const hasFurnaceItem = allOwned.some((i) => FURNACE_NAMES.includes(String(i?.name ?? '').toLowerCase()));
  const nearFurnaceDist = hasFurnaceItem ? 0 : findNearestBlockDistance(bot, FURNACE_NAMES, 16);
  if (rawStack && hasFuel && (hasFurnaceItem || nearFurnaceDist != null || cobbleCount >= 8)) {
    const qty = Math.min(rawStack.count ?? 1, 8);
    options.push({
      key: 'cook_raw_food',
      category: 'food',
      smelt: { action: 'start', target: rawStack.name, count: qty },
      command: `nung ${qty} ${rawStack.name}`,
      description: `Nung ${qty} ${rawStack.name} bằng nhiên liệu sẵn có để tăng giá trị hồi phục.`,
      cost: '~4s nạp lò',
      gain: `${qty} đồ ăn chín`,
    });
  }

  const upgradePlan = ctx.equipment?.planNextGearUpgrade?.() ?? null;
  if (upgradePlan?.item) {
    if (upgradePlan.action === 'craft') {
      options.push({
        key: `upgrade_${upgradePlan.item}`,
        category: 'upgrade',
        command: `chế tạo 1 ${upgradePlan.item}`,
        description: `Chế tạo nâng cấp ${upgradePlan.item} từ nguyên liệu đang mang theo.`,
        cost: '~3s',
        gain: `lên đời ${upgradePlan.item}`,
      });
    } else if (upgradePlan.action === 'smelt') {
      const cnt = Math.max(1, Number(upgradePlan.count ?? 1));
      options.push({
        key: `smelt_upgrade_${upgradePlan.input}`,
        category: 'upgrade',
        smelt: { action: 'start', target: upgradePlan.input, count: cnt },
        command: `nung ${cnt} ${upgradePlan.input}`,
        description: `Nung ${cnt} ${upgradePlan.input} để chuẩn bị nâng cấp trang bị.`,
        cost: '~4s nạp lò',
        gain: `${cnt} phôi nung`,
      });
    }
  }

  const woodCount = countBy(items, (n) => n.endsWith('_log') || n.endsWith('_planks') || n === 'planks');
  const nearLogDist = findNearestBlockDistance(bot, LOG_NAMES, 24);
  const nearStoneDist = findNearestBlockDistance(bot, ['stone', 'cobblestone', 'deepslate'], 24);
  if ((pickTier === 'none' || pickTier === 'wood') && (woodCount > 0 || nearLogDist != null)) {
    options.push({
      key: 'bootstrap_stone_tools',
      category: 'progression',
      macro: 'bootstrap_stone_tools',
      description: `Lên nhanh bộ công cụ đá (đang có cúp=${pickTier}${nearLogDist != null ? `, gỗ cách ${nearLogDist}m` : ''}).`,
      cost: '~20-35s',
      gain: 'mở khóa đào quặng sắt/than nhanh và an toàn',
    });
  }

  if (ctx.smelting?.activeJobs?.size > 0) {
    options.push({
      key: 'collect_ready_furnace',
      category: 'smelting',
      smelt: { action: 'collect' },
      description: `Kiểm tra và thu thành phẩm từ ${ctx.smelting.activeJobs.size} lò đang nung.`,
      cost: '~4s',
      gain: 'thu phôi/đồ ăn chín',
    });
  }

  const ironSatisfied = isPlanTargetSatisfied(ctx, items, ['iron_ore', 'raw_iron', 'iron_ingot']);
  const nearIronDist = !ironSatisfied ? findNearestBlockDistance(bot, ['iron_ore', 'deepslate_iron_ore'], 24) : null;
  if (nearIronDist != null && hasPickaxeTier(allOwned, 'stone')) {
    options.push({
      key: 'gather_iron',
      category: 'gather',
      command: 'lấy 8 sắt',
      description: `Đào quặng sắt lộ thiên cách ${nearIronDist}m (cúp hiện tại: ${pickTier}).`,
      cost: '~15-25s',
      gain: 'quặng sắt thô',
    });
  }

  const coalSatisfied = isPlanTargetSatisfied(ctx, items, ['coal', 'coal_ore']);
  const nearCoalDist = !coalSatisfied ? findNearestBlockDistance(bot, ['coal_ore', 'deepslate_coal_ore'], 24) : null;
  if (nearCoalDist != null && hasPickaxeTier(allOwned, 'wood')) {
    options.push({
      key: 'gather_coal',
      category: 'gather',
      command: 'lấy 8 than',
      description: `Đào than cách ${nearCoalDist}m để làm nhiên liệu/đuốc.`,
      cost: '~12-20s',
      gain: 'than',
    });
  }

  const stoneSatisfied = isPlanTargetSatisfied(ctx, items, ['stone', 'cobblestone', 'cobbled_deepslate'], (n) => n === 'cobblestone' || n === 'cobbled_deepslate');
  if (nearStoneDist != null && !stoneSatisfied && hasPickaxeTier(allOwned, 'wood')) {
    options.push({
      key: 'gather_stone',
      category: 'gather',
      command: 'lấy 12 đá',
      description: `Đào đá cách ${nearStoneDist}m.`,
      cost: '~12-18s',
      gain: 'đá cuội',
    });
  }

  const woodSatisfied = isPlanTargetSatisfied(ctx, items, ['log', 'wood', ...LOG_NAMES], (n) => LOG_NAMES.includes(n));
  if (nearLogDist != null && !woodSatisfied) {
    options.push({
      key: 'gather_wood',
      category: 'gather',
      command: 'lấy 8 gỗ',
      description: `Chặt cây gần nhất cách ${nearLogDist}m.`,
      cost: '~15-25s',
      gain: 'gỗ nguyên liệu',
    });
  }

  const inOverworld = !String(dimension).toLowerCase().includes('nether') && !String(dimension).toLowerCase().includes('end');
  const ironIngots = countBy(items, (n) => n === 'iron_ingot');
  const hasShearsOrIron = items.some((i) => String(i?.name ?? '').toLowerCase() === 'shears') || ironIngots >= 2;
  const nearWoollySheep = inOverworld && hasShearsOrIron && Object.values(bot.entities ?? {}).some(
    (e) => e?.position && String(e.name ?? '').toLowerCase() === 'sheep' && !e.isBaby && !isSheepSheared(bot, e) &&
      Math.hypot(e.position.x - pos.x, e.position.y - pos.y, e.position.z - pos.z) <= 24
  );
  if (nearWoollySheep) {
    options.push({
      key: 'shear_sheep',
      category: 'gather',
      command: 'cắt lông cừu',
      description: 'Dùng kéo cắt lông cừu quanh đây (ra 1-3 len/con và không giết cừu).',
      cost: '~8-15s',
      gain: 'len làm giường',
    });
  }

  const boneCount = countBy(items, (n) => n === 'bone');
  const nearWildWolf = inOverworld && boneCount >= 1 && getOwnedWolves(bot, 64).length < 2 && Object.values(bot.entities ?? {}).some(
    (e) => e?.position && String(e.name ?? '').toLowerCase() === 'wolf' && !e.isBaby && !isEntityTamedWolf(bot, e) && !isEntityAngryWolf(bot, e) &&
      Math.hypot(e.position.x - pos.x, e.position.y - pos.y, e.position.z - pos.z) <= 24
  );
  if (nearWildWolf) {
    options.push({
      key: 'tame_wolf',
      category: 'coop',
      command: 'thuần hóa sói',
      description: `Đang có ${boneCount} xương và sói hoang gần đây.`,
      cost: '~8s',
      gain: 'thêm sói hộ tống chiến đấu',
    });
  }

  if (inOverworld) {
    const countsBySpecies = new Map();
    for (const e of Object.values(bot.entities ?? {})) {
      const sp = String(e?.name ?? '').toLowerCase();
      if (!BREED_FOODS[sp] || !e?.position || e.isBaby) continue;
      if (Math.hypot(e.position.x - pos.x, e.position.y - pos.y, e.position.z - pos.z) > 24) continue;
      countsBySpecies.set(sp, (countsBySpecies.get(sp) || 0) + 1);
    }
    const breedableSpecies = [...countsBySpecies.entries()].find(([sp, cnt]) => {
      if (cnt < 2) return false;
      const foods = BREED_FOODS[sp] ?? [];
      return countBy(items, (n) => foods.includes(n)) >= 2;
    });
    if (breedableSpecies) {
      options.push({
        key: 'breed_animals',
        category: 'coop',
        command: 'nhân giống',
        description: `Có >= 2 ${breedableSpecies[0]} gần đây và đủ thức ăn nhân giống.`,
        cost: '~10s',
        gain: 'nhân đàn gia súc và nhận XP',
      });
    }
  }

  const xpLevel = Math.floor(Number(bot.experience?.level ?? 0));
  const lapisCount = countBy(items, (n) => n === 'lapis_lazuli');
  const slotsItems = Array.isArray(bot.inventory?.slots) ? bot.inventory.slots.filter(Boolean) : [];
  const hasUnenchantedGear = [...allOwned, ...slotsItems].some((it) => isItemUnenchanted(it));
  const nearEnchantTableDist = (xpLevel >= 5 && lapisCount >= 1 && hasUnenchantedGear)
    ? findNearestBlockDistance(bot, ['enchanting_table'], 16)
    : null;
  if (nearEnchantTableDist != null) {
    options.push({
      key: 'enchant_gear',
      category: 'upgrade',
      command: 'phù phép',
      description: `Đủ ${xpLevel} XP, ${lapisCount} lapis và có bàn phù phép cách ${nearEnchantTableDist}m.`,
      cost: '~8s',
      gain: 'cường hóa vũ khí/giáp/cúp',
    });
  }

  const homePos = ctx.home?.get?.() ?? ctx.home?.getStorageChest?.() ?? null;
  const homeDist = homePos ? Math.round(Math.hypot(homePos.x - pos.x, homePos.y - pos.y, homePos.z - pos.z)) : null;
  if (emptySlots <= 8 && homePos) {
    options.push({
      key: 'deposit_mining_loot',
      category: 'home',
      macro: 'deposit_mining_loot',
      description: `Về nhà (cách ${homeDist}m), thu lò và cất đồ dư (chỉ còn ${emptySlots} ô trống).`,
      cost: `~${Math.max(5, Math.round((homeDist ?? 10) / 4))}s`,
      gain: 'giải phóng túi đồ và bảo toàn tài nguyên',
    });
  }

  const chestInv = ctx.home?.listChestInventory?.() ?? {};
  const chestHasSupplies = Object.keys(chestInv).length > 0;
  if ((foodPoints < 20 || pickTier === 'none') && homePos && homeDist <= 48 && chestHasSupplies) {
    options.push({
      key: 'restock_from_home',
      category: 'home',
      macro: 'prepare_caving_kit',
      description: `Tiếp tế công cụ/thức ăn từ rương nhà cách ${homeDist}m.`,
      cost: `~${Math.max(6, Math.round(homeDist / 4))}s`,
      gain: 'bổ sung đồ sinh tồn thiết yếu',
    });
  }

  const filtered = ctx.actionLedger?.filterCandidates
    ? ctx.actionLedger.filterCandidates('option', options, { pos, dimension, now }).allowed
    : options;

  return filtered.slice(0, Math.max(1, Number(maxOptions) || 8));
}

export function formatExecutableOptionsBrief(options = [], limit = 4) {
  if (!Array.isArray(options) || options.length === 0) return '';
  return options
    .slice(0, limit)
    .map((o) => {
      if (o.macro) return `${o.macro}(macro)`;
      if (o.command) return o.command;
      return o.key;
    })
    .join(' | ');
}

export default buildExecutableOptions;
