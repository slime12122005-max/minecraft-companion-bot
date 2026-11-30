import { resolveCraftName } from './crafting_recipes.js';

const SLEEP = (ms) => new Promise((r) => setTimeout(r, ms));
const GOLD_ARMOR_NAMES = new Set(['golden_helmet', 'golden_chestplate', 'golden_leggings', 'golden_boots']);
const BARTER_KEEP_ITEMS = new Set([
  'ender_pearl',
  'obsidian',
  'fire_charge',
  'string',
  'quartz',
  'soul_sand',
  'spectral_arrow',
  'potion',
  'splash_potion',
  'enchanted_book',
  'iron_nugget',
]);

export const BREED_FOODS = Object.freeze({
  cow: ['wheat'],
  mooshroom: ['wheat'],
  sheep: ['wheat'],
  pig: ['carrot', 'potato', 'beetroot'],
  chicken: ['wheat_seeds', 'beetroot_seeds', 'melon_seeds', 'pumpkin_seeds'],
});

const SPECIES_ALIASES = {
  bo: 'cow',
  cow: 'cow',
  cuu: 'sheep',
  sheep: 'sheep',
  ga: 'chicken',
  chicken: 'chicken',
  heo: 'pig',
  lon: 'pig',
  pig: 'pig',
  nam: 'mooshroom',
  mooshroom: 'mooshroom',
};

const ENCHANT_ORDER = [
  /^(iron|diamond|netherite)_sword$/,
  /^bow$/,
  /^(iron|diamond|netherite)_chestplate$/,
  /^(iron|diamond|netherite)_leggings$/,
  /^(iron|diamond|netherite)_helmet$/,
  /^(iron|diamond|netherite)_boots$/,
  /^(iron|diamond|netherite)_pickaxe$/,
];
const ARMOR_SLOT_TO_DEST = { 5: 'head', 6: 'torso', 7: 'legs', 8: 'feet' };

function countInv(bot, names) {
  const set = new Set(Array.isArray(names) ? names : [names]);
  return (bot?.inventory?.items?.() ?? []).reduce(
    (s, i) => (set.has(String(i?.name ?? '').toLowerCase()) ? s + (i.count ?? 1) : s),
    0
  );
}

function isEntityBaby(bot, e) {
  const keys = bot?.registry?.entitiesByName?.[e?.name]?.metadataKeys;
  const idx = Array.isArray(keys) ? keys.indexOf('baby') : -1;
  if (idx >= 0 && e?.metadata?.[idx] === true) return true;
  return Boolean(e?.isBaby || e?.metadata?.[16] === true);
}

export function normalizeBreedSpecies(raw = '') {
  const key = String(raw ?? '').trim().toLowerCase();
  if (!key) return null;
  return SPECIES_ALIASES[key] ?? (BREED_FOODS[key] ? key : null);
}

