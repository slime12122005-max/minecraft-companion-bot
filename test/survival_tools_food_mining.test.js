import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Vec3 } from 'vec3';

import { CommandRouter } from '../src/commands.js';
import { Memory } from '../src/memory.js';
import { EquipmentManager } from '../src/equipment.js';
import { MiningFarmingManager } from '../src/mining_farming.js';
import { CompanionManager } from '../src/companion.js';
import { SurvivalManager } from '../src/survival/index.js';
import { classifyBlockTool, ensureAndEquipToolForBlock } from '../src/survival/tool_helper.js';
import { resolveCraftName, STANDARD_RECIPES } from '../src/crafting_recipes.js';
import { resolveCandidateNames } from '../src/survival/constants.js';
import { createCommandDispatcher } from '../src/session/command_dispatcher.js';
import { TASK_TIERS } from '../src/tasks.js';

const require = createRequire(import.meta.url);
const mfReq = createRequire(require.resolve('mineflayer/package.json'));
const registry = mfReq('prismarine-registry')('1.21.1');

function createMockBot({ pos = new Vec3(0.5, 64, 0.5), items = [], heldItem = null, entities = {}, blocks = new Map() } = {}) {
  const state = {
    inv: items.map((i) => ({ ...i })),
    held: heldItem ? { ...heldItem } : null,
    entities: { ...entities },
    dug: [],
    placed: [],
    tossed: [],
    attacked: [],
  };

  const key = (p) => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;

  const bot = {
    username: 'bot_dong_hanh',
    registry,
    game: { dimension: 'overworld' },
    time: { timeOfDay: 6000, isDay: true },
    health: 20,
    food: 20,
    entity: { position: pos.clone(), yaw: 0, velocity: new Vec3(0, 0, 0) },
    players: {},
    entities: state.entities,
    get heldItem() {
      return state.held;
    },
    set heldItem(v) {
      state.held = v;
    },
    inventory: {
      items: () => state.inv.map((i) => ({ ...i })),
      emptySlotCount: () => Math.max(0, 36 - state.inv.length),
    },
    equip: async (item) => {
      state.held = { ...item };
    },
    unequip: async () => {
      state.held = null;
    },
    toss: async (type, _meta, count) => {
      state.tossed.push({ type, count });
    },
    tossStack: async (stack) => {
      state.tossed.push({ name: stack.name, count: stack.count ?? 1 });
    },
    lookAt: async () => {},
    blockAt: (p) => {
      const b = blocks.get(key(p));
      if (b) return b;
      return { name: 'air', type: 0, position: new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)), boundingBox: 'empty' };
    },
    findBlock: ({ matching, maxDistance = 16 }) => {
      for (const blk of blocks.values()) {
        if (pos.distanceTo(blk.position) > maxDistance) continue;
        if (typeof matching === 'function' ? matching(blk) : Array.isArray(matching) ? matching.includes(blk.type) : blk.type === matching) {
          return blk;
        }
      }
      return null;
    },
    findBlocks: ({ matching, maxDistance = 16, count = 16 }) => {
      const out = [];
      for (const blk of blocks.values()) {
        if (pos.distanceTo(blk.position) > maxDistance) continue;
        const ok = typeof matching === 'function' ? matching(blk) : Array.isArray(matching) ? matching.includes(blk.type) : blk.type === matching;
        if (ok) {
          out.push(blk.position.clone());
          if (out.length >= count) break;
        }
      }
      return out;
    },
    dig: async (blk) => {
      state.dug.push(blk.name);
      blocks.delete(key(blk.position));
    },
    attack: async (ent) => {
      state.attacked.push(ent.name);
      ent.health = 0;
    },
  };

  return { bot, state };
}

test('resolveCraftName and tool classification cover shovel, axe, pickaxe, and food aliases', () => {
  assert.equal(resolveCraftName('xẻng đá'), 'stone_shovel');
  assert.equal(resolveCraftName('sẻng sắt'), 'iron_shovel');
  assert.ok(STANDARD_RECIPES.stone_shovel);
  assert.ok(resolveCandidateNames('sỏi cát').includes('gravel'));
  assert.ok(resolveCandidateNames('sồi').includes('oak_log'));

  assert.equal(classifyBlockTool({ name: 'sand' }), 'shovel');
  assert.equal(classifyBlockTool({ name: 'dirt' }), 'shovel');
  assert.equal(classifyBlockTool({ name: 'gravel' }), 'shovel');
  assert.equal(classifyBlockTool({ name: 'birch_log' }), 'axe');
  assert.equal(classifyBlockTool({ name: 'iron_ore' }), 'pickaxe');
});

