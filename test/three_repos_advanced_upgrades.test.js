import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { Vec3 } from 'vec3';
import {
  AnimalSightingsTracker,
  attachGhostBlockResync,
  installSafeDoorNavigation,
  isHoglinPacified,
  probeGhostBlocksAround,
  scanSculkDanger,
  tameNearbyWolf,
} from '../src/world_awareness.js';
import { CombatController } from '../src/combat/index.js';
import {
  attack,
  findIncomingProjectiles,
  hasProtectedInShotLine,
  hasProtectedSweepAllyNear,
  shootBow,
} from '../src/combat/micro_control.js';
import { SurvivalManager, recordWaterTrap } from '../src/survival.js';
import { planBatchCraftDependencies } from '../src/crafting_recipes.js';
import { MiningFarmingManager } from '../src/mining_farming.js';
import { CommandRouter } from '../src/commands.js';
import { createBotSession } from '../src/session.js';
import { createDashboardBridge } from '../src/session/dashboard_bridge.js';
import { createTaskHelpers } from '../src/session/task_helpers.js';
import { Memory } from '../src/memory.js';
import { TaskCoordinator } from '../src/tasks.js';
import { DEFAULT_CONFIG } from '../src/config.js';

const require = createRequire(import.meta.url);
const mfReq = createRequire(require.resolve('mineflayer/package.json'));
const realRegistry = mfReq('prismarine-registry')('1.21.1');

function pos(x, y, z) {
  return new Vec3(x, y, z);
}

test('ghost-block resync probes with harmless hand on repeated forcedMove and refuses unsafe items', () => {
  const writes = [];
  const bot = new EventEmitter();
  bot.entity = { position: pos(0.5, 64, 0.5), eyeHeight: 1.62 };
  bot.inventory = { slots: new Array(46).fill(null) };
  bot.heldItem = { name: 'cobblestone', count: 8 };
  bot._client = { write: (name, pkt) => writes.push({ name, pkt }) };
  bot.blockAt = (p) => {
    const x = Math.floor(p.x);
    const y = Math.floor(p.y);
    const z = Math.floor(p.z);
    if (y === 63 && x === 0 && z === 0) return { name: 'stone', boundingBox: 'block', position: pos(x, y, z) };
    return { name: 'air', type: 0, boundingBox: 'empty', position: pos(x, y, z) };
  };

  // Holding cobblestone & no shield -> unsafe main hand must NOT place blocks
  bot.inventory.slots[45] = { name: 'dirt', count: 1 };
  assert.equal(probeGhostBlocksAround(bot).skipped, 'unsafe_hand');
  assert.equal(writes.length, 0);

  // Empty off-hand -> safe to probe via hand=1 after 3 forcedMove rubberbands
  bot.inventory.slots[45] = null;
  let clock = 1000;
  const handle = attachGhostBlockResync(bot, { threshold: 3, nowFn: () => clock });
  bot.emit('forcedMove');
  clock += 500;
  bot.emit('forcedMove');
  assert.equal(writes.length, 0);
  clock += 500;
  bot.emit('forcedMove');
  assert.ok(writes.length > 0);
  assert.equal(writes[0].name, 'block_place');
  assert.equal(writes[0].pkt.hand, 1);
  handle.detach();
});

test('installSafeDoorNavigation normalizes doorway path y and does not close already-open doors', async () => {
  const bot = new EventEmitter();
  bot.registry = realRegistry;
  let openState = true;
  let clicked = 0;
  let refreshedGoal = 0;
  const fakeGoal = { x: 5, y: 64, z: 0 };
  bot.pathfinder = {
    goal: fakeGoal,
    setGoal: (g) => { if (g === fakeGoal) refreshedGoal++; },
  };
  bot.blockAt = (p) => ({
    name: 'oak_door',
    position: pos(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)),
    getProperties: () => ({ half: 'lower', facing: 'north', open: openState }),
  });
  bot.activateBlock = async () => { clicked++; openState = !openState; };

  const nav = installSafeDoorNavigation(bot);
  const pathRes = { path: [{ x: 2, y: 65.5, z: 3, doorway: { x: 2, y: 64, z: 3 } }] };
  bot.emit('path_update', pathRes);
  assert.equal(pathRes.path[0].y, 64);

  // Already-open door: must NOT click to slam shut, should refresh goal
  await bot.activateBlock(bot.blockAt(pos(2, 64, 3)));
  assert.equal(clicked, 0);
  assert.equal(refreshedGoal, 1);

  // Closed door: clicks once to open
  openState = false;
  await bot.activateBlock(bot.blockAt(pos(2, 64, 3)));
  assert.equal(clicked, 1);
  nav.detach();
});

