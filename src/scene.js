import * as THREE from 'three';
import { createParticles } from './particles.js';
import { createMiners } from './miners.js';
import { mulberry32 } from './feed.js';

const TILE = 2.2;
const GAP = 0.16;
const PITCH = TILE + GAP; // 2.36
const SPAN = 5 * TILE + 4 * GAP; // 11.64

const BLOCK_H = 0.30;
const BLOCK_STEP = 0.31;
const BLOCK_MIN_SCALE = 0.15;
const MAX_BLOCKS = 26;
const LAMPORTS_PER_BLOCK = 7500000;

const STACK_OFFSET = -0.52;

const AZ_BASE = (45 * Math.PI) / 180;
const EL_BASE = (41 * Math.PI) / 180;

const BASE_STACK_COLOR = 0xcc7a10;
const BASE_EMISSIVE = 0xffb020;
const BASE_EMISSIVE_INTENSITY = 1.6;
const ASH_COLOR = 0x6e625a;

// HAUNT Light's thermal ramp (ore-intel/light, haunt-light.html HEAT_STOPS):
// cold navy -> blue -> green -> amber -> red hot. Mirrored verbatim so the
// Quarry's tile heat speaks HAUNT's language.
const HEAT_STOPS = [
  new THREE.Color(0x0a1020),
  new THREE.Color(0x1e40af),
  new THREE.Color(0x10b981),
  new THREE.Color(0xf59e0b),
  new THREE.Color(0xef4444)
];

const CAMERA_TARGET = new THREE.Vector3(-1.13, 0, -1.13);
const FIT_HALF = (SPAN + 4.6) / 2;
const FIT_TOP = 0;
const FIT_BOTTOM = -2.15;

const GOLD_BURST = {
  count: 130,
  color: 0xffc63f,
  speed: 3.2,
  up: 6.5,
  spread: 2.4,
  life: 1.15,
  size: 0.30,
  gravity: 6.0
};

const GEYSER_BURST = {
  count: 90,
  color: 0xffe9b0,
  speed: 2.2,
  up: 9.5,
  spread: 1.1,
  life: 1.5,
  size: 0.34,
  gravity: 5.5
};

function tileCenter(tile) {
  const row = Math.floor(tile / 5);
  const col = tile % 5;
  return {
    x: (col - 2) * PITCH,
    z: (row - 2) * PITCH
  };
}

function rimPoint(i, n) {
  const x = n <= 1 ? 0 : -SPAN * 0.46 + (SPAN * 0.92) * (i / (n - 1));
  return { x, y: -0.5, z: -(SPAN / 2 + 0.72) };
}

