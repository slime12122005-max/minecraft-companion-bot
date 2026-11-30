import { Vec3 } from 'vec3';

const OFF_HAND_SLOT = 45;
const SLEEP = (ms) => new Promise((r) => setTimeout(r, ms));

const INTERACTIVE_BLOCK_RE = /door|gate|chest|barrel|furnace|smoker|blast_furnace|crafting_table|_bed$|button|lever|anvil|shulker|lectern|loom|sign|bell|hopper|dispenser|dropper|jukebox|cake|composter|cauldron|respawn_anchor|beacon|enchanting_table|smithing_table|grindstone|stonecutter|repeater|comparator|command_block|brewing_stand|note_block|daylight_detector|spawner|redstone/i;

const AROUND_FACES = [
  new Vec3(0, -1, 0),
  new Vec3(0, 0, -1),
  new Vec3(0, 0, 1),
  new Vec3(-1, 0, 0),
  new Vec3(1, 0, 0),
  new Vec3(0, 1, 0),
];

function faceDirectionCode(faceVec) {
  if (faceVec.y < 0) return 0;
  if (faceVec.y > 0) return 1;
  if (faceVec.z < 0) return 2;
  if (faceVec.z > 0) return 3;
  if (faceVec.x < 0) return 4;
  return 5;
}

export function chooseHarmlessProbeHand(bot) {
  const off = bot?.inventory?.slots?.[OFF_HAND_SLOT];
  const offName = String(off?.name ?? '').toLowerCase();
  if (!off || offName === 'shield' || offName === 'totem_of_undying') {
    return { hand: 1, item: offName || null };
  }
  const held = bot?.heldItem;
  const heldName = String(held?.name ?? '').toLowerCase();
  if (!held || /_(pickaxe|sword)$/.test(heldName)) {
    return { hand: 0, item: heldName || null };
  }
  return null;
}

export function probeGhostBlocksAround(bot, { maxCells = 16 } = {}) {
  const pos = bot?.entity?.position;
  if (!pos || typeof bot?.blockAt !== 'function' || typeof bot?._client?.write !== 'function') {
    return { probed: 0 };
  }
  const hand = chooseHarmlessProbeHand(bot);
  if (!hand) {
    return { probed: 0, skipped: 'unsafe_hand' };
  }

  const eyeY = pos.y + (bot.entity.eyeHeight ?? 1.62);
  const bx = Math.floor(pos.x);
  const by = Math.floor(pos.y);
  const bz = Math.floor(pos.z);

  const candidates = [];
  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      for (let dy = -1; dy <= 2; dy++) {
        const cell = new Vec3(bx + dx, by + dy, bz + dz);
        const blk = bot.blockAt(cell);
        if (blk && blk.boundingBox !== 'block') {
          const dist = Math.hypot(cell.x + 0.5 - pos.x, cell.y + 0.5 - eyeY, cell.z + 0.5 - pos.z);
          candidates.push({ cell, dist });
        }
      }
    }
  }
  candidates.sort((a, b) => a.dist - b.dist);

  let probed = 0;
  const probedRefs = new Set();
  for (const { cell } of candidates) {
    if (probed >= maxCells) break;
    let ref = null;
    for (const d of AROUND_FACES) {
      const rp = cell.plus(d);
      const rKey = `${rp.x},${rp.y},${rp.z}`;
      if (probedRefs.has(rKey)) continue;
      const rBlk = bot.blockAt(rp);
      const rName = String(rBlk?.name ?? '');
      if (!rBlk || rBlk.boundingBox !== 'block' || INTERACTIVE_BLOCK_RE.test(rName)) continue;
      const reach = Math.hypot(rp.x + 0.5 - pos.x, rp.y + 0.5 - eyeY, rp.z + 0.5 - pos.z);
      if (reach > 4.8) continue;
      ref = { blockPos: rBlk.position ?? rp, face: d.scaled(-1), key: rKey };
      break;
    }
    if (!ref) continue;
    probedRefs.add(ref.key);
    try {
      const dir = faceDirectionCode(ref.face);
      bot._client.write('block_place', {
        location: ref.blockPos,
        direction: dir,
        hand: hand.hand,
        cursorX: 0.5 + ref.face.x * 0.5,
        cursorY: 0.5 + ref.face.y * 0.5,
        cursorZ: 0.5 + ref.face.z * 0.5,
        insideBlock: false,
        sequence: 0,
      });
      probed++;
    } catch {}
  }

  return { probed, hand: hand.hand };
}

