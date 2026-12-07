import { createRoundState, applyEvent, EventPlayer, loadFixtureRound, formatSol, formatOre } from './feed.js';
import { createScene } from './scene.js';
import { createProfileTracker } from './profile.js';
import { createFavourites } from './favourites.js';

const ROUND_ORDER = ['round-ordinary-1', 'round-ordinary-2', 'round-ordinary-3', 'round-crowded', 'round-motherlode'];

const fetchJson = async (url) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error('fetch failed: ' + url);
  return r.json();
};

const pitEl = document.getElementById('pit');
const bannerEl = document.getElementById('banner');
const factRoundEl = document.getElementById('fact-round');
const factMinersEl = document.getElementById('fact-miners');
const factPotEl = document.getElementById('fact-pot');
const factLeaderEl = document.getElementById('fact-leader');
const profileEl = document.getElementById('profile');
const feedLineEl = document.getElementById('feed-line');
const tileLabelsEl = document.getElementById('tile-labels');
const heatLegendEl = document.getElementById('heat-legend');
const queueLineEl = document.getElementById('queue-line');
const queuePanelEl = document.getElementById('queue-panel');

// ---- live feed (live feed build, 2026-12-05) ----
// The board's default source is the LIVE CENSUS: an assembly on the
// estate VM folds the poller's census (rounds_v4 + miners_v4) into
// fixture-format rounds every 2 minutes and serves them from ore-spare.
// The fixture loop remains as the explicit fallback — and it is always
// LABELLED as demo data when it runs (the HAUNT law: a stale or fixture
// surface never poses as live). ?fixture=1 forces the demo.
// Freshness is judged HERE, from the manifest's built_at and its own
// budget — never from a label the serve stamps on itself.
const FEED_ORIGIN = 'https://quarry.137-184-143-128.sslip.io';
const urlParams = new URLSearchParams(location.search);
let MODE = 'boot'; // 'live' | 'fixture'
let feedLost = false;
// HUNT-30 M6: WHY the feed was lost — a reachable-but-dead feed and
// an unreachable feed wore the same UNREACHABLE label. 'stale' = the
// manifest answered but its data aged past the dead budget (or the
// rounds endpoint broke, M7); 'unreachable' = the fetch itself failed.
let feedLostReason = 'unreachable';
const feed = {
  manifest: null,
  // HUNT-30 P5: rounds are cached per round number and fetched
  // individually (see fetchRoundsSet) — the 4.1 MB all-rounds file is
  // no longer re-downloaded every snapshot cycle.
  cache: new Map(),
  lastPlayed: 0,
  // HUNT-30 M7/M8: the line must reflect playability, not just
  // manifest freshness. boardReady = a round_open has actually been
  // applied; degraded = the rounds endpoint is failing while the
  // manifest still answers.
  boardReady: false,
  degraded: false,
  roundsFailures: 0
};

function feedAgeS() {
  if (!feed.manifest || !feed.manifest.built_at) return null;
  const t = Date.parse(feed.manifest.built_at);
  if (!isFinite(t)) return null;
  return Math.max(0, (Date.now() - t) / 1000);
}

function feedState() {
  const age = feedAgeS();
  if (age === null || !feed.manifest || !feed.manifest.budget) return 'unknown';
  if (age > feed.manifest.budget.dead_after_s) return 'dead';
  if (age > feed.manifest.budget.stale_after_s) return 'stale';
  return 'current';
}

function ageText(s) {
  if (s === null) return 'unknown age';
  if (s < 90) return Math.round(s) + 's old';
  return Math.round(s / 60) + 'm old';
}

function updateFeedLine() {
  if (MODE === 'live') {
    const st = feedState();
    const newest = feed.manifest ? feed.manifest.newest_round : null;
    if (feed.degraded) {
      // HUNT-30 M7: the manifest is fresh but no round will load —
      // never sit empty under a LIVE label.
      feedLineEl.className = 'stale';
      feedLineEl.textContent = 'LIVE FEED DEGRADED · rounds not loading';
    } else if (!feed.boardReady && st === 'current') {
      // HUNT-30 M8: until the first round is actually on the board
      // the line says so — LIVE is a claim about the board, not
      // about a 2 KB manifest that arrived a minute earlier.
      feedLineEl.className = '';
      feedLineEl.textContent = 'Loading live rounds…';
    } else if (st === 'current') {
      feedLineEl.className = 'live';
      feedLineEl.textContent = 'LIVE · census round ' + (newest ?? '—') +
        ' · data ' + ageText(feedAgeS());
    } else if (st === 'stale') {
      feedLineEl.className = 'stale';
      feedLineEl.textContent = 'STALE · census data ' + ageText(feedAgeS()) +
        ' · last round ' + (newest ?? '—');
    } else {
      feedLineEl.className = 'dead';
      feedLineEl.textContent = 'LIVE FEED STALE · census data ' + ageText(feedAgeS());
    }
  } else if (MODE === 'fixture') {
    feedLineEl.className = 'dead';
    feedLineEl.textContent = feedLost
      ? (feedLostReason === 'stale'
        // HUNT-30 M6: the feed answered; its data is simply too old.
        ? 'LIVE FEED STALE (data ' + ageText(feedAgeS()) + ') · showing demo rounds (fixture data)'
        : 'LIVE FEED UNREACHABLE · showing demo rounds (fixture data)')
      : 'DEMO · fixture rounds — not live census data';
  } else {
    feedLineEl.className = '';
    feedLineEl.textContent = 'Connecting to the live census…';
  }
}

async function refreshManifest() {
  feed.manifest = await fetchJson(FEED_ORIGIN + '/api/manifest');
  updateFeedLine();
  return feed.manifest;
}

function feedWatch() {
  if (MODE !== 'live') return;
  refreshManifest()
    .then(() => {
      // HUNT-30 M9: a long session must not present hours-old census
      // standing as current — when the census snapshot rolls, the
      // open wallet's standing is re-fetched (keeping the old numbers
      // on screen until the new ones land).
      if (mineWallet && feed.manifest
        && feed.manifest.census_snapshot_id !== standingSnapshot) {
        loadStanding(true);
      }
    })
    .catch(() => { updateFeedLine(); });
}