test('CombatController blocks incoming closing projectiles, ignores stuck arrows, and sneaks on cliff edges', async () => {
  const actions = [];
  const slots = new Array(46).fill(null);
  slots[45] = { name: 'shield', count: 1 };
  const bot = {
    health: 20,
    food: 20,
    entity: { position: pos(0.5, 64, 0.5), onGround: true, velocity: { x: 0, y: 0, z: 0 } },
    inventory: { slots, items: () => [slots[45]] },
    players: {},
    blockAt: (p) => {
      if (Math.floor(p.x) === 0 && Math.floor(p.y) === 63 && Math.floor(p.z) === 0) {
        return { name: 'stone', boundingBox: 'block' };
      }
      return { name: 'air', type: 0, boundingBox: 'empty' };
    },
    lookAt: async (p) => actions.push(['look', Math.round(p.x)]),
    activateItem: (offHand) => actions.push(['activate', offHand]),
    deactivateItem: () => actions.push(['deactivate']),
    setControlState: (k, v) => actions.push(['ctrl', k, v]),
    entities: {
      10: { id: 10, name: 'small_fireball', position: pos(6, 65.5, 0.5), velocity: { x: -0.9, y: 0, z: 0 } },
    },
  };

  const combat = new CombatController(bot, { combat: { enabled: true } }, { equipment: { armorMitigation: () => 0 } });
  combat.start();
  await combat.tick({ owner: 'araslime' });
  assert.ok(actions.some(([a, k, v]) => a === 'ctrl' && k === 'sneak' && v === true));
  assert.ok(actions.some(([a, off]) => a === 'activate' && off === true));

  // Stuck old arrow > 1s ago with zero velocity must NOT trigger shield
  const stuckArrow = { id: 20, name: 'arrow', position: pos(2, 64.5, 0.5), velocity: { x: 0, y: 0, z: 0 }, _projFirstSeenAt: 1000 };
  bot.entities = { 20: stuckArrow };
  assert.equal(findIncomingProjectiles(bot, { now: 2500 }).length, 0);
  combat.stop();
});

test('attack swaps off sword before sweep near pet/villager, and shootBow holds fire when ally is in line', async () => {
  const equipped = [];
  const attacked = [];
  let bowShots = 0;
  const sword = { name: 'iron_sword', count: 1 };
  const axe = { name: 'iron_axe', count: 1 };
  const bow = { name: 'bow', count: 1 };
  const wolfKeyIdx = (realRegistry.entitiesByName?.wolf?.metadataKeys ?? []).indexOf('flags');
  const tamedMeta = [];
  if (wolfKeyIdx >= 0) tamedMeta[wolfKeyIdx] = 0x04;

  const zombie = { id: 1, name: 'zombie', type: 'mob', position: pos(2, 64, 0) };
  const petWolf = { id: 2, name: 'wolf', position: pos(3, 64, 0.5), metadata: tamedMeta };
  const owner = { id: 3, type: 'player', username: 'araslime', position: pos(1, 64, 0) };

  const bot = {
    heldItem: sword,
    registry: realRegistry,
    entity: { position: pos(0, 64, 0), onGround: true, eyeHeight: 1.62 },
    entities: { 1: zombie, 2: petWolf, 3: owner },
    inventory: { items: () => [sword, axe, bow], slots: new Array(46).fill(null) },
    getControlState: () => false,
    equip: async (item) => {
      equipped.push(item.name);
      bot.heldItem = item;
    },
    attack: async (t) => attacked.push(t.id),
    lookAt: async () => {},
    activateItem: () => { bowShots++; },
    deactivateItem: () => {},
  };

  assert.equal(hasProtectedSweepAllyNear(bot, zombie, owner), true);
  assert.equal(hasProtectedInShotLine(bot, zombie, owner), true);

  const ctx = {
    bot,
    lastAttackAt: 0,
    lastWeaponEquipAt: 0,
    bowChargeMs: 10,
    equipment: null,
    _findInventoryItem: (pred) => bot.inventory.items().find((i) => pred(i.name)) ?? null,
    isEating: () => false,
  };

  await attack(ctx, zombie, { owner });
  assert.deepEqual(equipped, ['iron_axe']);
  assert.deepEqual(attacked, [1]);

  await shootBow(ctx, zombie, bow, owner);
  assert.equal(bowShots, 0);
});

