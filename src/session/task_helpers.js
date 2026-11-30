import { createRequire } from 'node:module';
import pf from 'mineflayer-pathfinder';
const { Movements, goals } = pf;
const req = createRequire(import.meta.url);
const pfReq = createRequire(req.resolve('mineflayer-pathfinder/package.json'));
const Move = pfReq('./lib/move');
import { Vec3 } from 'vec3';
import { isWaterKeepOutCell, resolveCandidateNames } from '../survival/index.js';
import { foodSupply, requiredPickTier, PICK_ITEM_BY_TIER, PREP_HINT_BY_TIER } from '../readiness.js';
import { TASK_TIERS } from '../tasks.js';
import { isLocalHostAddress } from './lan_discovery.js';
import { isOwnPlacedBlock, isWoodenDoorBlock } from '../world_awareness.js';

const CHEST_BLOCK_NAMES = new Set(['chest', 'trapped_chest', 'barrel']);
const UNSAFE_BRIDGE_LANDING_RE = /(?:lava|fire|magma_block|campfire)/;
const sleep = ms => new Promise(r => setTimeout(r, ms));

export class CompanionMovements extends Movements {
  constructor(bot) {
    super(bot);
    for (const [bName, info] of Object.entries(bot?.registry?.blocksByName ?? {})) {
      if (info?.id != null && bName.endsWith('_door')) {
        this.blocksCantBreak.add(info.id);
      }
    }
    this.exclusionAreasStep.push((block) => {
      if (!block?.position) return 0;
      return isWaterKeepOutCell(this.bot, block.position.x, block.position.y, block.position.z) ? 100 : 0;
    });
  }

  get allowParkour() {
    const dim = String(this.bot?.game?.dimension ?? '').toLowerCase();
    return Boolean(this._allowParkour) && !dim.includes('nether');
  }

  set allowParkour(val) {
    this._allowParkour = Boolean(val);
  }

  getMoveForward(node, dir, neighbors) {
    const here = this.getBlock(node, 0, 0, 0);
    const there = this.getBlock(node, dir.x, 0, dir.z);

    if (isWoodenDoorBlock(this.bot, here) || isWoodenDoorBlock(this.bot, there)) {
      const floor = this.getBlock(node, dir.x, -1, dir.z);
      const head = this.getBlock(node, dir.x, 1, dir.z);
      const headPassable = Boolean(head?.safe) || isWoodenDoorBlock(this.bot, head);
      if (!floor?.physical || (!isWoodenDoorBlock(this.bot, there) && (!there?.safe || !headPassable))) {
        return;
      }
      const toPlace = [];
      for (const blk of [here, there]) {
        if (!isWoodenDoorBlock(this.bot, blk)) continue;
        const props = typeof blk.getProperties === 'function' ? blk.getProperties() : (blk._properties ?? blk.properties ?? {});
        const isOpen = props?.open === true || props?.open === 'true';
        if (!isOpen && blk.position) {
          toPlace.push({ x: blk.position.x, y: blk.position.y, z: blk.position.z, dx: 0, dy: 0, dz: 0, useOne: true });
        }
      }
      const targetPos = there?.position ?? { x: node.x + dir.x, y: node.y, z: node.z + dir.z };
      const cost = 1 + toPlace.length + this.exclusionStep(there);
      if (cost > 100) return;
      const move = new Move(targetPos.x, targetPos.y, targetPos.z, node.remainingBlocks, cost, [], toPlace);
      if (isWoodenDoorBlock(this.bot, there)) {
        move.doorway = { x: targetPos.x, y: targetPos.y, z: targetPos.z };
      }
      neighbors.push(move);
      return;
    }

    const floorBelow = this.getBlock(node, dir.x, -1, dir.z);
    if (floorBelow && !floorBelow.physical && !there?.liquid) {
      let safeLanding = false;
      for (let dy = -2; dy >= -5; dy--) {
        const probe = this.getBlock(node, dir.x, dy, dir.z);
        if (!probe) break;
        const pName = String(probe.name ?? '').toLowerCase();
        if (probe.physical || probe.liquid) {
          safeLanding = !UNSAFE_BRIDGE_LANDING_RE.test(pName) && (!probe.liquid || pName.includes('water'));
          break;
        }
      }
      if (!safeLanding) return;
    }

    super.getMoveForward(node, dir, neighbors);
  }

