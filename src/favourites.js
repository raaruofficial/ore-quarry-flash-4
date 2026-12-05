// Favourites — in-house addition (owner-directed, 2026-12-04).
//
// The viewer's starred miners. Favourites are VIEWER-LOCAL state: they
// live on-device in localStorage on this origin, keyed by the miner's
// fixture identity, and survive reloads and rounds. They are never
// part of the fold, the placement law, or any round record — the pit
// would play identically if this module were deleted.
//
// GATE SEAM (owner note: "we can charge for that probably"): capacity
// is governed by the single policy value below, and it is the ONLY
// place capacity is decided — every surface reads the policy through
// canAdd(). A future REAL payment rail can close a premium tier over
// this constant (finite freeLimit vs unlimited) without touching the
// UI. Per estate law there is NO paywall, price, or lock UI in this
// build: money surfaces are real or absent, never simulated.
//
// Storage honesty: if localStorage is unavailable (private mode,
// storage disabled), favourites still work for the session in memory
// and isPersistent() reports false — the function never errors.

export const FAVOURITES_POLICY = {
  // Number of favourites the free tier holds. Infinity = unlimited
  // today; a real rail may set a finite number here later.
  freeLimit: Infinity
};

const STORAGE_KEY = 'ore-quarry-favourites-v1';

export function createFavourites() {
  let ids = [];
  let persistent = true;

  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        ids = parsed.filter((x) => typeof x === 'string');
      }
    }
  } catch {
    persistent = false;
  }

  function save() {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(ids));
    } catch {
      persistent = false;
    }
  }

  function isFav(id) {
    return ids.indexOf(id) !== -1;
  }

  function canAdd() {
    return ids.length < FAVOURITES_POLICY.freeLimit;
  }

  // Returns true if the miner is a favourite after the toggle.
  function toggle(id) {
    if (!id) return false;
    const at = ids.indexOf(id);
    if (at !== -1) {
      ids.splice(at, 1);
      save();
      return false;
    }
    if (!canAdd()) return false; // policy cap reached — a no-op, never an error
    ids.push(id);
    save();
    return true;
  }

  return {
    isFav,
    canAdd,
    toggle,
    list: () => ids.slice(),
    isPersistent: () => persistent
  };
}
