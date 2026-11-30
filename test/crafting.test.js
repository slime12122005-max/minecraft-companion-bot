import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import { CraftManager, planCraftDependencies, resolveCraftName, resolveSmeltInputs } from '../src/crafting.js';

test('resolves Vietnamese and English crafting and smelting aliases', () => {
  assert.equal(resolveCraftName('cuốc sắt'), 'iron_pickaxe');
  assert.equal(resolveCraftName('bàn chế tạo'), 'crafting_table');
  assert.equal(resolveCraftName('khiên'), 'shield');
  assert.deepEqual(resolveSmeltInputs('sắt'), ['raw_iron', 'iron_ore', 'deepslate_iron_ore']);
  assert.deepEqual(resolveSmeltInputs('thịt'), ['beef', 'porkchop', 'chicken', 'mutton', 'rabbit']);
});

test('CraftManager crafts intermediate planks and sticks recursively for wooden_pickaxe', async () => {
  const counts = new Map([[17, 2]]); // 2 oak_log
  const craftedSteps = [];
  const tablePos = new Vec3(2, 64, 0);

  const recipes = {
    // oak_planks (5): 1 oak_log (17) -> 4 planks
    5: [{ result: { id: 5, count: 4 }, requiresTable: false, delta: [{ id: 17, count: -1 }, { id: 5, count: 4 }] }],
    // stick (280): 2 oak_planks (5) -> 4 sticks
    280: [{ result: { id: 280, count: 4 }, requiresTable: false, delta: [{ id: 5, count: -2 }, { id: 280, count: 4 }] }],
    // wooden_pickaxe (270): 3 oak_planks (5) + 2 sticks (280) -> 1 pickaxe (requires table)
    270: [{ result: { id: 270, count: 1 }, requiresTable: true, delta: [{ id: 5, count: -3 }, { id: 280, count: -2 }, { id: 270, count: 1 }] }],
  };

  const bot = {
    entity: { position: new Vec3(0, 64, 0) },
    registry: {
      blocksByName: { crafting_table: { id: 58 } },
      itemsByName: {
        oak_log: { id: 17 },
        oak_planks: { id: 5 },
        stick: { id: 280 },
        wooden_pickaxe: { id: 270 },
      },
    },
    inventory: {
      count: (id) => counts.get(id) ?? 0,
      items: () => [],
    },
    findBlock: ({ matching }) => (matching === 58 ? { name: 'crafting_table', position: tablePos } : null),
    recipesAll: (id) => recipes[id] ?? [],
    recipesFor: (id) => recipes[id] ?? [],
    craft: async (recipe, times, table) => {
      craftedSteps.push({ id: recipe.result.id, times, hasTable: !!table });
      for (const d of recipe.delta) {
        counts.set(d.id, (counts.get(d.id) ?? 0) + d.count * times);
      }
    },
  };

  const craft = new CraftManager(bot, {}, { log: () => {} });
  const res = await craft.craftItem('cuốc gỗ', 1);
  assert.equal(res.name, 'wooden_pickaxe');
  assert.equal(counts.get(270), 1);
  assert.ok((counts.get(5) ?? 0) >= 0);
  assert.ok(craftedSteps.some(s => s.id === 5));
  assert.ok(craftedSteps.some(s => s.id === 280));
  assert.ok(craftedSteps.some(s => s.id === 270 && s.hasTable));
});

test('CraftManager.smeltItem loads fuel + input, takes output, and closes furnace', async () => {
  let outputTaken = false;
  let closed = false;
  let putFuelArgs = null;
  let putInputArgs = null;

  const bot = {
    entity: { position: new Vec3(0, 64, 0) },
    registry: { blocksByName: { furnace: { id: 61 } } },
    inventory: {
      items: () => [
        { name: 'raw_iron', type: 700, count: 4 },
        { name: 'coal', type: 263, count: 2 },
      ],
    },
    findBlock: () => ({ name: 'furnace', position: new Vec3(1, 64, 0) }),
    openFurnace: async () => ({
      putFuel: async (t, _m, c) => { putFuelArgs = { t, c }; },
      putInput: async (t, _m, c) => { putInputArgs = { t, c }; },
      outputItem: () => (outputTaken ? null : { name: 'iron_ingot', count: 4 }),
      takeOutput: async () => { outputTaken = true; },
      close: () => { closed = true; },
    }),
  };

  const craft = new CraftManager(bot, {}, { log: () => {} });
  const res = await craft.smeltItem('sắt', 4, null, { pollMs: 5, timeoutMs: 200 });
  assert.deepEqual(putFuelArgs, { t: 263, c: 1 });
  assert.deepEqual(putInputArgs, { t: 700, c: 4 });
  assert.deepEqual(res, { name: 'iron_ingot', count: 4, requested: 4 });
  assert.equal(closed, true);
});

test('resolveCraftName matches plank variant from inventory logs and falls back to oak_planks', () => {
  assert.equal(resolveCraftName('ván gỗ', null, [{ name: 'birch_log', count: 2 }]), 'birch_planks');
  assert.equal(resolveCraftName('planks', null, [{ name: 'spruce_log', count: 1 }]), 'spruce_planks');
  assert.equal(resolveCraftName('ván gỗ', null, []), 'oak_planks');
});

