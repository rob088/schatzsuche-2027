const $ = s => document.querySelector(s);
const STAGES = [
  { id: 'eingang', name: 'Eingang', icon: '📥', hint: 'Agenda-Punkte & Lücken aus dem Sheet' },
  { id: 'diskussion', name: 'Diskussion', icon: '💬', hint: 'Wird gerade besprochen' },
  { id: 'entscheidung', name: 'Entscheidung', icon: '⚖️', hint: 'Entscheidung + Sheet-Feld eintragen' },
  { id: 'uebergabe', name: 'Übergabe', icon: '💰', hint: 'An die Bots übergeben · Schatz geborgen' },
];
const qs = new URLSearchParams(location.search);
let code = qs.get('code') || localStorage.getItem('sz_code') || '';
let me = qs.get('name') || localStorage.getItem('sz_name') || '';
let S = null, filterBlock = null, editing = null;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const toast = m => { const t = $('#toast'); t.textContent = m; t.classList.add('show'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 2600); };

function berlinNow() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).formatToParts(new Date()).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hm: `${p.hour}:${p.minute}`, txt: `${p.hour}:${p.minute} Uhr` };
}
function autoBlock() {
  if (!S) return null; const n = berlinNow();
  if (n.date !== '2026-12-07') return null;
  const b = S.blocks.find(b => n.hm >= b.start && n.hm < b.end); return b ? b.id : null;
}
const currentBlock = () => S && (S.currentBlock || autoBlock());

// ---------- Login ----------
function showLogin(err) {
  $('#login').classList.remove('hidden'); $('#codeIn').value = code; $('#nameIn').value = ['Simon', 'Lara', 'Robin', 'Stella'].includes(me) ? '' : me;
  document.querySelectorAll('.namepick button').forEach(b => b.classList.toggle('on', b.dataset.n === me));
  $('#loginErr').textContent = err || '';
}
document.querySelectorAll('.namepick button').forEach(b => b.onclick = () => { me = b.dataset.n; $('#nameIn').value = ''; document.querySelectorAll('.namepick button').forEach(x => x.classList.toggle('on', x === b)); });
$('#nameIn').oninput = e => { if (e.target.value.trim()) { me = e.target.value.trim(); document.querySelectorAll('.namepick button').forEach(x => x.classList.remove('on')); } };
$('#switchName').onclick = () => { showLogin(); };

// ---------- Backend (Supabase-RPC oder lokaler Demo-Modus) ----------
const BE = SZBackend.create();
const isLocalMode = BE.mode === 'local';
let clientId = sessionStorage.getItem('sz_client');
if (!clientId) { clientId = Math.random().toString(36).slice(2) + Date.now().toString(36); sessionStorage.setItem('sz_client', clientId); }
async function checkCode(c) {
  try { const j = await BE.getState(c); return j && !j.error ? j : null; } catch { return null; }
}
function modeBadge() {
  const b = $('#modeBadge'); if (!b) return;
  if (isLocalMode) { b.textContent = '🧪 Lokaler Demo-Modus – Daten nur in diesem Browser (Supabase noch nicht verbunden)'; b.classList.remove('hidden'); }
}

// ---------- Login ----------
$('#enter').onclick = async () => {
  code = $('#codeIn').value.trim(); if ($('#nameIn').value.trim()) me = $('#nameIn').value.trim();
  if (!me) return $('#loginErr').textContent = 'Bitte einen Namen wählen.';
  $('#loginErr').textContent = 'Prüfe Zugangscode …';
  const j = await checkCode(code);
  if (!j) return $('#loginErr').textContent = BE.mode === 'unconfigured' ? 'Das Tool ist noch nicht mit der Datenbank verbunden. Bitte später erneut versuchen.' : 'Zugangscode stimmt nicht (oder keine Verbindung).';
  localStorage.setItem('sz_code', code); localStorage.setItem('sz_name', me);
  $('#login').classList.add('hidden'); connect();
};

