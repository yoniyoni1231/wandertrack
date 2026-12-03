// ============================================================
// WanderTrack UI
// ============================================================

let state = Storage.load();
function persist() {
  Snapshots.takeDaily(state); // one automatic restore point per day
  Storage.save(state);
  Cloud.pushSoon(); // no-op when not logged in
}

// ---------- country catalogue (parsed from the map itself) ----------
const COUNTRIES = {};
(function buildCountries() {
  const doc = new DOMParser().parseFromString(WORLD_MAP_SVG, 'image/svg+xml');
  doc.querySelectorAll('path[id]').forEach((p) => {
    const iso = p.getAttribute('id');
    const name = (p.getAttribute('name') || iso).replace(/\s+/g, ' ').trim();
    COUNTRIES[iso] = { name, flag: flagEmoji(iso) };
  });
  // Territories too small for the map but still selectable.
  if (typeof COUNTRY_EXTRAS !== 'undefined') {
    for (const [iso, name] of Object.entries(COUNTRY_EXTRAS)) {
      if (!COUNTRIES[iso]) COUNTRIES[iso] = { name, flag: flagEmoji(iso) };
    }
  }
})();

function flagEmoji(iso2) {
  if (!/^[a-z]{2}$/.test(iso2)) return '🏳️';
  if (iso2 === 'xk') return '🇽🇰';
  const base = 0x1f1e6;
  return String.fromCodePoint(base + iso2.charCodeAt(0) - 97, base + iso2.charCodeAt(1) - 97);
}
function countryName(iso) {
  if (iso === 'schengen') return 'Schengen area';
  return (COUNTRIES[iso] && COUNTRIES[iso].name) || iso.toUpperCase();
}
function countryFlag(iso) {
  if (iso === 'schengen') return '🇪🇺';
  return (COUNTRIES[iso] && COUNTRIES[iso].flag) || '🏳️';
}