export async function breedNearbyAnimals(bot, speciesInput = '', {
  maxDistance = 20,
  cooldownMs = 300_000,
  stateMap = null,
  gotoFn = null,
  signal = null,
  feedDelayMs = 350,
  now = Date.now(),
  log = () => {},
} = {}) {
  const pos = bot?.entity?.position;
  if (!pos) return { ok: false, reason: 'NO_BOT_POS' };
  const map = stateMap ?? (bot._breedCooldowns ??= new Map());

  const requested = normalizeBreedSpecies(speciesInput);
  const candidates = requested ? [requested] : Object.keys(BREED_FOODS);

  for (const species of candidates) {
    const foods = BREED_FOODS[species];
    if (!foods) continue;
    const prevAt = map.get(species) ?? 0;
    if (now - prevAt < cooldownMs) continue;
    if (countInv(bot, foods) < 2) continue;

    const pair = Object.values(bot.entities ?? {})
      .filter((e) => {
        if (!e?.position || e.isValid === false) return false;
        if (String(e.name ?? '').toLowerCase() !== species) return false;
        if (isEntityBaby(bot, e)) return false;
        return Math.hypot(e.position.x - pos.x, e.position.y - pos.y, e.position.z - pos.z) <= maxDistance;
      })
      .sort((a, b) =>
        Math.hypot(a.position.x - pos.x, a.position.z - pos.z) -
        Math.hypot(b.position.x - pos.x, b.position.z - pos.z)
      )
      .slice(0, 2);

    if (pair.length < 2) continue;

    let fed = 0;
    for (const animal of pair) {
      if (signal?.aborted) throw new Error('Đã hủy');
      const d = Math.hypot(animal.position.x - bot.entity.position.x, animal.position.z - bot.entity.position.z);
      if (d > 3.2 && typeof gotoFn === 'function') {
        await gotoFn(animal.position, signal);
      }
      const foodItem = (bot.inventory?.items?.() ?? []).find((i) => foods.includes(String(i?.name ?? '').toLowerCase()));
      if (!foodItem) break;
      if (typeof bot.equip === 'function') {
        try { await bot.equip(foodItem, 'hand'); } catch {}
      }
      if (typeof bot.lookAt === 'function') {
        try { await bot.lookAt(animal.position.offset ? animal.position.offset(0, 0.5, 0) : animal.position, true); } catch {}
      }
      if (typeof bot.useOn === 'function') bot.useOn(animal);
      else if (typeof bot.activateEntity === 'function') bot.activateEntity(animal);
      fed += 1;
      await SLEEP(feedDelayMs);
    }

    if (fed === 2) {
      map.set(species, now);
      log(`🐄 Đã cho 2 con ${species} ăn để nhân giống!`);
      return { ok: true, species, fed };
    }
  }

  return { ok: false, reason: requested ? 'BREED_PRECONDITION_UNMET' : 'NO_BREEDABLE_PAIR' };
}

function isWearingGoldArmor(bot) {
  const slots = bot?.inventory?.slots ?? [];
  return [5, 6, 7, 8].some((s) => GOLD_ARMOR_NAMES.has(String(slots[s]?.name ?? '').toLowerCase()));
}

export async function barterWithPiglins(bot, {
  maxIngots = 4,
  maxDistance = 24,
  crafting = null,
  gotoFn = null,
  signal = null,
  admireWaitMs = 6000,
  log = () => {},
} = {}) {
  const dim = String(bot?.game?.dimension ?? '').toLowerCase();
  if (!dim.includes('nether')) {
    return { ok: false, reason: 'NOT_IN_NETHER' };
  }

  if (!isWearingGoldArmor(bot)) {
    let piece = (bot.inventory?.items?.() ?? []).find((i) => GOLD_ARMOR_NAMES.has(String(i?.name ?? '').toLowerCase()));
    if (!piece && crafting?.craftItem && countInv(bot, 'gold_ingot') >= 5) {
      await crafting.craftItem('golden_boots', 1, signal).catch(() => {});
      piece = (bot.inventory?.items?.() ?? []).find((i) => GOLD_ARMOR_NAMES.has(String(i?.name ?? '').toLowerCase()));
    }
    if (!piece) {
      return { ok: false, reason: 'NEED_GOLD_ARMOR' };
    }
    const slotDest = {
      golden_helmet: 'head',
      golden_chestplate: 'torso',
      golden_leggings: 'legs',
      golden_boots: 'feet',
    }[String(piece.name).toLowerCase()];
    if (typeof bot.equip === 'function' && slotDest) {
      try { await bot.equip(piece, slotDest); } catch {}
    }
    if (!isWearingGoldArmor(bot)) {
      return { ok: false, reason: 'NEED_GOLD_ARMOR' };
    }
  }

  const ingotsAvail = countInv(bot, 'gold_ingot');
  if (ingotsAvail <= 0) return { ok: false, reason: 'NO_GOLD_INGOTS' };

  const pos = bot.entity?.position;
  if (!pos) return { ok: false, reason: 'NO_BOT_POS' };
  const piglin = Object.values(bot.entities ?? {})
    .filter((e) => {
      if (!e?.position || e.isValid === false) return false;
      if (String(e.name ?? '').toLowerCase() !== 'piglin') return false;
      if (isEntityBaby(bot, e)) return false;
      return Math.hypot(e.position.x - pos.x, e.position.y - pos.y, e.position.z - pos.z) <= maxDistance;
    })
    .sort((a, b) =>
      Math.hypot(a.position.x - pos.x, a.position.z - pos.z) -
      Math.hypot(b.position.x - pos.x, b.position.z - pos.z)
    )[0];

  if (!piglin) return { ok: false, reason: 'NO_PIGLIN' };

  const d = Math.hypot(piglin.position.x - pos.x, piglin.position.z - pos.z);
  if (d > 4.5 && typeof gotoFn === 'function') {
    await gotoFn(piglin.position, signal);
  }

  const goldStack = (bot.inventory?.items?.() ?? []).find((i) => String(i?.name ?? '').toLowerCase() === 'gold_ingot');
  if (!goldStack || typeof bot.toss !== 'function') {
    return { ok: false, reason: 'CANNOT_TOSS_GOLD' };
  }

  const throwCount = Math.min(Math.max(1, Number(maxIngots) || 1), goldStack.count ?? 1);
  if (typeof bot.lookAt === 'function') {
    try { await bot.lookAt(piglin.position.offset ? piglin.position.offset(0, 1.0, 0) : piglin.position, true); } catch {}
  }
  await bot.toss(goldStack.type, goldStack.metadata ?? null, throwCount);
  await SLEEP(admireWaitMs);

  let pickedDrops = 0;
  for (const e of Object.values(bot.entities ?? {})) {
    if (!e?.position || (e.name !== 'item' && e.displayName !== 'Item')) continue;
    const dropName = String(e.getDroppedItem?.()?.name ?? '').toLowerCase();
    if (dropName && !BARTER_KEEP_ITEMS.has(dropName)) continue;
    if (Math.hypot(e.position.x - piglin.position.x, e.position.z - piglin.position.z) <= 6) {
      if (typeof gotoFn === 'function') {
        try {
          await gotoFn(e.position, signal);
          pickedDrops += 1;
        } catch {}
      }
    }
  }

  log(`🪙 Đã ném ${throwCount} vàng đổi đồ với Piglin!`);
  return { ok: true, goldThrown: throwCount, pickedDrops };
}

