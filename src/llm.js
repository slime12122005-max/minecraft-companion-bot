const DEFAULT_JEV_BASE_URL = 'https://api.typesafe.ai';
const OPENROUTER_BASE_URL = 'https://openrouter.ai';

const MOB_DAMAGE_TABLE = Object.freeze({
  warden: 15,
  ravager: 12,
  creeper: 10,
  piglin_brute: 9,
  vindicator: 9,
  enderman: 7,
  wither_skeleton: 6,
  blaze: 5,
  witch: 5,
  evoker: 5,
  guardian: 5,
  skeleton: 4,
  stray: 4,
  bogged: 4,
  pillager: 4,
});

const RANGED_NAMES = ['skeleton', 'stray', 'bogged', 'pillager', 'blaze', 'witch', 'ghast'];

export const COMBAT_QUESTIONS = Object.freeze({
  tactic: {
    type: 'choice',
    instructions: 'Chọn chiến thuật combat phù hợp nhất hiện tại.',
    criteria: {
      melee: 'Tấn công cận chiến bằng kiếm/rìu khi ở gần và an toàn.',
      shield: 'Giơ khiên chặn nguy hiểm, đặc biệt creeper ở gần (< 4 block) hoặc bị bắn xa.',
      bow: 'Bắn cung từ khoảng cách xa (> 4 block) khi có cung và tên.',
      retreat: 'Rút lui khi máu thấp hoặc bị đông quái bao vây.',
      idle: 'Không hành động, quan sát.',
    },
  },
  focus: {
    type: 'choice',
    instructions: 'Nên ưu tiên xử lý mối đe dọa nào trước?',
    criteria: {
      creeper: 'Creeper ở gần sắp nổ.',
      ranged: 'Quái bắn xa như skeleton, pillager, blaze.',
      hurting_owner: 'Quái đang đứng gần hoặc tấn công chủ nhân.',
      closest: 'Quái đứng gần bot nhất.',
    },
  },
  danger: {
    type: 'score',
    instructions: 'Đánh giá mức độ nguy hiểm hiện tại của bot.',
    criteria: ['low', 'medium', 'high', 'critical'],
  },
  urgentRetreat: {
    type: 'noul',
    instructions: 'Tình huống có quá nguy hiểm đến mức phải rút lui ngay lập tức không?',
    criteria: { true: 'Rất nguy hiểm, cần rút lui.', false: 'Vẫn kiểm soát được.' },
  },
});

export const SURVIVAL_REACTION_QUESTIONS = Object.freeze({
  action: {
    type: 'choice',
    instructions: 'Bot đang gặp nguy hiểm trong lúc làm việc, nên xử lý nhanh thế nào?',
    criteria: {
      continue: 'Tiếp tục tác vụ sau khi tự vệ xong.',
      return_home: 'Hủy tác vụ hiện tại và rút về nhà an toàn.',
      escalate_antigravity: 'Báo động khẩn để Antigravity lập kế hoạch lại.',
    },
  },
  urgency: {
    type: 'score',
    instructions: 'Mức độ khẩn cấp của tình huống hiện tại.',
    criteria: ['low', 'medium', 'high', 'critical'],
  },
  abortTask: {
    type: 'noul',
    instructions: 'Có cần hủy ngay tác vụ hiện tại để ưu tiên sinh tồn không?',
    criteria: { true: 'Cần hủy tác vụ để bảo toàn mạng.', false: 'Không cần hủy.' },
  },
});

/**
 * Ensures the selected choice matches the highest-probability key in `probabilities`.
 */
export function pickByDistribution(response) {
  if (!response || typeof response !== 'object') return response;
  for (const answer of Object.values(response.answers ?? {})) {
    const probs = answer?.probabilities;
    if (!answer || typeof answer.choice !== 'string' || !probs || typeof probs !== 'object') continue;
    let best = answer.choice;
    let top = Number(probs[answer.choice]);
    if (!Number.isFinite(top)) top = -Infinity;
    for (const [key, val] of Object.entries(probs)) {
      const p = Number(val);
      if (Number.isFinite(p) && p > top) {
        best = key;
        top = p;
      }
    }
    if (best !== answer.choice) {
      const servedProb = Number(probs[answer.choice]);
      answer.served = {
        choice: answer.choice,
        probability: Number.isFinite(servedProb) ? servedProb : 0,
      };
      answer.choice = best;
      if (Number.isFinite(top)) {
        answer.confidence = Math.max(Number(answer.confidence) || 0, top);
      }
    }
  }
  return response;
}