export function attachGhostBlockResync(bot, {
  log = () => {},
  threshold = 3,
  windowMs = 6000,
  cooldownMs = 5000,
  nowFn = () => Date.now(),
} = {}) {
  if (!bot || typeof bot.on !== 'function') {
    return { detach() {} };
  }
  const corrections = [];
  let lastResyncAt = -Infinity;

  const onForcedMove = () => {
    const pos = bot.entity?.position;
    if (!pos) return;
    const now = nowFn();
    corrections.push({ x: pos.x, y: pos.y, z: pos.z, at: now });
    while (corrections.length > 0 && now - corrections[0].at > windowMs) {
      corrections.shift();
    }
    const nearbyCount = corrections.filter(
      (c) => Math.hypot(c.x - pos.x, c.y - pos.y, c.z - pos.z) <= 1.6
    ).length;

    if (nearbyCount >= threshold && now - lastResyncAt >= cooldownMs) {
      lastResyncAt = now;
      const res = probeGhostBlocksAround(bot);
      if (res.probed > 0) {
        log(`🔄 Đồng bộ lại ghost-block (${res.probed} ô) sau khi bị server kéo giật vị trí.`);
        if (bot.pathfinder?.goal) {
          try {
            bot.pathfinder.setGoal(bot.pathfinder.goal, Boolean(bot.pathfinder.isMining?.()));
          } catch {}
        }
      }
    }
  };

  bot.on('forcedMove', onForcedMove);
  return {
    detach() {
      if (typeof bot.off === 'function') bot.off('forcedMove', onForcedMove);
      else if (typeof bot.removeListener === 'function') bot.removeListener('forcedMove', onForcedMove);
    },
  };
}

export function isWoodenDoorBlock(bot, block) {
  const name = String(block?.name ?? '').toLowerCase();
  if (!name || !name.endsWith('_door')) return false;
  if (name === 'iron_door' || name.includes('copper')) return false;
  if (bot?.registry?.blocksByName) {
    const plankName = name.replace(/_door$/, '_planks');
    if (bot.registry.blocksByName[plankName]) return true;
  }
  return /(?:oak|spruce|birch|jungle|acacia|dark_oak|mangrove|cherry|bamboo|crimson|warped|pale_oak)_door$/.test(name);
}

function readBlockProps(block) {
  if (!block) return {};
  if (typeof block.getProperties === 'function') return block.getProperties() ?? {};
  return block._properties ?? block.properties ?? {};
}