// ---------- Live connection ----------
// Realtime: Supabase-Broadcast sendet nur einen "changed"-Ping (keine Inhalte).
// Danach wird der Stand per RPC (mit Zugangscode) geholt. Zusätzlich Polling-Fallback alle 3 s.
let pollTimer = null, hbTimer = null, rtOk = false, rtDebounce = null;
function connect() {
  $('#meName').textContent = me;
  modeBadge();
  BE.onChange(p => {
    if (p && p.status) { rtOk = p.status === 'SUBSCRIBED'; return; }
    clearTimeout(rtDebounce); rtDebounce = setTimeout(pollState, 150);
  });
  startPolling();
  heartbeat();
  if (!hbTimer) hbTimer = setInterval(heartbeat, (window.SZ_CONFIG && SZ_CONFIG.HEARTBEAT_MS) || 8000);
}
function applyState(next) {
  if (next && next.error) return;
  const samePresence = JSON.stringify((next && next.presence) || []) === JSON.stringify((S && S.presence) || []);
  if (S && next.version === S.version && samePresence) return;
  const prev = S; S = next; render(prev);
}
async function pollState() {
  if (document.hidden && S) return;
  try { const j = await BE.getState(code); if (j && !j.error) applyState(j); } catch {}
}
function startPolling() { if (pollTimer) return; pollState(); pollTimer = setInterval(pollState, (window.SZ_CONFIG && SZ_CONFIG.POLL_MS) || 3000); }
async function heartbeat() {
  try {
    const j = await BE.heartbeat(code, clientId, me);
    if (j && j.presence && S && JSON.stringify(j.presence) !== JSON.stringify(S.presence || [])) { S.presence = j.presence; renderPresence(); }
  } catch {}
}
async function act(payload) {
  let j; try { j = await BE.action(code, { ...payload, name: me }); } catch (e) { j = { error: 'Keine Verbindung' }; }
  if (!j || j.error) { toast((j && j.error) || 'Fehler'); return null; }
  pollState();
  return j;
}
async function sessionAct(payload) {
  let j; try { j = await BE.sessionAction(code, { ...payload, name: me }); } catch (e) { j = { error: 'Keine Verbindung' }; }
  if (!j || j.error) { toast((j && j.error) || 'Fehler'); return null; }
  pollState();
  return j;
}
async function roomAct(payload) {
  let j; try { j = await BE.roomAction(code, { ...payload, name: me }); } catch (e) { j = { error: 'Keine Verbindung' }; }
  if (!j || j.error) { toast((j && j.error) || 'Fehler'); return null; }
  pollState();
  return j;
}
function download(filename, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a'); a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
$('#expJson').onclick = async e => {
  e.preventDefault(); const j = await BE.exportUebergabe(code); if (!j || j.error) return toast((j && j.error) || 'Fehler');
  download('schatzsuche-uebergabe.json', JSON.stringify(j, null, 2), 'application/json; charset=utf-8');
};
$('#expCsv').onclick = async e => {
  e.preventDefault(); const j = await BE.exportUebergabe(code); if (!j || j.error) return toast((j && j.error) || 'Fehler');
  download('schatzsuche-uebergabe.csv', SZBackend.csv(j.entscheidungen || []), 'text/csv; charset=utf-8');
};

// ---------- Render ----------
function render(prev) {
  renderPresence(); renderMap(); renderStatus(); renderChips(); renderBoard(prev); renderLog(); renderOpen();
  if (window.renderTalk) renderTalk(prev);
  if (window.renderRooms) renderRooms(prev);
  renderViewCounts();
  if (editing) { const k = S.cards.find(c => c.id === editing); if (!k) closeModal(); else $('#mStage').textContent = stageLabel(k); }
}
function renderPresence() {
  $('#presence').innerHTML = (S.presence || []).map(n => `<div class="av" title="${esc(n)}">${esc(n[0].toUpperCase())}</div>`).join('') || '<span class="me">–</span>';
}
function renderMap() {
  const cur = currentBlock(), n = berlinNow();
  const sel = $('#blockSel');
  if (sel.options.length === 1) S.blocks.forEach(b => sel.add(new Option(`${b.id}. ${b.start} ${b.title}`, b.id)));
  sel.value = S.currentBlock || '';
  $('#stations').innerHTML = S.blocks.map((b, i) => {
    const cards = S.cards.filter(c => c.block === b.id), done = cards.filter(c => c.stage === 'uebergabe').length;
    const isDone = cur ? b.id < cur : (n.date === '2026-12-07' && n.hm >= b.end);
    const cls = ['st', isDone ? 'done' : '', b.id === cur ? 'now' : '', filterBlock === b.id ? 'sel' : '', i === S.blocks.length - 1 ? 'last' : ''].join(' ');
    return `<div class="${cls}" data-b="${b.id}" title="${esc(b.title)} – klicken zum Filtern">${b.id === cur ? '<span class="here">Hier sind wir</span>' : ''}
      <div class="dot">${i === S.blocks.length - 1 ? 'X' : b.icon}</div><div class="tm">${b.start}–${b.end}</div><div class="nm">${esc(b.short)}</div><div class="cnt">${done}/${cards.length} geborgen</div></div>`;
  }).join('');
  document.querySelectorAll('.st').forEach(el => el.onclick = () => { const b = +el.dataset.b; filterBlock = filterBlock === b ? null : b; render(); });
}
$('#blockSel').onchange = e => act({ type: 'setBlock', block: e.target.value ? +e.target.value : null });
function renderStatus() {
  const total = S.cards.length, done = S.cards.filter(c => c.stage === 'uebergabe').length;
  $('#progBar').style.width = (total ? done / total * 100 : 0) + '%';
  $('#progTxt').textContent = `${done} von ${total} Punkten an die Bots übergeben`;
  $('#coins').textContent = done ? `💰 ${done}× Schatz geborgen` : 'Noch kein Schatz geborgen';
  $('#stageStats').innerHTML = STAGES.map(s => `<span class="pill">${s.icon} ${s.name} <b>${S.cards.filter(c => c.stage === s.id).length}</b></span>`).join('');
}
function renderChips() {
  $('#blockChips').innerHTML = `<button class="chip ${filterBlock ? '' : 'on'}" data-b="">Alle Blöcke</button>` +
    S.blocks.map(b => `<button class="chip ${filterBlock === b.id ? 'on' : ''}" data-b="${b.id}">${b.id}. ${esc(b.short)} (${S.cards.filter(c => c.block === b.id).length})</button>`).join('');
  document.querySelectorAll('.chip').forEach(el => el.onclick = () => { filterBlock = el.dataset.b ? +el.dataset.b : null; render(); });
}
function visible(c) {
  if (filterBlock && c.block !== filterBlock) return false;
  const o = $('#ownerSel').value; if (o === '-' ? c.owner : (o && c.owner !== o)) return false;
  const q = $('#search').value.trim().toLowerCase();
  if (q && ![c.title, c.detail, c.notes, c.decision, c.field, c.value, c.targetTab].join(' ').toLowerCase().includes(q)) return false;
  return true;
}
$('#ownerSel').onchange = () => render(); $('#search').oninput = () => render();
function renderBoard(prev) {
  const changed = new Set();
  if (prev) for (const c of S.cards) { const p = prev.cards.find(x => x.id === c.id); if (!p || p.updatedAt !== c.updatedAt) changed.add(c.id); }
  const blk = id => S.blocks.find(b => b.id === id);
  $('#board').innerHTML = STAGES.map((s, si) => {
    const cards = S.cards.filter(c => c.stage === s.id && visible(c)).sort((a, b) => a.block - b.block || a.order - b.order);
    let html = '', lastB = null;
    for (const c of cards) {
      if (!filterBlock && c.block !== lastB) { lastB = c.block; html += `<div class="grp">${blk(c.block).icon} ${c.block}. ${esc(blk(c.block).short)}</div>`; }
      html += `<div class="card ${s.id} ${changed.has(c.id) && prev ? 'flash' : ''}" draggable="true" data-id="${c.id}">
        <div class="mv">${si > 0 ? `<button data-mv="-1" title="zurück">←</button>` : ''}${si < 3 ? `<button data-mv="1" title="weiter">→</button>` : ''}</div>
        <div class="bt">${c.block}. ${esc(blk(c.block).short)} · ${esc(c.source || '')}</div>
        <div class="t">${esc(c.title)}</div>
        ${c.decision ? `<div class="dec">⚖️ ${esc(c.decision)}</div>` : (c.detail ? `<div class="d">${esc(c.detail.length > 120 ? c.detail.slice(0, 118) + '…' : c.detail)}</div>` : '')}
        <div class="tags">${c.owner ? `<span class="tag own">${esc(c.owner)}</span>` : '<span class="tag">offen</span>'}${c.targetTab ? `<span class="tag tab">▦ ${esc(c.targetTab)}${c.value ? ' = ' + esc(c.value) : ''}</span>` : ''}${c.notes ? '<span class="tag">📝</span>' : ''}</div></div>`;
    }
    return `<div class="col ${s.id}" data-stage="${s.id}"><h3>${s.icon} ${s.name}<small>${cards.length}</small></h3><div class="hint">${s.hint}</div>${html || '<div class="empty">Hierher ziehen</div>'}</div>`;
  }).join('');
  document.querySelectorAll('.card').forEach(el => {
    el.ondragstart = e => { e.dataTransfer.setData('text/plain', el.dataset.id); };
    el.onclick = e => { const mv = e.target.closest('[data-mv]'); if (mv) { e.stopPropagation(); return move(el.dataset.id, +mv.dataset.mv); } openModal(el.dataset.id); };
  });
  document.querySelectorAll('.col').forEach(col => {
    col.ondragover = e => { e.preventDefault(); col.classList.add('over'); };
    col.ondragleave = () => col.classList.remove('over');
    col.ondrop = e => { e.preventDefault(); col.classList.remove('over'); moveTo(e.dataTransfer.getData('text/plain'), col.dataset.stage); };
  });
}
function renderOpen() {
  const blk = id => S.blocks.find(b => b.id === id) || {};
  const open = S.cards.filter(c => c.stage !== 'uebergabe' && visible(c)).sort((a, b) => a.block - b.block || a.order - b.order);
  const all = S.cards.filter(c => c.stage !== 'uebergabe').length;
  $('#openCnt').textContent = open.length === all ? `${all}` : `${open.length} / ${all}`;
  $('#openList').innerHTML = open.map(c => { const st = STAGES.find(s => s.id === c.stage);
    return `<button class="op" data-id="${c.id}"><div class="ot">${esc(c.title)}</div><div class="om"><span>${blk(c.block).icon || ''} ${c.block}. ${esc(blk(c.block).short || '')}</span><span>${st.icon} ${st.name}</span><span>${c.owner ? '👤 ' + esc(c.owner) : 'offen'}</span></div></button>`; }).join('') || '<div class="empty">Keine offenen Punkte</div>';
  document.querySelectorAll('#openList .op').forEach(el => el.onclick = () => openModal(el.dataset.id));
}

// ---------- Vollbild (Button + Taste F) ----------
function toggleFs() {
  const d = document, el = d.documentElement;
  if (d.fullscreenElement || d.webkitFullscreenElement) (d.exitFullscreen || d.webkitExitFullscreen).call(d);
  else { const r = (el.requestFullscreen || el.webkitRequestFullscreen); if (r) Promise.resolve(r.call(el)).catch(() => toast('Vollbild wird von diesem Browser nicht unterstützt.')); else toast('Vollbild wird von diesem Browser nicht unterstützt.'); }
}
function fsLabel() { const on = !!(document.fullscreenElement || document.webkitFullscreenElement); $('#fsBtn .fst').textContent = on ? 'Vollbild beenden' : 'Vollbild'; }
$('#fsBtn').onclick = toggleFs;
document.addEventListener('fullscreenchange', fsLabel); document.addEventListener('webkitfullscreenchange', fsLabel);
document.addEventListener('keydown', e => {
  if ((e.key === 'f' || e.key === 'F') && !e.ctrlKey && !e.metaKey && !e.altKey) {
    const t = e.target; if (t && (t.matches('input,textarea,select') || t.isContentEditable)) return;
    if (editing) return;
    e.preventDefault(); toggleFs();
  }
});
function berlinStamp(t, withSeconds) {
  const d = new Date(t);
  const day = d.toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit' });
  const tm = d.toLocaleTimeString('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit', ...(withSeconds ? { second: '2-digit' } : {}) });
  return `${day} ${tm}`;
}
function renderLog() {
  // Datum + Uhrzeit (Europe/Berlin), damit Gespräche/Planungen über mehrere Tage nachvollziehbar sind
  $('#log').innerHTML = S.log.slice().reverse().map(l => `<div class="le ${l.kind === 'session' ? 'ls' : ''} ${l.kind === 'room' ? 'lr' : ''}"><time>${berlinStamp(l.t)}</time><b>${esc(l.who)}</b> ${esc(l.msg)}</div>`).join('');
}
function renderViewCounts() {
  const open = (S.sessions || []).filter(x => x.status === 'offen').length;
  $('#talkCnt').textContent = (S.sessions || []).length ? `${open} offen / ${S.sessions.length}` : '';
  $('#roomsCnt').textContent = (S.rooms || []).length ? String(S.rooms.length) : '';
}

