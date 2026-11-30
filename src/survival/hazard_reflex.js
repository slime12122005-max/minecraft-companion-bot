import pf from 'mineflayer-pathfinder';
const { goals } = pf;
import { Vec3 } from 'vec3';
import { raceTimeout } from './constants.js';
import { markOwnPlacedBlock } from '../world_awareness.js';

const FALLING_SUFFOCATION_BLOCKS = new Set(['sand', 'red_sand', 'gravel']);
const SHOVEL_PREFERRED_BLOCKS = new Set(['sand', 'red_sand', 'gravel', 'dirt']);
export const CONTACT_HAZARD_BLOCKS = new Set([
  'sweet_berry_bush',
  'powder_snow',
  'cactus',
  'wither_rose',
  'campfire',
  'soul_campfire',
]);
export const FLOOR_BURN_BLOCKS = new Set(['magma_block', 'campfire', 'soul_campfire']);
const NON_SUFFOCATING_KEYWORDS = [
  'air', 'water', 'lava', 'glass', 'leaves', 'ice', 'slime_block', 'honey_block',
  'piston', 'fence', 'door', 'trapdoor', 'slab', 'stairs', 'wall', 'pane', 'bars',
  'spawner', 'beacon', 'tnt', 'bed', 'web', 'vine', 'carpet', 'torch', 'sign',
  'banner', 'chest', 'lantern', 'chain', 'ladder', 'scaffolding', 'flower',
  'grass', 'fern', 'sapling', 'wheat', 'carrot', 'potato', 'beetroot', 'rail',
  'button', 'lever', 'pressure_plate', 'redstone',
];

export function isSuffocatingBlock(block) {
  if (!block || !block.name || block.diggable === false) return false;
  const name = String(block.name).toLowerCase();
  if (FALLING_SUFFOCATION_BLOCKS.has(name) || name.endsWith('_concrete_powder')) {
    return true;
  }
  if (block.boundingBox !== 'block') return false;
  return !NON_SUFFOCATING_KEYWORDS.some(k => name.includes(k));
}

async function runHazardHandAction(ctx, fn) {
  ctx.hazardBusy = true;
  try {
    return await fn();
  } finally {
    ctx.hazardBusy = false;
  }
}

export function isOnFire(bot) {
  const flag = bot.entity?.metadata?.[0];
  return typeof flag === 'number' && (flag & 0x01) !== 0;
}

export function isInLava(bot) {
  if (bot.entity?.isInLava) return true;
  const pos = bot.entity?.position;
  if (!pos || typeof bot.blockAt !== 'function') return false;
  const feet = bot.blockAt(pos);
  return !!feet?.name?.toLowerCase().includes('lava');
}

export function isNether(bot) {
  const dim = String(bot.game?.dimension ?? '').toLowerCase();
  return dim.includes('nether');
}

export function clearUnstuckControls(ctx) {
  if (ctx._unstuckTimers) {
    for (const t of ctx._unstuckTimers) {
      clearTimeout(t);
    }
    ctx._unstuckTimers.clear();
  }
  if (ctx._unstuckWaiters) {
    for (const entry of ctx._unstuckWaiters) {
      clearTimeout(entry.timer);
      try { entry.resolve(); } catch {}
    }
    ctx._unstuckWaiters.clear();
  }
  if (typeof ctx.bot?.setControlState === 'function') {
    for (const key of ['left', 'right', 'back']) {
      try { ctx.bot.setControlState(key, false); } catch {}
    }
    if (!ctx._hazardJumpActive) {
      try { ctx.bot.setControlState('jump', false); } catch {}
    }
  }
}