// ---------- colors ----------
const PALETTE = [
  '#ff6b6b', '#f7a325', '#17b3a6', '#4aa8ff', '#8a5cf6',
  '#ec5fa4', '#2fbf71', '#ff8c42', '#00a8cc', '#c05cf7',
  '#e4508f', '#5fb849', '#f45d48', '#2a9d8f', '#6c7ae0', '#d9a509',
];
function colorFor(iso) {
  // Flag-based color first (see js/data/flag-colors.js); hashed
  // palette only for territories without a curated entry.
  if (typeof FLAG_COLORS !== 'undefined' && FLAG_COLORS[iso]) return FLAG_COLORS[iso];
  let h = 0;
  for (let i = 0; i < iso.length; i++) h = (h * 31 + iso.charCodeAt(i)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

// ---------- date formatting ----------
function fmtDate(iso) {
  if (!iso) return '';
  return parseISO(iso).toLocaleDateString('en-GB', {
    day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
  });
}

// ---------- modal helper ----------
function openModal(innerHTML) {
  const root = document.getElementById('modal-root');
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `<div class="modal">${innerHTML}</div>`;
  root.appendChild(overlay);
  const close = () => overlay.remove();
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  const esc = (e) => { if (e.key === 'Escape') { close(); document.removeEventListener('keydown', esc); } };
  document.addEventListener('keydown', esc);
  return { el: overlay.firstElementChild, close };
}

// ---------- country picker ----------
// Renders an input that searches countries; calls onPick(iso2).
function setupCountryPicker(container, onPick, opts = {}) {
  const input = container.querySelector('input');
  const list = container.querySelector('.country-list');
  let entries = Object.keys(COUNTRIES)
    .filter((iso) => /^[a-z]{2}$|^xk$/.test(iso))
    .map((iso) => ({ iso, name: COUNTRIES[iso].name, flag: COUNTRIES[iso].flag }))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (opts.includeSchengen) {
    entries = [{ iso: 'schengen', name: 'Schengen area (all of it)', flag: '🇪🇺' }].concat(entries);
  }
  function show(filter) {
    const f = (filter || '').toLowerCase();
    const hits = entries.filter((e) => e.name.toLowerCase().includes(f) || e.iso === f).slice(0, 60);
    list.innerHTML = hits.map((e) =>
      `<div class="country-option" data-iso="${e.iso}">${e.flag} ${e.name}</div>`).join('') ||
      '<div class="country-option">No match…</div>';
    list.hidden = false;
  }
  input.addEventListener('focus', () => show(input.value === input.dataset.label ? '' : input.value));
  input.addEventListener('input', () => { delete input.dataset.iso; show(input.value); });
  list.addEventListener('mousedown', (e) => {
    const opt = e.target.closest('.country-option');
    if (!opt || !opt.dataset.iso) return;
    const iso = opt.dataset.iso;
    input.value = `${countryFlag(iso)} ${countryName(iso)}`;
    input.dataset.iso = iso;
    input.dataset.label = input.value;
    list.hidden = true;
    onPick(iso);
  });
  input.addEventListener('blur', () => setTimeout(() => { list.hidden = true; }, 150));
  return {
    get value() { return input.dataset.iso || null; },
    set value(iso) {
      input.dataset.iso = iso;
      input.value = `${countryFlag(iso)} ${countryName(iso)}`;
      input.dataset.label = input.value;
    },
  };
}
function pickerHTML(placeholder) {
  return `<div class="country-picker">
    <input type="text" placeholder="${placeholder || 'Type a country…'}" autocomplete="off">
    <div class="country-list" hidden></div>
  </div>`;
}

// ============================================================
// RENDERING
// ============================================================
function renderAll() {
  renderHeader();
  renderStats();
  renderMapColors();
  renderCalendar();
  renderTrips();
  renderVisas();
  renderPlans();
  renderExpensesTab();
  renderFxCard();
  renderHistoryCard();
}

// Fill in shekel conversions after any wholesale state swap —
// startup, backup import, or a cloud pull. Backups written before
// conversions existed (and expenses saved while offline) arrive
// with no `ils`, so this is what makes an old file load correctly.
function ensureConversions() {
  return FX.backfill(state.expenses)
    .then((n) => { if (n) { persist(); renderAll(); } return n; })
    .catch((e) => { console.warn('FX backfill failed:', e); return 0; });
}

// ---------- restore points (Settings) ----------
// Every bulk rewrite of your data takes a snapshot first, so a
// bad sync or a mistaken import is one click away from undone.
const SNAP_REASON = {
  sync: ['🔄', 'Before a cloud sync'],
  import: ['⬆️', 'Before a backup import'],
  clear: ['🗑️', 'Before deleting all data'],
  daily: ['📅', 'Daily restore point'],
  manual: ['📌', 'Saved by you'],
};

function renderHistoryCard() {
  const card = document.getElementById('history-card');
  if (!card) return;
  const snaps = Snapshots.all().slice().reverse();
  const rows = snaps.length ? snaps.map((sn) => {
    const [icon, label] = SNAP_REASON[sn.reason] || SNAP_REASON.manual;
    const c = sn.counts || {};
    return `
      <div class="snap-row">
        <div class="snap-icon">${icon}</div>
        <div class="snap-main">
          <div class="snap-label">${label}${sn.note ? ` <span class="muted">· ${sn.note}</span>` : ''}</div>
          <div class="snap-meta">${new Date(sn.at).toLocaleString()} ·
            ${c.stays || 0} trips · ${c.visas || 0} visas · ${c.plans || 0} plans · ${c.expenses || 0} expenses</div>
        </div>
        <button class="btn btn-secondary btn-small" data-restore="${sn.id}">Restore</button>
      </div>`;
  }).join('') : '<p class="muted">No restore points yet. One is saved automatically before any sync, import or bulk delete.</p>';

  card.innerHTML = `
    <h2>🕘 Restore points</h2>
    <p class="muted">A copy of everything is saved before anything rewrites your data in bulk,
      plus once a day as you work. Kept on this device only — the last ${Snapshots.MAX}.</p>
    ${rows}
    <div class="btn-row">
      <button id="btn-snap-now" class="btn btn-secondary">📌 Save a restore point now</button>
    </div>`;

  card.querySelector('#btn-snap-now').onclick = () => {
    Snapshots.take(state, 'manual', 'saved manually');
    renderHistoryCard();
  };
  card.querySelectorAll('[data-restore]').forEach((b) => {
    b.onclick = () => {
      const sn = Snapshots.get(b.dataset.restore);
      if (!sn) return;
      const c = sn.counts || {};
      if (!confirm(`Restore your data as it was on ${new Date(sn.at).toLocaleString()}?

` +
          `${c.stays || 0} trips · ${c.visas || 0} visas · ${c.plans || 0} plans · ${c.expenses || 0} expenses

` +
          'Your current data is saved as a restore point first, so this can be undone.')) return;
      Snapshots.take(state, 'manual', 'before restoring an earlier point');
      state = Object.assign(Storage.defaultState(), sn.data);
      persist(); renderAll();
      if (typeof ensureConversions === 'function') ensureConversions();
      alert('Restored. ✅');
    };
  });
}

// ---------- exchange-rate status (Settings) ----------
function renderFxCard() {
  const card = document.getElementById('fx-card');
  if (!card) return;
  const all = state.expenses || [];
  const approx = all.filter((e) => e.fxSource === 'fallback').length;
  const missing = all.filter((e) => typeof e.ils !== 'number').length;
  const updated = FX.lastUpdated();
  card.innerHTML = `
    <h2>💱 Currency conversion</h2>
    <p class="muted">Totals across trips are shown in shekels. Each expense keeps the
      currency you paid in, and the rate is frozen on the day of the expense — so your
      past totals don't move when the shekel does.</p>
    <p class="muted">Rates last fetched: <b>${updated ? new Date(updated).toLocaleString() : 'never'}</b>
      ${approx ? `<br>⚠️ ${approx} expense${approx === 1 ? '' : 's'} used an offline estimate.` : ''}
      ${missing ? `<br>⚠️ ${missing} expense${missing === 1 ? '' : 's'} could not be converted.` : ''}</p>
    <div class="btn-row">
      <button id="btn-fx-refresh" class="btn btn-secondary">🔄 Re-check estimated rates</button>
    </div>
    <p class="muted" id="fx-msg"></p>`;
  card.querySelector('#btn-fx-refresh').onclick = async () => {
    const msg = card.querySelector('#fx-msg');
    msg.textContent = 'Fetching rates…';
    try {
      const n = await FX.refreshApprox(state.expenses);
      persist(); renderAll();
      const el = document.getElementById('fx-msg');
      if (el) el.textContent = n ? `Updated ${n} expense${n === 1 ? '' : 's'}.` : 'Nothing needed updating.';
    } catch (e) {
      msg.textContent = '❌ Could not reach the rate service.';
    }
  };
}

// ---------- header ----------
function renderHeader() {
  const chip = document.getElementById('current-location-chip');
  const cur = currentStay(state.stays);
  if (cur) {
    const days = daySpan(cur.start, todayISO());
    chip.textContent = `${countryFlag(cur.country)} ${countryName(cur.country)} · day ${days}`;
    chip.hidden = false;
  } else {
    chip.hidden = true;
  }
}

// ---------- current stay box (main screen) ----------
// Finds the visa that applies to the country you're in right now:
// the country's own tracked visa, or the Schengen tracker for
// Schengen countries (auto-created from stays if not saved yet).
function visaForCountry(iso) {
  const own = state.visas.find((v) => v.country === iso);
  if (own) return own;
  if (SCHENGEN_COUNTRIES.has(iso)) {
    return state.visas.find((v) => v.country === 'schengen') || {
      id: '_auto_schengen', country: 'schengen', type: 'schengen',
      days: SCHENGEN_DAYS, windowDays: SCHENGEN_WINDOW,
    };
  }
  return null;
}

// ---------- stats ----------
function renderStats() {
  const s = travelStats(state.stays);
  const cur = currentStay(state.stays);
  const pct = Math.min(100, Math.round((s.visited.size / 195) * 100));
  // Card 3: days in the current country. Card 4: visa days left there.
  let hereCard, visaCard;
  if (cur) {
    const daysHere = daySpan(cur.start, todayISO());
    hereCard = {
      accent: '#4aa8ff',
      value: daysHere,
      label: `day${daysHere === 1 ? '' : 's'} in ${countryName(cur.country)} ${countryFlag(cur.country)}`,
      sub: `since ${fmtDate(cur.start)}`,
    };
    const visa = visaForCountry(cur.country);
    if (visa) {
      const st = visaStatus(visa, state.stays);
      const sevColor = st.severity === 'danger' ? 'var(--danger)' : st.severity === 'warn' ? 'var(--warn)' : 'var(--ok)';
      const leaveBy = visa.type === 'schengen'
        ? schengenLastSafeDay(state.stays)
        : (visa.type === 'perEntry' || visa.type === 'visaRequired')
          ? addDays(visa.entryDate || cur.start, st.total - 1)
          : null;
      visaCard = {
        accent: sevColor,
        value: `<span style="color:${sevColor}">${st.left}</span>`,
        label: `visa days left${visa.country === 'schengen' ? ' (Schengen)' : ''}`,
        sub: leaveBy ? `leave by ${fmtDate(leaveBy)} · ${st.used}/${st.total} used` : `${st.used}/${st.total} used`,
      };
    } else {
      visaCard = { accent: '#8a5cf6', value: '—', label: 'no visa tracked here', sub: 'tap the country on the map' };
    }
  } else {
    hereCard = { accent: '#4aa8ff', value: '🏠', label: 'not checked in', sub: 'tap "I\'m here now"' };
    visaCard = { accent: '#8a5cf6', value: '—', label: 'visa days left', sub: 'check in to see your countdown' };
  }
  const cards = [
    { accent: '#ff5e7e', value: s.visited.size, label: `countr${s.visited.size === 1 ? 'y' : 'ies'} visited`, sub: `${pct}% of the world` },
    { accent: '#17b3a6', value: s.totalDays, label: `day${s.totalDays === 1 ? '' : 's'} on the road`, sub: '' },
    hereCard,
    visaCard,
  ];
  document.getElementById('stats-row').innerHTML = cards.map((c) => `
    <div class="stat-card" style="--accent:${c.accent}">
      <div class="stat-value">${c.value}</div>
      <div class="stat-label">${c.label}</div>
      ${c.sub ? `<div class="stat-sub">${c.sub}</div>` : ''}
    </div>`).join('');

  // top countries
  const topEl = document.getElementById('top-countries');
  if (!s.top.length) {
    topEl.innerHTML = '<h2>🏆 Most days</h2><p class="muted">Your top countries will appear here once you add trips.</p>';
  } else {
    const max = s.top[0][1];
    topEl.innerHTML = '<h2>🏆 Most days</h2>' + s.top.map(([iso, days]) => `
      <div class="top-row">
        <div class="top-flag">${countryFlag(iso)}</div>
        <div class="top-name">${countryName(iso)}</div>
        <div class="top-bar-track"><div class="top-bar" style="width:${Math.max(4, (days / max) * 100)}%;background:${colorFor(iso)}"></div></div>
        <div class="top-days">${days} day${days === 1 ? '' : 's'}</div>
      </div>`).join('');
  }
}

// ---------- map ----------
function initMap() {
  const container = document.getElementById('world-map-container');
  container.innerHTML = WORLD_MAP_SVG;
  const svg = container.querySelector('svg');
  WORLD_BOX = svg.getAttribute('viewBox').split(/\s+/).map(Number);
  const tooltip = document.getElementById('map-tooltip');
  container.addEventListener('mousemove', (e) => {
    const path = e.target.closest('path[id]');
    if (!path) { tooltip.hidden = true; return; }
    const iso = path.id;
    const days = daysPerCountry(state.stays).get(iso) || 0;
    tooltip.innerHTML = `${countryFlag(iso)} <b>${countryName(iso)}</b><br>${
      days ? `${days} day${days === 1 ? '' : 's'} spent here` : 'Not visited yet'}`;
    tooltip.hidden = false;
    tooltip.style.left = Math.min(e.clientX + 14, window.innerWidth - 240) + 'px';
    tooltip.style.top = (e.clientY + 16) + 'px';
  });
  container.addEventListener('mouseleave', () => { tooltip.hidden = true; });
  container.addEventListener('click', (e) => {
    const path = e.target.closest('path[id]');
    if (path) openCountryModal(path.id);
  });
}

// ---------- map views (zoom presets) ----------
let WORLD_BOX = [0, 0, 950, 410]; // replaced by the real viewBox in initMap
// Anchor countries whose combined bounding box defines each preset.
const MAP_VIEW_ANCHORS = {
  europe: ['is', 'pt', 'es', 'no', 'fi', 'gr', 'cy', 'ie', 'gb', 'it', 'pl', 'ro'],
  asia: ['tr', 'jp', 'id', 'in', 'th', 'kr', 'ph', 'kz', 'lk', 'mn', 'il'],
};
const mapBBoxCache = {};

function pathBBox(svg, iso) {
  if (mapBBoxCache[iso]) return mapBBoxCache[iso];
  const p = svg.querySelector(`path[id="${iso}"]`);
  if (!p) return null;
  try {
    const b = p.getBBox();
    if (!b.width && !b.height) return null; // not rendered yet — don't cache
    mapBBoxCache[iso] = b;
    return b;
  } catch (e) { return null; }
}

function currentMapView() {
  if (state.profile.mapView) return state.profile.mapView;
  return visitedCountries(state.stays).size ? 'travels' : 'world';
}

function applyMapView() {
  const svg = document.querySelector('#world-map-container svg');
  if (!svg) return;
  const view = currentMapView();
  let box = WORLD_BOX;
  let isos = null;
  if (view === 'travels') {
    const visited = [...visitedCountries(state.stays)];
    if (visited.length) isos = visited;
  } else if (MAP_VIEW_ANCHORS[view]) {
    isos = MAP_VIEW_ANCHORS[view];
  }
  if (isos) {
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const iso of isos) {
      const b = pathBBox(svg, iso);
      if (!b) continue;
      x1 = Math.min(x1, b.x); y1 = Math.min(y1, b.y);
      x2 = Math.max(x2, b.x + b.width); y2 = Math.max(y2, b.y + b.height);
    }
    if (isFinite(x1)) {
      const pad = Math.max(x2 - x1, y2 - y1) * 0.06 + 6;
      box = [
        Math.max(WORLD_BOX[0], x1 - pad),
        Math.max(WORLD_BOX[1], y1 - pad),
        Math.min(WORLD_BOX[2], (x2 - x1) + 2 * pad),
        Math.min(WORLD_BOX[3], (y2 - y1) + 2 * pad),
      ];
    }
  }
  svg.setAttribute('viewBox', box.join(' '));
  document.querySelectorAll('#map-views button').forEach((b) =>
    b.classList.toggle('active', b.dataset.view === view));
}

function renderMapColors() {
  const container = document.getElementById('world-map-container');
  const counts = daysPerCountry(state.stays);
  const cur = currentStay(state.stays);
  container.querySelectorAll('path[id]').forEach((p) => {
    const iso = p.id;
    if (counts.has(iso)) p.style.fill = colorFor(iso);
    else p.style.fill = '';
    p.classList.toggle('current', !!(cur && cur.country === iso));
  });
  applyMapView(); // keep the zoom in sync (e.g. "My travels" fit)
}

// ---------- country details modal ----------
function openCountryModal(iso) {
  const counts = daysPerCountry(state.stays);
  const days = counts.get(iso) || 0;
  const stays = state.stays.filter((st) => st.country === iso).sort((a, b) => b.start.localeCompare(a.start));
  const rule = suggestVisaRule(iso);
  const staysHTML = stays.length
    ? stays.map((st) => `<div class="trip-dates">• ${fmtDate(st.start)} → ${st.end ? fmtDate(st.end) : 'ongoing'} (${daySpan(st.start, stayEnd(st))} days)</div>`).join('')
    : '<p class="muted">No recorded visits yet.</p>';
  const m = openModal(`
    <h2>${countryFlag(iso)} ${countryName(iso)}</h2>
    <p class="muted">${days ? `${days} total day${days === 1 ? '' : 's'} here` : 'Not visited yet'}</p>
    ${staysHTML}
    <div class="suggestion">
      <h3>🛂 Visa rule for your passport</h3>
      <p class="muted">${describeRule(rule)}</p>
      ${rule.note ? `<p class="muted">${rule.note}</p>` : ''}
    </div>
    <div class="btn-row">
      <button class="btn btn-secondary" data-act="trip">🧳 Add past trip</button>
      <button class="btn btn-primary" data-act="checkin">📍 I'm here now</button>
    </div>`);
  m.el.querySelector('[data-act="checkin"]').onclick = () => { m.close(); openCheckInModal(iso); };
  m.el.querySelector('[data-act="trip"]').onclick = () => { m.close(); openTripModal(null, iso); };
}

function describeRule(rule) {
  if (rule.type === 'schengen') return `Schengen: ${rule.days} days in any rolling ${rule.windowDays}-day window (shared across all Schengen countries).`;
  if (rule.type === 'rolling') return `${rule.days} days within a rolling ${rule.windowDays || 180}-day window.`;
  if (rule.type === 'visaRequired') return `Visa required in advance — typical stay once granted: ${rule.days} days.`;
  return `${rule.days} days allowed per entry.`;
}

// ============================================================
// CHECK-IN FLOW
// ============================================================
function openCheckInModal(prefillIso) {
  const m = openModal(`
    <h2>📍 Where are you?</h2>
    <label class="field"><span>Country</span>${pickerHTML('Type a country…')}</label>
    <label class="field"><span>Arrival date</span><input type="date" id="ci-date" value="${todayISO()}"></label>
    <div id="ci-suggestion"></div>
    <div class="btn-row">
      <button class="btn btn-secondary" data-act="cancel">Cancel</button>
      <button class="btn btn-primary" data-act="save">Check in</button>
    </div>`);
  const sugEl = m.el.querySelector('#ci-suggestion');
  let rule = null;
  const picker = setupCountryPicker(m.el.querySelector('.country-picker'), (iso) => {
    rule = suggestVisaRule(iso);
    sugEl.innerHTML = renderRuleEditor(rule, iso);
  });
  if (prefillIso) {
    picker.value = prefillIso;
    rule = suggestVisaRule(prefillIso);
    sugEl.innerHTML = renderRuleEditor(rule, prefillIso);
  }
  m.el.querySelector('[data-act="cancel"]').onclick = m.close;
  m.el.querySelector('[data-act="save"]').onclick = () => {
    const iso = picker.value;
    if (!iso || iso === 'schengen') { alert('Please pick a country.'); return; }
    const date = m.el.querySelector('#ci-date').value || todayISO();
    checkIn(state, iso, date);
    const track = m.el.querySelector('#rule-track');
    if (track && track.checked) {
      upsertVisaFromEditor(m.el, iso, date);
    }
    persist(); renderAll(); m.close();
  };
}

// Editable visa-rule card used in check-in + visa modals.
function renderRuleEditor(rule, iso) {
  const isSch = rule.type === 'schengen';
  return `
    <div class="suggestion">
      <h3>🛂 Suggested visa rule — ${isSch ? '🇪🇺 Schengen area' : `${countryFlag(iso)} ${countryName(iso)}`}</h3>
      <p class="muted">${describeRule(rule)}${rule.note ? ' · ' + rule.note : ''}</p>
      <div class="field-inline">
        <label class="field"><span>Rule type</span>
          <select id="rule-type">
            <option value="perEntry" ${rule.type === 'perEntry' ? 'selected' : ''}>Days per entry</option>
            <option value="rolling" ${rule.type === 'rolling' ? 'selected' : ''}>Rolling window</option>
            <option value="schengen" ${isSch ? 'selected' : ''}>Schengen 90/180</option>
            <option value="visaRequired" ${rule.type === 'visaRequired' ? 'selected' : ''}>Visa required</option>
          </select>
        </label>
        <label class="field"><span>Days allowed</span><input type="number" id="rule-days" value="${rule.days}" min="1"></label>
        <label class="field"><span>Window (days)</span><input type="number" id="rule-window" value="${rule.windowDays || 180}" min="1"></label>
      </div>
      <label class="field"><span>Note</span><input type="text" id="rule-note" value="${(rule.note || '').replace(/"/g, '&quot;')}"></label>
      <label><input type="checkbox" id="rule-track" checked> Track this visa for me</label>
    </div>`;
}

function upsertVisaFromEditor(rootEl, iso, entryDate) {
  const type = rootEl.querySelector('#rule-type').value;
  const days = parseInt(rootEl.querySelector('#rule-days').value, 10) || 90;
  const windowDays = parseInt(rootEl.querySelector('#rule-window').value, 10) || 180;
  const note = rootEl.querySelector('#rule-note').value.trim();
  const key = type === 'schengen' ? 'schengen' : iso;
  let visa = state.visas.find((v) => v.country === key);
  if (!visa) {
    visa = { id: newId(), country: key };
    state.visas.push(visa);
  }
  touch(Object.assign(visa, { type, days, windowDays, note, entryDate: entryDate || todayISO() }));
}

// ============================================================
// CALENDAR
// ============================================================
let calCursor = (() => { const t = new Date(); return { y: t.getFullYear(), m: t.getMonth() }; })();

function renderCalendar() {
  const { y, m } = calCursor;
  document.getElementById('cal-title').textContent =
    new Date(Date.UTC(y, m, 1)).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const first = new Date(Date.UTC(y, m, 1));
  const startDow = first.getUTCDay();
  const daysInMonth = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const dayMap = buildDayMap(state.stays);
  const today = todayISO();
  const seen = new Set();
  let html = '';
  for (let i = 0; i < startDow; i++) html += '<div class="cal-day empty"></div>';
  for (let d = 1; d <= daysInMonth; d++) {
    const iso = `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const countries = [...(dayMap.get(iso) || [])];
    countries.forEach((c) => seen.add(c));
    let style = '';
    let cls = 'cal-day';
    if (countries.length === 1) {
      style = `background:${colorFor(countries[0])}`;
      cls += ' filled';
    } else if (countries.length > 1) {
      const c1 = colorFor(countries[0]); const c2 = colorFor(countries[1]);
      style = `background:linear-gradient(135deg, ${c1} 50%, ${c2} 50%)`;
      cls += ' filled';
    }
    if (iso === today) cls += ' today';
    if (iso > today) cls += ' future';
    const flag = countries.length ? `<span class="cal-flag">${countries.map(countryFlag).join('')}</span>` : '';
    html += `<div class="${cls}" style="${style}" data-date="${iso}"><span>${d}</span>${flag}</div>`;
  }
  document.getElementById('cal-grid').innerHTML = html;
  document.getElementById('cal-legend').innerHTML = [...seen].map((iso) => `
    <span class="legend-item"><span class="legend-swatch" style="background:${colorFor(iso)}"></span>${countryFlag(iso)} ${countryName(iso)}</span>`).join('');
}

function openDayModal(dateISO) {
  const dayMap = buildDayMap(state.stays);
  const countries = [...(dayMap.get(dateISO) || [])];
  const m = openModal(`
    <h2>📅 ${fmtDate(dateISO)}</h2>
    <p class="muted">${countries.length
      ? 'You were in: ' + countries.map((c) => `${countryFlag(c)} ${countryName(c)}`).join(', ')
      : 'No country recorded for this day.'}</p>
    <label class="field"><span>Set country for this day</span>${pickerHTML()}</label>
    <div class="btn-row">
      ${countries.length ? '<button class="btn btn-danger" data-act="clear">Clear day</button>' : ''}
      <button class="btn btn-secondary" data-act="cancel">Cancel</button>
      <button class="btn btn-primary" data-act="save">Save</button>
    </div>`);
  const picker = setupCountryPicker(m.el.querySelector('.country-picker'), () => {});
  m.el.querySelector('[data-act="cancel"]').onclick = m.close;
  const clearBtn = m.el.querySelector('[data-act="clear"]');
  if (clearBtn) clearBtn.onclick = () => { setDayCountry(state, dateISO, null); persist(); renderAll(); m.close(); };
  m.el.querySelector('[data-act="save"]').onclick = () => {
    if (!picker.value || picker.value === 'schengen') { alert('Pick a country first.'); return; }
    setDayCountry(state, dateISO, picker.value);
    persist(); renderAll(); m.close();
  };
}

// ============================================================
// EXPENSES
// ============================================================
const EXPENSE_CATEGORIES = [
  { id: 'flights', icon: '✈️', label: 'Flights', color: '#4aa8ff' },
  { id: 'transport', icon: '🚆', label: 'Transport', color: '#00a8cc' },
  { id: 'car', icon: '🚗', label: 'Car & fuel', color: '#8a5cf6' },
  { id: 'stay', icon: '🏨', label: 'Accommodation', color: '#ff6b6b' },
  { id: 'food', icon: '🍜', label: 'Food & drinks', color: '#f7a325' },
  { id: 'fun', icon: '🎡', label: 'Attractions', color: '#ec5fa4' },
  { id: 'shopping', icon: '🛍️', label: 'Shopping', color: '#2fbf71' },
  { id: 'fees', icon: '🛂', label: 'Visas & fees', color: '#d9a509' },
  { id: 'other', icon: '💳', label: 'Other', color: '#6c7ae0' },
];
const catById = (id) => EXPENSE_CATEGORIES.find((c) => c.id === id) || EXPENSE_CATEGORIES[EXPENSE_CATEGORIES.length - 1];

const CURRENCIES = ['USD', 'EUR', 'ILS', 'GBP', 'THB', 'JPY', 'CHF', 'AUD', 'CAD', 'NZD',
  'TRY', 'GEL', 'AED', 'INR', 'VND', 'IDR', 'PHP', 'MYR', 'SGD', 'KRW', 'TWD', 'CNY',
  'MXN', 'BRL', 'ARS', 'CLP', 'PEN', 'COP', 'CRC', 'ZAR', 'MAD', 'EGP', 'CZK', 'PLN',
  'HUF', 'RON', 'RSD', 'ALL', 'BGN', 'DKK', 'NOK', 'SEK', 'ISK'];
const CURRENCY_SYMBOL = { USD: '$', EUR: '€', ILS: '₪', GBP: '£', THB: '฿', JPY: '¥', CNY: '¥', KRW: '₩', VND: '₫', INR: '₹', TRY: '₺', PHP: '₱' };

function fmtMoney(amount, cur) {
  const n = (Number(amount) || 0).toLocaleString(undefined, { maximumFractionDigits: 2 });
  const sym = CURRENCY_SYMBOL[cur];
  return sym ? `${sym}${n}` : `${n} ${cur}`;
}
// "₪1,200 + $340" style label from a per-currency totals Map.
function totalsLabel(perCur) {
  return [...perCur.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([cur, sum]) => fmtMoney(sum, cur))
    .join(' + ');
}

// ---------- ILS sums ----------
// Every combined figure in the app is shown in shekels. The "≈"
// is not decoration: these are converted numbers, so they're
// close, not exact.
function fmtILS(n) {
  return '₪' + Math.round(Number(n) || 0).toLocaleString();
}
// Headline label for a list of expenses, e.g. "≈₪31,240".
// Appends a marker when some expenses have no rate yet.
function ilsLabel(list) {
  const { total, pending } = expenseTotalILS(list);
  const base = '≈' + fmtILS(total);
  return pending ? `${base} +${pending}?` : base;
}
// The true currencies behind an ILS figure, e.g. "€7,671 + ฿12,400".
function sourceLabel(list) {
  return totalsLabel(expenseTotals(list));
}

// ---------- expenses overview tab ----------
function renderExpensesTab() {
  const el = document.getElementById('expenses-overview');
  if (!el) return;
  const all = state.expenses || [];
  if (!all.length) {
    el.innerHTML = `<div class="empty-note">💰 No expenses yet.<br>
      Add one with "＋ Add expense" — it attaches itself to the trip covering that date.</div>`;
    return;
  }

  const grand = expenseTotalILS(all);

  // Category breakdown. Now that everything is in one currency the
  // bars are genuinely proportional — they used to be sized against
  // whichever currency happened to dominate, which made them lie.
  const byCat = expenseTotalsByCategoryILS(all);
  const catRows = EXPENSE_CATEGORIES.map((cat) => {
    const sum = byCat.get(cat.id);
    if (!sum) return '';
    const pct = grand.total ? Math.round((sum / grand.total) * 100) : 0;
    return `
      <div class="top-row">
        <div class="top-flag">${cat.icon}</div>
        <div class="top-name">${cat.label}</div>
        <div class="top-bar-track"><div class="top-bar" style="width:${Math.max(2, pct)}%;background:${cat.color}"></div></div>
        <div class="top-days exp-ils">≈${fmtILS(sum)}</div>
      </div>`;
  }).join('');

  // by month (newest first)
  const byMonth = new Map();
  for (const e of all) {
    const key = (e.date || '').slice(0, 7) || 'unknown';
    if (!byMonth.has(key)) byMonth.set(key, []);
    byMonth.get(key).push(e);
  }
  const monthName = (key) => key === 'unknown' ? 'No date'
    : parseISO(key + '-01').toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const monthRows = [...byMonth.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([key, list]) => `
      <div class="top-row">
        <div class="top-name" style="width:170px">${monthName(key)}</div>
        <div class="top-days" style="flex:1;text-align:left">${list.length} expense${list.length === 1 ? '' : 's'}</div>
        <div class="exp-amount">${ilsLabel(list)}</div>
      </div>`).join('');

  // by trip (click opens the trip's expense sheet)
  const { byStay, unassigned } = assignExpenses(state);
  const tripRows = [...state.stays]
    .filter((s) => byStay.has(s.id))
    .sort((a, b) => b.start.localeCompare(a.start))
    .map((s) => `
      <div class="top-row exp-trip-row" data-exptrip="${s.id}">
        <div class="top-flag">${countryFlag(s.country)}</div>
        <div class="top-name" style="width:auto;flex:1">${countryName(s.country)}
          <span class="muted" style="font-weight:400"> · ${fmtDate(s.start)} → ${s.end ? fmtDate(s.end) : 'now'}</span></div>
        <div class="exp-amount">${ilsLabel(byStay.get(s.id))}</div>
      </div>`).join('') + (unassigned.length ? `
      <div class="top-row exp-trip-row" data-exptrip="_unassigned">
        <div class="top-flag">💼</div>
        <div class="top-name" style="width:auto;flex:1">Not linked to a trip</div>
        <div class="exp-amount">${ilsLabel(unassigned)}</div>
      </div>` : '');

  // The one place the real currencies stay visible, so the shekel
  // figure is never a black box.
  el.innerHTML = `
    <div class="stats-row">
      <div class="stat-card" style="--accent:#f7a325">
        <div class="stat-value">≈${fmtILS(grand.total)}</div>
        <div class="stat-label">total spent</div>
        <div class="stat-sub">${all.length} expenses · ${sourceLabel(all)}</div>
        ${grand.pending ? `<div class="stat-sub fx-pending">${grand.pending} not converted yet</div>` : ''}
      </div>
    </div>
    <div class="card"><h2>📅 By month</h2>${monthRows}</div>
    <div class="card"><h2>🧳 By trip</h2><p class="muted">Tap a trip to see and edit its expenses.</p>${tripRows}</div>
    <div class="card"><h2>📊 By category</h2>${catRows}</div>`;
  el.querySelectorAll('[data-exptrip]').forEach((r) => {
    r.onclick = () => openExpensesModal(
      r.dataset.exptrip === '_unassigned' ? null : state.stays.find((s) => s.id === r.dataset.exptrip));
  });
}

function tripTitle(stay) {
  return stay
    ? `${countryFlag(stay.country)} ${countryName(stay.country)} · ${fmtDate(stay.start)} → ${stay.end ? fmtDate(stay.end) : 'now'}`
    : '💼 Not linked to a trip';
}

function openExpensesModal(stay) {
  const { byStay, unassigned } = assignExpenses(state);
  const list = stay ? (byStay.get(stay.id) || []) : unassigned;
  list.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const totals = expenseTotalILS(list);
  const byCat = expenseTotalsByCategoryILS(list);

  const breakdown = EXPENSE_CATEGORIES.map((cat) => {
    const sum = byCat.get(cat.id);
    if (!sum) return '';
    const pct = totals.total ? Math.round((sum / totals.total) * 100) : 0;
    return `
      <div class="top-row">
        <div class="top-flag">${cat.icon}</div>
        <div class="top-name">${cat.label}</div>
        <div class="top-bar-track"><div class="top-bar" style="width:${Math.max(2, pct)}%;background:${cat.color}"></div></div>
        <div class="top-days exp-ils">≈${fmtILS(sum)}</div>
      </div>`;
  }).join('');

  // Each row keeps the currency you actually paid in; the shekel
  // figure rides underneath so the totals are checkable.
  const rows = list.length ? list.map((e) => {
    const cat = catById(e.category);
    const conv = e.currency === FX.BASE ? ''
      : typeof e.ils === 'number' ? `<div class="exp-conv">≈${fmtILS(e.ils)}</div>`
      : '<div class="exp-conv fx-pending">not converted</div>';
    return `
      <div class="exp-row">
        <div class="exp-icon">${cat.icon}</div>
        <div class="exp-main">
          <div class="exp-note">${e.note || cat.label}</div>
          <div class="exp-date">${e.date ? fmtDate(e.date) : ''}</div>
        </div>
        <div class="exp-amount">${fmtMoney(e.amount, e.currency)}${conv}</div>
        <button class="icon-btn" data-eedit="${e.id}" title="Edit">✏️</button>
        <button class="icon-btn" data-edel="${e.id}" title="Delete">🗑️</button>
      </div>`;
  }).join('') : '<p class="muted">No expenses yet for this trip.</p>';

  const m = openModal(`
    <h2>💰 Expenses</h2>
    <p class="muted">${tripTitle(stay)}</p>
    ${list.length ? `<div class="exp-total">Total: <b>≈${fmtILS(totals.total)}</b>
      <span class="muted">· ${sourceLabel(list)}</span></div>` : ''}
    ${breakdown}
    <div class="exp-list">${rows}</div>
    <div class="btn-row">
      <button class="btn btn-secondary" data-act="close">Close</button>
      <button class="btn btn-primary" data-act="add">＋ Add expense</button>
    </div>`);
  m.el.querySelector('[data-act="close"]').onclick = m.close;
  m.el.querySelector('[data-act="add"]').onclick = () => { m.close(); openExpenseForm(stay); };
  m.el.querySelectorAll('[data-eedit]').forEach((b) => {
    b.onclick = () => {
      const exp = state.expenses.find((x) => x.id === b.dataset.eedit);
      m.close(); openExpenseForm(stay, exp);
    };
  });
  m.el.querySelectorAll('[data-edel]').forEach((b) => {
    b.onclick = () => {
      replaceCollection(state, 'expenses',
        state.expenses.filter((x) => x.id !== b.dataset.edel));
      persist(); renderAll(); m.close(); openExpensesModal(stay);
    };
  });
}

function openExpenseForm(stay, exp, opts) {
  const isEdit = !!exp;
  const globalAdd = !stay && !isEdit && opts && opts.global;
  const defCur = (exp && exp.currency) || state.profile.lastCurrency || 'USD';
  const defDate = (exp && exp.date) ||
    (stay ? (stay.end && stay.end < todayISO() ? stay.end
      : (stay.start > todayISO() ? stay.start : todayISO())) : todayISO());
  const m = openModal(`
    <h2>${isEdit ? '✏️ Edit expense' : '💰 Add expense'}</h2>
    <p class="muted">${globalAdd ? 'It will attach to the trip covering the date you pick.' : tripTitle(stay)}</p>
    <div class="field-inline">
      <label class="field"><span>Amount</span>
        <input type="number" id="exp-amount" min="0" step="any" inputmode="decimal" value="${exp ? exp.amount : ''}"></label>
      <label class="field"><span>Currency</span>
        <select id="exp-cur">${CURRENCIES.map((c) => `<option ${c === defCur ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
    </div>
    <div id="exp-fx" class="fx-hint"></div>
    <label class="field"><span>Category</span>
      <select id="exp-cat">${EXPENSE_CATEGORIES.map((c) =>
        `<option value="${c.id}" ${exp && exp.category === c.id ? 'selected' : ''}>${c.icon} ${c.label}</option>`).join('')}</select></label>
    <div class="field-inline">
      <label class="field"><span>Date</span><input type="date" id="exp-date" value="${defDate}"></label>
      <label class="field"><span>Note (optional)</span><input type="text" id="exp-note" value="${exp && exp.note ? exp.note.replace(/"/g, '&quot;') : ''}" placeholder="e.g. night train to Chiang Mai"></label>
    </div>
    <div class="btn-row">
      <button class="btn btn-secondary" data-act="cancel">Cancel</button>
      <button class="btn btn-primary" data-act="save">Save expense</button>
    </div>`);
  // Live "what is that in shekels" hint under the amount.
  const amountEl = m.el.querySelector('#exp-amount');
  const curEl = m.el.querySelector('#exp-cur');
  const dateEl = m.el.querySelector('#exp-date');
  const fxEl = m.el.querySelector('#exp-fx');
  function updateFxHint() {
    const amt = parseFloat(amountEl.value);
    const cur = curEl.value;
    if (cur === FX.BASE) { fxEl.innerHTML = ''; return; }
    const r = FX.best(cur, dateEl.value);
    if (!r) { fxEl.innerHTML = '<span class="muted">No rate for this currency yet.</span>'; return; }
    const rateTxt = `${r.rate.toLocaleString(undefined, { maximumFractionDigits: 4 })} ₪ per 1 ${cur}`;
    const approx = r.source === 'fallback' ? ' · offline estimate' : '';
    fxEl.innerHTML = amt > 0
      ? `<b>≈${fmtILS(amt * r.rate)}</b> <span class="muted">· ${rateTxt}${approx}</span>`
      : `<span class="muted">${rateTxt}${approx}</span>`;
  }
  amountEl.addEventListener('input', updateFxHint);
  curEl.addEventListener('change', updateFxHint);
  dateEl.addEventListener('change', updateFxHint);
  updateFxHint();
  // Warm the real rate for this currency/date, then sharpen the hint.
  FX.resolve(curEl.value, dateEl.value).then(updateFxHint).catch(() => {});

  m.el.querySelector('[data-act="cancel"]').onclick = () => { m.close(); if (!globalAdd) openExpensesModal(stay); };
  m.el.querySelector('[data-act="save"]').onclick = () => {
    const amount = parseFloat(amountEl.value);
    if (!amount || amount <= 0) { alert('Enter an amount.'); return; }
    const record = {
      stayId: stay ? stay.id : (exp ? exp.stayId : null),
      date: dateEl.value || todayISO(),
      category: m.el.querySelector('#exp-cat').value,
      amount,
      currency: curEl.value,
      note: m.el.querySelector('#exp-note').value.trim(),
    };
    // Freeze a conversion straight away from what we already know,
    // so the expense never lands in the list without a shekel value.
    const guess = FX.best(record.currency, record.date);
    if (guess) {
      record.fxRate = guess.rate;
      record.fxDate = record.date;
      record.fxSource = guess.source;
      record.ils = Math.round(amount * guess.rate * 100) / 100;
    }
    let target;
    if (isEdit) { target = exp; Object.assign(exp, record); touch(exp); }
    else { target = touch(Object.assign({ id: newId() }, record)); state.expenses.push(target); }
    state.profile.lastCurrency = record.currency;
    touch(state.profile);
    persist(); renderAll(); m.close();
    if (!globalAdd) openExpensesModal(stay);
    // Then upgrade to the rate for the expense's own date in the
    // background; nothing blocks on the network.
    FX.apply(target).then(() => { persist(); renderAll(); }).catch(() => {});
  };
}

// ============================================================
// TRIPS
// ============================================================
function renderTrips() {
  const listEl = document.getElementById('trips-list');
  const stays = [...state.stays].sort((a, b) => b.start.localeCompare(a.start));
  const { byStay, unassigned } = assignExpenses(state);
  if (!stays.length && !unassigned.length) {
    listEl.innerHTML = '<div class="empty-note">✈️ No trips yet.<br>Add your travel history with "＋ Add trip", or hit "I\'m here now" to start tracking.</div>';
    return;
  }
  const expChip = (list) => list.length
    ? `💰 ${ilsLabel(list)}`
    : '💰 Add expenses';
  listEl.innerHTML = stays.map((st) => {
    const exps = byStay.get(st.id) || [];
    return `
    <div class="trip-row">
      <div class="trip-flag">${countryFlag(st.country)}</div>
      <div class="trip-main">
        <div class="trip-country">${countryName(st.country)}</div>
        <div class="trip-dates">${fmtDate(st.start)} → ${st.end ? fmtDate(st.end) : 'ongoing'}</div>
        <button class="exp-chip ${exps.length ? '' : 'exp-chip-empty'}" data-exp="${st.id}">${expChip(exps)}</button>
      </div>
      <div class="trip-days ${st.end ? '' : 'trip-ongoing'}">${daySpan(st.start, stayEnd(st))} days${st.end ? '' : ' · here now'}</div>
      <button class="icon-btn" data-edit="${st.id}" title="Edit">✏️</button>
      <button class="icon-btn" data-del="${st.id}" title="Delete">🗑️</button>
    </div>`;
  }).join('') + (unassigned.length ? `
    <div class="trip-row">
      <div class="trip-flag">💼</div>
      <div class="trip-main">
        <div class="trip-country">Other expenses</div>
        <div class="trip-dates">Not linked to any trip</div>
        <button class="exp-chip" data-exp="_unassigned">💰 ${ilsLabel(unassigned)}</button>
      </div>
    </div>` : '');
  listEl.querySelectorAll('[data-exp]').forEach((b) => {
    b.onclick = () => openExpensesModal(
      b.dataset.exp === '_unassigned' ? null : state.stays.find((s) => s.id === b.dataset.exp));
  });
  listEl.querySelectorAll('[data-edit]').forEach((b) => {
    b.onclick = () => openTripModal(state.stays.find((s) => s.id === b.dataset.edit));
  });
  listEl.querySelectorAll('[data-del]').forEach((b) => {
    b.onclick = () => {
      const stay = state.stays.find((s) => s.id === b.dataset.del);
      const linked = (byStay.get(stay.id) || []).length;
      const msg = `Delete this trip to ${countryName(stay.country)}?` +
        (linked ? `\nIts ${linked} expense${linked === 1 ? '' : 's'} will be deleted too.` : '');
      if (confirm(msg)) {
        const linkedIds = new Set((byStay.get(stay.id) || []).map((e) => e.id));
        replaceCollection(state, 'stays', state.stays.filter((s) => s.id !== stay.id));
        replaceCollection(state, 'expenses', state.expenses.filter((e) => !linkedIds.has(e.id)));
        persist(); renderAll();
      }
    };
  });
}

function openTripModal(stay, prefillIso) {
  const isEdit = !!stay;
  const m = openModal(`
    <h2>${isEdit ? '✏️ Edit trip' : '🧳 Add trip'}</h2>
    <label class="field"><span>Country</span>${pickerHTML()}</label>
    <div class="field-inline">
      <label class="field"><span>From</span><input type="date" id="trip-start" value="${stay ? stay.start : ''}"></label>
      <label class="field"><span>To</span><input type="date" id="trip-end" value="${stay && stay.end ? stay.end : ''}"></label>
    </div>
    <label><input type="checkbox" id="trip-ongoing" ${stay && !stay.end ? 'checked' : ''}> I'm still there (ongoing)</label>
    <div class="btn-row">
      <button class="btn btn-secondary" data-act="cancel">Cancel</button>
      <button class="btn btn-primary" data-act="save">Save trip</button>
    </div>`);
  const picker = setupCountryPicker(m.el.querySelector('.country-picker'), () => {});
  if (stay) picker.value = stay.country;
  else if (prefillIso) picker.value = prefillIso;
  const endInput = m.el.querySelector('#trip-end');
  const ongoing = m.el.querySelector('#trip-ongoing');
  const syncEnd = () => { endInput.disabled = ongoing.checked; };
  ongoing.onchange = syncEnd; syncEnd();
  m.el.querySelector('[data-act="cancel"]').onclick = m.close;
  m.el.querySelector('[data-act="save"]').onclick = () => {
    const iso = picker.value;
    const start = m.el.querySelector('#trip-start').value;
    const end = ongoing.checked ? null : endInput.value;
    if (!iso || iso === 'schengen') { alert('Pick a country.'); return; }
    if (!start) { alert('Pick a start date.'); return; }
    if (end && end < start) { alert('End date is before start date.'); return; }
    if (!end && !ongoing.checked) { alert('Pick an end date or tick "ongoing".'); return; }
    if (isEdit) touch(Object.assign(stay, { country: iso, start, end }));
    else state.stays.push(touch({ id: newId(), country: iso, start, end }));
    normalizeStays(state);
    persist(); renderAll(); m.close();
  };
}

// ============================================================
// PLAN MODE (trip simulator)
// ============================================================
function renderPlans() {
  const listEl = document.getElementById('plans-list');
  if (!listEl) return;
  const plans = [...(state.plans || [])].sort((a, b) => a.start.localeCompare(b.start));
  if (!plans.length) {
    listEl.innerHTML = `<div class="empty-note">🛫 Nothing planned yet.<br>
      Add the countries you're dreaming about and I'll check them against your visa days.</div>`;
    return;
  }
  listEl.innerHTML = plans.map((p) => {
    const ev = evaluatePlan(state, p);
    const verdict = ev.ok
      ? `<span class="badge badge-ok">✓ FITS</span>`
      : `<span class="badge badge-danger">✗ ${ev.overBy} DAY${ev.overBy === 1 ? '' : 'S'} OVER</span>`;
    const ruleLabel = ev.isSchengen ? 'Schengen 90/180'
      : ev.rule.type === 'rolling' ? `${ev.rule.days} in ${ev.rule.windowDays || 180} days`
      : `${ev.rule.days} per entry`;
    const detail = ev.ok
      ? `${ev.len} of ${ev.allowed} allowed days from this date · latest exit ${fmtDate(ev.maxEnd)}`
      : ev.allowed
        ? `only ${ev.allowed} day${ev.allowed === 1 ? '' : 's'} allowed from this date — latest exit ${fmtDate(ev.maxEnd)}`
        : `no days available on this date — days free up later`;
    return `
      <div class="trip-row ${ev.ok ? '' : 'plan-bad'}">
        <div class="trip-flag">${countryFlag(p.country)}</div>
        <div class="trip-main">
          <div class="trip-country">${countryName(p.country)} ${verdict}</div>
          <div class="trip-dates">${fmtDate(p.start)} → ${fmtDate(p.end)} (${ev.len} days)</div>
          <div class="trip-dates">${detail} · rule: ${ruleLabel}${ev.ruleTracked ? '' : ' (suggested)'}</div>
        </div>
        <button class="icon-btn" data-pedit="${p.id}" title="Edit">✏️</button>
        <button class="icon-btn" data-pdel="${p.id}" title="Delete">🗑️</button>
      </div>`;
  }).join('');
  listEl.querySelectorAll('[data-pedit]').forEach((b) => {
    b.onclick = () => openPlanModal(state.plans.find((p) => p.id === b.dataset.pedit));
  });
  listEl.querySelectorAll('[data-pdel]').forEach((b) => {
    b.onclick = () => {
      replaceCollection(state, 'plans', state.plans.filter((p) => p.id !== b.dataset.pdel));
      persist(); renderAll();
    };
  });
}

function openPlanModal(plan) {
  const isEdit = !!plan;
  const defaultStart = plan ? plan.start : todayISO();
  const m = openModal(`
    <h2>${isEdit ? '✏️ Edit planned trip' : '🛫 Plan a trip'}</h2>
    <label class="field"><span>Country</span>${pickerHTML()}</label>
    <div class="field-inline">
      <label class="field"><span>Arrive</span><input type="date" id="plan-start" value="${defaultStart}"></label>
      <label class="field"><span>Leave</span><input type="date" id="plan-end" value="${plan ? plan.end : ''}"></label>
    </div>
    <div id="plan-hint"></div>
    <div class="btn-row">
      <button class="btn btn-secondary" data-act="cancel">Cancel</button>
      <button class="btn btn-primary" data-act="save">Save plan</button>
    </div>`);
  const hintEl = m.el.querySelector('#plan-hint');
  const startEl = m.el.querySelector('#plan-start');
  const endEl = m.el.querySelector('#plan-end');
  const picker = setupCountryPicker(m.el.querySelector('.country-picker'), updateHint);
  if (plan) picker.value = plan.country;

  function updateHint() {
    const iso = picker.value;
    const start = startEl.value;
    if (!iso || iso === 'schengen' || !start) { hintEl.innerHTML = ''; return; }
    const probe = {
      id: plan ? plan.id : '_probe',
      country: iso,
      start,
      end: endEl.value && endEl.value >= start ? endEl.value : start,
    };
    const ev = evaluatePlan(state, probe);
    const ruleTxt = `rule: ${ev.isSchengen ? 'Schengen 90/180 (shared)' : describeRule(ev.rule)}${ev.ruleTracked ? '' : ' (suggested — verify)'}`;
    if (!ev.allowed) {
      hintEl.innerHTML = `
        <div class="suggestion">
          <h3>${countryFlag(iso)} <b class="sev-danger">No days available on ${fmtDate(start)}</b></h3>
          <p class="muted">Your other trips and plans already fill the allowance — try a later date. ${ruleTxt}</p>
        </div>`;
      return;
    }
    const fits = endEl.value ? (ev.ok
      ? `<b class="sev-ok">✓ Your dates fit.</b>`
      : `<b class="sev-danger">✗ ${ev.overBy} day${ev.overBy === 1 ? '' : 's'} too long.</b>`) : '';
    hintEl.innerHTML = `
      <div class="suggestion">
        <h3>${countryFlag(iso)} From ${fmtDate(start)} you can stay up to <b>${ev.allowed}</b> days</h3>
        <p class="muted">Latest exit: <b>${fmtDate(ev.maxEnd)}</b> · ${ruleTxt}
          ${fits ? '<br>' + fits : ''}</p>
      </div>`;
  }
  startEl.onchange = updateHint;
  endEl.onchange = updateHint;
  if (plan) updateHint();

  m.el.querySelector('[data-act="cancel"]').onclick = m.close;
  m.el.querySelector('[data-act="save"]').onclick = () => {
    const iso = picker.value;
    const start = startEl.value;
    const end = endEl.value;
    if (!iso || iso === 'schengen') { alert('Pick a country.'); return; }
    if (!start || !end) { alert('Pick arrival and leave dates.'); return; }
    if (end < start) { alert('Leave date is before arrival date.'); return; }
    if (isEdit) touch(Object.assign(plan, { country: iso, start, end }));
    else state.plans.push(touch({ id: newId(), country: iso, start, end }));
    persist(); renderAll(); m.close();
  };
}

// ============================================================
// VISAS
// ============================================================
function renderVisas() {
  const listEl = document.getElementById('visas-list');
  const cards = [];

  // Auto Schengen card when there are Schengen stays but no record.
  const hasSchengenStays = state.stays.some((s) => SCHENGEN_COUNTRIES.has(s.country));
  const hasSchengenVisa = state.visas.some((v) => v.country === 'schengen');
  if (hasSchengenStays && !hasSchengenVisa) {
    const auto = { id: '_auto_schengen', country: 'schengen', type: 'schengen', days: SCHENGEN_DAYS, windowDays: SCHENGEN_WINDOW, note: 'Added automatically from your Schengen trips' };
    cards.push({ visa: auto, auto: true });
  }
  for (const v of state.visas) cards.push({ visa: v, auto: false });

  if (!cards.length) {
    listEl.innerHTML = '<div class="empty-note">🛂 No visas tracked yet.<br>Check in to a country or add a visa manually.</div>';
    return;
  }
  listEl.innerHTML = cards.map(({ visa, auto }) => visaCardHTML(visa, auto)).join('');
  listEl.querySelectorAll('[data-vedit]').forEach((b) => {
    b.onclick = () => openVisaModal(state.visas.find((v) => v.id === b.dataset.vedit));
  });
  listEl.querySelectorAll('[data-vdel]').forEach((b) => {
    b.onclick = () => {
      const visa = state.visas.find((v) => v.id === b.dataset.vdel);
      if (confirm(`Stop tracking the ${countryName(visa.country)} visa?`)) {
        replaceCollection(state, 'visas', state.visas.filter((v) => v.id !== visa.id));
        persist(); renderAll();
      }
    };
  });
}

function visaCardHTML(visa, auto) {
  const st = visaStatus(visa, state.stays);
  const ringColor = st.severity === 'danger' ? 'var(--danger)' : st.severity === 'warn' ? 'var(--warn)' : 'var(--ok)';
  const frac = Math.min(1, st.used / st.total);
  const C = 2 * Math.PI * 32;
  const badge = st.severity === 'danger'
    ? '<span class="badge badge-danger">CHECK NOW</span>'
    : st.severity === 'warn' ? '<span class="badge badge-warn">RUNNING LOW</span>' : '<span class="badge badge-ok">OK</span>';
  const typeLabel = visa.type === 'schengen' ? `${visa.days} in ${visa.windowDays} rolling`
    : visa.type === 'rolling' ? `${visa.days} in ${visa.windowDays || 180} rolling`
    : `${visa.days} per entry`;
  return `
    <div class="visa-card">
      <svg class="visa-ring" width="86" height="86" viewBox="0 0 86 86">
        <circle cx="43" cy="43" r="32" fill="none" stroke="var(--line)" stroke-width="9"/>
        <circle cx="43" cy="43" r="32" fill="none" stroke="${ringColor}" stroke-width="9"
          stroke-linecap="round" stroke-dasharray="${C}" stroke-dashoffset="${C * (1 - frac)}"
          transform="rotate(-90 43 43)"/>
        <text x="43" y="41" text-anchor="middle">${st.left}</text>
        <text x="43" y="54" text-anchor="middle" class="ring-sub">days left</text>
      </svg>
      <div class="visa-info">
        <div class="visa-title">${countryFlag(visa.country)} ${countryName(visa.country)} ${badge}</div>
        <div class="visa-numbers"><b class="sev-${st.severity}">${st.used} used</b> / ${st.total} allowed · ${typeLabel}</div>
        <div class="visa-detail">${st.detail || ''}</div>
        ${visa.note ? `<div class="visa-note">${visa.note}</div>` : ''}
      </div>
      <div class="visa-actions">
        ${auto
          ? '<button class="icon-btn" data-vauto="1" title="Save as editable visa">📌</button>'
          : `<button class="icon-btn" data-vedit="${visa.id}" title="Edit">✏️</button>
             <button class="icon-btn" data-vdel="${visa.id}" title="Delete">🗑️</button>`}
      </div>
    </div>`;
}

function openVisaModal(visa) {
  const isEdit = !!visa;
  const rule = visa || { type: 'perEntry', days: 90, windowDays: 180, note: '' };
  const m = openModal(`
    <h2>${isEdit ? '✏️ Edit visa' : '🛂 Add visa'}</h2>
    <label class="field"><span>Country</span>${pickerHTML()}</label>
    <div id="visa-rule-editor">${renderRuleEditor(rule, visa ? visa.country : 'xx')}</div>
    <label class="field"><span>Entry date (for per-entry counting)</span>
      <input type="date" id="visa-entry" value="${(visa && visa.entryDate) || ''}"></label>
    <label class="field"><span>Visa valid until (optional)</span>
      <input type="date" id="visa-validto" value="${(visa && visa.validTo) || ''}"></label>
    <div class="btn-row">
      <button class="btn btn-secondary" data-act="cancel">Cancel</button>
      <button class="btn btn-primary" data-act="save">Save visa</button>
    </div>`);
  const hideTrack = () => { m.el.querySelector('#rule-track').closest('label').style.display = 'none'; };
  hideTrack();
  const editorEl = m.el.querySelector('#visa-rule-editor');
  const picker = setupCountryPicker(m.el.querySelector('.country-picker'), (iso) => {
    if (!isEdit) { editorEl.innerHTML = renderRuleEditor(suggestVisaRule(iso), iso); hideTrack(); }
  }, { includeSchengen: true });
  if (visa) picker.value = visa.country;
  m.el.querySelector('[data-act="cancel"]').onclick = m.close;
  m.el.querySelector('[data-act="save"]').onclick = () => {
    const iso = picker.value;
    if (!iso) { alert('Pick a country.'); return; }
    const type = m.el.querySelector('#rule-type').value;
    const key = type === 'schengen' ? 'schengen' : iso;
    let target = visa || state.visas.find((v) => v.country === key);
    if (!target) { target = { id: newId(), country: key }; state.visas.push(target); }
    touch(Object.assign(target, {
      country: key,
      type,
      days: parseInt(m.el.querySelector('#rule-days').value, 10) || 90,
      windowDays: parseInt(m.el.querySelector('#rule-window').value, 10) || 180,
      note: m.el.querySelector('#rule-note').value.trim(),
      entryDate: m.el.querySelector('#visa-entry').value || null,
      validTo: m.el.querySelector('#visa-validto').value || null,
    }));
    persist(); renderAll(); m.close();
  };
}

// ============================================================
// ACCOUNT / CLOUD SYNC
// ============================================================
function renderAccountCard() {
  const card = document.getElementById('account-card');
  if (!card) return;

  if (!Cloud.configured()) {
    card.innerHTML = `
      <h2>☁️ Cloud sync</h2>
      <p class="muted">Not set up yet. Once connected to a (free) Supabase project, you'll be able
      to log in from your phone and laptop and see the same data everywhere.</p>`;
    return;
  }
  if (Cloud.syncState === 'off') {
    card.innerHTML = `
      <h2>☁️ Cloud sync</h2>
      <p class="muted">Couldn't load the sync library — check your internet connection.
      Your data is still saved on this device.</p>`;
    return;
  }

  if (!Cloud.user) {
    card.innerHTML = `
      <h2>☁️ Cloud sync — log in</h2>
      <p class="muted">Log in to keep your trips and visas synced across all your devices.</p>
      <label class="field"><span>Email</span><input type="email" id="acc-email" autocomplete="email"></label>
      <label class="field"><span>Password</span><input type="password" id="acc-pass" autocomplete="current-password"></label>
      <div class="btn-row" style="justify-content:flex-start">
        <button class="btn btn-primary" id="acc-signin">Log in</button>
        <button class="btn btn-secondary" id="acc-signup">Create account</button>
      </div>
      <p class="muted" id="acc-msg"></p>`;
    const msg = card.querySelector('#acc-msg');
    const creds = () => ({
      email: card.querySelector('#acc-email').value.trim(),
      pass: card.querySelector('#acc-pass').value,
    });
    card.querySelector('#acc-signin').onclick = async () => {
      const { email, pass } = creds();
      if (!email || !pass) { msg.textContent = 'Enter email and password.'; return; }
      msg.textContent = 'Logging in…';
      try { await Cloud.signIn(email, pass); msg.textContent = ''; }
      catch (e) { msg.textContent = '❌ ' + e.message; }
    };
    card.querySelector('#acc-signup').onclick = async () => {
      const { email, pass } = creds();
      if (!email || !pass) { msg.textContent = 'Enter email and a password (min 6 characters).'; return; }
      msg.textContent = 'Creating account…';
      try {
        const r = await Cloud.signUp(email, pass);
        msg.textContent = r === 'confirm-email'
          ? '📧 Check your email and click the confirmation link, then log in here.'
          : '';
      } catch (e) { msg.textContent = '❌ ' + e.message; }
    };
    return;
  }

  const status =
    Cloud.syncState === 'syncing' ? '🔄 Syncing…' :
    Cloud.syncState === 'error' ? `⚠️ Sync problem: ${Cloud._statusMsg}` :
    Cloud.lastSyncedAt ? `✅ Synced · ${new Date(Cloud.lastSyncedAt).toLocaleString()}` : '✅ Connected';
  card.innerHTML = `
    <h2>☁️ Cloud sync</h2>
    <p><b>${Cloud.user.email}</b></p>
    <p class="muted">${status}</p>
    <div class="btn-row" style="justify-content:flex-start">
      <button class="btn btn-secondary" id="acc-syncnow">🔄 Sync now</button>
      <button class="btn btn-danger" id="acc-signout">Log out</button>
    </div>`;
  card.querySelector('#acc-syncnow').onclick = async () => {
    await Cloud.push(state);
    await Cloud.pullIfNewer();
  };
  card.querySelector('#acc-signout').onclick = async () => {
    await Cloud.signOut();
    renderAccountCard();
  };
}

// ============================================================
// SETTINGS
// ============================================================
function initSettings() {
  const sel = document.getElementById('setting-passport');
  const opts = Object.keys(COUNTRIES)
    .filter((iso) => /^[a-z]{2}$/.test(iso))
    .sort((a, b) => COUNTRIES[a].name.localeCompare(COUNTRIES[b].name))
    .map((iso) => `<option value="${iso}">${COUNTRIES[iso].flag} ${COUNTRIES[iso].name}</option>`);
  sel.innerHTML = opts.join('');
  sel.value = state.profile.passport || 'il';
  sel.onchange = () => {
    state.profile.passport = sel.value;
    touch(state.profile);
    persist();
  };

  document.getElementById('btn-export').onclick = () => {
    const blob = new Blob([Storage.exportJSON(state)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `wandertrack-backup-${todayISO()}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  document.getElementById('import-file').onchange = (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const imported = Storage.importJSON(reader.result);
        if (confirm('Replace all current data with this backup?')) {
          Snapshots.take(state, 'import', 'before importing a backup');
          state = imported;
          persist(); renderAll();
          ensureConversions(); // older backups carry no shekel values
          alert('Backup imported! ✅');
        }
      } catch (err) {
        alert('Import failed: ' + err.message);
      }
      e.target.value = '';
    };
    reader.readAsText(file);
  };
  document.getElementById('btn-clear').onclick = () => {
    if (confirm('Delete ALL trips and visas? This cannot be undone.') &&
        confirm('Really sure? Consider exporting a backup first.')) {
      Snapshots.take(state, 'clear', 'before deleting all data');
      state = Storage.defaultState();
      persist(); renderAll();
    }
  };
}

// ============================================================
// WIRING
// ============================================================
function initTabs() {
  document.getElementById('tabs').addEventListener('click', (e) => {
    const tab = e.target.closest('.tab');
    if (!tab) return;
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t === tab));
    document.querySelectorAll('.tab-panel').forEach((p) =>
      p.classList.toggle('active', p.id === `tab-${tab.dataset.tab}`));
  });
}

function init() {
  initTabs();
  initMap();
  initSettings();
  Cloud.init();
  renderAccountCard();
  document.getElementById('btn-checkin').onclick = () => openCheckInModal();
  document.getElementById('map-views').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-view]');
    if (!btn) return;
    state.profile.mapView = btn.dataset.view;
    touch(state.profile);
    persist();
    applyMapView();
  });
  document.getElementById('btn-add-trip').onclick = () => openTripModal();
  document.getElementById('btn-add-visa').onclick = () => openVisaModal();
  document.getElementById('btn-add-plan').onclick = () => openPlanModal();
  document.getElementById('btn-add-expense').onclick = () => openExpenseForm(null, null, { global: true });
  document.getElementById('cal-prev').onclick = () => {
    calCursor.m--; if (calCursor.m < 0) { calCursor.m = 11; calCursor.y--; } renderCalendar();
  };
  document.getElementById('cal-next').onclick = () => {
    calCursor.m++; if (calCursor.m > 11) { calCursor.m = 0; calCursor.y++; } renderCalendar();
  };
  document.getElementById('cal-today').onclick = () => {
    const t = new Date(); calCursor = { y: t.getFullYear(), m: t.getMonth() }; renderCalendar();
  };
  document.getElementById('cal-grid').addEventListener('click', (e) => {
    const day = e.target.closest('.cal-day[data-date]');
    if (day) openDayModal(day.dataset.date);
  });
  // "Pin" the auto Schengen card into an editable saved visa.
  document.getElementById('visas-list').addEventListener('click', (e) => {
    if (e.target.closest('[data-vauto]')) {
      state.visas.push(touch({
        id: newId(), country: 'schengen', type: 'schengen',
        days: SCHENGEN_DAYS, windowDays: SCHENGEN_WINDOW,
        note: '90 days in any 180-day window, all Schengen countries combined',
      }));
      persist(); renderAll();
    }
  });
  renderAll();
  ensureConversions();
}

init();