test('ensureAndEquipToolForBlock auto-crafts missing shovel/axe and unequips wrong tool on sand', async () => {
  const { bot: bot1, state: st1 } = createMockBot({
    items: [{ name: 'iron_pickaxe', count: 1 }],
    heldItem: { name: 'iron_pickaxe', count: 1 },
  });
  await ensureAndEquipToolForBlock(bot1, { name: 'sand' });
  assert.notEqual(st1.held?.name, 'iron_pickaxe');

  const { bot: bot2, state: st2 } = createMockBot({
    items: [
      { name: 'cobblestone', count: 4 },
      { name: 'stick', count: 4 },
      { name: 'crafting_table', count: 1 },
    ],
  });
  const crafting2 = {
    craftItem: async (name) => {
      st2.inv.push({ name, count: 1 });
      return { name, count: 1 };
    },
  };
  await ensureAndEquipToolForBlock(bot2, { name: 'dirt' }, { crafting: crafting2 });
  assert.equal(st2.held?.name, 'stone_shovel');

  const { bot: bot3, state: st3 } = createMockBot({
    items: [
      { name: 'cobblestone', count: 4 },
      { name: 'stick', count: 2 },
      { name: 'crafting_table', count: 1 },
    ],
  });
  const crafting3 = {
    craftItem: async (name) => {
      st3.inv.push({ name, count: 1 });
      return { name, count: 1 };
    },
  };
  await ensureAndEquipToolForBlock(bot3, { name: 'birch_log' }, { crafting: crafting3 });
  assert.equal(st3.held?.name, 'stone_axe');
});

test('EquipmentManager.planNextGearUpgrade plans stone_shovel when core gear exists', () => {
  const { bot } = createMockBot({
    items: [
      { name: 'stone_pickaxe', count: 1 },
      { name: 'stone_sword', count: 1 },
      { name: 'stone_axe', count: 1 },
      { name: 'cobblestone', count: 3 },
      { name: 'stick', count: 2 },
    ],
  });
  const eq = new EquipmentManager(bot);
  const plan = eq.planNextGearUpgrade();
  assert.equal(plan?.item, 'stone_shovel');
});

