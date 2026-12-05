import { createRoundState, applyEvent, EventPlayer, loadFixtureRound, formatSol, formatOre } from './feed.js';
import { createScene } from './scene.js';
import { createProfileTracker } from './profile.js';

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
const profileEl = document.getElementById('profile');

const scene = createScene(pitEl);
scene.start();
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

function hexCss(hex) {
  return '#' + (hex >>> 0).toString(16).padStart(6, '0');
}

function sol2(lamports) {
  const whole = Math.floor(lamports / 1e9);
  const frac2 = Math.floor((lamports % 1e9) / 1e7);
  return whole + '.' + String(frac2).padStart(2, '0');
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
        '<div class="p-sub">' + esc(record.id) +
          ' · <span class="p-rank">rank #' + record.global_rank + '</span></div>' +
      '</div>' +
      '<button class="p-close" data-close="1" aria-label="Close profile">&times;</button>' +
    '</div>' +
    '<div class="p-sec">Current round</div>' +
    statRow('Deployed this round', formatSol(v.roundSol) + ' SOL') +
    statRow('Share of round', share.toFixed(1) + '%') +
    statRow('Tiles working', v.roundTiles + ' of 25') +
    statRow('Standing on', home ? 'tile ' + home.tile : 'the rim') +
    '<div class="p-sec">In the pit — this loop</div>' +
    statRow('Deploys', String(v.deploys)) +
    statRow('SOL deployed', formatSol(v.sol) + ' SOL') +
    statRow('Rounds active', String(v.roundsActive)) +
    statRow('Wins', String(v.wins)) +
    statRow('SOL / deploy', formatSol(Math.round(v.solPerDeploy)) + ' SOL') +
    (v.topTile >= 0
      ? statRow('Top tile', '#' + v.topTile + ' · ' + Math.round(v.topShare * 100) + '% of SOL')
      : '') +
    '<div class="p-lbl">Tile fingerprint</div>' +
    fingerprintGrid(v.perTile) +
    '<div class="p-sec">Lifetime record</div>' +
    statRow('Lifetime deployed', formatSol(record.lifetime_deployed_lamports) + ' SOL') +
    statRow('Lifetime ORE rewards', formatOre(record.lifetime_rewards_ore_atomic) + ' ORE') +
    statRow('Global rank', '#' + record.global_rank) +
    '<div class="p-fine">Fixture record — the pit&rsquo;s demo census. Unclaimed balances, ' +
      'returns and claims are live-chain data; the Quarry shows only what the ' +
      'record contains — never an invented number.</div>';
}

function openProfile(id) {
  if (!recordsById.has(id)) return;
  openProfileId = id;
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
  if (e.target && e.target.closest && e.target.closest('[data-close]')) closeProfile();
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

function updateFacts() {
  factRoundEl.textContent = state.round === null ? '—' : String(state.round);
  factMinersEl.textContent = String((state.tiles || []).reduce((sum, tile) => sum + (tile.miner_count || 0), 0));
  factPotEl.textContent = formatSol(state.total_deployed_lamports) + ' SOL';
}

function showBanner(text) {
  bannerEl.textContent = text;
  bannerEl.style.opacity = '1';
}

function hideBanner() {
  bannerEl.style.opacity = '0';
}

async function playRound(name) {
  const { events } = await loadFixtureRound(fetchJson, name);
  state = createRoundState();
  const player = new EventPlayer(events);

  player.onEvent((ev) => {
    applyEvent(state, ev);
    profiles.apply(ev);

    if (ev.kind === 'round_open') {
      recordsById.clear();
      for (const m of ev.miners || []) recordsById.set(m.id, m);
      scene.setMiners(ev.miners);
      hideBanner();
    }

    scene.applyEvent(ev);

    if (ev.kind === 'round_close') {
      showBanner('Tile ' + ev.winning_tile + ' wins — ' + formatSol(ev.winning_tile_lamports) + ' SOL on the tile');
    }

    if (ev.kind === 'motherlode') {
      showBanner('MOTHERLODE — ' + formatOre(ev.amount_ore_atomic) + ' ORE on Tile ' + ev.tile);
    }

    updateFacts();
    if (openProfileId) renderProfile();
  });

  player.play();

  await new Promise((resolve) => {
    const step = (now) => {
      player.tick(now);
      if (player.finished) {
        setTimeout(resolve, 4000);
      } else {
        requestAnimationFrame(step);
      }
    };
    requestAnimationFrame(step);
  });
}

async function loop() {
  while (true) {
    for (const name of ROUND_ORDER) {
      await playRound(name);
    }
  }
}

loop().catch(err => {
  showBanner('The mine is quiet — ' + err.message);
});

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
  profileView: (id) => profiles.view(id),
  profileOpen: () => openProfileId,
  minerScreenPos: (id) => scene.minerScreenPos(id),
  tagScreenPos: (id) => scene.tagScreenPos(id),
  interaction: () => scene.interactionState()
};