export function installSafeDoorNavigation(bot) {
  if (!bot) return { detach() {} };
  if (bot._safeDoorNav) return bot._safeDoorNav;

  const onPathUpdate = (result) => {
    for (const move of result?.path ?? []) {
      if (move?.doorway) {
        move.x = move.doorway.x + 0.5;
        move.y = move.doorway.y;
        move.z = move.doorway.z + 0.5;
      }
    }
  };
  bot.on?.('path_update', onPathUpdate);

  const origActivate = typeof bot.activateBlock === 'function' ? bot.activateBlock : null;
  let wrappedActivate = null;

  if (origActivate) {
    wrappedActivate = async function safeActivateDoor(block, ...args) {
      if (!isWoodenDoorBlock(bot, block)) {
        return await origActivate.call(bot, block, ...args);
      }
      const props = readBlockProps(block);
      const lowerPos = (props.half === 'upper' && block.position)
        ? new Vec3(block.position.x, block.position.y - 1, block.position.z)
        : block.position;
      let door = lowerPos && typeof bot.blockAt === 'function' ? (bot.blockAt(lowerPos) ?? block) : block;
      if (!door || !isWoodenDoorBlock(bot, door)) return;

      const refreshGoal = () => {
        if (bot.pathfinder?.goal) {
          try { bot.pathfinder.setGoal(bot.pathfinder.goal, Boolean(bot.pathfinder.dynamicGoal)); } catch {}
        }
      };

      const curProps = readBlockProps(door);
      if (curProps.open === true || curProps.open === 'true') {
        refreshGoal();
        return;
      }

      await origActivate.call(bot, door, ...args);
      const deadline = Date.now() + 800;
      while (Date.now() < deadline && lowerPos && typeof bot.blockAt === 'function') {
        const latest = bot.blockAt(lowerPos);
        const lp = readBlockProps(latest);
        if (lp.open === true || lp.open === 'true' || lp.open === undefined) break;
        await SLEEP(50);
      }
      refreshGoal();
    };
    bot.activateBlock = wrappedActivate;
  }

  const handle = {
    detach() {
      if (wrappedActivate && bot.activateBlock === wrappedActivate) {
        bot.activateBlock = origActivate;
      }
      if (typeof bot.off === 'function') bot.off('path_update', onPathUpdate);
      else if (typeof bot.removeListener === 'function') bot.removeListener('path_update', onPathUpdate);
      if (bot._safeDoorNav === handle) delete bot._safeDoorNav;
    },
  };
  bot._safeDoorNav = handle;
  return handle;
}

const SCULK_SENSOR_NAMES = ['sculk_sensor', 'calibrated_sculk_sensor'];
const SCULK_HEAR_RADIUS = 8;

export function scanSculkDanger(bot, { radius = 16 } = {}) {
  const empty = {
    hasSculk: false,
    sensors: 0,
    shriekers: 0,
    nearestSensorDist: null,
    nearestShriekerDist: null,
    withinHearing: false,
    shouldSneak: false,
  };
  if (!bot?.entity?.position || typeof bot.findBlocks !== 'function' || !bot.registry?.blocksByName) {
    return empty;
  }
  const here = bot.entity.position;
  const distOf = (p) => Math.hypot(p.x + 0.5 - here.x, p.y - here.y, p.z + 0.5 - here.z);

  const sensorIds = SCULK_SENSOR_NAMES.map((n) => bot.registry.blocksByName[n]?.id).filter((id) => id != null);
  const shriekerId = bot.registry.blocksByName.sculk_shrieker?.id;

  const sensors = sensorIds.length > 0 ? (bot.findBlocks({ matching: sensorIds, maxDistance: radius, count: 32 }) ?? []) : [];
  const rawShriekers = shriekerId != null ? (bot.findBlocks({ matching: [shriekerId], maxDistance: radius, count: 16 }) ?? []) : [];
  const shriekers = rawShriekers.filter((p) => {
    const blk = bot.blockAt?.(p);
    const props = readBlockProps(blk);
    return props.can_summon === undefined || props.can_summon === true || props.can_summon === 'true';
  });

  if (sensors.length === 0 && shriekers.length === 0) return empty;
  const nearestSensorDist = sensors.length > 0 ? Math.min(...sensors.map(distOf)) : null;
  const nearestShriekerDist = shriekers.length > 0 ? Math.min(...shriekers.map(distOf)) : null;
  const withinHearing = Boolean(
    (nearestSensorDist != null && nearestSensorDist <= SCULK_HEAR_RADIUS) ||
    (nearestShriekerDist != null && nearestShriekerDist <= SCULK_HEAR_RADIUS)
  );
  return {
    hasSculk: true,
    sensors: sensors.length,
    shriekers: shriekers.length,
    nearestSensorDist: nearestSensorDist != null ? Number(nearestSensorDist.toFixed(1)) : null,
    nearestShriekerDist: nearestShriekerDist != null ? Number(nearestShriekerDist.toFixed(1)) : null,
    withinHearing,
    shouldSneak: withinHearing && shriekers.length > 0,
  };
}