/**
 * Verifies that a model answer belongs to the offered keys, falling back to the
 * highest-probability offered key or `fallbackKey`.
 */
export function validateOfferedChoice(answer, allowedKeys = [], fallbackKey = null) {
  if (!Array.isArray(allowedKeys) || allowedKeys.length === 0) {
    return { choice: answer?.choice ?? fallbackKey ?? null, valid: false, coercedFrom: null };
  }
  const allowed = new Set(allowedKeys);
  if (typeof answer?.choice === 'string' && allowed.has(answer.choice)) {
    return { choice: answer.choice, valid: true, coercedFrom: null };
  }
  const probs = answer?.probabilities;
  if (probs && typeof probs === 'object') {
    let bestKey = null;
    let bestProb = -Infinity;
    for (const key of allowedKeys) {
      const p = Number(probs[key]);
      if (Number.isFinite(p) && p > bestProb) {
        bestKey = key;
        bestProb = p;
      }
    }
    if (bestKey && bestProb > 0) {
      return { choice: bestKey, valid: true, coercedFrom: answer?.choice ?? null };
    }
  }
  return {
    choice: fallbackKey && allowed.has(fallbackKey) ? fallbackKey : allowedKeys[0],
    valid: false,
    coercedFrom: answer?.choice ?? null,
  };
}

function normalizeHostileList(jevState = {}) {
  const raw = Array.isArray(jevState.nearby)
    ? jevState.nearby
    : (Array.isArray(jevState.nearbyHostiles) ? jevState.nearbyHostiles : []);
  return raw.map((item) => {
    if (typeof item === 'string') {
      return { name: item.toLowerCase(), distance: 4, health: 20 };
    }
    return {
      name: String(item?.name ?? item?.type ?? 'zombie').toLowerCase(),
      distance: Number.isFinite(Number(item?.distance)) ? Number(item.distance) : 4,
      health: Number.isFinite(Number(item?.health)) ? Number(item.health) : 20,
    };
  });
}

function estimateWeaponDps(weaponName = '', canCrit = false) {
  const n = String(weaponName || '').toLowerCase();
  let dmg = 1.5;
  if (n.includes('netherite_sword')) dmg = 8;
  else if (n.includes('diamond_sword')) dmg = 7;
  else if (n.includes('iron_sword')) dmg = 6;
  else if (n.includes('stone_sword')) dmg = 5;
  else if (n.includes('wooden_sword') || n.includes('golden_sword')) dmg = 4;
  else if (n.includes('netherite_axe')) dmg = 10;
  else if (n.includes('diamond_axe') || n.includes('iron_axe') || n.includes('stone_axe')) dmg = 9;
  else if (n.includes('wooden_axe') || n.includes('golden_axe')) dmg = 7;
  const speed = n.includes('_axe') ? 0.95 : 1.55;
  const critMult = canCrit ? 1.22 : 1.0;
  return dmg * speed * critMult;
}

/**
 * Estimates combat duration and expected HP loss after armor/shield mitigation.
 */
