// ---------------------------------------------------------------------
// The world outside the tiles — in-house addition (owner-directed,
// 2026-12-04): a highly detailed open-pit ORE mine built around the
// board, in the pit's own visual language (terraced earth browns, rock,
// warm amber light). Self-contained module: it reads NOTHING from the
// round fold and writes nothing to it — decoration only, animated on
// wall-clock time. The board stays the hero: the world enriches the
// frame edges and the rim, sits darker and lower-contrast than the
// board's heat and light stacks, and reveals itself fully only on a
// wide pull-back.
//
// Textures: CC0 (ambientCG) — dirt Ground031, rock Rock037, metal
// MetalPlates013, wood Wood062, downscaled (1024 / 512) and loaded
// from public/textures/. If a texture fails to load the material keeps
// its flat colour — the world never renders black for a missing file.
// ---------------------------------------------------------------------

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mulberry32 } from './feed.js';

// ---- shared pit constants (mirror scene.js) ----
const SPAN = 11.64;
const GROUND_Y = -4.2;

// Bench levels continuing scene.js's three terraces outward:
// [halfSize, topY]
const LEVELS = [
  [6.52, -0.5],   // terrace 1 (scene.js)
  [7.32, -1.05],  // terrace 2 (scene.js)
  [8.12, -1.6],   // terrace 3 (scene.js)
  [11, -2.15],    // bench 4 (world)
  [14.5, -2.8],   // bench 5 (world)
  [19, -3.5]      // bench 6 (world)
];

function surfY(x, z) {
  const half = Math.max(Math.abs(x), Math.abs(z));
  for (const [h, y] of LEVELS) if (half <= h) return y;
  return GROUND_Y;
}

// ---- small helpers ----
const V3 = (x, y, z) => new THREE.Vector3(x, y, z);

function mat4(x, y, z, rx = 0, ry = 0, rz = 0, s = 1) {
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz));
  return new THREE.Matrix4().compose(V3(x, y, z), q,
    typeof s === 'number' ? V3(s, s, s) : s);
}

// A bucket collects transformed, vertex-coloured geometry parts and
// merges them into ONE mesh — detail bought with merging, not draws.
class Bucket {
  constructor(rng) {
    this.parts = [];
    this.rng = rng;
  }

  add(geo, matrix, colorHex, jitter = 0, uvScale = 0) {
    let g = geo.index ? geo.toNonIndexed() : geo;
    if (matrix) g.applyMatrix4(matrix);
    if (uvScale) {
      const uv = g.attributes.uv;
      if (uv) for (let i = 0; i < uv.count; i++) {
        uv.setXY(i, uv.getX(i) * uvScale, uv.getY(i) * uvScale);
      }
    }
    const col = new THREE.Color(colorHex);
    const n = g.attributes.position.count;
    const arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      let f = 1;
      if (jitter > 0) f = 1 + (this.rng() * 2 - 1) * jitter;
      arr[i * 3] = col.r * f;
      arr[i * 3 + 1] = col.g * f;
      arr[i * 3 + 2] = col.b * f;
    }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    this.parts.push(g);
    return this;
  }

  box(w, h, d, x, y, z, color, o = {}) {
    return this.add(new THREE.BoxGeometry(w, h, d),
      mat4(x, y, z, o.rx || 0, o.ry || 0, o.rz || 0), color,
      o.jitter || 0, o.uvScale || 0);
  }

  cyl(rt, rb, h, seg, x, y, z, color, o = {}) {
    return this.add(new THREE.CylinderGeometry(rt, rb, h, seg),
      mat4(x, y, z, o.rx || 0, o.ry || 0, o.rz || 0), color,
      o.jitter || 0, o.uvScale || 0);
  }

  cone(r, h, seg, x, y, z, color, o = {}) {
    return this.add(new THREE.ConeGeometry(r, h, seg),
      mat4(x, y, z, o.rx || 0, o.ry || 0, o.rz || 0), color,
      o.jitter || 0, o.uvScale || 0);
  }

  // A beam (box) stretched between two points — legs, braces, pipes.
  beam(p1, p2, thick, color, o = {}) {
    const dir = V3(p2.x - p1.x, p2.y - p1.y, p2.z - p1.z);
    const len = dir.length();
    const quat = new THREE.Quaternion().setFromUnitVectors(
      V3(0, 1, 0), dir.normalize());
    const mid = V3((p1.x + p2.x) / 2, (p1.y + p2.y) / 2, (p1.z + p2.z) / 2);
    const m = new THREE.Matrix4().compose(mid, quat, V3(1, 1, 1));
    return this.add(new THREE.BoxGeometry(thick, len, thick), m, color,
      o.jitter || 0, o.uvScale || 0);
  }

  build(material) {
    if (!this.parts.length) return null;
    const merged = mergeGeometries(this.parts, false);
    this.parts.length = 0;
    return new THREE.Mesh(merged, material);
  }
}

// Points shader factory — soft round sprites computed from
// gl_PointCoord (no sprite textures), per-point phase, governor-fed
// time uniform. Used for lamp glow, dust, glints, smoke, stars.
function pointsMaterial({ color, blending, vertexBody, fragBody, extraUniforms = {} }) {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending,
    uniforms: Object.assign({ uTime: { value: 0 } }, extraUniforms),
    vertexShader: `
      attribute float aPhase;
      attribute float aSize;
      uniform float uTime;
      varying float vPhase;
      varying float vAlpha;
      ${vertexBody.decls || ''}
      void main() {
        vPhase = aPhase;
        vec3 p = position;
        float t = uTime;
        ${vertexBody.main}
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        gl_PointSize = aSize * (330.0 / max(1.0, -mv.z));
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      varying float vPhase;
      varying float vAlpha;
      void main() {
        vec2 uv = gl_PointCoord - 0.5;
        float d = length(uv) * 2.0;
        float fall = pow(max(0.0, 1.0 - d), 2.0);
        ${fragBody}
      }`,
    fog: false
  });
}