// HUNT-30 B3: WebGL unavailable used to kill the whole app silently —
// createScene throws inside the module's top-level flow, so no
// handler was ever attached and the static placeholder chrome sat
// there as if loading. Now scene creation is wrapped: on failure the
// app runs on a null scene (every surface that does not need the 3D
// pit — facts, feed line, tabs, profiles — stays alive and honest)
// under a plain full-screen message.
function createNullScene() {
  const noop = () => {};
  return {
    start: noop,
    stop: noop,
    resize: noop,
    setMiners: noop,
    applyEvent: noop,
    snapshotHomes: () => ({}),
    minerProbe: () => null,
    closePhase: () => 'done',
    closeSettled: () => true,
    lifecycle: () => ({ phase: 'done', closeT: 0, eventNow: 0, standing: 0, closing: false }),
    tileWeights: () => [],
    tileLabels: () => [],
    queueState: () => ({ count: 0, waiting: 0, placing: 0, cleared: false, members: [], shown: 0, overflow: 0, slots: 0 }),
    setMinerTapHandler: noop,
    setSelectedMiner: noop,
    setMineMiner: noop,
    liveryFor: () => null,
    minerScreenPos: () => null,
    tagScreenPos: () => null,
    focusMiner: noop,
    clearFocus: noop,
    resetView: noop,
    interactionState: () => ({
      mode: 'none', focusId: null, zoomF: 1, dist: 0, fitDist: 0,
      target: [0, 0, 0], qualityStage: 0
    })
  };
}

let scene;
try {
  scene = createScene(pitEl);
} catch (err) {
  scene = createNullScene();
  const msg = document.createElement('div');
  msg.id = 'webgl-fallback';
  msg.textContent = 'This view needs WebGL — your browser or device has it off, ' +
    'so the 3D pit can\u2019t start. The mine\u2019s numbers, leaderboard and your ' +
    'standing still work below; enable WebGL (or try a browser with it on) for the pit itself.';
  document.body.appendChild(msg);
}
scene.start();
requestAnimationFrame(labelLoop);
window.addEventListener('resize', () => scene.resize());

let state = createRoundState();

// ---- miner profiles (in-house addition, owner-directed 2026-12-04) ----
// Tap a miner -> its profile card: the Ore Pit cockpit's profile shape
// (current round + lifetime) and HAUNT's dossier fingerprint, fed only by
// miners.json and the profile fold. The card is a live view on the fold:
// it re-renders on every event while open.
const profiles = createProfileTracker();
const recordsById = new Map();
let openProfileId = null;

function esc(s) {
  return String(s).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[ch]));
}

// Display name with the .skr suffix ONLY where the record claims one:
// fixture handles are .skr names; live census records carry skr:false
// (a wallet whose name we do not know never wears an invented one).
function displayName(record) {
  return record.skr === false ? String(record.handle) : String(record.handle) + '.skr';
}

function hexCss(hex) {
  return '#' + (hex >>> 0).toString(16).padStart(6, '0');
}

function sol2(lamports) {
  // HUNT-30 M3: this floored to 2dp, so every fingerprint cell under
  // 0.01 SOL — 3,173 of them in one recorded round — lit up gold
  // labelled "0.00", and a 0.0736 cell understated itself as 0.07.
  // Now: round (never floor), and a nonzero cell under the display
  // floor says so instead of printing zero.
  const v = Number(lamports) || 0;
  if (v > 0 && v < 1e7) return '<0.01'; // nonzero, under 0.01 SOL
  const hundredths = Math.round(v / 1e7);
  return Math.floor(hundredths / 100) + '.' + String(hundredths % 100).padStart(2, '0');
}

function statRow(label, value) {
  return '<div class="p-row"><span>' + esc(label) + '</span><b>' + esc(value) + '</b></div>';
}

function fingerprintGrid(perTile) {
  const max = Math.max(...perTile, 0);
  let cells = '';
  for (let i = 0; i < 25; i++) {
    const v = perTile[i];
    const alpha = v > 0 && max > 0 ? 0.2 + 0.8 * (v / max) : 0;
    const style = v > 0
      ? ' style="background:rgba(232,179,61,' + alpha.toFixed(2) + ')"'
      : '';
    const label = v > 0 ? sol2(v) : '';
    cells += '<div class="p-cell' + (v > 0 ? ' on' : '') + '"' + style +
      ' title="Tile ' + i + ': ' + formatSol(v) + ' SOL">' + label + '</div>';
  }
  return '<div class="p-grid">' + cells + '</div>';
}

function renderProfile() {
  if (!openProfileId) return;
  const record = recordsById.get(openProfileId);
  if (!record) return;

  const v = profiles.view(openProfileId);
  const liv = scene.liveryFor(record) || { torso: 0x888888, helmet: 0x555555 };
  const homes = scene.snapshotHomes();
  const home = homes[openProfileId];
  const share = state.total_deployed_lamports > 0
    ? (v.roundSol / state.total_deployed_lamports) * 100
    : 0;
  const initials = record.handle.replace(/[^a-z0-9]/gi, '').slice(0, 2).toUpperCase();

  profileEl.innerHTML =
    '<div class="p-head">' +
      '<div class="p-ident" style="background:linear-gradient(135deg,' +
        hexCss(liv.torso) + ',' + hexCss(liv.helmet) + ')">' + esc(initials) + '</div>' +
      '<div class="p-title">' +
        '<div class="p-eyebrow">Miner profile</div>' +
        '<div class="p-handle">' + esc(record.handle) + '</div>' +
        '<div class="p-sub">' + esc(record.id.length > 24
          ? record.id.slice(0, 10) + '…' + record.id.slice(-8)
          : record.id) +
          (record.global_rank ? ' · <span class="p-rank">rank #' + record.global_rank + '</span>' : '') +
          (openProfileId === mineWallet ? '<span class="mine-you">YOUR MINER</span>' : '') + '</div>' +
      '</div>' +
      '<button class="star' + (favourites.isFav(openProfileId) ? ' on' : '') +
        '" data-fav="' + esc(openProfileId) + '" aria-label="Favourite this miner">' +
        (favourites.isFav(openProfileId) ? '★' : '☆') + '</button>' +
      '<button class="p-close" data-close="1" aria-label="Close profile">&times;</button>' +
    '</div>' +
    '<div class="p-sec">Current round</div>' +
    statRow('Deployed this round', formatSol(v.roundSol) + ' SOL') +
    statRow('Share of round', share.toFixed(1) + '%') +
    statRow('Tiles working', v.roundTiles + ' of 25') +
    statRow('Standing on', home ? 'tile ' + home.tile : 'not yet deployed this round') +
    '<div class="p-sec">In the pit — this loop</div>' +
    statRow('Deploys', String(v.deploys)) +
    statRow('SOL deployed', formatSol(v.sol) + ' SOL') +
    statRow('Rounds active', String(v.roundsActive)) +
    statRow('Rounds on winning tile', String(v.wins)) +
    statRow('SOL / deploy', formatSol(Math.round(v.solPerDeploy)) + ' SOL') +
    (v.topTile >= 0
      ? statRow('Top tile', '#' + v.topTile + ' · ' + Math.round(v.topShare * 100) + '% of SOL')
      : '') +
    '<div class="p-lbl">Tile fingerprint</div>' +
    fingerprintGrid(v.perTile) +
    '<div class="p-sec">Lifetime record</div>' +
    statRow('Lifetime deployed', formatSol(record.lifetime_deployed_lamports) + ' SOL') +
    (record.lifetime_rewards_ore_atomic == null
      ? statRow('Lifetime ORE rewards', '— not in the census snapshot')
      : statRow(record.modelled_rewards ? 'Lifetime ORE rewards · MODELLED' : 'Lifetime ORE rewards',
          formatOre(record.lifetime_rewards_ore_atomic) + ' ORE')) +
    statRow('Global rank', record.global_rank ? '#' + record.global_rank : '—') +
    (MODE === 'live'
      ? '<div class="p-fine">Live census record — rounds collected by the estate poller; ' +
        'lifetime deployed is the chain counter as of this round. ORE rewards are MODELLED ' +
        'from the census (pro-rata on the winning tile), never claim records. Unclaimed ' +
        'balances and claims are live-chain data the Quarry does not show.</div>'
      : '<div class="p-fine">Fixture record — the pit&rsquo;s demo census. Unclaimed balances, ' +
        'returns and claims are live-chain data; the Quarry shows only what the ' +
        'record contains — never an invented number.</div>');
}

