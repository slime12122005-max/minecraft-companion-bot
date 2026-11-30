import pf from 'mineflayer-pathfinder';
const { goals } = pf;
import { Vec3 } from 'vec3';
import {
  FUEL_VALUES,
  SMELT_OUTPUT_TO_INPUT,
  planBatchCraftDependencies,
  planCraftDependencies,
  resolveCraftName,
  resolveSmeltInputs,
} from './crafting_recipes.js';

export { resolveCraftName, resolveSmeltInputs, planCraftDependencies, planBatchCraftDependencies };

const REPLACEABLE_NAMES = new Set([
  'air', 'cave_air', 'void_air',
  'short_grass', 'grass', 'tall_grass', 'fern', 'large_fern',
  'snow', 'dead_bush', 'leaf_litter', 'wildflowers', 'pink_petals',
]);
const INVALID_SUPPORT_NAMES = new Set([
  'air', 'cave_air', 'void_air',
  'water', 'flowing_water', 'lava', 'flowing_lava',
  'short_grass', 'grass', 'tall_grass', 'fern', 'large_fern',
  'snow', 'dead_bush', 'leaf_litter', 'wildflowers', 'pink_petals',
]);
const CLEARABLE_FOLIAGE_NAMES = new Set([
  'dandelion', 'poppy', 'short_grass', 'grass', 'tall_grass', 'fern', 'large_fern',
  'dead_bush', 'leaf_litter', 'wildflowers', 'pink_petals', 'snow', 'vine',
]);
const SLEEP = ms => new Promise(r => setTimeout(r, ms));