test('Nether Piglin gold guard, Hoglin warped_fungus pacification, and Sculk sneak detection work', async () => {
  // 1. Piglin watching skips nether_gold_ore in gather()
  let dugCount = 0;
  const gatherBot = {
    game: { dimension: 'the_nether' },
    registry: realRegistry,
    entity: { position: pos(0, 64, 0) },
    entities: {
      1: { id: 1, name: 'piglin', position: pos(4, 64, 0) },
    },
    inventory: { items: () => [{ name: 'iron_pickaxe', count: 1 }], emptySlotCount: () => 20 },
    findBlocks: () => [pos(2, 64, 0)],
    blockAt: (p) => {
      if (Math.floor(p.x) === 2 && Math.floor(p.y) === 64 && Math.floor(p.z) === 0) {
        return { name: 'nether_gold_ore', type: realRegistry.blocksByName.nether_gold_ore.id, position: pos(2, 64, 0) };
      }
      return { name: 'air', type: 0, boundingBox: 'empty' };
    },
    collectBlock: { collect: async () => { dugCount++; } },
  };
  const s = new SurvivalManager(gatherBot);
  const got = await s.gather('quặng vàng', 1);
  assert.equal(got, 0);
  assert.equal(dugCount, 0);

  // 2. Hoglin within 8x4 of warped_fungus is pacified
  const netherBot = {
    registry: realRegistry,
    entity: { position: pos(0, 64, 0) },
    findBlocks: ({ matching }) => {
      const fid = realRegistry.blocksByName.warped_fungus.id;
      return matching.includes(fid) ? [pos(5, 64, 2)] : [];
    },
  };
  assert.equal(isHoglinPacified(netherBot, { id: 9, name: 'hoglin', position: pos(3, 64, 1) }), true);

  // 3. Sculk sensor + shrieker within 8m triggers sneak advisory
  const sculkBot = {
    registry: realRegistry,
    entity: { position: pos(0, 64, 0) },
    findBlocks: ({ matching }) => {
      if (matching.includes(realRegistry.blocksByName.sculk_sensor.id)) return [pos(4, 64, 0)];
      if (matching.includes(realRegistry.blocksByName.sculk_shrieker.id)) return [pos(6, 64, 0)];
      return [];
    },
    blockAt: () => ({ name: 'sculk_shrieker', getProperties: () => ({ can_summon: true }) }),
  };
  const sculk = scanSculkDanger(sculkBot);
  assert.equal(sculk.withinHearing, true);
  assert.equal(sculk.shouldSneak, true);
});

test('water-trap records 2nd drop to keepOut and fills hole; batch craft shares table & logs', async () => {
  const placed = [];
  const goalCleared = [];
  const bot = {
    entity: { position: pos(10.5, 64, 10.5) },
    inventory: { items: () => [{ name: 'cobblestone', count: 8 }] },
    pathfinder: { setGoal: (g) => goalCleared.push(g) },
    blockAt: (p) => {
      if (Math.floor(p.y) === 63) return { name: 'stone', boundingBox: 'block', position: p };
      if (Math.floor(p.y) === 64) return { name: 'water', boundingBox: 'empty', position: p };
      return { name: 'air', type: 0, boundingBox: 'empty' };
    },
    equip: async () => {},
    placeBlock: async (below) => placed.push(below.position.y),
  };
  const surv = new SurvivalManager(bot);
  await recordWaterTrap(surv, pos(10.5, 64, 10.5), 1000);
  assert.equal((bot._waterKeepOut ?? []).length, 0);

  await recordWaterTrap(surv, pos(10.5, 64, 10.5), 15000);
  assert.equal(bot._waterKeepOut.length, 1);
  assert.equal(placed.length, 1);
  assert.equal(goalCleared[0], null);

  // Batch craft iron_helmet (5 iron) + iron_boots (4 iron) + shield (1 iron + 6 planks)
  // Uses single crafting_table and shared planks calculation rather than duplicating tables
  const batch = planBatchCraftDependencies(
    [
      { target: 'iron_helmet', count: 1 },
      { target: 'iron_boots', count: 1 },
      { target: 'shield', count: 1 },
    ],
    [{ name: 'oak_log', count: 3 }]
  );
  const tableCrafts = batch.steps.filter((s) => s.action === 'craft' && s.item === 'crafting_table');
  assert.equal(tableCrafts.length, 1);
  assert.equal(batch.missing.find((m) => m.item === 'raw_iron')?.count, 10);
  assert.equal(batch.coalNeeded, 2);
});