test('CraftManager does not craft or place crafting_table when primary ore ingredients are missing', async () => {
  let placedTable = false;
  let craftedTable = false;
  const counts = new Map([[17, 4]]); // only 4 oak_log, 0 diamonds

  const recipes = {
    5: [{ result: { id: 5, count: 4 }, requiresTable: false, delta: [{ id: 17, count: -1 }, { id: 5, count: 4 }] }],
    280: [{ result: { id: 280, count: 4 }, requiresTable: false, delta: [{ id: 5, count: -2 }, { id: 280, count: 4 }] }],
    58: [{ result: { id: 58, count: 1 }, requiresTable: false, delta: [{ id: 5, count: -4 }, { id: 58, count: 1 }] }],
    278: [{
      result: { id: 278, count: 1 },
      requiresTable: true,
      delta: [{ id: 264, count: -3 }, { id: 280, count: -2 }, { id: 278, count: 1 }],
    }],
  };

  const bot = {
    entity: { position: new Vec3(0, 64, 0) },
    registry: {
      blocksByName: { crafting_table: { id: 58 } },
      itemsByName: {
        oak_log: { id: 17 },
        oak_planks: { id: 5 },
        stick: { id: 280 },
        crafting_table: { id: 58 },
        diamond: { id: 264 },
        diamond_pickaxe: { id: 278 },
      },
    },
    inventory: {
      count: (id) => counts.get(id) ?? 0,
      items: () => [],
    },
    findBlock: () => null,
    blockAt: () => ({ name: 'air' }),
    equip: async () => {},
    placeBlock: async () => { placedTable = true; },
    recipesAll: (id) => recipes[id] ?? [],
    recipesFor: (id) => recipes[id] ?? [],
    craft: async (recipe) => {
      if (recipe.result.id === 58) craftedTable = true;
    },
  };

  const craft = new CraftManager(bot, {}, { log: () => {} });
  await assert.rejects(craft.craftItem('cuốc kim cương', 1), /Thiếu nguyên liệu/);
  assert.equal(craftedTable, false);
  assert.equal(placedTable, false);
});

test('CraftManager.smeltItem computes plank fuel, caps batch when fuel is partial, rejects <1 fuel, and auto-crafts furnace', async () => {
  // 1) 8 beef + 6 oak_planks -> needs ceil(8 / 1.5) = 6 planks; default timeout scales cleanly
  let fuel1 = null;
  let input1 = null;
  let ready1 = false;
  setTimeout(() => { ready1 = true; }, 20);
  const botPlanks = {
    entity: { position: new Vec3(0, 64, 0) },
    registry: { blocksByName: { furnace: { id: 61 } } },
    inventory: {
      items: () => [
        { name: 'beef', type: 363, count: 8 },
        { name: 'oak_planks', type: 5, count: 6 },
      ],
    },
    findBlock: () => ({ name: 'furnace', position: new Vec3(1, 64, 0) }),
    openFurnace: async () => ({
      putFuel: async (_t, _m, c) => { fuel1 = c; },
      putInput: async (_t, _m, c) => { input1 = c; },
      outputItem: () => (ready1 ? { name: 'cooked_beef', count: 8 } : null),
      takeOutput: async () => { ready1 = false; },
      close: () => {},
    }),
  };
  const craft1 = new CraftManager(botPlanks, {}, { log: () => {} });
  const res1 = await craft1.smeltItem('thịt', 8, null, { pollMs: 5 });
  assert.equal(fuel1, 6);
  assert.equal(input1, 8);
  assert.deepEqual(res1, { name: 'cooked_beef', count: 8, requested: 8 });

  // 2) 8 beef + 2 oak_planks (max 3 items) -> caps input to 3
  let fuel2 = null;
  let input2 = null;
  let taken2 = false;
  const botPartial = {
    entity: { position: new Vec3(0, 64, 0) },
    registry: { blocksByName: { furnace: { id: 61 } } },
    inventory: {
      items: () => [
        { name: 'beef', type: 363, count: 8 },
        { name: 'oak_planks', type: 5, count: 2 },
      ],
    },
    findBlock: () => ({ name: 'furnace', position: new Vec3(1, 64, 0) }),
    openFurnace: async () => ({
      putFuel: async (_t, _m, c) => { fuel2 = c; },
      putInput: async (_t, _m, c) => { input2 = c; },
      outputItem: () => (taken2 ? null : { name: 'cooked_beef', count: 3 }),
      takeOutput: async () => { taken2 = true; },
      close: () => {},
    }),
  };
  const craft2 = new CraftManager(botPartial, {}, { log: () => {} });
  const res2 = await craft2.smeltItem('thịt', 8, null, { pollMs: 5, timeoutMs: 100 });
  assert.equal(fuel2, 2);
  assert.equal(input2, 3);
  assert.deepEqual(res2, { name: 'cooked_beef', count: 3, requested: 3 });

  // 3) 1 stick (0.5 items < 1) rejects before opening furnace
  const botTinyFuel = {
    inventory: {
      items: () => [
        { name: 'beef', type: 363, count: 2 },
        { name: 'stick', type: 280, count: 1 },
      ],
    },
  };
  const craftTiny = new CraftManager(botTinyFuel, {}, { log: () => {} });
  await assert.rejects(craftTiny.smeltItem('thịt', 2), /Nhiên liệu không đủ/);

  // 4) Auto-crafts furnace from 8 cobblestone when no furnace is nearby, or gives clear error when missing
  let hasFurnacePlaced = false;
  let cobbleCount = 8;
  let furnaceItemCount = 0;
  let furnaceTaken = false;
  const botAutoFurnace = {
    entity: { position: new Vec3(0, 64, 0) },
    registry: {
      blocksByName: { furnace: { id: 61 }, crafting_table: { id: 58 } },
      itemsByName: { furnace: { id: 61 }, cobblestone: { id: 4 } },
    },
    inventory: {
      count: (id) => (id === 4 ? cobbleCount : id === 61 ? furnaceItemCount : 0),
      items: () => {
        const list = [
          { name: 'raw_iron', type: 700, count: 2 },
          { name: 'coal', type: 263, count: 1 },
        ];
        if (cobbleCount > 0) list.push({ name: 'cobblestone', type: 4, count: cobbleCount });
        if (furnaceItemCount > 0) list.push({ name: 'furnace', type: 61, count: furnaceItemCount });
        return list;
      },
    },
    findBlock: ({ matching }) => {
      if (matching === 58) return { name: 'crafting_table', position: new Vec3(1, 64, 0) };
      if (Array.isArray(matching) && hasFurnacePlaced) return { name: 'furnace', position: new Vec3(1, 64, 0) };
      return null;
    },
    blockAt: (p) => {
      if (hasFurnacePlaced && Math.floor(p.x) === 1 && Math.floor(p.y) === 64 && Math.floor(p.z) === 0) {
        return { name: 'furnace', position: p };
      }
      if (Math.floor(p.y) === 63) return { name: 'stone', position: p };
      return { name: 'air', position: p };
    },
    recipesAll: (id) => (id === 61 ? [{ result: { id: 61, count: 1 }, requiresTable: true, delta: [{ id: 4, count: -8 }] }] : []),
    recipesFor: (id) => (id === 61 ? [{ result: { id: 61, count: 1 }, requiresTable: true, delta: [{ id: 4, count: -8 }] }] : []),
    craft: async () => { cobbleCount -= 8; furnaceItemCount += 1; },
    equip: async () => {},
    placeBlock: async () => { furnaceItemCount = 0; hasFurnacePlaced = true; },
    openFurnace: async () => ({
      putFuel: async () => {},
      putInput: async () => {},
      outputItem: () => (furnaceTaken ? null : { name: 'iron_ingot', count: 2 }),
      takeOutput: async () => { furnaceTaken = true; },
      close: () => {},
    }),
  };
  const craftAuto = new CraftManager(botAutoFurnace, {}, { log: () => {} });
  const resAuto = await craftAuto.smeltItem('sắt', 2, null, { pollMs: 5, timeoutMs: 100 });
  assert.equal(hasFurnacePlaced, true);
  assert.deepEqual(resAuto, { name: 'iron_ingot', count: 2, requested: 2 });

  const botNoFurnace = {
    entity: { position: new Vec3(0, 64, 0) },
    registry: { blocksByName: { furnace: { id: 61 } } },
    inventory: {
      items: () => [
        { name: 'raw_iron', type: 700, count: 2 },
        { name: 'coal', type: 263, count: 1 },
      ],
    },
    findBlock: () => null,
    blockAt: () => ({ name: 'air' }),
  };
  const craftFail = new CraftManager(botNoFurnace, {}, { log: () => {} });
  await assert.rejects(craftFail.smeltItem('sắt', 2), /Không có lò nung gần đây và thiếu 8 đá cuội để làm lò/);
});