// ---------- Ansichten: Board | Gespräch / Planung | Räume ----------
let currentView = 'board';
function setView(v) {
  currentView = v;
  document.querySelectorAll('.vt').forEach(b => b.classList.toggle('on', b.dataset.view === v));
  document.querySelectorAll('.view').forEach(el => el.classList.toggle('hidden', el.id !== 'view-' + v));
  if (S) { if (v === 'talk' && window.renderTalk) renderTalk(); if (v === 'rooms' && window.renderRooms) renderRooms(); }
}
document.querySelectorAll('.vt').forEach(b => b.onclick = () => setView(b.dataset.view));
async function moveTo(id, stage) {
  const k = S.cards.find(c => c.id === id); if (!k || k.stage === stage) return;
  if (stage === 'uebergabe' && !k.decision.trim()) { toast('Erst Entscheidung eintragen, dann übergeben.'); return openModal(id, true); }
  const r = await act({ type: 'moveCard', cardId: id, stage }); if (r && stage === 'uebergabe') toast('💰 Schatz geborgen! An die Bots übergeben.');
}
function move(id, d) { const k = S.cards.find(c => c.id === id); const i = STAGES.findIndex(s => s.id === k.stage) + d; if (STAGES[i]) moveTo(id, STAGES[i].id); }