export function estimateCombatExchange(jevState = {}) {
  const health = Math.max(0, Number(jevState.health ?? 20));
  const armorMitigation = Math.max(0, Math.min(0.82, Number(jevState.armorMitigation ?? 0)));
  const weaponName = jevState.equipped?.hand ?? jevState.weapon ?? '';
  const playerDps = estimateWeaponDps(weaponName, Boolean(jevState.canCrit));
  const mobs = normalizeHostileList(jevState);

  let totalEnemyHp = 0;
  let incomingRawDps = 0;
  for (const mob of mobs) {
    totalEnemyHp += Math.max(4, Math.min(100, mob.health || 20));
    const dmgKey = Object.keys(MOB_DAMAGE_TABLE).find((k) => mob.name.includes(k));
    const baseDmg = dmgKey ? MOB_DAMAGE_TABLE[dmgKey] : 3;
    const isRanged = RANGED_NAMES.some((r) => mob.name.includes(r));
    const rate = isRanged ? 0.45 : (mob.distance <= 4.5 ? 0.65 : 0.3);
    incomingRawDps += baseDmg * rate;
  }

  if (mobs.length === 0) {
    totalEnemyHp = 20;
    incomingRawDps = 2.0;
  }

  const shieldFactor = jevState.shield ? 0.72 : 1.0;
  const mitigatedDps = incomingRawDps * (1 - armorMitigation) * shieldFactor;
  const fightSeconds = Number((totalEnemyHp / Math.max(1.5, playerDps)).toFixed(1));
  const expectedDamage = Number((mitigatedDps * Math.min(12, Math.max(1, fightSeconds))).toFixed(1));
  const healthAfterFight = Number(Math.max(0, health - expectedDamage).toFixed(1));
  const retreatDamage = Number((mitigatedDps * 0.45 * 2.2).toFixed(1));

  return {
    mobCount: mobs.length || 1,
    playerDps: Number(playerDps.toFixed(2)),
    fightSeconds,
    expectedDamage,
    healthAfterFight,
    retreatDamage,
  };
}

/**
 * Builds dynamic, feasibility-filtered and priced combat questions for Jev.
 */
export function buildCombatQuestions(jevState = {}) {
  const est = jevState.estimate ?? estimateCombatExchange(jevState);
  const mobs = normalizeHostileList(jevState);
  const targetName = String(jevState.target?.name ?? mobs[0]?.name ?? '').toLowerCase();
  const rawTargetDist = jevState.target?.distance ?? mobs[0]?.distance;
  const targetDist = Number.isFinite(Number(rawTargetDist)) ? Number(rawTargetDist) : null;

  const hasLethalSpecial = mobs.some((m) => m.name.includes('warden') || (m.name.includes('creeper') && m.distance <= 6));
  const health = Number(jevState.health ?? 20);
  const armorMitigation = Number(jevState.armorMitigation ?? 0);

  const tacticCriteria = {
    melee: `Cận chiến hạ ${est.mobCount} quái (~${est.fightSeconds}s, mất ~${est.expectedDamage} máu -> còn ~${est.healthAfterFight}/20 máu).`,
  };

  if (jevState.shield !== false) {
    tacticCriteria.shield = 'Giơ khiên chặn sát thương nổ/tầm xa rồi phản đòn (giảm mạnh sát thương creeper và tên bắn).';
  }

  const bowUselessTarget = targetName.includes('enderman') ||
    targetName.includes('breeze') ||
    (targetName.includes('witch') && targetDist != null && targetDist <= 12);
  const tooCloseForBow = targetDist != null && targetDist <= 3.5;
  if (jevState.canBow !== false && !bowUselessTarget && !tooCloseForBow) {
    const distNote = targetDist != null ? `${targetDist.toFixed(1)}m` : 'xa';
    tacticCriteria.bow = `Bắn cung từ khoảng cách ${distNote} để cấu máu an toàn không tốn máu cận chiến.`;
  }

  const overwhelminglySafe = armorMitigation >= 0.5 && health >= 14 && est.expectedDamage <= 3.5 && !hasLethalSpecial;
  if (!overwhelminglySafe) {
    const dest = jevState.owner ? 'về phía chủ nhân' : 'ra hướng an toàn';
    tacticCriteria.retreat = `Rút lui ${dest} (~2.2s, mất ~${est.retreatDamage} máu khi tách giao tranh).`;
  }

  const realTactics = Object.keys(tacticCriteria);
  tacticCriteria.none_good = 'Không phương án nào trên phù hợp nhất; ghi nhận thiếu chiến thuật để chọn phương án ít tệ nhất.';
  const allowedTactics = Object.keys(tacticCriteria);

  const focusCriteria = {};
  if (mobs.some((m) => m.name.includes('creeper'))) {
    focusCriteria.creeper = 'Ưu tiên creeper ở gần trước khi phát nổ.';
  }
  if (mobs.some((m) => RANGED_NAMES.some((r) => m.name.includes(r)))) {
    focusCriteria.ranged = 'Ưu tiên quái đánh xa (skeleton, pillager, blaze, witch).';
  }
  if (jevState.owner) {
    focusCriteria.hurting_owner = 'Ưu tiên quái đang đứng gần hoặc tấn công chủ nhân.';
  }
  focusCriteria.closest = 'Ưu tiên quái ở gần bot nhất.';

  const allowedFocus = Object.keys(focusCriteria);
  const singleFocus = allowedFocus.length === 1 ? allowedFocus[0] : null;

  const questions = {
    tactic: {
      type: 'choice',
      instructions: `Chọn 1 chiến thuật combat khả thi ngay bây giờ (máu ${Math.round(health)}/20, giáp ${Math.round(armorMitigation * 100)}%).`,
      criteria: tacticCriteria,
    },
    ...(allowedFocus.length >= 2 ? {
      focus: {
        type: 'choice',
        instructions: 'Ưu tiên xử lý mục tiêu nào trước?',
        criteria: focusCriteria,
      },
    } : {}),
    danger: COMBAT_QUESTIONS.danger,
    urgentRetreat: COMBAT_QUESTIONS.urgentRetreat,
  };

  return { questions, allowedTactics, realTactics, allowedFocus, singleFocus, estimate: est };
}