test('planCraftDependencies resolves multi-tier craft+smelt chain and CraftManager auto-smelts missing iron_ingot', async () => {
  const plan = planCraftDependencies('iron_pickaxe', 1, [
    { name: 'raw_iron', count: 3 },
    { name: 'oak_log', count: 3 },
    { name: 'cobblestone', count: 8 },
  ]);
  assert.equal(plan.some(s => s.action === 'missing'), false);
  assert.ok(plan.some(s => s.action === 'smelt' && s.item === 'iron_ingot' && s.count === 3));
  assert.equal(plan[plan.length - 1].item, 'iron_pickaxe');

  const counts = new Map([
    [17, 2],   // oak_log
    [700, 3],  // raw_iron
    [263, 2],  // coal
  ]);
  let furnaceSmelted = false;
  const recipes = {
    5: [{ result: { id: 5, count: 4 }, requiresTable: false, delta: [{ id: 17, count: -1 }, { id: 5, count: 4 }] }],
    280: [{ result: { id: 280, count: 4 }, requiresTable: false, delta: [{ id: 5, count: -2 }, { id: 280, count: 4 }] }],
    257: [{ result: { id: 257, count: 1 }, requiresTable: true, delta: [{ id: 265, count: -3 }, { id: 280, count: -2 }, { id: 257, count: 1 }] }],
  };

  const bot = {
    entity: { position: new Vec3(0, 64, 0) },
    registry: {
      blocksByName: { crafting_table: { id: 58 }, furnace: { id: 61 } },
      items: {
        17: { id: 17, name: 'oak_log' },
        5: { id: 5, name: 'oak_planks' },
        280: { id: 280, name: 'stick' },
        265: { id: 265, name: 'iron_ingot' },
        257: { id: 257, name: 'iron_pickaxe' },
        700: { id: 700, name: 'raw_iron' },
        263: { id: 263, name: 'coal' },
      },
      itemsByName: {
        oak_log: { id: 17 },
        oak_planks: { id: 5 },
        stick: { id: 280 },
        iron_ingot: { id: 265 },
        iron_pickaxe: { id: 257 },
      },
    },
    inventory: {
      count: (id) => counts.get(id) ?? 0,
      items: () => [
        { name: 'oak_log', type: 17, count: counts.get(17) ?? 0 },
        { name: 'raw_iron', type: 700, count: counts.get(700) ?? 0 },
        { name: 'coal', type: 263, count: counts.get(263) ?? 0 },
      ].filter(i => i.count > 0),
    },
    findBlock: ({ matching }) => {
      const ids = Array.isArray(matching) ? matching : [matching];
      if (ids.includes(58)) return { name: 'crafting_table', position: new Vec3(1, 64, 0) };
      if (ids.includes(61)) return { name: 'furnace', position: new Vec3(2, 64, 0) };
      return null;
    },
    openFurnace: async () => ({
      putFuel: async (t, _m, c) => { counts.set(t, (counts.get(t) ?? 0) - c); },
      putInput: async (t, _m, c) => { counts.set(t, (counts.get(t) ?? 0) - c); },
      outputItem: () => (furnaceSmelted ? null : { name: 'iron_ingot', count: 3 }),
      takeOutput: async () => {
        furnaceSmelted = true;
        counts.set(265, (counts.get(265) ?? 0) + 3);
      },
      close: () => {},
    }),
    recipesAll: (id) => recipes[id] ?? [],
    recipesFor: (id) => recipes[id] ?? [],
    craft: async (recipe, times) => {
      for (const d of recipe.delta) counts.set(d.id, (counts.get(d.id) ?? 0) + d.count * times);
    },
  };

  const craft = new CraftManager(bot, {}, { log: () => {} });
  const res = await craft.craftItem('iron_pickaxe', 1);
  assert.equal(res.name, 'iron_pickaxe');
  assert.equal(furnaceSmelted, true);
  assert.equal(counts.get(257), 1);
});