const GOLD_GUARDED_BLOCKS = new Set([
  'gold_ore',
  'deepslate_gold_ore',
  'nether_gold_ore',
  'gilded_blackstone',
  'gold_block',
  'raw_gold_block',
  'chest',
  'trapped_chest',
  'barrel',
  'ender_chest',
]);

export function isGoldGuardedBlock(blockName) {
  const n = String(blockName ?? '').toLowerCase();
  return GOLD_GUARDED_BLOCKS.has(n) || n.endsWith('_shulker_box');
}

function isEntityBaby(bot, e) {
  const keys = bot?.registry?.entitiesByName?.[e?.name]?.metadataKeys;
  const idx = Array.isArray(keys) ? keys.indexOf('baby') : -1;
  return idx >= 0 && e?.metadata?.[idx] === true;
}

export function findWatchingPiglins(bot, maxDistance = 16) {
  const pos = bot?.entity?.position;
  if (!pos) return [];
  return Object.values(bot.entities ?? {}).filter((e) => {
    if (!e || !e.position || e.isValid === false) return false;
    const n = String(e.name ?? '').toLowerCase();
    if (n !== 'piglin' && n !== 'piglin_brute') return false;
    if (n === 'piglin' && isEntityBaby(bot, e)) return false;
    return Math.hypot(e.position.x - pos.x, e.position.y - pos.y, e.position.z - pos.z) <= maxDistance;
  });
}

export function isPiglinWatching(bot, maxDistance = 16) {
  return findWatchingPiglins(bot, maxDistance).length > 0;
}

const HOGLIN_REPELLENT_NAMES = ['warped_fungus', 'potted_warped_fungus', 'nether_portal', 'respawn_anchor'];

export function isHoglinPacified(bot, entity, { now = Date.now() } = {}) {
  if (!bot || !entity?.position || String(entity.name ?? '').toLowerCase() !== 'hoglin') return false;
  if (typeof bot.findBlocks !== 'function' || !bot.registry?.blocksByName) return false;

  const cx = Math.floor(entity.position.x);
  const cy = Math.floor(entity.position.y);
  const cz = Math.floor(entity.position.z);
  const cache = (bot._hoglinRepelCache ??= new Map());
  const key = `${entity.id ?? ''}:${cx},${cy},${cz}`;
  const hit = cache.get(key);
  if (hit && now - hit.at < 500) return hit.pacified;

  const ids = HOGLIN_REPELLENT_NAMES.map((n) => bot.registry.blocksByName[n]?.id).filter((id) => id != null);
  let pacified = false;
  if (ids.length > 0) {
    try {
      const point = new Vec3(cx, cy, cz);
      const found = bot.findBlocks({ point, matching: ids, maxDistance: 12, count: 16 }) ?? [];
      pacified = found.some(
        (p) => Math.abs(p.x - cx) <= 8 && Math.abs(p.z - cz) <= 8 && Math.abs(p.y - cy) <= 4
      );
    } catch {}
  }

  if (cache.size > 64) cache.clear();
  cache.set(key, { at: now, pacified });
  return pacified;
}

export function isSheepSheared(bot, entity) {
  if (!entity) return false;
  const keys = bot?.registry?.entitiesByName?.sheep?.metadataKeys;
  const idx = Array.isArray(keys) ? keys.indexOf('wool') : -1;
  const byteVal = idx >= 0 ? Number(entity.metadata?.[idx] ?? 0) : Number(entity.metadata?.[17] ?? 0);
  return (byteVal & 0x10) !== 0;
}

const TRACKED_ANIMAL_KINDS = ['sheep', 'cow', 'pig', 'chicken', 'rabbit', 'wolf'];
const FLOCK_GROUP_RADIUS = 24;
const SIGHTING_TTL_MS = 30 * 60000;