const OPEN_VILLAGER_FAILS = new WeakSet();
const VILLAGER_LIST_EVENTS = ['trade_list', 'minecraft:trader_list', 'MC|TrList'];
let unhandledVillagerGuardInstalled = false;

export async function safeOpenVillager(bot, villager) {
  if (!bot || typeof bot.openVillager !== 'function') {
    throw new Error('Bot không hỗ trợ mở giao diện dân làng.');
  }
  if (!unhandledVillagerGuardInstalled) {
    unhandledVillagerGuardInstalled = true;
    process.on('unhandledRejection', (reason) => {
      if (reason && typeof reason === 'object' && OPEN_VILLAGER_FAILS.has(reason)) {
        return;
      }
    });
  }
  const client = bot._client;
  const before = client?.listeners
    ? VILLAGER_LIST_EVENTS.map((ev) => new Set(client.listeners(ev)))
    : null;
  try {
    return await bot.openVillager(villager);
  } catch (err) {
    if (err && typeof err === 'object') OPEN_VILLAGER_FAILS.add(err);
    if (before) {
      VILLAGER_LIST_EVENTS.forEach((ev, idx) => {
        for (const fn of client.listeners(ev)) {
          if (!before[idx].has(fn)) client.removeListener(ev, fn);
        }
      });
    }
    throw err;
  }
}

const SELL_RESERVE = { rotten_flesh: 0, coal: 24, stick: 16, wheat: 12, paper: 4, iron_ingot: 12 };
const DESIRED_BUY = new Set(['ender_pearl', 'arrow', 'diamond_sword', 'diamond_pickaxe', 'diamond_chestplate', 'diamond_helmet', 'golden_carrot', 'bread']);