export async function performUnstuckStep(ctx, {
  stage = 1,
  repath = false,
  onRepath = null,
  jumpMs = 250,
  strafeMs = 320,
  backMs = 220,
} = {}) {
  if (typeof ctx.bot?.setControlState !== 'function' || ctx.bot.isSleeping || ctx.eating) {
    return { stage, strafeKey: null, backed: false, repathed: false };
  }

  const unsafeLateral = Boolean(
    ctx._isInLava?.() ||
    ctx._isOnFire?.() ||
    (typeof ctx.bot.oxygenLevel === 'number' && ctx.bot.oxygenLevel <= 10)
  );
  const pos = ctx.bot?.entity?.position;
  let onFarmland = false;
  if (pos && typeof ctx.bot?.blockAt === 'function') {
    const feet = ctx.bot.blockAt(pos);
    const below = ctx.bot.blockAt(typeof pos.offset === 'function' ? pos.offset(0, -1, 0) : { x: pos.x, y: pos.y - 1, z: pos.z });
    onFarmland = feet?.name === 'farmland' || below?.name === 'farmland';
  }
  ctx._unstuckDir = ctx._unstuckDir === 1 ? -1 : 1;
  const strafeKey = ctx._unstuckDir === 1 ? 'right' : 'left';
  if (!ctx._unstuckTimers) ctx._unstuckTimers = new Set();

  const pulseControl = (key, durationMs) => {
    const ms = Math.max(0, Number(durationMs) || 0);
    try { ctx.bot.setControlState(key, true); } catch {}
    const timer = setTimeout(() => {
      ctx._unstuckTimers?.delete(timer);
      if (key === 'jump' && ctx._hazardJumpActive) return;
      try { ctx.bot.setControlState(key, false); } catch {}
    }, ms);
    timer.unref?.();
    ctx._unstuckTimers.add(timer);
  };

  if (stage <= 1) {
    if (!onFarmland) pulseControl('jump', jumpMs);
    if (!unsafeLateral) {
      pulseControl(strafeKey, strafeMs);
    }
    return {
      stage: 1,
      strafeKey: unsafeLateral ? null : strafeKey,
      backed: false,
      repathed: false,
    };
  }

  await runHazardHandAction(ctx, async () => {
    let prevGoal = null;
    if (repath) {
      prevGoal = ctx.bot.pathfinder?.goal ?? null;
      try { ctx.bot.pathfinder?.setGoal?.(null); } catch {}
    }
    try {
      if (!onFarmland) pulseControl('jump', jumpMs);
      if (!unsafeLateral) {
        pulseControl('back', backMs);
        pulseControl(strafeKey, strafeMs);
      }
      const waitMs = Math.max(
        Math.max(0, Number(jumpMs) || 0),
        unsafeLateral ? 0 : Math.max(Math.max(0, Number(backMs) || 0), Math.max(0, Number(strafeMs) || 0))
      );
      if (waitMs > 0) {
        await new Promise((resolve) => {
          const entry = {
            resolve,
            timer: setTimeout(() => {
              ctx._unstuckWaiters?.delete(entry);
              resolve();
            }, waitMs),
          };
          entry.timer.unref?.();
          if (!ctx._unstuckWaiters) ctx._unstuckWaiters = new Set();
          ctx._unstuckWaiters.add(entry);
        });
      }
    } finally {
      clearUnstuckControls(ctx);
    }
    if (repath && typeof onRepath === 'function') {
      try { onRepath(prevGoal); } catch {}
    }
  });

  return {
    stage,
    strafeKey: unsafeLateral ? null : strafeKey,
    backed: !unsafeLateral,
    repathed: Boolean(repath),
  };
}

const WATER_FILL_BLOCKS = new Set(['dirt', 'cobblestone', 'cobbled_deepslate', 'netherrack', 'stone']);
const WATER_TRAP_WINDOW_MS = 10 * 60000;

