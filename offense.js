'use strict';
// ---------- Offense coordination tab ----------
// Uses globals from app.js: S, $, el, esc, dist, travelSeconds, fmtDur, pad, toLocalInput,
// fromLocalInput, searchVillages, centerOn, setView, hideTip, recompute, TRIBE_KEYS, NON_SENDER_PLAYERS.

const OFF_KEY = 'travianOffPlan.v1';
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
  offRenderMap();
  offSave();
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
  for (const v of S.villages) {
    const c = v.el.classList;
    c.remove('in', 'dim', 'hl');
    c.toggle('sel', v.id === O.pickId);
    c.toggle('o-att', attS.has(v.id));
    c.toggle('o-real', realS.has(v.id));
    c.toggle('o-fake', fakeS.has(v.id));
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
  for (const v of S.villages) v.el.classList.remove('o-att', 'o-real', 'o-fake');
}

function offTick() {
  offRenderOutput(); // countdowns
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

function flash(msg) {
  let t = $('toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.appendChild(t); }
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(flash._t);
  flash._t = setTimeout(() => t.classList.remove('show'), 2200);
}

// ----- persistence -----
function offSave() {
  const O = S.off;
  lsSet(OFF_KEY, JSON.stringify({
    landMs: O.landMs, supportOffset: O.supportOffset, role: O.role,
    attackers: O.attackers, real: O.real, fake: O.fake, assign: [...O.assign],
  }));
}

function offLoad() {
  try {
    const o = JSON.parse(lsGet(OFF_KEY) || 'null');
    if (!o) return;
    const O = S.off, ok = id => S.byId.has(id);
    if (typeof o.landMs === 'number') O.landMs = o.landMs;
    if (typeof o.supportOffset === 'number') O.supportOffset = o.supportOffset;
    if (ROLE_LABEL[o.role]) O.role = o.role;
    O.attackers = (o.attackers || []).filter(a => ok(a.id) && canSend(S.byId.get(a.id))).map(a => {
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
    O.assign = new Set((o.assign || []).filter(k => typeof k === 'string'));
  } catch (e) {
    console.warn('Could not load saved plan', e);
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
  $('offLand').value = toLocalInput(O.landMs);
  $('offSupOff').value = O.supportOffset;
  syncRoleSeg();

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
  $('offReset').addEventListener('click', () => {
    if (!confirm('Clear all attackers, targets and assignments?')) return;
    O.attackers = []; O.real = []; O.fake = []; O.assign.clear(); O.pickId = null;
    offChanged();
  });

  offRenderLists();
  offRenderPick();
  if (lsGet('activeTab') === 'off') setTab('off');
}