export async function tradeWithNearbyVillager(bot, {
  wantItem = null,
  maxDistance = 24,
  gotoFn = null,
  signal = null,
  log = () => {},
} = {}) {
  const pos = bot?.entity?.position;
  if (!pos) return { ok: false, reason: 'NO_BOT_POS' };
  const resolvedWant = wantItem ? (resolveCraftName(wantItem, bot?.registry) ?? String(wantItem).toLowerCase()) : null;

  const villagers = Object.values(bot.entities ?? {})
    .filter((e) => {
      if (!e?.position || e.isValid === false) return false;
      if (String(e.name ?? '').toLowerCase() !== 'villager') return false;
      if (isEntityBaby(bot, e)) return false;
      return Math.hypot(e.position.x - pos.x, e.position.y - pos.y, e.position.z - pos.z) <= maxDistance;
    })
    .sort((a, b) =>
      Math.hypot(a.position.x - pos.x, a.position.z - pos.z) -
      Math.hypot(b.position.x - pos.x, b.position.z - pos.z)
    );

  if (villagers.length === 0) return { ok: false, reason: 'NO_VILLAGER' };

  for (const v of villagers) {
    if (signal?.aborted) throw new Error('Đã hủy');
    if (Math.hypot(v.position.x - bot.entity.position.x, v.position.z - bot.entity.position.z) > 3.2 && typeof gotoFn === 'function') {
      await gotoFn(v.position, signal);
    }

    let win = null;
    try {
      win = await safeOpenVillager(bot, v);
      const trades = win?.trades ?? [];
      let chosenIdx = -1;
      let chosenKind = null;
      let chosenOutput = null;

      for (let i = 0; i < trades.length; i++) {
        const t = trades[i];
        if (!t || t.tradeDisabled || (t.maximumNbTradeUses != null && t.nbTradeUses >= t.maximumNbTradeUses)) continue;
        const in1 = t.inputItem1;
        const in2 = t.hasItem2 ? t.inputItem2 : null;
        const out = t.outputItem;
        if (!in1?.name || !out?.name) continue;
        const in1Need = Number(t.realPrice ?? in1.count ?? 1);
        const canAfford = countInv(bot, in1.name) >= in1Need && (!in2?.name || countInv(bot, in2.name) >= Number(in2.count ?? 1));
        if (!canAfford) continue;

        const outName = String(out.name).toLowerCase();
        const inName = String(in1.name).toLowerCase();
        if (resolvedWant && outName === resolvedWant) {
          chosenIdx = i;
          chosenKind = 'buy';
          chosenOutput = `${out.count ?? 1} ${outName}`;
          break;
        }
        if (!resolvedWant && inName === 'emerald' && DESIRED_BUY.has(outName)) {
          chosenIdx = i;
          chosenKind = 'buy';
          chosenOutput = `${out.count ?? 1} ${outName}`;
          break;
        }
        if (outName === 'emerald' && inName in SELL_RESERVE && countInv(bot, inName) - SELL_RESERVE[inName] >= in1Need && !in2) {
          if (chosenIdx < 0) {
            chosenIdx = i;
            chosenKind = 'sell';
            chosenOutput = `${out.count ?? 1} emerald`;
          }
        }
      }

      if (chosenIdx >= 0 && typeof bot.trade === 'function') {
        await bot.trade(win, chosenIdx, 1);
        log(`🧑‍🌾 Đã giao dịch với dân làng (${chosenKind}: nhận ${chosenOutput}).`);
        return { ok: true, kind: chosenKind, output: chosenOutput };
      }
    } catch {
      continue;
    } finally {
      try { win?.close?.(); } catch {}
    }
  }

  return { ok: false, reason: 'NO_FEASIBLE_TRADE' };
}

function isItemEnchanted(item) {
  if (!item) return false;
  if (Array.isArray(item.enchants) && item.enchants.length > 0) return true;
  if (typeof item.componentMap?.get === 'function') {
    const c = item.componentMap.get('enchantments');
    if (c && ((c.data?.enchantments?.length ?? 0) > 0 || (c.enchantments?.length ?? 0) > 0)) return true;
  }
  return Boolean(item.nbt?.value?.Enchantments?.value?.value?.length);
}