function pointsCloud(positions, phases, sizes, material) {
  const n = positions.length / 3;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
  geo.setAttribute('aPhase', new THREE.BufferAttribute(new Float32Array(phases), 1));
  geo.setAttribute('aSize', new THREE.BufferAttribute(new Float32Array(sizes), 1));
  const pts = new THREE.Points(geo, material);
  pts.frustumCulled = false;
  pts.renderOrder = 5;
  return pts;
}

// ---------------------------------------------------------------------
export function createWorld(scene, opts = {}) {
  const group = new THREE.Group();
  group.name = 'ore-world';

  // One soft fill from the hero camera's side: the pit's sun rakes from
  // the far side, which leaves every camera-facing slope of the world
  // in shade (piles and shed walls read as voids without it). A single
  // dim directional — no shadows, no per-lamp lights — lifts the world
  // to just below the board's brightness.
  const fill = new THREE.DirectionalLight(0xffd9a0, 0.32);
  fill.position.set(30, 18, 34);
  group.add(fill);
  group.add(fill.target);
  const rng = mulberry32(20261204);
  const base = (opts && opts.baseUrl) ||
    (typeof import.meta !== 'undefined' && import.meta.env
      ? import.meta.env.BASE_URL : './');

  // ---------------- textures (CC0, ambientCG) ----------------
  const loader = new THREE.TextureLoader();
  function loadTex(file, material) {
    loader.load(base + 'textures/' + file, (tex) => {
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 4;
      material.map = tex;
      material.needsUpdate = true;
    }, undefined, () => { /* keep flat colour — never black */ });
  }

  const matGround = new THREE.MeshStandardMaterial({
    color: 0x77603f, roughness: 1, metalness: 0, vertexColors: true
  });
  const matRoad = new THREE.MeshStandardMaterial({
    color: 0xa8895c, roughness: 1, metalness: 0,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2
  });
  const matEarth = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.97, metalness: 0
  });
  const matMetal = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.52, metalness: 0.68
  });
  const matMetalTex = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.62, metalness: 0.35
  });
  const matWoodTex = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.9, metalness: 0
  });
  const matRockTex = new THREE.MeshStandardMaterial({
    // Rock037's map is pale; the tint keeps rockwork below the board's
    // brightness (composition law: the world sits darker than the pit).
    // The faint warm emissive keeps shaded rockwork off pure black —
    // the pit's sun rakes from the far side, and unlit cones otherwise
    // read as holes in the ground (capture review, 2026-12-04).
    color: 0x9a8a76, roughness: 1, metalness: 0, emissive: 0x171208
  });
  const matPile = new THREE.MeshStandardMaterial({
    // No map: Rock037's colour map is dark and moss-green — multiplied
    // by any tint it renders near-black (proven in the pile-diagnosis
    // capture, frame 35). The piles read as warm gravel mounds in a
    // plain tint, and the ORE glint sparkles carry the accent.
    color: 0x8a7154, roughness: 1, metalness: 0, emissive: 0x1d150c
  });
  loadTex('dirt.jpg', matGround);
  loadTex('dirt.jpg', matRoad);
  loadTex('metal.jpg', matMetalTex);
  loadTex('wood.jpg', matWoodTex);
  loadTex('rock.jpg', matRockTex);

  // ---------------- sky dome + stars ----------------
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uSunDir: { value: V3(8, 14, 6).normalize() }
    },
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = position;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      varying vec3 vDir;
      uniform vec3 uSunDir;
      void main() {
        vec3 d = normalize(vDir);
        float h = d.y;
        vec3 zen = vec3(0.012, 0.02, 0.045);
        vec3 hor = vec3(0.135, 0.082, 0.038);
        vec3 low = vec3(0.03, 0.018, 0.01);
        vec3 col = mix(hor, zen, pow(clamp(smoothstep(-0.06, 0.55, h), 0.0, 1.0), 0.75));
        col = mix(low, col, smoothstep(-0.28, 0.0, h));
        vec2 dxz = normalize(d.xz);
        vec2 sxz = normalize(uSunDir.xz);
        float glow = pow(max(0.0, dot(dxz, sxz)), 3.0) *
          (1.0 - smoothstep(0.0, 0.38, abs(h)));
        col += vec3(0.45, 0.24, 0.07) * glow * 0.5;
        gl_FragColor = vec4(col, 1.0);
      }`
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(255, 24, 14), skyMat);
  sky.renderOrder = -10;
  group.add(sky);

  // ---------------- terrain: benches + ground ----------------
  const earth = new Bucket(rng);
  const benchSpecs = [
    { size: 22, top: -2.15, color: 0x463015 },
    { size: 29, top: -2.8, color: 0x3a2812 },
    { size: 38, top: -3.5, color: 0x2e1f0e }
  ];
  for (const b of benchSpecs) {
    earth.box(b.size, 0.65, b.size, 0, b.top - 0.325, 0, b.color, { jitter: 0.05 });
  }
  // Working pads under the structures (level the footing visually)
  earth.box(6.4, 0.3, 6.4, -15.5, -3.5 + 0.15, -9.5, 0x513a20, { jitter: 0.06 }); // headframe pad (bench 6 top)
  earth.box(13, 0.3, 10, -26.5, GROUND_Y + 0.15, -28.5, 0x3d2a14, { jitter: 0.06 }); // shed pad
  earth.box(5.6, 0.3, 5.6, 17, GROUND_Y + 0.15, -28, 0x3d2a14, { jitter: 0.06 }); // tower pad
  const earthMesh = earth.build(matEarth);
  if (earthMesh) group.add(earthMesh);

  // Ground disc with baked UV repeat + radial darkening
  {
    const geo = new THREE.CircleGeometry(245, 56);
    geo.rotateX(-Math.PI / 2);
    const uv = geo.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 44, uv.getY(i) * 44);
    const pos = geo.attributes.position;
    const colArr = new Float32Array(pos.count * 3);
    const cIn = new THREE.Color(0xffffff);
    const cOut = new THREE.Color(0x4a4038);
    const tmp = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const r = Math.hypot(pos.getX(i), pos.getZ(i));
      const f = THREE.MathUtils.smoothstep(r, 60, 230);
      tmp.copy(cIn).lerp(cOut, f);
      colArr[i * 3] = tmp.r; colArr[i * 3 + 1] = tmp.g; colArr[i * 3 + 2] = tmp.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colArr, 3));
    const ground = new THREE.Mesh(geo, matGround);
    ground.position.y = GROUND_Y;
    group.add(ground);
  }

  // ---------------- haul roads (dirt ribbons on the benches) ----------------
  const roadParts = [];
  function road(w, l, x, y, z, ry, rampTilt = 0) {
    const g = new THREE.PlaneGeometry(w, l);
    const uv = g.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * (w / 3.2), uv.getY(i) * (l / 3.2));
    g.applyMatrix4(mat4(x, y, z, -Math.PI / 2 + rampTilt, ry, 0, 1));
    roadParts.push(g.index ? g.toNonIndexed() : g);
  }
  // bench-top strips along the far (-z) edge
  road(20, 1.8, 0, -2.15 + 0.02, -10.1, 0);
  road(27, 1.8, 0, -2.8 + 0.02, -13.6, 0);
  road(36, 1.9, 0, -3.5 + 0.02, -18.05, 0);
  // switchback ramps on the -z faces (x = 5.5)
  road(2.6, 3.0, 5.5, -1.87, -9.6, 0, -0.187);
  road(2.6, 3.6, 5.5, -2.47, -12.75, 0, -0.183);
  road(2.6, 4.6, 5.5, -3.15, -16.7, 0, -0.154);
  // ground roads: south (toward camera, fades under the frame) + to the shed
  road(4.6, 64, 3, GROUND_Y + 0.02, 51, 0.05);
  road(4.2, 26, -35, GROUND_Y + 0.02, -41, -0.72);
  // rail ballast strip (under the east rail line)
  road(1.8, 17.5, 10.2, -2.15 + 0.015, 0, 0);
  {
    const merged = mergeGeometries(roadParts, false);
    const roads = new THREE.Mesh(merged, matRoad);
    group.add(roads);
  }

  // ---------------- mountain ridge ring (silhouettes) ----------------
  {
    const mBucket = new Bucket(rng);
    for (let i = 0; i < 13; i++) {
      const a = (i / 13) * Math.PI * 2 + rng() * 0.3;
      const r = 135 + rng() * 60;
      const h = 20 + rng() * 32;
      const rad = 17 + rng() * 22;
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      mBucket.cone(rad, h, 5 + Math.floor(rng() * 3), x, GROUND_Y + h / 2 - 2.5, z,
        0x120c07, { jitter: 0.22, ry: rng() * Math.PI });
    }
    // nearer ridge for parallax — kept beyond the wide pull-back's
    // working area and sunk deep, so a cone never reads as a floating
    // slab against the ground disc
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2 + 0.45 + rng() * 0.3;
      const r = 118 + rng() * 22;
      const h = 8 + rng() * 6;
      const rad = 10 + rng() * 8;
      mBucket.cone(rad, h, 6, Math.cos(a) * r, GROUND_Y + h / 2 - 3.2, Math.sin(a) * r,
        0x0e0a06, { jitter: 0.18, ry: rng() * Math.PI });
    }
    const mat = new THREE.MeshBasicMaterial({ vertexColors: true, fog: true });
    const mountains = mBucket.build(mat);
    if (mountains) group.add(mountains);
  }

  // ---------------- shared structure buckets ----------------
  const metal = new Bucket(rng);     // steel: headframe, truss, rails, pipes
  const metalTex = new Bucket(rng);  // plated: shed, silo, water tank
  const wood = new Bucket(rng);      // timber: annex, cart bodies, housings
  const glow = new Bucket(rng);      // lit windows + lamp heads (basic mat)
  const STEEL = 0x4c4038;
  const STEEL_DARK = 0x37302a;
  const RUST = 0x6e4526;

  // ---------------- headframe (west bench) ----------------
  {
    const cx = -15.5, cz = -9.5, base = -3.5 + 0.3; // pad top
    const H = 10.4;
    const b = 1.75, t = 0.78; // leg spread base / top
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      metal.beam(
        { x: cx + sx * b, y: base, z: cz + sz * b },
        { x: cx + sx * t, y: base + H, z: cz + sz * t },
        0.17, STEEL, { jitter: 0.05 });
    }
    // X braces on all four faces, three tiers
    for (let tier = 0; tier < 3; tier++) {
      const y0 = base + (H / 3) * tier + 0.15;
      const y1 = base + (H / 3) * (tier + 1) - 0.15;
      const s0 = b + (t - b) * (tier / 3);
      const s1 = b + (t - b) * ((tier + 1) / 3);
      for (const face of [0, 1, 2, 3]) {
        const rot = face * Math.PI / 2;
        const ca = Math.cos(rot), sa = Math.sin(rot);
        const P = (lx, y, s) => ({ x: cx + lx * ca + s * sa, y, z: cz - lx * sa + s * ca });
        // face plane at local z = +s, braces run along local x
        metal.beam(P(-s0, y0, s0), P(s1, y1, s1), 0.07, STEEL_DARK);
        metal.beam(P(s0, y0, s0), P(-s1, y1, s1), 0.07, STEEL_DARK);
      }
    }
    // top housing + roof
    metalTex.box(2.7, 1.5, 2.7, cx, base + H + 0.75, cz, 0x8a7a68, { jitter: 0.05, uvScale: 1.2 });
    metal.box(3.1, 0.18, 3.1, cx, base + H + 1.6, cz, STEEL_DARK);
    // sheave wheel (torus + spokes) on the pit-facing side
    {
      const wheel = new THREE.TorusGeometry(1.02, 0.1, 8, 24);
      metal.add(wheel, mat4(cx + 1.05, base + H + 0.55, cz, 0, Math.PI / 2, 0), 0x2e2824);
      for (let i = 0; i < 3; i++) {
        metal.box(0.07, 1.9, 0.07, cx + 1.05, base + H + 0.55, cz,
          STEEL_DARK, { rz: 0, rx: (i * Math.PI) / 3, ry: Math.PI / 2 });
      }
    }
    // cable down to the shaft collar
    metal.cyl(0.03, 0.03, H - 0.4, 5, cx + 1.05, base + (H - 0.4) / 2 + 0.2, cz, 0x1c1a18);
    earthCollar(metal, cx + 1.05, base, cz);
    function earthCollar(bucket, x, y, z) {
      bucket.cyl(1.3, 1.45, 0.3, 14, x, y + 0.15, z, 0x2c2015, { jitter: 0.05 });
      bucket.cyl(0.95, 0.95, 0.34, 14, x, y + 0.16, z, 0x060505);
    }
    // annex hut beside the frame
    wood.box(2.3, 1.7, 1.9, cx + 3.4, base + 0.85, cz + 1.2, 0x9a7a52, { jitter: 0.06, uvScale: 1.1 });
    wood.box(2.6, 0.14, 2.2, cx + 3.4, base + 1.78, cz + 1.2, 0x6e5636, { uvScale: 1.1 });
    glow.box(0.5, 0.6, 0.06, cx + 3.4, base + 1.0, cz + 2.16, 0xffc37a);
  }

  // ---------------- conveyor: pit rim -> processing shed ----------------
  const convA = V3(-8.8, -1.5, -8.8);          // tail, above bench 4
  const convB = V3(-24.3, 2.3, -26.2);         // head, over the shed roof
  const convDir = V3(0, 0, 0).subVectors(convB, convA);
  const convLen = convDir.length();
  convDir.normalize();
  const convUp = V3(0, 1, 0);
  const convSide = V3(0, 0, 0).crossVectors(convDir, convUp).normalize();
  const convTrueUp = V3(0, 0, 0).crossVectors(convSide, convDir).normalize();
  const convQuat = new THREE.Quaternion().setFromRotationMatrix(
    new THREE.Matrix4().makeBasis(convSide, convTrueUp, convDir));

  const conveyor = new THREE.Group();
  conveyor.position.copy(convA);
  conveyor.quaternion.copy(convQuat);
  group.add(conveyor);

  // belt (own mesh — its canvas texture scrolls in update())
  let beltTex;
  {
    const cv = document.createElement('canvas');
    cv.width = 128; cv.height = 128;
    const g2 = cv.getContext('2d');
    g2.fillStyle = '#221a13';
    g2.fillRect(0, 0, 128, 128);
    g2.fillStyle = '#3a2d1f';
    for (let i = -1; i < 3; i++) {
      g2.beginPath();
      g2.moveTo(0, i * 64 + 10);
      g2.lineTo(64, i * 64 + 38);
      g2.lineTo(128, i * 64 + 10);
      g2.lineTo(128, i * 64 + 30);
      g2.lineTo(64, i * 64 + 58);
      g2.lineTo(0, i * 64 + 30);
      g2.closePath();
      g2.fill();
    }
    g2.fillStyle = 'rgba(0,0,0,0.25)';
    g2.fillRect(0, 0, 10, 128);
    g2.fillRect(118, 0, 10, 128);
    beltTex = new THREE.CanvasTexture(cv);
    beltTex.wrapS = beltTex.wrapT = THREE.RepeatWrapping;
    beltTex.repeat.set(1, convLen / 2.4); // v runs along the belt's length
    beltTex.colorSpace = THREE.SRGBColorSpace;
    const beltMat = new THREE.MeshStandardMaterial({
      map: beltTex, roughness: 0.92, metalness: 0.05
    });
    const belt = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.09, convLen), beltMat);
    belt.position.set(0, 0, convLen / 2);
    conveyor.add(belt);
    // truss chords + slats under the belt (local space, merged as one)
    const truss = new Bucket(rng);
    for (const sx of [-0.58, 0.58]) {
      truss.box(0.09, 0.3, convLen, sx, -0.32, convLen / 2, STEEL, {});
      truss.box(0.09, 0.09, convLen, sx, -0.05, convLen / 2, STEEL_DARK, {});
    }
    for (let i = 0; i <= 10; i++) {
      const z = (i / 10) * convLen;
      truss.box(1.25, 0.07, 0.07, 0, -0.32, z, STEEL_DARK, {});
    }
    const trussMesh = truss.build(matMetal);
    if (trussMesh) conveyor.add(trussMesh);
  }
  // support A-frames (world space, feet on the local surface)
  for (const tt of [0.3, 0.55, 0.8]) {
    const p = V3(0, 0, 0).copy(convA).addScaledVector(convDir, convLen * tt);
    const footY = surfY(p.x, p.z);
    for (const s of [-1, 1]) {
      const foot = V3(p.x + convSide.x * 0.85 * s, footY, p.z + convSide.z * 0.85 * s);
      const top = V3(p.x + convSide.x * 0.5 * s, p.y - 0.35, p.z + convSide.z * 0.5 * s);
      metal.beam(foot, top, 0.11, STEEL, {});
    }
    metal.beam(
      { x: p.x - convSide.x * 0.85, y: footY + 0.12, z: p.z - convSide.z * 0.85 },
      { x: p.x + convSide.x * 0.85, y: footY + 0.12, z: p.z + convSide.z * 0.85 },
      0.08, STEEL_DARK, {});
  }
  // discharge chute at the head
  metal.box(0.9, 1.6, 0.9, convB.x, convB.y - 0.9, convB.z, STEEL_DARK, { jitter: 0.04 });
  // tail housing at the rim
  wood.box(1.7, 1.1, 1.7, convA.x, convA.y - 0.35, convA.z, 0x8a6a44, { jitter: 0.05, uvScale: 1.1 });

  // ore lumps riding the belt (instanced, param-driven in update())
  const LUMPS = 16;
  const lumpMesh = new THREE.InstancedMesh(
    new THREE.DodecahedronGeometry(0.16, 0), matRockTex, LUMPS);
  lumpMesh.frustumCulled = false;
  const lumpSeed = [];
  for (let i = 0; i < LUMPS; i++) {
    lumpSeed.push({
      off: (rng() - 0.5) * 0.5,
      scale: 0.6 + rng() * 0.9,
      rot: rng() * Math.PI * 2
    });
  }
  group.add(lumpMesh);

  // ---------------- processing shed + silo + chimney ----------------
  {
    const cx = -26.5, cz = -28.5, gy = GROUND_Y + 0.3; // pad top
    metalTex.box(11, 5.6, 8, cx, gy + 2.8, cz, 0x9a8a76, { jitter: 0.04, uvScale: 2.2 });
    // single-pitch roof slab
    metalTex.box(11.9, 0.22, 8.9, cx, gy + 5.85, cz, 0x7a6a58, { rz: 0.055, uvScale: 2.2 });
    // annex (timber) on the pit side
    wood.box(4.2, 2.7, 5, cx + 7.6, gy + 1.35, cz + 0.8, 0x9a7a52, { jitter: 0.05, uvScale: 1.4 });
    wood.box(4.6, 0.16, 5.4, cx + 7.6, gy + 2.85, cz + 0.8, 0x6e5636, { uvScale: 1.2 });
    // door + windows on the pit-facing (+x) and camera (+z) faces
    metal.box(1.5, 2.7, 0.1, cx + 5.53, gy + 1.35, cz - 1.6, 0x17110c, {});
    for (const wz of [-2.6, 0.4, 2.8]) {
      glow.box(0.07, 1.05, 0.95, cx + 5.53, gy + 3.4, cz + wz, 0xffc37a);
    }
    for (const wx of [-3.4, 1.8]) {
      glow.box(0.95, 1.05, 0.07, wx + cx, gy + 3.4, cz + 4.03, 0xffc37a);
    }
    // chimney with a cap
    metal.cyl(0.55, 0.68, 5.4, 10, cx - 4, gy + 5.6 + 2.2, cz - 2.5, RUST, { jitter: 0.05 });
    metal.cyl(0.72, 0.72, 0.3, 10, cx - 4, gy + 5.6 + 4.95, cz - 2.5, STEEL_DARK, {});
    // silo beside the shed
    metalTex.cyl(1.7, 1.7, 7, 14, cx + 5.7, gy + 3.5, cz - 4.3, 0xa89a86, { jitter: 0.03, uvScale: 1.6 });
    metal.cone(1.95, 1.3, 14, cx + 5.7, gy + 7.65, cz - 4.3, 0x6a6f75, {});
    metal.beam({ x: cx + 5.7 - 1.2, y: gy, z: cz - 4.3 }, { x: cx + 5.7 - 1.2, y: gy + 1.2, z: cz - 4.3 }, 0.09, STEEL_DARK, {});
  }
  const chimneyTop = V3(-30.5, GROUND_Y + 0.3 + 5.6 + 5.1, -31);

  // ---------------- water tower (east, far side) ----------------
  {
    const cx = 17, cz = -28, gy = GROUND_Y + 0.3;
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      metal.beam(
        { x: cx + sx * 1.6, y: gy, z: cz + sz * 1.6 },
        { x: cx + sx * 1.35, y: gy + 7.4, z: cz + sz * 1.35 },
        0.13, STEEL, {});
    }
    for (let tier = 0; tier < 2; tier++) {
      const y0 = gy + 0.4 + tier * 3.4;
      const y1 = y0 + 3.2;
      const s0 = 1.6 - 0.25 * (tier / 2), s1 = 1.6 - 0.25 * ((tier + 1) / 2);
      metal.beam({ x: cx - s0, y: y0, z: cz - 1.55 }, { x: cx + s1, y: y1, z: cz - 1.55 }, 0.06, STEEL_DARK, {});
      metal.beam({ x: cx + s0, y: y0, z: cz - 1.55 }, { x: cx - s1, y: y1, z: cz - 1.55 }, 0.06, STEEL_DARK, {});
      metal.beam({ x: cx - s0, y: y0, z: cz + 1.55 }, { x: cx + s1, y: y1, z: cz + 1.55 }, 0.06, STEEL_DARK, {});
      metal.beam({ x: cx + s0, y: y0, z: cz + 1.55 }, { x: cx - s1, y: y1, z: cz + 1.55 }, 0.06, STEEL_DARK, {});
    }
    metalTex.cyl(2.3, 2.3, 3.4, 16, cx, gy + 7.4 + 1.7, cz, 0x8a7a66, { jitter: 0.03, uvScale: 1.8 });
    metal.cone(2.6, 1.5, 16, cx, gy + 7.4 + 3.4 + 0.75, cz, STEEL_DARK, {});
    metal.cyl(0.09, 0.09, 2.2, 6, cx + 2.0, gy + 6.2, cz, STEEL_DARK, {});
  }

  // ---------------- rail spur + mine carts (east bench) ----------------
  const RAIL_X = 10.2, RAIL_Y = -2.15, RAIL_Z = 8;
  for (const s of [-0.34, 0.34]) {
    metal.box(0.07, 0.07, RAIL_Z * 2 + 0.6, RAIL_X + s, RAIL_Y + 0.13, 0, 0x8a8d90, {});
  }
  // parked carts (merged): body + heap; wheels into metal
  function parkedCart(z) {
    wood.box(0.95, 0.52, 1.3, RAIL_X, RAIL_Y + 0.42, z, 0xa8845c, { jitter: 0.05, uvScale: 0.9 });
    earthHeap(z);
    for (const dx of [-0.32, 0.32]) for (const dz of [-0.45, 0.45]) {
      metal.cyl(0.16, 0.16, 0.07, 10, RAIL_X + dx, RAIL_Y + 0.16, z + dz, 0x2c2c30, { rx: Math.PI / 2 });
    }
  }
  function earthHeap(z) {
    // dark ore load in a parked cart (earth bucket declared later is not
    // in scope here — use the wood bucket with an ore-dark tint instead)
    wood.cone(0.42, 0.34, 8, RAIL_X, RAIL_Y + 0.78, z, 0x2e1c0e, { jitter: 0.08 });
  }
  parkedCart(-5.6);
  parkedCart(6.2);

  // the one moving cart (small group, trundles on the spur in update())
  const cart = new THREE.Group();
  {
    // own material: matWoodTex expects vertex colours (bucket geometry);
    // a bare BoxGeometry has none and would render black
    const matCartWood = new THREE.MeshStandardMaterial({ color: 0xa8845c, roughness: 0.9 });
    loadTex('wood.jpg', matCartWood);
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.52, 1.3), matCartWood);
    body.position.y = 0.42;
    const heap = new THREE.Mesh(new THREE.ConeGeometry(0.42, 0.34, 8),
      new THREE.MeshStandardMaterial({ color: 0x2e1c0e, roughness: 1 }));
    heap.position.y = 0.8;
    heap.scale.z = 1.5;
    const frame = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.1, 1.15),
      new THREE.MeshStandardMaterial({ color: 0x37302a, roughness: 0.55, metalness: 0.65 }));
    frame.position.y = 0.14;
    cart.add(frame, body, heap);
    cart.position.set(RAIL_X, RAIL_Y, 0);
    group.add(cart);
  }

  // ---------------- pipe run: shed -> off-frame west ----------------
  metal.cyl(0.2, 0.2, 9, 8, -35.5, GROUND_Y + 0.55, -30.5, RUST, { rz: Math.PI / 2 - 0.06, jitter: 0.04 });
  metal.cyl(0.2, 0.2, 8, 8, -43, GROUND_Y + 0.9, -32.5, RUST, { rz: Math.PI / 2 - 0.12, jitter: 0.04 });
  metal.cyl(0.16, 0.16, 2.6, 8, -31.8, GROUND_Y + 1.6, -29.8, RUST, { jitter: 0.04 });
  for (const px of [-33.5, -38, -42.5]) {
    metal.box(0.18, 0.8, 0.5, px, GROUND_Y + 0.4, -31.2 - (px + 33.5) * 0.18, STEEL_DARK, {});
  }

  // ---------------- stockpiles (ORE) + spoil heaps ----------------
  const pileSpots = [];
  {
    const piles = [
      { x: -20, z: -21.5, r: 3.1, h: 2.3 },
      { x: -31, z: -20, r: 2.4, h: 1.8 },
      { x: -13.5, z: -6, r: 1.6, h: 1.35 }
    ];
    for (const p of piles) {
      const y = surfY(p.x, p.z);
      const pile = new THREE.Mesh(new THREE.ConeGeometry(p.r, p.h, 18), matPile);
      pile.position.set(p.x, y + p.h / 2 - 0.05, p.z);
      group.add(pile);
      pileSpots.push({ x: p.x, y: y + p.h - 0.05, z: p.z, r: p.r, h: p.h, baseY: y });
    }
    // spoil heaps — flat, grey-brown, far side (earth bucket, rock tint)
    const spoil = [
      { x: 27, z: -16, r: 9, h: 3.6 },
      { x: 40, z: 6, r: 12, h: 4.6 },
      { x: -40, z: 16, r: 10, h: 3.8 }
    ];
    for (const s of spoil) {
      earth.cone(s.r, s.h, 14, s.x, surfY(s.x, s.z) + s.h / 2 - 0.1, s.z,
        0x4a3826, { jitter: 0.14 });
    }
    const spoilMesh = earth.build(matEarth);
    if (spoilMesh) group.add(spoilMesh);
  }

  // ---------------- lamp posts around the rim ----------------
  const lampHeads = [];
  {
    const spots = [
      [6.25, -0.5, 6.25], [-6.25, -0.5, 6.25], [6.25, -0.5, -6.25], [-6.25, -0.5, -6.25],
      [6.25, -0.5, 0], [-6.25, -0.5, 0], [0, -0.5, 6.25],
      [-7.9, -1.6, -7.9], [7.9, -1.6, -7.9]
    ];
    for (const [x, y, z] of spots) {
      metal.cyl(0.045, 0.06, 2.5, 6, x, y + 1.25, z, STEEL_DARK, {});
      metal.box(0.2, 0.07, 0.2, x, y + 2.52, z, STEEL_DARK, {});
      glow.box(0.15, 0.11, 0.15, x, y + 2.44, z, 0xffd9a0);
      lampHeads.push({ x, y: y + 2.44, z });
    }
  }

  // ---------------- rail sleepers (merged into the wood bucket) ----
  for (let i = 0; i < 19; i++) {
    wood.box(1.15, 0.07, 0.26, RAIL_X, RAIL_Y + 0.035, -8.1 + i * 0.9,
      0x7a5c38, { jitter: 0.07, uvScale: 0.7 });
  }

  // ---------------- build the merged structure buckets ----------------
  const matGlow = new THREE.MeshBasicMaterial({ vertexColors: true });
  for (const [bucket, mat] of [[metal, matMetal], [metalTex, matMetalTex], [wood, matWoodTex], [glow, matGlow]]) {
    const mesh = bucket.build(mat);
    if (mesh) group.add(mesh);
  }

  // ---------------- instanced scatter: rocks, crates, barrels --------
  const keepOuts = [
    { x: 0, z: 0, r: 10.6 },        // the pit itself
    { x: -15.5, z: -9.5, r: 4.4 },  // headframe pad
    { x: -26.5, z: -28.5, r: 8.6 },// shed pad
    { x: 17, z: -28, r: 4.2 }       // water tower pad
  ];
  function clearOf(x, z) {
    for (const k of keepOuts) {
      if (Math.hypot(x - k.x, z - k.z) < k.r) return false;
    }
    if (Math.abs(x - RAIL_X) < 1.4 && Math.abs(z) < 9.6) return false; // rail strip
    // conveyor corridor (segment A->B in XZ)
    const ax = convA.x, az = convA.z, bx = convB.x, bz = convB.z;
    const abx = bx - ax, abz = bz - az;
    const tt = Math.max(0, Math.min(1, ((x - ax) * abx + (z - az) * abz) / (abx * abx + abz * abz)));
    if (Math.hypot(x - (ax + abx * tt), z - (az + abz * tt)) < 2.4) return false;
    return true;
  }
  function scatterPos(minR, maxR) {
    for (let tries = 0; tries < 24; tries++) {
      const a = rng() * Math.PI * 2;
      const r = minR + rng() * (maxR - minR);
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      if (clearOf(x, z)) return { x, z };
    }
    return null;
  }
  const dummy = new THREE.Object3D();

  // rocks — instanced dodecahedra scattered over benches and ground
  {
    const rocks = new THREE.InstancedMesh(new THREE.DodecahedronGeometry(0.3, 0), matRockTex, 60);
    let placed = 0;
    for (let i = 0; i < 60; i++) {
      const p = scatterPos(9.5, 46);
      if (!p) continue;
      const s = 0.35 + rng() * 1.3;
      dummy.position.set(p.x, surfY(p.x, p.z) + 0.06 * s, p.z);
      dummy.rotation.set(rng() * 0.6, rng() * Math.PI * 2, rng() * 0.6);
      dummy.scale.set(s, s * (0.55 + rng() * 0.4), s);
      dummy.updateMatrix();
      rocks.setMatrixAt(placed++, dummy.matrix);
    }
    rocks.count = placed;
    rocks.frustumCulled = false;
    group.add(rocks);
  }
  // crates — instanced, clustered near the working structures
  {
    const matCrate = new THREE.MeshStandardMaterial({ color: 0xb08c5a, roughness: 0.9 });
    loadTex('wood.jpg', matCrate);
    const crates = new THREE.InstancedMesh(new THREE.BoxGeometry(0.62, 0.62, 0.62), matCrate, 16);
    const anchors = [
      [-19.5, -25.5], [-18.6, -24.6], [-19.2, -26.4], [-11.8, -6.4],
      [-12.6, -7.1], [13.5, -24.5], [12.7, -25.3], [-33.5, -24.8],
      [8.6, 5.4], [8.6, -6.1], [-8.2, -13.8], [14.8, -13.2],
      [-24.5, -17.5], [21.5, -9.5], [-17.8, -17.9], [7.4, 12.8]
    ];
    anchors.forEach(([ax, az], i) => {
      const x = ax + (rng() - 0.5) * 0.5;
      const z = az + (rng() - 0.5) * 0.5;
      const stacked = i % 5 === 4;
      dummy.position.set(x, surfY(x, z) + 0.31 + (stacked ? 0.62 : 0), z);
      dummy.rotation.set(0, rng() * Math.PI, 0);
      dummy.scale.setScalar(0.85 + rng() * 0.4);
      dummy.updateMatrix();
      crates.setMatrixAt(i, dummy.matrix);
    });
    crates.frustumCulled = false;
    group.add(crates);
  }
  // barrels — instanced rusted cylinders near shed and pipes
  {
    const matBarrel = new THREE.MeshStandardMaterial({ color: 0x74522e, roughness: 0.55, metalness: 0.55 });
    const barrels = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.26, 0.26, 0.72, 10), matBarrel, 12);
    const anchors = [
      [-21.3, -33.6], [-20.6, -33.9], [-21.0, -32.9], [-30.9, -24.3],
      [-31.6, -24.0], [-13.1, -12.9], [15.9, -24.9], [-35.8, -27.6],
      [9.3, 7.6], [-18.9, -22.8], [24.8, -21.5], [-28.4, -34.6]
    ];
    anchors.forEach(([ax, az], i) => {
      const x = ax + (rng() - 0.5) * 0.4;
      const z = az + (rng() - 0.5) * 0.4;
      dummy.position.set(x, surfY(x, z) + 0.36, z);
      dummy.rotation.set(0, rng() * Math.PI, 0);
      dummy.scale.setScalar(0.9 + rng() * 0.25);
      dummy.updateMatrix();
      barrels.setMatrixAt(i, dummy.matrix);
    });
    barrels.frustumCulled = false;
    group.add(barrels);
  }

  // ---------------- atmosphere: points systems ----------------
  const animatedMats = [];

  // stars — high in the dome, gentle twinkle
  {
    const pos = [], ph = [], sz = [];
    for (let i = 0; i < 260; i++) {
      const a = rng() * Math.PI * 2;
      const y = 40 + rng() * 180;
      const r = Math.sqrt(Math.max(0, 235 * 235 - y * y)) * (0.55 + rng() * 0.4);
      pos.push(Math.cos(a) * r, y, Math.sin(a) * r);
      ph.push(rng());
      sz.push(1.6 + rng() * 2.6);
    }
    const m = pointsMaterial({
      blending: THREE.AdditiveBlending,
      vertexBody: { main: 'vAlpha = 0.5 + 0.5 * sin(t * (0.3 + aPhase * 0.7) + aPhase * 43.0);' },
      fragBody: 'gl_FragColor = vec4(vec3(0.82, 0.86, 1.0), vAlpha * fall * 0.8);'
    });
    animatedMats.push(m);
    group.add(pointsCloud(pos, ph, sz, m));
  }
  // lamp glow — one soft halo per lamp head, subtly flickering
  {
    const pos = [], ph = [], sz = [];
    for (const l of lampHeads) {
      pos.push(l.x, l.y, l.z);
      ph.push(rng());
      sz.push(30 + rng() * 8);
    }
    const m = pointsMaterial({
      blending: THREE.AdditiveBlending,
      vertexBody: {
        main: 'vAlpha = 0.34 + 0.05 * sin(t * 11.0 + aPhase * 47.0) * sin(t * 5.3 + aPhase * 29.0);'
      },
      fragBody: 'gl_FragColor = vec4(vec3(1.0, 0.74, 0.4), vAlpha * fall);'
    });
    animatedMats.push(m);
    group.add(pointsCloud(pos, ph, sz, m));
  }
  // ORE glints — sparkles on the stockpile cones (governor-dimmable)
  let glintMat;
  {
    const pos = [], ph = [], sz = [];
    for (const p of pileSpots) {
      for (let i = 0; i < 26; i++) {
        const a = rng() * Math.PI * 2;
        const f = Math.pow(rng(), 0.7); // bias toward the apex
        const rr = p.r * (1 - f) * 0.92;
        pos.push(p.x + Math.cos(a) * rr, p.baseY + p.h * f + 0.06, p.z + Math.sin(a) * rr);
        ph.push(rng());
        sz.push(2.2 + rng() * 2.8);
      }
    }
    glintMat = pointsMaterial({
      blending: THREE.AdditiveBlending,
      extraUniforms: { uDim: { value: 1 } },
      vertexBody: {
        decls: 'uniform float uDim;',
        main: 'float tw = 0.5 + 0.5 * sin(t * 2.3 + aPhase * 83.0); vAlpha = pow(tw, 9.0) * uDim;'
      },
      fragBody: 'gl_FragColor = vec4(vec3(1.0, 0.8, 0.38), vAlpha * fall);'
    });
    animatedMats.push(glintMat);
    group.add(pointsCloud(pos, ph, sz, glintMat));
  }
  // dust motes — drifting over the pit and benches, catching the light
  let dustGeo;
  const DUST_N = 240;
  {
    const pos = [], ph = [], sz = [];
    for (let i = 0; i < DUST_N; i++) {
      const a = rng() * Math.PI * 2;
      const r = 4 + rng() * 30;
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      pos.push(x, surfY(x, z) + 0.4 + rng() * 3.4, z);
      ph.push(rng());
      sz.push(1.4 + rng() * 2.4);
    }
    const m = pointsMaterial({
      blending: THREE.AdditiveBlending,
      vertexBody: {
        main: `p.x += sin(t * 0.11 + aPhase * 31.0) * 1.5;
               p.y += sin(t * 0.07 + aPhase * 17.0) * 0.5;
               p.z += cos(t * 0.09 + aPhase * 23.0) * 1.5;
               vAlpha = 0.13 + 0.05 * sin(t * 0.6 + aPhase * 51.0);`
      },
      fragBody: 'gl_FragColor = vec4(vec3(1.0, 0.84, 0.58), vAlpha * fall);'
    });
    animatedMats.push(m);
    const cloud = pointsCloud(pos, ph, sz, m);
    dustGeo = cloud.geometry;
    group.add(cloud);
  }
  // chimney smoke — slow rise, widening drift, fading out
  let smokePts;
  {
    const pos = [], ph = [], sz = [];
    for (let i = 0; i < 14; i++) {
      pos.push(chimneyTop.x, chimneyTop.y, chimneyTop.z);
      ph.push(rng());
      sz.push(16 + rng() * 14);
    }
    const m = pointsMaterial({
      blending: THREE.NormalBlending,
      vertexBody: {
        main: `float rise = mod(t * 0.55 + aPhase * 9.0, 8.0);
               p.y += rise;
               p.x += rise * 0.24 * sin(aPhase * 41.0) + rise * rise * 0.03;
               p.z += rise * 0.2 * cos(aPhase * 33.0);
               vAlpha = (1.0 - rise / 8.0) * 0.15;`
      },
      fragBody: 'gl_FragColor = vec4(vec3(0.42, 0.37, 0.32), vAlpha * fall);'
    });
    animatedMats.push(m);
    smokePts = pointsCloud(pos, ph, sz, m);
    group.add(smokePts);
  }

  if (scene) scene.add(group);

  // ---------------- ambient animation ----------------
  const lumpM = new THREE.Matrix4();
  const lumpQ = new THREE.Quaternion();
  const lumpP = V3(0, 0, 0);
  const lumpS = V3(1, 1, 1);

  function update(dt, t) {
    if (beltTex) beltTex.offset.y = -((t * 0.5) % 1);
    // ore lumps ride tail -> head, then loop
    for (let i = 0; i < LUMPS; i++) {
      const seed = lumpSeed[i];
      const f = (i / LUMPS + t * 0.045) % 1;
      lumpP.copy(convA).addScaledVector(convDir, f * convLen)
        .addScaledVector(convSide, seed.off)
        .addScaledVector(convTrueUp, 0.17);
      lumpQ.copy(convQuat);
      lumpS.setScalar(seed.scale);
      lumpM.compose(lumpP, lumpQ, lumpS);
      lumpMesh.setMatrixAt(i, lumpM);
    }
    lumpMesh.instanceMatrix.needsUpdate = true;
    // the one trundling cart on the east spur
    cart.position.z = 2.2 * Math.sin(t * 0.11);
    cart.rotation.x = 0.01 * Math.sin(t * 2.3);
    for (const m of animatedMats) m.uniforms.uTime.value = t;
  }

  // Governor hook: 0 = full, 1 = reduced (dust thinned, glints dimmed),
  // 2 = minimal (dust/glints/smoke hidden — facts never degrade).
  function setQuality(level) {
    if (dustGeo) dustGeo.setDrawRange(0, level >= 2 ? 0 : level === 1 ? Math.floor(DUST_N * 0.45) : DUST_N);
    if (glintMat) glintMat.uniforms.uDim.value = level >= 2 ? 0 : level === 1 ? 0.55 : 1;
    if (smokePts) smokePts.visible = level < 2;
  }

  return { group, update, setQuality };
}