test('digTunnel auto-crafts torches, places every 10 blocks, mines nearby ores, and resumes mine_shaft POI', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-mine-poi-'));
  try {
    const memory = new Memory(path.join(tmpDir, 'mem.json'));
    const blocks = new Map();
    const setBlk = (x, y, z, name) => {
      const id = registry.blocksByName[name]?.id ?? 0;
      blocks.set(`${x},${y},${z}`, { name, type: id, position: new Vec3(x, y, z), boundingBox: id === 0 ? 'empty' : 'block' });
    };
    for (let z = -22; z <= 2; z++) {
      for (let x = -3; x <= 3; x++) {
        setBlk(x, 63, z, 'stone');
        setBlk(x, 64, z, 'stone');
        setBlk(x, 65, z, 'stone');
        setBlk(x, 66, z, 'stone');
      }
    }
    setBlk(-2, 65, -2, 'iron_ore');

    const placedTorches = [];
    const { bot, state } = createMockBot({
      pos: new Vec3(0.5, 64, 0.5),
      items: [
        { name: 'stone_pickaxe', count: 1, type: registry.itemsByName.stone_pickaxe.id },
        { name: 'coal', count: 2 },
        { name: 'stick', count: 4 },
      ],
      blocks,
    });
    bot.world = { getBlockLight: () => 2, getSkyLight: () => 0 };
    bot.placeBlock = async (ref) => {
      const p = new Vec3(ref.position.x, ref.position.y + 1, ref.position.z);
      placedTorches.push(p.clone());
      setBlk(p.x, p.y, p.z, 'torch');
    };
    bot.pathfinder = {
      goto: async (goal) => {
        bot.entity.position = new Vec3(goal.x + 0.5, goal.y, goal.z + 0.5);
      },
    };
    const crafting = {
      craftItem: async (name, count) => {
        state.inv.push({ name, count });
        return { name, count };
      },
    };
    const mf = new MiningFarmingManager(bot, {}, { memory, crafting, seedWaitMs: 0 });
    const res1 = await mf.digTunnel(12);
    assert.equal(res1.steps, 12);
    assert.equal(placedTorches.length, 2);
    assert.ok(state.dug.includes('iron_ore'), 'should mine nearby reachable iron_ore along tunnel');

    const pois = memory.queryPois({ category: 'mine_shaft', dimension: 'overworld' });
    assert.equal(pois.length, 1);
    assert.equal(pois[0].metadata.tip.z, -12);

    bot.entity.position = new Vec3(0.5, 64, 0.5);
    const res2 = await mf.digTunnel(3);
    assert.equal(res2.steps, 3);
    assert.equal(Math.floor(bot.entity.position.z), -15);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Food priority #1 in CompanionManager idle loop, single-meat cook, and MiningFarmingManager foraging', async () => {
  const blocks = new Map();
  const bushId = registry.blocksByName.sweet_berry_bush.id;
  blocks.set('2,64,0', {
    name: 'sweet_berry_bush',
    type: bushId,
    position: new Vec3(2, 64, 0),
    properties: { age: 3 },
  });

  const { bot, state } = createMockBot({
    pos: new Vec3(0.5, 64, 0.5),
    items: [
      { name: 'cobblestone', count: 16 },
      { name: 'stick', count: 4 },
      { name: 'beef', count: 1 },
      { name: 'coal', count: 2 },
      { name: 'furnace', count: 1 },
    ],
    entities: {
      10: { id: 10, name: 'cow', position: new Vec3(28, 64, 0), health: 10 },
    },
    blocks,
  });
  bot.food = 10;

  let upgradeCalled = 0;
  const tasks = {
    busy: false,
    active: null,
    paused: false,
    runTask: async (_meta, fn) => await fn(new AbortController().signal),
  };
  let smelted = null;
  const crafting = {
    smeltItem: async (item, count) => {
      smelted = { item, count };
      state.inv.push({ name: 'cooked_beef', count });
      return { name: 'cooked_beef', count };
    },
  };
  const mf = new MiningFarmingManager(bot, {}, { crafting, seedWaitMs: 0 });
  assert.ok(mf.findNearestFoodAnimal(36), 'should find cow within 36m');
  assert.equal(mf.hasFoodOpportunityNearby(), true);

  const companion = new CompanionManager({
    bot,
    config: { owner: 'araslime', companion: { idleLife: true, autoUpgrade: true, autoFarm: true } },
    state: { stayPut: false, autoFarmEnabled: true },
    combat: { busy: false },
    survival: { busy: false, lastGaveItemAt: 0 },
    tasks,
    crafting,
    mining: mf,
    equipment: {
      planNextGearUpgrade: () => {
        upgradeCalled++;
        return { action: 'craft', item: 'stone_pickaxe', count: 1 };
      },
    },
    home: { get: () => null, getStorageChest: () => null },
    log: () => {},
  }, { enabledChat: false, enabledIdle: true });
  companion._lastSurvivalAutonomyAt = 0;
  companion._lastAutoUpgradeAt = 0;
  const started = await companion.tickIdle(100_000);
  assert.equal(started, true);
  assert.equal(smelted?.item, 'beef', 'food cooking/gathering should run even for 1 raw beef before gear upgrades');
  assert.equal(upgradeCalled, 0, 'tickAutoUpgrade must wait while food priority #1 handles food');

  const mf2 = new MiningFarmingManager(bot, {}, { crafting, seedWaitMs: 0 });
  const forageRes = await mf2.forageFood();
  assert.ok(forageRes.gathered >= 1);
});