function openProfile(id) {
  if (!recordsById.has(id)) return;
  openProfileId = id;
  // HUNT-30 P8: one owner of the dock — opening a profile closes
  // the tab panel (switchTab closes the profile in the other
  // direction). The two overlays never stack.
  if (!panelEl.hidden) switchTab('pit');
  scene.setSelectedMiner(id);
  profileEl.hidden = false;
  renderProfile();
}

function closeProfile() {
  openProfileId = null;
  scene.setSelectedMiner(null);
  scene.clearFocus();
  profileEl.hidden = true;
  profileEl.innerHTML = '';
}

profileEl.addEventListener('click', (e) => {
  if (!e.target || !e.target.closest) return;
  const fav = e.target.closest('[data-fav]');
  if (fav) {
    toggleFav(fav.getAttribute('data-fav'));
    return;
  }
  if (e.target.closest('[data-close]')) closeProfile();
});

// THE selection entry point — canvas taps, leaderboard rows and
// favourite chips all drive selection through here, so there is exactly
// one tap -> snap -> card mechanism in the app.
function selectMiner(id) {
  if (id && recordsById.has(id)) {
    openProfile(id);
    scene.focusMiner(id);
  } else {
    closeProfile();
  }
}

scene.setMinerTapHandler((id) => {
  selectMiner(id);
});

// ---- app tabs: leaderboard + favourites (owner-directed, 2026-12-04) --
// One app's bottom tab bar: PIT (the ambient board, default) /
// LEADERBOARD (the current round's roster) / FAVOURITES (the viewer's
// starred miners). "In the round" is defined exactly: a miner with at
// least one deploy in the current round per the profile fold — the
// header count always equals the row count. Rows rank by this-round
// deployed SOL (descending, miner id breaks ties deterministically).
// The board is a live view on the same fold: it re-renders on every
// event and resets at round_open (the fold's current-round map does).
// A row/chip tap drives selectMiner — the ONE tap -> snap -> card
// mechanism — and returns to the PIT tab so the jump is visible.
const favourites = createFavourites();
const tabsEl = document.getElementById('tabs');
const panelEl = document.getElementById('panel');
const tabBadgeEl = document.getElementById('tab-badge');
const favBadgeEl = document.getElementById('fav-badge');
let activeTab = 'pit';