  safeToBreak(block) {
    if (block?.position && isOwnPlacedBlock(this.bot, block.position)) {
      return true;
    }
    return super.safeToBreak(block);
  }
}

export function formatError(err) {
  if (!err) return 'Lỗi không xác định';
  if (typeof err === 'string') return err;
  if (err.message) return err.message;
  if (Array.isArray(err.errors) && err.errors.length > 0) {
    return err.errors.map(e => e?.message || e?.code || String(e)).filter(Boolean).join('; ') || err.code || 'AggregateError';
  }
  return err.code || String(err);
}

export function getEffectivePingMs(bot, config = null) {
  const raw = Number(bot?.player?.ping ?? bot?.players?.[bot?.username]?.ping ?? 0);
  const remoteHost = config?.minecraft?.host ? !isLocalHostAddress(config.minecraft.host) : false;
  return Math.max(0, Number.isFinite(raw) && raw > 0 ? raw : (remoteHost ? 110 : 0));
}

export function configureMovements(bot, config = null) {
  const defaultMove = new CompanionMovements(bot);
  const pingMs = getEffectivePingMs(bot, config);
  defaultMove.allowParkour = false;
  defaultMove.canOpenDoors = true;
  defaultMove.dontCreateFlow = true;
  defaultMove.dontMineUnderFallingBlock = true;
  defaultMove.maxDropDown = pingMs >= 80 ? 2 : 3;
  if (pingMs >= 180) {
    defaultMove.allowSprinting = false;
  }
  defaultMove.liquidCost = 4;
  for (const blockName of ['magma_block', 'campfire', 'soul_campfire', 'sweet_berry_bush', 'cactus', 'wither_rose']) {
    const id = bot.registry?.blocksByName?.[blockName]?.id;
    if (id != null) defaultMove.blocksToAvoid.add(id);
  }
  bot.pathfinder.setMovements(defaultMove);
  if (bot.collectBlock) {
    bot.collectBlock.movements = null;
  }
}