// ---------- Modal ----------
const stageLabel = k => `${STAGES.find(s => s.id === k.stage).icon} Stufe: ${STAGES.find(s => s.id === k.stage).name} · zuletzt ${k.updatedBy}`;
function openModal(id, focusDecision) {
  const k = S.cards.find(c => c.id === id); if (!k) return; editing = id;
  const mb = $('#mBlock'); if (!mb.options.length) S.blocks.forEach(b => mb.add(new Option(`${b.id}. ${b.title}`, b.id)));
  $('#mStage').textContent = stageLabel(k); $('#mTitle').value = k.title; mb.value = k.block; $('#mOwner').value = k.owner || '';
  $('#mDetail').value = k.detail || ''; $('#mNotes').value = k.notes || ''; $('#mDecision').value = k.decision || '';
  const tab = $('#mTab'); if (k.targetTab && ![...tab.options].some(o => o.value === k.targetTab)) tab.add(new Option(k.targetTab));
  tab.value = k.targetTab || ''; $('#mField').value = k.field || ''; $('#mValue').value = k.value || '';
  $('#mSrc').textContent = `Quelle: ${k.source || '–'}`; $('#mErr').textContent = '';
  $('#mBack').style.display = k.stage === 'eingang' ? 'none' : ''; $('#mNext').style.display = k.stage === 'uebergabe' ? 'none' : '';
  $('#mNext').textContent = k.stage === 'entscheidung' ? 'Speichern & übergeben 💰' : 'Speichern & weiter →';
  $('#modal').classList.remove('hidden'); (focusDecision ? $('#mDecision') : $('#mNotes')).focus();
}
function closeModal() { editing = null; $('#modal').classList.add('hidden'); }
const fields = () => ({ title: $('#mTitle').value, block: +$('#mBlock').value, owner: $('#mOwner').value, detail: $('#mDetail').value, notes: $('#mNotes').value, decision: $('#mDecision').value, targetTab: $('#mTab').value, field: $('#mField').value, value: $('#mValue').value });
async function save() { return act({ type: 'updateCard', cardId: editing, fields: fields() }); }
$('#mSave').onclick = async () => { if (await save()) { toast('Gespeichert'); closeModal(); } };
$('#mNext').onclick = async () => { const id = editing; if (!(await save())) return; const k = S.cards.find(c => c.id === id); const i = STAGES.findIndex(s => s.id === k.stage);
  if (STAGES[i + 1].id === 'uebergabe' && !$('#mDecision').value.trim()) return $('#mErr').textContent = 'Für die Übergabe bitte einen Entscheidungstext eintragen.';
  closeModal(); moveTo(id, STAGES[i + 1].id); };