export function createScene(canvas) {
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: 'high-performance'
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0b0705);
  scene.fog = new THREE.FogExp2(0x0b0705, 0.007);

  const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 500);

  // ---------------- lights ----------------
  scene.add(new THREE.HemisphereLight(0xffd9a0, 0x3a2415, 0.85));

  const sun = new THREE.DirectionalLight(0xffca7a, 1.35);
  sun.position.set(8, 14, 6);
  scene.add(sun);

  scene.add(new THREE.AmbientLight(0xffe0b8, 0.22));

  // ---------------- terraces ----------------
  const terraces = [
    { top: -0.5, size: SPAN + 1.4, color: 0x715030 },
    { top: -1.05, size: SPAN + 3.0, color: 0x624325 },
    { top: -1.6, size: SPAN + 4.6, color: 0x51371f }
  ];

  for (let i = 0; i < terraces.length; i++) {
    const spec = terraces[i];
    const geo = new THREE.BoxGeometry(spec.size, 0.55, spec.size);
    const mat = new THREE.MeshStandardMaterial({
      color: spec.color,
      roughness: 0.98,
      metalness: 0.0
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(0, spec.top - 0.275, 0);
    scene.add(mesh);
  }

  // ---------------- tiles ----------------
  const tileGeo = new THREE.BoxGeometry(TILE, 0.5, TILE);
  const tileSurfaces = [];
  for (let tile = 0; tile < 25; tile++) {
    const rand = mulberry32(tile * 31 + 7);
    const mat = new THREE.MeshStandardMaterial({
      color: 0x8a6240,
      roughness: 0.95,
      metalness: 0.0
    });
    mat.color.offsetHSL(0, 0, (rand() - 0.5) * 0.05);
    const mesh = new THREE.Mesh(tileGeo, mat);
    const c = tileCenter(tile);
    mesh.position.set(c.x, -0.25, c.z);
    scene.add(mesh);
    tileSurfaces.push({
      material: mat,
      baseColor: mat.color.clone(),
      flash: 0,
      shown: 0
    });
  }

  // ---------------- light stacks ----------------
  const blockGeo = new THREE.BoxGeometry(0.62, BLOCK_H, 0.62);
  const stacks = [];

  for (let tile = 0; tile < 25; tile++) {
    const c = tileCenter(tile);
    const material = new THREE.MeshStandardMaterial({
      color: BASE_STACK_COLOR,
      emissive: BASE_EMISSIVE,
      emissiveIntensity: BASE_EMISSIVE_INTENSITY,
      roughness: 0.4,
      metalness: 0.0
    });

    const group = new THREE.Group();
    group.position.set(c.x + STACK_OFFSET, 0, c.z + STACK_OFFSET);

    const blocks = [];
    for (let k = 0; k < MAX_BLOCKS; k++) {
      const block = new THREE.Mesh(blockGeo, material);
      block.position.y = k * BLOCK_STEP + BLOCK_H / 2;
      block.visible = false;
      group.add(block);
      blocks.push(block);
    }

    scene.add(group);

    stacks.push({
      tile,
      group,
      material,
      blocks,
      baseColor: new THREE.Color(BASE_STACK_COLOR),
      lamports: 0,
      target: 0,
      displayed: 0,
      vel: 0,
      settle: null
    });
  }

  const ashColor = new THREE.Color(ASH_COLOR);

  // ---------------- shockwave ring ----------------
  const ringGeo = new THREE.RingGeometry(0.4, 0.55, 64);
  const ringMat = new THREE.MeshBasicMaterial({
    color: 0xffe9b0,
    transparent: true,
    side: THREE.DoubleSide,
    opacity: 0,
    depthWrite: false
  });
  const shockwave = new THREE.Mesh(ringGeo, ringMat);
  shockwave.rotation.x = -Math.PI / 2;
  shockwave.position.set(0, 0.02, 0);
  shockwave.visible = false;
  scene.add(shockwave);

  const RING_OUTER = 0.55;
  const RING_MAX_SCALE = (SPAN * 0.75) / RING_OUTER;

  let shock = null;

  // ---------------- timers (render-loop integrated) ----------------
  const timers = [];

  function schedule(delaySec, fn) {
    timers.push({ t: delaySec, fn });
  }

  function updateTimers(dt) {
    for (let i = timers.length - 1; i >= 0; i--) {
      const timer = timers[i];
      timer.t -= dt;
      if (timer.t <= 0) {
        timers.splice(i, 1);
        timer.fn();
      }
    }
  }

  function clearTimers() {
    timers.length = 0;
  }

  // ---------------- particles + miners ----------------
  const fx = createParticles(scene);

  const miners = createMiners({
    tileCenter,
    tileTopY: 0,
    tileSize: TILE,
    rimPoint
  });
  scene.add(miners.group);

  // ---------------- camera framing ----------------
  const fitCorners = [];
  for (let sx = -1; sx <= 1; sx += 2) {
    for (let syi = 0; syi < 2; syi++) {
      const y = syi === 0 ? FIT_BOTTOM : FIT_TOP;
      for (let sz = -1; sz <= 1; sz += 2) {
        fitCorners.push(new THREE.Vector3(sx * FIT_HALF, y, sz * FIT_HALF));
      }
    }
  }

  const projected = new THREE.Vector3();
  let baseDistance = 20;

  function direction(azimuth, elevation) {
    const ce = Math.cos(elevation);
    return {
      x: Math.sin(azimuth) * ce,
      y: Math.sin(elevation),
      z: Math.cos(azimuth) * ce
    };
  }

  const baseDir = direction(AZ_BASE, EL_BASE);

  // In-house camera fix (owner-directed, 2026-12-04): fit per Amendment 2 of
  // brief5c — measure the pit box's projected extent at a trial distance and
  // scale so the board OVERFLOWS the portrait frame (~112% of frame width)
  // like the owner's reference photo, instead of fitting inside it.
  const TRIAL_DISTANCE = 24;

  function fitCamera() {
    camera.position.set(
      CAMERA_TARGET.x + baseDir.x * TRIAL_DISTANCE,
      CAMERA_TARGET.y + baseDir.y * TRIAL_DISTANCE,
      CAMERA_TARGET.z + baseDir.z * TRIAL_DISTANCE
    );
    camera.lookAt(CAMERA_TARGET);
    camera.updateMatrixWorld(true);

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < fitCorners.length; i++) {
      projected.copy(fitCorners[i]).project(camera);
      if (projected.x < minX) minX = projected.x;
      if (projected.x > maxX) maxX = projected.x;
      if (projected.y < minY) minY = projected.y;
      if (projected.y > maxY) maxY = projected.y;
    }
    const ndcW = maxX - minX;
    const ndcH = maxY - minY;
    baseDistance = camera.aspect < 1
      ? TRIAL_DISTANCE * (ndcW / 2.24)
      : TRIAL_DISTANCE * (ndcH / 1.92);
  }

  function updateCamera(elapsed) {
    const azOffset = (1.5 * Math.PI / 180) * Math.sin((elapsed * Math.PI * 2) / 90);
    const distanceScale = 1 + 0.015 * Math.sin((elapsed * Math.PI * 2) / 120 + 1.3);

    const az = AZ_BASE + azOffset;
    const ce = Math.cos(EL_BASE);
    const dx = Math.sin(az) * ce;
    const dy = Math.sin(EL_BASE);
    const dz = Math.cos(az) * ce;
    const dist = baseDistance * distanceScale;

    camera.position.set(
      CAMERA_TARGET.x + dx * dist,
      CAMERA_TARGET.y + dy * dist,
      CAMERA_TARGET.z + dz * dist
    );
    camera.lookAt(CAMERA_TARGET);
  }

  // ---------------- stack simulation ----------------
  function applyBlockVisual(stack) {
    const d = stack.displayed;

    for (let k = 0; k < MAX_BLOCKS; k++) {
      const block = stack.blocks[k];
      const grow = Math.min(1, d - k);

      if (grow <= 0.004) {
        if (block.visible) block.visible = false;
        continue;
      }

      const sy = Math.max(BLOCK_MIN_SCALE, grow);
      block.visible = true;
      block.scale.set(1, sy, 1);
      block.position.y = k * BLOCK_STEP + (BLOCK_H / 2) * sy;
    }
  }

  function updateSettlement(stack, dt) {
    const st = stack.settle;
    if (!st) return;

    st.t += dt;
    const p = Math.min(1, st.t / st.dur);

    if (st.mode === 'win') {
      let k;
      if (p <= 0.15) {
        k = p / 0.15;
      } else {
        const fall = 1 - (p - 0.15) / 0.85;
        k = fall * fall;
      }
      stack.material.color.copy(stack.baseColor);
      stack.material.emissiveIntensity =
        BASE_EMISSIVE_INTENSITY + (3.2 - BASE_EMISSIVE_INTENSITY) * k;

      if (p >= 1) {
        stack.material.emissiveIntensity = BASE_EMISSIVE_INTENSITY;
        stack.settle = null;
      }
    } else {
      const e = 1 - Math.pow(1 - p, 3);
      stack.material.color.copy(stack.baseColor).lerp(ashColor, e);
      stack.material.emissiveIntensity =
        BASE_EMISSIVE_INTENSITY + (0.12 - BASE_EMISSIVE_INTENSITY) * e;

      if (p >= 1) {
        stack.material.emissiveIntensity = 0.12;
        stack.settle = null;
      }
    }
  }

  function updateStacks(dt) {
    const sub = 2;
    const h = dt / sub;

    for (let i = 0; i < stacks.length; i++) {
      const stack = stacks[i];

      for (let s = 0; s < sub; s++) {
        const accel = (stack.target - stack.displayed) * 90 - stack.vel * 14;
        stack.vel += accel * h;
        stack.displayed += stack.vel * h;
      }

      if (stack.displayed < 0) {
        stack.displayed = 0;
        if (stack.vel < 0) stack.vel = 0;
      }
      if (stack.displayed > MAX_BLOCKS) {
        stack.displayed = MAX_BLOCKS;
        if (stack.vel > 0) stack.vel = 0;
      }

      applyBlockVisual(stack);
      updateSettlement(stack, dt);
    }
  }

  function updateShockwave(dt) {
    if (!shock) return;

    shock.t += dt;
    const p = Math.min(1, shock.t / shock.dur);
    const eased = 1 - Math.pow(1 - p, 2);

    shockwave.scale.setScalar(1 + (RING_MAX_SCALE - 1) * eased);
    shockwave.material.opacity = Math.max(0, 1 - p);

    if (p >= 1) {
      shock = null;
      shockwave.visible = false;
      shockwave.material.opacity = 0;
    }
  }

  // ---------------- tile heat (HAUNT language) ----------------
  // In-house addition (owner-directed, 2026-12-04): the tiles carry a heat
  // map in HAUNT Light's language — per-tile deployed SOL normalised by the
  // round's hottest tile (HAUNT's tileSol / max), coloured on HAUNT's
  // thermal ramp, with HAUNT's deploy flash (set to 1 on a deploy, decaying
  // at 2.2/s), a gentle breath on the glow, losers dimmed at reveal, and
  // the winning tile pulsing gold on HAUNT's winner rhythm (sin(t / 0.18)).
  // Presentation only: heat reads the scene's own per-tile lamports (the
  // stacks' counters); the fold, placement and choreography are untouched.
  const heatState = { settled: false, winner: -1, t: 0 };
  const heatColor = new THREE.Color();

  function heatRamp(heat, out) {
    const h = Math.max(0, Math.min(1, heat));
    const f = h * (HEAT_STOPS.length - 1);
    const ii = Math.min(HEAT_STOPS.length - 2, Math.floor(f));
    out.copy(HEAT_STOPS[ii]).lerp(HEAT_STOPS[ii + 1], f - ii);
    return out;
  }

  function updateHeat(dt, elapsed) {
    let maxLamports = 0;
    for (let i = 0; i < stacks.length; i++) {
      if (stacks[i].lamports > maxLamports) maxLamports = stacks[i].lamports;
    }

    if (heatState.settled) heatState.t += dt;
    const loseDim = heatState.settled
      ? Math.max(0.08, 1 - heatState.t / 0.8)
      : 1;
    const winPulse = 0.6 + 0.4 * Math.sin(elapsed / 0.18);

    for (let i = 0; i < tileSurfaces.length; i++) {
      const surf = tileSurfaces[i];
      const target = maxLamports > 0 ? stacks[i].lamports / maxLamports : 0;
      const blend = 1 - Math.exp(-6 * dt);
      surf.shown += (target - surf.shown) * blend;
      if (surf.flash > 0) surf.flash = Math.max(0, surf.flash - dt * 2.2);

      heatRamp(surf.shown, heatColor);
      const breath = 0.88 + 0.12 * Math.sin((elapsed * Math.PI * 2) / 3.4 + i * 0.7);

      let tint = 0.38 * surf.shown;
      let intensity = surf.shown * 0.85 * breath + surf.flash * 0.9;
      surf.material.emissive.copy(heatColor);

      if (heatState.settled) {
        if (i === heatState.winner) {
          tint = 0.38;
          intensity = 0.7 + 1.3 * winPulse + surf.flash * 0.5;
          surf.material.emissive.setHex(0xffb020);
        } else {
          tint *= loseDim;
          intensity *= loseDim;
        }
      }

      surf.material.color.copy(surf.baseColor).lerp(heatColor, tint);
      surf.material.emissiveIntensity = intensity;
    }
  }

  // ---------------- event handling ----------------
  function resetPit() {
    fx.clear();
    clearTimers();

    shock = null;
    shockwave.visible = false;
    shockwave.material.opacity = 0;
    shockwave.scale.setScalar(1);

    for (let i = 0; i < stacks.length; i++) {
      const stack = stacks[i];
      stack.lamports = 0;
      stack.target = 0;
      stack.displayed = 0;
      stack.vel = 0;
      stack.settle = null;
      stack.material.color.copy(stack.baseColor);
      stack.material.emissiveIntensity = BASE_EMISSIVE_INTENSITY;

      for (let k = 0; k < stack.blocks.length; k++) {
        stack.blocks[k].visible = false;
      }
    }

    heatState.settled = false;
    heatState.winner = -1;
    heatState.t = 0;
    for (let i = 0; i < tileSurfaces.length; i++) {
      const surf = tileSurfaces[i];
      surf.flash = 0;
      surf.shown = 0;
      surf.material.color.copy(surf.baseColor);
      surf.material.emissiveIntensity = 0;
    }
  }

  function handleRoundOpen() {
    resetPit();
    if (miners && typeof miners.onRoundReset === 'function') {
      miners.onRoundReset();
    }
  }

  function handleDeploy(ev) {
    const tile = ev.tile;
    if (!(tile >= 0 && tile < 25)) return;

    const stack = stacks[tile];
    const amount = Number(ev.amount_lamports) || 0;
    stack.lamports += amount;
    tileSurfaces[tile].flash = 1;

    const target = Math.round(stack.lamports / LAMPORTS_PER_BLOCK);
    stack.target = Math.max(0, Math.min(MAX_BLOCKS, target));

    if (miners && typeof miners.onDeploy === 'function') {
      miners.onDeploy(ev.miner, tile);
    }
  }

  function handleRoundClose(ev) {
    const winningTile = ev.winning_tile;

    heatState.settled = true;
    heatState.winner = winningTile;
    heatState.t = 0;

    for (let i = 0; i < stacks.length; i++) {
      const stack = stacks[i];
      if (stack.tile === winningTile) {
        stack.material.color.copy(stack.baseColor);
        stack.settle = { mode: 'win', t: 0, dur: 1.2 };
      } else {
        stack.settle = { mode: 'lose', t: 0, dur: 0.8 };
      }
    }

    if (!(winningTile >= 0 && winningTile < 25)) return;

    const winner = stacks[winningTile];
    const c = tileCenter(winningTile);
    const originX = c.x + STACK_OFFSET;
    const originZ = c.z + STACK_OFFSET;
    const originY = winner.target * BLOCK_STEP;

    for (let i = 0; i < 3; i++) {
      schedule(i * 0.12, function () {
        fx.spawnBurst({
          x: originX,
          y: originY,
          z: originZ,
          count: GOLD_BURST.count,
          color: GOLD_BURST.color,
          speed: GOLD_BURST.speed,
          up: GOLD_BURST.up,
          spread: GOLD_BURST.spread,
          life: GOLD_BURST.life,
          size: GOLD_BURST.size,
          gravity: GOLD_BURST.gravity
        });
      });
    }
  }

  function handleMotherlode(ev) {
    const tile = ev.tile;
    if (!(tile >= 0 && tile < 25)) return;

    const c = tileCenter(tile);
    const gx = c.x + STACK_OFFSET;
    const gz = c.z + STACK_OFFSET;
    const duration = 1.6;
    const interval = 0.09;

    for (let d = 0; d <= duration + 1e-6; d += interval) {
      const delay = d;
      schedule(delay, function () {
        fx.spawnBurst({
          x: gx,
          y: 0.22,
          z: gz,
          count: GEYSER_BURST.count,
          color: GEYSER_BURST.color,
          speed: GEYSER_BURST.speed,
          up: GEYSER_BURST.up,
          spread: GEYSER_BURST.spread,
          life: GEYSER_BURST.life,
          size: GEYSER_BURST.size,
          gravity: GEYSER_BURST.gravity
        });
      });
    }

    shock = { t: 0, dur: 1.4 };
    shockwave.position.set(c.x, 0.02, c.z);
    shockwave.scale.setScalar(1);
    shockwave.material.opacity = 1;
    shockwave.visible = true;
  }

  function applyEvent(ev) {
    if (!ev || typeof ev !== 'object') return;

    switch (ev.kind) {
      case 'round_open':
        handleRoundOpen(ev);
        break;
      case 'deploy':
        handleDeploy(ev);
        break;
      case 'round_close':
        handleRoundClose(ev);
        break;
      case 'motherlode':
        handleMotherlode(ev);
        break;
      default:
        break;
    }
  }

  // ---------------- governor ----------------
  let fpsEstimate = 60;
  let lowTime = 0;
  let qualityStage = 0;

  function updateGovernor(dt, rawDt) {
    const instant = 1 / Math.max(rawDt, 0.001);
    fpsEstimate = fpsEstimate * 0.9 + instant * 0.1;

    if (fpsEstimate < 45) {
      lowTime += dt;
    } else {
      lowTime = 0;
    }

    if (qualityStage === 0 && lowTime >= 3) {
      fx.setCountScale(0.6);
      qualityStage = 1;
      lowTime = 0;
    } else if (qualityStage === 1 && lowTime >= 3) {
      fx.setCountScale(0.35);
      qualityStage = 2;
      lowTime = 0;
    }
  }

  // ---------------- loop ----------------
  let running = false;
  let rafId = 0;
  let lastTime = 0;
  let elapsed = 0;

  function tick(now) {
    if (!running) return;
    rafId = requestAnimationFrame(tick);

    let dt = (now - lastTime) / 1000;
    lastTime = now;

    if (!isFinite(dt) || dt <= 0) dt = 1 / 60;
    const rawDt = dt;
    if (dt > 0.05) dt = 0.05;

    elapsed += dt;

    updateTimers(dt);
    updateStacks(dt);
    updateShockwave(dt);
    updateHeat(dt, elapsed);

    if (miners && typeof miners.update === 'function') {
      miners.update(dt);
    }

    fx.update(dt);

    updateCamera(elapsed);
    updateGovernor(dt, rawDt);

    renderer.render(scene, camera);
  }

  function start() {
    if (running) return;
    running = true;
    lastTime = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    rafId = requestAnimationFrame(tick);
  }

  function stop() {
    running = false;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  }

  // ---------------- resize ----------------
  function resize() {
    const w = window.innerWidth || 1;
    const h = window.innerHeight || 1;

    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    fitCamera();
  }

  // ---------------- miner picking (in-house addition, 2026-12-04) --------
  // Tap/click a miner figure -> its profile. Raycasts are throttled to one
  // per 120 ms (framework input hygiene); the ambient camera has no orbit
  // controls, so a pointerdown is a tap by construction. A tap that hits
  // no figure reports null (the caller treats it as tap-away).
  const raycaster = new THREE.Raycaster();
  const pointerNdc = new THREE.Vector2();
  let minerTapHandler = null;
  let lastPickMs = -Infinity;

  canvas.addEventListener('pointerdown', (e) => {
    if (!minerTapHandler) return;
    const now = performance.now();
    if (now - lastPickMs < 120) return;
    lastPickMs = now;

    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    pointerNdc.set(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1
    );
    raycaster.setFromCamera(pointerNdc, camera);

    const hits = raycaster.intersectObjects(miners.group.children, true);
    let id = null;
    for (const hit of hits) {
      let obj = hit.object;
      while (obj && !obj.userData.minerId) obj = obj.parent;
      if (obj) {
        id = obj.userData.minerId;
        break;
      }
    }
    minerTapHandler(id);
  });

  function setMinerTapHandler(fn) {
    minerTapHandler = typeof fn === 'function' ? fn : null;
  }

  function setSelectedMiner(id) {
    if (miners && typeof miners.setSelected === 'function') {
      miners.setSelected(id);
    }
  }

  function liveryFor(record) {
    return miners && typeof miners.liveryFor === 'function'
      ? miners.liveryFor(record)
      : null;
  }

  const projectedV = new THREE.Vector3();

  function minerScreenPos(id) {
    if (!miners || typeof miners.figurePosition !== 'function') return null;
    const pos = miners.figurePosition(id);
    if (!pos) return null;
    projectedV.copy(pos);
    projectedV.y += 0.45;
    projectedV.project(camera);
    const rect = canvas.getBoundingClientRect();
    return {
      x: rect.left + (projectedV.x * 0.5 + 0.5) * rect.width,
      y: rect.top + (-projectedV.y * 0.5 + 0.5) * rect.height
    };
  }

  // ---------------- public API ----------------
  function setMiners(records) {
    if (miners && typeof miners.setMiners === 'function') {
      miners.setMiners(records);
    }
  }

  function snapshotHomes() {
    return miners.snapshot();
  }

  resize();

  return {
    setMiners,
    applyEvent,
    start,
    stop,
    resize,
    snapshotHomes,
    setMinerTapHandler,
    setSelectedMiner,
    liveryFor,
    minerScreenPos
  };
}