/**
 * Builds dynamic, feasibility-filtered survival escalation options for Jev.
 */
export function buildSurvivalReactionQuestions(situation = {}) {
  const hp = Math.round(Number(situation.health ?? 20));
  const food = Math.round(Number(situation.food ?? 20));
  const taskLabel = String(situation.task || 'hiện tại');

  const actionCriteria = {
    continue: `Tiếp tục tác vụ "${taskLabel}" sau khi tự vệ xong (máu ${hp}/20, đói ${food}/20).`,
  };
  if (situation.hasHome !== false) {
    const distStr = Number.isFinite(Number(situation.homeDistance))
      ? ` (cách ${Math.round(Number(situation.homeDistance))}m)`
      : '';
    actionCriteria.return_home = `Hủy tác vụ hiện tại và rút về nhà an toàn${distStr}.`;
  }
  if (situation.antigravityOnline !== false) {
    actionCriteria.escalate_antigravity = 'Dừng tác vụ nguy hiểm và báo Antigravity lập kế hoạch bù đắp an toàn hơn.';
  }

  const allowedActions = Object.keys(actionCriteria);
  const questions = {
    action: {
      type: 'choice',
      instructions: `Bot gặp nguy hiểm khi đang làm "${taskLabel}". Chọn cách xử lý an toàn nhất.`,
      criteria: actionCriteria,
    },
    urgency: SURVIVAL_REACTION_QUESTIONS.urgency,
    abortTask: SURVIVAL_REACTION_QUESTIONS.abortTask,
  };

  return { questions, allowedActions };
}

export class JevClient {
  constructor({
    provider = 'typesafe',
    model = 'jev-latest',
    baseUrl,
    apiKey,
    timeoutMs = 6000,
    maxRequestsPerMin = 0,
    breakerThreshold = 3,
    breakerCooldownMs = 15000,
  } = {}) {
    this.provider = provider === 'openrouter' ? 'openrouter' : 'typesafe';
    const rawBase = String(baseUrl || '').trim();
    if (this.provider === 'openrouter') {
      this.baseUrl = (!rawBase || rawBase === DEFAULT_JEV_BASE_URL) ? OPENROUTER_BASE_URL : rawBase;
      this.endpointPath = '/api/alpha/decisions';
      this.model = (!model || model === 'jev-latest') ? 'typesafe/jev-1.13' : model;
    } else {
      this.baseUrl = rawBase || DEFAULT_JEV_BASE_URL;
      this.endpointPath = '/v1/systemone';
      this.model = model || 'jev-latest';
    }
    this.apiKey = apiKey;
    this.timeoutMs = Math.max(10, Number(timeoutMs) || 6000);
    this.maxRequestsPerMin = Math.max(0, Number(maxRequestsPerMin) || 0);
    this.breakerThreshold = Math.max(1, Number(breakerThreshold) || 3);
    this.breakerCooldownMs = Math.max(1000, Number(breakerCooldownMs) || 15000);
    this._consecutiveErrors = 0;
    this._breakerUntil = 0;
    this._requestTimestamps = [];
    this._stats = { requests: 0, rateLimited: 0, errors: 0, breakerSkipped: 0, totalLatencyMs: 0 };
  }