function roundRanks() {
  const rows = [];
  for (const [id, record] of recordsById) {
    const v = profiles.view(id);
    if (v.roundTiles > 0) rows.push({ id, record, sol: v.roundSol, wins: v.wins });
  }
  rows.sort((a, b) => (b.sol - a.sol) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return rows;
}

function updateBadges() {
  const n = roundRanks().length;
  tabBadgeEl.hidden = n === 0;
  tabBadgeEl.textContent = String(n);
  const f = favourites.list().length;
  favBadgeEl.hidden = f === 0;
  favBadgeEl.textContent = String(f);
}

function starBtn(id) {
  const on = favourites.isFav(id);
  return '<button class="star' + (on ? ' on' : '') + '" data-fav="' + esc(id) +
    '" aria-label="' + (on ? 'Unfavourite' : 'Favourite') + ' this miner">' +
    (on ? '★' : '☆') + '</button>';
}

function renderBoard() {
  const rows = roundRanks();
  const st = panelEl.scrollTop;
  let html =
    '<div class="lb-head"><div><div class="p-eyebrow">Leaderboard</div>' +
    '<div class="lb-title">Round ' + (state.round === null ? '—' : state.round) + '</div></div>' +
    '<div class="lb-count">' + rows.length + ' in round</div></div>';
  if (!rows.length) {
    html += '<div class="lb-empty">No deploys yet this round — the board fills as miners commit SOL.</div>';
  }
  rows.forEach((r, i) => {
    html +=
      '<div class="lb-row' + (r.id === openProfileId ? ' sel' : '') + '" data-miner="' + esc(r.id) + '">' +
        '<div class="lb-rank">' + (i + 1) + '</div>' +
        '<div class="lb-name">' + esc(displayName(r.record)) +
          '<small>' + esc(r.id) +
          (r.wins > 0 ? ' · on the winning tile in ' + r.wins + (r.wins === 1 ? ' round' : ' rounds') : '') +
          '</small></div>' +
        '<div class="lb-sol">' + formatSol(r.sol) + ' SOL</div>' +
        starBtn(r.id) +
      '</div>';
  });
  html += '<div class="p-fine">Ranked by SOL deployed this round, from the same fold as the pit — nothing invented. Tap a row to jump to the miner: the camera snaps, his card opens, and he carries the ring, the gold tag and the beacon.</div>';
  panelEl.innerHTML = html;
  panelEl.scrollTop = st;
}

function renderFavs() {
  const ranks = roundRanks();
  const rankOf = new Map(ranks.map((r, i) => [r.id, i + 1]));
  const solOf = new Map(ranks.map((r) => [r.id, r.sol]));
  const st = panelEl.scrollTop;
  // HUNT-30 M10: the tab lists EVERY stored favourite. It used to
  // map the list through the current round's records only, so a
  // favourite who was not mining this round vanished from the tab
  // and its count while the badge still counted him — badge 2 over
  // a tab saying "1 starred". Off-round favourites now render
  // greyed, noted as not in this round (and carry no tap-to-jump:
  // there is nobody on the board to jump to). The header count is
  // the stored count — the same number the badge shows.
  const favIds = favourites.list();
  let html =
    '<div class="lb-head"><div><div class="p-eyebrow">Favourites</div>' +
    '<div class="lb-title">Your miners</div></div>' +
    '<div class="lb-count">' + favIds.length + ' starred</div></div>';
  if (!favIds.length) {
    html += '<div class="lb-empty">No favourites yet.<br>Star a miner from the leaderboard or his profile card — your people will line up here.</div>';
  } else {
    html += '<div class="fav-grid">';
    for (const id of favIds) {
      const record = recordsById.get(id);
      if (!record) {
        html +=
          '<div class="fav-chip off">' +
            '<div class="p-ident" style="background:linear-gradient(135deg,#3a3a3a,#262626)">' +
              esc(id.slice(0, 2).toUpperCase()) + '</div>' +
            '<div class="fav-meta"><div class="fav-name">' +
              esc(id.slice(0, 4) + '…' + id.slice(-4)) + '</div>' +
            '<div class="fav-sub">Not in this round</div></div>' +
            starBtn(id) +
          '</div>';
        continue;
      }
      const liv = scene.liveryFor(record) || { torso: 0x888888, helmet: 0x555555 };
      const initials = record.handle.replace(/[^a-z0-9]/gi, '').slice(0, 2).toUpperCase();
      const inRound = rankOf.has(record.id);
      html +=
        '<div class="fav-chip" data-miner="' + esc(record.id) + '">' +
          '<div class="p-ident" style="background:linear-gradient(135deg,' +
            hexCss(liv.torso) + ',' + hexCss(liv.helmet) + ')">' + esc(initials) + '</div>' +
          '<div class="fav-meta"><div class="fav-name">' + esc(displayName(record)) + '</div>' +
          '<div class="fav-sub">' +
            (inRound
              ? '#' + rankOf.get(record.id) + ' this round · ' + formatSol(solOf.get(record.id)) + ' SOL'
              : 'Not in this round') +
          '</div></div>' +
          starBtn(record.id) +
        '</div>';
    }
    html += '</div>';
  }
  html += '<div class="p-fine">Favourites live on this device only (browser storage on this origin) and follow the miner across rounds and reloads. Tap a favourite to jump to him.</div>';
  panelEl.innerHTML = html;
  panelEl.scrollTop = st;
}

function renderPanel() {
  if (activeTab === 'board') renderBoard();
  else if (activeTab === 'favs') renderFavs();
  else if (activeTab === 'mine') renderMine();
}

function switchTab(name) {
  activeTab = name === 'board' || name === 'favs' || name === 'mine' ? name : 'pit';
  // HUNT-30 P8: opening a tab panel closes the profile (and opening
  // a profile closes the panel — see openProfile). One dock, one
  // owner; the surfaces never stack with one ghosting through.
  if (activeTab !== 'pit' && openProfileId) closeProfile();
  const buttons = tabsEl.querySelectorAll('button[data-tab]');
  for (const b of buttons) b.classList.toggle('on', b.getAttribute('data-tab') === activeTab);
  if (activeTab === 'pit') {
    panelEl.hidden = true;
    return;
  }
  panelEl.hidden = false;
  renderPanel();
}

function toggleFav(id) {
  if (!id) return;
  favourites.toggle(id);
  updateBadges();
  if (openProfileId) renderProfile();
  if (!panelEl.hidden) renderPanel();
}

// ---- your mine (live feed build, 2026-12-05) ----
// The personal layer: the viewer names their wallet and the board
// re-centres on them — their figure wears the TEAL mark (never the
// gold of selection or favourites), and the Mine tab reads their
// standing from the same census the board plays: substrate history
// (rounds, deployed, tiles) plus the live loop's own fold for the
// current picture. A wallet with no census history gets the truthful
// empty state — never an invented miner. The address lives on this
// device only (browser storage on this origin).
const MINE_KEY = 'ore-quarry-mine-wallet-v1';
let mineWallet = null;
let mineStanding = undefined; // undefined = loading, null = not found
let mineError = '';
try { mineWallet = window.localStorage.getItem(MINE_KEY) || null; } catch { mineWallet = null; }

const WALLET_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

function figuresFor(records) {
  // The standing-population model (2026-12-05 overhaul) renders the
  // FULL round roster: every miner in the round stands on a tile he
  // works. The payload's per-record `figure` flag was the old
  // fixture-scale model's 48-figure render cap — a presentation
  // budget, not data — and the presentation no longer honours it as a
  // cap (the payload itself is untouched). The your-mine record is in
  // the roster whenever the wallet is in the round.
  return records.slice();
}

function applyMineMark() {
  scene.setMineMiner(mineWallet && recordsById.has(mineWallet) ? mineWallet : null);
}

// The census snapshot the current standing was fetched under
// (HUNT-30 M9) — feedWatch re-fetches when it changes.
let standingSnapshot = null;
// HUNT-30 M11: a request token for the standing fetch. Paste wallet
// A (slow fetch), then wallet B (fast): without a token the last
// fetch to RESOLVE won, and B's tab wore A's numbers under B's
// address. Now a resolving fetch applies only if it is still the
// latest request AND still belongs to the current mine wallet.
let standingReq = 0;

async function loadStanding(keepCurrent = false) {
  const wallet = mineWallet;
  const req = ++standingReq;
  if (!keepCurrent || mineStanding === undefined) mineStanding = undefined;
  if (!wallet || MODE !== 'live') { mineStanding = null; return; }
  try {
    const s = await fetchJson(FEED_ORIGIN + '/p/miners/' + wallet + '.json');
    if (req !== standingReq || mineWallet !== wallet) return; // superseded — discard
    mineStanding = s;
    standingSnapshot = feed.manifest ? feed.manifest.census_snapshot_id : null;
  } catch {
    if (req !== standingReq || mineWallet !== wallet) return; // superseded — discard
    mineStanding = null;
  }
  if (activeTab === 'mine' && !panelEl.hidden) renderPanel();
}

async function setMineWallet(addr) {
  const a = String(addr || '').trim();
  mineError = '';
  if (!WALLET_RE.test(a)) {
    mineError = 'That does not look like a Solana wallet address — check it and try again.';
    if (activeTab === 'mine') renderPanel();
    return false;
  }
  mineWallet = a;
  try { window.localStorage.setItem(MINE_KEY, a); } catch { /* session-only */ }
  applyMineMark();
  if (activeTab === 'mine') renderPanel();
  await loadStanding();
  return true;
}

function clearMineWallet() {
  mineWallet = null;
  mineStanding = undefined;
  standingSnapshot = null;
  standingReq += 1; // any in-flight standing fetch is now stale (M11)
  mineError = '';
  try { window.localStorage.removeItem(MINE_KEY); } catch { /* noop */ }
  scene.setMineMiner(null);
  if (activeTab === 'mine') renderPanel();
}

async function connectMineWallet() {
  const provider = window.solana;
  if (!provider || typeof provider.connect !== 'function') return;
  try {
    const res = await provider.connect();
    const pk = (res && res.publicKey) ? res.publicKey.toString()
      : (provider.publicKey ? provider.publicKey.toString() : null);
    if (pk) await setMineWallet(pk);
  } catch { /* declined — the paste path remains */ }
}

function solFmt(sol) {
  return (typeof sol === 'number' && isFinite(sol)) ? sol.toFixed(4) + ' SOL' : '—';
}

function renderMine() {
  const st = panelEl.scrollTop;
  let html = '<div class="lb-head"><div><div class="p-eyebrow">Your mine</div>' +
    '<div class="lb-title">The pit, about you</div></div></div>';
  if (!mineWallet) {
    html += '<div class="lb-empty">Name your wallet and the board re-centres on you: ' +
      'your miner wears a teal mark, and your standing — rounds, deployed SOL, the tiles ' +
      'you work — is read from the same live census the pit plays.</div>' +
      '<div class="mine-form"><input class="mine-input" id="mine-input" type="text" ' +
      'placeholder="Paste your wallet address" autocomplete="off" spellcheck="false">' +
      '<button class="mine-btn" data-mine-set="1">Set</button></div>' +
      (window.solana ? '<div class="mine-actions"><button class="mine-btn ghost" data-mine-connect="1">Connect wallet</button></div>' : '') +
      (mineError ? '<div class="mine-err">' + esc(mineError) + '</div>' : '') +
      '<div class="p-fine">Your address stays on this device (browser storage on this origin). ' +
      'Nothing is sent anywhere except the lookup of that address&rsquo;s public census record.</div>';
    panelEl.innerHTML = html;
    panelEl.scrollTop = st;
    return;
  }
  const v = profiles.view(mineWallet);
  const inRecords = recordsById.has(mineWallet);
  html += '<div class="p-sec">Your wallet</div>' +
    statRow('Address', mineWallet.slice(0, 8) + '…' + mineWallet.slice(-6)) +
    statRow('On this board', inRecords
      ? (v.roundTiles > 0 ? 'Mining — ' + formatSol(v.roundSol) + ' SOL this round' : 'In the round roster')
      : 'Not in the current round');
  if (v.roundTiles > 0) {
    html += statRow('Tiles this round', v.roundTiles + ' of 25') +
      '<div class="mine-tiles">' + v.roundTilesList.map((t) => '<span class="mine-tile">#' + t + '</span>').join('') + '</div>';
  }
  if (v.roundsActive > 0) {
    html += '<div class="p-sec">This visit — the rounds you watched</div>' +
      statRow('Rounds active', String(v.roundsActive)) +
      statRow('SOL deployed', formatSol(v.sol) + ' SOL') +
      statRow('Rounds on winning tile', String(v.wins));
  }
  if (MODE !== 'live') {
    html += '<div class="lb-empty">The demo pit runs on fixture miners, so no census standing ' +
      'can be shown for a real wallet here.</div>';
  } else if (mineStanding === undefined) {
    html += '<div class="lb-empty">Looking up your census record…</div>';
  } else if (mineStanding === null) {
    html += '<div class="lb-empty">No mining history in the census for this wallet — yet.<br>' +
      'The census holds the recorded rounds of the mine; if this wallet deploys, its record ' +
      'appears here after the census collects the round. Nothing about it has been invented.</div>';
  } else {
    const s = mineStanding;
    // HUNT-30 M9: the standing carries its own as-of (the census
    // snapshot it was derived from) — print it, so hours-old numbers
    // never pose as the present. The snapshot rolls every assembly
    // cycle and feedWatch re-fetches on the roll.
    const asOfRaw = s.as_of || s.substrate_as_of;
    const asOfDate = asOfRaw ? new Date(asOfRaw) : null;
    const asOfText = asOfDate && isFinite(asOfDate.getTime())
      ? asOfDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      : '—';
    html += '<div class="p-sec">Census standing</div>' +
      '<div class="p-fine" style="margin:0 0 6px">As of ' + esc(asOfText) +
        ' · snapshot round ' + esc(String(s.last_round ?? '—')) + '</div>' +
      statRow('Global rank', s.global_rank ? '#' + s.global_rank : '—') +
      statRow('Rounds in census', String(s.rounds_participated ?? '—')) +
      statRow('Deploys', String(s.deploys ?? '—')) +
      statRow('Lifetime deployed (chain)', solFmt(s.chain_lifetime_deployed_sol)) +
      statRow('Deployed in census window', solFmt(s.window_deployed_sol)) +
      statRow('Average deploy', solFmt(s.avg_deploy_sol)) +
      statRow('Active days', String(s.active_days ?? '—')) +
      statRow('Last round', String(s.last_round ?? '—')) +
      '<div class="p-lbl">Top tiles (census window)</div>' +
      '<div class="mine-tiles">' + (s.top_tiles || []).map((t) => '<span class="mine-tile">#' + t + '</span>').join('') + '</div>' +
      // HUNT-30 B8: `modelled` is read through a guard — a standing
      // file without the key used to throw inside this render and
      // blank the WHOLE Mine tab. Absent, the section renders its
      // rows as — and the rest of the tab stands.
      '<div class="p-sec">Modelled — the census&rsquo;s estimate, not a claim record</div>' +
      statRow('ORE won · MODELLED', (s.modelled && typeof s.modelled.ore_won === 'number' ? s.modelled.ore_won.toFixed(2) + ' ORE' : '—')) +
      statRow('Net SOL excl. ORE · MODELLED', solFmt(s.modelled ? s.modelled.net_sol_excl_ore : undefined)) +
      statRow('Break-even ORE price · MODELLED', (s.modelled && typeof s.modelled.breakeven_ore_price_sol === 'number' ? s.modelled.breakeven_ore_price_sol.toFixed(3) + ' SOL' : '—'));
  }
  html += '<div class="mine-actions">' +
    (inRecords ? '<button class="mine-btn" data-mine-find="1">Find my miner</button>' : '') +
    '<button class="mine-btn ghost" data-mine-clear="1">Clear</button></div>' +
    (inRecords
      ? '<div class="p-fine">Your miner wears the teal ring and the teal name plate — gold is for favourites and taps, teal is you.</div>'
      : '<div class="p-fine">Your miner joins the board at the next round he deploys in — the mark is applied at round open.</div>');
  panelEl.innerHTML = html;
  panelEl.scrollTop = st;
}

tabsEl.addEventListener('click', (e) => {
  if (!e.target || !e.target.closest) return;
  const b = e.target.closest('button[data-tab]');
  if (b) switchTab(b.getAttribute('data-tab'));
});

panelEl.addEventListener('click', (e) => {
  if (!e.target || !e.target.closest) return;
  if (e.target.closest('[data-mine-set]')) {
    const inp = document.getElementById('mine-input');
    setMineWallet(inp ? inp.value : '');
    return;
  }
  if (e.target.closest('[data-mine-connect]')) { connectMineWallet(); return; }
  if (e.target.closest('[data-mine-clear]')) { clearMineWallet(); return; }
  if (e.target.closest('[data-mine-find]')) {
    if (mineWallet) { selectMiner(mineWallet); switchTab('pit'); }
    return;
  }
  const fav = e.target.closest('[data-fav]');
  if (fav) {
    toggleFav(fav.getAttribute('data-fav'));
    return;
  }
  const row = e.target.closest('[data-miner]');
  if (row) {
    selectMiner(row.getAttribute('data-miner'));
    switchTab('pit');
  }
});

function updateFacts() {
  factRoundEl.textContent = state.round === null ? '—' : String(state.round);
  // Miners MINING this round = miners who have deployed at least
  // once in it (the fold's deployed set). History: this line first
  // summed per-tile miner_count (double-counting multi-tile miners —
  // "1961 miners" for a 155-miner round; ledger 285), then read the
  // round_open roster size — which still overclaimed, counting
  // roster miners who never deploy a lamport (HUNT-30 M1: fixture
  // ordinary-1's roster is 24, its miners are 21, and a live round
  // claimed 150+ miners before the first deploy landed).
  factMinersEl.textContent = String(state.deployed_miners ? state.deployed_miners.size : 0);
  factPotEl.textContent = formatSol(state.total_deployed_lamports) + ' SOL';
  // Leader readout (concept rework, 2026-12-05): the plinth + heat
  // show WHERE the money is comparatively; the exact figure for the
  // tile carrying the round rides here — one number, for the leader
  // only, from the fold (never the render state).
  if (factLeaderEl) {
    let leadTile = -1;
    let leadLamports = 0;
    for (let i = 0; i < (state.tiles || []).length; i++) {
      const v = state.tiles[i].deployed_lamports || 0;
      if (v > leadLamports) { leadLamports = v; leadTile = i; }
    }
    factLeaderEl.textContent = leadTile >= 0 && state.total_deployed_lamports > 0
      ? ' · Tile ' + leadTile + ' leads · ' + formatSol(leadLamports) + ' SOL'
      : '';
  }
}

// The close banner carries up to two facts (HUNT-30 M4): the winner
// line and the motherlode line. They used to overwrite each other in
// the same element — fixture rounds emit motherlode 250 ms after
// round_close, live rounds 1.5 s before, so in BOTH modes one of the
// two facts was never readable. Now each event writes its own line,
// the lines render in one canonical order (winner first, motherlode
// under it) in both modes, and both stay up until the close
// sequence's EXIT clears the banner — each gets the full
// celebrate+hold dwell (~2.5 s), never a 250 ms flash.
const bannerLines = { winner: null, motherlode: null };

function renderBanner() {
  const lines = [];
  if (bannerLines.winner) lines.push(bannerLines.winner);
  if (bannerLines.motherlode) lines.push(bannerLines.motherlode);
  if (!lines.length) {
    bannerEl.innerHTML = '';
    bannerEl.style.opacity = '0';
    return;
  }
  bannerEl.innerHTML = lines.map((t) => '<div>' + esc(t) + '</div>').join('');
  bannerEl.style.opacity = '1';
}

function showBanner(text) {
  // Plain single-message banner (loop errors, the loading state).
  bannerLines.winner = text;
  bannerLines.motherlode = null;
  renderBanner();
}

function hideBanner() {
  bannerLines.winner = null;
  bannerLines.motherlode = null;
  renderBanner();
}

// One render pass over the DOM surfaces (facts, badges, profile,
// panel). Called at most once per animation frame from playEvents —
// see the render-scheduling note there (HUNT-30 B5/P1).
function renderSurfaces() {
  updateFacts();
  if (openProfileId) renderProfile();
  updateBadges();
  updateQueueLine();
  // The mine tab's address input is never re-rendered out from under
  // the viewer's fingers; every other panel is a live view on the fold.
  if (!panelEl.hidden && !(activeTab === 'mine' && !mineWallet)) renderPanel();
}

// ---- TILE LABELS + HEAT LEGEND + OUTSIDE QUEUE LINE ----
// (owner orders 2026-12-06: the full-board heat map and the outside
// queue.) The labels are DOM chips positioned over the 3D board every
// animation frame — they must track the camera even when no deploy
// event arrives (a drag re-frames the board without touching the
// fold). Text updates only when a tile's numbers change; the
// transform updates every frame. The chips are dark-on-cream so they
// stay readable over any heat colour, and the FULL badge is text, so
// a full tile reads full even without colour.
const labelDivs = [];
let labelValues = [];
let labelScales = [];
let lastQueueSig = null;

function updateTileLabels() {
  if (!tileLabelsEl) return;
  const labels = (typeof scene.tileLabels === 'function') ? scene.tileLabels() : [];
  if (labelDivs.length === 0) {
    for (let i = 0; i < 25; i++) {
      const d = document.createElement('div');
      d.className = 'tile-label';
      d.hidden = true;
      tileLabelsEl.appendChild(d);
      labelDivs.push(d);
    }
  }
  for (let i = 0; i < 25; i++) {
    const lab = labels[i];
    const div = labelDivs[i];
    if (!lab || !lab.visible) { div.hidden = true; continue; }
    div.hidden = false;
    div.style.transform = 'translate(' + lab.x.toFixed(1) + 'px,' + lab.y.toFixed(1) + 'px) translate(-50%,-50%)';
    // The label shrinks with its tile's on-screen pitch (scene.js):
    // set only when it moves, so a camera drag doesn't rewrite 25
    // style properties every frame for no change.
    if (labelScales[i] !== lab.scale) {
      labelScales[i] = lab.scale;
      div.style.setProperty('--ls', lab.scale);
    }
    const val = lab.sol.toFixed(2) + '|' + lab.count + '|' + (lab.full ? 'F' : '');
    if (labelValues[i] !== val) {
      labelValues[i] = val;
      div.innerHTML = '<span class="tl-sol">' + lab.sol.toFixed(2) + ' SOL</span>' +
        '<span class="tl-count">' + lab.count + (lab.count === 1 ? ' miner' : ' miners') + '</span>' +
        (lab.full ? '<span class="tl-full">FULL</span>' : '');
    }
  }
}

// The queue line is the waiting line in words: how many are outside,
// who is next. It shows only while anyone waits; the moment the last
// miner places, it hides. Overflow past the perimeter's slots gets a
// chip that opens the panel listing the rest — nobody is ever clipped
// away silently.
function updateQueueLine() {
  if (!queueLineEl) return;
  const qs = (typeof scene.queueState === 'function') ? scene.queueState() : null;
  if (!qs || qs.count === 0) {
    queueLineEl.hidden = true;
    if (queuePanelEl) queuePanelEl.hidden = true;
    lastQueueSig = '';
    return;
  }
  const sig = qs.count + '|' + qs.overflow + '|' + qs.members.slice(0, 3).map((m) => m.tag).join(',');
  if (sig === lastQueueSig) return;
  lastQueueSig = sig;
  // The overflow panel is a live view too: if it is open, its list
  // follows the line as miners place.
  if (queuePanelEl && !queuePanelEl.hidden) renderQueuePanel(qs);
  const next = qs.members.slice(0, 3).map((m) => esc(m.tag)).join(', ');
  queueLineEl.hidden = false;
  queueLineEl.innerHTML = '<span class="queue-text">Waiting outside: <b>' + qs.count + '</b>' +
    (next ? ' — next: ' + next : '') + '</span>' +
    (qs.overflow > 0 ? '<button type="button" id="queue-more" class="queue-more">+' + qs.overflow + ' more</button>' : '');
  const moreBtn = document.getElementById('queue-more');
  if (moreBtn) moreBtn.addEventListener('click', () => {
    const open = queuePanelEl.hidden;
    if (open) renderQueuePanel(qs);
    queuePanelEl.hidden = !open;
  });
}

function renderQueuePanel(qs) {
  if (!queuePanelEl) return;
  const rows = qs.members.slice(qs.shown).map((m) =>
    '<div class="qp-row"><span class="qp-pos">#' + m.pos + '</span><span class="qp-tag">' + esc(m.tag) + '</span>' +
    '<span class="qp-state">' + (m.deploys === 0 ? 'waiting' : 'placing') + '</span></div>').join('');
  queuePanelEl.innerHTML = '<div class="qp-head">Waiting outside — beyond the line (' + qs.overflow + ' more)</div>' + rows +
    '<button type="button" class="qp-close">Close</button>';
  queuePanelEl.querySelector('.qp-close').addEventListener('click', () => { queuePanelEl.hidden = true; });
}

// The label loop runs every frame, independent of the event fold:
// labels must follow the camera through drags and pinches, and the
// queue line must drain the frame a miner places — neither waits for
// the next deploy event to re-render.
function labelLoop() {
  updateTileLabels();
  updateQueueLine();
  requestAnimationFrame(labelLoop);
}

async function playEvents(events) {
  state = createRoundState();
  const player = new EventPlayer(events);

  // Render scheduling (HUNT-30 B5/P1): the fold and the render used
  // to run at the same rate — every deploy event (up to ~86/s, and
  // thousands in one tick after a stall) re-ran updateFacts, a full
  // roundRanks() sort for the badges, and wholesale innerHTML
  // rebuilds of the leaderboard and profile. That stack is what
  // produced multi-second main-thread freezes and rows churning
  // under the reader's finger. Now the handler FOLDS every event
  // (truth, in order, complete) and only marks the surfaces dirty;
  // the frame loop below renders at most once per frame, after the
  // tick's whole batch has landed.
  let renderDirty = false;

  player.onEvent((ev) => {
    applyEvent(state, ev);
    profiles.apply(ev);

    if (ev.kind === 'round_open') {
      recordsById.clear();
      for (const m of ev.miners || []) recordsById.set(m.id, m);
      scene.setMiners(figuresFor(ev.miners || []));
      applyMineMark();
      hideBanner();
      if (MODE === 'live' && !feed.boardReady) {
        // HUNT-30 M8: the first round is on the board — the feed
        // line may claim LIVE from here.
        feed.boardReady = true;
        updateFeedLine();
      }
    }

    scene.applyEvent(ev);

    if (ev.kind === 'round_close') {
      bannerLines.winner = 'Tile ' + ev.winning_tile + ' wins — ' + formatSol(ev.winning_tile_lamports) + ' SOL on the tile';
      renderBanner();
    }

    if (ev.kind === 'motherlode') {
      bannerLines.motherlode = 'MOTHERLODE — ' + formatOre(ev.amount_ore_atomic) + ' ORE on Tile ' + ev.tile;
      renderBanner();
    }

    renderDirty = true;
  });

  player.play();

  // The inter-round wait lives INSIDE the closing sequence (ROUND
  // LIFECYCLE, miners.js): the round resolves only when the event
  // stream is finished AND the close sequence — celebrate, hold,
  // exit, empty — has settled, so the next round_open can never cut
  // the old round off mid-gesture. The banner clears as the EXIT
  // begins (it never lingers into the next round).
  //
  // The safety net is FRAME-COUNTED, never wall-clock: it arms only
  // once the stream has finished, and trips only after 1500 further
  // frames without the close settling (the sequence needs ~240 at
  // 60fps). A wall-clock cap armed any earlier can fire mid-round in
  // a slow or throttled renderer — frames stretch, the round is
  // still playing, and the loop restarts over a live board (caught
  // by the seams rig in a starved headless run, 2026-12-05). Frame
  // counting scales with the renderer itself: the net can only trip
  // on a genuine seam bug, never on a slow device.
  await new Promise((resolve) => {
    let done = false;
    let settleFrames = 0;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    const step = (now) => {
      if (done) return;
      player.tick(now);
      if (renderDirty) {
        renderDirty = false;
        renderSurfaces();
      }
      if (player.finished) {
        const phase = scene.closePhase();
        if (phase === 'exit' || phase === 'empty' || phase === 'done') {
          hideBanner();
        }
        if (scene.closeSettled()) {
          finish();
          return;
        }
        settleFrames += 1;
        if (settleFrames > 1500) {
          finish();
          return;
        }
      }
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fixtureLoop() {
  while (true) {
    for (const name of ROUND_ORDER) {
      const { events } = await loadFixtureRound(fetchJson, name);
      await playEvents(events);
    }
  }
}

// The current round set, fetched incrementally (HUNT-30 P5): the
// manifest names the window's round numbers; a round's content is
// immutable once the assembly reconciles it, so the app fetches only
// the rounds it has never seen — one small file each — instead of
// re-downloading the whole 4.1 MB rounds.json every snapshot cycle
// (~55 MB/hour on a metered connection). A serve without per-round
// files (404) falls back to the one wholesale fetch, exactly as
// before. Throws if any wanted round is still missing afterwards
// (the caller's failure accounting, HUNT-30 M7, takes it from there).
async function fetchRoundsSet() {
  const want = (feed.manifest && feed.manifest.rounds) || [];
  const missing = want.filter((n) => !feed.cache.has(n));
  if (missing.length) {
    let perRoundOk = true;
    for (const n of missing) {
      try {
        feed.cache.set(n, await fetchJson(FEED_ORIGIN + '/p/rounds/' + n + '.json'));
      } catch {
        perRoundOk = false;
        break;
      }
    }
    if (!perRoundOk) {
      const all = await fetchJson(FEED_ORIGIN + '/p/rounds.json');
      for (const r of (all.rounds || [])) feed.cache.set(r.round, r);
    }
  }
  const keep = new Set(want);
  for (const k of [...feed.cache.keys()]) {
    if (!keep.has(k)) feed.cache.delete(k);
  }
  const set = want.map((n) => feed.cache.get(n)).filter(Boolean);
  // Completeness is judged on PLAYABLE rounds, not on the full
  // manifest window: the pre-P5 wholesale path played whatever
  // the bulk file carried, and a manifest listing a round whose
  // file is missing must not veto the rounds that did arrive
  // (the stacks rig's single-round feed is exactly that shape).
  // The cycle fails only when nothing playable was obtained —
  // that is what M7's degraded counter counts.
  if (want.length && set.length === 0) {
    throw new Error('rounds unavailable: 0/' + want.length);
  }
  return set;
}

async function liveLoop() {
  let exitReason = 'stale';
  while (MODE === 'live') {
    try { await refreshManifest(); } catch { /* keep last good */ }
    if (feedState() === 'dead') break;
    let set;
    try {
      set = await fetchRoundsSet();
      if (feed.roundsFailures > 0 || feed.degraded) {
        feed.roundsFailures = 0;
        feed.degraded = false;
        updateFeedLine();
      }
    } catch {
      // HUNT-30 M7: rounds failing while the manifest answers is a
      // degraded feed, not a live one — say so after the second
      // consecutive failure, and after a bounded retry window
      // (~30 s) fall back to the labelled fixture loop rather than
      // sitting empty under a LIVE label forever.
      feed.roundsFailures += 1;
      if (feed.roundsFailures >= 2 && !feed.degraded) {
        feed.degraded = true;
        updateFeedLine();
      }
      if (feed.roundsFailures >= 6) {
        exitReason = 'unreachable';
        break;
      }
      await sleep(5000);
      continue;
    }
    // HUNT-30 M8: until the first round is on the board, the board
    // itself carries the loading state (the feed line says the same).
    if (!feed.boardReady) showBanner('Loading live rounds…');
    const fresh = set.filter((r) => r.round > feed.lastPlayed);
    const toPlay = fresh.length ? fresh : set;
    for (const rd of toPlay) {
      await playEvents(rd.events);
      feed.lastPlayed = Math.max(feed.lastPlayed, rd.round);
      updateFeedLine();
      if (MODE !== 'live' || feedState() === 'dead') break;
    }
    if (feedState() === 'dead') break;
    await sleep(3000);
  }
  // The feed died (data older than the manifest's own dead budget)
  // or its rounds stopped loading: fall back to the fixture loop,
  // LABELLED with the true reason (HUNT-30 M6) — never pose as live.
  MODE = 'fixture';
  feedLost = true;
  feedLostReason = exitReason;
  updateFeedLine();
  fixtureLoop().catch((err) => showBanner('The mine is quiet — ' + err.message));
}

async function boot() {
  updateBadges();
  updateFeedLine();
  if (mineWallet && !WALLET_RE.test(mineWallet)) mineWallet = null;
  if (urlParams.has('fixture')) {
    MODE = 'fixture';
  } else {
    try {
      await refreshManifest();
      if (feedState() === 'dead') {
        // HUNT-30 M6: the manifest answered — the feed is STALE,
        // not unreachable, and the label must say which.
        MODE = 'fixture';
        feedLost = true;
        feedLostReason = 'stale';
      } else {
        MODE = 'live';
      }
    } catch {
      MODE = 'fixture';
      feedLost = true;
      feedLostReason = 'unreachable';
    }
  }
  updateFeedLine();
  if (mineWallet) loadStanding();
  setInterval(feedWatch, 30000);
  if (MODE === 'live') {
    liveLoop().catch((err) => showBanner('The mine is quiet — ' + err.message));
  } else {
    fixtureLoop().catch((err) => showBanner('The mine is quiet — ' + err.message));
  }
}

boot();

window.__quarry = {
  getState: () => state,
  snapshot: () => ({
    round: state.round,
    total_deployed_lamports: state.total_deployed_lamports,
    winning_tile: state.winning_tile,
    closed: state.closed,
    motherlode: state.motherlode,
    homes: scene.snapshotHomes()
  }),
  openProfile,
  closeProfile,
  selectMiner,
  switchTab,
  toggleFav,
  tabs: () => ({
    active: activeTab,
    board: roundRanks().map((r) => ({ id: r.id, sol: r.sol, wins: r.wins })),
    favourites: favourites.list(),
    favPersistent: favourites.isPersistent()
  }),
  profileView: (id) => profiles.view(id),
  profileOpen: () => openProfileId,
  mode: () => MODE,
  feedInfo: () => ({
    mode: MODE,
    state: MODE === 'live' ? feedState() : 'fixture',
    ageS: feedAgeS(),
    feedLine: feedLineEl.textContent,
    manifest: feed.manifest,
    lastPlayed: feed.lastPlayed
  }),
  setMineWallet,
  clearMineWallet,
  mine: () => ({
    wallet: mineWallet,
    standing: mineStanding === undefined ? 'loading' : mineStanding,
    view: mineWallet ? profiles.view(mineWallet) : null,
    inRecords: mineWallet ? recordsById.has(mineWallet) : false
  }),
  tags: () => (typeof scene.tagStates === 'function' ? scene.tagStates() : []),
  minerScreenPos: (id) => scene.minerScreenPos(id),
  minerPos: (id) => scene.minerProbe(id),
  lifecycle: () => scene.lifecycle(),
  tiles: () => scene.tileWeights(),
  tileHeat: () => (typeof scene.tileHeat === 'function' ? scene.tileHeat() : []),
  tileLabels: () => (typeof scene.tileLabels === 'function' ? scene.tileLabels() : []),
  queue: () => (typeof scene.queueState === 'function' ? scene.queueState() : { count: 0, waiting: 0, placing: 0, cleared: false, members: [], shown: 0, overflow: 0, slots: 0 }),
  queueScreenPos: (s) => (typeof scene.queueScreenPos === 'function' ? scene.queueScreenPos(s) : null),
  // Rig probe: the miner id a tap at (x, y) would pick, or null —
  // lets a rig assert tap behaviour without synthesising pointer
  // events (the gesture path itself is proven by the CDP tap test).
  pick: (x, y) => (typeof scene.pickAt === 'function' ? scene.pickAt(x, y) : null),
  tileScreenPos: (t) => (typeof scene.tileScreenPos === 'function' ? scene.tileScreenPos(t) : null),
  tagScreenPos: (id) => scene.tagScreenPos(id),
  interaction: () => scene.interactionState()
};