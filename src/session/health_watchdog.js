export class HealthWatchdog {
  constructor({
    stuckThresholdMs = 8000,
    repathThresholdMs = 14000,
    abortThresholdMs = 24000,
    lagThresholdMs = 1500,
    minMoveDistance = 0.25,
    loopThresholdMs = 36000,
    loopRadius = 3.5,
  } = {}) {
    this.stuckThresholdMs = stuckThresholdMs;
    this.repathThresholdMs = repathThresholdMs;
    this.abortThresholdMs = abortThresholdMs;
    this.lagThresholdMs = lagThresholdMs;
    this.minMoveDistance = minMoveDistance;
    this.loopThresholdMs = loopThresholdMs;
    this.loopRadius = loopRadius;

    this.lastTickAt = null;
    this.lastTickGapMs = 0;
    this.maxTickLagMs = 0;
    this.lagDetected = false;

    this._anchorPos = null;
    this._anchorAt = null;
    this.stuckMs = 0;
    this.stuck = false;
    this.recoveryStage = 0;

    this._loopAnchorPos = null;
    this._loopAnchorAt = null;
    this._lastProgressToken = null;
    this.loopMs = 0;
    this.loopDetected = false;
  }

  resetStuck(now = Date.now()) {
    this._anchorPos = null;
    this._anchorAt = now;
    this.stuckMs = 0;
    this.stuck = false;
    this.recoveryStage = 0;
  }

  resetLoop(now = Date.now()) {
    this._loopAnchorPos = null;
    this._loopAnchorAt = now;
    this._lastProgressToken = null;
    this.loopMs = 0;
    this.loopDetected = false;
  }

  recordTick(now = Date.now(), {
    pos = null,
    moving = false,
    digging = false,
    sleeping = false,
    activeTask = false,
    exempt = false,
    loopExempt = false,
    progressToken = null,
  } = {}) {
    if (this.lastTickAt != null) {
      const gap = Math.max(0, now - this.lastTickAt);
      this.lastTickGapMs = gap;
      if (gap > this.maxTickLagMs) {
        this.maxTickLagMs = gap;
      }
      this.lagDetected = gap >= this.lagThresholdMs;
    }
    this.lastTickAt = now;

    if (pos && (moving || activeTask) && !digging && !sleeping && !exempt) {
      if (!this._anchorPos) {
        this._anchorPos = { x: pos.x, y: pos.y, z: pos.z };
        this._anchorAt = now;
        this.stuckMs = 0;
        this.stuck = false;
        this.recoveryStage = 0;
      } else {
        const dist = Math.hypot(
          pos.x - this._anchorPos.x,
          pos.y - this._anchorPos.y,
          pos.z - this._anchorPos.z
        );
        if (dist >= this.minMoveDistance) {
          this._anchorPos = { x: pos.x, y: pos.y, z: pos.z };
          this._anchorAt = now;
          this.stuckMs = 0;
          this.stuck = false;
          this.recoveryStage = 0;
        } else {
          this.stuckMs = Math.max(0, now - (this._anchorAt ?? now));
          this.stuck = this.stuckMs >= this.stuckThresholdMs;
          if (this.stuckMs < this.stuckThresholdMs) {
            this.recoveryStage = 0;
          } else if (this.stuckMs < this.repathThresholdMs) {
            this.recoveryStage = 1;
          } else if (this.stuckMs < this.abortThresholdMs) {
            this.recoveryStage = 2;
          } else {
            this.recoveryStage = 3;
          }
        }
      }
    } else {
      this.resetStuck(now);
    }

    if (pos && activeTask && !digging && !sleeping && !exempt && !loopExempt) {
      if (!this._loopAnchorPos || (progressToken !== null && progressToken !== this._lastProgressToken)) {
        this._loopAnchorPos = { x: pos.x, y: pos.y, z: pos.z };
        this._loopAnchorAt = now;
        this._lastProgressToken = progressToken;
        this.loopMs = 0;
        this.loopDetected = false;
      } else {
        const netDist = Math.hypot(
          pos.x - this._loopAnchorPos.x,
          pos.y - this._loopAnchorPos.y,
          pos.z - this._loopAnchorPos.z
        );
        if (netDist > this.loopRadius) {
          this._loopAnchorPos = { x: pos.x, y: pos.y, z: pos.z };
          this._loopAnchorAt = now;
          this.loopMs = 0;
          this.loopDetected = false;
        } else {
          this.loopMs = Math.max(0, now - (this._loopAnchorAt ?? now));
          this.loopDetected = !this.stuck && this.loopMs >= this.loopThresholdMs;
        }
      }
    } else {
      this.resetLoop(now);
    }

    return this.status();
  }

  status() {
    return {
      healthy: !this.stuck && !this.lagDetected && !this.loopDetected,
      stuck: this.stuck,
      stuckMs: this.stuckMs,
      recoveryStage: this.recoveryStage,
      loopDetected: this.loopDetected,
      loopMs: this.loopMs,
      lagDetected: this.lagDetected,
      lastTickGapMs: this.lastTickGapMs,
      maxTickLagMs: this.maxTickLagMs,
      lastTickAt: this.lastTickAt,
    };
  }
}

export default HealthWatchdog;
