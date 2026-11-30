import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';

import { extractPotionEffectInfo, isBeneficialPotion } from '../src/survival/constants.js';
import { SurvivalManager } from '../src/survival.js';
import { EquipmentManager, getEnchantmentBonus } from '../src/equipment.js';
import { isSecondaryMultiBlockPart, loadBlueprint } from '../src/building/blueprint_loader.js';
import { markOwnPlacedBlock, isOwnPlacedBlock } from '../src/world_awareness.js';
import { CompanionMovements } from '../src/session/task_helpers.js';
import { CombatController } from '../src/combat/index.js';
import { findChargingShooters, getOffhandShieldStatus, isServerShieldRaised } from '../src/combat/micro_control.js';
import {
  barterWithPiglins,
  breedNearbyAnimals,
  enchantEquippedOrCarried,
  safeOpenVillager,
  tradeWithNearbyVillager,
} from '../src/coop_mechanics.js';
import { CommandRouter } from '../src/commands.js';
import { ActionLedger } from '../src/action_ledger.js';
import { buildExecutableOptions } from '../src/executable_options.js';
import { DashboardServer } from '../src/dashboard/index.js';
import { createDashboardBridge } from '../src/session/dashboard_bridge.js';
import { TaskCoordinator } from '../src/tasks.js';
import { Memory } from '../src/memory.js';
import { DEFAULT_CONFIG } from '../src/config.js';

const require = createRequire(import.meta.url);
const mfReq = createRequire(require.resolve('mineflayer/package.json'));
const realRegistry = mfReq('prismarine-registry')('1.21.1');

function pos(x, y, z) {
  return new Vec3(x, y, z);
}

test('1.21+ extractPotionEffectInfo reads componentMap & splash_potion, and emergencyHeal throws splash_potion downward', async () => {
  const fireResDrink = {
    name: 'potion',
    componentMap: new Map([['potion_contents', { data: { potionId: 11 } }]]),
  };
  const healingSplash = {
    name: 'splash_potion',
    componentMap: new Map([['potion_contents', { data: { potionId: 21 } }]]),
  };
  const regenPotion = {
    name: 'potion',
    componentMap: new Map([['potion_contents', { data: { potion: 'minecraft:regeneration' } }]]),
  };
  const poisonPotion = {
    name: 'splash_potion',
    componentMap: new Map([['potion_contents', { data: { potion: 'minecraft:poison' } }]]),
  };

  assert.deepEqual(extractPotionEffectInfo(fireResDrink), { kind: 'drink', effect: 'fire_resistance' });
  assert.deepEqual(extractPotionEffectInfo(healingSplash), { kind: 'splash', effect: 'healing' });
  assert.deepEqual(extractPotionEffectInfo(regenPotion), { kind: 'drink', effect: 'regeneration' });
  assert.equal(extractPotionEffectInfo(poisonPotion), null);

  assert.equal(isBeneficialPotion(fireResDrink, { fireOnly: true }), true);
  assert.equal(isBeneficialPotion(healingSplash, { fireOnly: true }), false);
  assert.equal(isBeneficialPotion(healingSplash), true);
  assert.equal(isBeneficialPotion(poisonPotion), false);

  const actions = [];
  const bot = {
    health: 6,
    entity: { position: pos(0, 64, 0), yaw: 0, isInLava: false },
    inventory: {
      items: () => [
        { name: 'golden_apple', count: 2 },
        healingSplash,
      ],
    },
    blockAt: () => ({ name: 'air' }),
    equip: async (item, dest) => actions.push(['equip', item.name, dest]),
    look: async (yaw, pitch) => actions.push(['look', Number(pitch.toFixed(2))]),
    activateItem: (offHand) => actions.push(['activate', offHand]),
    consume: async () => actions.push(['consume']),
  };
  const survival = new SurvivalManager(bot, { ...DEFAULT_CONFIG });
  const healed = await survival.emergencyHeal();

  assert.equal(healed, true);
  assert.deepEqual(actions, [
    ['equip', 'splash_potion', 'hand'],
    ['look', Number((-Math.PI / 2).toFixed(2))],
    ['activate', false],
  ]);
});

