import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { Vec3 } from 'vec3';

import { ActionLedger, regionKey } from '../src/action_ledger.js';
import {
  JevClient,
  pickByDistribution,
  validateOfferedChoice,
  estimateCombatExchange,
  buildCombatQuestions,
  buildSurvivalReactionQuestions,
} from '../src/llm.js';
import { HealthWatchdog } from '../src/session/health_watchdog.js';
import { buildExecutableOptions } from '../src/executable_options.js';
import { BUILTIN_MACROS, MacroRunner, createSessionMacroHandlers } from '../src/skills/macro_runner.js';
import { DashboardServer } from '../src/dashboard.js';
import { CompanionManager } from '../src/companion.js';
import { TaskCoordinator } from '../src/tasks.js';
import { CommandRouter } from '../src/commands.js';
import { DEFAULT_CONFIG } from '../src/config.js';
import { createBotSession } from '../src/session.js';
import { Memory } from '../src/memory.js';

const require = createRequire(import.meta.url);
const mfReq = createRequire(require.resolve('mineflayer/package.json'));
const prismarineRegistry = mfReq('prismarine-registry');
const realRegistry = prismarineRegistry('1.21.1');

test('pickByDistribution fixes off-by-0.01 choice vs probabilities and validateOfferedChoice rejects unoffered keys', () => {
  const raw = {
    answers: {
      tactic: {
        type: 'choice',
        choice: 'retreat',
        confidence: 0.41,
        probabilities: { retreat: 0.41, melee: 0.42 },
      },
    },
  };
  const fixed = pickByDistribution(raw);
  assert.equal(fixed.answers.tactic.choice, 'melee');
  assert.equal(fixed.answers.tactic.confidence, 0.42);
  assert.deepEqual(fixed.answers.tactic.served, { choice: 'retreat', probability: 0.41 });

  const rejected = validateOfferedChoice(
    { choice: 'bow', probabilities: { bow: 0.8, shield: 0.2 } },
    ['melee', 'shield'],
    'melee'
  );
  assert.equal(rejected.choice, 'shield');
  assert.equal(rejected.valid, true);
  assert.equal(rejected.coercedFrom, 'bow');

  const forcedFallback = validateOfferedChoice(
    { choice: 'fly', probabilities: { fly: 0.9 } },
    ['melee', 'shield'],
    'melee'
  );
  assert.equal(forcedFallback.choice, 'melee');
  assert.equal(forcedFallback.valid, false);
});

