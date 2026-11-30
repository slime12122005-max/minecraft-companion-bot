export function regionKey(pos, dimension = 'overworld', cellSize = 16) {
  const dim = String(dimension || 'overworld').trim() || 'overworld';
  if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.z)) {
    return `${dim}:global`;
  }
  const size = Math.max(1, Number(cellSize) || 16);
  const y = Number.isFinite(pos.y) ? pos.y : 64;
  return `${dim}:${Math.floor(pos.x / size)},${Math.floor(y / size)},${Math.floor(pos.z / size)}`;
}

/**
 * Tracks action outcomes per 16-block spatial region so failed or zero-delta
 * behaviors rest locally while unlocking immediately in new areas or after upgrades.
 */
export class ActionLedger {
  constructor({
    cellSize = 16,
    maxEntries = 120,
    maxStrikes = 2,
    strikeWindowMs = 300_000,
    defaultCooldownMs = 120_000,
  } = {}) {
    this.cellSize = Math.max(1, Number(cellSize) || 16);
    this.maxEntries = Math.max(10, Number(maxEntries) || 120);
    this.maxStrikes = Math.max(1, Number(maxStrikes) || 2);
    this.strikeWindowMs = Math.max(1000, Number(strikeWindowMs) || 300_000);
    this.defaultCooldownMs = Math.max(1000, Number(defaultCooldownMs) || 120_000);
    this._entries = new Map();
    this._history = [];
  }

  _entryKey(domain, key, region) {
    return `${domain || 'general'}::${key}::${region}`;
  }

  _pushHistory(entry) {
    this._history.push(entry);
    if (this._history.length > this.maxEntries) {
      this._history.splice(0, this._history.length - this.maxEntries);
    }
  }

  record({
    domain = 'general',
    key,
    pos = null,
    dimension = 'overworld',
    outcome = 'progress',
    reason = null,
    detail = null,
    cooldownMs = null,
    now = Date.now(),
  } = {}) {
    if (!key) return { resting: false, strikes: 0 };
    const cleanDomain = String(domain || 'general');
    const cleanKey = String(key);
    const region = regionKey(pos, dimension, this.cellSize);
    const mapKey = this._entryKey(cleanDomain, cleanKey, region);

    if (outcome === 'progress') {
      this._entries.delete(mapKey);
      this._pushHistory({
        domain: cleanDomain,
        key: cleanKey,
        region,
        outcome: 'progress',
        reason: reason ? String(reason) : null,
        detail: detail ?? null,
        at: now,
      });
      return { resting: false, strikes: 0 };
    }

    const prev = this._entries.get(mapKey);
    let strikes = 0;
    if (prev && now - prev.lastAt <= this.strikeWindowMs) {
      strikes = prev.strikes;
    }
    strikes += 1;

    let restingUntil = 0;
    if (strikes >= this.maxStrikes || (cooldownMs != null && cooldownMs > 0 && strikes >= 1)) {
      const cd = cooldownMs != null ? Math.max(0, Number(cooldownMs)) : this.defaultCooldownMs;
      restingUntil = now + cd;
    }

    const nextEntry = {
      domain: cleanDomain,
      key: cleanKey,
      region,
      strikes,
      lastOutcome: outcome === 'zero_delta' ? 'zero_delta' : 'failed',
      reason: reason ? String(reason) : null,
      lastAt: now,
      restingUntil,
    };
    this._entries.set(mapKey, nextEntry);
    this._pushHistory({
      domain: cleanDomain,
      key: cleanKey,
      region,
      outcome: nextEntry.lastOutcome,
      reason: nextEntry.reason,
      detail: detail ?? null,
      at: now,
    });

    return {
      resting: restingUntil > now,
      strikes,
      restingUntil,
    };
  }

  isResting(domain, key, pos = null, dimension = 'overworld', now = Date.now()) {
    if (!key) return false;
    const region = regionKey(pos, dimension, this.cellSize);
    const mapKey = this._entryKey(String(domain || 'general'), String(key), region);
    const entry = this._entries.get(mapKey);
    if (!entry) return false;
    if (entry.restingUntil > now) return true;
    if (entry.restingUntil > 0 && entry.restingUntil <= now) {
      entry.restingUntil = 0;
    }
    return false;
  }

  filterCandidates(domain, candidates = [], {
    pos = null,
    dimension = 'overworld',
    now = Date.now(),
    keyOf = (c) => c?.key ?? String(c),
  } = {}) {
    const allowed = [];
    const resting = [];
    for (const candidate of candidates) {
      const k = keyOf(candidate);
      if (this.isResting(domain, k, pos, dimension, now)) {
        resting.push(candidate);
      } else {
        allowed.push(candidate);
      }
    }
    return {
      allowed,
      resting,
      allResting: allowed.length === 0 && resting.length > 0,
    };
  }

  clearKey(domain, key) {
    const prefix = `${String(domain || 'general')}::${String(key)}::`;
    for (const mapKey of this._entries.keys()) {
      if (mapKey.startsWith(prefix)) this._entries.delete(mapKey);
    }
  }

  clearDomain(domain) {
    const prefix = `${String(domain || 'general')}::`;
    for (const mapKey of this._entries.keys()) {
      if (mapKey.startsWith(prefix)) this._entries.delete(mapKey);
    }
  }

  clearRegion(pos, dimension = 'overworld') {
    const region = regionKey(pos, dimension, this.cellSize);
    const suffix = `::${region}`;
    for (const mapKey of this._entries.keys()) {
      if (mapKey.endsWith(suffix)) this._entries.delete(mapKey);
    }
  }

  clearAll() {
    this._entries.clear();
    this._history.length = 0;
  }

  summarizeRegion(pos = null, dimension = 'overworld', now = Date.now(), limit = 5) {
    const dim = String(dimension || 'overworld').trim() || 'overworld';
    const region = regionKey(pos, dim, this.cellSize);
    const globalRegion = `${dim}:global`;
    const matchRegions = new Set([region, globalRegion]);

    const resting = [];
    for (const entry of this._entries.values()) {
      if (!matchRegions.has(entry.region)) continue;
      if (entry.restingUntil > now) {
        resting.push({
          domain: entry.domain,
          key: entry.key,
          reason: entry.reason,
          remainingSec: Math.ceil((entry.restingUntil - now) / 1000),
        });
      }
    }

    const recentFailures = [];
    for (let i = this._history.length - 1; i >= 0 && recentFailures.length < limit; i--) {
      const h = this._history[i];
      if (!matchRegions.has(h.region)) continue;
      if (h.outcome === 'progress') continue;
      recentFailures.push({
        domain: h.domain,
        key: h.key,
        outcome: h.outcome,
        reason: h.reason,
        agoSec: Math.max(0, Math.round((now - h.at) / 1000)),
      });
    }

    return {
      region,
      resting: resting.slice(0, limit),
      recentFailures,
    };
  }
}

export default ActionLedger;
