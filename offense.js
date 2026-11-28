'use strict';
// ---------- Offense coordination tab ----------
// Uses globals from app.js: S, $, el, esc, dist, travelSeconds, fmtDur, pad, toLocalInput,
// fromLocalInput, searchVillages, centerOn, setView, hideTip, recompute, TRIBE_KEYS, NON_SENDER_PLAYERS.

const OFF_KEY = 'travianOffPlan.v1';       // working copy (autosaved)
const PLANS_KEY = 'travianOffPlans.v1';    // named saved plans
const TYPE_LABEL = { real: 'REAL', support: 'SUPPORT', fake: 'FAKE' };
const ROLE_LABEL = { att: 'Attacker', real: 'Real target', fake: 'Fake target' };

S.tab = 'reach';
S.off = {
  landMs: null,
  supportOffset: 1,       // seconds support (catapult-only) villages land after T
  role: 'att',            // what Ctrl+click adds to
  attackers: [],          // { id, realUnit, fakeUnit, ts, support }
  real: [],               // real target village ids
  fake: [],               // fake target village ids
  assign: new Set(),      // "attackerId-targetId"
  pickId: null,           // village shown in the inspect box
  name: null,             // name of the saved plan this working copy belongs to
  savedSnap: null,        // serialized plan at last save/load, to detect unsaved changes
  defTarget: 'all',       // defense check: real target id or 'all'
  defFilter: 'alliance',  // 'alliance' | 'player' | 'all'
  defMap: true,           // highlight possible defenders on the map
  defExcluded: new Set(), // deff unit ids hidden from the defense check (view preference)
  defPopOn: false,        // only count defending villages with population > defPopMin
  defPopMin: 200,
};

const aKey = (a, t) => a + '-' + t;

function lsGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
function lsSet(k, v) { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } }

// ----- units -----
function tribeUnits(v) { const k = TRIBE_KEYS[v?.tribe]; return k ? S.speeds.tribes[k] : []; }
function canSend(v) { return !!TRIBE_KEYS[v.tribe] && !NON_SENDER_PLAYERS.has(v.pid); }
function defaultUnit(v) { const u = tribeUnits(v); return (u[7] || u[0])?.id; } // slot 8 = catapult
function unitById(id) {
  for (const k of Object.values(TRIBE_KEYS)) {
    const u = S.speeds.tribes[k].find(x => x.id === id);
    if (u) return u;
  }
  return null;
}

