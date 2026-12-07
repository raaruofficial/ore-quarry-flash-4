#!/usr/bin/env node
// ORE QUARRY — outside queue + per-tile cap + heat map: proof rig.
// Serves the LOCAL dist/ build, drives headless Chromium over CDP,
// and asserts the feature against the LIVE feed (real rounds, real
// wallets — the page fetches quarry.137-184-143-128.sslip.io itself).
// No rig data is ever shown as real: the page runs its normal live
// feed; the rig only reads __quarry state and takes screenshots.
//
// Phone 390x844: catch a round boundary, shoot the full queue at
// +0.5s, the draining queue at +10s, tap a waiting marker (profile
// must open), track the per-tile cap over the whole round.
// Desktop 1280x900: catch the next boundary, shoot the full queue.
// Asserts: queue count == roster at open, queue line + legend text,
// 25 tile labels with SOL + count, heat monotonic in count (base
// heat), activity lift bounded, cap 12 never exceeded, queue clears
// at close, LIVE feed line.
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const path = require('path');

const OUT = process.argv[2] || path.join(__dirname, 'run-' + new Date().toISOString().slice(0, 10));
fs.mkdirSync(OUT, { recursive: true });
const DIST = path.resolve(__dirname, '..', '..', 'dist');
const CHROME = '/home/hatch/.cache/ms-playwright/chromium-1243/chrome-linux64/chrome';
const PORT = 8931;

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail: detail || '' });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : ''));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- static server for dist/ ----------
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
// TARGET_URL: when set, the rig proves the deployed page at that
// URL instead of the local dist/ (live proof after a deploy).
// The local server is not started in that mode.
const TARGET_URL = process.env.TARGET_URL || null;
const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent(req.url.split('?')[0]);
  let file = path.join(DIST, urlPath === '/' ? 'index.html' : urlPath);
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(DIST, 'index.html');
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
if (!TARGET_URL) server.listen(PORT);

// ---------- minimal CDP client (same shape as capture.js) ----------
let msgId = 0;
const pending = new Map();
let ws;
function send(method, params, sessionId) {
  return new Promise((resolve, reject) => {
    const id = ++msgId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params: params || {}, sessionId }));
  });
}
async function launch(port, width, height) {
  // Egress for headless Chrome goes through the local forward proxy
  // on 127.0.0.1:18080 (~/workspace/ore-intel/quarry/local-proxy.cjs,
  // chains to the shell's egress proxy) — Chrome's network process
  // cannot reach the remote egress host directly, and the 18080
  // listener the estate rigs point at must be running.
  const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-sandbox',
    '--proxy-server=http://127.0.0.1:18080', '--ignore-certificate-errors',
    '--remote-debugging-port=' + port, '--window-size=' + width + ',' + height,
    '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
  let list;
  for (let i = 0; i < 40; i++) {
    try {
      list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      if (list && list.length) break;
    } catch { /* not up yet */ }
    await sleep(500);
  }
  const target = list.find((t) => t.type === 'page');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) p.reject(new Error(m.error.message));
      else p.resolve(m.result);
    }
  });
  await send('Page.enable');
  await send('Runtime.enable');
  return chrome;
}
async function evalJs(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) {
    throw new Error('eval failed: ' + (r.exceptionDetails.exception ? r.exceptionDetails.exception.description : r.exceptionDetails.text));
  }
  return r.result.value;
}
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(OUT, name), Buffer.from(r.data, 'base64'));
  console.log('shot ' + name);
}
async function waitFor(expr, timeoutMs, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try { if (await evalJs(expr)) return true; } catch { /* page loading */ }
    await sleep(500);
  }
  throw new Error('timeout waiting for: ' + label);
}