test('JevClient supports openrouter wire formatting, breaker open/recovery, and chooseRecoveryAction', async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  let mode = 'fail';

  globalThis.fetch = async (url, opts) => {
    requests.push({ url: String(url), body: JSON.parse(opts.body) });
    if (mode === 'fail') {
      return new Response('server busy', { status: 503 });
    }
    const qs = requests.at(-1).body.questions;
    if (qs.action && Object.hasOwn(qs.action.criteria, 'a1')) {
      return new Response(JSON.stringify({
        answers: {
          action: { type: 'choice', choice: 'a1', confidence: 0.88, probabilities: { a0: 0.12, a1: 0.88 } },
        },
      }), { status: 200 });
    }
    return new Response(JSON.stringify({
      answers: {
        ok: { type: 'noul', noul: 0.9 },
      },
    }), { status: 200 });
  };

  try {
    const client = new JevClient({
      provider: 'openrouter',
      apiKey: 'or-key',
      maxRetries: 0,
      breakerThreshold: 3,
      breakerCooldownMs: 1000,
    });
    assert.equal(client.model, 'typesafe/jev-1.13');

    for (let i = 0; i < 3; i++) {
      await assert.rejects(
        client.ask({
          state: { hp: 10 },
          questions: { ok: { type: 'noul', instructions: 'Safe?', criteria: null } },
        }),
        /Jev 503/
      );
    }

    assert.equal(typeof requests[0].body.state, 'string');
    assert.equal(requests[0].url, 'https://openrouter.ai/api/alpha/decisions');
    assert.equal('criteria' in requests[0].body.questions.ok, false);
    assert.equal(client.isBreakerOpen(), true);

    await assert.rejects(
      client.ask({ state: { hp: 10 }, questions: { ok: { type: 'noul', instructions: 'Safe?' } } }),
      /circuit breaker open/i
    );
    assert.equal(client.stats().breakerSkipped, 1);

    // Wait for cooldown and recover
    mode = 'ok';
    await new Promise((r) => setTimeout(r, 1050));
    const single = await client.chooseRecoveryAction({ hp: 10 }, [{ key: 'only_one', description: 'Single move' }]);
    assert.equal(single.key, 'only_one');
    assert.equal(single.singleOption, true);

    const picked = await client.chooseRecoveryAction({ hp: 10 }, [
      { key: 'wait', description: 'Wait' },
      { key: 'eat', description: 'Eat bread' },
    ]);
    assert.equal(picked.key, 'eat');
    assert.equal(picked.singleOption, false);
    assert.equal(client.isBreakerOpen(), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Dynamic combat & survival menus filter impossible options, price tradeoffs, and resolve none_good', async () => {
  const est = estimateCombatExchange({
    health: 20,
    armorMitigation: 0.72,
    equipped: { hand: 'diamond_sword' },
    canCrit: true,
    shield: true,
    nearby: [{ name: 'zombie', distance: 2, health: 20 }],
  });
  assert.ok(est.fightSeconds > 0);
  assert.ok(est.expectedDamage < 3.5);
  assert.ok(est.healthAfterFight > 16);

  // Armored safe vs zombie: no bow (canBow false), no shield (shield false), no retreat (overwhelmingly safe), single focus omitted
  const safeQ = buildCombatQuestions({
    health: 20,
    armorMitigation: 0.72,
    equipped: { hand: 'diamond_sword' },
    canBow: false,
    shield: false,
    nearby: [{ name: 'zombie', distance: 2, health: 20 }],
    target: { name: 'zombie', distance: 2 },
    estimate: est,
  });
  assert.equal(Object.hasOwn(safeQ.questions.tactic.criteria, 'bow'), false);
  assert.equal(Object.hasOwn(safeQ.questions.tactic.criteria, 'shield'), false);
  assert.equal(Object.hasOwn(safeQ.questions.tactic.criteria, 'retreat'), false);
  assert.equal(Object.hasOwn(safeQ.questions.tactic.criteria, 'none_good'), true);
  assert.equal(safeQ.questions.focus, undefined);
  assert.equal(safeQ.singleFocus, 'closest');

  // Vs enderman: bow excluded even when canBow is true
  const enderQ = buildCombatQuestions({
    health: 16,
    armorMitigation: 0.3,
    canBow: true,
    shield: true,
    nearby: [{ name: 'enderman', distance: 8, health: 40 }],
    target: { name: 'enderman', distance: 8 },
  });
  assert.equal(Object.hasOwn(enderQ.questions.tactic.criteria, 'bow'), false);
  assert.equal(Object.hasOwn(enderQ.questions.tactic.criteria, 'retreat'), true);

  // Survival reaction omits return_home when hasHome is false
  const noHomeQ = buildSurvivalReactionQuestions({
    health: 6,
    food: 12,
    task: 'dao_sat',
    hasHome: false,
    antigravityOnline: true,
  });
  assert.equal(Object.hasOwn(noHomeQ.questions.action.criteria, 'return_home'), false);
  assert.equal(Object.hasOwn(noHomeQ.questions.action.criteria, 'escalate_antigravity'), true);

  // chooseCombat resolves none_good using highest-probability real tactic
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    answers: {
      tactic: {
        type: 'choice',
        choice: 'none_good',
        confidence: 0.62,
        probabilities: { none_good: 0.62, shield: 0.25, melee: 0.13 },
      },
      danger: { type: 'score', score: 2 },
      urgentRetreat: { type: 'noul', noul: 0.1 },
    },
  }), { status: 200 });

  try {
    const client = new JevClient({ apiKey: 'ts-key' });
    const res = await client.chooseCombat({
      health: 18,
      armorMitigation: 0.7,
      canBow: false,
      shield: true,
      nearby: [{ name: 'zombie', distance: 3 }],
    });
    assert.equal(res.noneGood, true);
    assert.equal(res.action, 'shield');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('event_dispatcher triggers startGoHomeTask when Jev chooses return_home and home exists', async () => {
  const fakeBot = new EventEmitter();
  fakeBot.username = 'bot_dong_hanh';
  fakeBot.version = '1.21.1';
  fakeBot.health = 10;
  fakeBot.food = 18;
  fakeBot.isAlive = true;
  fakeBot.isSleeping = false;
  fakeBot.game = { dimension: 'overworld' };
  fakeBot.registry = realRegistry;
  fakeBot.entity = { position: new Vec3(40, 64, 0), onGround: true, velocity: { x: 0, y: 0, z: 0 }, yaw: 0 };
  fakeBot.entities = {
    99: { id: 99, type: 'hostile', name: 'zombie', displayName: 'Zombie', position: new Vec3(42, 64, 0), isValid: true },
  };
  fakeBot.players = {};
  fakeBot.inventory = { slots: new Array(46).fill(null), items: () => [], emptySlotCount: () => 20 };
  const goalsSet = [];
  fakeBot.pathfinder = { setMovements: () => {}, setGoal: (g) => goalsSet.push(g), goto: async () => {} };
  fakeBot.lookAt = async () => {};
  fakeBot.look = async () => {};
  fakeBot.attack = async () => {};
  fakeBot.equip = async () => {};
  fakeBot.setControlState = () => {};
  fakeBot.clearControlStates = () => {};
  fakeBot.chat = () => {};
  fakeBot.whisper = () => {};

  const memory = new Memory({ autoSaveMs: 0 });
  memory.set('home', { x: 0, y: 64, z: 0 });
  const tasks = new TaskCoordinator({ log: () => {} });
  const inboxState = { seq: 0, items: [] };

  const session = createBotSession(DEFAULT_CONFIG, {
    llm: {
      apiKey: 'dummy',
      isAvailable: () => true,
      chooseCombat: async () => ({
        action: 'retreat',
        confidence: 0.9,
        danger: 3,
        urgentRetreat: 0.9,
      }),
      chooseSurvivalAction: async () => ({
        action: 'return_home',
        confidence: 0.95,
        urgency: 0.9,
        abortTask: 0.9,
      }),
    },
    memory,
    tasks,
    inboxState,
    router: new CommandRouter(),
    createBotFn: () => fakeBot,
    loadPlugins: false,
  });

  try {
    fakeBot.emit('spawn');
    tasks.run({ name: 'dao_sat' }, () => new Promise(() => {}));
    await new Promise((r) => setTimeout(r, 650));
    assert.equal(tasks.active?.task?.name, 've_nha');
    assert.ok(inboxState.items.some((i) => i.alertType === 'jev_abort'));
  } finally {
    await session.cleanup();
  }
});

test('ActionLedger isolates resting actions per 16-block region and clears on progress or upgrades', () => {
  const ledger = new ActionLedger({ cellSize: 16, maxStrikes: 2, defaultCooldownMs: 60_000 });
  const posA = { x: 4, y: 64, z: 4 };
  const posB = { x: 24, y: 64, z: 4 };
  assert.notEqual(regionKey(posA), regionKey(posB));

  const r1 = ledger.record({ domain: 'autonomy', key: 'auto_farm_iron', pos: posA, outcome: 'zero_delta', now: 1000 });
  assert.equal(r1.resting, false);
  assert.equal(ledger.isResting('autonomy', 'auto_farm_iron', posA, 'overworld', 1500), false);

  const r2 = ledger.record({ domain: 'autonomy', key: 'auto_farm_iron', pos: posA, outcome: 'failed', reason: 'unreachable', now: 2000 });
  assert.equal(r2.resting, true);
  assert.equal(ledger.isResting('autonomy', 'auto_farm_iron', posA, 'overworld', 3000), true);
  // Different 16-block cell is NOT resting!
  assert.equal(ledger.isResting('autonomy', 'auto_farm_iron', posB, 'overworld', 3000), false);

  const filtered = ledger.filterCandidates(
    'autonomy',
    [{ key: 'auto_farm_iron' }, { key: 'auto_farm_wood' }],
    { pos: posA, now: 3000 }
  );
  assert.deepEqual(filtered.allowed.map((x) => x.key), ['auto_farm_wood']);
  assert.deepEqual(filtered.resting.map((x) => x.key), ['auto_farm_iron']);

  const summary = ledger.summarizeRegion(posA, 'overworld', 3000);
  assert.equal(summary.resting.length, 1);
  assert.equal(summary.resting[0].key, 'auto_farm_iron');

  ledger.record({ domain: 'autonomy', key: 'auto_farm_iron', pos: posA, outcome: 'progress', now: 4000 });
  assert.equal(ledger.isResting('autonomy', 'auto_farm_iron', posA, 'overworld', 4500), false);
});

test('HealthWatchdog catches busy-without-progress oscillation inside small radius while ignoring real travel or item gain', () => {
  const wd = new HealthWatchdog({
    stuckThresholdMs: 8000,
    loopThresholdMs: 36_000,
    loopRadius: 3.5,
    minMoveDistance: 0.25,
  });

  // Pacing back and forth by 1.5m keeps stuck=false, but triggers loopDetected at >=36s
  let st = wd.recordTick(1000, { pos: { x: 0, y: 64, z: 0 }, moving: true, activeTask: true, progressToken: 'lay_tai_nguyen:5' });
  assert.equal(st.stuck, false);
  assert.equal(st.loopDetected, false);

  for (let step = 1; step <= 8; step++) {
    const t = 1000 + step * 4000;
    const x = step % 2 === 1 ? 1.5 : 0;
    st = wd.recordTick(t, { pos: { x, y: 64, z: 0 }, moving: true, activeTask: true, progressToken: 'lay_tai_nguyen:5' });
    assert.equal(st.stuck, false);
    assert.equal(st.loopDetected, false);
  }

  st = wd.recordTick(37500, { pos: { x: 1.5, y: 64, z: 0 }, moving: true, activeTask: true, progressToken: 'lay_tai_nguyen:5' });
  assert.equal(st.stuck, false);
  assert.equal(st.loopDetected, true);
  assert.equal(st.healthy, false);

  // Item progress resets loop timer
  st = wd.recordTick(38000, { pos: { x: 1.5, y: 64, z: 0 }, moving: true, activeTask: true, progressToken: 'lay_tai_nguyen:6' });
  assert.equal(st.loopDetected, false);
  assert.equal(st.loopMs, 0);

  // Walking outside loopRadius also resets loop timer
  wd.recordTick(60000, { pos: { x: 1.5, y: 64, z: 0 }, moving: true, activeTask: true, progressToken: 'lay_tai_nguyen:6' });
  st = wd.recordTick(61000, { pos: { x: 10, y: 64, z: 0 }, moving: true, activeTask: true, progressToken: 'lay_tai_nguyen:6' });
  assert.equal(st.loopDetected, false);
  assert.equal(st.loopMs, 0);
});

test('buildExecutableOptions, GET /api/options, new macros, and CompanionManager prohibition batching + ledger integration', async () => {
  const stonePickId = realRegistry.blocksByName.stone.id;
  const logId = realRegistry.blocksByName.oak_log.id;
  const ironOreId = realRegistry.blocksByName.iron_ore.id;

  const ledger = new ActionLedger({ maxStrikes: 1, defaultCooldownMs: 60_000 });
  const inv = [
    { name: 'wooden_pickaxe', count: 1 },
    { name: 'hay_block', count: 2 },
    { name: 'raw_iron', count: 4 },
  ];
  const bot = {
    health: 14,
    food: 14,
    game: { dimension: 'overworld' },
    entity: { position: new Vec3(0, 64, 0) },
    registry: realRegistry,
    inventory: {
      items: () => inv,
      slots: new Array(46).fill(null),
      emptySlotCount: () => 5,
    },
    findBlocks: ({ matching }) => {
      const ids = new Set(Array.isArray(matching) ? matching : [matching]);
      if (ids.has(stonePickId)) return [new Vec3(3, 64, 0)];
      if (ids.has(logId)) return [new Vec3(5, 64, 0)];
      if (ids.has(ironOreId)) return [new Vec3(4, 64, 0)];
      return [];
    },
  };

  const ctx = {
    bot,
    home: { get: () => new Vec3(10, 64, 0), listChestInventory: () => ({ bread: 4 }) },
    equipment: { planNextGearUpgrade: () => null },
    smelting: { activeJobs: new Map() },
    actionLedger: ledger,
  };

  const opts = buildExecutableOptions(ctx);
  const keys = opts.map((o) => o.key);
  assert.ok(keys.includes('craft_bread'));
  assert.ok(keys.includes('bootstrap_stone_tools'));
  assert.ok(keys.includes('deposit_mining_loot'));
  // Stone pickaxe is required for iron_ore, so gather_iron must NOT be offered with wooden_pickaxe!
  assert.equal(keys.includes('gather_iron'), false);

  // GET /api/options HTTP route
  const dash = new DashboardServer({
    host: '127.0.0.1',
    port: 0,
    getState: () => ({ connected: true }),
    onCommand: async () => ({}),
    onGetOptions: () => ({ ok: true, connected: true, options: opts }),
  });
  const addr = await dash.start();
  try {
    const res = await fetch(`http://127.0.0.1:${addr.port}/api/options`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.ok(Array.isArray(body.options) && body.options.length > 0);
  } finally {
    await dash.stop();
  }

  // New macros execute cleanly
  assert.ok(BUILTIN_MACROS.bootstrap_stone_tools);
  assert.ok(BUILTIN_MACROS.secure_food_supply);
  const macroInv = [{ name: 'oak_log', count: 2 }, { name: 'wheat', count: 15 }];
  const macroActions = [];
  const runner = new MacroRunner(createSessionMacroHandlers({
    bot: { inventory: { items: () => macroInv } },
    crafting: {
      craftItem: async (item, count) => {
        macroActions.push(['craft', item, count]);
        macroInv.push({ name: item, count });
      },
    },
    survival: {
      ensurePickaxe: async (tier) => {
        macroActions.push(['pick', tier]);
        return true;
      },
      gather: async (target, count) => {
        macroActions.push(['gather', target, count]);
        macroInv.push({ name: 'cobblestone', count });
      },
    },
    equipment: { maintain: async () => ({}) },
    home: {},
    smelting: {},
    mining: {},
  }));
  const stoneRes = await runner.run('bootstrap_stone_tools');
  assert.equal(stoneRes.ok, true);
  assert.ok(macroActions.some((a) => a[0] === 'gather' && a[1] === 'đá'));
  const foodRes = await runner.run('secure_food_supply');
  assert.equal(foodRes.ok, true);

  // CompanionManager batches prohibition with intent so "không cần chặt gỗ đâu" is NOT dispatched
  const companion = new CompanionManager({
    bot,
    config: { owner: 'araslime', companion: { naturalChat: true } },
    state: {},
    tasks: { active: null, status: () => ({ active: null }) },
    home: ctx.home,
    actionLedger: ledger,
    llm: {
      isAvailable: () => true,
      ask: async () => ({
        answers: {
          intent: { type: 'choice', choice: 'gather_wood', confidence: 0.9 },
          prohibition: { type: 'noul', noul: 0.85 },
        },
      }),
    },
  }, { enabledChat: true, enabledIdle: false });

  const replyObj = await companion.buildChatReply({
    username: 'araslime',
    message: 'đừng có đi chặt thêm cây nữa',
    parsedType: 'unknown',
    isOwner: true,
  });
  assert.equal(replyObj.command, undefined);
});