test('CraftManager._moveNextTo retries on GoalChanged when interrupted and waits while paused', async () => {
  let paused = false;
  let interrupted = false;
  let gotoCalls = 0;
  const bot = {
    entity: { position: new Vec3(0, 64, 0) },
    registry: {
      blocksByName: { crafting_table: { id: 58 } },
      itemsByName: {
        oak_planks: { id: 5 },
        stick: { id: 280 },
        wooden_pickaxe: { id: 270 },
      },
    },
    inventory: {
      count: (id) => ({ 5: 3, 280: 2 }[id] ?? 0),
      items: () => [],
    },
    findBlock: () => ({ name: 'crafting_table', position: new Vec3(10, 64, 0) }),
    pathfinder: {
      goto: async () => {
        gotoCalls += 1;
        if (gotoCalls === 1) {
          paused = true;
          interrupted = true;
          setTimeout(() => {
            paused = false;
          }, 30);
          const err = new Error('Goal changed by combat');
          err.name = 'GoalChanged';
          throw err;
        }
        interrupted = false;
        bot.entity.position = new Vec3(9, 64, 0);
      },
    },
    recipesAll: (id) => (id === 270 ? [{
      result: { id: 270, count: 1 },
      requiresTable: true,
      delta: [{ id: 5, count: -3 }, { id: 280, count: -2 }, { id: 270, count: 1 }],
    }] : []),
    recipesFor: (id) => (id === 270 ? [{
      result: { id: 270, count: 1 },
      requiresTable: true,
      delta: [{ id: 5, count: -3 }, { id: 280, count: -2 }, { id: 270, count: 1 }],
    }] : []),
    craft: async () => {},
  };

  const craft = new CraftManager(bot, {}, {
    log: () => {},
    isPaused: () => paused,
    isInterrupted: () => interrupted,
  });
  const res = await craft.craftItem('wooden_pickaxe', 1);
  assert.equal(res.name, 'wooden_pickaxe');
  assert.equal(gotoCalls, 2);
});

test('CraftManager reclaims temporary crafting_table when >24 blocks from home and keeps it near base', async () => {
  const makeTableBot = (botPos) => {
    const world = new Map();
    world.set(`${botPos.x + 1},${botPos.y - 1},${botPos.z}`, { name: 'stone', position: new Vec3(botPos.x + 1, botPos.y - 1, botPos.z) });
    const dug = [];
    const counts = new Map([[5, 7], [280, 2], [58, 1]]);
    const recipes = {
      270: [{ result: { id: 270, count: 1 }, requiresTable: true, delta: [{ id: 5, count: -3 }, { id: 280, count: -2 }, { id: 270, count: 1 }] }],
    };
    const keyOf = p => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
    return {
      dug,
      bot: {
        entity: { position: botPos },
        registry: {
          blocksByName: { crafting_table: { id: 58 } },
          itemsByName: { oak_planks: { id: 5 }, stick: { id: 280 }, crafting_table: { id: 58 }, wooden_pickaxe: { id: 270 } },
        },
        inventory: {
          count: (id) => counts.get(id) ?? 0,
          items: () => [{ name: 'crafting_table', type: 58, count: counts.get(58) ?? 0 }].filter(i => i.count > 0),
        },
        findBlock: () => null,
        blockAt: (p) => world.get(keyOf(p)) ?? { name: 'air', position: p },
        equip: async () => {},
        placeBlock: async (below, face) => {
          const placedPos = below.position.offset(face.x, face.y, face.z);
          world.set(keyOf(placedPos), { name: 'crafting_table', position: placedPos });
          counts.set(58, 0);
        },
        dig: async (b) => {
          dug.push(b.name);
          world.delete(keyOf(b.position));
        },
        recipesAll: (id) => recipes[id] ?? [],
        recipesFor: (id) => recipes[id] ?? [],
        craft: async (recipe, times) => {
          for (const d of recipe.delta) counts.set(d.id, (counts.get(d.id) ?? 0) + d.count * times);
        },
      },
    };
  };

  const home = { get: () => ({ x: 0, y: 64, z: 0 }) };

  // Far from home (50 blocks away) -> temporary crafting table is dug back up
  const far = makeTableBot(new Vec3(50, 64, 0));
  const craftFar = new CraftManager(far.bot, {}, { home });
  await craftFar.craftItem('wooden_pickaxe', 1);
  assert.deepEqual(far.dug, ['crafting_table']);

  // Near base (10 blocks away) -> crafting table stays at base
  const near = makeTableBot(new Vec3(10, 64, 0));
  const craftNear = new CraftManager(near.bot, {}, { home });
  await craftNear.craftItem('wooden_pickaxe', 1);
  assert.deepEqual(near.dug, []);
});

