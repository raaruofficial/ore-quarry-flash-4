export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function sortEvents(events) {
  const list = Array.isArray(events) ? events.slice() : [];
  return list
    .map((ev, index) => ({ ev, index }))
    .sort((a, b) => (a.ev.seq - b.ev.seq) || (a.index - b.index))
    .map((item) => item.ev);
}

export function createRoundState() {
  return {
    round: null,
    miners: new Map(),
    // Miners who have deployed at least once in the open round
    // (HUNT-30 M1: the facts line counts THESE, not the roster —
    // a roster miner who never deploys is not mining).
    deployed_miners: new Set(),
    tiles: Array.from({ length: 25 }, (_, tile) => ({
      tile,
      deployed_lamports: 0,
      miner_count: 0,
      miners: new Set(),
    })),
    total_deployed_lamports: 0,
    closed: false,
    winning_tile: null,
    motherlode: null,
    applied: 0,
  };
}

export function applyEvent(state, ev) {
  state.applied += 1;
  if (!ev) return state;

  switch (ev.kind) {
    case "round_open": {
      state.round = ev.round;
      state.miners = new Map((ev.miners || []).map((m) => [m.id, m]));
      state.deployed_miners = new Set();
      for (const tile of state.tiles) {
        tile.deployed_lamports = 0;
        tile.miner_count = 0;
        tile.miners = new Set();
      }
      state.total_deployed_lamports = 0;
      state.closed = false;
      state.winning_tile = null;
      state.motherlode = null;
      break;
    }
    case "deploy": {
      const tile = state.tiles[ev.tile];
      if (tile) {
        state.deployed_miners.add(ev.miner);
        tile.deployed_lamports += ev.amount_lamports;
        if (!tile.miners.has(ev.miner)) {
          tile.miners.add(ev.miner);
          tile.miner_count += 1;
        }
        state.total_deployed_lamports += ev.amount_lamports;
      }
      break;
    }
    case "round_close": {
      state.closed = true;
      state.winning_tile = ev.winning_tile;
      break;
    }
    case "motherlode": {
      state.motherlode = {
        tile: ev.tile,
        amount_ore_atomic: ev.amount_ore_atomic,
      };
      break;
    }
    default:
      break;
  }

  return state;
}

export class EventPlayer {
  constructor(events) {
    this.events = sortEvents(events || []);
    this.origin = this.events.length ? this.events[0].t : 0;
    this.duration_ms =
      this.events.length >= 2
        ? this.events[this.events.length - 1].t - this.origin
        : 0;
    this.listeners = [];
    this._tickBudget = Infinity;
    this._playing = false;
    this._offsetMs = 0;
    this._speed = 1;
    this._emitted = 0;
    this._lastTickMs = null;
  }

  onEvent(fn) {
    if (typeof fn === "function") {
      this.listeners.push(fn);
    }
  }

  play() {
    if (!this._playing) {
      this._playing = true;
      this._lastTickMs = null;
    }
  }

  pause() {
    if (this._playing) {
      this._playing = false;
      this._lastTickMs = null;
    }
  }

  get playing() {
    return this._playing;
  }

  _emitDue() {
    while (this._emitted < this.events.length) {
      const ev = this.events[this._emitted];
      if (ev.t - this.origin > this._offsetMs) break;
      // Per-tick event budget (HUNT-30 B2): a tick never applies
      // more than this many events, however far playback jumped —
      // the remainder lands on the next tick, in order.
      if (this._tickBudget <= 0) break;
      this._tickBudget -= 1;
      this._emitted += 1;
      for (const fn of this.listeners) fn(ev);
    }
  }

  seek(offsetMs) {
    this._offsetMs = offsetMs;
    this._emitted = 0;
    this._lastTickMs = null;
    this._tickBudget = Infinity; // an explicit seek is a deliberate jump
    this._emitDue();
  }

  tick(nowMs) {
    if (!this._playing) return;

    if (this._lastTickMs == null) {
      this._lastTickMs = nowMs;
    } else {
      const delta = nowMs - this._lastTickMs;
      if (delta > 0) {
        // Catch-up cap (HUNT-30 B2): a hidden tab, a locked phone or
        // a frozen frame stops rAF while the wall clock runs; the
        // returning tick must not dump the whole absence into one
        // burst of events. Playback resumes from where it paused —
        // at most one playback second, and at most 90 events, are
        // ever applied per tick.
        this._offsetMs += Math.min(delta, 1000) * this._speed;
        this._lastTickMs = nowMs;
      }
    }

    this._tickBudget = 90;
    this._emitDue();
  }

  setSpeed(x) {
    this._speed = x;
  }

  get offsetMs() {
    return this._offsetMs;
  }

  get durationMs() {
    return this.duration_ms;
  }

  get finished() {
    return this._emitted >= this.events.length;
  }
}

export async function loadFixtureRound(fetchJson, name) {
  const [events, miners] = await Promise.all([
    fetchJson(import.meta.env.BASE_URL + "fixtures/rounds/" + name + ".json"),
    fetchJson(import.meta.env.BASE_URL + "fixtures/miners.json"),
  ]);
  return { events, miners };
}

export function formatSol(lamports) {
  const v = Number(lamports) || 0;
  if (v === 0) return '0.0000';
  const sol = v / 1e9;
  if (Math.abs(sol) >= 0.0001) return sol.toFixed(4);
  // Tiny but real (HUNT-30 M2): a fixed 4dp printed any total under
  // 0.00005 SOL as exactly "0.0000" — a miner who deployed 1,650
  // lamports across all 25 tiles read as zero. Below the 4dp floor,
  // print enough decimals that a nonzero value never reads as zero.
  const decimals = Math.min(15, Math.ceil(-Math.log10(Math.abs(sol))) + 3);
  return sol.toFixed(decimals);
}

export function formatOre(atomic) {
  return (atomic / 1e11).toFixed(2);
}