test('AnimalSightingsTracker + non-lethal shearNearbySheep + tameNearbyWolf + shear/tame commands', async () => {
  const router = new CommandRouter();
  assert.deepEqual(router.parse('cắt 4 lông cừu'), { type: 'shear_sheep', count: 4 });
  assert.deepEqual(router.parse('thuần hóa sói'), { type: 'tame_wolf' });

  const woolIdx = (realRegistry.entitiesByName?.sheep?.metadataKeys ?? []).indexOf('wool');
  const wolfFlagsIdx = (realRegistry.entitiesByName?.wolf?.metadataKeys ?? []).indexOf('flags');
  const sheepMeta = [];
  if (woolIdx >= 0) sheepMeta[woolIdx] = 0; // woolly
  const wolfMeta = [];
  if (wolfFlagsIdx >= 0) wolfMeta[wolfFlagsIdx] = 0; // wild

  const tracker = new AnimalSightingsTracker({ minRecordIntervalMs: 0 });
  const inv = [{ name: 'iron_ingot', count: 2 }, { name: 'bone', count: 3 }];
  const bot = {
    registry: realRegistry,
    game: { dimension: 'overworld' },
    entity: { position: pos(0, 64, 0) },
    entities: {
      1: { id: 1, name: 'sheep', position: pos(2, 64, 0), metadata: sheepMeta },
      2: { id: 2, name: 'wolf', position: pos(2, 64, 1), metadata: wolfMeta },
    },
    inventory: { items: () => inv, slots: new Array(46).fill(null) },
    equip: async () => {},
    lookAt: async () => {},
    useOn: (target) => {
      if (target.name === 'sheep') {
        if (woolIdx >= 0) sheepMeta[woolIdx] = 0x10; // sheared!
        inv.push({ name: 'white_wool', count: 2 });
      }
      if (target.name === 'wolf') {
        if (wolfFlagsIdx >= 0) wolfMeta[wolfFlagsIdx] = 0x04; // tamed!
      }
    },
  };

  tracker.record(bot, 1000, { force: true });
  assert.equal(tracker.findNearest('sheep', pos(0, 64, 0), 'overworld', { requireWoolly: true, now: 1000 })?.count, 1);

  const mining = new MiningFarmingManager(bot, {}, {
    sightings: tracker,
    crafting: {
      craftItem: async (name) => {
        inv.push({ name, count: 1 });
        return { name, count: 1 };
      },
    },
    seedWaitMs: 0,
  });
  const shearRes = await mining.shearNearbySheep(2);
  assert.equal(shearRes.ok, true);
  assert.equal(shearRes.shorn, 1);
  assert.equal(shearRes.woolGained, 2);

  const tameRes = await tameNearbyWolf(bot, { retryDelayMs: 5 });
  assert.equal(tameRes.ok, true);
  assert.equal(tameRes.tamed, true);
});

test('worldEpoch rejects stale mc_plan_execute and gotoSafe retries partial/thinkTimeout progress', async () => {
  // 1. worldEpoch stale-plan guard
  const state = { sessionId: 's1', worldEpoch: 2, connected: true, disconnected: false, lastApiActionAt: 0 };
  const bridge = createDashboardBridge({
    bot: { username: 'bot', entity: { position: pos(0, 64, 0) }, inventory: { items: () => [], slots: new Array(46).fill(null) } },
    config: DEFAULT_CONFIG,
    llm: {},
    memory: new Memory({ autoSaveMs: 0 }),
    tasks: new TaskCoordinator({ log: () => {} }),
    equipment: { status: () => ({ equipped: {} }) },
    home: { get: () => null, listChestInventory: () => ({}) },
    combat: { busy: false },
    stateMachine: { snapshot: () => ({ state: 'IDLE' }) },
    watchdog: { status: () => ({}) },
    state,
  });
  const staleRes = await bridge.onPlanExecute({
    goal: 'Old plan from before Nether portal',
    steps: [{ type: 'say', message: 'hi' }],
    expectedEpoch: 1,
  });
  assert.equal(staleRes.ok, false);
  assert.equal(staleRes.status, 409);
  assert.equal(staleRes.reason, 'STALE_EPOCH');

  // 2. gotoSafe partial-path retry on Timeout when moved >= 3m closer
  let gotoCalls = 0;
  const fakeBot = {
    entity: { position: pos(0, 64, 0) },
    pathfinder: {
      thinkTimeout: 5000,
      goto: async () => {
        gotoCalls += 1;
        if (gotoCalls === 1) {
          fakeBot.entity.position = pos(5, 64, 0);
          throw Object.assign(new Error('Took too long'), { name: 'Timeout' });
        }
      },
    },
  };
  const helpers = createTaskHelpers({
    bot: fakeBot,
    config: DEFAULT_CONFIG,
    tasks: { paused: false },
    combat: { busy: false, lastRetreatAt: 0 },
    survival: { busy: false },
    state: { lastCombatEndedAt: 0 },
  });
  await helpers.gotoSafe({ x: 20, y: 64, z: 0 });
  assert.equal(gotoCalls, 2);
});
