import * as THREE from 'three';
import { mulberry32 } from './feed.js';

const PALETTE = [
  0xd94f30, 0xe9c46a, 0x2a9d8f, 0x457b9d,
  0x9b5de5, 0xf15bb5, 0x60a561, 0xe07a5f,
  0x3d405b, 0x81b29a, 0xf2cc8f, 0xbc4749
];
const CHARCOAL = 0x26221f;
const SKIN = 0xc98d64;
const HANDLE = 0x7a5c38;
const PICK_HEAD = 0x9aa0a6;
const LAMP_COLOR = 0x554411;
const LAMP_EMISSIVE = 0xffd98a;

function darken(hex, f) {
  const r = Math.round(((hex >> 16) & 255) * f);
  const g = Math.round(((hex >> 8) & 255) * f);
  const b = Math.round((hex & 255) * f);
  return (r << 16) | (g << 8) | b;
}

function lerpAngle(a, b, t) {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

// Deterministic string hash (FNV-1a) — a miner's spread home is a
// function of his identity alone, so the same wallet tends to hold the
// same ground round after round, the way a Sim City resident keeps his
// plot. No Math.random anywhere in placement: the board is a function
// of the round's events and nothing else.
function hashId(id) {
  let h = 0x811c9dc5;
  const s = String(id);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

// ---------------------------------------------------------------------
// PLACEMENT LAW — the standing population (presentation overhaul,
// owner order 2026-12-05, replacing the rim-queue + walk-to-tile model
// that DEVICE-FAILED on the owner's phone the same day).
//
// The owner's ruling (2026-12-04, CANON): miner placement LIKE SIM
// CITY — the population placed on tiles with structure, almost
// one-to-one: each miner a figure STANDING on a tile it works,
// distributed as a population across the board, NOT clustered at the
// rim. There is no rim queue and no per-deploy walking. A miner:
//
//   * appears (pop-in) standing on the tile of his first deploy;
//   * STANDS there and works in place — a deploy of his is a hop/pulse
//     and a pick strike, never a relocation;
//   * changes standing tile only when his DESERVED tile (below) has
//     been stable and different for a while, and then with ONE short
//     hop — rare by construction, rate-capped board-wide.
//
// The deserved tile, from the round's own fold (per-miner per-tile
// lamports, accumulated as his deploys land):
//   * CLEAR DOMINANCE — a tile holding >= 1.5x the lamports of his
//     runner-up tile and >= 20% of his round total (after >= 3
//     deploys) is his dominant tile, and he stands on it.
//   * NO CLEAR DOMINANCE — the common live case, and the reason the
//     naive readings of "dominant tile" collapse: in live round
//     498449, 152 of 155 miners deploy EXACTLY EQUAL lamports on every
//     tile they touch (117 touch all 25, as a 0,1,2,... sweep), so
//     argmax-by-lamports ties across the board and first-deploy is
//     tile 0 for 145 of 155 (sweep order) — both literal rules pile
//     the whole population onto tile 0. A flat spreader has no
//     dominant tile; he works the whole board. His deserved tile is
//     therefore his SPREAD HOME: a deterministic pick (by identity
//     hash) from the tiles he has actually deployed on — always a
//     tile he works, stable once his worked set settles, and spread
//     across the board by the hash, so the population distributes.
// ---------------------------------------------------------------------
const DOM_RATIO = 1.5;       // dominant tile vs runner-up lamports
const DOM_SHARE = 0.20;      // dominant tile share of the miner's total
const DOM_MIN_DEPLOYS = 3;   // dominance is not judged on fewer deploys
const MOVE_STABLE_S = 1.2;   // deserved tile must hold this long
const MOVE_COOLDOWN_S = 1.5; // per-miner minimum between hops
const HOP_RATE = 22;         // board-wide hop starts per second (cap)
const HOP_MAX_LIVE = 26;     // board-wide hops in flight (cap)

// ---------------------------------------------------------------------
// PER-TILE CAPACITY (owner rule 2026-12-06: "they can't all crowd one
// tile"). No tile ever holds more than TILE_CAP standing miners. The
// chain allows unlimited miners per tile — this cap is the Quarry's
// own display/placement rule, NOT a chain rule, and the board says so
// nowhere else. Picked from the live distribution firsthand (rounds
// 499963 + 499950: 179-183 miners, natural max 13 per tile, mean
// ~7.2): 12 binds only at the extreme tail, so the hottest tile
// sheds 1-2 miners to their next-best worked tile instead of piling.
// The owner tunes the number; it is reported, never silently locked.
// placeOn is the single choke point (first placement, hops, close
// stragglers), so every placement respects it.
// ---------------------------------------------------------------------
export const TILE_CAP = 12;

// ---------------------------------------------------------------------
// ROUND LIFECYCLE — the seams (owner catches, live phone testing
// 2026-12-05 14:58-59 PST: "They are starting on a tile also" / "The
// round doesn't end cleanly").
//
// START: a miner used to pop in on his FIRST deploy's tile. Most live
// miners sweep the board in order 0,1,2,..., so the opening seconds
// concentrated the young population on the sweep-start tiles (at +8s
// of round 498449, 23 of the 25 standing miners were on tile 0) and
// the deserved-tile hops then spent the round's first half draining
// the pile. Now a miner stays OFF the board until his placement is
// meaningful — his 3rd deploy (the dominance rule's own minimum) —
// and his first visible position is his DESERVED tile computed at
// that moment (the same simulation, run offline over round 498449,
// puts those miners on 18 tiles at +8s, max share 0.12). A miner
// whose 3rd deploy is slow in coming (the small fixture rounds are
// full of 1-2-deploy miners) joins POPIN_FALLBACK_S event-seconds
// after his first deploy instead, on the best tile his fold so far
// can name; a miner who never reaches either trigger is placed at
// round close, so nobody who worked the round misses its ending.
// The steady-state law after the first placement is unchanged
// (MOVE_STABLE_S + cooldown + hop budget): the first placement has
// NO stability window — it is computed, not queued for.
//
// END: round_close used to be a banner + a fixed 4s pause in main.js
// and then a hard cut (every figure destroyed, every tile snapped to
// zero) at the next round_open. The close is now a phased sequence
// on the close clock, and the loop's inter-round wait lives INSIDE
// it: CELEBRATE (flare + banner + cheer, population standing) ->
// HOLD (the beat where the result reads) -> EXIT (the whole
// population sinks away in unison while plinths sink and heat dies)
// -> EMPTY (a brief clean board) -> the next round rises in. The
// banner clears as the EXIT begins; nothing of the old round is
// visible once the new one opens.
// ---------------------------------------------------------------------
const POPIN_MIN_DEPLOYS = DOM_MIN_DEPLOYS; // first placement at his 3rd deploy
const POPIN_FALLBACK_S = 2.0;  // ...or this long (event clock) after his 1st
const CLOSE_CELEBRATE_S = 1.5; // winner flare + banner + cheer
const CLOSE_HOLD_S = 1.0;      // the held beat — the result reads
const CLOSE_EXIT_S = 1.0;      // the population sinks away in unison
const CLOSE_EMPTY_S = 0.5;     // the clean empty board
const CLOSE_TOTAL_S = CLOSE_CELEBRATE_S + CLOSE_HOLD_S + CLOSE_EXIT_S + CLOSE_EMPTY_S;
const CLOSE_EXIT_START = CLOSE_CELEBRATE_S + CLOSE_HOLD_S;

export function createMiners(deps) {
  const { tileCenter, tileTopY, tileSize: S } = deps;

  const group = new THREE.Group();
  const miners = [];
  const byId = new Map();
  const overflowCounts = new Map();
  // Standing population per tile (PER-TILE CAP, above): maintained by
  // placeOn alone, so the cap is a count, never a re-scan.
  const tileCountArr = new Array(25).fill(0);
  // THE OUTSIDE QUEUE (owner order 2026-12-06): set at round_close —
  // the round is over, nobody is waiting any more. Cleared at the
  // next round_open via onRoundReset.
  let queueCleared = false;
  let clock = 0;
  // Placement timing runs on the EVENT clock (the round's own t, fed
  // in by onDeploy), never the render clock: the two decouple whenever
  // the render loop is throttled (headless rigs, weak devices), and a
  // stability gate measured in render seconds can outlast a whole
  // round measured in event seconds — the population then never
  // settles, which is precisely the failure this model exists to fix.
  // Hop ANIMATION still runs on render dt; only the decisions are
  // event-timed.
  let eventNow = 0;
  let lastEventNow = 0;
  let roundClosed = false;
  let hopTokens = HOP_MAX_LIVE;
  let hopsLive = 0;
  // Close-sequence state (ROUND LIFECYCLE, above): closeT is seconds
  // since round_close on the same effective clock update() runs on,
  // so the sequence holds its timing even in a throttled renderer.
  let closing = false;
  let closeT = 0;

  const rawVals = [-0.312, -0.156, 0, 0.156, 0.312];
  const rawSlots = [];
  for (const fz of rawVals) {
    for (const fx of rawVals) rawSlots.push({ fx, fz });
  }
  rawSlots.sort((a, b) => {
    const da = a.fx * a.fx + a.fz * a.fz;
    const db = b.fx * b.fx + b.fz * b.fz;
    if (da !== db) return da - db;
    if (a.fz !== b.fz) return a.fz - b.fz;
    return a.fx - b.fx;
  });
  const rawSlotOffsets = rawSlots.map(p => ({ x: p.fx * S, z: p.fz * S }));

  // SLOT GEOMETRY (concept rework, owner order 2026-12-05): the full
  // natural 5x5 lattice is back. In the stack era four lattice slots
  // were displaced to the tile's far side because the gold bar stack
  // occupied the (-0.52,-0.52) corner and miners dealt those slots
  // stood INSIDE the blocks; the stack is gone, so the displacement
  // and the footprint clamp die with it. The slot COUNT (25) and the
  // centre-out assignment order are unchanged; which TILE a miner
  // works and which slot index he is dealt are the placement law, and
  // neither changes — only the four positions the stack poisoned
  // return to their lattice points, and the whole tile (including
  // its centre) is the population's again.
  const slotOffsets = rawSlotOffsets;

  // A figure's world spot on a tile. Overflow (more miners standing on
  // one tile than the 25 lattice slots) spirals out by the golden
  // angle ON the same tile — never a shared point, never another tile:
  // the position is clamped into the tile's own square. The y is the
  // tile's CURRENT plinth top (tileTopY is a function since the
  // concept rework): a figure stands on the risen tile, never in it.
  function slotWorld(tile, slot, overflow) {
    const c = tileCenter(tile);
    const off = slotOffsets[slot] || { x: 0, z: 0 };
    let x = c.x + off.x;
    let z = c.z + off.z;
    if (overflow) {
      x += Math.cos(overflow.angle) * overflow.radius;
      z += Math.sin(overflow.angle) * overflow.radius;
    }
    const m = S / 2 - 0.16;
    x = Math.max(c.x - m, Math.min(c.x + m, x));
    z = Math.max(c.z - m, Math.min(c.z + m, z));
    return new THREE.Vector3(x, tileTopY(tile), z);
  }

  function assignSlot(tile) {
    for (let i = 0; i < 25; i++) {
      let used = false;
      for (const m of miners) {
        if (m.homeTile === tile && m.slot === i && !m.overflow) {
          used = true;
          break;
        }
      }
      if (!used) return { slot: i, overflow: null };
    }
    const index = overflowCounts.get(tile) || 0;
    overflowCounts.set(tile, index + 1);
    return {
      slot: index % 25,
      overflow: {
        angle: index * 2.399963,
        radius: 0.05 * S * (1 + Math.floor(index / 6))
      }
    };
  }

  const matCache = new Map();
  const mat = hex => {
    const k = hex >>> 0;
    if (!matCache.has(k)) {
      matCache.set(k, new THREE.MeshStandardMaterial({
        color: hex,
        roughness: 0.85,
        metalness: 0.04
      }));
    }
    return matCache.get(k);
  };
  const lampMat = new THREE.MeshStandardMaterial({
    color: LAMP_COLOR,
    emissive: LAMP_EMISSIVE,
    emissiveIntensity: 2.2,
    roughness: 0.5
  });

  const geom = {
    leg: new THREE.BoxGeometry(0.045 * S, 0.11 * S, 0.05 * S),
    torso: new THREE.BoxGeometry(0.14 * S, 0.13 * S, 0.07 * S),
    arm: new THREE.BoxGeometry(0.035 * S, 0.12 * S, 0.05 * S),
    head: new THREE.BoxGeometry(0.09 * S, 0.09 * S, 0.09 * S),
    brim: new THREE.BoxGeometry(0.13 * S, 0.02 * S, 0.13 * S),
    dome: new THREE.BoxGeometry(0.10 * S, 0.05 * S, 0.10 * S),
    lamp: new THREE.BoxGeometry(0.03 * S, 0.03 * S, 0.03 * S),
    handle: new THREE.BoxGeometry(0.02 * S, 0.16 * S, 0.02 * S),
    pickHead: new THREE.BoxGeometry(0.11 * S, 0.02 * S, 0.03 * S)
  };

  function addBox(parent, geometry, material, x, y, z) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    parent.add(mesh);
    return mesh;
  }

  function livery(record) {
    const rand = mulberry32(record.livery_seed);
    const ti = Math.floor(rand() * PALETTE.length);
    const torso = PALETTE[ti];
    let hi = Math.floor(rand() * PALETTE.length);
    if (PALETTE[hi] === torso) hi = (hi + 5) % PALETTE.length;
    const helmet = PALETTE[hi];
    const phase = rand() * Math.PI * 2;
    return { torso, helmet, phase };
  }

  // ---- .skr name tags (in-house addition, owner-directed 2026-12-04) --
  // A billboarded nameplate over each miner's head carrying his .skr
  // identity from the fixture record of record (handle + '.skr' — the
  // same identity the profile card's ident block shows; a record with
  // no handle falls back to its fixture id, never an invented name).
  // The tag is a child of the figure, so it stands and hops with him.
  // Two canvas textures per miner (normal / selected-gold) are
  // drawn once at build; selection swaps the map.
  function tagTexture(text, variant) {
    const selected = variant === 's';
    const mine = variant === 'm';
    const cv = document.createElement('canvas');
    cv.width = 512;
    cv.height = 112;
    const g = cv.getContext('2d');
    g.beginPath();
    if (typeof g.roundRect === 'function') g.roundRect(6, 6, 500, 100, 30);
    else g.rect(6, 6, 500, 100);
    g.fillStyle = selected ? 'rgba(34,25,8,0.88)' : mine ? 'rgba(6,30,28,0.88)' : 'rgba(10,8,6,0.66)';
    g.fill();
    g.lineWidth = selected || mine ? 5 : 3;
    g.strokeStyle = selected ? 'rgba(232,179,61,0.95)' : mine ? 'rgba(45,212,191,0.95)' : 'rgba(232,217,189,0.28)';
    g.stroke();
    let size = 52;
    const font = (s) => `600 ${s}px ui-rounded, "Avenir Next", "Segoe UI", system-ui, sans-serif`;
    g.font = font(size);
    while (g.measureText(text).width > 452 && size > 28) {
      size -= 4;
      g.font = font(size);
    }
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = selected ? '#ffd76a' : mine ? '#5eead4' : '#f2ead8';
    g.fillText(text, 256, 60);
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    return tex;
  }

  function buildFigure(record, index) {
    const { torso, helmet, phase } = livery(record);
    const figure = new THREE.Group();
    // A miner who has not deployed this round is not on the board:
    // dormant figures are invisible and parked far below the pit until
    // their first deploy pops them onto their tile.
    figure.visible = false;
    figure.userData.minerId = record.id;

    addBox(figure, geom.leg, mat(CHARCOAL), -0.035 * S, 0.055 * S, 0);
    addBox(figure, geom.leg, mat(CHARCOAL), 0.035 * S, 0.055 * S, 0);
    addBox(figure, geom.torso, mat(torso), 0, 0.155 * S, 0);

    const armMat = mat(darken(torso, 0.75));
    addBox(figure, geom.arm, armMat, -0.0875 * S, 0.15 * S, 0);
    addBox(figure, geom.arm, armMat, 0.0875 * S, 0.15 * S, 0);

    addBox(figure, geom.head, mat(SKIN), 0, 0.255 * S, 0);
    addBox(figure, geom.brim, mat(helmet), 0, 0.31 * S, 0);
    addBox(figure, geom.dome, mat(helmet), 0, 0.345 * S, 0);
    addBox(figure, geom.lamp, lampMat, 0, 0.345 * S, 0.065 * S);

    const pivot = new THREE.Group();
    pivot.position.set(0.10 * S, 0.18 * S, 0);
    const handle = new THREE.Mesh(geom.handle, mat(HANDLE));
    handle.position.y = 0.08 * S;
    const head = new THREE.Mesh(geom.pickHead, mat(PICK_HEAD));
    head.position.y = 0.16 * S;
    head.rotation.z = -0.25;
    pivot.add(handle, head);
    figure.add(pivot);

    // Plate identity: a record may carry its own plate text (record.tag
    // — live census records show the short wallet address; no .skr
    // suffix is claimed for a wallet whose name we do not know).
    // Fixture records carry a handle and wear handle + '.skr'.
    const tagName = record.tag
      ? String(record.tag)
      : (record.handle ? String(record.handle) : record.id) + '.skr';
    const tagTexN = tagTexture(tagName, 'n');
    const tagTexS = tagTexture(tagName, 's');
    const tagTexM = tagTexture(tagName, 'm');
    const tag = new THREE.Sprite(new THREE.SpriteMaterial({
      map: tagTexN, transparent: true, depthWrite: false, opacity: 0.92
    }));
    // Height-staggered by roster index (4 levels): in dense formations
    // neighbours' plates sit at different heights instead of colliding
    // into one unreadable band.
    tag.position.set(0, 1.14 + (index % 4) * 0.15, 0);
    tag.scale.set(1.48, 0.32, 1);
    tag.renderOrder = 1;
    tag.userData.minerId = record.id;
    // Picking is handled screen-space by pickTag() (deterministic for
    // billboards); the sprite itself stays out of the figure raycast.
    tag.raycast = () => {};
    figure.add(tag);

    figure.position.set(0, -50, 0);

    return {
      id: record.id,
      record,
      index,
      figure,
      pivot,
      tag,
      tagTexN,
      tagTexS,
      tagTexM,
      phase,
      // placement (the standing-population model)
      homeTile: null,      // the tile he stands on (null = not deployed)
      slot: -1,
      overflow: null,
      state: 'dormant',    // 'dormant' | 'stand' | 'hop'
      hop: null,
      // the round fold, per miner (presentation copy of his deploys)
      tiles: new Float64Array(25),
      worked: [],          // tiles deployed on, ascending, no duplicates
      total: 0,
      deploys: 0,
      desired: null,       // his deserved tile, per the placement law
      desiredSince: 0,     // clock time the deserved tile last changed
      lastMoveAt: -Infinity,
      firstDeployAt: null, // event-clock time of his first deploy
      // animation clocks (seconds, render clock)
      spawnT: 1,           // pop-in progress (1 = settled)
      pulseT: Infinity,    // time since his last deploy pulse
      cheerT: 0            // celebration time remaining (winning tile)
    };
  }

  // Figure pool (HUNT-30 P4): figures are built ONCE per miner
  // identity and reused across rounds — a round boundary is a data
  // reset (onRoundReset), not a rebuild. The old build-per-round
  // created 3 fresh canvas textures per miner per round (465 per
  // live round) and disposed none of them, ever. A figure leaves
  // the pool only when its miner leaves the roster, and then its
  // tag textures and sprite material are disposed explicitly. (The
  // shared geometries and the material cache are per-scene, not
  // per-figure, and are not disposed.)
  const pool = new Map();

  function disposeFigure(m) {
    m.tagTexN.dispose();
    m.tagTexS.dispose();
    m.tagTexM.dispose();
    if (m.tag) m.tag.material.dispose();
  }

  function setMiners(records) {
    const keep = new Set();
    for (const r of records) keep.add(r.id);
    for (const [id, m] of pool) {
      if (!keep.has(id)) {
        group.remove(m.figure);
        disposeFigure(m);
        pool.delete(id);
      }
    }
    miners.length = 0;
    byId.clear();
    overflowCounts.clear();
    hopsLive = 0;

    records.forEach((record, index) => {
      let m = pool.get(record.id);
      if (!m) {
        m = buildFigure(record, index);
        pool.set(record.id, m);
      } else {
        m.record = record;
        m.index = index;
      }
      miners.push(m);
      byId.set(m.id, m);
      if (m.figure.parent !== group) group.add(m.figure);
    });
    // HUNT-30 P3: the tag variants are a function of the persistent
    // selection/mine state, so a rebuild re-applies them here, in
    // the rebuild itself — the selected miner's gold plate survives
    // a round rollover by construction, not by call-order luck.
    refreshTags();
  }

  // The deserved tile, recomputed on each of the miner's deploys from
  // his own fold. See the PLACEMENT LAW note above.
  function desiredTile(m) {
    if (m.deploys >= DOM_MIN_DEPLOYS && m.total > 0) {
      let top = -1;
      let topAmt = 0;
      let secondAmt = 0;
      for (let t = 0; t < 25; t++) {
        const v = m.tiles[t];
        if (v > topAmt) { secondAmt = topAmt; topAmt = v; top = t; }
        else if (v > secondAmt) { secondAmt = v; }
      }
      if (top >= 0 && topAmt >= DOM_RATIO * secondAmt && topAmt >= DOM_SHARE * m.total) {
        return top;
      }
    }
    // No clear dominance: the spread home — a deterministic pick from
    // the tiles he has actually deployed on.
    if (m.worked.length === 0) return m.homeTile;
    return m.worked[hashId(m.id) % m.worked.length];
  }

  // The single choke point for standing somewhere (first placement,
  // hops, close stragglers): every placement flows through here, so
  // the per-tile cap is enforced exactly once, in one place. Returns
  // the position AND the tile actually assigned — a full wanted tile
  // reroutes to the best tile the miner works that still has room
  // (his worked set, most lamports first), or, if every tile he
  // works is full, the least-full tile on the board. A miner already
  // standing on the wanted tile keeps it (a hop home is not a new
  // placement). The cap keeps every figure on a clean lattice slot:
  // with 12 <= 25 slots, the golden-angle overflow path below is a
  // guard that placement can no longer reach.
  function placeOn(m, tile) {
    let chosen = tile;
    if (tileCountArr[tile] >= TILE_CAP && m.homeTile !== tile) {
      const cands = m.worked.slice().sort((a, b) => (m.tiles[b] - m.tiles[a]) || (a - b));
      chosen = null;
      for (const t of cands) {
        if (tileCountArr[t] < TILE_CAP) { chosen = t; break; }
      }
      if (chosen === null) {
        chosen = 0;
        for (let t = 1; t < 25; t++) if (tileCountArr[t] < tileCountArr[chosen]) chosen = t;
      }
    }
    if (m.homeTile !== null && m.homeTile !== chosen) {
      tileCountArr[m.homeTile] = Math.max(0, tileCountArr[m.homeTile] - 1);
    }
    if (m.homeTile !== chosen) tileCountArr[chosen] += 1;
    const assigned = assignSlot(chosen);
    m.slot = assigned.slot;
    m.overflow = assigned.overflow;
    m.homeTile = chosen;
    return { pos: slotWorld(chosen, m.slot, m.overflow), tile: chosen };
  }

  // A miner's first visible placement (ROUND LIFECYCLE, above): he
  // rises in standing on his DESERVED tile — computed from his fold
  // at this moment, never queued and never stability-gated. The
  // fallback tile is only for the degenerate fold (no worked tile
  // yet, e.g. zero-amount deploys): the tile of the deploy in hand.
  function placeIn(m, fallbackTile) {
    let tile = desiredTile(m);
    if (tile === null || tile === undefined) tile = fallbackTile;
    if (tile === null || tile === undefined) {
      tile = m.worked.length ? m.worked[0] : 0;
    }
    const placed = placeOn(m, tile);
    m.figure.position.copy(placed.pos);
    m.figure.rotation.y = Math.atan2(-placed.pos.x, -placed.pos.z);
    m.figure.visible = true;
    m.state = 'stand';
    m.spawnT = 0;
    m.desired = placed.tile;
    m.desiredSince = eventNow;
    m.lastMoveAt = eventNow;
  }

  function onDeploy(minerId, tile, amountLamports, tMs) {
    const m = byId.get(minerId);
    if (!m || !(tile >= 0 && tile < 25)) return;
    if (typeof tMs === 'number' && isFinite(tMs)) {
      eventNow = Math.max(eventNow, tMs / 1000);
    }
    const amount = Number(amountLamports) || 0;

    if (m.tiles[tile] === 0 && amount > 0) {
      // first touch of this tile: keep `worked` ascending
      let i = m.worked.length;
      while (i > 0 && m.worked[i - 1] > tile) i--;
      m.worked.splice(i, 0, tile);
    }
    m.tiles[tile] += amount;
    m.total += amount;
    m.deploys += 1;
    m.pulseT = 0;
    if (m.deploys === 1) m.firstDeployAt = eventNow;

    if (m.state === 'dormant') {
      // He stays off the board until his placement is meaningful:
      // at his 3rd deploy he rises in on his DESERVED tile (ROUND
      // LIFECYCLE, above). The slow-arrival fallback and the
      // round-close straggler placement live in update() and
      // onRoundClose() — nobody who works the round is left off it.
      if (m.deploys >= POPIN_MIN_DEPLOYS) placeIn(m, tile);
      return;
    }

    const d = desiredTile(m);
    if (d !== m.desired) {
      m.desired = d;
      m.desiredSince = eventNow;
    }
  }

  // A standing miner whose deserved tile has been stable, different,
  // and due takes ONE short hop to it. Starts are budgeted board-wide
  // so a whole population re-settling (round start, pattern changes)
  // fans out over a few seconds instead of teleporting as one blob.
  function startHop(m) {
    const from = m.figure.position.clone();
    const placed = placeOn(m, m.desired);
    // A hop rerouted by the cap lands on the fallback tile and stays
    // there: the desired tile updates to the tile actually taken, or
    // the miner would retry the full tile every cooldown cycle.
    m.desired = placed.tile;
    const to = placed.pos;
    const dist = Math.hypot(to.x - from.x, to.z - from.z);
    m.state = 'hop';
    m.hop = {
      from,
      to,
      t: 0,
      dur: Math.max(0.32, Math.min(0.6, 0.3 + dist * 0.035)),
      apex: 0.35 + Math.min(1.5, dist * 0.13)
    };
    m.lastMoveAt = eventNow;
    hopsLive += 1;
  }

  function onRoundReset() {
    overflowCounts.clear();
    tileCountArr.fill(0);
    queueCleared = false;
    hopsLive = 0;
    hopTokens = HOP_MAX_LIVE;
    eventNow = 0;
    lastEventNow = 0;
    roundClosed = false;
    closing = false;
    closeT = 0;

    for (const m of miners) {
      m.homeTile = null;
      m.slot = -1;
      m.overflow = null;
      m.state = 'dormant';
      m.hop = null;
      m.tiles.fill(0);
      m.worked.length = 0;
      m.total = 0;
      m.deploys = 0;
      m.desired = null;
      m.desiredSince = 0;
      m.lastMoveAt = -Infinity;
      m.firstDeployAt = null;
      m.spawnT = 1;
      m.pulseT = Infinity;
      m.cheerT = 0;
      m.pivot.rotation.x = 0;
      m.figure.visible = false;
      m.figure.position.set(0, -50, 0);
      m.figure.scale.setScalar(1);
    }
  }

  // Winning-tile miners celebrate IN PLACE at round close — hops and
  // a raised pick, on their own tile. Nobody relocates for a win.
  // The close also STARTS the closing sequence (ROUND LIFECYCLE,
  // above): stragglers — miners who worked the round but never
  // reached a pop-in trigger — are placed now, so the population
  // that celebrates and exits is the whole population that mined.
  function onRoundClose(winningTile) {
    roundClosed = true;
    closing = true;
    closeT = 0;
    // THE OUTSIDE QUEUE clears at the close: the round is over, the
    // wait is over — the stragglers below are placed for the ending,
    // and everyone else (roster miners who never deployed) simply
    // leaves the line with the round.
    queueCleared = true;
    for (const m of miners) {
      if (m.state === 'dormant' && m.deploys >= 1) {
        placeIn(m, m.worked.length ? m.worked[m.worked.length - 1] : 0);
      }
      if (m.state !== 'dormant' && m.homeTile === winningTile) {
        m.cheerT = 2.6;
      }
    }
  }

  // The closing sequence's phase, from the close clock. 'open' is
  // any time before round_close; 'done' is the settled end state
  // main.js waits for before opening the next round.
  function closePhase() {
    if (!closing) return 'open';
    if (closeT < CLOSE_CELEBRATE_S) return 'celebrate';
    if (closeT < CLOSE_EXIT_START) return 'hold';
    if (closeT < CLOSE_EXIT_START + CLOSE_EXIT_S) return 'exit';
    if (closeT < CLOSE_TOTAL_S) return 'empty';
    return 'done';
  }

  function closeSettled() {
    return !closing || closeT >= CLOSE_TOTAL_S;
  }

  // Verification probe for the lifecycle: the seam state the rigs
  // sample (phase + both clocks + how many figures stand).
  function lifecycle() {
    let standing = 0;
    for (const m of miners) if (m.state !== 'dormant') standing += 1;
    return {
      phase: closePhase(),
      closeT: Math.round(closeT * 100) / 100,
      eventNow: Math.round(eventNow * 100) / 100,
      standing,
      closing
    };
  }

  function update(dtSec) {
    clock += dtSec;
    const time = clock;
    // After round_close the event stream stops, so eventNow would
    // freeze — and with it every pending placement qualification (a
    // miner whose deserved tile settled on his final deploy could
    // never take his hop). The placement clock keeps flowing at
    // playback rate through the close pause so the population
    // finishes settling onto the round's final standings.
    if (roundClosed) eventNow += dtSec;
    // Effective step for PLACEMENT state (hop progress, spawn, pulse,
    // hop budget): whichever clock advanced more. On a healthy
    // display the render clock and the event clock agree; in a
    // throttled renderer the event clock races ahead, and render-only
    // progress would strand the population mid-dispersal for minutes
    // of wall time (observed in the motion rig). Placement truth
    // tracks event time exactly; only the pick-bob's phase stays on
    // the render clock — smoothness is the degradable layer, facts
    // are not.
    const evAdv = Math.max(0, eventNow - lastEventNow);
    lastEventNow = eventNow;
    const effDt = Math.max(dtSec, evAdv);
    hopTokens = Math.min(HOP_MAX_LIVE, hopTokens + effDt * HOP_RATE);

    // The close clock (ROUND LIFECYCLE): advances on the same
    // effective step as every other placement decision, so the
    // closing sequence keeps its timing in a throttled renderer.
    if (closing && closeT < CLOSE_TOTAL_S) closeT += effDt;
    const phase = closePhase();
    const exiting = phase === 'exit' || phase === 'empty' || phase === 'done';

    // Slow-arrival pop-ins (ROUND LIFECYCLE): a miner whose 3rd
    // deploy is slow in coming joins once his first deploy is
    // POPIN_FALLBACK_S behind the event clock — the small fixture
    // rounds are mostly 1-2-deploy miners and must not play to an
    // empty board. He rises in on the best tile his fold can name.
    for (const m of miners) {
      if (m.state === 'dormant' && m.deploys >= 1 && m.firstDeployAt !== null
        && eventNow - m.firstDeployAt >= POPIN_FALLBACK_S) {
        placeIn(m, m.worked.length ? m.worked[m.worked.length - 1] : 0);
      }
    }

    // Start due hops, longest-waiting first (desiredSince ascending),
    // within the board-wide budget. No new hops once the EXIT begins:
    // the population leaves from where it stands.
    if (!exiting && hopTokens >= 1 && hopsLive < HOP_MAX_LIVE) {
      const due = [];
      for (const m of miners) {
        if (m.state === 'stand' && m.desired !== null && m.desired !== m.homeTile
          && eventNow - m.desiredSince >= MOVE_STABLE_S
          && eventNow - m.lastMoveAt >= MOVE_COOLDOWN_S) {
          due.push(m);
        }
      }
      due.sort((a, b) => a.desiredSince - b.desiredSince);
      for (const m of due) {
        if (hopTokens < 1 || hopsLive >= HOP_MAX_LIVE) break;
        hopTokens -= 1;
        startHop(m);
      }
    }

    for (const m of miners) {
      if (m.state === 'dormant') continue;
      m.pulseT += effDt;

      if (m.state === 'hop' && m.hop && exiting) {
        // The EXIT takes him from wherever the hop has carried him:
        // freeze in place and sink with everyone else.
        m.state = 'stand';
        m.hop = null;
        hopsLive = Math.max(0, hopsLive - 1);
      }

      if (m.state === 'hop' && m.hop) {
        const w = m.hop;
        w.t += effDt;
        const p = w.dur > 0 ? Math.min(1, w.t / w.dur) : 1;
        m.figure.position.lerpVectors(w.from, w.to, p);
        m.figure.position.y = w.to.y + Math.sin(p * Math.PI) * w.apex;
        const dx = w.to.x - w.from.x;
        const dz = w.to.z - w.from.z;
        if (dx !== 0 || dz !== 0) {
          m.figure.rotation.y = lerpAngle(
            m.figure.rotation.y, Math.atan2(dx, dz), Math.min(1, dtSec * 14)
          );
        }
        m.pivot.rotation.x = 0;
        if (p >= 1) {
          m.figure.position.copy(w.to);
          m.figure.rotation.y = Math.atan2(-w.to.x, -w.to.z);
          m.state = 'stand';
          m.hop = null;
          hopsLive = Math.max(0, hopsLive - 1);
          m.pulseT = 0; // a small landing strike
        }
        continue;
      }

      // state === 'stand': ambient work in place. The pickaxe cycle is
      // the fixture-proven one; his own deploy adds a hop/pulse and a
      // strike accent on top — motion at his spot, never relocation.
      // His feet ride his tile's plinth: y is re-read from the tile
      // every frame (concept rework, 2026-12-05), so as the tile
      // eases up under the round's weight he rises with it.
      let y = tileTopY(m.homeTile);
      const s = Math.sin(time * 2.4 + m.phase);
      m.pivot.rotation.x = -0.5 + s * 0.45;
      y += Math.max(0, s) * 0.006 * S;

      if (m.pulseT < 0.3) {
        const p = m.pulseT / 0.3;
        const env = Math.sin(p * Math.PI);
        y += env * 0.05 * S;
        m.pivot.rotation.x -= env * 0.55;
      }

      if (m.cheerT > 0) {
        m.cheerT = Math.max(0, m.cheerT - effDt);
        y += Math.abs(Math.sin(time * 7 + m.phase)) * 0.075 * S;
        m.pivot.rotation.x = -2.1 + Math.sin(time * 7 + m.phase) * 0.25;
      }

      if (m.spawnT < 1) {
        // Pop-in is a RISE, not a teleport flash (ROUND LIFECYCLE):
        // he grows out of his tile — the figure's origin is at his
        // feet, so scaling plants him — over ~0.45s, with a breath
        // of overshoot height mid-rise that settles as he lands.
        m.spawnT = Math.min(1, m.spawnT + effDt / 0.45);
        const e = 1 - Math.pow(1 - m.spawnT, 3);
        m.figure.scale.setScalar(0.3 + 0.7 * e);
        y += Math.sin(m.spawnT * Math.PI) * 0.05 * S;
      } else if (m.figure.scale.x !== 1 && !exiting) {
        m.figure.scale.setScalar(1);
      }

      m.figure.position.y = y;

      if (exiting) {
        // The EXIT (ROUND LIFECYCLE): every standing figure sinks
        // into his tile and shrinks, in unison — the same progress
        // for the whole population, read off the close clock, so
        // the board empties as one gesture and is clean before the
        // next round opens. At full progress he is parked dormant;
        // his homeTile stays on the record (the round's standings
        // remain readable through the seam).
        const p = Math.min(1, Math.max(0, (closeT - CLOSE_EXIT_START) / CLOSE_EXIT_S));
        const e = p * p * (3 - 2 * p); // smoothstep
        m.figure.position.y = y - e * 1.25;
        m.figure.scale.setScalar(Math.max(0.3, 1 - 0.7 * e));
        if (p >= 1) {
          m.state = 'dormant';
          m.figure.visible = false;
          m.figure.scale.setScalar(1);
          m.figure.position.set(0, -50, 0);
        }
      }
    }

    updateRing();
    updateMineRing();
    updateBeacon(dtSec);
  }

  function snapshot() {
    const out = {};
    for (const m of miners) {
      if (m.homeTile !== null) {
        out[m.id] = { tile: m.homeTile, slot: m.slot };
      }
    }
    return out;
  }

  // ---- THE OUTSIDE QUEUE (owner order 2026-12-06) ----
  // The queue is the round roster's dormant tail: every miner in the
  // round who is not standing on a tile yet, in roster order — stable
  // all round, so a miner's position only moves as miners ahead of
  // him place. Two sub-populations, reported separately by the probe
  // so the page never conflates them: WAITERS (0 deploys — in the
  // round, haven't acted yet; the bulk of the line at round open)
  // and PLACING (1-2 deploys — under the pop-in trigger, gone within
  // ~20ms of event time in a live round; measured max 1 at a time
  // in rounds 499963 + 499950). Membership is real wallets from the
  // live round's own roster — never invented, never demo.
  function queueList() {
    if (queueCleared) return [];
    const out = [];
    for (const m of miners) if (m.state === 'dormant') out.push(m);
    return out;
  }

  // Verification probe for the queue: ordered members with their
  // queue position, deploy state and plate identity, plus the
  // sub-counts — so a rig can assert the line against the round's
  // own roster instead of counting pixels.
  function queueState() {
    const list = queueList();
    let waiting = 0;
    let placing = 0;
    for (const m of list) {
      if (m.deploys === 0) waiting += 1; else placing += 1;
    }
    return {
      count: list.length,
      waiting,
      placing,
      cleared: queueCleared,
      members: list.map((m, i) => ({
        id: m.id,
        pos: i + 1,
        deploys: m.deploys,
        tag: m.record.tag || m.record.handle || m.id
      }))
    };
  }

  // Standing population per tile (PER-TILE CAP): a copy, for the heat
  // map and the tile labels — the same counts the cap enforces.
  function tileCounts() {
    return tileCountArr.slice();
  }

  // ---- selection ring (in-house addition, owner-directed 2026-12-04) ----
  // A gold ring under the tapped miner so the figure on the board and the
  // profile card on screen are recognisably the same miner.
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.17 * S, 0.215 * S, 40),
    new THREE.MeshBasicMaterial({
      color: 0xe8b33d,
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
      depthWrite: false
    })
  );
  ring.rotation.x = -Math.PI / 2;
  ring.visible = false;
  ring.raycast = () => {};
  group.add(ring);

  let selectedId = null;

  function refreshTags() {
    for (const m of miners) {
      if (!m.tag) continue;
      const sel = m.id === selectedId;
      const mine = m.id === mineId;
      m.tag.material.map = sel ? m.tagTexS : mine ? m.tagTexM : m.tagTexN;
      m.tag.renderOrder = sel ? 3 : mine ? 2 : 1;
    }
  }

  function setSelected(id) {
    selectedId = id || null;
    ring.visible = !!(selectedId && byId.get(selectedId));
    refreshTags();
    // Every selection (figure tap, tag tap, leaderboard row, favourite
    // chip — all one mechanism) fires the beacon on the chosen miner.
    if (selectedId) {
      beaconId = selectedId;
      beaconT = 0;
    }
  }

  // ---- selection beacon (in-house addition, owner-directed 2026-12-04)
  // A brief gold light pillar on the selected miner: the unmissable cue
  // that ties a leaderboard/favourite jump to one figure in a crowd.
  // Presentation only; rises on selection, decays over ~2.4s, and
  // follows the miner if he hops.
  const beacon = new THREE.Mesh(
    new THREE.CylinderGeometry(0.16 * S, 0.3 * S, 3.4, 20, 1, true),
    new THREE.MeshBasicMaterial({
      color: 0xffc85e,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false
    })
  );
  beacon.visible = false;
  beacon.raycast = () => {};
  group.add(beacon);
  let beaconId = null;
  let beaconT = 1;

  function updateBeacon(dtSec) {
    if (beaconId === null || beaconT >= 1) {
      beacon.visible = false;
      return;
    }
    const m = byId.get(beaconId);
    if (!m) {
      beacon.visible = false;
      return;
    }
    beaconT = Math.min(1, beaconT + dtSec / 2.4);
    const fade = Math.pow(1 - beaconT, 1.6);
    beacon.visible = fade > 0.01;
    beacon.position.set(
      m.figure.position.x,
      m.figure.position.y + 1.7,
      m.figure.position.z
    );
    beacon.material.opacity = 0.55 * fade * (0.78 + 0.22 * Math.sin(clock * 22));
    const s = 1 + 0.25 * Math.sin(beaconT * Math.PI);
    beacon.scale.set(s, 1, s);
  }

  // ---- plate culling (HUNT-30 B6) ----
  // At fixture scale every plate could show. At 155 miners the plates
  // are ~39 CSS px wide on ~12 px centres and collapse into one
  // illegible mass (the hunt measured 640 overlapping pairs, 132 of
  // 134 plates in at least one overlap). The plate layer now culls
  // itself against the real screen each frame: plates are admitted
  // greedily — marked miners (selected / your-mine) first, then by
  // round weight — and a plate shows only if its screen rect clears
  // every plate already admitted. A culled miner keeps a small dot:
  // presence without pretending to be readable. His figure, ring and
  // beacon are untouched, his figure still taps to select him, and
  // the plate itself returns the moment the view thins out (zoom,
  // pan, a sparser round). Dots are not plates and are not picks.
  let dotTex = null;
  function getDotTex() {
    if (dotTex) return dotTex;
    const cv = document.createElement('canvas');
    cv.width = 64;
    cv.height = 64;
    const g = cv.getContext('2d');
    g.beginPath();
    g.arc(32, 32, 21, 0, Math.PI * 2);
    g.fillStyle = 'rgba(242,234,216,0.85)';
    g.fill();
    g.lineWidth = 5;
    g.strokeStyle = 'rgba(10,8,6,0.55)';
    g.stroke();
    dotTex = new THREE.CanvasTexture(cv);
    dotTex.colorSpace = THREE.SRGBColorSpace;
    return dotTex;
  }

  const tagProj = new THREE.Vector3();

  // Tag presentation driven by the scene each frame: scaleF tracks the
  // camera distance (tags hold a readable screen size across zoom),
  // opacity/visible come from the quality governor (tags fade before
  // facts do). Dormant miners' plates are gone with their figures;
  // the selected tag is always full-opacity, gold and slightly larger.
  function setTagStyle(style) {
    if (!style) return;
    const baseScale = typeof style.scaleF === 'number' ? style.scaleF : 1;
    const baseOpacity = typeof style.opacity === 'number' ? style.opacity : 0.92;
    const layerOn = style.visible !== false;
    const camera = style.camera || null;
    const viewW = style.viewW || 0;
    const viewH = style.viewH || 0;
    const canCull = !!(camera && viewW > 0 && viewH > 0);

    if (canCull && layerOn) {
      const order = [];
      for (const m of miners) {
        if (m.tag && m.state !== 'dormant') order.push(m);
      }
      order.sort((a, b) => {
        const am = (a.id === selectedId || a.id === mineId) ? 0 : 1;
        const bm = (b.id === selectedId || b.id === mineId) ? 0 : 1;
        if (am !== bm) return am - bm;
        if (b.total !== a.total) return b.total - a.total;
        return a.index - b.index;
      });
      const tanV = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
      const admitted = [];
      for (const m of order) {
        m.tag.getWorldPosition(tagProj);
        const dist = tagProj.distanceTo(camera.position);
        tagProj.project(camera);
        if (tagProj.z > 1 || tagProj.z < -1
          || Math.abs(tagProj.x) > 1.15 || Math.abs(tagProj.y) > 1.15) {
          m.tagCull = 'off';
          continue;
        }
        const marked = m.id === selectedId || m.id === mineId;
        const f = baseScale * (marked ? 1.12 : 1);
        const halfWPx = ((1.48 * f * 0.5) / (dist * tanV * camera.aspect)) / 2 * viewW;
        const halfHPx = ((0.32 * f * 0.5) / (dist * tanV)) / 2 * viewH;
        const cx = (tagProj.x + 1) / 2 * viewW;
        const cy = (1 - tagProj.y) / 2 * viewH;
        const rect = {
          l: cx - halfWPx - 3, r: cx + halfWPx + 3,
          t: cy - halfHPx - 3, b: cy + halfHPx + 3
        };
        let hit = false;
        for (const a of admitted) {
          if (rect.l < a.r && rect.r > a.l && rect.t < a.b && rect.b > a.t) {
            hit = true;
            break;
          }
        }
        if (hit) {
          m.tagCull = 'dot';
          const dHw = ((0.16 * 0.5) / (dist * tanV * camera.aspect)) / 2 * viewW;
          const dHh = ((0.16 * 0.5) / (dist * tanV)) / 2 * viewH;
          m.tagRectPx = { cx, cy, hw: dHw, hh: dHh };
        } else {
          m.tagCull = 'plate';
          m.tagRectPx = { cx, cy, hw: halfWPx, hh: halfHPx };
          admitted.push(rect);
        }
      }
    }

    for (const m of miners) {
      if (!m.tag) continue;
      const sel = m.id === selectedId;
      const mine = m.id === mineId;
      const marked = sel || mine;
      const f = baseScale * (marked ? 1.12 : 1);
      if (!layerOn || m.state === 'dormant') {
        m.tag.visible = false;
        if (m.state === 'dormant') {
          m.tagCull = 'dormant';
          m.tagRectPx = null;
        }
        continue;
      }
      if (canCull && m.tagCull === 'off') {
        m.tag.visible = false;
        continue;
      }
      if (canCull && m.tagCull === 'dot') {
        m.tag.visible = true;
        m.tag.material.map = getDotTex();
        m.tag.scale.set(0.16, 0.16, 1);
        m.tag.material.opacity = Math.min(baseOpacity, 0.8);
        continue;
      }
      m.tag.visible = true;
      m.tag.material.map = sel ? m.tagTexS : mine ? m.tagTexM : m.tagTexN;
      m.tag.scale.set(1.48 * f, 0.32 * f, 1);
      m.tag.material.opacity = marked ? 1 : baseOpacity;
    }
  }

  // Screen-space tag pick: a tap on a nameplate selects its miner via
  // the same path as a figure tap. Projects each tag's world centre and
  // tests the tap point against the tag's projected bounds; the nearest
  // matching tag wins.
  const tagV = new THREE.Vector3();

  function pickTag(ndc, camera) {
    const tanV = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
    let best = null;
    let bestDist = Infinity;
    for (const m of miners) {
      if (!m.tag || !m.tag.visible || m.state === 'dormant') continue;
      // A culled plate shows as a dot (HUNT-30 B6) — a dot is not a
      // plate and does not pick; the figure underneath still does.
      if (m.tagCull === 'dot' || m.tagCull === 'off') continue;
      m.tag.getWorldPosition(tagV);
      const dist = tagV.distanceTo(camera.position);
      tagV.project(camera);
      if (tagV.z > 1 || tagV.z < -1) continue;
      const halfW = (m.tag.scale.x * 0.5) / (dist * tanV * camera.aspect);
      const halfH = (m.tag.scale.y * 0.5) / (dist * tanV);
      if (Math.abs(ndc.x - tagV.x) <= halfW && Math.abs(ndc.y - tagV.y) <= halfH) {
        if (dist < bestDist) {
          bestDist = dist;
          best = m.id;
        }
      }
    }
    return best;
  }

  function figurePosition(id) {
    const m = byId.get(id);
    if (!m || m.state === 'dormant') return null;
    return m.figure.position;
  }

  // Verification probe: a standing miner's world position + state, or
  // null while he has not deployed this round.
  function probe(id) {
    const m = byId.get(id);
    if (!m) return null;
    const p = m.figure.position;
    return {
      x: p.x, y: p.y, z: p.z, state: m.state, tile: m.homeTile, slot: m.slot,
      desired: m.desired, deploys: m.deploys, worked: m.worked.length,
      sinceDesired: Math.round((eventNow - m.desiredSince) * 100) / 100,
      sinceMove: m.lastMoveAt === -Infinity ? null : Math.round((eventNow - m.lastMoveAt) * 100) / 100,
      eventNow: Math.round(eventNow * 100) / 100
    };
  }

  function updateRing() {
    if (!selectedId) return;
    const m = byId.get(selectedId);
    if (!m || m.state === 'dormant') {
      ring.visible = false;
      return;
    }
    ring.visible = true;
    ring.position.set(m.figure.position.x, m.figure.position.y + 0.02, m.figure.position.z);
    ring.material.opacity = 0.65 + 0.3 * Math.sin(clock * 3.2);
  }

  // ---- your-mine mark (live feed build, 2026-12-05) ----
  // The viewer's own miner wears TEAL — a different mark from the gold
  // selection ring and the gold favourite star, so the three can never
  // be confused on a crowded board: gold = chosen/favourited, teal =
  // yours. A teal ring under the figure + the teal plate variant.
  const mineRing = new THREE.Mesh(
    new THREE.RingGeometry(0.20 * S, 0.26 * S, 40),
    new THREE.MeshBasicMaterial({
      color: 0x2dd4bf,
      transparent: true,
      opacity: 0.95,
      side: THREE.DoubleSide,
      depthWrite: false
    })
  );
  mineRing.rotation.x = -Math.PI / 2;
  mineRing.visible = false;
  mineRing.raycast = () => {};
  group.add(mineRing);
  let mineId = null;

  function setMine(id) {
    mineId = id || null;
    mineRing.visible = !!(mineId && byId.get(mineId));
    refreshTags();
  }

  function updateMineRing() {
    if (!mineId) return;
    const m = byId.get(mineId);
    if (!m || m.state === 'dormant') {
      mineRing.visible = false;
      return;
    }
    mineRing.visible = true;
    mineRing.position.set(m.figure.position.x, m.figure.position.y + 0.015, m.figure.position.z);
    mineRing.material.opacity = 0.7 + 0.3 * Math.sin(clock * 2.1);
  }

  // World position of a miner's nameplate (verification + UI anchoring).
  function tagPosition(id) {
    const m = byId.get(id);
    if (!m || !m.tag) return null;
    return m.tag.getWorldPosition(new THREE.Vector3());
  }

  // Verification probe (HUNT-30 B6): every miner's plate state as
  // last computed by setTagStyle — plate/dot/off/dormant plus the
  // screen rect (CSS px: centre + half sizes) the plate or dot
  // occupies, so a rig can count real overlaps instead of guessing.
  function tagStates() {
    return miners.map((m) => ({
      id: m.id,
      mode: m.state === 'dormant' ? 'dormant' : (m.tagCull || 'plate'),
      // Which plate variant the figure actually wears right now
      // (HUNT-30 P3's question, answered from the live material).
      variant: !m.tag ? 'none'
        : m.tag.material.map === m.tagTexS ? 'selected'
        : m.tag.material.map === m.tagTexM ? 'mine'
        : m.tag.material.map === m.tagTexN ? 'normal'
        : 'dot',
      rect: m.tagRectPx || null,
      total: m.total
    }));
  }

  return { group, setMiners, onDeploy, onRoundReset, onRoundClose, update, snapshot, setSelected, setMine, figurePosition, probe, updateRing, setTagStyle, pickTag, tagPosition, tagStates, liveryFor: livery, closePhase, closeSettled, lifecycle, queueList, queueState, tileCounts };
}