test('1.21.1 2x2 inventory crafting deadlock guard prevents multi-slot crafting_table hang and resets stranded grid', async () => {
  const { EventEmitter } = await import('node:events');
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const mineflayerPkgPath = req.resolve('mineflayer/package.json');
  const mfReq = createRequire(mineflayerPkgPath);
  const reg = mfReq('prismarine-registry')('1.21.1');
  const Recipe = mfReq('prismarine-recipe')(reg).Recipe;
  const windows = mfReq('prismarine-windows')('1.21.1');
  const Item = mfReq('prismarine-item')(reg);

  const inv = windows.createWindow(0, 'minecraft:inventory', 'Inventory');
  const putInv = (slot, name, count) => {
    const def = reg.itemsByName[name];
    inv.updateSlot(slot, new Item(def.id, count, null));
  };
  putInv(9, 'birch_log', 10);

  const clientWrites = [];
  let tablePlacedPos = null;
  const world = new Map();
  for (let x = -2; x <= 4; x++) {
    for (let z = -2; z <= 4; z++) {
      world.set(`${x},63,${z}`, { name: 'grass_block', type: reg.blocksByName.grass_block.id, position: new Vec3(x, 63, z), boundingBox: 'block' });
    }
  }
  const keyOf = p => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;

  const bot = new EventEmitter();
  bot.registry = reg;
  bot.inventory = inv;
  bot.currentWindow = null;
  bot.entity = { position: new Vec3(0.5, 64, 0.5) };
  bot.entities = {};
  bot.quickBarSlot = 0;
  bot.supportFeature = (feat) => feat === 'stateIdUsed';
  bot._client = {
    write: (name, data) => {
      clientWrites.push({ name, data });
    },
  };
  bot._syncWindow = async (win) => {
    win.emit('updateSlot:0', win.slots[0], win.slots[0]);
  };
  bot.findBlock = ({ matching }) => {
    if (!tablePlacedPos) return null;
    const ids = Array.isArray(matching) ? matching : [matching];
    if (ids.includes(reg.blocksByName.crafting_table.id)) {
      return { name: 'crafting_table', type: reg.blocksByName.crafting_table.id, position: tablePlacedPos };
    }
    return null;
  };
  bot.blockAt = (p) => world.get(keyOf(p)) ?? { name: 'air', type: 0, position: p, boundingBox: 'empty' };
  bot.equip = async () => {};
  bot.placeBlock = async (below, face) => {
    tablePlacedPos = below.position.offset(face.x, face.y, face.z);
    world.set(keyOf(tablePlacedPos), { name: 'crafting_table', type: reg.blocksByName.crafting_table.id, position: tablePlacedPos, boundingBox: 'block' });
    const ctId = reg.itemsByName.crafting_table.id;
    const ctItem = inv.items().find(i => i.type === ctId);
    if (ctItem) inv.updateSlot(ctItem.slot, null);
  };
  // Simulate 1.21.1 clickWindow waiting on updateSlot:0 for slots 0..4 without server set_slot on intermediate placements
  bot.clickWindow = async (slot) => {
    const win = bot.currentWindow || bot.inventory;
    if (win.type === 'minecraft:inventory' && slot >= 0 && slot <= 4) {
      await new Promise((resolve) => win.once('updateSlot:0', resolve));
    }
  };
  bot.recipesAll = (id, _m, allowTable) => Recipe.find(id, null).filter(r => !r.requiresTable || allowTable);
  bot.recipesFor = (id, _m, minCount, table) => Recipe.find(id, null).filter(r => {
    if (r.requiresTable && !table) return false;
    const c = Math.ceil((minCount ?? 1) / r.result.count);
    return r.delta.every(d => inv.count(d.id, d.metadata) + d.count * c >= 0);
  });
  bot.craft = async (recipe, times, table) => {
    if (!table) {
      // Simulates 2x2 clicks on slots 1, 2, 3, 4 where slot 0 stays empty for slots 1..3
      await bot.clickWindow(1, 1, 0);
      await bot.clickWindow(2, 1, 0);
      await bot.clickWindow(3, 1, 0);
    }
    for (const d of recipe.delta) {
      const cur = inv.count(d.id, null);
      const next = cur + d.count * times;
      for (let s = 9; s <= 44; s++) {
        if (inv.slots[s]?.type === d.id) inv.updateSlot(s, null);
      }
      if (next > 0) {
        const empty = inv.firstEmptySlotRange(9, 45);
        inv.updateSlot(empty, new Item(d.id, next, null));
      }
    }
  };

  const craft = new CraftManager(bot, {}, { log: () => {} });
  const res = await craft.craftItem('cúp gỗ', 1);
  assert.equal(res.name, 'wooden_pickaxe');
  assert.ok(inv.count(reg.itemsByName.wooden_pickaxe.id, null) >= 1);
  assert.ok(tablePlacedPos, 'crafting_table should have been crafted and placed');
  assert.ok(clientWrites.some(w => w.name === 'close_window' && w.data?.windowId === 0), '2x2 windowId=0 must be closed to flush stranded slots');
});

