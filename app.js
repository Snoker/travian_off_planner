'use strict';

// ---------- constants ----------
const TRIBE_KEYS = { 1: 'romans', 2: 'teutons', 3: 'gauls' };   // 5 = Natars (cannot send)
const NON_SENDER_PLAYERS = new Set([1, 2]);                      // Multihunter, Natars
const COLORS = {
  me: '#f0b429', ally: '#3ecf6e', confed: '#42a5f5', nap: '#26c6da',
  war: '#ef5350', natars: '#ab47bc', other: '#9aa3ad',
};
const LEGEND = [
  ['me', 'You'], ['ally', 'My alliance'], ['confed', 'Confederacy'], ['nap', 'NAP'],
  ['war', 'War'], ['other', 'Others'], ['natars', 'Natars / MH'],
];
const SVGNS = 'http://www.w3.org/2000/svg';
const VILLAGE_URL = 'https://s1.nexian.world/village3.php?id=';

// ---------- state ----------
const S = {
  map: null, speeds: null, serverSpeed: 1,
  size: 300, half: 150,
  villages: [], byId: new Map(),
  selectedId: null, highlightId: null,
  mode: 'attackers',
  units: new Set([8, 18, 28]),      // selected unit ids from troops.json (default: catapults)
  timeMode: 'land',                 // 'land' (land at T) | 'within' (reaches within X)
  withinSec: 3600,
  ts: 0, filter: 'all',
  landMs: null, earliestMs: null, liveNow: true, latestMs: null,
  results: [],
  view: { x: -160, y: -160, w: 320, h: 320 },
};

const $ = id => document.getElementById(id);

// ---------- loading ----------
async function loadAll() {
  try {
    const [m, t, s] = await Promise.all(
      ['map.json', 'troops.json', 'server.json'].map(f => fetch(f).then(r => {
        if (!r.ok) throw new Error(f + ': ' + r.status);
        return r.json();
      })));
    init(m, t, s);
  } catch (e) {
    console.error(e);
    $('loadError').hidden = false;
    $('loadErrorMsg').textContent = 'Error: ' + (e?.message || e);
    $('filePick').addEventListener('change', async ev => {
      const got = {};
      for (const f of ev.target.files) got[f.name] = JSON.parse(await f.text());
      if (got['map.json'] && got['troops.json']) {
        $('loadError').hidden = true;
        init(got['map.json'], got['troops.json'], got['server.json'] || { speed: 1 });
      } else alert('Please select at least map.json and troops.json');
    });
  }
}

function init(mapJson, speedsJson, serverJson) {
  const d = mapJson.data || mapJson;
  S.map = d;
  S.speeds = speedsJson;
  S.serverSpeed = serverJson.speed || 1;
  setServerTz(serverJson.timezone);
  document.querySelectorAll('.tzlabel').forEach(e => { e.textContent = S.tzLabel; });
  S.size = d.map?.size || 300;
  S.half = d.map?.half || S.size / 2;

  // [cell_id, x, y, tribe, player_id, alliance_id, population, capital, name]
  S.villages = d.villages.map(r => ({
    id: r[0], x: r[1], y: r[2], tribe: r[3], pid: r[4], aid: r[5],
    pop: r[6], capital: r[7] === 1, special: r[7], name: r[8],
    player: d.players[r[4]] ?? ('#' + r[4]),
    alliance: r[5] ? (d.alliances[r[5]] ?? ('#' + r[5])) : '',
  }));
  S.villages.forEach(v => { v.rel = relation(v); S.byId.set(v.id, v); });

  $('serverSpeed').value = S.serverSpeed;
  buildUnitSelect();
  buildLegend();
  initTimes();
  buildMap();
  bindUI();
  restoreFromHash();
  offInit();
  recompute();
  setInterval(tick, 1000);
}

function relation(v) {
  const me = S.map.viewer || {};
  if (NON_SENDER_PLAYERS.has(v.pid) || v.tribe === 5) return 'natars';
  if (v.pid === me.playerId) return 'me';
  if (!v.aid) return 'other';
  if (v.aid === me.allianceId) return 'ally';
  if ((me.confeds || []).includes(v.aid)) return 'confed';
  if ((me.naps || []).includes(v.aid)) return 'nap';
  if ((me.wars || []).includes(v.aid)) return 'war';
  return 'other';
}