  isAvailable() {
    return Boolean(this.apiKey);
  }

  isBreakerOpen(now = Date.now()) {
    return this._breakerUntil > now;
  }

  stats() {
    const completed = Math.max(1, this._stats.requests - this._stats.errors);
    return {
      provider: this.provider,
      requests: this._stats.requests,
      rateLimited: this._stats.rateLimited,
      errors: this._stats.errors,
      breakerSkipped: this._stats.breakerSkipped,
      avgLatencyMs: this._stats.requests > 0 ? Math.round(this._stats.totalLatencyMs / completed) : 0,
    };
  }

  _checkRateLimit() {
    const now = Date.now();
    const cutoff = now - 60000;
    while (this._requestTimestamps.length > 0 && this._requestTimestamps[0] <= cutoff) {
      this._requestTimestamps.shift();
    }
    if (this.maxRequestsPerMin > 0 && this._requestTimestamps.length >= this.maxRequestsPerMin) {
      this._stats.rateLimited += 1;
      throw new Error('Jev rate limit exceeded');
    }
    this._requestTimestamps.push(now);
    this._stats.requests += 1;
  }

  _formatWirePayload(state, questions) {
    if (this.provider !== 'openrouter') {
      return { model: this.model, state, questions };
    }
    const wireState = typeof state === 'string' ? state : JSON.stringify(state ?? {});
    const wireQuestions = Object.fromEntries(
      Object.entries(questions ?? {}).map(([id, q]) => {
        if (q && q.type === 'noul' && (q.criteria === null || q.criteria === undefined)) {
          const { criteria: _drop, ...rest } = q;
          return [id, rest];
        }
        return [id, q];
      })
    );
    return { model: this.model, state: wireState, questions: wireQuestions };
  }