test('CommandRouter and dispatcher auto-craft stone pickaxe on give/craft-deliver commands', async () => {
  const router = new CommandRouter({ prefix: '' });
  assert.deepEqual(router.parse('kiếm đồ ăn'), { type: 'forage_food' });
  assert.deepEqual(router.parse('kiếm đồ ăn cho tôi'), { type: 'forage_food', autoDeliver: true });
  assert.deepEqual(router.parse('đưa cúp đá cho tôi'), { type: 'give', count: 1, target: 'cup da' });
  assert.deepEqual(router.parse('làm cho mình cái cúp đá'), { type: 'craft', count: 1, target: 'cup da', autoDeliver: true });

  const { bot, state } = createMockBot({
    items: [
      { name: 'cobblestone', count: 3 },
      { name: 'stick', count: 2 },
      { name: 'crafting_table', count: 1 },
    ],
  });
  bot.players = { araslime: { entity: { username: 'araslime', position: new Vec3(2, 64, 0.5) } } };
  const replies = [];
  const crafting = {
    craftItem: async (target, count) => {
      const name = resolveCraftName(target, registry, state.inv);
      const item = { name, count, type: registry.itemsByName[name].id };
      state.inv.push(item);
      return { name, count };
    },
  };
  const survival = new SurvivalManager(bot, { owner: 'araslime' }, { crafting, log: () => {} });
  const dispatcher = createCommandDispatcher({
    bot,
    tasks: { busy: false, paused: false, runTask: async (_m, fn) => await fn(new AbortController().signal) },
    combat: { busy: false },
    survival,
    crafting,
    mining: new MiningFarmingManager(bot, {}, { crafting }),
    state: { pendingQuantity: null, pendingAction: null, pendingBuild: null },
    runStepTask: async (_m, fn) => await fn(new AbortController().signal),
    sendReply: async (msg) => replies.push(msg),
    log: () => {},
  });

  await dispatcher.dispatchParsedCommand(router.parse('đưa cúp đá cho tôi'), 'araslime', (m) => replies.push(m));
  assert.equal(state.tossed.some((t) => t.name === 'stone_pickaxe' && t.count === 1), true);
  assert.ok(survival.lastGaveItemAt > 0);

  // Also test "làm cho mình cái cúp đá" auto-delivers after crafting
  state.inv = state.inv.filter((i) => i.name !== 'stone_pickaxe');
  state.tossed.length = 0;
  await dispatcher.dispatchParsedCommand(router.parse('làm cho mình cái cúp đá'), 'araslime', (m) => replies.push(m));
  assert.equal(state.tossed.some((t) => t.name === 'stone_pickaxe' && t.count === 1), true);
});

test('Early-game bare-hand tree chopping works with 0 items, never crafts mid-pillar, and auto-crafts wooden_axe before tree #2', async () => {
  const blocks = new Map();
  const setBlk = (x, y, z, name) => {
    const id = registry.blocksByName[name]?.id ?? 0;
    blocks.set(`${x},${y},${z}`, {
      name,
      type: id,
      position: new Vec3(x, y, z),
      boundingBox: id === 0 ? 'empty' : 'block',
    });
  };
  for (let x = -2; x <= 10; x++) {
    for (let z = -3; z <= 3; z++) {
      setBlk(x, 63, z, 'grass_block');
    }
  }
  // Tree #1 (tall 8-block birch at x=2, z=0 -> forces pillaring above ground y=64)
  for (let y = 64; y <= 71; y++) setBlk(2, y, 0, 'birch_log');
  // Tree #2 (ground birch at x=6, z=0, 6 logs so >=10 remain even after 3 logs craft wooden_axe)
  for (let y = 64; y <= 69; y++) setBlk(6, y, 0, 'birch_log');

  const { bot, state } = createMockBot({
    pos: new Vec3(0.5, 64, 0.5),
    items: [{ name: 'wooden_pickaxe', count: 1, type: registry.itemsByName.wooden_pickaxe.id }],
    heldItem: { name: 'wooden_pickaxe', count: 1, type: registry.itemsByName.wooden_pickaxe.id },
    blocks,
  });

  const key = (p) => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
  const digRecords = [];
  const craftRecords = [];
  const addInv = (name, count = 1) => {
    const existing = state.inv.find((i) => i.name === name);
    if (existing) existing.count += count;
    else state.inv.push({ name, count, type: registry.itemsByName[name]?.id ?? 1, stackSize: 64 });
  };
  const takeInv = (name, count = 1) => {
    const idx = state.inv.findIndex((i) => i.name === name && i.count > 0);
    if (idx < 0) return;
    state.inv[idx].count -= count;
    if (state.inv[idx].count <= 0) state.inv.splice(idx, 1);
  };

  bot.entity.onGround = true;
  bot.collectBlock = { collect: async () => {} };
  bot.setControlState = () => {};
  bot.clearControlStates = () => {};
  bot.pathfinder = {
    goto: async (goal) => {
      const gx = Math.floor(goal.x);
      const gz = Math.floor(goal.z);
      let standY = 64;
      for (let yy = 64; yy <= 75; yy++) {
        const below = bot.blockAt(new Vec3(gx, yy - 1, gz));
        const body0 = bot.blockAt(new Vec3(gx, yy, gz));
        if (below && below.type !== 0 && (!body0 || body0.type === 0)) {
          standY = yy;
          break;
        }
      }
      bot.entity.position = new Vec3(gx + 0.5, standY, gz + 0.5);
    },
    setGoal: () => {},
    stop: () => {},
  };
  bot.placeBlock = async (ref, face) => {
    const p = ref.position.offset(face.x, face.y, face.z);
    const heldName = state.held?.name;
    if (heldName) {
      setBlk(p.x, p.y, p.z, heldName);
      takeInv(heldName, 1);
      if (state.held && !state.inv.some((i) => i.name === heldName)) {
        state.held = null;
      }
    }
  };
  bot.dig = async (blk) => {
    digRecords.push({ name: blk.name, x: blk.position.x, y: blk.position.y, held: state.held?.name ?? null });
    blocks.delete(key(blk.position));
    addInv(blk.name, 1);
  };

  const crafting = {
    craftItem: async (target) => {
      const name = resolveCraftName(target, registry, state.inv);
      craftRecords.push({ name, botY: bot.entity.position.y });
      if (name === 'wooden_axe') {
        takeInv('birch_log', 3);
        addInv('wooden_axe', 1);
      }
      return { name, count: 1 };
    },
  };

  const survival = new SurvivalManager(bot, { owner: 'araslime' }, { crafting, log: () => {} });
  survival._timeouts.verifyDelayMs = 0;
  survival._timeouts.dropWaitMs = 0;
  survival._timeouts.pillarJumpMs = 10;
  survival._timeouts.pillarSettleMs = 0;

  const got = await survival.gather('gỗ', 10);
  assert.ok(got >= 10, `expected >= 10 logs gathered, got ${got}`);
  // Wrong tool (wooden_pickaxe) was unequipped before chopping Tree #1 bare-handed
  const tree1Digs = digRecords.filter((d) => d.x === 2 && d.name === 'birch_log');
  assert.ok(tree1Digs.length >= 6);
  assert.equal(tree1Digs[0].held, null, 'must drop/unequip pickaxe instead of using pickaxe on wood');
  // Never crafted mid-pillar (all crafts happened safely on ground y === 64)
  assert.ok(craftRecords.some((c) => c.name === 'wooden_axe'), 'should auto-craft wooden_axe once logs allow');
  assert.ok(craftRecords.every((c) => c.botY === 64), `craft must only run on ground, got: ${JSON.stringify(craftRecords)}`);
  // Tree #2 was chopped wearing wooden_axe
  const tree2Digs = digRecords.filter((d) => d.x === 6 && d.name === 'birch_log');
  assert.ok(tree2Digs.length >= 2);
  assert.equal(tree2Digs[0].held, 'wooden_axe');
});

