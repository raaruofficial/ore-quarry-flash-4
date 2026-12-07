// ---------------------------------------------------------------------
// THE OUTSIDE QUEUE — perimeter markers (owner order 2026-12-06).
//
// Miners in the round's roster who are not standing on a tile yet wait
// OUTSIDE the board in a line that wraps its perimeter — a separate
// queue, visibly distinct from the placed population. The line starts
// on the front edge (nearest the camera) and wraps clockwise around
// the corners; a second lap steps out to the next terrace when the
// first fills. If the roster ever outgrows both laps, the remainder
// collapse into a "+N more" chip in the DOM (main.js), never onto the
// board and never clipped away.
//
// MARKERS: a waiting miner is a small grey PAWN (body + head, no
// pickaxe, no nameplate) standing inside a HOLLOW RING — outline,
// never filled, so a queued miner can never be mistaken for a placed
// one. The first twelve in line wear a NUMBER PLATE (their queue
// position, 1-12). Every marker is tappable: it opens the miner's
// profile, the same as tapping a placed miner — identity is one tap
// away, never invented. Rendering is three instanced draws (rings,
// bodies, heads) plus at most twelve sprites, however long the line
// — the queue costs the frame almost nothing.
//
// GEOMETRY: lap 1 hugs terrace 1 (half 6.0, top y=-0.5) — inside the
// lamp posts at ±6.25, outside the board edge at ±5.82. Lap 2 steps
// to terrace 2 (half 7.1, top y=-1.05). Slot spacing 0.42: lap 1
// holds ~114, lap 2 ~134, ~248 in all — a live roster (~183) fits
// on the two laps with room to spare.
// ---------------------------------------------------------------------

import * as THREE from 'three';

const LAP1_HALF = 6.0;
const LAP1_Y = -0.5;
const LAP2_HALF = 7.1;
const LAP2_Y = -1.05;
const SPACING = 0.42;
const MAX_NUMBERS = 12; // queue positions 1..12 wear a number plate
const RING_INNER = 0.13;
const RING_OUTER = 0.20;

function lapLength(half) {
  // Four sides of `floor(2*half / SPACING)` slots each — the same
  // count lapPoint walks, so slot indices never wrap onto a
  // duplicate position.
  return 4 * Math.floor((2 * half) / SPACING);
}

// Point `k` steps along one rectangular lap (front edge first, then
// clockwise as seen from above: front -> right -> back -> left).
function lapPoint(half, y, k) {
  const side = Math.floor((2 * half) / SPACING);
  const per = side * 4;
  const i = ((k % per) + per) % per;
  const s = i % side;
  const f = (s + 0.5) / side; // centre of the slot, not its edge
  const edge = Math.floor(i / side);
  if (edge === 0) return { x: -half + 2 * half * f, y, z: half };
  if (edge === 1) return { x: half, y, z: half - 2 * half * f };
  if (edge === 2) return { x: half - 2 * half * f, y, z: -half };
  return { x: -half, y, z: -half + 2 * half * f };
}

const LAP1_COUNT = lapLength(LAP1_HALF);
const LAP2_COUNT = lapLength(LAP2_HALF);
const TOTAL_SLOTS = LAP1_COUNT + LAP2_COUNT;

export function queueSlotPos(slot) {
  if (slot < LAP1_COUNT) return lapPoint(LAP1_HALF, LAP1_Y, slot);
  return lapPoint(LAP2_HALF, LAP2_Y, slot - LAP1_COUNT);
}

export function queueSlotCount() {
  return TOTAL_SLOTS;
}

