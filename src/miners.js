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

export function createMiners(deps) {
  const { tileCenter, tileTopY, tileSize: S, rimPoint } = deps;

  const group = new THREE.Group();
  const miners = [];
  const byId = new Map();
  const overflowCounts = new Map();
  let clock = 0;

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

  // INTEGRITY (visual overhaul, owner-directed 2026-12-04): the SOL
  // stack occupies the tile's (-0.52,-0.52) corner, footprint
  // [-0.83,-0.21] on both axes. Four lattice slots fall inside it —
  // miners assigned there stood INSIDE the stack blocks. Those four
  // slots move to the stack-free side of the tile. The slot COUNT (25)
  // and the centre-out assignment order are unchanged; which TILE a
  // miner works and which slot index he is dealt are the placement
  // law, and neither changes — only the four poisoned positions move.
  const slotOffsets = rawSlotOffsets.filter((o) => !(o.x < -0.04 && o.z < -0.04));
  slotOffsets.push(
    { x: 0.88, z: 0.88 },
    { x: 0.88, z: 0 },
    { x: 0, z: 0.88 },
    { x: 0.88, z: -0.88 }
  );

  // The walk surface under a point (mirrors scene.js's pit levels):
  // tiles, then terrace 1 (the rim stands on it), then terrace 2.
  const tileEdge = Math.abs(tileCenter(24).x) + S / 2; // 5.82
  function surfaceYAt(x, z) {
    const half = Math.max(Math.abs(x), Math.abs(z));
    if (half <= tileEdge) return tileTopY;
    if (half <= 6.52) return -0.5;
    return -1.05;
  }

  // The stack footprint of a tile (scene.js: anchor -0.52, block 0.62).
  function stackBox(tile) {
    const c = tileCenter(tile);
    return { x0: c.x - 0.83, x1: c.x - 0.21, z0: c.z - 0.83, z1: c.z - 0.21 };
  }

  // If the straight walk from->to would cut through a stack's blocks,
  // bow the path around it: a waypoint pushed off the segment, on the
  // side away from the stack centre. Only tiles with a homed miner
  // (hence a standing stack) are tested, and only true crossings of
  // the block footprint reroute — the common path is untouched.
  function walkMidpoint(from, to, selfId) {
    const occupied = new Set();
    for (const m of miners) {
      if (m.id !== selfId && m.homeTile !== null) occupied.add(m.homeTile);
    }
    for (const tile of occupied) {
      const b = stackBox(tile);
      const cx = (b.x0 + b.x1) / 2;
      const cz = (b.z0 + b.z1) / 2;
      // segment vs AABB (slab test, XZ plane)
      const dx = to.x - from.x;
      const dz = to.z - from.z;
      let t0 = 0;
      let t1 = 1;
      let hit = true;
      for (const [p, d, lo, hi] of [[from.x, dx, b.x0, b.x1], [from.z, dz, b.z0, b.z1]]) {
        if (Math.abs(d) < 1e-9) {
          if (p < lo || p > hi) { hit = false; break; }
        } else {
          let ta = (lo - p) / d;
          let tb = (hi - p) / d;
          if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; }
          t0 = Math.max(t0, ta);
          t1 = Math.min(t1, tb);
          if (t0 > t1) { hit = false; break; }
        }
      }
      if (!hit || t0 <= 0 || t0 >= 1) continue;
      // closest point on the segment to the stack centre
      const len2 = dx * dx + dz * dz;
      const tc = len2 > 0 ? Math.max(0, Math.min(1, ((cx - from.x) * dx + (cz - from.z) * dz) / len2)) : 0;
      const px = from.x + dx * tc;
      const pz = from.z + dz * tc;
      let nx = px - cx;
      let nz = pz - cz;
      const nl = Math.hypot(nx, nz);
      if (nl < 1e-6) {
        // segment passes through the centre: bow along the perpendicular
        const il = 1 / Math.sqrt(len2 || 1);
        nx = -dz * il;
        nz = dx * il;
      } else {
        nx /= nl;
        nz /= nl;
      }
      const push = (nl < 1e-6 ? 0 : nl) + 0.62;
      return { x: cx + nx * push, z: cz + nz * push };
    }
    return null;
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
  // The tag is a child of the figure, so it walks, bobs and stands with
  // him. Two canvas textures per miner (normal / selected-gold) are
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

  function buildFigure(record, index, count) {
    const { torso, helmet, phase } = livery(record);
    const figure = new THREE.Group();
    figure.visible = true;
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
    // Height-staggered by roster index (4 levels): in the rim queue and
    // in dense formations, neighbours' plates sit at different heights
    // instead of colliding into one unreadable band.
    tag.position.set(0, 1.14 + (index % 4) * 0.15, 0);
    tag.scale.set(1.48, 0.32, 1);
    tag.renderOrder = 1;
    tag.userData.minerId = record.id;
    // Picking is handled screen-space by pickTag() (deterministic for
    // billboards); the sprite itself stays out of the figure raycast.
    tag.raycast = () => {};
    figure.add(tag);

    const rp = rimPoint(index, count);
    figure.position.set(rp.x, rp.y, rp.z);
    figure.rotation.y = Math.atan2(-rp.x, -rp.z);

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
      homeTile: null,
      slot: -1,
      overflow: null,
      state: 'rim',
      walk: null,
      rimPos: new THREE.Vector3(rp.x, rp.y, rp.z)
    };
  }

  function slotWorld(tile, slot, overflow) {
    const c = tileCenter(tile);
    const off = slotOffsets[slot] || { x: 0, z: 0 };
    let x = c.x + off.x;
    let z = c.z + off.z;
    if (overflow) {
      x += Math.cos(overflow.angle) * overflow.radius;
      z += Math.sin(overflow.angle) * overflow.radius;
    }
    return new THREE.Vector3(x, tileTopY, z);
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
      overflow: { angle: index * 2.399963, radius: 0.05 * S }
    };
  }

  function setMiners(records) {
    for (const m of miners) group.remove(m.figure);
    miners.length = 0;
    byId.clear();
    overflowCounts.clear();

    records.forEach((record, index) => {
      const m = buildFigure(record, index, records.length);
      miners.push(m);
      byId.set(m.id, m);
      group.add(m.figure);
    });
  }

  function onDeploy(minerId, tile) {
    const m = byId.get(minerId);
    if (!m) return;
    if (m.homeTile === tile) return;

    m.homeTile = null;
    m.slot = -1;
    m.overflow = null;

    const assigned = assignSlot(tile);
    m.slot = assigned.slot;
    m.overflow = assigned.overflow;
    m.homeTile = tile;

    const target = slotWorld(tile, m.slot, m.overflow);
    const from = m.figure.position.clone();
    // INTEGRITY: if the straight line would cut through a standing
    // stack, bow the walk around it (see walkMidpoint).
    const midRaw = walkMidpoint(from, target, m.id);
    const mid = midRaw ? new THREE.Vector3(midRaw.x, target.y, midRaw.z) : null;
    let distance = from.distanceTo(target);
    let midT = 0;
    if (mid) {
      const d1 = Math.hypot(mid.x - from.x, mid.z - from.z);
      const d2 = Math.hypot(target.x - mid.x, target.z - mid.z);
      distance = d1 + d2;
      midT = distance > 0 ? d1 / distance : 0;
    }
    const duration = Math.max(0.3, Math.min(2.2, distance / (1.6 * S)));

    m.state = 'walk';
    m.walk = { from, mid, midT, to: target, t: 0, dur: duration };
    m.pivot.rotation.x = 0;
  }

  function onRoundReset() {
    overflowCounts.clear();
    const count = miners.length;

    for (let i = 0; i < count; i++) {
      const m = miners[i];
      m.homeTile = null;
      m.slot = -1;
      m.overflow = null;
      m.state = 'rim';
      m.walk = null;
      m.pivot.rotation.x = 0;

      const rp = rimPoint(m.index, count);
      m.rimPos.set(rp.x, rp.y, rp.z);
      m.figure.position.set(rp.x, rp.y, rp.z);
      m.figure.rotation.y = Math.atan2(-rp.x, -rp.z);
    }
  }

  function update(dtSec) {
    clock += dtSec;
    const time = clock;

    for (const m of miners) {
      if (m.state === 'walk' && m.walk) {
        const w = m.walk;
        w.t += dtSec;
        let progress = w.dur > 0 ? w.t / w.dur : 1;

        if (progress >= 1) {
          m.figure.position.copy(w.to);
          m.figure.rotation.y = Math.atan2(-m.figure.position.x, -m.figure.position.z);
          m.state = 'work';
          m.walk = null;
        } else {
          if (w.mid && progress < w.midT) {
            m.figure.position.lerpVectors(w.from, w.mid, progress / w.midT);
          } else if (w.mid) {
            m.figure.position.lerpVectors(w.mid, w.to, (progress - w.midT) / (1 - w.midT));
          } else {
            m.figure.position.lerpVectors(w.from, w.to, progress);
          }
          // INTEGRITY (owner's clipped-workers report, 2026-12-04):
          // the old bob swung NEGATIVE (feet through the tile) and the
          // height was a straight lerp from the rim (-0.5) to the tile
          // (0), so a walker sank up to ~0.44 into the tile edge while
          // crossing onto the board. Now the bob only rises, and the
          // height never drops below the surface under his feet.
          const bob = Math.abs(Math.sin(progress * Math.PI * 6)) * 0.012 * S;
          const lerpY = w.from.y + (w.to.y - w.from.y) * progress;
          m.figure.position.y = Math.max(
            lerpY,
            surfaceYAt(m.figure.position.x, m.figure.position.z)
          ) + bob;

          const dx = w.to.x - w.from.x;
          const dz = w.to.z - w.from.z;
          const targetAngle = Math.atan2(dx, dz);
          m.figure.rotation.y = lerpAngle(
            m.figure.rotation.y,
            targetAngle,
            Math.min(1, dtSec * 12)
          );
          m.pivot.rotation.x = 0;
          continue;
        }
      }

      if (m.state === 'work' && m.homeTile !== null) {
        const s = Math.sin(time * 2.4 + m.phase);
        m.pivot.rotation.x = -0.5 + s * 0.45;
        m.figure.position.y = tileTopY + Math.max(0, s) * 0.006 * S;
      } else if (m.state === 'rim') {
        m.pivot.rotation.x = 0;
        // INTEGRITY: the rim idle bob also swung negative (feet through
        // the terrace) — clamped to rise-only, like the work bob.
        m.figure.position.y = m.rimPos.y + Math.max(0, Math.sin(time * 2 + m.phase)) * 0.006 * S;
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
  // follows the miner if he walks.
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
  // facts do). The rim queue reads smaller/dimmer than deployed miners
  // so 24 plates stay a population, not soup; the selected tag is
  // always full-opacity, gold and slightly larger.
  function setTagStyle(style) {
    if (!style) return;
    const baseScale = typeof style.scaleF === 'number' ? style.scaleF : 1;
    const baseOpacity = typeof style.opacity === 'number' ? style.opacity : 0.92;
    for (const m of miners) {
      if (!m.tag) continue;
      m.tag.visible = style.visible !== false;
      const marked = m.id === selectedId || m.id === mineId;
      const rim = m.state === 'rim';
      const f = baseScale * (marked ? 1.12 : 1) * (rim ? 0.72 : 1);
      m.tag.scale.set(1.48 * f, 0.32 * f, 1);
      m.tag.material.opacity = marked ? 1 : baseOpacity * (rim ? 0.8 : 1);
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
      if (!m.tag || !m.tag.visible) continue;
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
    return m ? m.figure.position : null;
  }

  function updateRing() {
    if (!selectedId) return;
    const m = byId.get(selectedId);
    if (!m) {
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
    if (!m) {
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

  return { group, setMiners, onDeploy, onRoundReset, update, snapshot, setSelected, setMine, figurePosition, updateRing, setTagStyle, pickTag, tagPosition, liveryFor: livery };
}