  async _fetchJson(url, options, signal, timeoutMs) {
    const controller = new AbortController();
    const onAbort = () => controller.abort(signal?.reason);
    if (signal) {
      if (signal.aborted) controller.abort(signal.reason);
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    const timer = timeoutMs > 0 ? setTimeout(() => controller.abort(new Error('Jev timeout')), timeoutMs) : null;
    timer?.unref?.();

    let onControllerAbort = null;
    const abortRace = new Promise((_, reject) => {
      onControllerAbort = () => reject(controller.signal.reason ?? new Error('Jev timeout'));
      if (controller.signal.aborted) {
        onControllerAbort();
      } else {
        controller.signal.addEventListener('abort', onControllerAbort, { once: true });
      }
    });
    abortRace.catch(() => {});

    try {
      const res = await fetch(url, { ...options, signal: controller.signal });
      if (!res.ok) {
        const text = await Promise.race([res.text(), abortRace]).catch(() => '');
        throw new Error(`Jev ${res.status}: ${text}`);
      }
      const jsonPromise = res.json();
      jsonPromise.catch(() => {});
      return await Promise.race([jsonPromise, abortRace]);
    } finally {
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (onControllerAbort) controller.signal.removeEventListener('abort', onControllerAbort);
    }
  }

  async ask({ state, questions, signal, timeoutMs = this.timeoutMs } = {}) {
    if (signal?.aborted) {
      throw signal.reason ?? new Error('Jev aborted');
    }
    const now = Date.now();
    if (this._breakerUntil > now) {
      this._stats.breakerSkipped += 1;
      throw new Error(`Jev circuit breaker open (${Math.ceil((this._breakerUntil - now) / 1000)}s)`);
    }
    this._checkRateLimit();
    const startedAt = Date.now();
    const url = new URL(this.endpointPath, this.baseUrl).toString();
    const headers = { 'Content-Type': 'application/json' };
    if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;
    try {
      const payload = this._formatWirePayload(state, questions);
      const data = await this._fetchJson(
        url,
        {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
        },
        signal,
        timeoutMs
      );
      this._stats.totalLatencyMs += Date.now() - startedAt;
      this._consecutiveErrors = 0;
      this._breakerUntil = 0;
      return pickByDistribution(data);
    } catch (err) {
      this._stats.errors += 1;
      if (!signal?.aborted) {
        this._consecutiveErrors += 1;
        if (this._consecutiveErrors >= this.breakerThreshold) {
          this._breakerUntil = Date.now() + this.breakerCooldownMs;
        }
      }
      throw err;
    }
  }

  async chooseCombat(jevState, { signal, timeoutMs } = {}) {
    const { questions, realTactics, allowedFocus, singleFocus, estimate } = buildCombatQuestions(jevState);
    const res = await this.ask({
      state: jevState,
      questions,
      signal,
      timeoutMs,
    });
    const tacticAns = res?.answers?.tactic ?? {};
    const noneGood = tacticAns.choice === 'none_good';
    const resolvedTactic = noneGood
      ? validateOfferedChoice({ ...tacticAns, choice: null }, realTactics, realTactics[0] ?? 'melee')
      : validateOfferedChoice(tacticAns, realTactics, realTactics[0] ?? 'melee');
    const resolvedFocus = singleFocus
      ? { choice: singleFocus }
      : validateOfferedChoice(res?.answers?.focus, allowedFocus, allowedFocus[0] ?? 'closest');

    return {
      action: resolvedTactic.choice ?? 'melee',
      confidence: tacticAns.confidence ?? null,
      probabilities: tacticAns.probabilities ?? null,
      focus: resolvedFocus.choice ?? null,
      danger: res?.answers?.danger?.score ?? null,
      urgentRetreat: res?.answers?.urgentRetreat?.noul ?? null,
      noneGood,
      served: tacticAns.served ?? null,
      estimate,
    };
  }

  async chooseSurvivalAction(situation, { signal, timeoutMs } = {}) {
    const { questions, allowedActions } = buildSurvivalReactionQuestions(situation);
    const res = await this.ask({
      state: situation,
      questions,
      signal,
      timeoutMs,
    });
    const actionAns = res?.answers?.action ?? {};
    const resolved = validateOfferedChoice(actionAns, allowedActions, 'continue');
    return {
      action: resolved.choice ?? 'continue',
      confidence: actionAns.confidence ?? null,
      urgency: res?.answers?.urgency?.score ?? null,
      abortTask: res?.answers?.abortTask?.noul ?? null,
      served: actionAns.served ?? null,
    };
  }

  /**
   * Selects one bounded recovery/progression option from a dynamic list without calling System 2.
   */
  async chooseRecoveryAction(state, options = [], { signal, timeoutMs } = {}) {
    if (!Array.isArray(options) || options.length === 0) return null;
    if (options.length === 1) {
      return {
        key: options[0].key,
        option: options[0],
        confidence: 1,
        probabilities: { a0: 1 },
        singleOption: true,
      };
    }
    const criteria = Object.fromEntries(options.map((o, idx) => [`a${idx}`, o.description]));
    const allowedIdxKeys = Object.keys(criteria);
    const res = await this.ask({
      state,
      questions: {
        action: {
          type: 'choice',
          instructions: 'Chọn 1 phương án khả thi ngay bây giờ mang lại tiến triển tốt nhất và ít rủi ro nhất.',
          criteria,
        },
      },
      signal,
      timeoutMs,
    });
    const ans = res?.answers?.action ?? {};
    const resolved = validateOfferedChoice(ans, allowedIdxKeys, 'a0');
    const idx = Number(String(resolved.choice).slice(1));
    const chosen = options[idx] ?? options[0];
    return {
      key: chosen.key,
      option: chosen,
      confidence: ans.confidence ?? null,
      probabilities: ans.probabilities ?? null,
      singleOption: false,
      served: ans.served ?? null,
    };
  }
}

export { JevClient as LLMClient };

export function plannerPrompt(state, questions) {
  return {
    model: 'jev-latest',
    state: JSON.stringify(state),
    questions,
  };
}

export default JevClient;