export class AnimalSightingsTracker {
  constructor({ ttlMs = SIGHTING_TTL_MS, minRecordIntervalMs = 15000 } = {}) {
    this.ttlMs = ttlMs;
    this.minRecordIntervalMs = minRecordIntervalMs;
    this.lastRecordedAt = 0;
    this.flocks = new Map();
  }

  record(bot, now = Date.now(), { force = false } = {}) {
    if (!bot?.entity?.position) return 0;
    if (!force && now - this.lastRecordedAt < this.minRecordIntervalMs) return 0;
    this.lastRecordedAt = now;
    const dim = String(bot.game?.dimension ?? 'overworld');
    let updated = 0;

    for (const kind of TRACKED_ANIMAL_KINDS) {
      const existing = (this.flocks.get(kind) ?? []).filter((f) => now - f.at < this.ttlMs);
      const matches = Object.values(bot.entities ?? {}).filter((e) => {
        if (!e || !e.position || e.isValid === false) return false;
        if (String(e.name ?? '').toLowerCase() !== kind) return false;
        if (kind === 'wolf' && isEntityTamedWolf(bot, e)) return false;
        return true;
      });

      for (const e of matches) {
        const p = e.position;
        const woollyInc = kind === 'sheep' && !isSheepSheared(bot, e) ? 1 : 0;
        let flock = existing.find((f) => f.dimension === dim && Math.hypot(f.x - p.x, f.z - p.z) <= FLOCK_GROUP_RADIUS);
        if (flock) {
          if (flock.at !== now) {
            flock.at = now;
            flock.count = 0;
            flock.sx = 0;
            flock.sy = 0;
            flock.sz = 0;
            if (kind === 'sheep') flock.woolly = 0;
          }
          flock.count += 1;
          flock.sx += p.x;
          flock.sy += p.y;
          flock.sz += p.z;
          flock.x = Math.round(flock.sx / flock.count);
          flock.y = Math.round(flock.sy / flock.count);
          flock.z = Math.round(flock.sz / flock.count);
          if (kind === 'sheep') flock.woolly += woollyInc;
        } else {
          flock = {
            kind,
            dimension: dim,
            x: Math.round(p.x),
            y: Math.round(p.y),
            z: Math.round(p.z),
            sx: p.x,
            sy: p.y,
            sz: p.z,
            count: 1,
            at: now,
            ...(kind === 'sheep' ? { woolly: woollyInc } : {}),
          };
          existing.push(flock);
        }
        updated += 1;
      }

      existing.sort((a, b) => b.at - a.at);
      this.flocks.set(kind, existing.slice(0, 8));
    }
    return updated;
  }

  findNearest(kind, fromPos, dimension = 'overworld', { maxDistance = 128, requireWoolly = false, now = Date.now() } = {}) {
    if (!fromPos) return null;
    const dim = String(dimension ?? 'overworld');
    const list = (this.flocks.get(kind) ?? []).filter(
      (f) => f.dimension === dim && now - f.at < this.ttlMs && (!requireWoolly || (f.woolly ?? 0) > 0)
    );
    let best = null;
    let bestDist = Infinity;
    for (const f of list) {
      const d = Math.hypot(f.x - fromPos.x, f.y - fromPos.y, f.z - fromPos.z);
      if (d <= maxDistance && d < bestDist) {
        best = { ...f, distance: Math.round(d) };
        bestDist = d;
      }
    }
    return best;
  }

  forgetNear(kind, pos, radius = 24) {
    if (!pos) return;
    const list = this.flocks.get(kind);
    if (!list) return;
    this.flocks.set(
      kind,
      list.filter((f) => Math.hypot(f.x - pos.x, f.z - pos.z) > radius)
    );
  }
}

function readWolfFlags(bot, entity) {
  const keys = bot?.registry?.entitiesByName?.wolf?.metadataKeys;
  const idx = Array.isArray(keys) ? keys.indexOf('flags') : -1;
  return idx >= 0 ? Number(entity?.metadata?.[idx] ?? 0) : Number(entity?.metadata?.[17] ?? 0);
}