// ---------- unit / speed ----------
// The selected units as a group for a given tribe: moves at the slowest unit's speed.
// Returns { speed, name } where name is the slowest unit, or null if nothing applies.
// Villages of a tribe with no selected units are not counted.
function groupFor(tribe) {
  const key = TRIBE_KEYS[tribe];
  if (!key) return null;
  let slowest = null;
  for (const u of S.speeds.tribes[key] || []) {
    if (S.units.has(u.id) && (!slowest || u.speed < slowest.speed)) slowest = u;
  }
  return slowest;
}

function allUnitIds() {
  return Object.values(TRIBE_KEYS).flatMap(k => S.speeds.tribes[k].map(u => u.id));
}

function buildUnitSelect() {
  const list = $('unitList');
  let html = '<div class="acts"><button data-act="all">All</button><button data-act="off">Off</button>' +
    '<button data-act="deff">Deff</button><button data-act="none">None</button></div>';
  for (const k of Object.values(TRIBE_KEYS)) {
    html += `<div class="tribe"><span>${k[0].toUpperCase() + k.slice(1)}</span>` +
      `<button data-act="tribe" data-tribe="${k}" title="Toggle all ${k}">all</button></div>`;
    for (const u of S.speeds.tribes[k]) {
      html += `<label><input type="checkbox" value="${u.id}"> ${esc(u.name)}` +
        `<span class="utype ${u.type}">${u.type || ''}</span> <span class="muted">${u.speed}</span></label>`;
    }
  }
  list.innerHTML = html;
  syncUnitSelect();
}

function syncUnitSelect() {
  $('unitList').querySelectorAll('input').forEach(cb => { cb.checked = S.units.has(+cb.value); });
  const names = Object.values(TRIBE_KEYS).flatMap(k =>
    S.speeds.tribes[k].filter(u => S.units.has(u.id)).map(u => u.name));
  $('unitSummary').textContent = names.length ? names.join(', ') : 'No units selected';
  $('unitSummary').title = $('unitSummary').textContent;
}

// "HH:MM:SS", "H:MM", or plain minutes -> seconds
function parseHMS(str) {
  const p = String(str).trim().split(':').map(Number);
  if (!p.length || p.some(n => isNaN(n) || n < 0)) return null;
  if (p.length === 1) return Math.round(p[0] * 60);
  if (p.length === 2) return p[0] * 3600 + p[1] * 60;
  if (p.length === 3) return p[0] * 3600 + p[1] * 60 + p[2];
  return null;
}
function fmtHMS(sec) {
  return `${pad(Math.floor(sec / 3600))}:${pad(Math.floor(sec % 3600 / 60))}:${pad(sec % 60)}`;
}

// Shortest distance on a wrapping map
function dist(a, b) {
  let dx = Math.abs(a.x - b.x), dy = Math.abs(a.y - b.y);
  dx = Math.min(dx, S.size - dx);
  dy = Math.min(dy, S.size - dy);
  return Math.hypot(dx, dy);
}

// Travel time in whole seconds (truncated, like the game).
function travelSeconds(d, baseSpeed, ts = S.ts) {
  const v = baseSpeed * S.serverSpeed;               // fields / hour
  const tsMul = 1 + 0.1 * ts;
  const first = Math.min(d, 30), rest = Math.max(0, d - 30);
  const hours = first / v + rest / (v * tsMul);
  return Math.floor(hours * 3600 + 1e-9);
}

// Max distance coverable in `sec` seconds (inverse of travelSeconds)
function radiusFor(sec, baseSpeed) {
  if (sec <= 0) return 0;
  const v = baseSpeed * S.serverSpeed;
  const h = sec / 3600;
  if (h * v <= 30) return h * v;
  return 30 + (h - 30 / v) * v * (1 + 0.1 * S.ts);
}

// ---------- filtering ----------
function passesFilter(v) {
  const r = v.rel;
  switch (S.filter) {
    case 'mine': return r === 'me' || r === 'ally';
    case 'friends': return r === 'me' || r === 'ally' || r === 'confed';
    case 'war': return r === 'war';
    case 'nonfriends': return !(r === 'me' || r === 'ally' || r === 'confed');
    default: return true;
  }
}