export function isWaterKeepOutCell(bot, x, y, z, now = Date.now()) {
  const list = bot?._waterKeepOut;
  if (!Array.isArray(list) || list.length === 0) return false;
  const k = `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
  let anyLive = false;
  for (const entry of list) {
    if (entry.until <= now) continue;
    anyLive = true;
    if (entry.cells.has(k)) return true;
  }
  if (!anyLive) bot._waterKeepOut = [];
  return false;
}

export async function recordWaterTrap(ctx, pos, now = Date.now()) {
  const bot = ctx?.bot;
  if (!bot || !pos) return null;
  const cx = Math.floor(pos.x);
  const cy = Math.floor(pos.y);
  const cz = Math.floor(pos.z);
  const traps = (ctx.waterTraps ??= new Map());

  for (const [k, t] of traps.entries()) {
    if (now - t.lastAt > WATER_TRAP_WINDOW_MS) traps.delete(k);
  }

  let trap = null;
  for (const entry of traps.values()) {
    if (Math.abs(entry.x - cx) <= 1 && Math.abs(entry.z - cz) <= 1 && Math.abs(entry.y - cy) <= 2) {
      trap = entry;
      break;
    }
  }

  if (trap) {
    if (now - trap.lastAt >= 12000) {
      trap.count += 1;
      trap.lastAt = now;
      trap.y = Math.min(trap.y, cy);
    }
  } else {
    trap = { x: cx, y: cy, z: cz, count: 1, firstAt: now, lastAt: now, filled: false, repathedAt: 0 };
    traps.set(`${cx},${cy},${cz}`, trap);
  }

  if (trap.count >= 2) {
    const keepList = (bot._waterKeepOut ??= []).filter((e) => e.until > now);
    if (!keepList.some((e) => e.cells.has(`${trap.x},${trap.y},${trap.z}`))) {
      const cells = new Set();
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          for (let dy = -1; dy <= 2; dy++) {
            cells.add(`${trap.x + dx},${trap.y + dy},${trap.z + dz}`);
          }
        }
      }
      keepList.push({ cells, until: now + WATER_TRAP_WINDOW_MS });
      bot._waterKeepOut = keepList;
    }
    if (!trap.repathedAt || now - trap.repathedAt >= 12000) {
      trap.repathedAt = now;
      try { bot.pathfinder?.setGoal?.(null); } catch {}
    }
    if (!trap.filled && typeof bot.placeBlock === 'function' && typeof bot.blockAt === 'function') {
      const fillItem = (bot.inventory?.items?.() ?? []).find((i) => WATER_FILL_BLOCKS.has(String(i?.name ?? '').toLowerCase()));
      const below = bot.blockAt(new Vec3(trap.x, trap.y - 1, trap.z));
      const atTrap = bot.blockAt(new Vec3(trap.x, trap.y, trap.z));
      if (fillItem && below?.boundingBox === 'block' && String(atTrap?.name ?? '').toLowerCase().includes('water')) {
        try {
          if (typeof bot.equip === 'function') await bot.equip(fillItem, 'hand');
          await bot.placeBlock(below, new Vec3(0, 1, 0));
          trap.filled = true;
          markOwnPlacedBlock(bot, { x: trap.x, y: trap.y, z: trap.z });
          ctx.log?.(`🪣 Đã lấp hố nước kẹt lặp lại tại ${trap.x}, ${trap.y}, ${trap.z}`);
        } catch {}
      }
    }
  }

  return trap;
}

export async function handleHazards(ctx) {
  const entity = ctx.bot.entity;
  if (!entity?.position) return false;
  const now = Date.now();
  let acted = false;

  const inLava = ctx._isInLava();
  const onFire = ctx._isOnFire();
  const oxygen = ctx.bot.oxygenLevel;
  const drowning = typeof oxygen === 'number' && oxygen <= 10;

  const headWaterBlock = entity.isInWater ? ctx.bot.blockAt?.(offsetFloor(entity.position, 0, 1, 0)) : null;
  const headSubmerged = Boolean(headWaterBlock && String(headWaterBlock.name ?? '').toLowerCase().includes('water'));
  if (drowning || headSubmerged) {
    await recordWaterTrap(ctx, entity.position, now);
  }

  // 1. Drowning or stuck in lava -> swim / jump up
  if (drowning || inLava) {
    if (typeof ctx.bot.setControlState === 'function') {
      ctx.bot.setControlState('jump', true);
      ctx._hazardJumpActive = true;
    }
    acted = true;
  } else if (ctx._hazardJumpActive) {
    ctx._hazardJumpActive = false;
    if (typeof ctx.bot.setControlState === 'function') {
      ctx.bot.setControlState('jump', false);
    }
  }

  // 2. Extinguish fire / solidify lava with water bucket (outside Nether)
  if ((inLava || onFire) && !entity.isInWater && !ctx._isNether() && now - ctx.lastWaterExtinguishAt >= 4000) {
    const items = ctx.bot.inventory?.items?.() ?? [];
    const bucket = items.find(i => i?.name?.toLowerCase() === 'water_bucket');
    if (bucket && typeof ctx.bot.equip === 'function' && typeof ctx.bot.activateItem === 'function') {
      ctx.lastWaterExtinguishAt = now;
      await runHazardHandAction(ctx, async () => {
        try {
          await ctx.bot.equip(bucket, 'hand');
          if (typeof ctx.bot.look === 'function') {
            await ctx.bot.look(entity.yaw ?? 0, -Math.PI / 2, true);
          }
          ctx.bot.activateItem(false);
          ctx.pendingWaterPickupAt = now + 2000;
          ctx.log('💧 Đã đổ nước dập lửa/lava');
          acted = true;
        } catch {}
      });
    }
  } else if (
    ctx.pendingWaterPickupAt &&
    now <= ctx.pendingWaterPickupAt &&
    !inLava &&
    !onFire
  ) {
    ctx.pendingWaterPickupAt = 0;
    const items = ctx.bot.inventory?.items?.() ?? [];
    const emptyBucket = items.find(i => i?.name?.toLowerCase() === 'bucket');
    const feet = ctx.bot.blockAt?.(entity.position);
    if (emptyBucket && feet?.name?.toLowerCase().includes('water') && typeof ctx.bot.activateItem === 'function') {
      await runHazardHandAction(ctx, async () => {
        try {
          await ctx.bot.equip(emptyBucket, 'hand');
          if (typeof ctx.bot.look === 'function') {
            await ctx.bot.look(entity.yaw ?? 0, -Math.PI / 2, true);
          }
          ctx.bot.activateItem(false);
        } catch {}
      });
    }
  }

  // 3. Escape cobweb
  if (entity.isInWeb && now - ctx.lastWebDigAt >= 1500 && typeof ctx.bot.dig === 'function') {
    const feet = ctx.bot.blockAt?.(entity.position);
    const head = ctx.bot.blockAt?.(entity.position.offset(0, 1, 0));
    const web = [feet, head].find(b => b?.name?.toLowerCase().includes('web'));
    if (web) {
      ctx.lastWebDigAt = now;
      await runHazardHandAction(ctx, async () => {
        try {
          await ctx.bot.dig(web);
          acted = true;
        } catch {}
      });
    }
  }

  // 4. Escape suffocation (e.g. falling sand/gravel covering head)
  if (!ctx.bot.isSleeping && typeof ctx.bot.dig === 'function' && now - (ctx.lastSuffocationDigAt ?? 0) >= 800) {
    const headPos = typeof entity.position.offset === 'function'
      ? entity.position.offset(0, 1, 0)
      : { x: entity.position.x, y: entity.position.y + 1, z: entity.position.z };
    const head = ctx.bot.blockAt?.(headPos);
    if (isSuffocatingBlock(head)) {
      ctx.lastSuffocationDigAt = now;
      await runHazardHandAction(ctx, async () => {
        try {
          if (ctx.bot.targetDigBlock && ctx.bot.targetDigBlock !== head) {
            try { ctx.bot.stopDigging?.(); } catch {}
          }
          const headName = String(head.name).toLowerCase();
          if (SHOVEL_PREFERRED_BLOCKS.has(headName) || headName.endsWith('_concrete_powder')) {
            if (typeof ctx.bot.equip === 'function') {
              const shovel = (ctx.bot.inventory?.items?.() ?? []).find(i => i?.name?.toLowerCase().endsWith('_shovel'));
              if (shovel) {
                try { await ctx.bot.equip(shovel, 'hand'); } catch {}
              }
            }
          } else if (ctx.bot.tool?.equipForBlock) {
            try { await ctx.bot.tool.equipForBlock(head); } catch {}
          }
          await raceTimeout(ctx.bot.dig(head), 4000, () => {
            try { ctx.bot.stopDigging?.(); } catch {}
          });
          ctx.log(`🪨 Thoát ngạt thở: đã phá ${head.name}`);
          acted = true;
        } catch {}
      });
    }
  }

  // 4b. Escape contact / floor hazards (magma block, campfire, sweet berry bush, powder snow, cactus, wither rose)
  if (await escapeContactHazard(ctx, now)) {
    acted = true;
  }

  return acted;
}

export function isContactHazardBlock(name) {
  const n = String(name ?? '').toLowerCase();
  return CONTACT_HAZARD_BLOCKS.has(n) || FLOOR_BURN_BLOCKS.has(n);
}

function offsetFloor(pos, dx = 0, dy = 0, dz = 0) {
  return { x: Math.floor(pos.x) + dx, y: Math.floor(pos.y) + dy, z: Math.floor(pos.z) + dz };
}

function isPassableNonHazard(block) {
  if (!block) return true;
  const n = String(block.name ?? '').toLowerCase();
  if (!n || n === 'air' || n === 'cave_air' || n === 'void_air' || block.type === 0) return true;
  if (n.includes('lava') || n.includes('fire') || isContactHazardBlock(n)) return false;
  return block.boundingBox === 'empty';
}

function isSafeStandingFloor(block) {
  if (!block) return false;
  const n = String(block.name ?? '').toLowerCase();
  if (!n || n === 'air' || n === 'cave_air' || n === 'void_air' || block.type === 0) return false;
  if (n.includes('lava') || n.includes('fire') || n.includes('water') || isContactHazardBlock(n)) return false;
  return block.boundingBox !== 'empty';
}

function findAdjacentSafeBlock(bot, pos) {
  if (!bot || typeof bot.blockAt !== 'function' || !pos) return null;
  const bx = Math.floor(pos.x);
  const by = Math.floor(pos.y);
  const bz = Math.floor(pos.z);
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const nx = bx + dx;
    const nz = bz + dz;
    for (const dy of [0, 1]) {
      const ny = by + dy;
      const body0 = bot.blockAt({ x: nx, y: ny, z: nz });
      const body1 = bot.blockAt({ x: nx, y: ny + 1, z: nz });
      const ground = bot.blockAt({ x: nx, y: ny - 1, z: nz });
      if (isPassableNonHazard(body0) && isPassableNonHazard(body1) && isSafeStandingFloor(ground)) {
        return { x: nx, y: ny, z: nz };
      }
    }
  }
  return null;
}

export async function escapeContactHazard(ctx, now = Date.now()) {
  const bot = ctx?.bot;
  const pos = bot?.entity?.position;
  if (!bot || bot.isSleeping || !pos || typeof bot.blockAt !== 'function') return false;
  if (now - (ctx.lastContactHazardAt ?? 0) < 900) return false;

  const feet = bot.blockAt(offsetFloor(pos, 0, 0, 0));
  const head = bot.blockAt(offsetFloor(pos, 0, 1, 0));
  const below = bot.blockAt(offsetFloor(pos, 0, -1, 0));

  const feetName = String(feet?.name ?? '').toLowerCase();
  const headName = String(head?.name ?? '').toLowerCase();
  const belowName = String(below?.name ?? '').toLowerCase();

  const inPowderSnow =
    feetName === 'powder_snow' ||
    headName === 'powder_snow' ||
    Number(bot.entity?.freezeTicks ?? 0) > 40;
  const inBerryBush = feetName === 'sweet_berry_bush' || headName === 'sweet_berry_bush';
  const inContactBlock = CONTACT_HAZARD_BLOCKS.has(feetName) || CONTACT_HAZARD_BLOCKS.has(headName);
  const onHotFloor = FLOOR_BURN_BLOCKS.has(belowName) || FLOOR_BURN_BLOCKS.has(feetName);

  if (!inPowderSnow && !inBerryBush && !inContactBlock && !onHotFloor) {
    return false;
  }

  ctx.lastContactHazardAt = now;
  const hazardLabel = inPowderSnow
    ? 'powder_snow'
    : (inBerryBush ? 'sweet_berry_bush' : (FLOOR_BURN_BLOCKS.has(belowName) ? belowName : (feetName || headName)));

  await runHazardHandAction(ctx, async () => {
    try {
      const items = bot.inventory?.items?.() ?? [];
      if (inPowderSnow) {
        const equippedFeetName = String(bot.inventory?.slots?.[8]?.name ?? '').toLowerCase();
        const leatherBoots = items.find((i) => i?.name?.toLowerCase() === 'leather_boots');
        if (leatherBoots && equippedFeetName !== 'leather_boots' && typeof bot.equip === 'function') {
          try {
            await bot.equip(leatherBoots, 'feet');
            ctx.log?.('🥾 Đã mang giày da để không lún tuyết bột');
          } catch {}
        } else {
          const snowBlock = feetName === 'powder_snow' ? feet : (headName === 'powder_snow' ? head : null);
          if (snowBlock && typeof bot.dig === 'function') {
            try {
              await raceTimeout(bot.dig(snowBlock), 1800, () => {
                try { bot.stopDigging?.(); } catch {}
              });
            } catch {}
          }
        }
      }

      if (inBerryBush && typeof bot.dig === 'function') {
        const bushBlock = feetName === 'sweet_berry_bush' ? feet : head;
        if (bushBlock) {
          try {
            await raceTimeout(bot.dig(bushBlock), 1200, () => {
              try { bot.stopDigging?.(); } catch {}
            });
          } catch {}
        }
      }

      const safeSpot = findAdjacentSafeBlock(bot, pos);
      if (safeSpot) {
        if (typeof bot.lookAt === 'function') {
          try { await bot.lookAt({ x: safeSpot.x + 0.5, y: pos.y + 1.2, z: safeSpot.z + 0.5 }, true); } catch {}
        }
        if (typeof bot.setControlState === 'function') {
          if (!ctx._unstuckTimers) ctx._unstuckTimers = new Set();
          for (const key of ['forward', 'jump']) {
            try { bot.setControlState(key, true); } catch {}
            const timer = setTimeout(() => {
              ctx._unstuckTimers?.delete(timer);
              if (key === 'jump' && ctx._hazardJumpActive) return;
              try { bot.setControlState(key, false); } catch {}
            }, 240);
            timer.unref?.();
            ctx._unstuckTimers.add(timer);
          }
        } else if (bot.pathfinder && goals?.GoalNear && !bot.pathfinder.isMoving?.()) {
          try {
            bot.pathfinder.setGoal(new goals.GoalNear(safeSpot.x + 0.5, safeSpot.y, safeSpot.z + 0.5, 0.5));
          } catch {}
        }
      }
      ctx.log?.(`⚠️ Thoát khối nguy hiểm (${hazardLabel})`);
    } catch {}
  });

  return true;
}