export function isEntityTamedWolf(bot, entity) {
  if (!entity || String(entity.name ?? '').toLowerCase() !== 'wolf') return false;
  return (readWolfFlags(bot, entity) & 0x04) !== 0;
}

export function isEntityAngryWolf(bot, entity) {
  if (!entity || String(entity.name ?? '').toLowerCase() !== 'wolf') return false;
  const flags = readWolfFlags(bot, entity);
  return (flags & 0x04) === 0 && (flags & 0x02) !== 0;
}

function wolfOwnerUuid(bot, entity) {
  const keys = bot?.registry?.entitiesByName?.wolf?.metadataKeys;
  const idx = Array.isArray(keys) ? keys.indexOf('owneruuid') : -1;
  const raw = idx >= 0 ? entity?.metadata?.[idx] : entity?.metadata?.[18];
  return raw ? String(raw).replace(/-/g, '').toLowerCase() : '';
}

export function getOwnedWolves(bot, maxDistance = 64) {
  const pos = bot?.entity?.position;
  if (!pos) return [];
  const myUuid = String(bot.player?.uuid ?? bot.uuid ?? '').replace(/-/g, '').toLowerCase();
  return Object.values(bot.entities ?? {}).filter((e) => {
    if (!e || !e.position || e.isValid === false || !isEntityTamedWolf(bot, e)) return false;
    if (Math.hypot(e.position.x - pos.x, e.position.y - pos.y, e.position.z - pos.z) > maxDistance) return false;
    const owner = wolfOwnerUuid(bot, e);
    return !myUuid || !owner || owner === myUuid;
  });
}

export async function tameNearbyWolf(bot, {
  maxDistance = 32,
  maxWolves = 2,
  gotoFn = null,
  signal = null,
  retryDelayMs = 350,
  log = () => {},
} = {}) {
  const pos = bot?.entity?.position;
  if (!pos) return { ok: false, reason: 'NO_BOT_POS' };

  const owned = getOwnedWolves(bot, 64);
  if (owned.length >= maxWolves) {
    return { ok: false, reason: 'MAX_WOLVES', owned: owned.length };
  }

  const countBones = () =>
    (bot.inventory?.items?.() ?? []).reduce((s, i) => (i?.name === 'bone' ? s + (i.count ?? 1) : s), 0);
  if (countBones() <= 0) {
    return { ok: false, reason: 'NO_BONES' };
  }

  const wild = Object.values(bot.entities ?? {})
    .filter((e) => {
      if (!e || !e.position || e.isValid === false) return false;
      if (String(e.name ?? '').toLowerCase() !== 'wolf') return false;
      if (isEntityTamedWolf(bot, e) || isEntityBaby(bot, e) || isEntityAngryWolf(bot, e)) return false;
      return Math.hypot(e.position.x - pos.x, e.position.y - pos.y, e.position.z - pos.z) <= maxDistance;
    })
    .sort((a, b) =>
      Math.hypot(a.position.x - pos.x, a.position.z - pos.z) -
      Math.hypot(b.position.x - pos.x, b.position.z - pos.z)
    )[0];

  if (!wild) {
    return { ok: false, reason: 'NO_WILD_WOLF' };
  }

  let bonesUsed = 0;
  for (let tries = 0; tries < 10 && countBones() > 0 && !isEntityTamedWolf(bot, wild); tries++) {
    if (signal?.aborted) throw new Error('Đã hủy');
    if (wild.isValid === false) break;
    const dist = Math.hypot(wild.position.x - bot.entity.position.x, wild.position.z - bot.entity.position.z);
    if (dist > 3.2 && typeof gotoFn === 'function') {
      await gotoFn(wild.position, signal);
    }
    const bone = (bot.inventory?.items?.() ?? []).find((i) => i?.name === 'bone');
    if (!bone) break;
    if (typeof bot.equip === 'function') {
      try { await bot.equip(bone, 'hand'); } catch {}
    }
    if (typeof bot.lookAt === 'function') {
      try { await bot.lookAt(wild.position.offset ? wild.position.offset(0, 0.5, 0) : wild.position, true); } catch {}
    }
    if (typeof bot.useOn === 'function') bot.useOn(wild);
    else if (typeof bot.activateEntity === 'function') bot.activateEntity(wild);
    bonesUsed += 1;
    await SLEEP(retryDelayMs);
  }

  const success = isEntityTamedWolf(bot, wild);
  if (success) {
    log(`🐺 Đã thuần hóa được chó sói đồng hành (dùng ${bonesUsed} xương)!`);
  }
  return {
    ok: success,
    tamed: success,
    wolfId: wild.id ?? null,
    bonesUsed,
    ...(success ? {} : { reason: 'NOT_TAMED_YET' }),
  };
}

