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

export function createMiners(deps) {
  const { tileCenter, tileTopY, tileSize: S } = deps;

  const group = new THREE.Group();
  const miners = [];
  const byId = new Map();
  const overflowCounts = new Map();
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
      // animation clocks (seconds, render clock)
      spawnT: 1,           // pop-in progress (1 = settled)
      pulseT: Infinity,    // time since his last deploy pulse
      cheerT: 0            // celebration time remaining (winning tile)
    };
  }

  function setMiners(records) {
    for (const m of miners) group.remove(m.figure);
    miners.length = 0;
    byId.clear();
    overflowCounts.clear();
    hopsLive = 0;

    records.forEach((record, index) => {
      const m = buildFigure(record, index);
      miners.push(m);
      byId.set(m.id, m);
      group.add(m.figure);
    });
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

  function placeOn(m, tile) {
    const assigned = assignSlot(tile);
    m.slot = assigned.slot;
    m.overflow = assigned.overflow;
    m.homeTile = tile;
    return slotWorld(tile, m.slot, m.overflow);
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

    if (m.state === 'dormant') {
      // First deploy of the round: he pops in standing on this tile —
      // a tile he works, by construction. No queue, no walk.
      const pos = placeOn(m, tile);
      m.figure.position.copy(pos);
      m.figure.rotation.y = Math.atan2(-pos.x, -pos.z);
      m.figure.visible = true;
      m.state = 'stand';
      m.spawnT = 0;
      m.desired = tile;
      m.desiredSince = eventNow;
      m.lastMoveAt = eventNow;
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
    const to = placeOn(m, m.desired);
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
    hopsLive = 0;
    hopTokens = HOP_MAX_LIVE;
    eventNow = 0;
    lastEventNow = 0;
    roundClosed = false;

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
  function onRoundClose(winningTile) {
    roundClosed = true;
    for (const m of miners) {
      if (m.state !== 'dormant' && m.homeTile === winningTile) {
        m.cheerT = 2.6;
      }
    }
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

    // Start due hops, longest-waiting first (desiredSince ascending),
    // within the board-wide budget.
    if (hopTokens >= 1 && hopsLive < HOP_MAX_LIVE) {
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
        m.spawnT = Math.min(1, m.spawnT + effDt / 0.38);
        const e = 1 - Math.pow(1 - m.spawnT, 3);
        m.figure.scale.setScalar(0.55 + 0.45 * e);
        y += (1 - e) * 0.3;
      } else if (m.figure.scale.x !== 1) {
        m.figure.scale.setScalar(1);
      }

      m.figure.position.y = y;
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

  // Tag presentation driven by the scene each frame: scaleF tracks the
  // camera distance (tags hold a readable screen size across zoom),
  // opacity/visible come from the quality governor (tags fade before
  // facts do). Dormant miners' plates are gone with their figures;
  // the selected tag is always full-opacity, gold and slightly larger.
  function setTagStyle(style) {
    if (!style) return;
    const baseScale = typeof style.scaleF === 'number' ? style.scaleF : 1;
    const baseOpacity = typeof style.opacity === 'number' ? style.opacity : 0.92;
    for (const m of miners) {
      if (!m.tag) continue;
      m.tag.visible = style.visible !== false && m.state !== 'dormant';
      const marked = m.id === selectedId || m.id === mineId;
      const f = baseScale * (marked ? 1.12 : 1);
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

  return { group, setMiners, onDeploy, onRoundReset, onRoundClose, update, snapshot, setSelected, setMine, figurePosition, probe, updateRing, setTagStyle, pickTag, tagPosition, liveryFor: livery };
}