export async function enchantEquippedOrCarried(bot, {
  minLevel = 5,
  maxDistance = 16,
  gotoFn = null,
  signal = null,
  log = () => {},
} = {}) {
  const xpLevel = Number(bot?.experience?.level ?? 0);
  if (xpLevel < minLevel) return { ok: false, reason: 'LOW_XP_LEVEL', level: xpLevel };
  if (countInv(bot, 'lapis_lazuli') < 1) return { ok: false, reason: 'NO_LAPIS' };

  const tableId = bot.registry?.blocksByName?.enchanting_table?.id;
  const tablePos = typeof bot.findBlocks === 'function' && tableId != null
    ? (bot.findBlocks({ matching: [tableId], maxDistance, count: 1 }) ?? [])[0] ?? null
    : null;
  if (!tablePos) return { ok: false, reason: 'NO_ENCHANTING_TABLE' };
  const tableBlock = bot.blockAt?.(tablePos);
  if (!tableBlock || typeof bot.openEnchantmentTable !== 'function') {
    return { ok: false, reason: 'ENCHANT_UNAVAILABLE' };
  }

  const worn = [5, 6, 7, 8]
    .map((s) => (bot.inventory?.slots?.[s] ? { item: bot.inventory.slots[s], wornDest: ARMOR_SLOT_TO_DEST[s] } : null))
    .filter(Boolean);
  const pool = [...(bot.inventory?.items?.() ?? []).map((item) => ({ item, wornDest: null })), ...worn]
    .filter((entry) => entry.item?.name && !isItemEnchanted(entry.item));

  let candidate = null;
  for (const re of ENCHANT_ORDER) {
    candidate = pool.find((entry) => re.test(String(entry.item.name).toLowerCase())) ?? null;
    if (candidate) break;
  }
  if (!candidate) return { ok: false, reason: 'NO_ENCHANTABLE_ITEM' };

  if (signal?.aborted) throw new Error('Đã hủy');
  if (
    bot.entity?.position &&
    Math.hypot(tablePos.x - bot.entity.position.x, tablePos.z - bot.entity.position.z) > 3.2 &&
    typeof gotoFn === 'function'
  ) {
    await gotoFn(tablePos, signal);
  }

  if (candidate.wornDest && typeof bot.unequip === 'function') {
    await bot.unequip(candidate.wornDest);
    await SLEEP(150);
  }

  const tableWin = await bot.openEnchantmentTable(tableBlock);
  let chosen = -1;
  try {
    const winItems = tableWin.items?.() ?? bot.inventory?.items?.() ?? [];
    const targetItem = winItems.find((i) => String(i?.name ?? '').toLowerCase() === String(candidate.item.name).toLowerCase() && !isItemEnchanted(i));
    const lapis = winItems.find((i) => String(i?.name ?? '').toLowerCase() === 'lapis_lazuli');
    if (!targetItem || !lapis) return { ok: false, reason: 'ITEM_MISSING_IN_WINDOW' };

    await tableWin.putTargetItem(targetItem);
    await tableWin.putLapis(lapis);

    const deadline = Date.now() + 2000;
    while (Date.now() < deadline && !tableWin.enchantments?.some((o) => (o?.level ?? -1) > 0)) {
      if (signal?.aborted) throw new Error('Đã hủy');
      await SLEEP(50);
    }
    const offers = tableWin.enchantments ?? [];
    offers.forEach((offer, idx) => {
      if (offer && offer.level > 0 && offer.level <= xpLevel && (lapis.count ?? 1) >= idx + 1) {
        chosen = idx;
      }
    });
    if (chosen >= 0) {
      await tableWin.enchant(chosen);
    }
    await tableWin.takeTargetItem();
  } finally {
    try { if (tableWin.slots?.[1] && typeof bot.putAway === 'function') await bot.putAway(1); } catch {}
    try { await bot._syncWindow?.(tableWin); } catch {}
    try { tableWin.close?.(); } catch {}
    try { await bot._syncWindow?.(bot.inventory); } catch {}
  }

  if (candidate.wornDest && typeof bot.equip === 'function') {
    const reEquip = (bot.inventory?.items?.() ?? []).find((i) => i?.name === candidate.item.name);
    if (reEquip) await bot.equip(reEquip, candidate.wornDest).catch(() => {});
  }

  if (chosen < 0) return { ok: false, reason: 'NO_AFFORDABLE_OFFER' };
  log(`✨ Đã phù phép ${candidate.item.name} ở mức #${chosen + 1}!`);
  return { ok: true, item: candidate.item.name, tierIndex: chosen };
}