function fmtFull(ms) {
  const d = new Date(ms);
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

// ----- roles -----
function offRoleOf(id) {
  const O = S.off;
  if (O.attackers.some(a => a.id === id)) return 'att';
  if (O.real.includes(id)) return 'real';
  if (O.fake.includes(id)) return 'fake';
  return null;
}

function offToggle(id, role) {
  offSetRole(id, offRoleOf(id) === role ? null : role);
}

// Put a village into a role (or remove it with role = null). A village has at most one role.
function offSetRole(id, role) {
  const O = S.off, v = S.byId.get(id);
  if (!v || offRoleOf(id) === role) return;
  if (role === 'att' && !canSend(v)) { flash(`${v.name} cannot send troops.`); return; }

  O.attackers = O.attackers.filter(a => a.id !== id);
  O.real = O.real.filter(t => t !== id);
  O.fake = O.fake.filter(t => t !== id);
  for (const k of [...O.assign]) {
    const [a, t] = k.split('-').map(Number);
    if (a === id || t === id) O.assign.delete(k);
  }

  if (role === 'att') {
    const a = { id, realUnit: defaultUnit(v), fakeUnit: defaultUnit(v), ts: 0, support: false };
    O.attackers.push(a);
    O.fake.forEach(t => O.assign.add(aKey(id, t)));
    const t = pickReal(a, t => realLoad(t, a.support));
    if (t != null) O.assign.add(aKey(id, t));
  } else if (role === 'real') {
    O.real.push(id);
    // attackers without a real target yet go here
    O.attackers.forEach(a => {
      if (!O.real.some(t => O.assign.has(aKey(a.id, t)))) O.assign.add(aKey(a.id, id));
    });
  } else if (role === 'fake') {
    O.fake.push(id);
    O.attackers.forEach(a => O.assign.add(aKey(a.id, id)));
  }
  offChanged();
}

// ----- timing -----
function pairInfo(a, tId, isFake) {
  const O = S.off, v = S.byId.get(a.id), tv = S.byId.get(tId);
  const type = isFake ? 'fake' : (a.support ? 'support' : 'real');
  const unit = unitById(isFake ? a.fakeUnit : a.realUnit) || tribeUnits(v)[0];
  const d = dist(v, tv);
  const travel = travelSeconds(d, unit.speed, a.ts);
  const land = O.landMs + (type === 'support' ? O.supportOffset * 1000 : 0);
  return { a, v, tv, type, unit, d, travel, land, send: land - travel * 1000 };
}

function offSends() {
  const O = S.off, out = [];
  if (O.landMs == null) return out;
  for (const a of O.attackers) {
    for (const t of O.real) if (O.assign.has(aKey(a.id, t))) out.push(pairInfo(a, t, false));
    for (const t of O.fake) if (O.assign.has(aKey(a.id, t))) out.push(pairInfo(a, t, true));
  }
  return out.sort((x, y) => x.send - y.send);
}

// ----- assignment -----
function realLoad(t, support) {
  return S.off.attackers.filter(x => x.support === support && S.off.assign.has(aKey(x.id, t))).length;
}

// Real target for attacker `a`: prefer targets still reachable in time, then lowest load, then closest.
function pickReal(a, load) {
  const O = S.off, v = S.byId.get(a.id), now = Date.now();
  if (!O.real.length || O.landMs == null) return null;
  const ok = O.real.filter(t => pairInfo(a, t, false).send >= now);
  const cand = ok.length ? ok : O.real;
  return cand.slice().sort((x, y) =>
    load(x) - load(y) || dist(v, S.byId.get(x)) - dist(v, S.byId.get(y)))[0];
}

function offAutoAssign() {
  const O = S.off, now = Date.now();
  O.assign.clear();
  // hammers and supports are balanced separately, so each real target gets some of both
  for (const support of [false, true]) {
    const counts = new Map(O.real.map(t => [t, 0]));
    O.attackers.filter(a => a.support === support)
      .map(a => ({ a, n: O.real.filter(t => pairInfo(a, t, false).send >= now).length }))
      .sort((x, y) => x.n - y.n)                       // least flexible first
      .forEach(({ a }) => {
        const t = pickReal(a, t => counts.get(t));
        if (t != null) { O.assign.add(aKey(a.id, t)); counts.set(t, counts.get(t) + 1); }
      });
  }
  O.attackers.forEach(a => O.fake.forEach(t => O.assign.add(aKey(a.id, t))));
  offChanged();
}

// ----- rendering -----
function offChanged(lists = true) {
  if (lists) offRenderLists();
  offRenderMatrix();
  offRenderOutput();
  offRenderPick();
  offRenderDefense();
  offRenderMap();
  offSave();
  offRenderPlans();
}

function offRenderLists() {
  const O = S.off;
  const tb = $('offAtt').tBodies[0];
  tb.innerHTML = O.attackers.map(a => {
    const v = S.byId.get(a.id);
    const opts = sel => tribeUnits(v).map(u =>
      `<option value="${u.id}"${u.id === sel ? ' selected' : ''}>${esc(u.name)} (${u.speed})</option>`).join('');
    return `<tr data-id="${a.id}">
      <td class="name" title="${esc(v.name)} — ${esc(v.player)}">${esc(v.name)}<div class="sub">(${v.x}|${v.y}) ${esc(v.player)}</div></td>
      <td><select data-f="realUnit">${opts(a.realUnit)}</select></td>
      <td><select data-f="fakeUnit">${opts(a.fakeUnit)}</select></td>
      <td><input data-f="ts" type="number" min="0" max="20" step="1" value="${a.ts}"></td>
      <td class="c"><input data-f="support" type="checkbox"${a.support ? ' checked' : ''}></td>
      <td><button class="x" data-rm="${a.id}" title="Remove">×</button></td>
    </tr>`;
  }).join('') || '<tr><td colspan="6" class="muted">None yet. Ctrl+click villages on the map.</td></tr>';
  $('offAttCount').textContent = O.attackers.length ? `(${O.attackers.length})` : '';

  const chips = (ids, kind) => ids.map((t, i) => {
    const v = S.byId.get(t);
    return `<span class="chip ${kind}" data-id="${t}"><b>${kind === 'real' ? 'R' : 'F'}${i + 1}</b> ${esc(v.name)}
      <span class="muted">(${v.x}|${v.y}) ${esc(v.player)}</span><button class="x" data-rm="${t}" title="Remove">×</button></span>`;
  }).join('') || '<span class="muted">None</span>';
  $('offReal').innerHTML = chips(O.real, 'real');
  $('offFake').innerHTML = chips(O.fake, 'fake');

  if (O.defTarget !== 'all' && !O.real.includes(+O.defTarget)) O.defTarget = 'all';
  $('defTarget').innerHTML = '<option value="all">All real targets</option>' + O.real.map((t, i) => {
    const v = S.byId.get(t);
    return `<option value="${t}">R${i + 1} ${esc(v.name)} (${v.x}|${v.y})</option>`;
  }).join('');
  $('defTarget').value = String(O.defTarget);
}

function offRenderMatrix() {
  const O = S.off, m = $('offMatrix'), now = Date.now();
  const cols = [
    ...O.real.map((t, i) => ({ t, fake: false, label: 'R' + (i + 1) })),
    ...O.fake.map((t, i) => ({ t, fake: true, label: 'F' + (i + 1) })),
  ];
  if (!O.attackers.length || !cols.length || O.landMs == null) {
    m.innerHTML = '<tbody><tr><td class="muted">Add attackers and targets to assign attacks.</td></tr></tbody>';
    return;
  }
  let h = '<thead><tr><th></th>' + cols.map(c => {
    const v = S.byId.get(c.t);
    return `<th class="${c.fake ? 'fake' : 'real'}" data-col="${c.t}" title="${esc(v.name)} (${v.x}|${v.y}). Click to toggle column">${c.label}</th>`;
  }).join('') + '</tr></thead><tbody>';
  for (const a of O.attackers) {
    const v = S.byId.get(a.id);
    h += `<tr><td class="name" title="${esc(v.name)}">${esc(v.name)}${a.support ? ' <span class="badge support">S</span>' : ''}</td>`;
    for (const c of cols) {
      const p = pairInfo(a, c.t, c.fake), on = O.assign.has(aKey(a.id, c.t)), late = p.send < now;
      h += `<td class="c${late ? ' late' : ''}" title="${esc(p.unit.name)}: travel ${fmtDur(p.travel)}, send ${fmtFull(p.send)}${late ? ' (too late)' : ''}">` +
        `<input type="checkbox" data-a="${a.id}" data-t="${c.t}"${on ? ' checked' : ''}></td>`;
    }
    h += '</tr>';
  }
  m.innerHTML = h + '</tbody>';
}

function offRenderOutput() {
  const O = S.off, sends = offSends(), now = Date.now();
  const n = t => sends.filter(s => s.type === t).length;
  const late = sends.filter(s => s.send < now).length;
  $('offSummary').innerHTML = sends.length
    ? `<span class="big">${sends.length}</span> sends · ${n('real')} real · ${n('support')} support · ${n('fake')} fake` +
      (late ? ` · <span class="bad">${late} too late</span>` : '') +
      `<br><span class="muted">Land ${fmtFull(O.landMs)}${n('support') ? `, supports +${O.supportOffset}s` : ''}</span>`
    : '<span class="muted">No sends yet.</span>';
  $('offOut').tBodies[0].innerHTML = sends.map(s => `<tr class="${s.send < now ? 'late' : ''}" data-id="${s.v.id}">
      <td>${fmtFull(s.send)}</td>
      <td>${fmtDur((s.send - now) / 1000)}</td>
      <td class="name" title="${esc(s.v.name)}">${esc(s.v.name)}<div class="sub">${esc(s.v.player)}</div></td>
      <td class="name" title="${esc(s.tv.name)}">${esc(s.tv.name)}<div class="sub">(${s.tv.x}|${s.tv.y}) ${esc(s.tv.player)}</div></td>
      <td><span class="badge ${s.type}">${TYPE_LABEL[s.type]}</span></td>
      <td>${esc(s.unit.name)}<div class="sub">${fmtDur(s.travel)}${s.a.ts ? ' · TS' + s.a.ts : ''}</div></td>
    </tr>`).join('');
}

function offRenderPick() {
  const v = S.byId.get(S.off.pickId), box = $('offPick');
  if (!v) {
    box.innerHTML = '<span class="muted">Click a village to inspect it. Ctrl+click adds it to the role selected above.</span>';
    return;
  }
  const r = offRoleOf(v.id);
  const btn = (role, label) => `<button data-role="${role}" class="small${r === role ? ' on' : ''}">${label}</button>`;
  box.innerHTML = `<b>${esc(v.name)}</b> (${v.x}|${v.y}) · ${esc(v.player)}${v.alliance ? ' [' + esc(v.alliance) + ']' : ''} · pop ${v.pop}
    <div class="pickbtns">${btn('att', 'Attacker')}${btn('real', 'Real target')}${btn('fake', 'Fake target')}${r ? '<button data-role="" class="small">Remove</button>' : ''}</div>`;
}

function wrapDelta(d) {
  const N = S.size;
  d = ((d % N) + N) % N;
  return d > N / 2 ? d - N : d;
}

function offRenderMap() {
  const O = S.off;
  $('rings').innerHTML = '';
  const realS = new Set(O.real), fakeS = new Set(O.fake), attS = new Set(O.attackers.map(a => a.id));
  const defS = new Set();
  if (O.defMap) for (const t of defTargets()) for (const r of defFor(t)) defS.add(r.v.id);
  for (const v of S.villages) {
    const c = v.el.classList;
    c.remove('in', 'dim', 'hl');
    c.toggle('sel', v.id === O.pickId);
    c.toggle('o-att', attS.has(v.id));
    c.toggle('o-real', realS.has(v.id));
    c.toggle('o-fake', fakeS.has(v.id));
    c.toggle('o-def', defS.has(v.id));
  }
  const g = $('offLayer');
  g.innerHTML = '';
  for (const s of offSends()) {
    const dx = wrapDelta(s.tv.x - s.v.x), dy = wrapDelta(s.tv.y - s.v.y);
    g.appendChild(el('line', { x1: s.v.x, y1: -s.v.y, x2: s.v.x + dx, y2: -(s.v.y + dy), class: 'oline ' + s.type }));
  }
}

function offClearMap() {
  $('offLayer').innerHTML = '';
  for (const v of S.villages) v.el.classList.remove('o-att', 'o-real', 'o-fake', 'o-def');
}

function offTick() {
  offRenderOutput(); // countdowns
  offTick.n = (offTick.n || 0) + 1;
  if (offTick.n % 10 === 0) { offRenderDefense(); offRenderMap(); } // defenders drop out as time passes
}

// ----- defense check -----
function defTargets() {
  const O = S.off;
  return O.defTarget === 'all' ? O.real : O.real.filter(t => t === +O.defTarget);
}

// Time window in which the defender can react for target `tId`:
//   from  = when the first attack on that target is sent (the defender only sees it then), but never before now
//   until = when the first attack on that target lands
// Without any planned attack on the target it falls back to now .. T.
function defWindow(tId) {
  const O = S.off, now = Date.now();
  const sends = offSends().filter(s => s.tv.id === tId);
  if (!sends.length) return { from: now, until: O.landMs, firstSend: null, firstLand: null, attacks: 0 };
  const firstSend = Math.min(...sends.map(s => s.send));
  const firstLand = Math.min(...sends.map(s => s.land));
  return { from: Math.max(now, firstSend), until: firstLand, firstSend, firstLand, attacks: sends.length };
}

// Villages that can get at least one defensive unit to target `tId` within its defWindow:
// sent no earlier than the first attack on it is sent, arriving before the first attack lands.
// Tournament Square is not known for defenders, so it is ignored (level 0).
function defFor(tId, win = defWindow(tId)) {
  const O = S.off, tv = S.byId.get(tId);
  if (!tv || win.until == null) return [];
  const avail = (win.until - win.from) / 1000;
  if (avail <= 0) return [];
  const out = [];
  for (const v of S.villages) {
    if (v === tv || !canSend(v)) continue;
    if (O.defPopOn && !(v.pop > O.defPopMin)) continue;
    if (O.defFilter === 'player' && v.pid !== tv.pid) continue;
    if (O.defFilter === 'alliance' && (tv.aid ? v.aid !== tv.aid : v.pid !== tv.pid)) continue;
    const d = dist(v, tv);
    const units = tribeUnits(v).filter(u => u.type === 'deff' && !O.defExcluded.has(u.id))
      .map(u => ({ u, t: travelSeconds(d, u.speed, 0) }))
      .filter(x => x.t <= avail)
      .sort((a, b) => a.t - b.t);
    if (units.length) out.push({ v, d, units });
  }
  return out.sort((a, b) => a.d - b.d);
}

function buildDefUnitList() {
  let html = '<div class="acts"><button data-act="all">All</button><button data-act="none">None</button></div>';
  for (const k of Object.values(TRIBE_KEYS)) {
    html += `<div class="tribe"><span>${k[0].toUpperCase() + k.slice(1)}</span></div>`;
    for (const u of S.speeds.tribes[k].filter(x => x.type === 'deff')) {
      html += `<label><input type="checkbox" value="${u.id}"> ${esc(u.name)} <span class="muted">${u.speed}</span></label>`;
    }
  }
  $('defUnitList').innerHTML = html;
  syncDefUnitList();
}

function syncDefUnitList() {
  const ex = S.off.defExcluded;
  $('defUnitList').querySelectorAll('input').forEach(cb => { cb.checked = !ex.has(+cb.value); });
  const deff = Object.values(TRIBE_KEYS).flatMap(k => S.speeds.tribes[k].filter(u => u.type === 'deff'));
  const hidden = deff.filter(u => ex.has(u.id));
  $('defUnitSummary').textContent = !hidden.length ? 'All defensive units'
    : hidden.length === deff.length ? 'No units selected'
    : 'All except ' + hidden.map(u => u.name).join(', ');
  $('defUnitSummary').title = $('defUnitSummary').textContent;
  lsSet('defExcluded', JSON.stringify([...ex]));
}

function offRenderDefense() {
  const O = S.off, tb = $('defOut').tBodies[0];
  if (!O.real.length) {
    $('defSummary').innerHTML = '<span class="muted">Add real targets to check their possible defense.</span>';
    tb.innerHTML = '';
    return;
  }
  let rows = '', total = 0;
  const summary = [];
  for (const t of defTargets()) {
    const tv = S.byId.get(t), win = defWindow(t), list = defFor(t, win);
    const players = new Set(list.map(r => r.v.pid)).size;
    total += list.length;
    const scope = O.defFilter === 'all' ? 'all players'
      : O.defFilter === 'player' || !tv.aid ? esc(tv.player) : '[' + esc(tv.alliance) + ']';
    summary.push(`<b>${esc(tv.name)}</b>: ${list.length} villages, ${players} players`);
    rows += `<tr class="grp"><td colspan="4">${esc(tv.name)} (${tv.x}|${tv.y}) · ${esc(tv.player)}${tv.alliance ? ' [' + esc(tv.alliance) + ']' : ''}
      <span class="muted">· ${list.length} possible defending villages from ${scope}${O.defPopOn ? ` with pop > ${O.defPopMin}` : ""}</span>
      <div class="sub">${win.attacks
        ? `First attack sent ${fmtFull(win.firstSend)}${win.firstSend < Date.now() ? ' (already out, counting from now)' : ''}, ` +
          `first lands ${fmtFull(win.firstLand)}. Defense must leave after ${fmtFull(win.from)} and arrive before it lands ` +
          `(${fmtDur((win.until - win.from) / 1000)} to react).`
        : '<span class="bad">No attacks assigned to this target yet</span>, so counting from now until T.'}</div></td></tr>`;
    rows += list.map(r => `<tr data-id="${r.v.id}">
      <td class="name" title="${esc(r.v.name)}">${esc(r.v.name)}<div class="sub">(${r.v.x}|${r.v.y})</div></td>
      <td><span style="color:${COLORS[r.v.rel]}">${esc(r.v.player)}</span><div class="sub">${esc(r.v.alliance)}</div></td>
      <td>${r.d.toFixed(1)}</td>
      <td class="units">${r.units.map(x =>
        `<span class="du">${esc(x.u.name)} <b>${fmtDur(x.t)}</b> <span class="muted">by ${fmtFull(win.until - x.t * 1000)}</span></span>`).join('')}</td>
    </tr>`).join('');
  }
  $('defSummary').innerHTML = `<span class="big">${total}</span> possible defending villages · ` +
    `<span class="muted">sent after the first attack on the target is sent, arriving before it lands</span>` +
    (summary.length > 1 ? '<br>' + summary.join(' · ') : '');
  tb.innerHTML = rows;
}

// ----- export -----
function offText() {
  const O = S.off, sends = offSends();
  const lines = [`Attack plan. Land ${fmtFull(O.landMs)}` +
    (sends.some(s => s.type === 'support') ? ` (support +${O.supportOffset}s)` : '')];
  const byPlayer = new Map();
  for (const s of sends) {
    if (!byPlayer.has(s.v.player)) byPlayer.set(s.v.player, new Map());
    const pv = byPlayer.get(s.v.player);
    if (!pv.has(s.v.id)) pv.set(s.v.id, []);
    pv.get(s.v.id).push(s);
  }
  for (const [player, vills] of byPlayer) {
    lines.push('', `== ${player} ==`);
    for (const list of vills.values()) {
      const v = list[0].v;
      lines.push(`${v.name} (${v.x}|${v.y})`);
      for (const s of list) {
        lines.push(`  send ${fmtFull(s.send)}  ${TYPE_LABEL[s.type].padEnd(7)} -> ${s.tv.name} (${s.tv.x}|${s.tv.y})` +
          `  [${s.unit.name}${s.a.ts ? ', TS' + s.a.ts : ''}]  travel ${fmtDur(s.travel)}  lands ${fmtFull(s.land)}`);
      }
    }
  }
  return lines.join('\n');
}

function offCsv() {
  const local = ms => toLocalInput(ms).replace('T', ' ');
  const cell = c => {
    c = String(c);
    if (/^[=+\-@]/.test(c) && isNaN(+c)) c = "'" + c;       // avoid spreadsheet formula injection
    return /[",\n]/.test(c) ? '"' + c.replace(/"/g, '""') + '"' : c;
  };
  const rows = [['player', 'village', 'x', 'y', 'type', 'target', 'target_player', 'tx', 'ty',
    'unit', 'tournament_square', 'distance', 'travel', 'send', 'land']];
  for (const s of offSends()) {
    rows.push([s.v.player, s.v.name, s.v.x, s.v.y, s.type, s.tv.name, s.tv.player, s.tv.x, s.tv.y,
      s.unit.name, s.a.ts, s.d.toFixed(2), fmtDur(s.travel), local(s.send), local(s.land)]);
  }
  const blob = new Blob([rows.map(r => r.map(cell).join(',')).join('\n')], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'attack_plan.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function copyText(txt) {
  try {
    await navigator.clipboard.writeText(txt);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = txt;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  flash('Plan copied to clipboard');
}

function flash(msg, ms = 2200) {
  let t = $('toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.appendChild(t); }
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(flash._t);
  flash._t = setTimeout(() => t.classList.remove('show'), ms);
}

// ----- persistence -----
function offSerialize() {
  const O = S.off;
  return {
    landMs: O.landMs, supportOffset: O.supportOffset,
    attackers: O.attackers, real: O.real, fake: O.fake, assign: [...O.assign].sort(),
    defFilter: O.defFilter,
  };
}

// Load a plan object into the working copy. Villages that are no longer on the map are dropped.
// Returns the number of dropped villages.
function offApply(o) {
  const O = S.off, ok = id => S.byId.has(id);
  let dropped = 0;
  if (typeof o.landMs === 'number') O.landMs = o.landMs;
  if (typeof o.supportOffset === 'number') O.supportOffset = o.supportOffset;
  if (['alliance', 'player', 'all'].includes(o.defFilter)) O.defFilter = o.defFilter;
  const att = (o.attackers || []).filter(a => ok(a.id) && canSend(S.byId.get(a.id)));
  dropped += (o.attackers || []).length - att.length;
  O.attackers = att.map(a => {
    const v = S.byId.get(a.id), ids = new Set(tribeUnits(v).map(u => u.id));
    return {
      id: a.id,
      realUnit: ids.has(a.realUnit) ? a.realUnit : defaultUnit(v),
      fakeUnit: ids.has(a.fakeUnit) ? a.fakeUnit : defaultUnit(v),
      ts: Math.max(0, Math.min(20, +a.ts || 0)),
      support: !!a.support,
    };
  });
  O.real = (o.real || []).filter(ok);
  O.fake = (o.fake || []).filter(ok);
  dropped += (o.real || []).length - O.real.length + (o.fake || []).length - O.fake.length;
  O.assign = new Set((o.assign || []).filter(k => typeof k === 'string'));
  O.defTarget = 'all';
  O.pickId = null;
  return dropped;
}

// working copy (survives reloads)
function offSave() {
  lsSet(OFF_KEY, JSON.stringify({ ...offSerialize(), role: S.off.role, name: S.off.name, savedSnap: S.off.savedSnap }));
}

function offLoad() {
  try {
    const o = JSON.parse(lsGet(OFF_KEY) || 'null');
    if (!o) return;
    offApply(o);
    if (ROLE_LABEL[o.role]) S.off.role = o.role;
    S.off.name = typeof o.name === 'string' ? o.name : null;
    S.off.savedSnap = typeof o.savedSnap === 'string' ? o.savedSnap : null;
  } catch (e) {
    console.warn('Could not load working plan', e);
  }
}

// named plans
function plansGet() {
  try { return JSON.parse(lsGet(PLANS_KEY) || '{}') || {}; } catch { return {}; }
}
function plansSet(p) { lsSet(PLANS_KEY, JSON.stringify(p)); }

function offIsDirty() {
  const O = S.off;
  if (!O.name) return O.attackers.length + O.real.length + O.fake.length > 0;
  return JSON.stringify(offSerialize()) !== O.savedSnap;
}

function offRenderPlans() {
  const O = S.off, plans = plansGet();
  const names = Object.keys(plans).sort((a, b) => (plans[b].savedAt || 0) - (plans[a].savedAt || 0));
  const sel = $('offPlans'), keep = sel.value;
  sel.innerHTML = names.length
    ? names.map(n => `<option value="${esc(n)}">${esc(n)} · land ${plans[n].landMs ? fmtFull(plans[n].landMs) : '?'}</option>`).join('')
    : '<option value="">No saved plans</option>';
  sel.value = names.includes(keep) ? keep : (O.name && names.includes(O.name) ? O.name : (names[0] || ''));
  $('offPlanName').innerHTML = O.name
    ? `: <b>${esc(O.name)}</b>${offIsDirty() ? ' <span class="bad">(unsaved changes)</span>' : ' <span class="muted">(saved)</span>'}`
    : (offIsDirty() ? ' <span class="bad">(unsaved)</span>' : '');
}

function offSyncInputs() {
  $('offLand').value = toLocalInput(S.off.landMs);
  $('offSupOff').value = S.off.supportOffset;
  $('defFilter').value = S.off.defFilter;
  syncRoleSeg();
}

function offPlanSave(asNew) {
  const O = S.off, plans = plansGet();
  let name = O.name;
  if (asNew || !name) {
    const suggestion = O.name ? O.name + ' (copy)' : `Op ${fmtFull(O.landMs)}`;
    name = prompt('Plan name:', suggestion);
    if (!name || !(name = name.trim())) return;
    if (plans[name] && !confirm(`A plan named "${name}" already exists. Overwrite it?`)) return;
  }
  plans[name] = { ...offSerialize(), savedAt: Date.now() };
  plansSet(plans);
  O.name = name;
  O.savedSnap = JSON.stringify(offSerialize());
  offSave();
  offRenderPlans();
  $('offPlans').value = name;
  if ($('offPlanDisk').checked) offPlanSaveToDisk(name);
  else flash(`Saved "${name}"`);
}

function offPlanLoad(name) {
  const plans = plansGet(), p = plans[name];
  if (!p) return;
  if (offIsDirty() && !confirm('The current plan has unsaved changes. Load anyway?')) return;
  const dropped = offApply(p);
  S.off.name = name;
  S.off.savedSnap = JSON.stringify(offSerialize());
  offSyncInputs();
  offChanged();
  flash(`Loaded "${name}"` + (dropped ? `, ${dropped} villages no longer on the map` : ''));
}

function offPlanFileData() {
  const O = S.off;
  return { format: 'travian-off-plan', version: 1, name: O.name || 'plan', exportedAt: Date.now(), ...offSerialize() };
}

// Write the plan to ./plans/<name>.json through server.py (no download dialog).
async function offPlanSaveToDisk(name) {
  try {
    const r = await fetch('api/plans/' + encodeURIComponent(name), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(offPlanFileData()),
    });
    const res = await r.json().catch(() => ({}));
    if (!r.ok || !res.ok) throw new Error(res.error || `HTTP ${r.status}`);
    flash(`Saved "${name}" and wrote ${res.file}`);
  } catch (e) {
    console.warn(e);
    flash(`Saved "${name}" in the browser, but could not write to ./plans. Start the page with: python3 server.py`, 6000);
  }
}

function offPlanExport() {
  const O = S.off;
  const data = offPlanFileData();
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = (O.name || 'attack_plan').replace(/[^\w.-]+/g, '_') + '.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function offPlanImport(file) {
  try {
    const o = JSON.parse(await file.text());
    if (o.format !== 'travian-off-plan') throw new Error('not a plan file');
    if (offIsDirty() && !confirm('The current plan has unsaved changes. Import anyway?')) return;
    const dropped = offApply(o);
    S.off.name = null;                 // imported plans are unsaved until you save them
    S.off.savedSnap = null;
    offSyncInputs();
    offChanged();
    flash(`Imported "${o.name || file.name}". Click Save to keep it` + (dropped ? ` (${dropped} villages not on this map)` : ''));
  } catch (e) {
    alert('Could not import plan: ' + e.message);
  }
}

// ----- tabs & bindings -----
function setTab(t) {
  S.tab = t;
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
  $('tabReach').hidden = t !== 'reach';
  $('tabOff').hidden = t !== 'off';
  $('side').classList.toggle('wide', t === 'off');
  lsSet('activeTab', t);
  hideTip();
  setView(S.view.x, S.view.y, S.view.w, S.view.h);     // map pane width changed
  if (t === 'off') offChanged();
  else { offClearMap(); recompute(); }
}

function offMapClick(id, e) {
  if (e.ctrlKey || e.metaKey || e.shiftKey) offToggle(id, S.off.role);
  S.off.pickId = id;
  offRenderPick();
  offRenderMap();
}

function syncRoleSeg() {
  [...$('offRoleSeg').children].forEach(b => b.classList.toggle('on', b.dataset.role === S.off.role));
}

function offInit() {
  const O = S.off;
  O.landMs = S.landMs;
  offLoad();
  offSyncInputs();

  document.querySelectorAll('#tabs button').forEach(b => b.addEventListener('click', () => setTab(b.dataset.tab)));

  $('offLand').addEventListener('change', e => {
    const ms = fromLocalInput(e.target.value);
    if (ms != null) { O.landMs = ms; offChanged(false); }
  });
  document.querySelectorAll('#offQuick button').forEach(b => b.addEventListener('click', () => {
    O.landMs = (O.landMs ?? Date.now()) + (+b.dataset.add) * 1000;
    $('offLand').value = toLocalInput(O.landMs);
    offChanged(false);
  }));
  $('offSupOff').addEventListener('input', e => {
    O.supportOffset = Math.max(0, Math.floor(+e.target.value || 0));
    offChanged(false);
  });
  $('offRoleSeg').addEventListener('click', e => {
    const r = e.target.dataset?.role;
    if (!r) return;
    O.role = r;
    syncRoleSeg();
    offSave();
  });

  // attacker table
  $('offAtt').addEventListener('change', e => {
    const tr = e.target.closest('tr[data-id]');
    const f = e.target.dataset.f;
    if (!tr || !f) return;
    const a = O.attackers.find(x => x.id === +tr.dataset.id);
    if (!a) return;
    if (f === 'support') a.support = e.target.checked;
    else if (f === 'ts') { a.ts = Math.max(0, Math.min(20, Math.floor(+e.target.value || 0))); e.target.value = a.ts; }
    else a[f] = +e.target.value;
    offChanged(false);
  });
  $('offAtt').addEventListener('click', e => {
    if (e.target.dataset.rm) return offSetRole(+e.target.dataset.rm, null);
    const tr = e.target.closest('tr[data-id]');
    if (tr && e.target.closest('td.name')) {
      const v = S.byId.get(+tr.dataset.id);
      O.pickId = v.id; centerOn(v); offRenderPick(); offRenderMap();
    }
  });

  // target chips
  for (const id of ['offReal', 'offFake']) {
    $(id).addEventListener('click', e => {
      if (e.target.dataset.rm) return offSetRole(+e.target.dataset.rm, null);
      const chip = e.target.closest('.chip');
      if (!chip) return;
      const v = S.byId.get(+chip.dataset.id);
      O.pickId = v.id; centerOn(v); offRenderPick(); offRenderMap();
    });
  }

  // matrix
  $('offMatrix').addEventListener('change', e => {
    const a = +e.target.dataset.a, t = +e.target.dataset.t;
    if (!a || !t) return;
    if (e.target.checked) O.assign.add(aKey(a, t)); else O.assign.delete(aKey(a, t));
    offChanged(false);
  });
  $('offMatrix').addEventListener('click', e => {
    const th = e.target.closest('th[data-col]');
    if (!th) return;
    const t = +th.dataset.col;
    const allOn = O.attackers.every(a => O.assign.has(aKey(a.id, t)));
    O.attackers.forEach(a => allOn ? O.assign.delete(aKey(a.id, t)) : O.assign.add(aKey(a.id, t)));
    offChanged(false);
  });
  $('offAuto').addEventListener('click', offAutoAssign);
  $('offClearAssign').addEventListener('click', () => { O.assign.clear(); offChanged(false); });

  // inspect box
  $('offPick').addEventListener('click', e => {
    const r = e.target.dataset?.role;
    if (r === undefined || O.pickId == null) return;
    offSetRole(O.pickId, r || null);
  });

  // search
  const box = $('offSearch'), out = $('offSearchResults');
  box.addEventListener('input', () => {
    out.innerHTML = searchVillages(box.value).map(v => {
      const r = offRoleOf(v.id);
      const b = (role, l) => `<button class="small${r === role ? ' on' : ''}" data-role="${role}" data-id="${v.id}" title="${ROLE_LABEL[role]}">${l}</button>`;
      return `<div class="sr" data-id="${v.id}"><span>${esc(v.name)} <span class="muted">(${v.x}|${v.y}) ${esc(v.player)}</span></span>
        <span class="srb">${b('att', 'A')}${b('real', 'R')}${b('fake', 'F')}</span></div>`;
    }).join('');
  });
  out.addEventListener('click', e => {
    const id = +(e.target.dataset.id || e.target.closest('[data-id]')?.dataset.id);
    if (!id) return;
    const v = S.byId.get(id);
    if (e.target.dataset.role) offToggle(id, e.target.dataset.role);
    O.pickId = id;
    centerOn(v);
    offRenderPick();
    offRenderMap();
    box.dispatchEvent(new Event('input'));             // refresh A/R/F state
  });

  // output
  $('offOut').tBodies[0].addEventListener('click', e => {
    const tr = e.target.closest('tr[data-id]');
    if (!tr) return;
    const v = S.byId.get(+tr.dataset.id);
    O.pickId = v.id; centerOn(v); offRenderPick(); offRenderMap();
  });
  $('offCopy').addEventListener('click', () => copyText(offText()));
  $('offCsv').addEventListener('click', offCsv);

  // plans
  $('offPlanSave').addEventListener('click', () => offPlanSave(false));
  $('offPlanSaveAs').addEventListener('click', () => offPlanSave(true));
  $('offPlanLoad').addEventListener('click', () => offPlanLoad($('offPlans').value));
  $('offPlanDel').addEventListener('click', () => {
    const name = $('offPlans').value, plans = plansGet();
    if (!plans[name] || !confirm(`Delete saved plan "${name}"?`)) return;
    delete plans[name];
    plansSet(plans);
    if (O.name === name) { O.name = null; O.savedSnap = null; offSave(); }
    offRenderPlans();
  });
  $('offPlanNew').addEventListener('click', () => {
    if (offIsDirty() && !confirm('The current plan has unsaved changes. Start a new one anyway?')) return;
    O.attackers = []; O.real = []; O.fake = []; O.assign.clear(); O.pickId = null;
    O.name = null; O.savedSnap = null; O.defTarget = 'all';
    offChanged();
  });
  $('offPlanExport').addEventListener('click', offPlanExport);
  $('offPlanDisk').checked = lsGet('offPlanDisk') === '1';
  $('offPlanDisk').addEventListener('change', e => lsSet('offPlanDisk', e.target.checked ? '1' : '0'));
  $('offPlanImport').addEventListener('change', e => {
    if (e.target.files[0]) offPlanImport(e.target.files[0]);
    e.target.value = '';
  });

  // defense check
  $('defTarget').addEventListener('change', e => {
    O.defTarget = e.target.value === 'all' ? 'all' : +e.target.value;
    offRenderDefense(); offRenderMap();
  });
  $('defFilter').addEventListener('change', e => { O.defFilter = e.target.value; offChanged(false); });
  $('defMap').addEventListener('change', e => { O.defMap = e.target.checked; offRenderMap(); });
  try { O.defExcluded = new Set((JSON.parse(lsGet('defExcluded') || '[]') || []).map(Number)); } catch { /* ignore */ }
  buildDefUnitList();

  // population filter (view preference)
  O.defPopOn = lsGet('defPopOn') === '1';
  const savedPop = parseInt(lsGet('defPopMin'), 10);
  if (savedPop >= 0) O.defPopMin = savedPop;
  const syncPop = () => {
    $('defPopOn').checked = O.defPopOn;
    $('defPop').hidden = $('defPopUnit').hidden = !O.defPopOn;
    $('defPop').value = O.defPopMin;
  };
  syncPop();
  $('defPopOn').addEventListener('change', e => {
    O.defPopOn = e.target.checked;
    lsSet('defPopOn', O.defPopOn ? '1' : '0');
    syncPop();
    if (O.defPopOn) $('defPop').focus();
    offRenderDefense(); offRenderMap();
  });
  $('defPop').addEventListener('input', e => {
    O.defPopMin = Math.max(0, Math.floor(+e.target.value || 0));
    lsSet('defPopMin', String(O.defPopMin));
    offRenderDefense(); offRenderMap();
  });
  $('defUnitList').addEventListener('change', e => {
    const id = +e.target.value;
    if (e.target.checked) O.defExcluded.delete(id); else O.defExcluded.add(id);
    syncDefUnitList();
    offRenderDefense(); offRenderMap();
  });
  $('defUnitList').addEventListener('click', e => {
    const act = e.target.dataset?.act;
    if (!act) return;
    e.preventDefault();
    O.defExcluded = act === 'none'
      ? new Set(Object.values(TRIBE_KEYS).flatMap(k => S.speeds.tribes[k].filter(u => u.type === 'deff').map(u => u.id)))
      : new Set();
    syncDefUnitList();
    offRenderDefense(); offRenderMap();
  });
  document.addEventListener('click', e => {
    if (!$('defUnitDrop').contains(e.target)) $('defUnitDrop').open = false;
  });
  $('defOut').tBodies[0].addEventListener('click', e => {
    const tr = e.target.closest('tr[data-id]');
    if (!tr) return;
    const v = S.byId.get(+tr.dataset.id);
    O.pickId = v.id; centerOn(v); offRenderPick(); offRenderMap();
  });

  offRenderLists();
  offRenderPick();
  offRenderPlans();
  if (lsGet('activeTab') === 'off') setTab('off');
}