// ---------- core computation ----------
function recompute() {
  const sel = S.byId.get(S.selectedId);
  S.results = [];
  const within = S.timeMode === 'within';
  if (sel && (within ? S.withinSec != null : S.landMs != null)) {
    const earliest = S.liveNow ? Date.now() : S.earliestMs;
    for (const v of S.villages) {
      if (v === sel || !passesFilter(v)) continue;
      const sender = S.mode === 'attackers' ? v : sel;
      if (NON_SENDER_PLAYERS.has(sender.pid)) continue;
      const unit = groupFor(sender.tribe);
      if (!unit) continue;
      const d = dist(sel, v);
      const t = travelSeconds(d, unit.speed);
      if (within) {
        if (t <= S.withinSec) S.results.push({ v, d, t, sendMs: null, unit });
      } else {
        const sendMs = S.landMs - t * 1000;
        const ok = (earliest == null || sendMs >= earliest) && (S.latestMs == null || sendMs <= S.latestMs);
        if (ok) S.results.push({ v, d, t, sendMs, unit });
      }
    }
    S.results.sort((a, b) => within ? a.t - b.t : a.sendMs - b.sendMs);
  }
  renderMapState();
  renderRings();
  renderTable();
  renderSelInfo();
  saveHash();
}

// ---------- time helpers ----------
function fmtDur(sec) {
  const neg = sec < 0; sec = Math.abs(Math.floor(sec));
  const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
  return (neg ? '−' : '') + h + ':' + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
}
function pad(n) { return String(n).padStart(2, '0'); }

// ---------- server time ----------
// Every time shown or entered in the planner is "server time": the game server's fixed UTC offset
// from server.json ("timezone": "GMT+2"), independent of the browser's own time zone.
// Timestamps are stored internally as plain epoch milliseconds.
function parseTzOffset(str) {
  const m = String(str ?? '').trim().match(/^(?:GMT|UTC)?\s*([+-])\s*(\d{1,2})(?::?(\d{2}))?$/i);
  if (m) return (m[1] === '-' ? -1 : 1) * (+m[2] * 60 + +(m[3] || 0));
  if (/^(GMT|UTC|Z)?$/i.test(String(str ?? '').trim()) && str != null) return 0;
  return null;
}
function setServerTz(str) {
  const off = parseTzOffset(str);
  if (off == null) console.warn('server.json: could not read timezone', str, '(using GMT+0)');
  S.tzOffsetMin = off ?? 0;
  const a = Math.abs(S.tzOffsetMin);
  S.tzLabel = 'GMT' + (S.tzOffsetMin < 0 ? '-' : '+') + Math.floor(a / 60) + (a % 60 ? ':' + pad(a % 60) : '');
}
// date/time parts of `ms` in server time
function srv(ms) {
  const d = new Date(ms + S.tzOffsetMin * 60000);
  return { Y: d.getUTCFullYear(), M: d.getUTCMonth() + 1, D: d.getUTCDate(), h: d.getUTCHours(), m: d.getUTCMinutes(), s: d.getUTCSeconds() };
}
function srvDayKey(ms) { const p = srv(ms); return `${p.Y}-${p.M}-${p.D}`; }
function fmtTime(ms) { const p = srv(ms); return `${pad(p.h)}:${pad(p.m)}:${pad(p.s)}`; }
// value for the date/time text inputs (24h, server time): DD.MM.YYYY HH:MM:SS
function toServerInput(ms) {
  const p = srv(ms);
  return `${pad(p.D)}.${pad(p.M)}.${p.Y} ${pad(p.h)}:${pad(p.m)}:${pad(p.s)}`;
}
// ISO-like YYYY-MM-DD HH:MM:SS (server time), for CSV
function fmtIso(ms) {
  const p = srv(ms);
  return `${p.Y}-${pad(p.M)}-${pad(p.D)} ${fmtTime(ms)}`;
}
// date/time text (server time, 24h) -> epoch ms, or null if invalid.
// Accepts: DD.MM.YYYY HH:MM[:SS], DD.MM HH:MM[:SS] (this year), YYYY-MM-DD[T ]HH:MM[:SS],
// and HH:MM[:SS] alone (today, server time).
function fromServerInput(str) {
  str = String(str || '').trim();
  const T = '(\\d{1,2}):(\\d{2})(?::(\\d{2}))?';
  let Y, M, D, h, mi, se, m;
  const today = srv(Date.now());
  if ((m = str.match(new RegExp(`^(\\d{1,2})[./-](\\d{1,2})(?:[./-](\\d{4}))?\\s+${T}$`)))) {
    [D, M, Y, h, mi, se] = [m[1], m[2], m[3] ?? today.Y, m[4], m[5], m[6]];
  } else if ((m = str.match(new RegExp(`^(\\d{4})-(\\d{1,2})-(\\d{1,2})[T\\s]+${T}$`)))) {
    [Y, M, D, h, mi, se] = [m[1], m[2], m[3], m[4], m[5], m[6]];
  } else if ((m = str.match(new RegExp(`^${T}$`)))) {
    [Y, M, D, h, mi, se] = [today.Y, today.M, today.D, m[1], m[2], m[3]];
  } else return null;
  [Y, M, D, h, mi, se] = [Y, M, D, h, mi, se || 0].map(Number);
  if (M < 1 || M > 12 || D < 1 || h > 23 || mi > 59 || se > 59) return null;
  const ms = Date.UTC(Y, M - 1, D, h, mi, se);
  if (new Date(ms).getUTCDate() !== D) return null;            // e.g. 31.02
  return ms - S.tzOffsetMin * 60000;
}
// Wire a date/time text input: valid -> onValue(ms); invalid -> red outline, value kept.
function bindTimeInput(input, onValue, allowEmpty = false) {
  input.addEventListener('change', () => {
    const empty = !input.value.trim();
    const ms = empty ? null : fromServerInput(input.value);
    const bad = ms == null && !(empty && allowEmpty);
    input.classList.toggle('invalid', bad);
    input.title = bad ? 'Use DD.MM.YYYY HH:MM:SS (24h, server time)' : '';
    if (bad) return;
    onValue(ms);
    if (ms != null) input.value = toServerInput(ms);          // normalise what was typed
  });
}

