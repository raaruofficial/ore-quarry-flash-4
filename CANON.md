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
scale of 48) is gone: a miner rises in on his DESERVED tile (see
Round lifecycle below), works in place (pick cycle + deploy
hop/pulse), and changes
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

## Where the money reads (owner order 2026-12-05 13:58 PST)
The gold-bar stacks are DELETED (owner: they "obscure the worker and
tile view and serve no clear purpose"). The TILE ITSELF carries the
weight now, and nothing rises between the viewer and a worker ever
again. Two channels, both driven by the tile's SHARE of the round's
deployed total (share, never raw lamports, so the read is comparable
across rounds): (1) PLINTH — the tile slab itself rises by
0.22 × heat(share) (≈1/5 of a figure's height at saturation), with
an absolute cap of 0.30 world units even mid-flare (observed max
0.255 across the proof runs; the slab grows under the figures'
feet, feet track it exactly, the slab's base never leaves the
terrace); (2) HEAT — the tile surface runs the HAUNT ramp at the
same smoothed value. heat(share) = clamp01(share × 6.25): an
average tile (4%) reads 0.25, a tile at 4× average saturates. The
exact figure is text, not geometry: the facts line names the leader
("Tile N leads · X SOL") and every tile's profile carries its own
deployed SOL. At the close the winner's plinth flares (its rise
holds at flare height, heat pinned at max, the existing gold burst
fires from the tile's centre); losers' heat dies and their plinths
sink with the round; a motherlode winner flares at full rate with
the geyser. Proven by the stacks rig
(`~/workspace/ore-intel/quarry/stacks.js`, recorded round 498449
even + a crafted 46%-on-one-tile replay): 17/17 — rise never above
0.255 in play, feet-on-plinth exact, even board uniform (heat
spread 0.084, max plinth 0.062), lopsided tile saturated at heat
1.00 with a 0.174 rise margin over the field, winner flare 1.00,
losers sunk to a 0.012 median; frames reviewed to the last frame,
EMULATION-PROVEN (fix ledger 284).

HEAT RAMP — OWNER RULING 2026-12-05 21:34 PST (resolves owner-call
O2): the HAUNT navy->blue->green ramp is REPLACED. What broke: the
stack rework re-based heat on share-of-round (average tile = heat
0.25), which compressed the whole field into the old ramp's cold
third — over the warm ground those blues read as a purple field
and the warm end was never reached ("completely glitched", owner,
from his phone). The ramp now reads yellow -> orange -> red as it
heats; purple survives only as a muted accent in the cold sliver
(0 < heat <= ~0.16) and at heat 0 a tile is pure ground tone —
zero purple tiles at rest, purple always a cold minority in play
(the budget the colour rig asserts). The PLINTH is unchanged —
purely share-driven, capped, exactly as above. The COLOUR is now
share + life: recent deploy activity (size-weighted impulses,
~5 s decay) and the deploy flash can warm a tile above its share
heat the moment money lands; it cools back to its share heat as
the moment passes, dies with the field through the close
sequence, and never carries into the next round. Proven by the
colour rig (`~/workspace/ore-intel/quarry/colour.js`: rest,
monotonicity, purple budget, whale saturation, winner gold,
decay, rendered pixels) alongside the standing gates.

## Round lifecycle (owner catches 2026-12-05 14:58-59 PST)
The two seams of a round are designed, not incidental. START: a
miner used to pop in on his FIRST deploy's tile — and since most
live miners sweep the board in order, the opening seconds piled the
young population onto the sweep-start tiles ("They are starting on
a tile also"). Now he stays off the board until his placement is
meaningful — his 3rd deploy, the dominance rule's own minimum —
and rises in directly on his deserved tile computed at that moment,
with a ~0.45s grow-out-of-the-tile rise (feet planted, a breath of
settle at the top). A miner whose 3rd deploy is slow in coming joins
2.0 event-seconds after his first deploy instead (the fixture
rounds are mostly 1-2-deploy miners), and anyone still unplaced at
round close is placed for the ending. The steady-state hop law
after the first placement is unchanged. END: round_close starts a
phased closing sequence on the close clock — CELEBRATE 1.5s (winner
flare + banner + cheer, the whole population standing) → HOLD 1.0s
(the result reads) → EXIT 1.0s (the whole population sinks into
their tiles and shrinks in unison while plinths sink and heat dies;
the banner clears as the exit begins) → EMPTY 0.5s (a clean board)
→ the next round rises in. The loop's inter-round wait lives INSIDE
the sequence: the next round opens only when the close has settled,
and the safety net is frame-counted (1500 frames post-finish),
never wall-clock — a wall-clock cap can fire mid-round in a slow
or throttled renderer and restart the loop over a live board.
Proven by the seams rig (`~/workspace/ore-intel/quarry/seams.js`,
recorded rounds 498449→498450 replayed under a pumped frame clock):
29/29 — at +8s of each opening, 17-18 tiles occupied, max tile
share 0.20 (the old opening put 23 of 25 standing miners on tile
0); both boundaries run celebrate>hold>exit>empty>done with the
full population (155/154) standing through celebrate+hold, a
1.06-1.07 unit mean sink in the exit, 0 standing in the first
empty frame, and the next round opening 0.4s (within a set) /
2.8s (across the set break) after done; frames reviewed to the
last frame, EMULATION-PROVEN (fix ledger 288).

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
