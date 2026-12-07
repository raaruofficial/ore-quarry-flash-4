import * as THREE from 'three';
import { createParticles } from './particles.js';
import { createMiners, TILE_CAP } from './miners.js';
import { createQueue, queueSlotPos } from './queue.js';
import { createWorld } from './world.js';
import { mulberry32 } from './feed.js';

const TILE = 2.2;
const GAP = 0.16;
const PITCH = TILE + GAP; // 2.36
const SPAN = 5 * TILE + 4 * GAP; // 11.64

// ---------------- tile weight: plinth + count heat ----------------
// CONCEPT REWORK (owner order 2026-12-05 13:58 PST): the gold bar
// stacks are GONE. They hid the workers and the tile surface, and as
// an encoding they read as decoration — height in raw lamports has
// no scale and no comparison anchor. The one true purpose of the
// per-tile deployed-SOL visual is: at a glance, see WHERE THE MONEY
// IS this round. The TILE ITSELF now carries that, two ways, both
// driven by the tile's STANDING MINER COUNT (heat map, owner order
// 2026-12-06 22:07 PST): live miners deploy exactly equal lamports
// on every tile they touch, so per-tile SOL is flat by construction
// (0.497-0.501 SOL in round 499963) and cannot differentiate tiles
// — the miner count is the signal with a real spread (3-12). Heat
// is count / TILE_CAP: a tile at the 12-miner cap reads 1.0 (red,
// FULL), half full 0.5 (yellow), a lone miner 0.083 (purple cold
// accent), empty 0 (ground tone):
//   * PLINTH: the tile slab rises. Rise = PLINTH_MAX * heat(count),
//     hard-capped at PLINTH_MAX (0.22 world units, ~1/5 of a figure's
//     height) — a figure standing on the fullest tile in the round
//     is still fully visible, feet to head, standing ON his tile.
//   * HEAT: the tile surface warms on HAUNT's thermal ramp (below),
//     heat(count) = clamp01(count / TILE_CAP). Plinth and heat move
//     together from the same smoothed value, so height and colour
//     never argue. SOL stays visible as text on every tile (the tile
//     label), so the exact figure is on the board, not one tap away.
// The exact SOL figure lives one tap away (miner profile grid +
// round-close banner) and in the facts line's leader readout.
const PLINTH_MAX = 0.22;       // max plinth rise from share heat
const PLINTH_FLARE_MAX = 0.30; // absolute cap incl. winner/motherlode flare
const TILE_THICKNESS = 0.5;    // the tile slab's resting thickness

// HEAT METRIC (owner order 2026-12-06 22:07 PST — full-board heat
// map): heat is the tile's standing miner count over the per-tile
// cap — count / TILE_CAP. A full tile (12 miners) is 1.0, red;
// half full (6) is 0.5, yellow; a lone miner is 0.083, the purple
// cold accent; empty is 0, ground tone. The owner tunes the metric;
// this is reported, never silently locked. (SOL-share used to drive
// this — live miners sweep equal lamports, so SOL per tile is flat
// 0.497-0.501 and carries no signal. The count is the same number
// the cap enforces, so the cap, the heat and the plinth all state
// one fact.)
function countHeat(count) {
  return Math.max(0, Math.min(1, count / TILE_CAP));
}

const AZ_BASE = (45 * Math.PI) / 180;
const EL_BASE = (41 * Math.PI) / 180;