test('Wooden tools immediately upgrade to stone mid-task and in idle once cobblestone is available', async () => {
  // 1. digTunnel with wooden_pickaxe mines 3 stone -> collects cobblestone -> immediately upgrades to stone_pickaxe for block 4+
  {
    const blocks = new Map();
    const setBlk = (x, y, z, name) => {
      const id = registry.blocksByName[name]?.id ?? 0;
      blocks.set(`${x},${y},${z}`, { name, type: id, position: new Vec3(x, y, z), boundingBox: id === 0 ? 'empty' : 'block' });
    };
    for (let z = -8; z <= 1; z++) {
      for (let x = -2; x <= 2; x++) {
        setBlk(x, 63, z, 'stone');
        setBlk(x, 64, z, 'stone');
        setBlk(x, 65, z, 'stone');
        setBlk(x, 66, z, 'stone');
      }
    }
    const { bot, state } = createMockBot({
      pos: new Vec3(0.5, 64, 0.5),
      items: [
        { name: 'wooden_pickaxe', count: 1, type: registry.itemsByName.wooden_pickaxe.id },
        { name: 'stick', count: 4 },
        { name: 'crafting_table', count: 1 },
      ],
      heldItem: { name: 'wooden_pickaxe', count: 1, type: registry.itemsByName.wooden_pickaxe.id },
      blocks,
    });
    const digHeld = [];
    const addInv = (name, count = 1) => {
      const ex = state.inv.find((i) => i.name === name);
      if (ex) ex.count += count;
      else state.inv.push({ name, count, type: registry.itemsByName[name]?.id ?? 1, stackSize: 64 });
    };
    const takeInv = (name, count = 1) => {
      const idx = state.inv.findIndex((i) => i.name === name && i.count > 0);
      if (idx < 0) return;
      state.inv[idx].count -= count;
      if (state.inv[idx].count <= 0) state.inv.splice(idx, 1);
    };
    bot.pathfinder = {
      goto: async (goal) => {
        bot.entity.position = new Vec3(Math.floor(goal.x) + 0.5, Math.floor(goal.y), Math.floor(goal.z) + 0.5);
      },
    };
    bot.dig = async (blk) => {
      digHeld.push(state.held?.name ?? null);
      blocks.delete(`${Math.floor(blk.position.x)},${Math.floor(blk.position.y)},${Math.floor(blk.position.z)}`);
      if (blk.name === 'stone') addInv('cobblestone', 1);
    };
    const crafting = {
      craftItem: async (name) => {
        if (name === 'stone_pickaxe') {
          takeInv('cobblestone', 3);
          takeInv('stick', 2);
          addInv('stone_pickaxe', 1);
        }
        return { name, count: 1 };
      },
    };
    const mf = new MiningFarmingManager(bot, {}, { crafting, seedWaitMs: 0 });
    await mf.digTunnel(4);
    assert.equal(digHeld[0], 'wooden_pickaxe');
    assert.equal(digHeld.includes('stone_pickaxe'), true, `expected upgrade to stone_pickaxe mid-tunnel, got: ${JSON.stringify(digHeld)}`);
  }

  // 2. Digging dirt with wooden_shovel + cobblestone upgrades immediately to stone_shovel
  {
    const { bot, state } = createMockBot({
      items: [
        { name: 'wooden_shovel', count: 1 },
        { name: 'cobblestone', count: 2 },
        { name: 'stick', count: 2 },
        { name: 'crafting_table', count: 1 },
      ],
      heldItem: { name: 'wooden_shovel', count: 1 },
    });
    const crafting = {
      craftItem: async (name) => {
        state.inv.push({ name, count: 1 });
        return { name, count: 1 };
      },
    };
    await ensureAndEquipToolForBlock(bot, { name: 'dirt' }, { crafting });
    assert.equal(state.held?.name, 'stone_shovel');
  }

  // 3. Chopping tree with wooden_axe + cobblestone upgrades to stone_axe before first swing
  {
    const blocks = new Map();
    const setBlk = (x, y, z, name) => {
      const id = registry.blocksByName[name]?.id ?? 0;
      blocks.set(`${x},${y},${z}`, { name, type: id, position: new Vec3(x, y, z), boundingBox: id === 0 ? 'empty' : 'block' });
    };
    for (let x = -2; x <= 6; x++) for (let z = -2; z <= 2; z++) setBlk(x, 63, z, 'grass_block');
    for (let y = 64; y <= 67; y++) setBlk(2, y, 0, 'oak_log');
    const { bot, state } = createMockBot({
      items: [
        { name: 'stone_pickaxe', count: 1 },
        { name: 'wooden_axe', count: 1 },
        { name: 'cobblestone', count: 3 },
        { name: 'stick', count: 2 },
        { name: 'crafting_table', count: 1 },
      ],
      heldItem: { name: 'wooden_axe', count: 1 },
      blocks,
    });
    const digHeld = [];
    bot.collectBlock = { collect: async () => {} };
    bot.pathfinder = {
      goto: async (g) => { bot.entity.position = new Vec3(Math.floor(g.x) + 0.5, 64, Math.floor(g.z) + 0.5); },
    };
    bot.dig = async (blk) => {
      digHeld.push(state.held?.name ?? null);
      blocks.delete(`${Math.floor(blk.position.x)},${Math.floor(blk.position.y)},${Math.floor(blk.position.z)}`);
      state.inv.push({ name: 'oak_log', count: 1 });
    };
    const crafting = {
      craftItem: async (name) => {
        state.inv.push({ name, count: 1 });
        return { name, count: 1 };
      },
    };
    const survival = new SurvivalManager(bot, { owner: 'araslime' }, { crafting, log: () => {} });
    survival._timeouts.verifyDelayMs = 0;
    survival._timeouts.dropWaitMs = 0;
    await survival.gather('gỗ', 4);
    assert.equal(digHeld[0], 'stone_axe');
  }

  // 4. Hunting food animal with wooden_sword in slot 0 + cobblestone upgrades to stone_sword and equips it
  {
    const { bot, state } = createMockBot({
      items: [
        { name: 'wooden_sword', count: 1 },
        { name: 'cobblestone', count: 2 },
        { name: 'stick', count: 1 },
        { name: 'crafting_table', count: 1 },
      ],
      heldItem: { name: 'wooden_sword', count: 1 },
      entities: { 1: { id: 1, name: 'cow', position: new Vec3(2, 64, 0), health: 10 } },
    });
    let attackedWith = null;
    bot.attack = async (ent) => {
      attackedWith = state.held?.name ?? null;
      ent.health = 0;
    };
    const crafting = {
      craftItem: async (name) => {
        state.inv.push({ name, count: 1 });
        return { name, count: 1 };
      },
    };
    const mf = new MiningFarmingManager(bot, {}, { crafting, seedWaitMs: 0 });
    await mf.huntNearbyFoodAnimal();
    assert.equal(attackedWith, 'stone_sword');
  }

  // 5. CompanionManager.tickAutoUpgrade batch-crafts all affordable stone tools in one pass
  {
    const { bot, state } = createMockBot({
      items: [
        { name: 'wooden_pickaxe', count: 1 },
        { name: 'wooden_sword', count: 1 },
        { name: 'wooden_axe', count: 1 },
        { name: 'wooden_shovel', count: 1 },
        { name: 'cobblestone', count: 12 },
        { name: 'stick', count: 8 },
      ],
    });
    const crafted = [];
    const takeInv = (name, n) => {
      const item = state.inv.find((i) => i.name === name);
      if (item) item.count -= n;
    };
    const crafting = {
      craftItem: async (name) => {
        crafted.push(name);
        if (name === 'stone_pickaxe' || name === 'stone_axe') { takeInv('cobblestone', 3); takeInv('stick', 2); }
        if (name === 'stone_sword') { takeInv('cobblestone', 2); takeInv('stick', 1); }
        if (name === 'stone_shovel') { takeInv('cobblestone', 1); takeInv('stick', 2); }
        state.inv.push({ name, count: 1 });
        return { name, count: 1 };
      },
    };
    const eq = new EquipmentManager(bot);
    const companion = new CompanionManager({
      bot,
      config: { owner: 'araslime', companion: { autoUpgrade: true, ambientChatter: false } },
      state: {},
      combat: { busy: false },
      survival: { busy: false },
      tasks: { active: null },
      equipment: eq,
      crafting,
    }, { enabledChat: false, enabledIdle: true });
    await companion.tickAutoUpgrade(200_000);
    assert.deepEqual(crafted, ['stone_pickaxe', 'stone_sword', 'stone_axe', 'stone_shovel']);
  }
});