// HH:MM:SS if today (server time), otherwise DD.MM HH:MM:SS
function fmtClock(ms) {
  if (srvDayKey(ms) === srvDayKey(Date.now())) return fmtTime(ms);
  const p = srv(ms);
  return `${pad(p.D)}.${pad(p.M)} ${fmtTime(ms)}`;
}

function initTimes() {
  const now = Date.now();
  S.landMs = Math.ceil((now + 6 * 3600e3) / 3600e3) * 3600e3; // next full hour +6h
  $('land').value = toServerInput(S.landMs);
  $('earliest').value = toServerInput(now);
  $('earliest').disabled = true;
}

function tick() {
  $('serverClock').textContent = fmtTime(Date.now());
  if (S.tab === 'off') return offTick();
  if (S.timeMode === 'within') return; // nothing time-dependent
  if (S.liveNow) {
    $('earliest').value = toServerInput(Date.now());
    recompute();
  } else {
    renderTable(); // countdowns
  }
}

// ---------- map ----------
function buildMap() {
  const svg = $('map');
  const H = S.half, N = S.size;
  // world rect: x from -H+1..H, y same (as seen in data). Use -H..H for simplicity.
  const g = $('grid');
  g.innerHTML = '';
  const world = el('rect', { x: -H, y: -H, width: N, height: N, class: 'world' });
  g.appendChild(world);
  ['x', 'y'].forEach(a => $('worldClipRect').setAttribute(a, -H));
  $('worldClipRect').setAttribute('width', N);
  $('worldClipRect').setAttribute('height', N);
  for (let i = -H; i <= H; i += 10) {
    if (i === 0) continue;
    g.appendChild(el('line', { x1: i, y1: -H, x2: i, y2: H, class: 'gridline' }));
    g.appendChild(el('line', { x1: -H, y1: i, x2: H, y2: i, class: 'gridline' }));
  }
  g.appendChild(el('line', { x1: 0, y1: -H, x2: 0, y2: H, class: 'axis' }));
  g.appendChild(el('line', { x1: -H, y1: 0, x2: H, y2: 0, class: 'axis' }));

  const vg = $('villages');
  vg.innerHTML = '';
  // draw small first so big ones are on top
  [...S.villages].sort((a, b) => a.pop - b.pop).forEach(v => {
    const r = 0.9 + Math.sqrt(v.pop) / 22;
    const c = el('circle', { cx: v.x, cy: -v.y, r, fill: COLORS[v.rel], class: 'v' });
    c.style.setProperty('--r', r); // CSS scales this with zoom (see setView)
    c.dataset.id = v.id;
    v.el = c;
    // Real link so middle-click opens the village page in a background tab.
    // Left clicks are cancelled in setupPanZoom.
    const a = el('a', { href: VILLAGE_URL + v.id, target: '_blank', rel: 'noopener', tabindex: -1 });
    a.appendChild(c);
    vg.appendChild(a);
  });

  fitView();
  setupPanZoom(svg);
}