test('CraftManager._safeCraft detects ghost craft, rescues stranded 2x2 slots, and retries', async () => {
  const counts = new Map([[17, 2], [38, 0]]);
  const invSlots = new Array(46).fill(null);
  invSlots[1] = { type: 17, name: 'birch_log', count: 1, slot: 1 }; // stranded item in 2x2 slot 1

  let craftAttempts = 0;
  let closeWrites = 0;
  let syncCalls = 0;
  const bot = {
    entity: { position: new Vec3(0, 64, 0) },
    registry: {
      blocksByName: { crafting_table: { id: 58 } },
      itemsByName: { birch_log: { id: 17 }, birch_planks: { id: 38 } },
    },
    inventory: {
      type: 'minecraft:inventory',
      slots: invSlots,
      selectedItem: null,
      count: (id) => counts.get(id) ?? 0,
      items: () => [{ name: 'birch_log', type: 17, count: counts.get(17) ?? 0 }],
    },
    _client: {
      write: (name, data) => {
        if (name === 'close_window' && data?.windowId === 0) {
          closeWrites += 1;
          invSlots[1] = null;
        }
      },
    },
    _syncWindow: async () => { syncCalls += 1; },
    recipesAll: (id) => (id === 38 ? [{ result: { id: 38, count: 4 }, requiresTable: false, delta: [{ id: 17, count: -1 }, { id: 38, count: 4 }] }] : []),
    recipesFor: (id) => (id === 38 ? [{ result: { id: 38, count: 4 }, requiresTable: false, delta: [{ id: 17, count: -1 }, { id: 38, count: 4 }] }] : []),
    craft: async () => {
      craftAttempts += 1;
      if (craftAttempts === 1) {
        // Ghost craft: first attempt returns without incrementing output count
        return;
      }
      counts.set(17, (counts.get(17) ?? 0) - 1);
      counts.set(38, (counts.get(38) ?? 0) + 4);
    },
  };

  const craft = new CraftManager(bot, {}, { log: () => {} });
  const res = await craft.craftItem('birch_planks', 4);
  assert.equal(res.name, 'birch_planks');
  assert.equal(craftAttempts, 2);
  assert.ok(closeWrites >= 2);
  assert.ok(syncCalls >= 2);
});

test('_placeUtilityBlock avoids bot hitbox, supports sloped terrain, and clears low foliage when needed', async () => {
  const keyOf = p => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
  const world = new Map();
  // Bot at (0.85, 64, 0.5) overlaps (1, 64, 0) horizontally; (-1, 64, 0) has stone at dy=-1 -> blocked;
  // only valid open spot is (0, 65, 1) (sloped up +1) or foliage-covered spot
  world.set('1,63,0', { name: 'grass_block', type: 2, position: new Vec3(1, 63, 0), boundingBox: 'block' });
  world.set('-1,63,0', { name: 'grass_block', type: 2, position: new Vec3(-1, 63, 0), boundingBox: 'block' });
  world.set('-1,64,0', { name: 'stone', type: 1, position: new Vec3(-1, 64, 0), boundingBox: 'block' });
  world.set('-1,65,0', { name: 'stone', type: 1, position: new Vec3(-1, 65, 0), boundingBox: 'block' });
  world.set('0,64,1', { name: 'grass_block', type: 2, position: new Vec3(0, 64, 1), boundingBox: 'block' });

  const placedCoords = [];
  const bot = {
    entity: { position: new Vec3(0.85, 64, 0.5) },
    entities: {},
    inventory: { items: () => [{ name: 'crafting_table', type: 58, count: 1 }] },
    blockAt: (p) => world.get(keyOf(p)) ?? { name: 'air', type: 0, position: p, boundingBox: 'empty' },
    equip: async () => {},
    placeBlock: async (below, face) => {
      const target = below.position.offset(face.x, face.y, face.z);
      placedCoords.push(keyOf(target));
      world.set(keyOf(target), { name: 'crafting_table', type: 58, position: target, boundingBox: 'block' });
    },
  };

  const craft = new CraftManager(bot, {}, { log: () => {} });
  const blk = await craft._placeUtilityBlock('crafting_table');
  assert.equal(blk?.name, 'crafting_table');
  assert.equal(placedCoords[0], '0,65,1', 'Must skip overlapping (1,64,0) and place on valid sloped spot (0,65,1)');

  // Now cover only candidate (1,64,0) with birch_leaves while bot is centered at (0.5, 64, 0.5)
  const worldLeaves = new Map();
  worldLeaves.set('1,63,0', { name: 'grass_block', type: 2, position: new Vec3(1, 63, 0), boundingBox: 'block' });
  worldLeaves.set('1,64,0', { name: 'birch_leaves', type: 18, position: new Vec3(1, 64, 0), boundingBox: 'block' });
  const dugLeaves = [];
  const botLeaves = {
    entity: { position: new Vec3(0.5, 64, 0.5) },
    entities: {},
    inventory: { items: () => [{ name: 'crafting_table', type: 58, count: 1 }] },
    blockAt: (p) => worldLeaves.get(keyOf(p)) ?? { name: 'air', type: 0, position: p, boundingBox: 'empty' },
    equip: async () => {},
    dig: async (b) => {
      dugLeaves.push(keyOf(b.position));
      worldLeaves.delete(keyOf(b.position));
    },
    placeBlock: async (below, face) => {
      const target = below.position.offset(face.x, face.y, face.z);
      worldLeaves.set(keyOf(target), { name: 'crafting_table', type: 58, position: target, boundingBox: 'block' });
    },
  };
  const craftLeaves = new CraftManager(botLeaves, {}, { log: () => {} });
  const blk2 = await craftLeaves._placeUtilityBlock('crafting_table');
  assert.equal(blk2?.name, 'crafting_table');
  assert.deepEqual(dugLeaves, ['1,64,0']);
});