export async function setWolvesSitting(bot, sit = true, { maxDistance = 16 } = {}) {
  const wolves = getOwnedWolves(bot, maxDistance).filter((w) => ((readWolfFlags(bot, w) & 0x01) !== 0) !== sit);
  if (wolves.length === 0) return 0;
  let toggled = 0;
  for (const w of wolves) {
    if (typeof bot.lookAt === 'function') {
      try { await bot.lookAt(w.position.offset ? w.position.offset(0, 0.5, 0) : w.position, true); } catch {}
    }
    if (typeof bot.useOn === 'function') {
      bot.useOn(w);
      toggled += 1;
    } else if (typeof bot.activateEntity === 'function') {
      bot.activateEntity(w);
      toggled += 1;
    }
  }
  return toggled;
}

const DEFAULT_OWN_BLOCK_TTL_MS = 30 * 60000;

export function markOwnPlacedBlock(bot, pos, ttlMs = DEFAULT_OWN_BLOCK_TTL_MS, now = Date.now()) {
  if (!bot || !pos) return false;
  const map = (bot._ownPlacedBlocks ??= new Map());
  const key = `${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`;
  map.set(key, now + Math.max(1000, Number(ttlMs) || DEFAULT_OWN_BLOCK_TTL_MS));
  if (map.size > 256) {
    for (const [k, exp] of map.entries()) {
      if (exp <= now || map.size > 256) map.delete(k);
      if (map.size <= 200) break;
    }
  }
  return true;
}

export function isOwnPlacedBlock(bot, pos, now = Date.now()) {
  const map = bot?._ownPlacedBlocks;
  if (!map || !pos) return false;
  const key = `${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`;
  const exp = map.get(key);
  if (exp == null) return false;
  if (exp <= now) {
    map.delete(key);
    return false;
  }
  return true;
}

export function isWalledInByOwnBlocks(bot, now = Date.now()) {
  const pos = bot?.entity?.position;
  if (!pos || typeof bot?.blockAt !== 'function') return { walled: false, ownCount: 0, totalSolid: 0 };
  const bx = Math.floor(pos.x);
  const by = Math.floor(pos.y);
  const bz = Math.floor(pos.z);
  let ownCount = 0;
  let totalSolid = 0;
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const feetBlocked = bot.blockAt(new Vec3(bx + dx, by, bz + dz))?.boundingBox === 'block';
    const headBlocked = bot.blockAt(new Vec3(bx + dx, by + 1, bz + dz))?.boundingBox === 'block';
    if (feetBlocked || headBlocked) {
      totalSolid += 1;
      if (
        (feetBlocked && isOwnPlacedBlock(bot, { x: bx + dx, y: by, z: bz + dz }, now)) ||
        (headBlocked && isOwnPlacedBlock(bot, { x: bx + dx, y: by + 1, z: bz + dz }, now))
      ) {
        ownCount += 1;
      }
    }
  }
  return { walled: totalSolid === 4 && ownCount > 0, ownCount, totalSolid };
}