function numberTexture(n) {
  const cv = document.createElement('canvas');
  cv.width = 128;
  cv.height = 128;
  const g = cv.getContext('2d');
  g.beginPath();
  g.arc(64, 64, 56, 0, Math.PI * 2);
  g.fillStyle = 'rgba(10,8,6,0.82)';
  g.fill();
  g.lineWidth = 6;
  g.strokeStyle = 'rgba(232,179,61,0.95)';
  g.stroke();
  g.fillStyle = '#ffd76a';
  g.font = '800 64px ui-rounded, "Avenir Next", system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(String(n), 64, 68);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createQueue() {
  const group = new THREE.Group();
  group.name = 'outside-queue';

  const maxN = TOTAL_SLOTS;
  const dummy = new THREE.Object3D();

  const ringMat = new THREE.MeshBasicMaterial({
    color: 0xe8d9bd,
    transparent: true,
    opacity: 0.85,
    side: THREE.DoubleSide,
    depthWrite: false
  });
  const ringGeo = new THREE.RingGeometry(RING_INNER, RING_OUTER, 24);
  ringGeo.rotateX(-Math.PI / 2); // lay flat: instance matrices are world positions
  const rings = new THREE.InstancedMesh(ringGeo, ringMat, maxN);
  rings.count = 0;
  rings.frustumCulled = false;
  rings.raycast = () => {};
  group.add(rings);

  // The pawn: a waiting miner, abstracted — body + head, greyed, no
  // pickaxe, no plate. Two instanced draws for the whole line.
  const pawnMat = new THREE.MeshStandardMaterial({
    color: 0x6b6258, roughness: 1, metalness: 0
  });
  const bodies = new THREE.InstancedMesh(
    new THREE.BoxGeometry(0.16, 0.30, 0.11), pawnMat, maxN);
  bodies.count = 0;
  bodies.frustumCulled = false;
  group.add(bodies);

  const headMat = new THREE.MeshStandardMaterial({
    color: 0x8a7a68, roughness: 1, metalness: 0
  });
  const heads = new THREE.InstancedMesh(
    new THREE.BoxGeometry(0.11, 0.11, 0.11), headMat, maxN);
  heads.count = 0;
  heads.frustumCulled = false;
  group.add(heads);

  // Number plates for the first twelve in line (positions 1-12).
  const numbers = [];
  for (let n = 1; n <= MAX_NUMBERS; n++) {
    const spr = new THREE.Sprite(new THREE.SpriteMaterial({
      map: numberTexture(n), transparent: true, depthWrite: false, opacity: 0.95
    }));
    spr.scale.set(0.30, 0.30, 1);
    spr.visible = false;
    spr.raycast = () => {};
    group.add(spr);
    numbers.push(spr);
  }

  // The ids currently shown, in slot order (slot i holds shownIds[i])
  // — the screen-space tap in scene.js reads the line's order from
  // miners.queueList(), and this is the count the state probe reports.
  let shownIds = [];
  let overflow = 0;

  function update(list) {
    const n = Math.min(list.length, maxN);
    overflow = Math.max(0, list.length - maxN);
    shownIds = list.slice(0, n).map((m) => m.id);
    rings.count = n;
    bodies.count = n;
    heads.count = n;
    for (let i = 0; i < n; i++) {
      const p = queueSlotPos(i);
      const face = Math.atan2(-p.x, -p.z); // face the board
      dummy.position.set(p.x, p.y + 0.02, p.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      rings.setMatrixAt(i, dummy.matrix);
      dummy.position.set(p.x, p.y + 0.17, p.z);
      dummy.rotation.set(0, face, 0);
      dummy.updateMatrix();
      bodies.setMatrixAt(i, dummy.matrix);
      dummy.position.set(p.x, p.y + 0.38, p.z);
      dummy.updateMatrix();
      heads.setMatrixAt(i, dummy.matrix);
    }
    rings.instanceMatrix.needsUpdate = true;
    bodies.instanceMatrix.needsUpdate = true;
    heads.instanceMatrix.needsUpdate = true;
    for (let k = 0; k < MAX_NUMBERS; k++) {
      const spr = numbers[k];
      if (k < n) {
        const p = queueSlotPos(k);
        spr.position.set(p.x, p.y + 0.62, p.z);
        spr.visible = true;
      } else {
        spr.visible = false;
      }
    }
    return { shown: n, overflow };
  }

  function state() {
    return { shown: shownIds.length, overflow, slots: TOTAL_SLOTS };
  }

  return { group, update, state, slotCount: TOTAL_SLOTS };
}
