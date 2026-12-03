// ============================================================
// Merge + snapshots — the safety net around every state change.
// ------------------------------------------------------------
// The old sync compared only `stays` and then replaced the whole
// state with whichever side it picked. Adding expenses doesn't
// change the stay list, so two devices looked identical while
// their expenses differed, and the newer ones were silently
// thrown away.
//
// Nothing is replaced wholesale any more. Local and cloud are
// merged record by record: a record present on either side is
// kept, and a record on both sides resolves to whichever copy
// was edited last. The only thing that removes a record is an
// explicit tombstone, so a delete you made still sticks.
// ============================================================

// ---------- merge ----------

// Pick between two versions of the same record.
// Newest `updatedAt` wins. Records saved before stamping existed
// have no timestamp; a stamped record beats an unstamped one,
// and if neither is stamped the local copy stays (it's the
// device the person is actually using).
function pickNewer(local, cloud) {
  if (!cloud) return local;
  if (!local) return cloud;
  const lt = Date.parse(local.updatedAt || '');
  const ct = Date.parse(cloud.updatedAt || '');
  if (isFinite(lt) && isFinite(ct)) return ct > lt ? cloud : local;
  if (isFinite(ct)) return cloud;
  return local;
}

// Union two lists of records by id, honouring tombstones.
function mergeCollection(localList, cloudList, deleted) {
  const byId = new Map();
  for (const r of cloudList || []) {
    if (!r || !r.id || deleted[r.id]) continue;
    byId.set(r.id, r);
  }
  for (const r of localList || []) {
    if (!r || !r.id || deleted[r.id]) continue;
    byId.set(r.id, pickNewer(r, byId.get(r.id)));
  }
  return [...byId.values()];
}

// Merge whole states. Returns { state, report } — the report is
// what the Settings history shows, so a surprising sync is
// visible instead of silent.
function mergeStates(local, cloud) {
  const base = Storage.defaultState();
  const L = Object.assign({}, base, local || {});
  const C = Object.assign({}, base, cloud || {});

  // Tombstones are cumulative: a delete on either device counts.
  const deleted = Object.assign({}, C.deleted || {}, L.deleted || {});

  const merged = Object.assign({}, base);
  merged.deleted = deleted;

  const report = { added: {}, kept: {}, removed: {} };
  for (const key of SYNC_COLLECTIONS) {
    const before = (L[key] || []).length;
    merged[key] = mergeCollection(L[key], C[key], deleted);
    report.added[key] = Math.max(0, merged[key].length - before);
    report.kept[key] = merged[key].length;
    report.removed[key] = Math.max(0, before - merged[key].length);
  }

  // Profile: newest wins as a unit; it's small and rarely edited.
  const lp = Date.parse((L.profile && L.profile.updatedAt) || '');
  const cp = Date.parse((C.profile && C.profile.updatedAt) || '');
  merged.profile = (isFinite(cp) && (!isFinite(lp) || cp > lp)) ? C.profile : L.profile;

  merged.version = 1;
  pruneTombstones(merged);
  return { state: merged, report };
}

// True when merging actually changed what this device holds.
function mergeChangedAnything(report) {
  return SYNC_COLLECTIONS.some((k) => report.added[k] > 0 || report.removed[k] > 0);
}

// ============================================================
// Snapshots — an undo history for the whole state.
// Taken before anything that rewrites the state in bulk (a sync
// merge, a backup import, delete-all) and once a day otherwise.
// Kept in their own localStorage key so a bad write to the main
// key can't take the history with it.
// ============================================================

const Snapshots = {
  KEY: 'travelTracker.snapshots.v1',
  MAX: 30,

  all() {
    try {
      const raw = JSON.parse(localStorage.getItem(this.KEY) || '[]');
      return Array.isArray(raw) ? raw : [];
    } catch (e) {
      return [];
    }
  },

  _write(list) {
    // Trim oldest-first until it fits; localStorage is finite and
    // a failed snapshot must never break saving real data.
    let keep = list.slice(-this.MAX);
    while (keep.length) {
      try {
        localStorage.setItem(this.KEY, JSON.stringify(keep));
        return true;
      } catch (e) {
        keep = keep.slice(1);
      }
    }
    try { localStorage.removeItem(this.KEY); } catch (e) { /* nothing left to do */ }
    return false;
  },

  counts(state) {
    const c = {};
    for (const k of SYNC_COLLECTIONS) c[k] = ((state && state[k]) || []).length;
    return c;
  },

  // reason: 'sync' | 'import' | 'clear' | 'daily' | 'manual'
  take(state, reason, note) {
    if (!state) return null;
    const entry = {
      id: 'snap' + Date.now().toString(36),
      at: new Date().toISOString(),
      reason: reason || 'manual',
      note: note || '',
      counts: this.counts(state),
      data: state,
    };
    const list = this.all();
    list.push(entry);
    this._write(list);
    return entry;
  },

  // One automatic snapshot per calendar day, so ordinary editing
  // builds a history without writing a copy on every keystroke.
  // _dailyMark avoids re-parsing the whole store on every save.
  _dailyMark: null,
  takeDaily(state) {
    const today = new Date().toISOString().slice(0, 10);
    if (this._dailyMark === today) return;
    const has = this.all().some((s) => s.reason === 'daily' && s.at.slice(0, 10) === today);
    if (!has) this.take(state, 'daily');
    this._dailyMark = today;
  },

  get(id) {
    return this.all().find((s) => s.id === id) || null;
  },

  clear() {
    try { localStorage.removeItem(this.KEY); } catch (e) { /* ignore */ }
  },
};
