// Miner profiles — in-house addition (owner-directed, 2026-12-04).
//
// A second, per-miner fold over the same fixture event stream the pit
// already plays. It mirrors the Ore Pit cockpit's miner profile (lifetime
// deployed / returned / rounds + current-round position) and HAUNT's
// dossier (identity, deploy counts, tile fingerprint) using ONLY what the
// fixture world can prove: miners.json identity + lifetime record, and
// aggregates this fold computes from deploy / round_close events.
//
// Nothing here invents a number. Fields the cockpit shows that need a
// live chain (unclaimed balances, claim state, returned SOL, USD values)
// are absent by design — the card says so in its fine print.
//
// Session aggregates accumulate across the ambient loop's rounds (the
// loop is the observation window); the miners.json lifetime fields are
// the fixture's own record and are labelled as such on the card.

function blankAgg() {
  return {
    deploys: 0,
    sol: 0,
    rounds: new Set(),
    wins: 0,
    perTile: new Array(25).fill(0),
    firstRound: null,
    lastRound: null
  };
}

export function createProfileTracker() {
  const session = new Map(); // miner id -> lifetime-of-the-loop aggregates
  let current = new Map();   // miner id -> { sol, tiles:Set } for the open round
  let currentRound = null;

  function agg(id) {
    let a = session.get(id);
    if (!a) {
      a = blankAgg();
      session.set(id, a);
    }
    return a;
  }

  function apply(ev) {
    if (!ev || typeof ev !== 'object') return;

    switch (ev.kind) {
      case 'round_open': {
        current = new Map();
        currentRound = ev.round;
        break;
      }
      case 'deploy': {
        const a = agg(ev.miner);
        a.deploys += 1;
        a.sol += ev.amount_lamports;
        if (ev.tile >= 0 && ev.tile < 25) a.perTile[ev.tile] += ev.amount_lamports;
        a.rounds.add(ev.round);
        if (a.firstRound === null) a.firstRound = ev.round;
        a.lastRound = ev.round;

        let c = current.get(ev.miner);
        if (!c) {
          c = { sol: 0, tiles: new Set() };
          current.set(ev.miner, c);
        }
        c.sol += ev.amount_lamports;
        c.tiles.add(ev.tile);
        break;
      }
      case 'round_close': {
        // `wins` counts rounds where the miner had deployed on the
        // winning tile — PRESENCE, at any amount (HUNT-30 M5: a flat
        // spreader touches every tile, so he "won" 93%-of-rounds
        // under the old 'Wins' label; the stat is now labelled
        // 'Rounds on winning tile' everywhere it is printed, which
        // is exactly what this counts — no more, no less).
        for (const [id, c] of current) {
          if (c.tiles.has(ev.winning_tile)) agg(id).wins += 1;
        }
        break;
      }
      default:
        break;
    }
  }

  // The card's view of one miner. Pure read — safe to call every event.
  function view(id) {
    const a = session.get(id);
    const c = current.get(id);
    const sol = a ? a.sol : 0;

    let topTile = -1;
    let topSol = 0;
    if (a) {
      for (let i = 0; i < 25; i++) {
        if (a.perTile[i] > topSol) {
          topSol = a.perTile[i];
          topTile = i;
        }
      }
    }

    return {
      id,
      deploys: a ? a.deploys : 0,
      sol,
      roundsActive: a ? a.rounds.size : 0,
      wins: a ? a.wins : 0,
      perTile: a ? a.perTile.slice() : new Array(25).fill(0),
      firstRound: a ? a.firstRound : null,
      lastRound: a ? a.lastRound : null,
      topTile,
      topShare: sol > 0 && topTile >= 0 ? topSol / sol : 0,
      solPerDeploy: a && a.deploys > 0 ? sol / a.deploys : 0,
      roundSol: c ? c.sol : 0,
      roundTiles: c ? c.tiles.size : 0,
      roundTilesList: c ? [...c.tiles].sort((a, b) => a - b) : [],
      currentRound
    };
  }

  return { apply, view };
}
