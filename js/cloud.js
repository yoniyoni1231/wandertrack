// ============================================================
// Cloud sync (Supabase) — login + cross-device data sync.
// Local storage stays as the offline cache; when logged in,
// every change is also pushed to the cloud (debounced), and
// newer cloud data is pulled on login and on window focus.
// Conflict policy: last write wins (single-user app).
// ============================================================

const Cloud = {
  sb: null,          // supabase client
  user: null,
  lastSyncedAt: null,
  syncState: 'off',  // 'off' (not configured) | 'out' | 'in' | 'syncing' | 'error'
  _pushTimer: null,
  _statusMsg: '',

  configured() {
    return !!(typeof SUPABASE_URL !== 'undefined' && SUPABASE_URL && SUPABASE_ANON_KEY);
  },

  init() {
    if (!this.configured() || !window.supabase) { this.syncState = 'off'; return; }
    this.sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
    this._loadSyncMark();
    this.syncState = 'out';
    this.sb.auth.onAuthStateChange((_event, session) => {
      const wasLoggedOut = !this.user;
      this.user = (session && session.user) || null;
      if (this.user) {
        this.syncState = 'in';
        if (wasLoggedOut) this.syncOnLogin();
      } else {
        this.syncState = 'out';
      }
      if (typeof renderAccountCard === 'function') renderAccountCard();
    });
    // Pull newer data when returning to the app.
    window.addEventListener('focus', () => { if (this.user) this.pullIfNewer(); });
    // Never let a pending push die with the tab.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') this.flush();
    });
    window.addEventListener('pagehide', () => this.flush());
  },

  // ---------- auth ----------
  async signUp(email, password) {
    const { data, error } = await this.sb.auth.signUp({ email, password });
    if (error) throw error;
    // If email confirmation is on, there's a user but no session yet.
    if (data.user && !data.session) return 'confirm-email';
    return 'ok';
  },
  async signIn(email, password) {
    const { error } = await this.sb.auth.signInWithPassword({ email, password });
    if (error) throw error;
    return 'ok';
  },
  async signOut() {
    await this.sb.auth.signOut();
    this.user = null;
    this.syncState = 'out';
  },

  // ---------- sync ----------
  async fetchCloud() {
    const { data, error } = await this.sb
      .from('user_data')
      .select('data, updated_at')
      .eq('user_id', this.user.id)
      .maybeSingle();
    if (error) throw error;
    return data; // null if the user has no cloud data yet
  },

  async push(currentState) {
    if (!this.user) return;
    this.syncState = 'syncing';
    if (typeof renderAccountCard === 'function') renderAccountCard();
    try {
      const now = new Date().toISOString();
      const { error } = await this.sb.from('user_data').upsert({
        user_id: this.user.id,
        data: currentState,
        updated_at: now,
      });
      if (error) throw error;
      this.lastSyncedAt = now;
      this._saveSyncMark();
      this.syncState = 'in';
      this._statusMsg = '';
    } catch (e) {
      console.error('Cloud push failed:', e);
      this.syncState = 'error';
      this._statusMsg = e.message || 'Sync failed';
    }
    if (typeof renderAccountCard === 'function') renderAccountCard();
  },

  // Debounced push — call this from persist(); groups rapid edits.
  // Reads the live `state` when the timer fires rather than
  // capturing it: a merge replaces the object, and the captured
  // one would be the pre-merge copy.
  pushSoon() {
    if (!this.user) return;
    clearTimeout(this._pushTimer);
    this._pushTimer = setTimeout(() => { this._pushTimer = null; this.push(state); }, 1200);
  },

  // On login: merge this device and the cloud. Neither side is
  // thrown away — see mergeStates in js/sync.js.
  async syncOnLogin() {
    try {
      const cloud = await this.fetchCloud();
      if (cloud && cloud.data) {
        this.applyCloud(cloud, 'login');
      } else {
        // Nothing in the cloud yet: seed it from this device.
        await this.push(state);
      }
      this.syncState = 'in';
    } catch (e) {
      console.error('Sync on login failed:', e);
      this.syncState = 'error';
      this._statusMsg = e.message || 'Sync failed';
    }
    if (typeof renderAccountCard === 'function') renderAccountCard();
  },

  // Fold a fetched cloud copy into local state. Snapshots first,
  // merges second, and only writes if something actually moved.
  applyCloud(cloud, trigger) {
    const before = Snapshots.counts(state);
    const { state: merged, report } = mergeStates(state, cloud.data);
    const changed = mergeChangedAnything(report);
    if (changed) {
      Snapshots.take(state, 'sync', `before ${trigger} merge`);
    }
    state = merged;
    Storage.save(state);
    this.lastSyncedAt = cloud.updated_at;
    this._saveSyncMark();
    if (changed) {
      console.info('Cloud merge', trigger, { before, after: Snapshots.counts(state) });
      renderAll();
      if (typeof ensureConversions === 'function') ensureConversions();
    }
    // Push the union back so the other device converges too.
    const localOnly = SYNC_COLLECTIONS.some((k) =>
      (merged[k] || []).length > ((cloud.data && cloud.data[k]) || []).length);
    if (localOnly) this.pushSoon(state);
    return changed;
  },

  // Pull when the cloud copy is newer than what we last synced.
  // lastSyncedAt is restored from localStorage, so a fresh page
  // load no longer looks like "never synced" and pulls blindly.
  async pullIfNewer() {
    try {
      const cloud = await this.fetchCloud();
      if (!cloud || !cloud.data) return;
      if (this.lastSyncedAt && cloud.updated_at <= this.lastSyncedAt) return;
      this.applyCloud(cloud, 'refresh');
      if (typeof renderAccountCard === 'function') renderAccountCard();
    } catch (e) {
      console.error('Cloud pull failed:', e);
    }
  },

  // ---------- sync mark ----------
  // Persisted so it survives a reload.
  MARK_KEY: 'travelTracker.sync.v1',
  _saveSyncMark() {
    try {
      localStorage.setItem(this.MARK_KEY, JSON.stringify({ lastSyncedAt: this.lastSyncedAt }));
    } catch (e) { /* non-fatal */ }
  },
  _loadSyncMark() {
    try {
      const raw = JSON.parse(localStorage.getItem(this.MARK_KEY) || 'null');
      if (raw && raw.lastSyncedAt) this.lastSyncedAt = raw.lastSyncedAt;
    } catch (e) { /* non-fatal */ }
  },

  // Send any debounced change immediately. Called when the tab is
  // hidden or closed — the 1.2s debounce used to drop the last
  // edit if you closed the tab straight after making it.
  flush() {
    if (!this.user || !this._pushTimer) return;
    clearTimeout(this._pushTimer);
    this._pushTimer = null;
    this.push(state);
  },
};