async function withTimeout(promise, ms, label = 'Timeout') {
  const target = Promise.resolve(promise);
  target.catch(() => {});
  if (!(ms > 0)) return await target;
  let timer = null;
  try {
    return await Promise.race([
      target,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error(label), { name: 'Timeout' })), ms);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function installCraftClickSyncGuard(bot) {
  if (!bot?._client || typeof bot.clickWindow !== 'function' || bot._craftClickGuardInstalled) {
    return;
  }
  bot._craftClickGuardInstalled = true;
  const origClickWindow = bot.clickWindow;
  bot.clickWindow = async function guardedClickWindow(slot, mouseButton, mode) {
    const win = bot.currentWindow || bot.inventory;
    const waitsSlot0 = !bot.supportFeature?.('transactionPacketExists') && win && (
      (win.type === 'minecraft:inventory' && slot >= 0 && slot <= 4) ||
      (win.type === 'minecraft:crafting' && slot >= 0 && slot <= 9)
    );
    if (!waitsSlot0) {
      return await origClickWindow.call(bot, slot, mouseButton, mode);
    }

    let settled = false;
    let syncTimer = null;
    let fallbackTimer = null;
    if (typeof bot._syncWindow === 'function') {
      syncTimer = setTimeout(() => {
        if (!settled) {
          bot._syncWindow(win).catch(() => {});
        }
      }, 85);
      syncTimer.unref?.();
    }
    fallbackTimer = setTimeout(() => {
      if (!settled && typeof win.emit === 'function') {
        const slot0 = win.slots?.[0] ?? null;
        win.emit('updateSlot:0', slot0, slot0);
      }
    }, 1200);
    fallbackTimer.unref?.();

    try {
      return await origClickWindow.call(bot, slot, mouseButton, mode);
    } finally {
      settled = true;
      if (syncTimer) clearTimeout(syncTimer);
      if (fallbackTimer) clearTimeout(fallbackTimer);
    }
  };
}

export class CraftManager {
  constructor(bot, config = {}, { log = () => {}, isPaused = null, isInterrupted = null, home = null } = {}) {
    this.bot = bot;
    this.config = config;
    this.log = log;
    this.isPaused = isPaused;
    this.isInterrupted = isInterrupted ?? (() => Boolean(this.isPaused?.()));
    this.home = home;
    this._needsInventoryReset = false;
    this._craftQueue = Promise.resolve();
    installCraftClickSyncGuard(bot);
  }

  _enqueueCraft(fn) {
    const run = this._craftQueue.then(fn, fn);
    this._craftQueue = run.catch(() => {});
    return run;
  }

  _prioritizeRecipes(recipes, craftsNeeded = 1) {
    if (!Array.isArray(recipes) || recipes.length <= 1) return recipes;
    const scored = recipes.map((recipe, index) => {
      const missing = (recipe.delta ?? []).filter(d => d.count < 0);
      let allReadyNow = 1;
      let feasibleCount = 0;
      let supplyScore = 0;

      for (const ing of missing) {
        const req = Math.abs(ing.count) * craftsNeeded;
        const haveDirect = this._countItem(ing.id);
        if (haveDirect < req) allReadyNow = 0;

        let craftableFromSub = 0;
        if (haveDirect < req && typeof this.bot.recipesAll === 'function') {
          const subRecipes = this.bot.recipesAll(ing.id, null, false) ?? [];
          for (const sub of subRecipes) {
            if (sub.requiresTable) continue;
            const subMissing = (sub.delta ?? []).filter(d => d.count < 0);
            if (subMissing.length === 0) continue;
            let maxBatches = Infinity;
            for (const subIng of subMissing) {
              if (subIng.id === ing.id) { maxBatches = 0; break; }
              const batches = Math.floor(this._countItem(subIng.id) / Math.abs(subIng.count));
              if (batches < maxBatches) maxBatches = batches;
            }
            if (Number.isFinite(maxBatches) && maxBatches > 0) {
              craftableFromSub += maxBatches * (sub.result?.count ?? 1);
            }
          }
        }

        const totalSupply = haveDirect + craftableFromSub;
        if (totalSupply >= req) {
          feasibleCount += 1;
          supplyScore += 1000 + Math.min(500, haveDirect * 10 + craftableFromSub);
        } else if (totalSupply > 0) {
          supplyScore += Math.min(200, totalSupply);
        }
      }

      const fullyFeasible = missing.length > 0 && feasibleCount === missing.length ? 1 : 0;
      return { recipe, index, allReadyNow, fullyFeasible, feasibleCount, supplyScore };
    });

    scored.sort((a, b) =>
      (b.allReadyNow - a.allReadyNow) ||
      (b.fullyFeasible - a.fullyFeasible) ||
      (b.feasibleCount - a.feasibleCount) ||
      (b.supplyScore - a.supplyScore) ||
      (a.index - b.index)
    );
    return scored.map(s => s.recipe);
  }

  _isFarFromHome(pos) {
    const homePos = this.home?.get?.();
    if (!homePos || !pos) return false;
    return Math.hypot(pos.x - homePos.x, pos.y - homePos.y, pos.z - homePos.z) > 24;
  }

  async _reclaimTemporaryTables(tempTables = []) {
    if (!Array.isArray(tempTables) || tempTables.length === 0) return;
    if (typeof this.bot.dig !== 'function') return;
    for (let i = tempTables.length - 1; i >= 0; i--) {
      const pos = tempTables[i];
      try {
        const block = this.bot.blockAt?.(pos);
        if (!block || block.name !== 'crafting_table') continue;
        if (this.bot.tool?.equipForBlock) {
          try { await this.bot.tool.equipForBlock(block); } catch {}
        }
        await this.bot.dig(block);
        this.log('🪓 Đã thu hồi bàn chế tạo tạm.');
      } catch {}
    }
  }

  _countItem(itemId) {
    if (typeof this.bot.inventory?.count === 'function') {
      return this.bot.inventory.count(itemId, null);
    }
    return (this.bot.inventory?.items?.() ?? [])
      .filter(i => i && i.type === itemId)
      .reduce((sum, i) => sum + (i.count ?? 0), 0);
  }

  async _moveNextTo(block, signal = null) {
    if (!this.bot.pathfinder?.goto || !this.bot.entity?.position || !block?.position) return;
    while (!signal?.aborted) {
      while (this.isPaused?.() && !signal?.aborted) {
        await SLEEP(200);
      }
      if (signal?.aborted) throw new Error('Đã hủy');
      if (this.bot.entity.position.distanceTo(block.position) <= 4) return;
      try {
        await this.bot.pathfinder.goto(new goals.GoalGetToBlock(block.position.x, block.position.y, block.position.z));
        return;
      } catch (err) {
        if (signal?.aborted) throw err;
        if ((err?.name === 'GoalChanged' || err?.name === 'PathStopped') && this.isInterrupted?.()) {
          continue;
        }
        throw err;
      }
    }
    if (signal?.aborted) throw new Error('Đã hủy');
  }

  _overlapsAnyEntity(targetPos) {
    const tx = Math.floor(targetPos.x);
    const ty = Math.floor(targetPos.y);
    const tz = Math.floor(targetPos.z);
    const checkEntityPos = (ep) => {
      if (!ep || !Number.isFinite(ep.x) || !Number.isFinite(ep.y) || !Number.isFinite(ep.z)) return false;
      const exMin = ep.x - 0.32;
      const exMax = ep.x + 0.32;
      const eyMin = ep.y;
      const eyMax = ep.y + 1.8;
      const ezMin = ep.z - 0.32;
      const ezMax = ep.z + 0.32;
      return exMax > tx && exMin < tx + 1 && eyMax > ty && eyMin < ty + 1 && ezMax > tz && ezMin < tz + 1;
    };
    if (checkEntityPos(this.bot.entity?.position)) return true;
    for (const e of Object.values(this.bot.entities ?? {})) {
      if (e && checkEntityPos(e.position)) return true;
    }
    return false;
  }

  _isValidUtilitySupport(below) {
    if (!below || below.type === 0 || below.boundingBox === 'empty') return false;
    const bName = below.name?.toLowerCase?.() ?? '';
    if (!bName || INVALID_SUPPORT_NAMES.has(bName) || bName.endsWith('_leaves')) return false;
    return true;
  }

  async _placeUtilityBlock(itemName) {
    const findItem = () => (this.bot.inventory?.items?.() ?? []).find(i => i?.name === itemName);
    if (!findItem() || !this.bot.entity?.position || typeof this.bot.blockAt !== 'function') return null;

    const base = this.bot.entity.position.floored ? this.bot.entity.position.floored() : new Vec3(
      Math.floor(this.bot.entity.position.x),
      Math.floor(this.bot.entity.position.y),
      Math.floor(this.bot.entity.position.z)
    );

    const offsets = [];
    const seen = new Set();
    const addOffset = (dx, dy, dz) => {
      const k = `${dx},${dy},${dz}`;
      if (seen.has(k)) return;
      seen.add(k);
      offsets.push([dx, dy, dz]);
    };
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [2, 0], [0, 2]]) {
      addOffset(dx, 0, dz);
    }
    const extraOffsets = [];
    for (const dy of [0, -1, 1]) {
      for (let dx = -3; dx <= 3; dx++) {
        for (let dz = -3; dz <= 3; dz++) {
          const d = Math.hypot(dx, dz);
          if (d < 1 || d > 3.2) continue;
          if (seen.has(`${dx},${dy},${dz}`)) continue;
          extraOffsets.push({ dx, dy, dz, d });
        }
      }
    }
    extraOffsets.sort((a, b) => (Math.abs(a.dy) - Math.abs(b.dy)) || (a.d - b.d));
    for (const o of extraOffsets) addOffset(o.dx, o.dy, o.dz);

    const tryPlaceAt = async (targetPos, below, clearFirst = false) => {
      const item = findItem();
      if (!item) return null;
      if (clearFirst && typeof this.bot.dig === 'function') {
        const curTarget = this.bot.blockAt(targetPos);
        if (curTarget && curTarget.type !== 0) {
          await withTimeout(this.bot.dig(curTarget), 4000).catch(() => {});
        }
      }
      const liveItem = findItem();
      if (!liveItem) return null;
      await this.bot.equip(liveItem, 'hand');
      const placePromise = typeof this.bot._placeBlockWithOptions === 'function'
        ? this.bot._placeBlockWithOptions(below, new Vec3(0, 1, 0), { forceLook: true, swingArm: 'right' })
        : this.bot.placeBlock(below, new Vec3(0, 1, 0));
      await withTimeout(placePromise, 2500);
      const placed = this.bot.blockAt(targetPos);
      if (this.bot._client && placed?.name !== itemName) {
        return null;
      }
      return placed;
    };

    for (const [dx, dy, dz] of offsets) {
      const targetPos = base.offset(dx, dy, dz);
      if (this._overlapsAnyEntity(targetPos)) continue;
      const belowPos = base.offset(dx, dy - 1, dz);
      const target = this.bot.blockAt(targetPos);
      const below = this.bot.blockAt(belowPos);
      const tName = target?.name?.toLowerCase?.() ?? '';
      const targetOk = target && REPLACEABLE_NAMES.has(tName);
      if (!targetOk || !this._isValidUtilitySupport(below)) continue;
      try {
        const placed = await tryPlaceAt(targetPos, below, false);
        if (placed) return placed;
      } catch {
        if (tName && tName !== 'air' && tName !== 'cave_air' && tName !== 'void_air' && typeof this.bot.dig === 'function') {
          try {
            const placed = await tryPlaceAt(targetPos, below, true);
            if (placed) return placed;
          } catch {}
        }
      }
    }

    if (typeof this.bot.dig === 'function') {
      for (const [dx, dy, dz] of offsets) {
        const targetPos = base.offset(dx, dy, dz);
        if (this._overlapsAnyEntity(targetPos)) continue;
        const belowPos = base.offset(dx, dy - 1, dz);
        const target = this.bot.blockAt(targetPos);
        const below = this.bot.blockAt(belowPos);
        const tName = target?.name?.toLowerCase?.() ?? '';
        const isFoliage = Boolean(tName && (tName.endsWith('_leaves') || CLEARABLE_FOLIAGE_NAMES.has(tName)));
        if (!isFoliage || !this._isValidUtilitySupport(below)) continue;
        try {
          const placed = await tryPlaceAt(targetPos, below, true);
          if (placed) return placed;
        } catch {}
      }
    }
    return null;
  }

  async _resetAndSyncInventory2x2(forceClose = false) {
    if (!this.bot?._client && !this.bot?._enforceCraftSync) return;
    if (this.bot.currentWindow && typeof this.bot.closeWindow === 'function') {
      await withTimeout(this.bot.closeWindow(this.bot.currentWindow), 1500).catch(() => {});
    }
    const inv = this.bot.inventory;
    const hasStrandedGrid = Boolean(inv && [1, 2, 3, 4].some(s => inv.slots?.[s] != null));
    const hasSelected = Boolean(inv?.selectedItem != null);
    if (forceClose || this._needsInventoryReset || hasStrandedGrid || hasSelected) {
      try { this.bot._client?.write?.('close_window', { windowId: 0 }); } catch {}
      if (typeof this.bot._syncWindow === 'function' && inv) {
        await withTimeout(this.bot._syncWindow(inv), 2000).catch(() => {});
      }
    }
    this._needsInventoryReset = false;
  }

  async _safeCraft(recipe, craftsNeeded, tableBlock, itemId, signal) {
    const isLive = Boolean(this.bot?._client || this.bot?._enforceCraftSync);
    if (!isLive) {
      await this.bot.craft(recipe, craftsNeeded, tableBlock ?? null);
      return true;
    }

    for (let attempt = 0; attempt < 2; attempt++) {
      if (signal?.aborted) throw new Error('Đã hủy');
      if (!tableBlock) {
        await this._resetAndSyncInventory2x2(attempt > 0);
      }
      const beforeCount = this._countItem(itemId);
      try {
        if (!tableBlock && craftsNeeded > 1) {
          for (let batchIdx = 0; batchIdx < craftsNeeded; batchIdx++) {
            if (signal?.aborted) throw new Error('Đã hủy');
            await withTimeout(
              this.bot.craft(recipe, 1, null),
              6000,
              'Craft timeout'
            );
            try { this.bot._client?.write?.('close_window', { windowId: 0 }); } catch {}
            if (typeof this.bot._syncWindow === 'function' && this.bot.inventory) {
              await withTimeout(this.bot._syncWindow(this.bot.inventory), 2000).catch(() => {});
            }
          }
        } else {
          await withTimeout(
            this.bot.craft(recipe, craftsNeeded, tableBlock ?? null),
            Math.max(8000, craftsNeeded * 3000),
            'Craft timeout'
          );
          if (!tableBlock) {
            try { this.bot._client?.write?.('close_window', { windowId: 0 }); } catch {}
          }
          if (typeof this.bot._syncWindow === 'function' && this.bot.inventory) {
            await withTimeout(this.bot._syncWindow(this.bot.inventory), 2000).catch(() => {});
          }
        }
      } catch (err) {
        if (signal?.aborted) throw new Error('Đã hủy');
        this._needsInventoryReset = true;
        if (attempt === 0) continue;
        throw err;
      }
      const afterCount = this._countItem(itemId);
      if (afterCount > beforeCount) {
        return true;
      }
      this._needsInventoryReset = true;
    }
    return false;
  }

  async _ensureCraftingTable(signal, tempTables = null) {
    const tableDef = this.bot.registry?.blocksByName?.crafting_table;
    if (tableDef && typeof this.bot.findBlock === 'function') {
      const existing = this.bot.findBlock({ matching: tableDef.id, maxDistance: 16 });
      if (existing) {
        await this._moveNextTo(existing, signal);
        return existing;
      }
    }

    const tableItemDef = this.bot.registry?.itemsByName?.crafting_table;
    if (tableItemDef && this._countItem(tableItemDef.id) === 0) {
      const crafted = await this._craftRecursive(tableItemDef.id, 1, 1, signal, false, tempTables);
      if (!crafted) return null;
    }

    const placed = await this._placeUtilityBlock('crafting_table');
    if (placed) {
      if (Array.isArray(tempTables) && placed.position && this._isFarFromHome(placed.position)) {
        tempTables.push(placed.position);
      }
      return placed;
    }

    if (tableDef && typeof this.bot.findBlock === 'function') {
      return this.bot.findBlock({ matching: tableDef.id, maxDistance: 16 });
    }
    return null;
  }

  async _trySmeltMissingIngredient(ingId, reqTotal, signal) {
    if (typeof this.bot.openFurnace !== 'function') return false;
    const ingName = this.bot.registry?.items?.[ingId]?.name?.toLowerCase?.();
    const smeltRule = ingName ? SMELT_OUTPUT_TO_INPUT[ingName] : null;
    if (!smeltRule) return false;

    const neededToSmelt = Math.max(1, reqTotal - this._countItem(ingId));
    const items = this.bot.inventory?.items?.() ?? [];
    const hasRawInput = items.some(i => smeltRule.inputs.includes(i?.name?.toLowerCase?.()) && (i.count ?? 0) > 0);
    const fuelChoice = this._selectFuel(items, neededToSmelt);
    if (!hasRawInput || !fuelChoice || fuelChoice.insufficient) return false;

    try {
      await this.smeltItem(smeltRule.smeltTarget, neededToSmelt, signal);
    } catch {
      return false;
    }
    return this._countItem(ingId) >= reqTotal;
  }

  async _craftRecursive(itemId, count, depth, signal, allowTable = true, tempTables = null) {
    if (signal?.aborted) throw new Error('Đã hủy');
    if (depth > 4) return false;

    const already = this._countItem(itemId);
    const need = Math.max(1, count);
    if (already >= need && depth > 0) return true;

    const rawRecipes = this.bot.recipesAll?.(itemId, null, allowTable) ?? [];
    if (rawRecipes.length === 0) return false;
    const perCraftEst = rawRecipes[0]?.result?.count ?? 1;
    const estCrafts = Math.max(1, Math.ceil((depth === 0 ? need : (need - already)) / perCraftEst));
    const recipes = this._prioritizeRecipes(rawRecipes, estCrafts);

    for (const recipe of recipes) {
      if (signal?.aborted) throw new Error('Đã hủy');
      if (recipe.requiresTable && !allowTable) continue;
      const perCraft = recipe.result?.count ?? 1;
      const craftsNeeded = Math.ceil((depth === 0 ? need : (need - already)) / perCraft);
      if (craftsNeeded <= 0) return true;

      const missing = (recipe.delta ?? []).filter(d => d.count < 0);
      let ok = true;
      for (let pass = 0; pass < 3; pass++) {
        let allSatisfied = true;
        for (const ing of missing) {
          const reqTotal = Math.abs(ing.count) * craftsNeeded;
          if (this._countItem(ing.id) < reqTotal) {
            allSatisfied = false;
            if (ing.id === itemId) { ok = false; break; }
            let made = await this._craftRecursive(ing.id, reqTotal, depth + 1, signal, allowTable, tempTables);
            if (!made) {
              made = await this._trySmeltMissingIngredient(ing.id, reqTotal, signal);
            }
            if (!made) { ok = false; break; }
          }
        }
        if (!ok || allSatisfied) break;
      }
      if (!ok || missing.some(ing => this._countItem(ing.id) < Math.abs(ing.count) * craftsNeeded)) continue;

      let tableBlock = null;
      if (recipe.requiresTable) {
        tableBlock = await this._ensureCraftingTable(signal, tempTables);
        if (!tableBlock) continue;
        let topUpOk = true;
        for (const ing of missing) {
          const reqTotal = Math.abs(ing.count) * craftsNeeded;
          if (this._countItem(ing.id) < reqTotal) {
            if (ing.id === itemId) { topUpOk = false; break; }
            let made = await this._craftRecursive(ing.id, reqTotal, depth + 1, signal, allowTable, tempTables);
            if (!made) {
              made = await this._trySmeltMissingIngredient(ing.id, reqTotal, signal);
            }
            if (!made || this._countItem(ing.id) < reqTotal) { topUpOk = false; break; }
          }
        }
        if (!topUpOk || missing.some(ing => this._countItem(ing.id) < Math.abs(ing.count) * craftsNeeded)) continue;
      }

      const readyRecipes = this.bot.recipesFor?.(itemId, null, craftsNeeded * perCraft, tableBlock ?? null) ?? [recipe];
      const chosen = readyRecipes.find(r => r === recipe) ?? readyRecipes[0] ?? recipe;
      const craftedOk = await this._safeCraft(chosen, craftsNeeded, tableBlock ?? null, itemId, signal);
      if (!craftedOk) continue;
      this.log(`🔨 Đã chế tạo x${craftsNeeded * perCraft} (itemId=${itemId})`);
      return true;
    }

    return false;
  }

  async craftItem(targetText, count = 1, signal = null) {
    return await this._enqueueCraft(async () => {
      if (this.bot?._client || this.bot?._enforceCraftSync) {
        this._needsInventoryReset = true;
        await this._resetAndSyncInventory2x2(true);
      }
      const itemName = resolveCraftName(targetText, this.bot.registry, this.bot.inventory?.items?.() ?? []);
      const itemDef = this.bot.registry?.itemsByName?.[itemName];
      if (!itemDef) {
        throw new Error(`Không tìm thấy vật phẩm "${targetText}" để chế tạo.`);
      }
      if (typeof this.bot.craft !== 'function') {
        throw new Error('Bot chưa hỗ trợ bot.craft.');
      }

      const tempTables = [];
      try {
        const ok = await this._craftRecursive(itemDef.id, count, 0, signal, true, tempTables);
        if (!ok) {
          throw new Error(`Thiếu nguyên liệu để chế tạo ${count} ${itemName}.`);
        }
        return { name: itemName, count };
      } finally {
        if (tempTables.length > 0 && !signal?.aborted) {
          await this._reclaimTemporaryTables(tempTables);
        }
      }
    });
  }

  _selectFuel(items, desiredCount) {
    const valid = [];
    let sawAnyFuel = false;
    for (const rule of FUEL_VALUES) {
      for (const item of items) {
        const name = item?.name?.toLowerCase?.() ?? '';
        if (!name || !rule.match(name)) continue;
        sawAnyFuel = true;
        const maxItems = Math.floor((item.count ?? 0) * rule.per);
        if (maxItems >= 1) {
          valid.push({ item, per: rule.per, maxItems });
        }
      }
    }
    if (valid.length === 0) {
      return sawAnyFuel ? { insufficient: true } : null;
    }
    const sufficient = valid.find(v => v.maxItems >= desiredCount);
    if (sufficient) return sufficient;
    return valid.reduce((best, cur) => (cur.maxItems > best.maxItems ? cur : best), valid[0]);
  }

  async _findOrPlaceFurnace(signal = null) {
    const blocks = this.bot.registry?.blocksByName ?? {};
    const furnaceIds = ['furnace', 'blast_furnace', 'smoker'].map(n => blocks[n]?.id).filter(Boolean);
    if (furnaceIds.length > 0 && typeof this.bot.findBlock === 'function') {
      const existing = this.bot.findBlock({ matching: furnaceIds, maxDistance: 16 });
      if (existing) {
        await this._moveNextTo(existing, signal);
        return existing;
      }
    }
    const hasFurnaceItem = (this.bot.inventory?.items?.() ?? []).some(i => i?.name === 'furnace');
    if (!hasFurnaceItem && this.bot.registry?.itemsByName?.furnace && typeof this.bot.craft === 'function') {
      await this.craftItem('lò nung', 1, signal).catch(() => {});
    }
    return this._placeUtilityBlock('furnace');
  }

  async smeltItem(targetText, count = 1, signal = null, { pollMs = 500, timeoutMs = null } = {}) {
    const candidates = resolveSmeltInputs(targetText);
    const items = this.bot.inventory?.items?.() ?? [];
    const input = items.find(i => candidates.includes(i?.name?.toLowerCase()));
    if (!input) {
      throw new Error(`Không có nguyên liệu "${targetText}" để nung trong túi.`);
    }

    const desired = Math.min(count, input.count);
    const initialFuelChoice = this._selectFuel(items, desired);
    if (!initialFuelChoice) {
      throw new Error('Không có nhiên liệu (than, gỗ, ván) để nung.');
    }
    if (initialFuelChoice.insufficient) {
      throw new Error('Nhiên liệu không đủ để nung ít nhất 1 món.');
    }

    const furnaceBlock = await this._findOrPlaceFurnace(signal);
    if (!furnaceBlock || typeof this.bot.openFurnace !== 'function') {
      throw new Error('Không có lò nung gần đây và thiếu 8 đá cuội để làm lò.');
    }

    const latestItems = this.bot.inventory?.items?.() ?? items;
    const latestInput = latestItems.find(i => candidates.includes(i?.name?.toLowerCase())) ?? input;
    const currentInputCount = latestInput?.count ?? 0;
    const fuelChoice = this._selectFuel(latestItems, Math.min(count, currentInputCount)) ?? initialFuelChoice;
    if (fuelChoice.insufficient) {
      throw new Error('Nhiên liệu không đủ để nung ít nhất 1 món.');
    }

    const toSmelt = Math.min(count, currentInputCount, fuelChoice.maxItems);
    if (toSmelt < 1) {
      throw new Error(`Không đủ nguyên liệu hoặc nhiên liệu để nung "${targetText}".`);
    }
    const fuelNeeded = Math.min(fuelChoice.item.count, Math.max(1, Math.ceil(toSmelt / fuelChoice.per)));
    const effectiveTimeoutMs = timeoutMs ?? (toSmelt * 10000 + 15000);
    const furnace = await this.bot.openFurnace(furnaceBlock);

    try {
      await furnace.putFuel(fuelChoice.item.type, fuelChoice.item.metadata ?? null, fuelNeeded);
      await furnace.putInput(latestInput.type, latestInput.metadata ?? null, toSmelt);

      let outputCount = 0;
      let outputName = null;
      const deadline = Date.now() + effectiveTimeoutMs;

      while (outputCount < toSmelt && Date.now() < deadline) {
        if (signal?.aborted) throw new Error('Đã hủy');
        const out = furnace.outputItem?.();
        if (out && out.count > 0) {
          outputName = out.name ?? outputName;
          const got = out.count;
          await furnace.takeOutput();
          outputCount += got;
          if (outputCount >= toSmelt) break;
        }
        await SLEEP(pollMs);
      }

      this.log(`🔥 Đã nung xong ${outputCount}/${toSmelt} ${outputName ?? targetText}`);
      return { name: outputName ?? latestInput.name, count: outputCount, requested: toSmelt };
    } finally {
      try { furnace.close?.(); } catch {}
    }
  }

  async craftBatch(requests = [], signal = null) {
    const items = this.bot.inventory?.items?.() ?? [];
    const plan = planBatchCraftDependencies(requests, items);
    const results = [];
    for (const req of plan.targets) {
      if (signal?.aborted) throw new Error('Đã hủy');
      const res = await this.craftItem(req.item, req.count, signal);
      results.push(res);
    }
    return { ok: true, plan, crafted: results };
  }
}

export default CraftManager;