test('Strict upgrade priority (pickaxe -> sword -> axe -> armor -> shovel), full diamond progression, and player command supremacy', async () => {
  // 1. Exact diamond upgrade sequence & hasFullDiamondGear check
  {
    const slots = new Array(46).fill(null);
    const items = [
      { name: 'iron_pickaxe', count: 1 },
      { name: 'iron_sword', count: 1 },
      { name: 'iron_axe', count: 1 },
      { name: 'iron_shovel', count: 1 },
      { name: 'shield', count: 1 },
      { name: 'bucket', count: 1 },
      { name: 'diamond', count: 40 },
      { name: 'stick', count: 8 },
    ];
    const bot = {
      registry,
      game: { dimension: 'overworld' },
      heldItem: null,
      inventory: { items: () => items, slots },
    };
    const eq = new EquipmentManager(bot);
    assert.equal(eq.hasFullDiamondGear(), false);

    const sequence = [];
    for (let i = 0; i < 8; i++) {
      const next = eq.planNextGearUpgrade();
      assert.ok(next, `expected next upgrade at step ${i}`);
      sequence.push(next.item);
      items.push({ name: next.item, count: 1 });
    }
    assert.deepEqual(sequence, [
      'diamond_pickaxe',
      'diamond_sword',
      'diamond_axe',
      'diamond_chestplate',
      'diamond_leggings',
      'diamond_helmet',
      'diamond_boots',
      'diamond_shovel',
    ]);
    assert.equal(eq.hasFullDiamondGear(), true);
  }

  // 2. Material reservation: 3 diamonds + iron_pickaxe + iron_axe -> do NOT spend on diamond_axe on wood, DO craft diamond_pickaxe on stone
  {
    const { bot, state } = createMockBot({
      items: [
        { name: 'iron_pickaxe', count: 1 },
        { name: 'iron_axe', count: 1 },
        { name: 'diamond', count: 3 },
        { name: 'stick', count: 4 },
        { name: 'crafting_table', count: 1 },
      ],
      heldItem: { name: 'iron_axe', count: 1 },
    });
    const crafted = [];
    const crafting = {
      craftItem: async (name) => {
        crafted.push(name);
        state.inv.push({ name, count: 1 });
        return { name, count: 1 };
      },
    };
    await ensureAndEquipToolForBlock(bot, { name: 'oak_log' }, { crafting });
    assert.equal(crafted.length, 0, 'must reserve 3 diamonds for diamond_pickaxe instead of crafting diamond_axe');
    assert.equal(state.held?.name, 'iron_axe');

    await ensureAndEquipToolForBlock(bot, { name: 'stone' }, { crafting });
    assert.equal(crafted[0], 'diamond_pickaxe');
    assert.equal(state.held?.name, 'diamond_pickaxe');
  }

  // 3. Autonomous diamond seeking runs when below full diamond gear, and stops once full diamond gear is owned
  {
    const slots = new Array(46).fill(null);
    const { bot, state } = createMockBot({
      pos: new Vec3(20.5, 64, 0.5),
      items: [
        { name: 'iron_pickaxe', count: 1 },
        { name: 'iron_sword', count: 1 },
        { name: 'iron_axe', count: 1 },
        { name: 'shield', count: 1 },
        { name: 'iron_chestplate', count: 1 },
        { name: 'iron_leggings', count: 1 },
        { name: 'iron_helmet', count: 1 },
        { name: 'iron_boots', count: 1 },
        { name: 'coal', count: 32 },
        { name: 'cobblestone', count: 64 },
        { name: 'oak_log', count: 36 },
        { name: 'cooked_beef', count: 16 },
        { name: 'iron_ingot', count: 32 },
      ],
    });
    bot.inventory.slots = slots;
    let prospectCalls = 0;
    const eq = new EquipmentManager(bot);
    const companion = new CompanionManager({
      bot,
      config: { owner: 'araslime', companion: { idleLife: true, autoFarm: true, ambientChatter: false } },
      state: { stayPut: false, autoFarmEnabled: true },
      combat: { busy: false },
      survival: { busy: false, gather: async () => 0 },
      equipment: eq,
      tasks: {},
      crafting: {},
      mining: {
        digDiamondProspect: async () => {
          prospectCalls++;
          return { steps: 6, reachedDiamondLayer: true };
        },
      },
      home: { get: () => new Vec3(0, 64, 0), getStorageChest: () => null },
      log: () => {},
    }, { enabledChat: false, enabledIdle: true });

    const run1 = await companion.tickSurvivalAutonomy(100_000, { force: true });
    assert.equal(run1?.kind, 'auto_seek_diamond');
    assert.equal(prospectCalls, 1);

    state.inv.push(
      { name: 'diamond_pickaxe', count: 1 },
      { name: 'diamond_sword', count: 1 },
      { name: 'diamond_axe', count: 1 },
      { name: 'diamond_chestplate', count: 1 },
      { name: 'diamond_leggings', count: 1 },
      { name: 'diamond_helmet', count: 1 },
      { name: 'diamond_boots', count: 1 },
    );
    const run2 = await companion.tickSurvivalAutonomy(200_000, { force: true });
    assert.equal(run2, null, 'should stop diamond seeking once full diamond gear is complete');
  }

  // 4. Player Command Supremacy: active BACKGROUND task is immediately aborted on player command, and tickIdle waits while pendingQuantity is active
  {
    const { bot } = createMockBot();
    const stoppedReasons = [];
    const tasks = {
      busy: false,
      paused: false,
      active: { task: { name: 'tu_farm_da', autoFarm: true }, priority: TASK_TIERS.BACKGROUND },
    };
    const state = { pendingQuantity: null, pendingAction: null, pendingBuild: null, lastPlayerCommandAt: 0 };
    const dispatcher = createCommandDispatcher({
      bot,
      tasks,
      combat: { busy: false },
      survival: { busy: false, countMatchingItems: () => 0 },
      crafting: {},
      mining: {},
      state,
      stopCurrentTask: (reason) => {
        stoppedReasons.push(reason);
        tasks.active = null;
      },
      runStepTask: async () => {},
      sendReply: async () => {},
      log: () => {},
    });

    await dispatcher.dispatchParsedCommand({ type: 'gather', count: 16, target: 'sat', needsCount: true }, 'araslime', () => {});
    assert.equal(stoppedReasons.length, 1);
    assert.equal(tasks.active, null);
    assert.ok(state.pendingQuantity);

    let upgradeChecked = 0;
    const companion = new CompanionManager({
      bot,
      config: { owner: 'araslime', companion: { idleLife: true, autoUpgrade: true } },
      state,
      combat: { busy: false },
      survival: { busy: false },
      tasks: { active: null },
      equipment: { planNextGearUpgrade: () => { upgradeChecked++; return { action: 'craft', item: 'stone_pickaxe', count: 1 }; } },
      crafting: { craftItem: async () => {} },
    }, { enabledChat: false, enabledIdle: true });

    const idleActed = await companion.tickIdle(Date.now());
    assert.equal(idleActed, false);
    assert.equal(upgradeChecked, 0, 'background auto-upgrade must pause while awaiting player prompt');
  }
});