// The tile heat ramp (OWNER RULING 2026-12-05 21:34 PST, resolving
// owner-call O2): heat reads like HAUNT — yellow -> orange -> red
// as it heats. Purple is a SPARSE COLD ACCENT, never the field's
// default: it lives only in the first sliver of the ramp (heat
// <= ~0.16, the coldest tiles), muted, and at heat 0 the tile is
// pure ground tone (tint and emissive are both 0 there), so at
// rest the purple count is exactly ZERO. The ramp this replaces
// (HAUNT Light's navy -> blue -> green -> amber -> red, mirrored
// 2026-12-04) put the ramp's cold half under most of the field
// once the stack rework (4ee5ae0) re-based heat on share-of-round:
// average share maps to heat 0.25, so the bulk of tiles lived in
// the navy/blue band, which over the warm ground read as a purple
// field with the warm end missing — the glitch the owner called
// from his phone. Root cause named: the share re-base compressed
// the field into the old ramp's cold third; the ramp's warm half
// was never reached by ordinary tiles.
// PURPLE BUDGET (implemented, and asserted by the colour rig):
// purple-dominant colour only for 0 < heat <= 0.16; at rest
// (heat 0) zero purple tiles; in play, purple-band tiles are
// always among the field's coldest and stay a minority.
const HEAT_STOPS = [
  new THREE.Color(0x584a78), // 0.00 muted purple (cold accent, unseen at rest: tint=0)
  new THREE.Color(0x6a53a8), // 0.10 purple accent peak
  new THREE.Color(0xb45309), // 0.24 deep amber bridge
  new THREE.Color(0xf59e0b), // 0.42 amber
  new THREE.Color(0xffcf3f), // 0.60 yellow
  new THREE.Color(0xf97316), // 0.78 orange
  new THREE.Color(0xef4444)  // 1.00 red hot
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
      mesh,
      material: mat,
      baseColor: mat.color.clone(),
      lamports: 0,   // this tile's deployed total this round
      flash: 0,      // deploy flash (HAUNT language)
      shown: 0,      // smoothed share-heat 0..1 (drives the plinth)
      act: 0,        // activity warmth (owner ruling 2026-12-05):
                     // deploy impulses, decaying — the colour's
                     // living component, on top of the share heat
      colHeat: 0,    // the heat value the colour actually wore last frame
      rise: 0,       // smoothed plinth rise, world units
      flare: 0,      // winner / motherlode flare 0..1
      flareRate: 0.7 // flare decay per second while flare > 0
    });
  }

  // The round's deployed total + the plinth surface a figure stands
  // on. Miners read this through the tileTopY dep (a function now,
  // not the constant 0 the stack era passed): a standing figure's y
  // is re-read from his tile every frame, so he rides his plinth as
  // it eases up or sinks — feet on the surface at all times, and the
  // rise is capped low enough that he is never hidden by it.
  let totalLamports = 0;

  function plinthTopY(tile) {
    const surf = tileSurfaces[tile];
    return surf ? surf.rise : 0;
  }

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
    tileTopY: plinthTopY,
    tileSize: TILE
  });
  scene.add(miners.group);
  // THE OUTSIDE QUEUE: the waiting line on the terraces, added after
  // the miners so its markers render over the terrace, never under
  // the board.
  const queue = createQueue();
  scene.add(queue.group);

  // The world outside the tiles (in-house addition, owner-directed
  // 2026-12-04): a self-contained decoration module — it reads nothing
  // from the fold and writes nothing to it; the governor degrades its
  // effects (dust/glints/smoke) on the same quality stages as fx.
  const world = createWorld(scene);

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

  // ---------------- interaction camera state (snap overhaul) ---------
  // In-house overhaul (owner-directed, 2026-12-04) of the whole
  // tap -> snap -> card mechanism. ROOT CAUSE of the playtest bug: the
  // build shipped no zoom of its own and never claimed the gestures, so
  // the only zoom a phone user had was the BROWSER's page zoom — under
  // which every position:fixed element (the profile card included) is
  // rendered scaled by the zoom factor: at 2.6x the 348px card became
  // ~905px wide on a 540px screen, its close button off-screen, the
  // tapped miner nowhere in view ("gets enormous and fills the screen").
  // The fix is one coherent system, implemented here + main.js + CSS:
  //   * the app owns zoom (wheel + pinch on the canvas, clamped), and
  //     the page can no longer be browser-zoomed (viewport meta +
  //     touch-action:none), so the broken state is unreachable;
  //   * tapping a miner SNAPS the camera to him: a desired-state model
  //     (target point + distance) integrated with exponential damping —
  //     monotone approach, overshoot is impossible by construction;
  //   * the snap distance is clamped: FOCUS_ZOOM_F of the fitted
  //     distance, and never closer than MIN_ZOOM_F; if the user has
  //     already zoomed inside the focus distance the snap only re-aims
  //     (a gentle settle — it never lunges in or pushes out);
  //   * user input is supreme: wheel/pinch/drag rewrite the desired
  //     state from the CURRENT state, so an in-flight snap is cancelled
  //     or retargeted cleanly and never fights the user;
  //   * in portrait the focus aim is biased below the miner so he
  //     renders in the upper-middle of the frame, clear of the
  //     bottom-docked profile card (constant DOM size at every zoom).
  const HOME_TARGET = CAMERA_TARGET.clone();
  const MIN_ZOOM_F = 0.4;    // closest legal distance, x fitted distance
  const MAX_ZOOM_F = 1.75;   // farthest legal distance
  const FOCUS_ZOOM_F = 0.52; // snap framing: miner at a bounded screen size
  let zoomF = 1;             // user zoom factor (wheel / pinch)
  let focusId = null;        // miner the camera is snapped to, if any
  const desiredTarget = HOME_TARGET.clone();
  const camTarget = HOME_TARGET.clone();
  let camDist = 0;           // current distance (0 = uninitialised)
  let driftFade = 1;         // ambient drift amplitude (fades while focused)

  function clampZoomF(f) {
    return Math.min(MAX_ZOOM_F, Math.max(MIN_ZOOM_F, f));
  }

  function setZoom(f) {
    zoomF = clampZoomF(f);
  }

  function desiredDistance() {
    // In focus the distance is the nearer of the user's zoom and the
    // focus framing — already-closer stays closer (settle, never lurch).
    // A focus armed on a dormant miner (HUNT-30 P2) does not pull the
    // camera in while there is nothing to look at.
    if (focusId !== null && miners && typeof miners.figurePosition === 'function'
      && miners.figurePosition(focusId)) {
      return baseDistance * Math.min(zoomF, FOCUS_ZOOM_F);
    }
    return baseDistance * zoomF;
  }

  // HUNT-30 P2: a focus armed on a miner who has not deployed yet
  // must not fire minutes later. While he is dormant the camera does
  // not move at all; if he has not appeared within FOCUS_WAIT_MS the
  // arm expires and the camera stays ambient (his card, owned by
  // main.js, is untouched — only the camera arm lapses).
  const FOCUS_WAIT_MS = 5000;
  let focusDormantSince = null;

  function focusMiner(id) {
    if (id) {
      focusId = id;
      focusDormantSince = null;
    }
  }

  function clearFocus() {
    focusId = null;
    focusDormantSince = null;
    desiredTarget.copy(HOME_TARGET);
  }

  function resetView() {
    focusId = null;
    focusDormantSince = null;
    zoomF = 1;
    desiredTarget.copy(HOME_TARGET);
  }

  function interactionState() {
    return {
      mode: focusId !== null ? 'focus' : 'ambient',
      focusId,
      zoomF: Math.round(zoomF * 1000) / 1000,
      dist: Math.round(camDist * 100) / 100,
      fitDist: Math.round(baseDistance * 100) / 100,
      target: [camTarget.x, camTarget.y, camTarget.z].map((v) => Math.round(v * 100) / 100),
      qualityStage
    };
  }

  function updateCamera(elapsed, dt) {
    const step = Math.max(0, Math.min(typeof dt === 'number' ? dt : 0.016, 0.1));

    if (focusId !== null && miners && typeof miners.figurePosition === 'function') {
      const p = miners.figurePosition(focusId);
      if (p) {
        focusDormantSince = null;
        desiredTarget.copy(p);
        desiredTarget.y += 0.15;
        // Aim below the miner so he renders above screen centre, clear
        // of the bottom-docked card. The bias is DISTANCE-AWARE (a
        // fraction of the visible height at the current distance), so
        // the miner holds the same screen position at every zoom —
        // ~30% of frame height in portrait, ~40% in landscape.
        let biasFrac = camera.aspect < 1 ? 0.26 : 0.1;
        const visH = 2 * Math.max(camDist, 1) * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
        // HUNT-30 B4: the fixed bias does not know the card's real
        // height — a tall card (long profile, landscape) covered the
        // focused miner. Measure the open card and aim the miner
        // above its top edge (with margin) at every zoom; if the
        // card eats more than half the viewport the miner goes to
        // the top band (bias capped at 0.46) and is still not covered.
        const prof = typeof document !== 'undefined'
          ? document.getElementById('profile') : null;
        if (prof && !prof.hidden) {
          const rect = prof.getBoundingClientRect();
          const vh = (typeof window !== 'undefined' && window.innerHeight) || 0;
          if (rect.height > 0 && vh > 0) {
            // The bias shifts the aim in WORLD Y; at the camera's
            // elevation a world-Y offset projects onto the screen at
            // cos(elevation) — divide it out, or the correction
            // systematically undershoots by a quarter.
            const need = (0.5 - (rect.top - 30) / vh) / Math.cos(EL_BASE);
            biasFrac = Math.max(biasFrac, Math.min(0.46, need));
          }
        }
        desiredTarget.y -= biasFrac * visH;
      } else {
        // HUNT-30 P2: dormant focus — hold the camera still, and let
        // the arm expire if he does not appear within the window.
        if (focusDormantSince === null) {
          focusDormantSince = performance.now();
        } else if (performance.now() - focusDormantSince > FOCUS_WAIT_MS) {
          focusId = null;
          focusDormantSince = null;
          desiredTarget.copy(HOME_TARGET);
        }
      }
    }

    const dDist = desiredDistance();
    if (camDist <= 0) camDist = dDist;
    // Exponential damping: monotone, no overshoot, framerate-independent.
    camTarget.lerp(desiredTarget, 1 - Math.exp(-4.2 * step));
    camDist += (dDist - camDist) * (1 - Math.exp(-3.6 * step));
    // Hard safety net: the distance can never leave the legal band.
    camDist = Math.min(
      baseDistance * MAX_ZOOM_F,
      Math.max(baseDistance * MIN_ZOOM_F * 0.98, camDist)
    );
    driftFade += ((focusId !== null ? 0.25 : 1) - driftFade) * (1 - Math.exp(-2.5 * step));

    const azOffset = (1.5 * Math.PI / 180) * Math.sin((elapsed * Math.PI * 2) / 90) * driftFade;
    const distanceScale = 1 + 0.015 * Math.sin((elapsed * Math.PI * 2) / 120 + 1.3) * driftFade;

    const az = AZ_BASE + azOffset;
    const ce = Math.cos(EL_BASE);
    const dist = camDist * distanceScale;

    camera.position.set(
      camTarget.x + Math.sin(az) * ce * dist,
      camTarget.y + Math.sin(EL_BASE) * dist,
      camTarget.z + Math.cos(az) * ce * dist
    );
    camera.lookAt(camTarget);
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

  // ---------------- tile heat + plinth (HAUNT language) ----------------
  // In-house addition (owner-directed, 2026-12-04), reworked
  // 2026-12-05 (see the concept note at the top of this file): the
  // tiles carry a heat map in HAUNT Light's language — coloured on
  // HAUNT's thermal ramp, with HAUNT's deploy flash (set to 1 on a
  // deploy, decaying at 2.2/s), a gentle breath on the glow, losers
  // dimmed at reveal, and the winning tile pulsing gold on HAUNT's
  // winner rhythm (sin(t / 0.18)). The rework changes WHAT the heat
  // measures: not lamports relative to the hottest tile, but the
  // tile's SHARE of the round's deployed total — and the same
  // smoothed share-heat also drives the tile's plinth rise, so the
  // surface colour and the surface height are one fact stated twice.
  // Presentation only: this reads the scene's own per-tile lamports;
  // the fold, placement and choreography are untouched.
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
    if (heatState.settled) heatState.t += dt;
    const loseDim = heatState.settled
      ? Math.max(0.08, 1 - heatState.t / 0.8)
      : 1;
    const winPulse = 0.6 + 0.4 * Math.sin(elapsed / 0.18);
    const blend = 1 - Math.exp(-6 * dt);
    const riseBlend = 1 - Math.exp(-5 * dt);
    // The close sequence's EXIT (ROUND LIFECYCLE, miners.js): from
    // the exit on, the whole board cools and sinks together — the
    // winner's flare has had its celebrate + hold, and its plinth
    // joins the field's sink so the board the next round opens on
    // is already clean (no snap left for resetPit to make).
    const closePhaseNow = miners && typeof miners.closePhase === 'function'
      ? miners.closePhase() : 'open';
    const exiting = closePhaseNow === 'exit' || closePhaseNow === 'empty' || closePhaseNow === 'done';

    for (let i = 0; i < tileSurfaces.length; i++) {
      const surf = tileSurfaces[i];
      // Heat is the standing miner count (countHeat, above) — the
      // same count the per-tile cap enforces, so a tile at the cap
      // reads full AND red, and the plinth and the colour state one
      // fact. SOL per tile is flat in live rounds (equal sweep) and
      // stays visible as text on the tile label instead.
      const count = miners.tileCounts ? miners.tileCounts()[i] : 0;
      const target = exiting ? 0 : countHeat(count);
      surf.shown += (target - surf.shown) * blend;
      if (surf.flash > 0) surf.flash = Math.max(0, surf.flash - dt * 2.2);
      if (surf.act > 0) surf.act *= Math.exp(-dt / 5);
      if (surf.flare > 0) surf.flare = Math.max(0, surf.flare - dt * surf.flareRate);

      // ---- plinth: the tile slab itself rises with its share ----
      // The winner's plinth stays up (and flares) through the close
      // pause; losers' plinths sink back to the slab as their heat
      // dies with the round. The slab's bottom never leaves the
      // terrace: scale about the centre, position compensating, so
      // only the TOP surface moves.
      let riseTarget;
      if (exiting) {
        riseTarget = 0;
      } else if (heatState.settled) {
        riseTarget = i === heatState.winner
          ? Math.min(PLINTH_FLARE_MAX, PLINTH_MAX * Math.max(surf.shown, 0.8) + surf.flare * 0.05)
          : 0;
      } else {
        riseTarget = Math.min(PLINTH_FLARE_MAX, PLINTH_MAX * surf.shown + surf.flare * 0.05);
      }
      surf.rise += (riseTarget - surf.rise) * riseBlend;
      if (riseTarget === 0 && surf.rise < 0.0005) surf.rise = 0;
      surf.mesh.scale.y = 1 + surf.rise / TILE_THICKNESS;
      surf.mesh.position.y = -TILE_THICKNESS / 2 + surf.rise / 2;

      // ---- surface heat ----
      // The colour's heat is the LIVING value (owner ruling
      // 2026-12-05): the smoothed count heat, raised by whatever is
      // warmer right now — recent deploy activity, or the deploy
      // flash itself — so a tile warms the moment money lands on
      // it and cools back to its count as the moment passes. The
      // lift is CAPPED at +0.30 above the tile's own count heat:
      // activity may warm a tile, never let it out-read a tile
      // holding many more miners — more miners never reads colder
      // (the same ruling's monotonicity law). The plinth above
      // stays purely count-driven (settled law); the colour is
      // count + life, bounded by count. At heat 0 the tint and
      // the emissive are both 0: the tile is its ground tone.
      const actHeat = Math.max(surf.act * 0.5, surf.flash * 0.45);
      const colHeat = Math.max(surf.shown, Math.min(actHeat, surf.shown + 0.3));
      const effHeat = Math.min(1, colHeat + surf.flare * 0.35);
      surf.colHeat = effHeat;
      heatRamp(effHeat, heatColor);
      const breath = 0.88 + 0.12 * Math.sin((elapsed * Math.PI * 2) / 3.4 + i * 0.7);

      let tint = 0.85 * effHeat;
      let intensity = effHeat * effHeat * 1.15 * breath + surf.flash * 0.9 + surf.flare * 1.1;
      surf.material.emissive.copy(heatColor);

      if (heatState.settled) {
        if (i === heatState.winner) {
          tint = 0.38;
          intensity = 0.7 + 1.3 * winPulse + surf.flash * 0.5 + surf.flare * 0.8;
          surf.material.emissive.setHex(0xffb020);
        } else {
          tint *= loseDim;
          intensity *= loseDim;
        }
      }

      if (exiting) {
        // Cooling with the field: no winner override survives into
        // the exit — the gold dies with the round.
        tint = 0.85 * effHeat;
        intensity = effHeat * effHeat * 1.15 * breath + surf.flash * 0.9 + surf.flare * 1.1;
        surf.material.emissive.copy(heatColor);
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

    totalLamports = 0;

    heatState.settled = false;
    heatState.winner = -1;
    heatState.t = 0;
    for (let i = 0; i < tileSurfaces.length; i++) {
      const surf = tileSurfaces[i];
      surf.lamports = 0;
      surf.flash = 0;
      surf.shown = 0;
      surf.act = 0;
      surf.colHeat = 0;
      surf.rise = 0;
      surf.flare = 0;
      surf.mesh.scale.y = 1;
      surf.mesh.position.y = -TILE_THICKNESS / 2;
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

    const amount = Number(ev.amount_lamports) || 0;
    tileSurfaces[tile].lamports += amount;
    totalLamports += amount;
    tileSurfaces[tile].flash = 1;
    // Activity warmth (owner ruling 2026-12-05): every deploy lands
    // as heat NOW, weighted by its size against the round so far —
    // a whale deploy spikes its tile warm the moment it lands, a
    // dust deploy gives a small bump. It decays over ~5 s back
    // toward the tile's share heat, so the map is alive with the
    // round's rhythm, not a static end-state choropleth.
    const surfA = tileSurfaces[tile];
    surfA.act = Math.min(1.6, surfA.act + 0.3
      + (totalLamports > 0 ? (amount / totalLamports) * 3 : 0));

    if (miners && typeof miners.onDeploy === 'function') {
      miners.onDeploy(ev.miner, tile, amount, ev.t);
    }
  }

  function handleRoundClose(ev) {
    const winningTile = ev.winning_tile;

    heatState.settled = true;
    heatState.winner = winningTile;
    heatState.t = 0;

    // The winning tile FLARES (concept rework, 2026-12-05): its
    // plinth pops toward the flare cap and its surface floods gold
    // (updateHeat), on top of the existing celebration burst. Losers
    // get no flare — their heat and plinths die with the round.
    if (winningTile >= 0 && winningTile < 25) {
      const w = tileSurfaces[winningTile];
      w.flare = 1;
      w.flareRate = 0.45;
    }

    // The winning tile's miners celebrate in place (presentation
    // overhaul, 2026-12-05) — nobody relocates for a win.
    if (miners && typeof miners.onRoundClose === 'function') {
      miners.onRoundClose(winningTile);
    }

    if (!(winningTile >= 0 && winningTile < 25)) return;

    const c = tileCenter(winningTile);
    const originX = c.x;
    const originZ = c.z;
    const originY = tileSurfaces[winningTile].rise + 0.15;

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

    // The motherlode tile's flare is unmistakable (concept rework,
    // 2026-12-05): full flare on the tile itself — plinth pops,
    // surface floods hot — under the existing geyser + shockwave.
    const surf = tileSurfaces[tile];
    surf.flare = 1;
    surf.flareRate = 0.7;

    const c = tileCenter(tile);
    const gx = c.x;
    const gz = c.z;
    const gy = surf.rise + 0.12;
    const duration = 1.6;
    const interval = 0.09;

    for (let d = 0; d <= duration + 1e-6; d += interval) {
      const delay = d;
      schedule(delay, function () {
        fx.spawnBurst({
          x: gx,
          y: gy,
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
  let highTime = 0;
  let qualityStage = 0;

  function applyStage(stage) {
    qualityStage = stage;
    if (stage === 0) {
      fx.setCountScale(1);
      world.setQuality(0);
    } else if (stage === 1) {
      fx.setCountScale(0.6);
      world.setQuality(1);
    } else {
      fx.setCountScale(0.35);
      world.setQuality(2);
    }
  }

  function updateGovernor(dt, rawDt) {
    const instant = 1 / Math.max(rawDt, 0.001);
    fpsEstimate = fpsEstimate * 0.9 + instant * 0.1;

    if (fpsEstimate < 45) {
      lowTime += dt;
    } else {
      lowTime = 0;
    }

    if (qualityStage === 0 && lowTime >= 3) {
      applyStage(1);
      lowTime = 0;
    } else if (qualityStage === 1 && lowTime >= 3) {
      applyStage(2);
      lowTime = 0;
    }

    // Recovery (HUNT-30 P9): the governor used to be a one-way
    // ratchet — a transient slow patch cost the session its
    // particles and name tags until reload. Now a sustained return
    // to health steps the stage back down, one stage at a time.
    // Hysteresis is deliberate: degrade needs <45 fps for 3 s,
    // recovery needs >=55 fps for 5 s, so the stage cannot flap.
    if (qualityStage > 0) {
      if (fpsEstimate >= 55) {
        highTime += dt;
      } else {
        highTime = 0;
      }
      if (highTime >= 5) {
        applyStage(qualityStage - 1);
        highTime = 0;
        lowTime = 0;
      }
    } else {
      highTime = 0;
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
    updateShockwave(dt);
    updateHeat(dt, elapsed);

    if (miners && typeof miners.update === 'function') {
      // Figure animation is wall-clock-true (presentation overhaul,
      // 2026-12-05): the clamped dt would run every figure motion in
      // slow motion whenever the frame rate drops (a 0.6s hop taking
      // 12 frames at any fps), stranding the standing population
      // mid-dispersal on exactly the weak devices the governor exists
      // for. Miners' motions are bounded interpolations, so a larger
      // step is safe: at low fps they get choppy, never slow.
      miners.update(Math.min(rawDt, 0.25));
    }

    fx.update(dt);
    world.update(dt, elapsed);
    // THE OUTSIDE QUEUE: the line is a presentation of the miners'
    // own state, so it follows every frame — a miner's marker leaves
    // the line the frame he places, and the line drains as the round
    // fills. Cheap: queueList is a linear scan of the roster and the
    // instanced update rewrites only the shown count's matrices.
    if (queue && miners && typeof miners.queueList === 'function') {
      queue.update(miners.queueList());
    }

    updateCamera(elapsed, dt);
    updateGovernor(dt, rawDt);

    // .skr name tags: screen size tracks camera distance; the quality
    // governor fades them (stage 1) and hides them (stage 2) before it
    // touches any fact-bearing surface.
    if (miners && typeof miners.setTagStyle === 'function') {
      miners.setTagStyle({
        scaleF: THREE.MathUtils.clamp(camDist / 30, 0.8, 1.45),
        opacity: qualityStage >= 1 ? 0.55 : 0.92,
        visible: qualityStage < 2,
        // HUNT-30 B6: the plate layer culls itself against the real
        // screen — it needs the camera and the viewport to know which
        // plates would overlap.
        camera,
        viewW: canvas.clientWidth || window.innerWidth || 1,
        viewH: canvas.clientHeight || window.innerHeight || 1
      });
    }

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

  // ---------------- gestures + miner picking (snap overhaul) ---------
  // One input system for the canvas (see the camera-state comment above
  // for the root cause this replaces). Gesture grammar:
  //   tap        = exactly one pointer, <=10px travel, <=600ms, fires on
  //                pointerUP — so a drag or a pinch can never misfire a
  //                pick, and a tap trailing a zoom gesture is inert;
  //   drag       = one pointer past 10px: grab-pan of the camera target,
  //                clamped to the pit bowl; the first drag movement while
  //                focused DETACHES the snap (the card/selection stay);
  //   pinch      = two pointers: distance ratio drives the clamped zoom;
  //                cancels any tap/pan candidacy;
  //   wheel      = clamped zoom (preventDefault — the page never zooms);
  //   double-tap on empty ground = reset view home (zoom 1, home target);
  //   double-tap on a miner = the same focus as a single tap (idempotent).
  // Picks raycast on the tap point (front-most figure wins — the
  // raycaster returns nearest first) and are throttled to one per 60ms.
  const raycaster = new THREE.Raycaster();
  const pointerNdc = new THREE.Vector2();
  let minerTapHandler = null;
  let lastPickMs = -Infinity;

  function pickAt(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    pointerNdc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1
    );
    // A tap on a miner's .skr nameplate is a tap on the miner (the tag
    // is part of his presentation) — checked first, screen-space.
    if (miners && typeof miners.pickTag === 'function') {
      const tagId = miners.pickTag(pointerNdc, camera);
      if (tagId) return tagId;
    }
    // THE OUTSIDE QUEUE — checked BEFORE the figures' raycast. A tap
    // on a waiting miner's pawn opens his profile too — the queue is
    // part of the board, and a queued miner's identity is one tap
    // away, the same as a placed one. The order matters: the ray
    // through the front-corner queue slot passes over the board's
    // front row, and the figures there are fat raycast targets — in
    // run-3 the tap on slot 0 opened a STANDING miner's profile
    // (25 deploys, tile 14) instead of the waiter standing in the
    // slot. The pawn is the foreground target at its screen point,
    // so the queue's screen-space pick claims the tap first; the
    // raycast only sees taps no queue pawn is near.
    // The pick is SCREEN-SPACE, not a raycast: the camera carries a
    // slow ambient drift (azimuth ±1.5° over 90s), so a raycast
    // against a 0.16-wide pawn (~4px on screen) misses whenever the
    // board has drifted a few pixels since the probe — the pawns are
    // smaller than the drift, the standing figures are not, which is
    // why miner taps worked and queue taps never did (proven in the
    // proof rig, 2026-12-06). Projecting each shown slot with the
    // LIVE camera at the moment of the tap is immune to drift, and
    // the 20px radius is a finger target: nearest slot wins, so
    // adjacent pawns ( ~14px apart on the front edge) disambiguate
    // by distance.
    if (queue && miners && typeof miners.queueList === 'function') {
      const list = miners.queueList();
      const n = Math.min(list.length, queue.slotCount);
      let best = null;
      let bestD2 = 20 * 20;
      for (let i = 0; i < n; i++) {
        const p = queueSlotPos(i);
        projectedV.set(p.x, p.y + 0.3, p.z);
        projectedV.project(camera);
        if (projectedV.z > 1) continue;
        const sx = rect.left + (projectedV.x * 0.5 + 0.5) * rect.width;
        const sy = rect.top + (-projectedV.y * 0.5 + 0.5) * rect.height;
        const d2 = (sx - clientX) * (sx - clientX) + (sy - clientY) * (sy - clientY);
        if (d2 < bestD2) { bestD2 = d2; best = list[i].id; }
      }
      if (best) return best;
    }
    raycaster.setFromCamera(pointerNdc, camera);
    const hits = raycaster.intersectObjects(miners.group.children, true);
    for (const hit of hits) {
      let obj = hit.object;
      while (obj && !obj.userData.minerId) obj = obj.parent;
      if (obj) {
        const id = obj.userData.minerId;
        // HUNT-30 B7: three.js' raycaster does not skip invisible
        // objects, and dormant figures are parked — meshes live, at
        // (0,-50,0) under the pit — so a tap on bare ground whose ray
        // crossed the parked cluster selected a miner who was not on
        // the board. A dormant figure is never a pick: skip to the
        // next hit (a standing figure behind him can still be his
        // tap's rightful owner).
        if (miners && typeof miners.figurePosition === 'function'
          && !miners.figurePosition(id)) {
          continue;
        }
        return id;
      }
    }
    return null;
  }

  const pointers = new Map(); // pointerId -> session
  let pinch = null;           // { d0, zoom0 }
  let panSession = null;      // { downX, downY, tx, ty, tz }
  let lastTap = { t: -Infinity, x: 0, y: 0 };

  function handleTap(clientX, clientY) {
    const now = performance.now();
    if (now - lastPickMs < 60) return;
    lastPickMs = now;
    const id = pickAt(clientX, clientY);
    const isDouble = now - lastTap.t < 380
      && Math.hypot(clientX - lastTap.x, clientY - lastTap.y) < 28;
    lastTap = { t: now, x: clientX, y: clientY };
    if (id === null && isDouble) resetView();
    if (minerTapHandler) minerTapHandler(id);
  }

  function panBy(session, dxPx, dyPx) {
    const rect = canvas.getBoundingClientRect();
    if (rect.height <= 0) return;
    // world units per screen pixel at the current distance
    const wpp = (2 * camDist * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)) / rect.height;
    const rx = Math.cos(AZ_BASE);
    const rz = -Math.sin(AZ_BASE);
    const fx = -Math.sin(AZ_BASE);
    const fz = -Math.cos(AZ_BASE);
    desiredTarget.set(
      THREE.MathUtils.clamp(session.tx - (rx * dxPx - fx * dyPx) * wpp, -9.5, 9.5),
      session.ty,
      THREE.MathUtils.clamp(session.tz - (rz * dxPx - fz * dyPx) * wpp, -9.5, 9.5)
    );
  }

  canvas.addEventListener('pointerdown', (e) => {
    try { canvas.setPointerCapture(e.pointerId); } catch { /* noop */ }
    pointers.set(e.pointerId, {
      x: e.clientX, y: e.clientY,
      downX: e.clientX, downY: e.clientY,
      downT: performance.now(), moved: false
    });
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinch = { d0: Math.hypot(a.x - b.x, a.y - b.y), zoom0: zoomF };
      for (const s of pointers.values()) s.moved = true;
      panSession = null;
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    const s = pointers.get(e.pointerId);
    if (!s) return;
    s.x = e.clientX;
    s.y = e.clientY;
    if (Math.hypot(s.x - s.downX, s.y - s.downY) > 10) s.moved = true;
    if (pinch && pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinch.d0 > 0 && d > 0) setZoom((pinch.zoom0 * pinch.d0) / d);
    } else if (pointers.size === 1 && s.moved) {
      if (!panSession) {
        panSession = {
          downX: s.downX, downY: s.downY,
          tx: desiredTarget.x, ty: desiredTarget.y, tz: desiredTarget.z
        };
        // First drag movement detaches an in-flight/tracking snap; the
        // desired target already holds the current aim, so the pan
        // continues from exactly where the camera was looking.
        focusId = null;
        focusDormantSince = null;
      }
      panBy(panSession, s.x - panSession.downX, s.y - panSession.downY);
    }
  });

  function endPointer(e) {
    const s = pointers.get(e.pointerId);
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch = null;
    if (!s || pointers.size > 0) return;
    const wasPan = panSession !== null;
    panSession = null;
    if (!s.moved && !wasPan && performance.now() - s.downT < 600) {
      handleTap(s.downX, s.downY);
    }
  }
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    setZoom(zoomF * Math.exp(e.deltaY * 0.0011));
  }, { passive: false });

  // iOS Safari's proprietary pinch gesture — never let it zoom the page.
  canvas.addEventListener('gesturestart', (e) => e.preventDefault());
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  function setMinerTapHandler(fn) {
    minerTapHandler = typeof fn === 'function' ? fn : null;
  }

  function setSelectedMiner(id) {
    if (miners && typeof miners.setSelected === 'function') {
      miners.setSelected(id);
    }
  }

  function setMineMiner(id) {
    if (miners && typeof miners.setMine === 'function') {
      miners.setMine(id);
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

  function tagStates() {
    return miners && typeof miners.tagStates === 'function' ? miners.tagStates() : [];
  }

  function tagScreenPos(id) {
    if (!miners || typeof miners.tagPosition !== 'function') return null;
    const pos = miners.tagPosition(id);
    if (!pos) return null;
    projectedV.copy(pos).project(camera);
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

  function minerProbe(id) {
    return miners && typeof miners.probe === 'function' ? miners.probe(id) : null;
  }

  // Round-lifecycle passthroughs (ROUND LIFECYCLE, miners.js): the
  // close sequence's phase + settled state, for main.js's inter-round
  // wait and the proof rigs.
  function closePhase() {
    return miners && typeof miners.closePhase === 'function' ? miners.closePhase() : 'open';
  }

  function closeSettled() {
    return miners && typeof miners.closeSettled === 'function' ? miners.closeSettled() : true;
  }

  function lifecycle() {
    return miners && typeof miners.lifecycle === 'function'
      ? miners.lifecycle()
      : { phase: 'open', closeT: 0, eventNow: 0, standing: 0, closing: false };
  }

  // Per-tile weight readout (concept rework, 2026-12-05; heat
  // metric re-based to miner count 2026-12-06): the presentation
  // state behind the plinth + heat, exposed for the proof rigs —
  // lamports are the scene's own counters, count is the standing
  // population the cap enforces, rise/heat are the smoothed values
  // actually rendered.
  function tileWeights() {
    const counts = miners.tileCounts ? miners.tileCounts() : new Array(25).fill(0);
    return tileSurfaces.map((surf, tile) => ({
      tile,
      lamports: surf.lamports,
      share: totalLamports > 0 ? surf.lamports / totalLamports : 0,
      count: counts[tile],
      heat: Math.round(surf.shown * 1000) / 1000,
      rise: Math.round(surf.rise * 1000) / 1000,
      flare: Math.round(surf.flare * 1000) / 1000
    }));
  }

  // Colour proof surface (owner ruling 2026-12-05): what each tile
  // is actually wearing — the living heat value, the diffuse colour,
  // the emissive colour and its intensity — so the colour rig can
  // assert the ramp's promises on the app's own state, and pair it
  // with rendered-pixel samples at tileScreenPos.
  function tileHeat() {
    const counts = miners.tileCounts ? miners.tileCounts() : new Array(25).fill(0);
    return tileSurfaces.map((surf, tile) => ({
      tile,
      share: totalLamports > 0 ? surf.lamports / totalLamports : 0,
      count: counts[tile],
      // base = the heat DEFINITION (standing count / cap) — exact and
      // monotone in count by construction. countHeat = the smoothed
      // shown heat the surface is actually displaying (it chases base
      // and legitimately lags while counts move); heat = the colour
      // heat, base + the activity lift. The outside-queue proof
      // asserts monotonicity on base, and the colour rig asserts the
      // display tracks base on the settled tail — never the other
      // way round (run-2 read countHeat as the definition and failed
      // on honest smoothing lag).
      base: Math.round(countHeat(counts[tile]) * 1000) / 1000,
      heat: Math.round(surf.colHeat * 1000) / 1000,
      countHeat: Math.round(surf.shown * 1000) / 1000,
      // flare is the motherlode/winner channel (up to +0.35 on
      // heat) — the colour rig excludes flaring tiles from the
      // lift bound, because their extra heat is the flare, not
      // the activity lift.
      flare: Math.round(surf.flare * 1000) / 1000,
      color: '#' + surf.material.color.getHexString(),
      emissive: '#' + surf.material.emissive.getHexString(),
      emissiveIntensity: Math.round(surf.material.emissiveIntensity * 1000) / 1000,
      winner: heatState.settled && heatState.winner === tile,
      settled: heatState.settled,
      phase: miners && typeof miners.closePhase === 'function' ? miners.closePhase() : 'open'
    }));
  }

  // Tile label geometry for the DOM overlay (heat map, owner order
  // 2026-12-06): every tile's screen position plus the numbers the
  // label prints — SOL this round, standing miner count, heat, and
  // whether the tile is at the cap (FULL). A tile behind the camera
  // or off-screen reports visible:false so its label hides.
  // SCALE: the label shrinks with the tile's on-screen pitch — the
  // back rows are perspective-compressed, and a fixed-size chip
  // overlaps its neighbours there (caught in the 390px proof
  // captures). Scale = the room the pitch allows, clamped to
  // [0.50, 1]: full size where the board is roomy (desktop, front
  // rows), compact where it is tight (phone back rows) — never
  // overlapping, never vanishing. The floor is 0.50 because the
  // 390px run still kissed by 2px at 0.55 (run-2); below 0.50 the
  // count line stops being readable, so the floor is a legibility
  // line, not a tuning knob.
  function tileLabels() {
    const counts = miners.tileCounts ? miners.tileCounts() : new Array(25).fill(0);
    const rect = canvas.getBoundingClientRect();
    const project = (tile) => {
      const c = tileCenter(tile);
      projectedV.set(c.x, 0.1, c.z);
      projectedV.project(camera);
      return {
        x: rect.left + (projectedV.x * 0.5 + 0.5) * rect.width,
        y: rect.top + (-projectedV.y * 0.5 + 0.5) * rect.height,
        behind: projectedV.z > 1
      };
    };
    return tileSurfaces.map((surf, tile) => {
      const p = project(tile);
      const col = tile % 5;
      const row = Math.floor(tile / 5);
      const nx = project(row * 5 + (col < 4 ? col + 1 : col - 1));
      const ny = project((row < 4 ? row + 1 : row - 1) * 5 + col);
      const pitchX = Math.abs(nx.x - p.x);
      const pitchY = Math.abs(ny.y - p.y);
      const scale = Math.max(0.50, Math.min(1, pitchX / 68, pitchY / 28));
      return {
        tile,
        x: p.x,
        y: p.y,
        visible: !p.behind && p.x >= -40 && p.x <= rect.width + 40 && p.y >= -40 && p.y <= rect.height + 40,
        sol: surf.lamports / 1e9,
        count: counts[tile],
        heat: Math.round(surf.colHeat * 1000) / 1000,
        full: counts[tile] >= TILE_CAP,
        scale: Math.round(scale * 100) / 100
      };
    });
  }

  // The outside queue's state, for the DOM queue line + overflow chip
  // and the proof rigs: ordered members, sub-counts, and the
  // overflow past the perimeter's slots.
  function queueState() {
    const q = miners.queueState ? miners.queueState() : { count: 0, waiting: 0, placing: 0, cleared: false, members: [] };
    const qs = queue.state();
    return { ...q, shown: qs.shown, overflow: qs.overflow, slots: qs.slots };
  }

  function tileScreenPos(tile) {
    const c = tileCenter(tile);
    projectedV.set(c.x, 0.1, c.z);
    projectedV.project(camera);
    const rect = canvas.getBoundingClientRect();
    return {
      x: rect.left + (projectedV.x * 0.5 + 0.5) * rect.width,
      y: rect.top + (-projectedV.y * 0.5 + 0.5) * rect.height
    };
  }

  // Screen position of a queue slot (proof surface, like
  // tileScreenPos): lets a rig tap a waiting marker and assert the
  // profile opens, instead of guessing pixels.
  function queueScreenPos(slot) {
    const p = queueSlotPos(slot);
    projectedV.set(p.x, p.y + 0.3, p.z);
    projectedV.project(camera);
    const rect = canvas.getBoundingClientRect();
    return {
      x: rect.left + (projectedV.x * 0.5 + 0.5) * rect.width,
      y: rect.top + (-projectedV.y * 0.5 + 0.5) * rect.height
    };
  }

  resize();

  return {
    setMiners,
    applyEvent,
    start,
    stop,
    resize,
    snapshotHomes,
    minerProbe,
    closePhase,
    closeSettled,
    lifecycle,
    tileWeights,
    tileHeat,
    tileLabels,
    queueState,
    tileScreenPos,
    queueScreenPos,
    pickAt,
    setMinerTapHandler,
    setSelectedMiner,
    setMineMiner,
    liveryFor,
    minerScreenPos,
    focusMiner,
    clearFocus,
    resetView,
    interactionState,
    tagScreenPos,
    tagStates
  };
}