test('birch_logx38 + stickx7 prioritizes birch_planks, resolves planCraftDependencies, and completes full mc_plan_execute stone_pickaxe workflow with 0 food', async () => {
  const { EventEmitter } = await import('node:events');
  const { createRequire } = await import('node:module');
  const { createBotSession } = await import('../src/session.js');
  const { DEFAULT_CONFIG } = await import('../src/config.js');
  const { Memory } = await import('../src/memory.js');
  const { TaskCoordinator } = await import('../src/tasks.js');
  const { CommandRouter } = await import('../src/commands.js');

  const plan = planCraftDependencies('wooden_pickaxe', 1, [
    { name: 'birch_log', count: 38 },
    { name: 'stick', count: 7 },
  ]);
  assert.equal(plan.some(s => s.action === 'missing'), false, 'birch_log must satisfy plank dependencies without oak_log');
  assert.ok(plan.some(s => s.action === 'craft' && s.item === 'birch_planks'));
  assert.ok(plan.some(s => s.action === 'craft' && s.item === 'crafting_table'));
  assert.equal(plan.at(-1)?.item, 'wooden_pickaxe');

  const req = createRequire(import.meta.url);
  const mfReq = createRequire(req.resolve('mineflayer/package.json'));
  const reg = mfReq('prismarine-registry')('1.21.1');
  const Recipe = mfReq('prismarine-recipe')(reg).Recipe;
  const windows = mfReq('prismarine-windows')('1.21.1');
  const Item = mfReq('prismarine-item')(reg);

  const inv = windows.createWindow(0, 'minecraft:inventory', 'Inventory');
  const putInv = (slot, name, count) => {
    const def = reg.itemsByName[name];
    inv.updateSlot(slot, new Item(def.id, count, null));
  };
  // Put 1 cherry_log (first in 1.21.1 recipe list, insufficient for table+pick) alongside 38 birch_log + 7 stick
  putInv(9, 'birch_log', 38);
  putInv(10, 'cherry_log', 1);
  putInv(37, 'stick', 7);
  putInv(38, 'birch_sapling', 3);

  const keyOf = p => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
  const world = new Map();
  for (let x = -6; x <= 6; x++) {
    for (let z = -6; z <= 6; z++) {
      world.set(`${x},70,${z}`, { name: 'grass_block', type: reg.blocksByName.grass_block.id, position: new Vec3(x, 70, z), boundingBox: 'block' });
    }
  }
  for (let i = 0; i < 3; i++) {
    const sp = new Vec3(2 + i, 71, 0);
    world.set(keyOf(sp), { name: 'stone', type: reg.blocksByName.stone.id, position: sp, boundingBox: 'block' });
  }

  const tossedItems = [];
  const bot = new EventEmitter();
  bot.username = 'bot_dong_hanh';
  bot.version = '1.21.1';
  bot.health = 20;
  bot.food = 20;
  bot.isAlive = true;
  bot.isSleeping = false;
  bot.game = { dimension: 'overworld' };
  bot.registry = reg;
  bot.inventory = inv;
  bot.currentWindow = null;
  bot.quickBarSlot = 0;
  bot.heldItem = null;
  bot.entity = { position: new Vec3(0.5, 71, 0.5), yaw: 0, pitch: 0, onGround: true, velocity: { x: 0, y: 0, z: 0 }, metadata: { 0: 0 } };
  bot.entities = {};
  bot.players = {
    araslime: { entity: { id: 99, username: 'araslime', position: new Vec3(1.5, 71, 1.5), health: 20 } },
  };
  bot.supportFeature = (feat) => feat === 'stateIdUsed';
  bot._client = { write: () => {} };
  bot._syncWindow = async (win) => {
    win.emit('updateSlot:0', win.slots[0], win.slots[0]);
  };
  bot.pathfinder = { setMovements: () => {}, setGoal: () => {}, goto: async () => {}, isMoving: () => false };
  bot.chat = () => {};
  bot.whisper = () => {};
  bot.lookAt = async () => {};
  bot.look = async () => {};
  bot.stopDigging = () => {};
  bot.equip = async (item) => { bot.heldItem = item; };
  bot.blockAt = (p) => world.get(keyOf(p)) ?? { name: 'air', type: 0, position: new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)), boundingBox: 'empty' };
  bot.findBlock = ({ matching }) => {
    const ids = Array.isArray(matching) ? matching : [matching];
    for (const blk of world.values()) {
      if (typeof matching === 'function' ? matching(blk) : ids.includes(blk.type)) return blk;
    }
    return null;
  };
  bot.findBlocks = ({ matching }) => {
    const ids = Array.isArray(matching) ? matching : [matching];
    const hits = [];
    for (const blk of world.values()) {
      if (typeof matching === 'function' ? matching(blk) : ids.includes(blk.type)) {
        hits.push(blk.position.clone());
      }
    }
    return hits;
  };
  bot.placeBlock = async (below, face) => {
    const target = below.position.offset(face.x, face.y, face.z);
    const heldName = bot.heldItem?.name ?? 'crafting_table';
    const blockDef = reg.blocksByName[heldName];
    world.set(keyOf(target), { name: heldName, type: blockDef.id, position: target, boundingBox: 'block' });
    const invItem = inv.items().find(i => i.name === heldName);
    if (invItem) {
      if (invItem.count > 1) inv.updateSlot(invItem.slot, new Item(invItem.type, invItem.count - 1, null));
      else inv.updateSlot(invItem.slot, null);
    }
  };
  bot.collectBlock = {
    collect: async (blk) => {
      world.delete(keyOf(blk.position));
      const cobbleDef = reg.itemsByName.cobblestone;
      const cur = inv.items().find(i => i.type === cobbleDef.id);
      if (cur) inv.updateSlot(cur.slot, new Item(cobbleDef.id, cur.count + 1, null));
      else inv.updateSlot(inv.firstEmptySlotRange(9, 45), new Item(cobbleDef.id, 1, null));
    },
  };
  bot.toss = async (type, _meta, count) => {
    const entry = inv.items().find(i => i.type === type);
    if (entry) {
      tossedItems.push({ name: entry.name, count });
      if (entry.count > count) inv.updateSlot(entry.slot, new Item(type, entry.count - count, null));
      else inv.updateSlot(entry.slot, null);
    }
  };
  bot.recipesAll = (id, _m, allowTable) => Recipe.find(id, null).filter(r => !r.requiresTable || allowTable);
  bot.recipesFor = (id, _m, minCount, table) => Recipe.find(id, null).filter(r => {
    if (r.requiresTable && !table) return false;
    const c = Math.ceil((minCount ?? 1) / r.result.count);
    return r.delta.every(d => inv.count(d.id, d.metadata) + d.count * c >= 0);
  });
  bot.craft = async (recipe, times) => {
    for (const d of recipe.delta) {
      const cur = inv.count(d.id, null);
      const next = cur + d.count * times;
      for (let s = 9; s <= 44; s++) {
        if (inv.slots[s]?.type === d.id) inv.updateSlot(s, null);
      }
      if (next > 0) {
        const empty = inv.firstEmptySlotRange(9, 45);
        inv.updateSlot(empty, new Item(d.id, next, null));
      }
    }
  };

  const memory = new Memory({ autoSaveMs: 0 });
  const tasks = new TaskCoordinator({ log: () => {} });
  const inboxState = { seq: 0, items: [] };
  const fakeDash = {};
  const session = createBotSession(
    {
      ...DEFAULT_CONFIG,
      dashboard: { enabled: false, host: '127.0.0.1', port: 0 },
      combat: { ...DEFAULT_CONFIG.combat, enabled: false },
      survival: { requireFood: true, minFoodPoints: 20 },
    },
    { llm: {}, memory, tasks, inboxState, router: new CommandRouter(), externalDashboard: fakeDash, createBotFn: () => bot, loadPlugins: false }
  );

  try {
    bot.emit('spawn');
    const planRes = await fakeDash.onPlanExecute({
      goal: 'Ghép ván gỗ, bàn chế tạo, cúp gỗ, đào đá làm cúp đá cho araslime',
      steps: [
        { type: 'command', command: 'chế tạo 8 birch_planks' },
        { type: 'command', command: 'chế tạo crafting_table' },
        { type: 'command', command: 'chế tạo wooden_pickaxe' },
        { type: 'command', command: 'đào 3 stone' },
        { type: 'command', command: 'chế tạo stone_pickaxe' },
        { type: 'command', command: 'đưa stone_pickaxe cho araslime' },
      ],
      wait: true,
    });
    assert.equal(planRes.ok, true, `Plan failed: ${JSON.stringify(planRes)}`);
    assert.equal(planRes.completedSteps.length, 6);
    assert.equal(inv.count(reg.itemsByName.cherry_log.id, null), 1, 'scarce cherry_log must remain untouched when birch_logx38 is abundant');
    assert.ok(inv.count(reg.itemsByName.wooden_pickaxe.id, null) >= 1, 'wooden_pickaxe should be crafted');
    assert.deepEqual(tossedItems, [{ name: 'stone_pickaxe', count: 1 }], 'stone_pickaxe should be delivered to araslime');
  } finally {
    await session.cleanup();
  }
});
