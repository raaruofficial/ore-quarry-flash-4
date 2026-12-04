import * as THREE from 'three';

export function createParticles(scene, capacity = 6000) {
  const positions = new Float32Array(capacity * 3);
  const colors = new Float32Array(capacity * 3);

  for (let i = 0; i < capacity; i++) {
    positions[i * 3 + 1] = -999;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  const material = new THREE.PointsMaterial({
    size: 1,
    vertexColors: true,
    sizeAttenuation: true,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending
  });

  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  scene.add(points);

  const velX = new Float32Array(capacity);
  const velY = new Float32Array(capacity);
  const velZ = new Float32Array(capacity);
  const age = new Float32Array(capacity);
  const life = new Float32Array(capacity);
  const grav = new Float32Array(capacity);
  const alive = new Uint8Array(capacity);

  let cursor = 0;
  let countScale = 1;

  function spawnBurst(opts = {}) {
    const {
      x = 0,
      y = 0,
      z = 0,
      count = 0,
      color = new THREE.Color(1, 1, 1),
      speed = 5,
      up = 5,
      spread = 2,
      life: lifeHint = 1,
      size = 1,
      gravity = 5
    } = opts;

    material.size = size;

    let n = count >= 1 ? Math.max(1, Math.round(count * countScale)) : 0;
    if (n <= 0) return;
    n = Math.min(n, capacity);

    const baseColor = new THREE.Color(color);
    const vyMin = up * 0.4;
    let spawned = 0;

    for (let scanned = 0; scanned < capacity && spawned < n; scanned++) {
      const i = (cursor + scanned) % capacity;
      if (alive[i]) continue;

      let vx = (Math.random() * 2 - 1) * spread;
      let vz = (Math.random() * 2 - 1) * spread;
      let vy = up * (0.55 + Math.random() * 0.7);

      const h = Math.sqrt(vx * vx + vz * vz);
      if (h > speed && h > 0) {
        const s = speed / h;
        vx *= s;
        vz *= s;
      }
      if (vy < vyMin) vy = vyMin;

      const i3 = i * 3;
      positions[i3] = x;
      positions[i3 + 1] = y;
      positions[i3 + 2] = z;

      velX[i] = vx;
      velY[i] = vy;
      velZ[i] = vz;
      age[i] = 0;
      life[i] = lifeHint * (0.6 + Math.random() * 0.7);
      grav[i] = gravity;
      alive[i] = 1;

      const jitter = 0.75 + Math.random() * 0.45;
      colors[i3] = baseColor.r * jitter;
      colors[i3 + 1] = baseColor.g * jitter;
      colors[i3 + 2] = baseColor.b * jitter;

      spawned++;
    }

    cursor = (cursor + spawned) % capacity;
    geometry.attributes.position.needsUpdate = true;
    geometry.attributes.color.needsUpdate = true;
  }

  function update(dtSec) {
    for (let i = 0; i < capacity; i++) {
      if (!alive[i]) continue;

      age[i] += dtSec;

      if (age[i] >= life[i]) {
        alive[i] = 0;
        positions[i * 3 + 1] = -999;
        continue;
      }

      velY[i] -= grav[i] * dtSec;
      positions[i * 3] += velX[i] * dtSec;
      positions[i * 3 + 1] += velY[i] * dtSec;
      positions[i * 3 + 2] += velZ[i] * dtSec;
    }

    geometry.attributes.position.needsUpdate = true;
  }

  function setCountScale(x) {
    countScale = Math.max(0, Math.min(1, x));
  }

  function clear() {
    for (let i = 0; i < capacity; i++) {
      alive[i] = 0;
      age[i] = 0;
      positions[i * 3 + 1] = -999;
    }

    geometry.attributes.position.needsUpdate = true;
  }

  return { spawnBurst, update, setCountScale, clear };
}