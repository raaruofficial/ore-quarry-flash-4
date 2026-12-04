import { createRoundState, applyEvent, EventPlayer, loadFixtureRound, formatSol, formatOre } from './feed.js';
import { createScene } from './scene.js';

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

const scene = createScene(pitEl);
scene.start();
window.addEventListener('resize', () => scene.resize());

let state = createRoundState();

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

    if (ev.kind === 'round_open') {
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
  })
};