async function runViewport(label, width, height, port, doTapTest) {
  const chrome = await launch(port, width, height);
  try {
    await send('Emulation.setDeviceMetricsOverride', {
      width, height, deviceScaleFactor: width <= 500 ? 2 : 1, mobile: width <= 500
    });
    await send('Page.navigate', { url: TARGET_URL || `http://127.0.0.1:${PORT}/` });
    await waitFor(`window.__quarry && __quarry.mode() === 'live'`, 60000, label + ' live mode');
    const mode = await evalJs(`__quarry.mode()`);
    check(label + ': live feed mode', mode === 'live', 'mode=' + mode);
    // The feed line is NOT asserted here: it legitimately reads
    // "Loading live rounds…" until the first round is on the board
    // (feed.boardReady flips at round_open, HUNT-30 M8) — asserting
    // LIVE before a boundary fails on honest loading text (runs
    // 1–3). It is asserted after the boundary below.

    // Catch a round boundary: the round number changes and standing
    // drops to ~0 — the queue is fullest in the seconds after open.
    const startRound = await evalJs(`__quarry.snapshot().round`);
    let boundary = null;
    const tBoundary0 = Date.now();
    while (Date.now() - tBoundary0 < 120000) {
      const snap = await evalJs(`({ round: __quarry.snapshot().round, standing: __quarry.lifecycle().standing })`);
      if (snap.round !== startRound) { boundary = snap; break; }
      await sleep(300);
    }
    if (!boundary) throw new Error(label + ': no round boundary in 120s (started round ' + startRound + ')');
    console.log(label + ': boundary at round ' + boundary.round + ' (was ' + startRound + ')');
    // A round is on the board now, so the feed line may claim LIVE.
    const feedLine = await evalJs(`document.getElementById('feed-line').textContent`);
    check(label + ': feed line says LIVE', /LIVE ·/.test(feedLine), feedLine.trim());

    // +0.5s: the full queue. The count and the line's text are read
    // in ONE eval — the queue drains several miners a second, so two
    // separate reads race each other (first run: 176 vs 172).
    await sleep(500);
    const q0 = await evalJs(`(() => { const q = __quarry.queue(); const el = document.getElementById('queue-line'); return { q, hidden: el.hidden, text: el.textContent }; })()`);
    check(label + ': queue full at round open', q0.q.count > 100, 'count=' + q0.q.count + ' waiting=' + q0.q.waiting + ' placing=' + q0.q.placing);
    check(label + ': queue members are real wallets', q0.q.members.length > 0 && q0.q.members.every((m) => typeof m.id === 'string' && m.id.length > 20), 'first=' + (q0.q.members[0] ? q0.q.members[0].tag : 'none'));
    check(label + ': queue fits the perimeter slots', q0.q.slots >= q0.q.count, 'slots=' + q0.q.slots + ' count=' + q0.q.count + ' overflow=' + q0.q.overflow);
    check(label + ': queue line visible with count', !q0.hidden && q0.text.includes('Waiting outside') && q0.text.includes(String(q0.q.count)), q0.text.trim().slice(0, 120));
    // offsetParent is null for position:fixed — visibility is read
    // from the rect + computed style instead.
    const legend = await evalJs(`(() => { const el = document.getElementById('heat-legend'); const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return { text: el.textContent, visible: r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' }; })()`);
    check(label + ': heat legend present, plain words', legend.visible && /miners working the tile/i.test(legend.text) && /Cold/i.test(legend.text) && /full/i.test(legend.text), legend.text.trim().replace(/\s+/g, ' '));
    const labels = await evalJs(`Array.from(document.querySelectorAll('.tile-label')).filter((d) => !d.hidden).map((d) => d.textContent)`);
    check(label + ': 25 tile labels visible', labels.length === 25, 'visible=' + labels.length);
    check(label + ': every label shows SOL + miner count', labels.every((t) => /SOL/.test(t) && /miner/.test(t)), labels[0] || 'none');
    await shot(label + '-queue-full.png');

    // +10s: the queue drains as miners place.
    await sleep(9500);
    const q10 = await evalJs(`__quarry.queue()`);
    check(label + ': queue drains as miners place', q10.count < q0.q.count, q0.q.count + ' -> ' + q10.count);
    await shot(label + '-queue-draining.png');

    // Tile labels must never overlap each other (the 390px proof
    // captures caught the back rows stacking). Read straight from
    // the DOM rects — rendered truth, not model state.
    const overlap = await evalJs(`(() => {
      const divs = Array.from(document.querySelectorAll('.tile-label')).filter((d) => !d.hidden);
      const rects = divs.map((d) => d.getBoundingClientRect());
      let worst = 0;
      for (let i = 0; i < rects.length; i++) {
        for (let j = i + 1; j < rects.length; j++) {
          const a = rects[i], b = rects[j];
          const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
          const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          if (ox > 1 && oy > 1) worst = Math.max(worst, ox * oy);
        }
      }
      return { n: rects.length, worstOverlapPx2: Math.round(worst) };
    })()`);
    check(label + ': tile labels never overlap', overlap.worstOverlapPx2 === 0, 'labels=' + overlap.n + ' worst overlap=' + overlap.worstOverlapPx2 + 'px²');
    const scales = await evalJs(`__quarry.tileLabels().map((l) => l.scale)`);
    check(label + ': label scales in [0.50, 1]', scales.every((s) => s >= 0.50 && s <= 1), 'min=' + Math.min(...scales) + ' max=' + Math.max(...scales));
    const heat = await evalJs(`__quarry.tileHeat()`);
    const byCount = heat.slice().sort((a, b) => a.count - b.count);
    // Monotonicity belongs to the DEFINITION (base = count / 12,
    // exact) — the smoothed shown heat (countHeat) legitimately lags
    // live counts mid-round, so comparing it against a live-sorted
    // count fails on honest smoothing lag (run-2). The display
    // tracking the definition is the colour rig's settled-tail job.
    let mono = true;
    for (let i = 1; i < byCount.length; i++) {
      if (byCount[i].base < byCount[i - 1].base - 0.001) mono = false;
      if (Math.abs(byCount[i].base - byCount[i].count / 12) > 0.001) mono = false;
    }
    check(label + ': heat monotonic in miner count (base, settled)', mono, 'min count=' + byCount[0].count + ' max=' + byCount[byCount.length - 1].count + ' max display lag=' + Math.max(...heat.map((h) => Math.abs(h.countHeat - h.base))).toFixed(3));
    const liftOk = heat.every((h) => h.heat <= h.countHeat + 0.30 + 0.001);
    check(label + ': activity lift bounded at +0.30', liftOk, 'worst lift=' + Math.max(...heat.map((h) => h.heat - h.countHeat)).toFixed(3));
    const fullTiles = heat.filter((h) => h.count >= 12).length;
    console.log(label + ': tiles at cap (12): ' + fullTiles + ' of 25; max count ' + Math.max(...heat.map((h) => h.count)));

    if (doTapTest && q10.count > 0) {
      // Tap the first waiting marker: his profile must open — and it
      // must be a WAITER's profile, not a standing miner's. The
      // ray through the front-corner slot passes over the board's
      // front row, and run-3's tap opened a standing miner (25
      // deploys) instead of the waiter in the slot — so the opened
      // id is asserted to be a member of the queue with 0 deploys
      // as read just before the tap (a true waiter, not a placing
      // miner). The card itself is LIVE and re-renders every event,
      // so in slow headless the waiter may place between the tap
      // and the screenshot and his card then shows him placed —
      // that is the card doing its job, not a failed tap; the
      // 0-deploys membership at tap time is the proof, and the
      // screenshot proves only that the card opened and rendered.
      const before = await evalJs(`__quarry.queue()`);
      const waiterIds = new Set(before.members.filter((m) => m.deploys === 0).map((m) => m.id));
      const waiterDeploys = {};
      for (const m of before.members) waiterDeploys[m.id] = m.deploys;
      // Fire press + release WITHOUT awaiting between them: each
      // CDP round-trip through the software-rendered page costs
      // seconds (measured 2.8–3.5s), and the tap gate in scene.js
      // (press->release < 600ms, rightly) rejects a press held that
      // long as a long-press, not a tap. Sent back-to-back the two
      // events land a frame apart — a real tap's timing — and the
      // input still travels the genuine CDP input pipeline (not a
      // synthetic JS event: the pointerdown/up reach the canvas as
      // trusted events, proven by the tap log in the debug run).
      const pos = await evalJs(`__quarry.queueScreenPos(0)`);
      const tapP = send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pos.x, y: pos.y, button: 'left', clickCount: 1 });
      const tapR = send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pos.x, y: pos.y, button: 'left', clickCount: 1 });
      await tapP; await tapR;
      await sleep(800);
      const prof = await evalJs(`({ open: __quarry.profileOpen(), visible: !document.getElementById('profile').hidden })`);
      check(label + ': tap on queue marker opens profile', !!prof.open && prof.visible, 'open=' + prof.open);
      check(label + ': tapped profile is the waiter, not a standing miner', !!prof.open && waiterIds.has(prof.open), 'open=' + (prof.open ? prof.open.slice(0, 8) : null) + ' deploys at tap=' + (prof.open ? waiterDeploys[prof.open] : null) + ' waiters=' + waiterIds.size);
      await shot(label + '-queue-tap-profile.png');
      await evalJs(`__quarry.closeProfile()`);
    }

    // Track the cap over the rest of the round: poll tile counts
    // until the round closes (snapshot().closed) or the next round
    // opens. Headless software rendering stretches wall time, so the
    // window is generous (300s for a ~46s round — the 1280px
    // viewport needed it in run-2).
    let maxCount = 0;
    let finalStanding = 0;
    let closed = false;
    const tCap0 = Date.now();
    while (Date.now() - tCap0 < 300000) {
      const t = await evalJs(`({ tiles: __quarry.tiles(), life: __quarry.lifecycle(), round: __quarry.snapshot().round, closed: __quarry.snapshot().closed })`);
      for (const tile of t.tiles) if (tile.count > maxCount) maxCount = tile.count;
      finalStanding = t.life.standing;
      if (t.round !== boundary.round) { closed = true; break; }
      if (t.closed) {
        // Let the close sequence finish, then confirm the queue cleared.
        await sleep(4000);
        const qAfter = await evalJs(`__quarry.queue()`);
        check(label + ': queue clears at round close', qAfter.count === 0 && qAfter.cleared, 'count=' + qAfter.count);
        closed = true;
        break;
      }
      await sleep(2000);
    }
    check(label + ': per-tile cap 12 never exceeded', maxCount <= 12, 'max standing on any tile=' + maxCount);
    console.log(label + ': final standing=' + finalStanding + ' closed=' + closed);
    await shot(label + '-round-end.png');
  } finally {
    chrome.kill();
    ws.close();
  }
}

(async () => {
  try {
    await runViewport('phone-390x844', 390, 844, 9222, true);
    await runViewport('desktop-1280x900', 1280, 900, 9223, false);
  } catch (err) {
    console.error('RIG ERROR: ' + err.message);
    results.push({ name: 'rig completed', ok: false, detail: err.message });
  }
  const fails = results.filter((r) => !r.ok);
  console.log('\n' + results.length + ' checks, ' + fails.length + ' failed');
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify({ results, at: new Date().toISOString() }, null, 2));
  server.close();
  process.exit(fails.length ? 1 : 0);
})();
