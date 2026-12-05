# CANON — ORE Quarry

Verified live 2026-12-04: this tree is repo `raaruofficial/ore-quarry-flash-4`,
branch `main`, head `9fa5802` (snap overhaul, 2026-12-05 UTC) read firsthand
today; the live URL below was fetched today and serves the app.

## What it IS
The ORE Quarry is the **ambient-only HAUNT companion** (owner ruling
2026-12-04 14:57 PST): a live mine visual — Sim City-style miner placement on
the tiles, HAUNT heat language, tap-a-miner profile cards, .skr name tags,
leaderboard, favourites — over fixture rounds today, with the live poller
feed as a drop-in at the contract seam. The CURRENT DIRECTION lives here:
commission 4 (DeepSeek Flash) + owner-directed in-house commits on top
(camera `05b15be`, heat `3507a08`, profiles `b7d0b9c`, snap overhaul
`9fa5802`).

**LIVE FEED LANDED 2026-12-05 (owner order 10:31 PST, "get it ready"):**
the board now plays the LIVE CENSUS by default. An assembly on the estate
VM (`~/workspace/ore-intel/quarry/assemble.py`, 2-minute systemd timer)
folds the poller's census (rounds_v4 + miners_v4) into fixture-format
rounds — a round is served only if its per-wallet rows reconcile EXACTLY
with its round context — and serves them from ore-spare
(https://quarry.137-184-143-128.sslip.io, containment pattern). The board
carries a feed line at all times: LIVE + data age, STALE past 10 minutes,
and past 30 minutes (or unreachable at boot) it falls back to the fixture
loop LABELLED as demo data — a stale or fixture surface never poses as
live. The YOUR-MINE view ships with it: a visitor names their wallet,
their figure wears the TEAL mark (gold stays selection/favourites), and
the Mine tab reads their standing from the same census (substrate
history + the live fold; modelled figures labelled MODELLED; a wallet
with no census history gets the truthful empty state). Identity
exclusions (service_exclusions.json) bind this surface like every other:
aggregates stay chain-true, the excluded wallet gets no record, figure,
or standing. Fixtures remain the fallback + the determinism suite's
subject (47/47). Day-selling is still NOT wired — the per-day ladder
flips only on the owner's separate step.
**Live: https://raaruofficial.github.io/ore-quarry-flash-4/**

**PRESENTATION OVERHAUL 2026-12-05 (owner order 12:38 PST, after the
live board DEVICE-FAILED on his phone — every miner piled on one
tile, animations broken):** the figure system is now the Sim City
standing population this file's ruling always described. The old
model (rim queue + walk-to-tile on every deploy, designed at fixture
scale of 48) is gone: a miner pops in standing on his first deploy's
tile, works in place (pick cycle + deploy hop/pulse), and changes
tile only by one short hop when his deserved tile has been stable —
deserved = his clearly dominant tile (>= 1.5x runner-up, >= 20% of
his total) or, for the flat-spread majority who have no dominant
tile (152 of 155 in live round 498449 deploy exactly equal lamports
on every tile), a deterministic identity-hash pick from the tiles he
works, so the population distributes instead of piling onto tile 0
(sweep order made both literal readings degenerate). The full round
roster renders (the payload's 48-figure flag is no longer honoured
as a render cap; the payload is untouched). Placement decisions run
on the event clock; figure animation is wall-clock-true. Proven by
the motion rig (`~/workspace/ore-intel/quarry/motion.js`, recorded
round 498449 replay): population settles across all 25 tiles, max
tile share ~9%, standing positions exactly stable, EMULATION-PROVEN.

## What it is NOT
- NOT a three-tenant app: the one-visual-three-tenants concept (Present /
  HAUNT / NIGHTSHIFT tabs) is SUPERSEDED for the Quarry (2026-12-04 ruling).
  Replay belongs to HAUNT proper; the ghost layer to NIGHTSHIFT standalone.
- NOT the earlier comparison builds: `ore-quarry-flash` (attempt 2),
  `ore-quarry-flash-3` (commission 3) — exhibits for comparison, not the
  direction.
- NOT the in-house full build (see the pointer in `~/workspace/ore-quarry-shell`):
  that is the build of record as a *comparison* product and stays live at
  https://raaruofficial.github.io/ore-quarry/ until the owner adopts a
  replacement.

## Source of record
- This tree + its repo. Fixtures: mulberry32 seed 20261204, 24 miners,
  5 rounds incl. the 131.00 ORE motherlode on tile 9.
- Proof surface: headless captures reviewed to the last frame for visual
  claims (EMULATION-PROVEN ceiling); a handset pass is still owed for
  fps/thermal/touch claims — none may be reported above that grade until run.