function el(tag, attrs) {
  const e = document.createElementNS(SVGNS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  return e;
}

function fitView() {
  const xs = S.villages.map(v => v.x), ys = S.villages.map(v => -v.y);
  const minX = Math.min(...xs) - 8, maxX = Math.max(...xs) + 8;
  const minY = Math.min(...ys) - 8, maxY = Math.max(...ys) + 8;
  setView(minX, minY, maxX - minX, maxY - minY);
  S.fitW = S.view.w;
  setView(S.view.x, S.view.y, S.view.w, S.view.h);
}

function setView(x, y, w, h) {
  const svg = $('map');
  const r = svg.getBoundingClientRect();
  const aspect = r.width / r.height || 1;
  // keep aspect ratio so circles stay circles
  if (w / h > aspect) { const nh = w / aspect; y -= (nh - h) / 2; h = nh; }
  else { const nw = h * aspect; x -= (nw - w) / 2; w = nw; }
  S.view = { x, y, w, h };
  svg.setAttribute('viewBox', `${x} ${y} ${w} ${h}`);
  // Shrink dots (in map units) as you zoom in so they spread apart instead of
  // overlapping: on screen they still grow, but only as zoom^0.4.
  const zs = S.fitW ? Math.min(1, Math.pow(w / S.fitW, DOT_ZOOM_EXP)) : 1;
  $('villages').style.setProperty('--zs', zs);
}
const DOT_ZOOM_EXP = 0.6;

function clientToMap(cx, cy) {
  const r = $('map').getBoundingClientRect();
  return {
    x: S.view.x + (cx - r.left) / r.width * S.view.w,
    y: S.view.y + (cy - r.top) / r.height * S.view.h,
  };
}

function setupPanZoom(svg) {
  let drag = null;
  svg.addEventListener('wheel', e => {
    e.preventDefault();
    const p = clientToMap(e.clientX, e.clientY);
    const f = Math.exp(e.deltaY * 0.0015);
    const w = Math.min(Math.max(S.view.w * f, 10), S.size * 1.6);
    const k = w / S.view.w;
    setView(p.x - (p.x - S.view.x) * k, p.y - (p.y - S.view.y) * k, S.view.w * k, S.view.h * k);
  }, { passive: false });

  // Dots are links: stop left clicks (any modifier) from following them, and
  // stop the browser dragging a link instead of panning the map.
  svg.addEventListener('click', e => { if (e.target.closest('a')) e.preventDefault(); });
  svg.addEventListener('dragstart', e => e.preventDefault());

  svg.addEventListener('pointerdown', e => {
    // Only the left button pans/selects. Capturing other buttons would steal
    // the middle-click from the link.
    if (e.button !== 0) return;
    drag = { sx: e.clientX, sy: e.clientY, vx: S.view.x, vy: S.view.y, moved: false };
    svg.setPointerCapture(e.pointerId);
  });
  svg.addEventListener('pointermove', e => {
    const p = clientToMap(e.clientX, e.clientY);
    $('coordReadout').textContent = `(${Math.round(p.x)}|${Math.round(-p.y)})`;
    if (drag) {
      const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
      if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
      if (drag.moved) {
        svg.classList.add('dragging');
        const r = svg.getBoundingClientRect();
        setView(drag.vx - dx / r.width * S.view.w, drag.vy - dy / r.height * S.view.h, S.view.w, S.view.h);
        hideTip();
        return;
      }
    }
    const t = e.target;
    if (t.classList?.contains('v')) showTip(S.byId.get(+t.dataset.id), e);
    else hideTip();
  });
  svg.addEventListener('pointerup', e => {
    if (e.button !== 0) return;
    svg.classList.remove('dragging');
    const wasDrag = drag?.moved;
    drag = null;
    if (wasDrag) return;
    const t = document.elementFromPoint(e.clientX, e.clientY);
    if (t?.classList?.contains('v')) onVillageClick(+t.dataset.id, e);
  });
  svg.addEventListener('pointerleave', hideTip);
  window.addEventListener('resize', () => setView(S.view.x, S.view.y, S.view.w, S.view.h));
}

function centerOn(v) {
  setView(v.x - S.view.w / 2, -v.y - S.view.h / 2, S.view.w, S.view.h);
}

function onVillageClick(id, e) {
  if (S.tab === 'off') offMapClick(id, e);
  else select(id);
}

function renderMapState() {
  if (S.tab === 'off') return offRenderMap();
  const sel = S.byId.get(S.selectedId);
  const inSet = new Set(S.results.map(r => r.v.id));
  for (const v of S.villages) {
    const c = v.el.classList;
    c.toggle('sel', v.id === S.selectedId);
    c.toggle('hl', v.id === S.highlightId);
    c.toggle('in', inSet.has(v.id));
    c.toggle('dim', !!sel && v !== sel && !inSet.has(v.id));
  }
}

// Draw reach circle(s) around the selected village. Copies at ±size handle wrap-around.
function renderRings() {
  const g = $('rings');
  g.innerHTML = '';
  if (S.tab === 'off') return;
  const sel = S.byId.get(S.selectedId);
  const within = S.timeMode === 'within';
  if (!sel || (within ? S.withinSec == null : S.landMs == null)) return;
  const earliest = S.liveNow ? Date.now() : S.earliestMs;

  // which base speeds matter? (group speed = slowest selected unit, per tribe)
  let speeds;
  if (S.mode === 'targets') {
    const u = groupFor(sel.tribe);
    speeds = u && !NON_SENDER_PLAYERS.has(sel.pid) ? [u.speed] : [];
  } else {
    speeds = [...new Set(Object.keys(TRIBE_KEYS).map(t => groupFor(+t)?.speed).filter(Boolean))];
  }
  speeds.sort((a, b) => a - b);

  let maxSec, minSec;
  if (within) { maxSec = S.withinSec; minSec = null; }
  else {
    maxSec = earliest == null ? null : (S.landMs - earliest) / 1000;
    minSec = S.latestMs == null ? null : (S.landMs - S.latestMs) / 1000;
  }

  for (const sp of speeds) {
    const rOut = maxSec == null ? null : radiusFor(maxSec, sp);
    const rIn = minSec == null ? null : radiusFor(minSec, sp);
    for (const ox of [-S.size, 0, S.size]) for (const oy of [-S.size, 0, S.size]) {
      const cx = sel.x + ox, cy = -(sel.y + oy);
      if (rOut != null && rOut > 0) g.appendChild(el('circle', { cx, cy, r: rOut, class: 'ring outer' }));
      if (rIn != null && rIn > 0) g.appendChild(el('circle', { cx, cy, r: rIn, class: 'ring inner' }));
    }
    if (rOut != null && rOut > 0 && speeds.length > 1) {
      const t = el('text', { x: sel.x + rOut * 0.707 + 1, y: -sel.y - rOut * 0.707, class: 'ringlabel' });
      t.textContent = `speed ${sp}`;
      g.appendChild(t);
    }
  }
}

// ---------- side panel ----------
function renderSelInfo() {
  const v = S.byId.get(S.selectedId);
  if (!v) { $('selInfo').innerHTML = 'Click a village on the map.'; return; }
  const tribe = TRIBE_KEYS[v.tribe] || (v.tribe === 5 ? 'natars' : '?');
  $('selInfo').innerHTML =
    `<b>${esc(v.name)}</b> (${v.x}|${v.y})${v.capital ? ' ★' : ''}<br>` +
    `${esc(v.player)}${v.alliance ? ' [' + esc(v.alliance) + ']' : ''} · ${tribe} · pop ${v.pop}`;
}

function renderTable() {
  const tb = $('results').tBodies[0];
  const sel = S.byId.get(S.selectedId);
  const now = Date.now();
  const within = S.timeMode === 'within';
  $('results').tHead.innerHTML = within
    ? '<tr><th>Village</th><th>Player</th><th>Dist</th><th>Travel</th><th>Spare</th></tr>'
    : '<tr><th>Village</th><th>Player</th><th>Dist</th><th>Travel</th><th>Send at</th><th>In</th></tr>';
  if (!sel) {
    $('summary').innerHTML = '<span class="muted">Select a village to see results.</span>';
    tb.innerHTML = '';
    return;
  }
  if (!S.units.size) {
    $('summary').innerHTML = '<span class="muted">Select at least one unit.</span>';
    tb.innerHTML = '';
    return;
  }
  const players = new Set(S.results.map(r => r.v.pid));
  const when = within
    ? (S.withinSec == null ? '<span class="muted">(invalid time)</span>' : `within ${fmtHMS(S.withinSec)}`)
    : `at ${fmtClock(S.landMs)}`;
  const verb = S.mode === 'attackers'
    ? `villages (${players.size} players) can ${within ? 'reach' : 'land on'} <b>${esc(sel.name)}</b>`
    : `targets reachable from <b>${esc(sel.name)}</b>`;
  $('summary').innerHTML = `<span class="big">${S.results.length}</span> ${verb} ${when}`;

  tb.innerHTML = S.results.map(r => {
    const v = r.v;
    const cells = within
      ? `<td>${fmtDur(S.withinSec - r.t)}</td>`
      : `<td>${fmtClock(r.sendMs)}</td><td>${fmtDur((r.sendMs - now) / 1000)}</td>`;
    const past = !within && r.sendMs < now;
    return `<tr data-id="${v.id}" class="${past ? 'past' : ''}">
      <td class="name" title="${esc(v.name)}">${esc(v.name)}<div class="sub">(${v.x}|${v.y}) ${esc(r.unit.name)}</div></td>
      <td><span style="color:${COLORS[v.rel]}">${esc(v.player)}</span><div class="sub">${esc(v.alliance)}</div></td>
      <td>${r.d.toFixed(1)}</td>
      <td>${fmtDur(r.t)}</td>
      ${cells}
    </tr>`;
  }).join('');
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function buildLegend() {
  $('legend').innerHTML = LEGEND.map(([k, l]) => `<div><i style="background:${COLORS[k]}"></i>${l}</div>`).join('');
}

// ---------- tooltip ----------
function showTip(v, e) {
  if (!v) return;
  const tip = $('tooltip');
  let extra = '';
  const sel = S.byId.get(S.selectedId);
  if (S.tab === 'off') {
    const r = offRoleOf(v.id);
    if (r) extra = `<br><i>${{ att: 'Attacker', real: 'Real target', fake: 'Fake target' }[r]}</i>`;
  } else if (sel && v !== sel) {
    const sender = S.mode === 'attackers' ? v : sel;
    const u = groupFor(sender.tribe);
    const d = dist(sel, v);
    extra = `<br>Distance ${d.toFixed(2)}`;
    if (u && !NON_SENDER_PLAYERS.has(sender.pid)) {
      const t = travelSeconds(d, u.speed);
      extra += `<br>${esc(u.name)}: ${fmtDur(t)}`;
      if (S.timeMode === 'land' && S.landMs != null) extra += ` → send ${fmtClock(S.landMs - t * 1000)}`;
    }
  }
  tip.innerHTML = `<b>${esc(v.name)}</b> (${v.x}|${v.y})${v.capital ? ' ★' : ''}<br>` +
    `${esc(v.player)}${v.alliance ? ' [' + esc(v.alliance) + ']' : ''} · pop ${v.pop}${extra}`;
  const r = $('mapPane').getBoundingClientRect();
  tip.style.left = (e.clientX - r.left + 14) + 'px';
  tip.style.top = (e.clientY - r.top + 14) + 'px';
  tip.hidden = false;
}
function hideTip() { $('tooltip').hidden = true; }

// ---------- UI bindings ----------
function select(id) {
  S.selectedId = id;
  S.highlightId = null;
  recompute();
}

function bindUI() {
  $('modeSeg').addEventListener('click', e => {
    const m = e.target.dataset?.mode;
    if (!m) return;
    S.mode = m;
    [...$('modeSeg').children].forEach(b => b.classList.toggle('on', b.dataset.mode === m));
    recompute();
  });
  $('unitList').addEventListener('change', e => {
    const i = +e.target.value;
    if (e.target.checked) S.units.add(i); else S.units.delete(i);
    syncUnitSelect();
    recompute();
  });
  $('unitList').addEventListener('click', e => {
    const act = e.target.dataset?.act;
    if (!act) return;
    e.preventDefault();
    if (act === 'tribe') {
      const ids = S.speeds.tribes[e.target.dataset.tribe].map(u => u.id);
      const allOn = ids.every(id => S.units.has(id));
      ids.forEach(id => allOn ? S.units.delete(id) : S.units.add(id));
    } else {
      const all = Object.values(TRIBE_KEYS).flatMap(k => S.speeds.tribes[k]);
      S.units = new Set(act === 'all' ? all.map(u => u.id)
        : act === 'off' || act === 'deff' ? all.filter(u => u.type === act).map(u => u.id) : []);
    }
    syncUnitSelect();
    recompute();
  });
  // close the unit dropdown when clicking elsewhere
  document.addEventListener('click', e => {
    if (!$('unitDrop').contains(e.target)) $('unitDrop').open = false;
  });

  $('timeSeg').addEventListener('click', e => {
    const tm = e.target.dataset?.tm;
    if (!tm) return;
    S.timeMode = tm;
    syncTimeMode();
    recompute();
  });
  $('within').addEventListener('input', e => {
    S.withinSec = parseHMS(e.target.value);
    e.target.style.borderColor = S.withinSec == null ? 'var(--bad)' : '';
    recompute();
  });
  $('within').addEventListener('change', e => {
    if (S.withinSec != null) e.target.value = fmtHMS(S.withinSec);
  });
  $('serverSpeed').addEventListener('input', e => { S.serverSpeed = Math.max(1, +e.target.value || 1); recompute(); });
  $('ts').addEventListener('input', e => { S.ts = Math.max(0, +e.target.value || 0); recompute(); });
  $('filter').addEventListener('change', e => { S.filter = e.target.value; recompute(); });

  bindTimeInput($('land'), ms => { S.landMs = ms; recompute(); });
  document.querySelectorAll('#landBlock .quick button').forEach(b => b.addEventListener('click', () => {
    S.landMs = (S.landMs ?? Date.now()) + (+b.dataset.add) * 1000;
    $('land').value = toServerInput(S.landMs);
    recompute();
  }));
  $('liveNow').addEventListener('change', e => {
    S.liveNow = e.target.checked;
    $('earliest').disabled = S.liveNow;
    if (!S.liveNow) S.earliestMs = fromServerInput($('earliest').value);
    recompute();
  });
  bindTimeInput($('earliest'), ms => { S.earliestMs = ms; recompute(); });
  bindTimeInput($('latest'), ms => { S.latestMs = ms; recompute(); }, true);
  $('clearLatest').addEventListener('click', () => { $('latest').value = ''; $('latest').classList.remove('invalid'); S.latestMs = null; recompute(); });

  $('results').tBodies[0].addEventListener('click', e => {
    const tr = e.target.closest('tr');
    if (!tr) return;
    const v = S.byId.get(+tr.dataset.id);
    S.highlightId = v.id;
    renderMapState();
    centerOn(v);
  });

  // search
  const box = $('search'), out = $('searchResults');
  box.addEventListener('input', () => {
    out.innerHTML = searchVillages(box.value).map(v =>
      `<div data-id="${v.id}">${esc(v.name)} <span class="muted">(${v.x}|${v.y}) ${esc(v.player)}</span></div>`).join('');
  });
  out.addEventListener('click', e => {
    const d = e.target.closest('div[data-id]');
    if (!d) return;
    const v = S.byId.get(+d.dataset.id);
    select(v.id);
    centerOn(v);
    out.innerHTML = '';
    box.value = '';
  });
}

// Search by name, player, exact alliance tag, or coordinates "x|y"
function searchVillages(q) {
  q = String(q).trim().toLowerCase();
  if (!q) return [];
  const m = q.match(/^\(?\s*(-?\d+)\s*[|,; ]\s*(-?\d+)\s*\)?$/);
  const hits = m
    ? S.villages.filter(v => v.x === +m[1] && v.y === +m[2])
    : S.villages.filter(v =>
      v.name.toLowerCase().includes(q) || v.player.toLowerCase().includes(q) || v.alliance.toLowerCase() === q);
  return hits.slice(0, 30);
}

function syncTimeMode() {
  [...$('timeSeg').children].forEach(b => b.classList.toggle('on', b.dataset.tm === S.timeMode));
  $('landBlock').hidden = S.timeMode !== 'land';
  $('withinBlock').hidden = S.timeMode !== 'within';
}

// ---------- URL hash (shareable plan) ----------
function saveHash() {
  const p = new URLSearchParams();
  if (S.selectedId != null) p.set('v', S.selectedId);
  p.set('m', S.mode);
  p.set('ui', [...S.units].sort((a, b) => a - b).join(','));
  p.set('tm', S.timeMode);
  if (S.withinSec != null) p.set('w', S.withinSec);
  if (S.landMs != null) p.set('t', Math.round(S.landMs / 1000));
  if (S.ts) p.set('ts', S.ts);
  if (S.filter !== 'all') p.set('f', S.filter);
  history.replaceState(null, '', '#' + p.toString());
}
function restoreFromHash() {
  const p = new URLSearchParams(location.hash.slice(1));
  if (p.has('v') && S.byId.has(+p.get('v'))) S.selectedId = +p.get('v');
  if (p.has('m')) S.mode = p.get('m') === 'targets' ? 'targets' : 'attackers';
  if (p.has('ui')) {
    const valid = new Set(allUnitIds());
    S.units = new Set(p.get('ui').split(',').filter(s => s !== '').map(Number).filter(n => valid.has(n)));
  }
  if (p.has('tm')) S.timeMode = p.get('tm') === 'within' ? 'within' : 'land';
  if (p.has('w') && !isNaN(+p.get('w'))) S.withinSec = +p.get('w');
  if (p.has('t')) S.landMs = +p.get('t') * 1000;
  if (p.has('ts')) S.ts = +p.get('ts');
  if (p.has('f')) S.filter = p.get('f');
  syncUnitSelect();
  syncTimeMode();
  $('within').value = fmtHMS(S.withinSec);
  $('land').value = toServerInput(S.landMs);
  $('ts').value = S.ts;
  $('filter').value = S.filter;
  [...$('modeSeg').children].forEach(b => b.classList.toggle('on', b.dataset.mode === S.mode));
  const v = S.byId.get(S.selectedId);
  if (v) centerOn(v);
}

loadAll();