test('1.21+ componentMap enchantments boost item score and retain Infinity bow, and blueprint loader deduplicates doors/beds', async () => {
  const sharpSword = {
    name: 'iron_sword',
    componentMap: new Map([['enchantments', { data: { enchantments: [{ id: 'minecraft:sharpness', level: 4 }] } }]]),
  };
  const plainSword = { name: 'iron_sword' };
  assert.ok(getEnchantmentBonus(sharpSword) > getEnchantmentBonus(plainSword));

  const infinityBow = {
    name: 'bow',
    componentMap: new Map([['enchantments', { data: { enchantments: [{ id: 'minecraft:infinity', level: 1 }] } }]]),
  };
  let equippedBow = null;
  const bot = {
    entity: { position: pos(0, 64, 0) },
    inventory: {
      slots: new Array(46).fill(null),
      items: () => [infinityBow],
    },
    equip: async (item) => { equippedBow = item; },
  };
  const equipment = new EquipmentManager(bot, { ...DEFAULT_CONFIG });
  const equipRes = await equipment.equipWeaponForSituation({ preferRanged: true, distance: 12 });
  assert.equal(equipRes.equipped, true);
  assert.equal(equipRes.reason, 'ranged');
  assert.equal(equippedBow, infinityBow);

  assert.equal(isSecondaryMultiBlockPart('oak_door', { half: 'upper' }), true);
  assert.equal(isSecondaryMultiBlockPart('oak_door', { half: 'lower' }), false);
  assert.equal(isSecondaryMultiBlockPart('red_bed', { part: 'head' }), true);
  assert.equal(isSecondaryMultiBlockPart('red_bed', { part: 'foot' }), false);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bot-bp-dedup-'));
  try {
    const bpPath = path.join(tmpDir, 'hut.json');
    await fs.writeFile(bpPath, JSON.stringify({
      size: [3, 3, 3],
      blocks: [
        { x: 1, y: 0, z: 0, name: 'oak_door', properties: { half: 'lower', facing: 'north' } },
        { x: 1, y: 1, z: 0, name: 'oak_door', properties: { half: 'upper', facing: 'north' } },
        { x: 0, y: 0, z: 1, name: 'red_bed', properties: { part: 'foot', facing: 'east' } },
        { x: 1, y: 0, z: 1, name: 'red_bed', properties: { part: 'head', facing: 'east' } },
        { x: 2, y: 0, z: 2, name: 'oak_planks', properties: {} },
      ],
    }));
    const loaded = await loadBlueprint(bpPath);
    assert.equal(loaded.blueprint.blocks.length, 3);
    assert.deepEqual(loaded.blueprint.materials, { oak_door: 1, red_bed: 1, oak_planks: 1 });
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('CompanionMovements handles doors, Nether parkour disable, abyss/lava bridge guard, OwnBlockRegistry, and shallow puddle exclusion', async () => {
  const doorId = realRegistry.blocksByName.oak_door.id;
  const airId = realRegistry.blocksByName.air.id;
  const stoneId = realRegistry.blocksByName.stone.id;
  const lavaId = realRegistry.blocksByName.lava.id;
  const waterId = realRegistry.blocksByName.water.id;

  const makeBlk = (id, name, x, y, z, { physical = true, safe = false, liquid = false, open = false } = {}) => ({
    type: id,
    name,
    position: pos(x, y, z),
    physical,
    safe,
    liquid,
    boundingBox: physical ? 'block' : 'empty',
    shapes: physical ? [[0, 0, 0, 1, 1, 1]] : [],
    _properties: { open },
    getProperties() { return { open }; },
  });

  const grid = new Map();
  const key = (x, y, z) => `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
  // Floor at y=63 around (0..2, 63, 0), closed wooden door at (1, 64, 0)
  for (let x = -1; x <= 2; x++) {
    grid.set(key(x, 63, 0), makeBlk(stoneId, 'stone', x, 63, 0, { physical: true, safe: false }));
  }
  grid.set(key(0, 64, 0), makeBlk(airId, 'air', 0, 64, 0, { physical: false, safe: true }));
  grid.set(key(0, 65, 0), makeBlk(airId, 'air', 0, 65, 0, { physical: false, safe: true }));
  grid.set(key(1, 64, 0), makeBlk(doorId, 'oak_door', 1, 64, 0, { physical: false, safe: true, open: false }));
  grid.set(key(1, 65, 0), makeBlk(doorId, 'oak_door', 1, 65, 0, { physical: false, safe: true, open: false }));
  // Lava pit at x=5..6
  grid.set(key(5, 64, 0), makeBlk(airId, 'air', 5, 64, 0, { physical: false, safe: true }));
  grid.set(key(6, 64, 0), makeBlk(airId, 'air', 6, 64, 0, { physical: false, safe: true }));
  grid.set(key(6, 63, 0), makeBlk(airId, 'air', 6, 63, 0, { physical: false, safe: true }));
  grid.set(key(6, 62, 0), makeBlk(lavaId, 'lava', 6, 62, 0, { physical: false, safe: false, liquid: true }));

  const bot = {
    registry: realRegistry,
    version: '1.21.1',
    game: { dimension: 'minecraft:the_nether' },
    entity: { position: pos(0.5, 64, 0.5), isInWater: false, isInLava: false, onGround: true },
    inventory: { items: () => [] },
    blockAt: (p) => grid.get(key(p.x, p.y, p.z)) ?? makeBlk(airId, 'air', Math.floor(p.x), Math.floor(p.y), Math.floor(p.z), { physical: false, safe: true }),
    blockInSight: () => null,
    _waterKeepOut: [{ until: Date.now() + 60_000, cells: new Set(['0,64,2']) }],
  };

  const mv = new CompanionMovements(bot);
  assert.equal(mv.blocksCantBreak.has(doorId), true);
  mv.allowParkour = true;
  assert.equal(mv.allowParkour, false, 'allowParkour stays false in Nether');
  bot.game.dimension = 'minecraft:overworld';
  assert.equal(mv.allowParkour, true);

  // Door forward step emits useOne + doorway
  const doorNeighbors = [];
  mv.getMoveForward({ x: 0, y: 64, z: 0, remainingBlocks: 8 }, { x: 1, z: 0 }, doorNeighbors);
  assert.equal(doorNeighbors.length, 1);
  assert.equal(doorNeighbors[0].toPlace[0].useOne, true);
  assert.deepEqual(doorNeighbors[0].doorway, { x: 1, y: 64, z: 0 });

  // Bridging over lava pit is refused
  const lavaNeighbors = [];
  mv.getMoveForward({ x: 5, y: 64, z: 0, remainingBlocks: 8 }, { x: 1, z: 0 }, lavaNeighbors);
  assert.equal(lavaNeighbors.length, 0);

  // OwnBlockRegistry unlocks safeToBreak on own placed blocks
  const ownPos = pos(3, 64, 0);
  markOwnPlacedBlock(bot, ownPos);
  assert.equal(isOwnPlacedBlock(bot, ownPos), true);
  assert.equal(mv.safeToBreak({ name: 'chest', position: ownPos, diggable: true }), true);

  // _waterKeepOut exclusionAreasStep gives weight 100
  bot.game.dimension = 'minecraft:the_nether';
  assert.equal(mv.exclusionStep({ position: pos(0, 64, 2) }), 100);

  // Shallow 1-block puddle (feet water, head air, not drowning) does NOT trigger recordWaterTrap
  grid.set(key(0, 64, 0), makeBlk(waterId, 'water', 0, 64, 0, { physical: false, safe: false, liquid: true }));
  grid.set(key(0, 65, 0), makeBlk(airId, 'air', 0, 65, 0, { physical: false, safe: true }));
  bot.entity.isInWater = true;
  bot.oxygenLevel = 20;
  bot._waterKeepOut = [];
  bot.jumpTicks = 0;
  bot.setControlState = () => {};
  const survival = new SurvivalManager(bot, { ...DEFAULT_CONFIG });
  await survival.handleHazards();
  assert.equal(bot._waterKeepOut.length, 0);
});

test('Combat syncs server shield metadata[8], checks shield durability wear, and pre-raises against charging shooters', async () => {
  const skeleton = {
    id: 11,
    name: 'skeleton',
    type: 'mob',
    isValid: true,
    position: pos(8, 64, 0),
    metadata: { 8: 0x01 },
  };
  const blaze = {
    id: 12,
    name: 'blaze',
    type: 'mob',
    isValid: true,
    position: pos(10, 64, 0),
    metadata: { 0: 0x00, 16: 0x01 },
  };
  const passiveCow = {
    id: 13,
    name: 'cow',
    type: 'mob',
    isValid: true,
    position: pos(5, 64, 0),
    metadata: { 8: 0x01 },
  };

  let shieldActivated = 0;
  const slots = new Array(46).fill(null);
  slots[45] = { name: 'shield', maxDurability: 336, durabilityUsed: 320 }; // 16 durability left <= 18
  const bot = {
    entity: {
      position: pos(0, 64, 0),
      velocity: pos(0, 0, 0),
      metadata: { 8: 0x00 },
      isInWater: false,
      onGround: true,
    },
    inventory: {
      slots,
      items: () => [{ name: 'shield', maxDurability: 336, durabilityUsed: 320 }],
    },
    heldItem: { name: 'iron_sword' },
    entities: { 11: skeleton, 12: blaze, 13: passiveCow },
    blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
    activateItem: (offHand) => {
      if (offHand) shieldActivated += 1;
    },
    deactivateItem: () => {},
    lookAt: async () => {},
  };

  assert.equal(isServerShieldRaised(bot, true), false);
  bot.entity.metadata[8] = 0x03;
  assert.equal(isServerShieldRaised(bot, false), true);
  bot.entity.metadata[8] = 0x00;

  const wear = getOffhandShieldStatus(bot);
  assert.equal(wear.held, true);
  assert.equal(wear.left, 16);
  assert.equal(wear.criticalWear, true);

  const shooters = findChargingShooters(bot, { maxDistance: 20 });
  assert.deepEqual(shooters.map((e) => e.id), [11, 12]);

  const logs = [];
  const combat = new CombatController(bot, { ...DEFAULT_CONFIG }, { log: (m) => logs.push(m) });
  combat.start();
  combat.shieldActive = true; // Stale client state while server metadata[8] === 0
  await combat.tick({});
  combat.stop();
  assert.ok(shieldActivated >= 1, 'CombatController pre-raises shield against charging shooter');
  assert.ok(logs.some((m) => m.includes('Khiên sắp vỡ')), 'CombatController warns on low shield durability');
});

test('Co-op mechanics & commands handle breeding, Piglin barter gold guard, safeOpenVillager, trading, and enchanting', async () => {
  const router = new CommandRouter();
  assert.deepEqual(router.parse('nhân giống bò'), { type: 'breed_animals', species: 'bo' });
  assert.deepEqual(router.parse('đổi đồ piglin 4'), { type: 'barter_piglin', count: 4 });
  assert.deepEqual(router.parse('giao dịch dân làng mending'), { type: 'trade_villager', target: 'mending' });
  assert.deepEqual(router.parse('phù phép'), { type: 'enchant_gear' });

  // Breeding
  const usedOn = [];
  const breedBot = {
    entity: { position: pos(0, 64, 0) },
    inventory: { items: () => [{ name: 'wheat', count: 4 }] },
    entities: {
      1: { id: 1, name: 'cow', position: pos(1.5, 64, 0), isBaby: false },
      2: { id: 2, name: 'cow', position: pos(2.0, 64, 0), isBaby: false },
    },
    equip: async () => {},
    lookAt: async () => {},
    useOn: (e) => usedOn.push(e.id),
  };
  const breedRes = await breedNearbyAnimals(breedBot, 'bò', { feedDelayMs: 0 });
  assert.deepEqual(breedRes, { ok: true, species: 'cow', fed: 2 });
  assert.deepEqual(usedOn, [1, 2]);

  // Piglin barter refuses without gold armor, then succeeds with golden_helmet worn
  const tossed = [];
  const slots = new Array(46).fill(null);
  const piglinBot = {
    game: { dimension: 'minecraft:the_nether' },
    entity: { position: pos(0, 64, 0) },
    inventory: {
      slots,
      items: () => [{ name: 'gold_ingot', type: 266, count: 6 }],
    },
    entities: {
      9: { id: 9, name: 'piglin', position: pos(2, 64, 0), isBaby: false },
    },
    lookAt: async () => {},
    toss: async (type, meta, count) => tossed.push({ type, count }),
  };
  const blockedBarter = await barterWithPiglins(piglinBot, { maxIngots: 4, admireWaitMs: 5 });
  assert.deepEqual(blockedBarter, { ok: false, reason: 'NEED_GOLD_ARMOR' });

  slots[5] = { name: 'golden_helmet', count: 1 };
  const okBarter = await barterWithPiglins(piglinBot, { maxIngots: 4, admireWaitMs: 5 });
  assert.equal(okBarter.ok, true);
  assert.equal(okBarter.goldThrown, 4);
  assert.deepEqual(tossed, [{ type: 266, count: 4 }]);

  // safeOpenVillager removes dangling packet listeners on error without crashing
  const fakeClient = new EventEmitter();
  const crashBot = {
    _client: fakeClient,
    openVillager: async () => {
      fakeClient.on('MC|TrList', () => {});
      throw new Error('villager protocol mismatch');
    },
  };
  await assert.rejects(() => safeOpenVillager(crashBot, { id: 5 }), /villager protocol mismatch/);
  assert.equal(fakeClient.listenerCount('MC|TrList'), 0);

  // tradeWithNearbyVillager executes matching offer
  const tradedCalls = [];
  let winClosed = false;
  const tradeBot = {
    registry: realRegistry,
    entity: { position: pos(0, 64, 0) },
    inventory: { items: () => [{ name: 'emerald', count: 8 }] },
    entities: {
      21: { id: 21, name: 'villager', position: pos(2, 64, 0), isBaby: false },
    },
    openVillager: async () => ({
      trades: [
        {
          tradeDisabled: false,
          nbTradeUses: 0,
          maximumNbTradeUses: 12,
          inputItem1: { name: 'emerald', count: 5 },
          outputItem: { name: 'ender_pearl', count: 1 },
        },
      ],
      close: () => { winClosed = true; },
    }),
    trade: async (win, idx, qty) => tradedCalls.push({ idx, qty }),
  };
  const tradeRes = await tradeWithNearbyVillager(tradeBot, { wantItem: 'ender_pearl' });
  assert.equal(tradeRes.ok, true);
  assert.equal(tradeRes.kind, 'buy');
  assert.deepEqual(tradedCalls, [{ idx: 0, qty: 1 }]);
  assert.equal(winClosed, true);

  // enchantEquippedOrCarried
  const enchantLog = [];
  const unenchantedSword = { name: 'diamond_sword', count: 1 };
  const lapisItem = { name: 'lapis_lazuli', count: 5 };
  const enchantBot = {
    registry: realRegistry,
    experience: { level: 30 },
    entity: { position: pos(0, 64, 0) },
    inventory: { slots: new Array(46).fill(null), items: () => [unenchantedSword, lapisItem] },
    findBlocks: () => [pos(2, 64, 0)],
    blockAt: () => ({ name: 'enchanting_table', position: pos(2, 64, 0) }),
    openEnchantmentTable: async () => ({
      slots: [null, null],
      enchantments: [{ level: 5 }, { level: 12 }, { level: 24 }],
      items: () => [unenchantedSword, lapisItem],
      putTargetItem: async () => enchantLog.push('putTarget'),
      putLapis: async () => enchantLog.push('putLapis'),
      enchant: async (idx) => enchantLog.push(['enchant', idx]),
      takeTargetItem: async () => enchantLog.push('takeTarget'),
      close: () => enchantLog.push('close'),
    }),
  };
  const enchantRes = await enchantEquippedOrCarried(enchantBot);
  assert.deepEqual(enchantRes, { ok: true, item: 'diamond_sword', tierIndex: 2 });
  assert.deepEqual(enchantLog, ['putTarget', 'putLapis', ['enchant', 2], 'takeTarget', 'close']);
});

test('SpellLoop, activePlan targets filtering, breed/enchant options, and POST /api/act work end-to-end', async () => {
  const ledger = new ActionLedger();
  const base = Date.now();
  ledger.recordSpellSample({ key: 'wait', pos: pos(0, 64, 0), inventoryItems: [{ name: 'oak_log', count: 2 }], noneGood: true, now: base });
  ledger.recordSpellSample({ key: 'wait', pos: pos(1, 64, 0), inventoryItems: [{ name: 'oak_log', count: 2 }], noneGood: true, now: base + 5000 });
  const loop1 = ledger.recordSpellSample({ key: 'wait', pos: pos(1, 64, 0), inventoryItems: [{ name: 'oak_log', count: 2 }], noneGood: true, now: base + 10000 });
  assert.equal(loop1.loop, true);
  assert.equal(loop1.reason, 'none_good_streak');

  ledger.clearAll();
  for (let i = 0; i < 6; i++) {
    ledger.recordSpellSample({
      key: 'wander',
      pos: pos(i * 2, 64, 0),
      inventoryItems: [{ name: 'dirt', count: 20 + i }, { name: 'oak_log', count: 2 }],
      noneGood: false,
      now: base + i * 10000,
    });
  }
  const loop2 = ledger.checkSpellLoop(base + 50000);
  assert.equal(loop2.loop, true);
  assert.equal(loop2.reason, 'no_progress_spell');

  // buildExecutableOptions respects activePlan.targets + surfaces breed_animals & enchant_gear
  const logId = realRegistry.blocksByName.oak_log.id;
  const tableId = realRegistry.blocksByName.enchanting_table.id;
  const invItems = [
    { name: 'oak_log', count: 8 },
    { name: 'iron_pickaxe', count: 1 },
    { name: 'diamond_sword', count: 1 },
    { name: 'wheat', count: 4 },
    { name: 'lapis_lazuli', count: 3 },
  ];
  const optBot = {
    registry: realRegistry,
    health: 20,
    food: 20,
    experience: { level: 10 },
    game: { dimension: 'minecraft:overworld' },
    entity: { position: pos(0, 64, 0) },
    inventory: {
      slots: new Array(46).fill(null),
      items: () => invItems,
      emptySlotCount: () => 20,
    },
    heldItem: { name: 'iron_pickaxe' },
    entities: {
      1: { id: 1, name: 'cow', position: pos(2, 64, 0), isBaby: false },
      2: { id: 2, name: 'cow', position: pos(3, 64, 0), isBaby: false },
    },
    findBlocks: ({ matching }) => {
      if (Array.isArray(matching) && matching.includes(logId)) return [pos(4, 64, 0)];
      if (Array.isArray(matching) && matching.includes(tableId)) return [pos(5, 64, 0)];
      return [];
    },
  };
  const opts = buildExecutableOptions({
    bot: optBot,
    state: { activePlan: { targets: { oak_log: 8 } } },
  }, { maxOptions: 12 });
  assert.equal(opts.some((o) => o.key === 'gather_wood'), false, 'Satisfied activePlan target hides gather_wood');
  assert.equal(opts.some((o) => o.key === 'breed_animals'), true);
  assert.equal(opts.some((o) => o.key === 'enchant_gear'), true);

  // POST /api/act via DashboardServer + createDashboardBridge
  const memory = new Memory({ dbPath: ':memory:' });
  const tasks = new TaskCoordinator();
  const state = { connected: true, worldEpoch: 2, activePlan: { targets: { oak_log: 8 } } };
  const router = new CommandRouter();
  const bridge = createDashboardBridge({
    bot: optBot,
    config: { owner: 'araslime', survival: {} },
    tasks,
    combat: {},
    equipment: {},
    home: {},
    mining: {},
    survival: {},
    companion: {},
    memory,
    router,
    state,
    actionLedger: ledger,
    stopCurrentTask: (r) => tasks.abort(r),
    dispatchParsedCommand: async (parsed) => {
      if (parsed.type === 'breed_animals') {
        invItems.push({ name: 'experience_bottle', count: 1 });
        return { ok: true };
      }
      return { ok: true };
    },
  });

  const server = new DashboardServer({
    host: '127.0.0.1',
    port: 0,
    getState: bridge.getDashboardState,
    onGetOptions: bridge.getOptions,
    onAct: bridge.onAct,
  });
  await server.start();
  try {
    const addr = server.server.address();
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const staleRes = await fetch(`${baseUrl}/api/act`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: 'breed_animals', expectedEpoch: 1 }),
    });
    assert.equal(staleRes.status, 409);
    const staleJson = await staleRes.json();
    assert.equal(staleJson.reason, 'STALE_EPOCH');

    const okRes = await fetch(`${baseUrl}/api/act`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: 'breed_animals', expectedEpoch: 2 }),
    });
    assert.equal(okRes.status, 200);
    const okJson = await okRes.json();
    assert.equal(okJson.ok, true);
    assert.equal(okJson.key, 'breed_animals');
    assert.equal(okJson.deltaInventory.experience_bottle, 1);
  } finally {
    await server.stop();
    memory.close();
  }
});
