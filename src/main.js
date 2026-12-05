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
      '<button class="star' + (favourites.isFav(openProfileId) ? ' on' : '') +
        '" data-fav="' + esc(openProfileId) + '" aria-label="Favourite this miner">' +
        (favourites.isFav(openProfileId) ? '★' : '☆') + '</button>' +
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
        '<div class="lb-name">' + esc(r.record.handle) + '.skr' +
          '<small>' + esc(r.id) +
          (r.wins > 0 ? ' · ' + r.wins + (r.wins === 1 ? ' win' : ' wins') + ' this loop' : '') +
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
  const favRecords = favourites.list()
    .map((id) => recordsById.get(id))
    .filter((r) => !!r);
  let html =
    '<div class="lb-head"><div><div class="p-eyebrow">Favourites</div>' +
    '<div class="lb-title">Your miners</div></div>' +
    '<div class="lb-count">' + favRecords.length + ' starred</div></div>';
  if (!favRecords.length) {
    html += '<div class="lb-empty">No favourites yet.<br>Star a miner from the leaderboard or his profile card — your people will line up here.</div>';
  } else {
    html += '<div class="fav-grid">';
    for (const record of favRecords) {
      const liv = scene.liveryFor(record) || { torso: 0x888888, helmet: 0x555555 };
      const initials = record.handle.replace(/[^a-z0-9]/gi, '').slice(0, 2).toUpperCase();
      const inRound = rankOf.has(record.id);
      html +=
        '<div class="fav-chip" data-miner="' + esc(record.id) + '">' +
          '<div class="p-ident" style="background:linear-gradient(135deg,' +
            hexCss(liv.torso) + ',' + hexCss(liv.helmet) + ')">' + esc(initials) + '</div>' +
          '<div class="fav-meta"><div class="fav-name">' + esc(record.handle) + '.skr</div>' +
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
}

function switchTab(name) {
  activeTab = name === 'board' || name === 'favs' ? name : 'pit';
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

tabsEl.addEventListener('click', (e) => {
  if (!e.target || !e.target.closest) return;
  const b = e.target.closest('button[data-tab]');
  if (b) switchTab(b.getAttribute('data-tab'));
});

panelEl.addEventListener('click', (e) => {
  if (!e.target || !e.target.closest) return;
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
    updateBadges();
    if (!panelEl.hidden) renderPanel();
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

updateBadges();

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
  minerScreenPos: (id) => scene.minerScreenPos(id),
  tagScreenPos: (id) => scene.tagScreenPos(id),
  interaction: () => scene.interactionState()
};