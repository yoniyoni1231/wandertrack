// ============================================================
// Storage layer - localStorage today, cloud-ready tomorrow.
// All reads/writes go through this object, so switching to a
// cloud backend (e.g. Supabase) later only means replacing the
// implementations below - nothing else in the app changes.
// ============================================================

const STORAGE_KEY = 'travelTracker.v1';

const Storage = {
  defaultState() {
    return {
      version: 1,
      profile: { passport: 'il', name: '' },
      // stays: where you physically were.
      // { id, country: 'th', start: 'YYYY-MM-DD', end: 'YYYY-MM-DD' | null }
      // end === null means "I'm still here" (ongoing).
      stays: [],
      // visas: what you're allowed.
      // { id, country: 'th' | 'schengen', type, days, windowDays,
      //   entryDate, validTo, note }
      visas: [],
      // plans: hypothetical future stays for the trip simulator.
      // { id, country, start, end } — never mixed into real stats.
      plans: [],
      // expenses: money spent, linked to trips.
      // { id, stayId, date, category, amount, currency, note,
      //   ils, fxRate, fxDate, fxSource }
      expenses: [],
      // deleted: id -> ISO timestamp. Tombstones. Without these a
      // merge would resurrect anything you deleted, because the
      // other side still has it. Pruned after TOMBSTONE_TTL_DAYS.
      deleted: {},
    };
  },

  load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return this.defaultState();
      const state = JSON.parse(raw);
      if (!state || state.version !== 1) return this.defaultState();
      return Object.assign(this.defaultState(), state);
    } catch (e) {
      console.error('Failed to load saved data:', e);
      return this.defaultState();
    }
  },

  save(state) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  },

  exportJSON(state) {
    return JSON.stringify(state, null, 2);
  },

  // Returns the imported state, or throws with a friendly message.
  importJSON(text) {
    const state = JSON.parse(text);
    if (!state || typeof state !== 'object' || !Array.isArray(state.stays)) {
      throw new Error('This file does not look like a Travel Tracker backup.');
    }
    return Object.assign(this.defaultState(), state, { version: 1 });
  },
};

// ============================================================
// Record bookkeeping for safe syncing
// ------------------------------------------------------------
// Merging two devices without losing anything needs two things
// on every record: when it last changed, and proof that a
// missing record was deleted on purpose rather than just absent.
// ============================================================

const SYNC_COLLECTIONS = ['stays', 'visas', 'plans', 'expenses'];
const TOMBSTONE_TTL_DAYS = 365;

// Stamp a record as changed now. Call on every create and edit.
function touch(record) {
  if (record && typeof record === 'object') record.updatedAt = new Date().toISOString();
  return record;
}

// Mark an id as deliberately deleted.
function tombstone(state, id) {
  if (!id) return;
  if (!state.deleted) state.deleted = {};
  state.deleted[id] = new Date().toISOString();
}

// Swap a whole collection, tombstoning every id that disappeared.
// normalizeStays and setDayCountry rebuild the stays array with
// fresh ids, so without this a merge would bring the pre-split
// originals straight back.
function replaceCollection(state, key, nextList) {
  const gone = new Set((state[key] || []).map((r) => r.id));
  for (const r of nextList) gone.delete(r.id);
  for (const id of gone) tombstone(state, id);
  state[key] = nextList;
}

// Drop tombstones old enough that no stale copy can still carry
// the record, so the map doesn't grow forever.
function pruneTombstones(state) {
  if (!state.deleted) { state.deleted = {}; return; }
  const cutoff = Date.now() - TOMBSTONE_TTL_DAYS * 86400000;
  for (const [id, ts] of Object.entries(state.deleted)) {
    const t = Date.parse(ts);
    if (isFinite(t) && t < cutoff) delete state.deleted[id];
  }
}
