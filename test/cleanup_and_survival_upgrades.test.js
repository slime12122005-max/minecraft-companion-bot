import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { Vec3 } from 'vec3';
import { SurvivalManager, isSafePickupSpot } from '../src/survival.js';
import { EquipmentManager } from '../src/equipment.js';
import { CommandRouter } from '../src/commands.js';
import { createBotSession } from '../src/session.js';
import { Memory } from '../src/memory.js';
import { TaskCoordinator } from '../src/tasks.js';
import { DEFAULT_CONFIG } from '../src/config.js';

const require = createRequire(import.meta.url);
const mfReq = createRequire(require.resolve('mineflayer/package.json'));
const realRegistry = mfReq('prismarine-registry')('1.21.1');

function pos(x, y, z) {
  return {
    x,
    y,
    z,
    offset(dx, dy, dz) { return pos(x + dx, y + dy, z + dz); },
    distanceTo(other) { return Math.hypot(x - other.x, y - other.y, z - other.z); },
  };
}

function key(x, y, z) {
  return `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
}

test('handleHazards escapes magma_block, breaks sweet_berry_bush, and equips leather_boots in powder_snow', async () => {
  const ctrls = [];
  const magmaBot = {
    game: { dimension: 'overworld' },
    entity: { position: pos(0.5, 64, 0.5), metadata: { 0: 0 } },
    inventory: { items: () => [], slots: new Array(46).fill(null) },
    blockAt: (p) => {
      const k = key(p.x, p.y, p.z);
      if (k === '0,63,0') return { name: 'magma_block', boundingBox: 'block' };
      if (k === '1,63,0') return { name: 'stone', boundingBox: 'block' };
      return { name: 'air', type: 0, boundingBox: 'empty' };
    },
    lookAt: async () => {},
    setControlState: (k, v) => ctrls.push([k, v]),
  };
  const sMagma = new SurvivalManager(magmaBot);
  assert.equal(await sMagma.handleHazards(), true);
  assert.ok(ctrls.some(([k, v]) => k === 'forward' && v === true));
  assert.ok(ctrls.some(([k, v]) => k === 'jump' && v === true));
  sMagma.stopUnstuck();

  const dug = [];
  const bushBot = {
    game: { dimension: 'overworld' },
    entity: { position: pos(0.5, 64, 0.5), metadata: { 0: 0 } },
    inventory: { items: () => [], slots: new Array(46).fill(null) },
    blockAt: (p) => {
      const k = key(p.x, p.y, p.z);
      if (k === '0,64,0') return { name: 'sweet_berry_bush', position: pos(0, 64, 0), boundingBox: 'empty' };
      if (k === '0,63,0' || k === '1,63,0') return { name: 'grass_block', boundingBox: 'block' };
      return { name: 'air', type: 0, boundingBox: 'empty' };
    },
    dig: async (b) => dug.push(b.name),
    lookAt: async () => {},
    setControlState: () => {},
  };
  const sBush = new SurvivalManager(bushBot);
  assert.equal(await sBush.handleHazards(), true);
  assert.deepEqual(dug, ['sweet_berry_bush']);
  sBush.stopUnstuck();

  const equipped = [];
  const boots = { name: 'leather_boots', count: 1 };
  const snowBot = {
    game: { dimension: 'overworld' },
    entity: { position: pos(0.5, 64, 0.5), metadata: { 0: 0 }, freezeTicks: 80 },
    inventory: { items: () => [boots], slots: new Array(46).fill(null) },
    blockAt: (p) => {
      const k = key(p.x, p.y, p.z);
      if (k === '0,64,0') return { name: 'powder_snow', position: pos(0, 64, 0), boundingBox: 'block' };
      if (k === '1,63,0') return { name: 'snow_block', boundingBox: 'block' };
      return { name: 'air', type: 0, boundingBox: 'empty' };
    },
    equip: async (item, dest) => equipped.push([item.name, dest]),
    lookAt: async () => {},
    setControlState: () => {},
  };
  const sSnow = new SurvivalManager(snowBot);
  assert.equal(await sSnow.handleHazards(), true);
  assert.deepEqual(equipped, [['leather_boots', 'feet']]);
  sSnow.stopUnstuck();
});

test('EquipmentManager equips totem_of_undying off-hand fallback and preserves golden apples', async () => {
  const slots = new Array(46).fill(null);
  const totem = { name: 'totem_of_undying', count: 1, slot: 10 };
  const shield = { name: 'shield', count: 1, slot: 11 };
  let items = [totem];
  const calls = [];

  const bot = {
    health: 20,
    game: { dimension: 'overworld' },
    inventory: { items: () => items, slots, emptySlotCount: () => 2 },
    equip: async (item, dest) => {
      calls.push([item.name, dest]);
      if (dest === 'off-hand') slots[45] = item;
    },
  };

  const eq = new EquipmentManager(bot, { inventory: { keepFood: 16 } }, { log: () => {} });
  await eq.maintainArmorAndShield();
  assert.deepEqual(calls, [['totem_of_undying', 'off-hand']]);

  // With shield already off-hand and low health <= 10, swap to totem_of_undying
  slots[45] = shield;
  items = [totem, shield, { name: 'bread', count: 32 }];
  bot.health = 8;
  calls.length = 0;
  await eq.maintainArmorAndShield();
  assert.deepEqual(calls, [['totem_of_undying', 'off-hand']]);

  // Golden apple & enchanted golden apple are protected even when bread fills keepFood quota
  const gap = eq.evaluateItemNeed('golden_apple');
  const egap = eq.evaluateItemNeed('enchanted_golden_apple');
  assert.equal(gap.action, 'keep');
  assert.equal(gap.urgentKeep, true);
  assert.equal(egap.action, 'keep');
  assert.equal(egap.urgentKeep, true);
});

test('pickupNearbyItem skips items on magma/lava or near owner, and picks safe nearby drop', () => {
  const goalsSet = [];
  const blockMap = new Map([
    ['0,63,0', { name: 'stone', boundingBox: 'block' }],
    ['2,64,0', { name: 'lava', boundingBox: 'empty' }],
    ['2,63,0', { name: 'lava', boundingBox: 'empty' }],
    ['-3,63,0', { name: 'magma_block', boundingBox: 'block' }],
    ['0,63,3', { name: 'grass_block', boundingBox: 'block' }],
  ]);
  const bot = {
    entity: { position: pos(0, 64, 0) },
    players: { araslime: { entity: { position: pos(0, 64, -3) } } },
    inventory: { emptySlotCount: () => 10 },
    blockAt: (p) => blockMap.get(key(p.x, p.y, p.z)) ?? { name: 'air', type: 0, boundingBox: 'empty' },
    pathfinder: { setGoal: (g) => goalsSet.push(g) },
    entities: {
      1: { id: 1, name: 'item', position: pos(2, 64, 0) },     // in lava -> skip
      2: { id: 2, name: 'item', position: pos(-3, 64, 0) },    // on magma -> skip
      3: { id: 3, name: 'item', position: pos(0, 64, -2) },    // within 1m of owner -> skip
      4: { id: 4, name: 'item', position: pos(0, 64, 3) },     // safe stone drop 3m away -> pick
    },
  };

  assert.equal(isSafePickupSpot(bot, pos(2, 64, 0)), false);
  assert.equal(isSafePickupSpot(bot, pos(-3, 64, 0)), false);
  assert.equal(isSafePickupSpot(bot, pos(0, 64, 3)), true);

  const survival = new SurvivalManager(bot, { owner: 'araslime' });
  assert.equal(survival.pickupNearbyItem({ stayPut: false }), true);
  assert.equal(goalsSet.length, 1);
  assert.equal(goalsSet[0].z, 3);
});

test('co-op entityWake, wake command, dimension change reset, and test audit log guard work properly', async () => {
  const router = new CommandRouter();
  assert.equal(router.parse('!wake')?.type, 'wake');
  assert.equal(router.parse('thức dậy')?.type, 'wake');
  assert.equal(router.parse('dậy đi')?.type, 'wake');

  const fakeBot = new EventEmitter();
  let wokeCount = 0;
  let clearedGoals = 0;
  Object.assign(fakeBot, {
    username: 'bot_dong_hanh',
    version: '1.21.1',
    health: 20,
    food: 20,
    isAlive: true,
    isSleeping: true,
    time: { timeOfDay: 14000 },
    game: { dimension: 'overworld' },
    registry: realRegistry,
    entity: { position: new Vec3(0, 64, 0), yaw: 0, pitch: 0, onGround: true, velocity: { x: 0, y: 0, z: 0 }, metadata: { 0: 0 } },
    entities: {},
    players: { araslime: { entity: { position: new Vec3(1, 64, 0) } } },
    inventory: { items: () => [], slots: new Array(46).fill(null), emptySlotCount: () => 20 },
    pathfinder: { setMovements: () => {}, setGoal: (g) => { if (g === null) clearedGoals++; }, goto: async () => {}, isMoving: () => false },
    blockAt: () => ({ name: 'air', type: 0, boundingBox: 'empty' }),
    findBlocks: () => [],
    findBlock: () => null,
    wake: async () => { wokeCount++; fakeBot.isSleeping = false; },
    chat: () => {},
    whisper: () => {},
    quit: () => {},
  });

  const memory = new Memory({ autoSaveMs: 0 });
  const tasks = new TaskCoordinator({ log: () => {} });
  const session = createBotSession(
    { ...DEFAULT_CONFIG, owner: 'araslime', dashboard: { enabled: false }, combat: { ...DEFAULT_CONFIG.combat, enabled: false } },
    { llm: {}, memory, tasks, router, createBotFn: () => fakeBot, loadPlugins: false }
  );

  try {
    // 1. Spawn in overworld, then spawn in nether resets loop/stuck & clears goal
    fakeBot.emit('spawn');
    session.watchdog.recordTick(1000, { pos: { x: 0, y: 64, z: 0 }, activeTask: true });
    session.watchdog.recordTick(40000, { pos: { x: 1, y: 64, z: 1 }, activeTask: true });
    fakeBot.game.dimension = 'the_nether';
    fakeBot.emit('spawn');
    assert.equal(session.watchdog.status().loopDetected, false);
    assert.equal(session.watchdog.status().stuck, false);
    assert.ok(clearedGoals >= 1);

    // 2. Owner wakes while still night -> bot wakes automatically
    fakeBot.emit('entityWake', { username: 'araslime' });
    assert.equal(wokeCount, 1);

    // 3. Test-mode onOpenDevTab complete must not write data/auto_dev.log when autoDevLogPath is unset
    const beforeSize = fs.existsSync('data/auto_dev.log') ? fs.statSync('data/auto_dev.log').size : 0;
    await session.dashboard.onOpenDevTab({ kind: 'fix_bug', title: 'Test isolation check', summary: 'Should not pollute log' });
    const completeRes = await session.dashboard.onOpenDevTab({ action: 'complete', status: 'passed', summary: 'Done test' });
    assert.equal(completeRes.completed, true);
    const afterSize = fs.existsSync('data/auto_dev.log') ? fs.statSync('data/auto_dev.log').size : 0;
    assert.equal(afterSize, beforeSize);
  } finally {
    await session.cleanup();
  }
});