export function createTaskHelpers(ctx) {
  const { bot, config, tasks, combat, survival, home, builder, memory, warnFor, state } = ctx;

  function stopCurrentTask(reason, { clearQueue = false } = {}) {
    tasks.abort(reason, { clearQueue });
    if (bot.pathfinder) bot.pathfinder.setGoal(null);
  }

  async function checkWorkReadiness(parsed, { ignoreFood = false, signal = null } = {}) {
    let reqTier = 'none';
    let actionLabel = '';
    if (parsed.type === 'tunnel') {
      reqTier = 'wood';
      actionLabel = 'đào hầm';
    } else if (parsed.type === 'gather') {
      reqTier = requiredPickTier(resolveCandidateNames(parsed.target));
      actionLabel = `đào ${parsed.target}`;
    } else {
      return { ok: true };
    }
    if (reqTier === 'none') return { ok: true };

    const hasPick = await survival.ensurePickaxe(reqTier, signal);
    if (!hasPick) {
      const reqPick = PICK_ITEM_BY_TIER[reqTier] ?? reqTier;
      const hint = PREP_HINT_BY_TIER[reqTier];
      return {
        ok: false,
        hard: true,
        reason: 'pickaxe',
        message: `Chưa có công cụ đủ cấp để ${actionLabel} (cần ${reqPick}).${hint ? ` Gợi ý: ${hint}.` : ''}`,
      };
    }

    if (!ignoreFood && config.survival?.requireFood !== false && typeof bot.inventory?.items === 'function') {
      const minFoodPoints = config.survival?.minFoodPoints ?? 20;
      const pts = foodSupply(bot.inventory.items() ?? []);
      if (pts < minFoodPoints) {
        return {
          ok: false,
          hard: false,
          reason: 'food',
          message: `Túi mình chỉ còn ${pts}/${minFoodPoints} điểm đồ ăn, chưa an toàn để ${actionLabel}. Gõ "xác nhận" để vẫn đi, hoặc chuẩn bị đồ ăn trước (lấy từ rương / nung thịt / đưa mình bánh mì).`,
        };
      }
    }

    return { ok: true };
  }

  async function runStepTask(
    taskMeta,
    fn,
    { onAbort = () => bot.pathfinder?.setGoal?.(null), errPrefix = '', onError = null } = {},
    parentSignal = null,
    reply = () => {}
  ) {
    if (parentSignal) {
      if (parentSignal.aborted) throw new Error('Đã hủy');
      const abortHandler = () => {
        try { onAbort(); } catch {}
      };
      parentSignal.addEventListener('abort', abortHandler, { once: true });
      try {
        return await fn(parentSignal);
      } finally {
        parentSignal.removeEventListener('abort', abortHandler);
      }
    }
    stopCurrentTask(taskMeta.reason ?? taskMeta.name);
    const run = tasks.run(taskMeta, fn, { onAbort, priority: taskMeta.priority ?? TASK_TIERS.PLAYER });
    run?.promise?.catch(err => {
      if (!run.signal.aborted && errPrefix) {
        const errMsg = `${errPrefix}: ${err.message}`;
        if (onError) onError(errMsg);
        else reply(errMsg);
      }
    });
    return run;
  }

  async function gotoSafe(goal, signal, { maxCombatRetries = null, resumeCooldownMs = 0 } = {}) {
    let combatRetries = 0;
    let retriedThinkTimeout = false;
    while (!signal?.aborted) {
      let waitedForCombat = false;
      while ((combat.busy || tasks.paused || survival.busy) && !signal?.aborted) {
        if (combat.busy || tasks.paused) waitedForCombat = true;
        await sleep(200);
      }
      if (signal?.aborted) throw new Error('Đã hủy');
      if (resumeCooldownMs > 0 && combat.lastRetreatAt > 0) {
        while (!signal?.aborted && Date.now() - combat.lastRetreatAt < resumeCooldownMs) {
          await sleep(200);
          if (combat.busy || tasks.paused || survival.busy) {
            if (combat.busy || tasks.paused) waitedForCombat = true;
            break;
          }
        }
        if (signal?.aborted) throw new Error('Đã hủy');
        if (combat.busy || tasks.paused || survival.busy) continue;
      }
      if (waitedForCombat) {
        combatRetries++;
        if (maxCombatRetries != null && combatRetries >= maxCombatRetries) {
          throw Object.assign(new Error('quanh đó vẫn còn quái nguy hiểm'), { name: 'CombatBlocked' });
        }
      }
      const startPos = bot.entity?.position;
      const hasGoalCoords = goal && Number.isFinite(goal.x) && Number.isFinite(goal.z);
      const startDist = (startPos && hasGoalCoords)
        ? Math.hypot(startPos.x - goal.x, startPos.z - goal.z)
        : null;
      try {
        await bot.pathfinder.goto(goal);
        return;
      } catch (err) {
        if (signal?.aborted) throw err;
        const interruptedByCombat = combat.busy || tasks.paused || (Date.now() - state.lastCombatEndedAt < 500);
        const interruptedByPause = interruptedByCombat || survival.busy;
        if ((err.name === 'GoalChanged' || err.name === 'PathStopped') && interruptedByPause) {
          if (interruptedByCombat && !combat.busy && !tasks.paused) {
            combatRetries++;
            if (maxCombatRetries != null && combatRetries >= maxCombatRetries) {
              throw Object.assign(new Error('quanh đó vẫn còn quái nguy hiểm'), { name: 'CombatBlocked' });
            }
          }
          continue;
        }
        if (err.name === 'Timeout') {
          const curPos = bot.entity?.position;
          const curDist = (curPos && hasGoalCoords)
            ? Math.hypot(curPos.x - goal.x, curPos.z - goal.z)
            : null;
          if (startDist != null && curDist != null && (startDist - curDist) >= 3) {
            continue;
          }
          if (!retriedThinkTimeout && bot.pathfinder) {
            retriedThinkTimeout = true;
            const prevThink = bot.pathfinder.thinkTimeout;
            bot.pathfinder.thinkTimeout = Math.max(15000, (Number(prevThink) || 5000) * 3);
            try {
              await bot.pathfinder.goto(goal);
              return;
            } catch (retryErr) {
              if (signal?.aborted) throw retryErr;
              err = retryErr;
            } finally {
              if (prevThink === undefined) delete bot.pathfinder.thinkTimeout;
              else bot.pathfinder.thinkTimeout = prevThink;
            }
          }
        }
        throw err;
      }
    }
  }

  async function restockBuildMaterials(spec, signal, reply) {
    const info = await builder.inspect(spec.file);
    const pos = bot.entity?.position;
    if (!info?.materials || !pos) return 0;
    const originPos = { x: pos.x, y: pos.y, z: pos.z };

    const invCounts = new Map();
    for (const item of bot.inventory?.items?.() ?? []) {
      if (item?.name) invCounts.set(item.name, (invCounts.get(item.name) ?? 0) + (item.count ?? 1));
    }

    let totalRestocked = 0;
    for (const [mat, needed] of Object.entries(info.materials)) {
      if (signal?.aborted) throw new Error('Đã hủy');
      const have = invCounts.get(mat) ?? 0;
      let missing = needed - have;
      if (missing <= 0) continue;

      const hits = home.findInChests(mat).filter(h =>
        h.name === mat &&
        h.x != null && h.y != null && h.z != null &&
        Math.hypot(h.x - originPos.x, h.y - originPos.y, h.z - originPos.z) <= 16
      );

      for (const hit of hits) {
        if (missing <= 0) break;
        if (signal?.aborted) throw new Error('Đã hủy');
        await gotoSafe(new goals.GoalGetToBlock(hit.x, hit.y, hit.z), signal);
        const block = bot.blockAt?.(new Vec3(hit.x, hit.y, hit.z));
        if (!block || !CHEST_BLOCK_NAMES.has(block.name)) continue;
        try {
          const res = await home.takeFromChest(block, mat, missing);
          const taken = res?.count ?? 0;
          if (taken > 0) {
            missing -= taken;
            invCounts.set(mat, (invCounts.get(mat) ?? 0) + taken);
            totalRestocked += taken;
          }
        } catch (err) {
          if (signal?.aborted) throw err;
          warnFor('building', `Không lấy được ${mat} từ rương: ${err.message}`);
        }
      }
    }

    if (totalRestocked > 0) {
      await memory.flush();
      reply(`Đã tự lấy thêm ${totalRestocked} vật liệu từ rương gần đây.`);
    }
    return totalRestocked;
  }

  function startGoHomeTask(replyFn, { background = false } = {}) {
    const target = home.get();
    if (!target) return false;
    stopCurrentTask('Lệnh về nhà');
    const run = tasks.run({ name: 've_nha' }, async (signal) => {
      await gotoSafe(new goals.GoalNear(target.x, target.y, target.z, 2), signal);
      replyFn('Đã về tới nhà.');
    }, {
      onAbort: () => bot.pathfinder?.setGoal(null),
      priority: background ? TASK_TIERS.BACKGROUND : TASK_TIERS.PLAYER,
    });
    run?.promise?.catch(err => {
      if (!run.signal.aborted) replyFn(`Không về nhà được: ${err.message}`);
    });
    return true;
  }

  function startDeathRecoveryTask(death, replyFn) {
    if (!death) return false;
    const itemDespawnMs = config?.survival?.itemDespawnMs ?? 300000;
    const check = survival.evaluateDeathRecovery(death, {
      fromPos: bot.entity?.position ?? null,
      currentDimension: bot.game?.dimension ?? null,
      maxAgeMs: itemDespawnMs,
    });
    if (!check.ok) {
      if (check.shouldClear) {
        survival.clearDeath();
        memory.flush().catch(() => {});
      }
      if (check.reason === 'too_far') {
        replyFn(`Chỗ chết quá xa (${Math.round(check.distance)} block) — chạy tới nơi đồ cũng tự biến mất theo cơ chế 5 phút của game nên mình bỏ qua không đi nhặt nữa.`);
      } else if (check.reason === 'will_despawn_on_way') {
        replyFn(`Chỗ chết cách ${Math.round(check.distance)} block nhưng chỉ còn ~${Math.max(1, Math.ceil(check.remainingMs / 1000))}s là hết 5 phút đồ tự biến mất, chạy không kịp nên mình bỏ qua không đi lấy nữa.`);
      } else if (check.reason === 'despawned_time') {
        replyFn('Đồ rơi ở chỗ chết đã quá 5 phút và tự biến mất theo cơ chế game nên mình không quay lại lấy nữa.');
      } else if (check.reason === 'wrong_dimension') {
        replyFn(`Vị trí chết ở chiều không gian khác (${death.dimension}) nên mình chưa tự chạy qua lấy được.`);
      } else {
        replyFn(`Vị trí chết ở ${death.unrecoverableReason || 'vùng nguy hiểm'} làm mất đồ rồi nên mình không quay lại nhặt nữa.`);
      }
      return false;
    }

    stopCurrentTask('Đi nhặt lại đồ sau khi chết');
    replyFn(`Tôi đang chạy tới chỗ chết (${death.x}, ${death.y}, ${death.z}) để nhặt lại đồ.`);
    let abortedForDespawn = false;
    const run = tasks.run({ name: 'nhat_do_chet', ...death }, async (signal) => {
      const despawnWatcher = setInterval(() => {
        if (signal.aborted || abortedForDespawn) return;
        const mid = survival.evaluateDeathRecovery(death, {
          fromPos: bot.entity?.position ?? null,
          maxAgeMs: itemDespawnMs,
        });
        if (!mid.ok && (mid.reason === 'despawned_time' || mid.reason === 'will_despawn_on_way')) {
          abortedForDespawn = true;
          survival.clearDeath();
          ctx.scratchpad?.completeActive?.();
          memory.flush().catch(() => {});
          stopCurrentTask('Đồ chỗ chết đã/sắp biến mất');
          replyFn('Đi đường bị cản lâu quá, không kịp tới trước mốc 5 phút đồ tự biến mất nên mình dừng không đi nhặt nữa.');
        }
      }, 4000);
      despawnWatcher.unref?.();
      try {
        await gotoSafe(new goals.GoalNear(death.x, death.y, death.z, 1.5), signal, {
          maxCombatRetries: 3,
          resumeCooldownMs: 2500,
        });
        await sleep(1500);
        if (signal.aborted) return;
        await ctx.equipment?.maintain?.().catch?.(() => {});
        survival.clearDeath();
        ctx.scratchpad?.completeActive?.();
        await memory.flush();
        replyFn('Đã tới vị trí chết để nhặt lại đồ.');
      } finally {
        clearInterval(despawnWatcher);
      }
    }, { onAbort: () => bot.pathfinder?.setGoal(null) });
    run?.promise?.catch(err => {
      if (run.signal.aborted || abortedForDespawn) return;
      if (err.name === 'CombatBlocked') {
        replyFn(`Quanh chỗ chết (${death.x}, ${death.y}, ${death.z}) vẫn còn quái nguy hiểm nên mình tạm dừng nhặt đồ; khi nào an toàn bạn gọi "nhặt đồ chết" nhé.`);
        return;
      }
      replyFn(`Chưa nhặt lại được đồ: ${err.message}`);
    });
    return true;
  }

  return {
    stopCurrentTask,
    checkWorkReadiness,
    runStepTask,
    gotoSafe,
    restockBuildMaterials,
    startGoHomeTask,
    startDeathRecoveryTask,
  };
}