$('#mBack').onclick = async () => { const id = editing; if (!(await save())) return; closeModal(); move(id, -1); };
$('#mDelete').onclick = async () => { if (confirm('Diese Karte wirklich entfernen?')) { await act({ type: 'deleteCard', cardId: editing }); closeModal(); } };
$('#mClose').onclick = closeModal; $('#modal').onclick = e => { if (e.target.id === 'modal') closeModal(); };
document.addEventListener('keydown', e => { if (e.key === 'Escape' && editing) closeModal(); });
$('#addBtn').onclick = async () => {
  const title = prompt('Neuer Punkt (Titel):'); if (!title) return;
  const r = await act({ type: 'addCard', title, block: filterBlock || currentBlock() || 2 }); if (r && r.card) setTimeout(() => openModal(r.card.id), 300);
};
setInterval(() => { $('#clock').textContent = `jetzt ${berlinNow().txt}`; if (S) renderMap(); }, 15000);
$('#clock').textContent = `jetzt ${berlinNow().txt}`;

// ---------- Start ----------
(async () => {
  const mh = $('#modeHint'); if (mh) mh.textContent = isLocalMode ? '🧪 Lokaler Demo-Modus (Supabase noch nicht verbunden)' : (BE.mode === 'unconfigured' ? '⚠ Noch nicht mit der Datenbank verbunden.' : '');
  if (code && me) { const j = await checkCode(code); if (j) { $('#login').classList.add('hidden'); return connect(); } }
  showLogin();
})();
