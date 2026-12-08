// =====================================================================
// NEU: Gespräch / Planung
// Sitzung starten (Titel, Thema, Station, Teilnehmende) → Einträge
// (Nachricht, Idee, Entscheidung, Todo mit Verantwortlich/Frist, Frage) →
// Beenden mit strukturiertem Ergebnis (Zusammenfassung, Entscheidungen,
// Todos, offene Fragen). Alles wird automatisch mit Datum + Uhrzeit
// (Europe/Berlin) ins Logbuch geschrieben (serverseitig).
// =====================================================================
(function () {
  const KINDS = [
    { id: 'nachricht', icon: '💬', name: 'Nachricht' },
    { id: 'idee', icon: '💡', name: 'Idee' },
    { id: 'entscheidung', icon: '⚖️', name: 'Entscheidung' },
    { id: 'todo', icon: '✅', name: 'Todo' },
    { id: 'frage', icon: '❓', name: 'Frage' },
  ];
  const kindOf = k => KINDS.find(x => x.id === k) || KINDS[0];
  let selected = null, composerKind = 'nachricht', editingEntry = null, endTarget = null, resultEdit = false;
  const blk = id => (S.blocks || []).find(b => b.id === id);
  const sessions = () => (S && S.sessions) || [];
  const fmtDT = t => t ? new Date(t).toLocaleString('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) + ' Uhr' : '';
  const fmtT = t => t ? new Date(t).toLocaleTimeString('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' }) : '';
  const fmtD = t => t ? new Date(t).toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', year: 'numeric' }) : '';
  const nl = s => esc(s).replace(/\n/g, '<br>');

  // ---------- Liste ----------
  function renderTalk() {
    if (!S) return;
    const list = sessions();
    if (selected && !list.some(s => s.id === selected)) selected = null;
    if (!selected && list.length) selected = list[0].id;
    $('#sessionList').innerHTML = list.map(s => {
      const b = s.block ? blk(s.block) : null;
      const n = k => s.entries.filter(e => e.kind === k).length;
      return `<button class="sess ${s.id === selected ? 'sel' : ''} ${s.status}" data-id="${s.id}">
        <div class="sess-top"><span class="sess-st">${s.status === 'offen' ? '🟢 läuft' : '🏁 beendet'}</span><time>${fmtD(s.startedAt)} ${fmtT(s.startedAt)}</time></div>
        <div class="sess-t">${esc(s.title)}</div>
        <div class="sess-m">${b ? `${b.icon} ${b.id}. ${esc(b.short)}` : ''}${s.participants.length ? ` · 👥 ${esc(s.participants.join(', '))}` : ''}</div>
        <div class="sess-c"><span>💬 ${s.entries.length}</span>${n('entscheidung') ? `<span>⚖️ ${n('entscheidung')}</span>` : ''}${n('todo') ? `<span>✅ ${n('todo')}</span>` : ''}</div>
      </button>`;
    }).join('') || '<div class="empty">Noch kein Gespräch.<br>Starte eins mit „+ Neues Gespräch“.</div>';
    document.querySelectorAll('#sessionList .sess').forEach(el => el.onclick = () => { selected = el.dataset.id; editingEntry = null; resultEdit = false; renderTalk(); });
    renderTalkMain();
  }
  window.renderTalk = renderTalk;

  // ---------- Hauptbereich ----------
  function entryHtml(e, s) {
    const k = kindOf(e.kind);
    if (editingEntry === e.id) {
      return `<div class="entry ${e.kind} editing" data-id="${e.id}">
        <div class="ekinds small">${KINDS.map(x => `<button class="ek ${x.id === e.kind ? 'on' : ''}" data-kind="${x.id}">${x.icon} ${x.name}</button>`).join('')}</div>
        <textarea class="ee-body" rows="2">${esc(e.body)}</textarea>
        <div class="erow">
          <input class="ee-owner" list="peopleList" placeholder="Verantwortlich" value="${esc(e.owner)}">
          <input class="ee-due" placeholder="Frist (z. B. 15.12.2026)" value="${esc(e.due)}">
          <span class="sp"></span>
          <button class="btn ee-cancel">Abbrechen</button><button class="btn gold ee-save">Speichern</button>
        </div></div>`;
    }
    return `<div class="entry ${e.kind}" data-id="${e.id}">
      <div class="eh"><span class="ekind">${k.icon} ${k.name}</span><b>${esc(e.author)}</b><time title="${esc(e.createdBerlin || '')}">${fmtD(e.createdAt)} · ${fmtT(e.createdAt)} Uhr</time>
        ${s.status === 'offen' ? `<span class="eacts"><button class="link ee-edit">bearbeiten</button><button class="link ee-del">löschen</button></span>` : ''}</div>
      <div class="eb">${nl(e.body)}</div>
      <div class="em">${e.kind === 'todo' ? `<label class="done"><input type="checkbox" class="ee-done" ${e.done ? 'checked' : ''}> erledigt</label>` : ''}${e.owner ? `<span class="tag own">👤 ${esc(e.owner)}</span>` : ''}${e.due ? `<span class="tag">⏳ Frist: ${esc(e.due)}</span>` : ''}</div>
    </div>`;
  }

  function resultHtml(s) {
    const dec = s.entries.filter(e => e.kind === 'entscheidung'), todos = s.entries.filter(e => e.kind === 'todo');
    if (resultEdit) {
      return `<div class="result edit">
        <h4>📜 Ergebnis bearbeiten</h4>
        <label>Zusammenfassung<textarea id="rsSummary" rows="3">${esc(s.summary)}</textarea></label>
        <label>Offene Fragen<textarea id="rsOpen" rows="3">${esc(s.openQuestions)}</textarea></label>
        <div class="erow"><span class="sp"></span><button class="btn" id="rsCancel">Abbrechen</button><button class="btn gold" id="rsSave">Speichern</button></div>
      </div>`;
    }
    return `<div class="result">
      <h4>📜 Ergebnis ${s.status === 'beendet' ? `· beendet ${fmtDT(s.endedAt)}${s.endedBy ? ' von ' + esc(s.endedBy) : ''}` : '· Zwischenstand'} <button class="link" id="resEdit">bearbeiten</button></h4>
      <div class="rgrid">
        <div class="rbox"><p class="rl">Zusammenfassung</p><div>${s.summary ? nl(s.summary) : '<i class="muted">–</i>'}</div></div>
        <div class="rbox"><p class="rl">⚖️ Entscheidungen</p>${dec.length ? `<ul>${dec.map(e => `<li>${nl(e.body)}${e.owner ? ` <span class="tag own">👤 ${esc(e.owner)}</span>` : ''}</li>`).join('')}</ul>` : '<i class="muted">–</i>'}</div>
        <div class="rbox"><p class="rl">✅ Todos</p>${todos.length ? `<ul>${todos.map(e => `<li class="${e.done ? 'isdone' : ''}">${nl(e.body)}<div class="em">${e.owner ? `<span class="tag own">👤 ${esc(e.owner)}</span>` : '<span class="tag">ohne Verantw.</span>'}${e.due ? `<span class="tag">⏳ ${esc(e.due)}</span>` : ''}${e.done ? '<span class="tag ok">✔ erledigt</span>' : ''}</div></li>`).join('')}</ul>` : '<i class="muted">–</i>'}</div>
        <div class="rbox"><p class="rl">❓ Offene Fragen</p><div>${s.openQuestions ? nl(s.openQuestions) : '<i class="muted">–</i>'}</div></div>
      </div>
    </div>`;
  }

  function renderTalkMain() {
    const main = $('#talkMain');
    const s = sessions().find(x => x.id === selected);
    if (!s) {
      main.innerHTML = `<div class="talk-empty"><div class="compass">🧭</div><h3>Gespräch / Planung</h3>
        <p>Hier könnt ihr im Tool gemeinsam sprechen und planen. Jede Sitzung und jeder Eintrag wird automatisch mit Datum und Uhrzeit (Berlin) im Logbuch festgehalten.</p>
        <button class="btn gold" id="newSessionBtn2">+ Neues Gespräch</button></div>`;
      $('#newSessionBtn2').onclick = openStart;
      return;
    }
    const b = s.block ? blk(s.block) : null;
    const draft = $('#cBody') && $('#cBody').dataset.sid === s.id ? $('#cBody').value : '';
    const ownerDraft = $('#cOwner') && $('#cOwner').dataset.sid === s.id ? $('#cOwner').value : '';
    const dueDraft = $('#cDue') && $('#cDue').dataset.sid === s.id ? $('#cDue').value : '';
    const stick = $('#entries') ? ($('#entries').scrollHeight - $('#entries').scrollTop - $('#entries').clientHeight < 40) : true;
    const prevTop = $('#entries') ? $('#entries').scrollTop : 0;
    main.innerHTML = `
      <header class="talk-head">
        <div>
          <div class="talk-kicker">${s.status === 'offen' ? '🟢 Gespräch läuft' : '🏁 Gespräch beendet'} · gestartet ${fmtDT(s.startedAt)} von ${esc(s.startedBy)}</div>
          <h2>${esc(s.title)}</h2>
          <div class="talk-meta">${s.topic ? `<span>🎯 ${esc(s.topic)}</span>` : ''}${b ? `<span>${b.icon} Station ${b.id}: ${esc(b.title)}</span>` : ''}${s.participants.length ? `<span>👥 ${esc(s.participants.join(', '))}</span>` : ''}</div>
        </div>
        <div class="talk-btns">${s.status === 'offen' ? '<button class="btn gold" id="endSessionBtn">🏁 Beenden &amp; Ergebnis</button>' : '<button class="btn" id="reopenBtn">↩ Wieder öffnen</button>'}</div>
      </header>
      ${(s.status === 'beendet' || s.summary || s.openQuestions) ? resultHtml(s) : ''}
      <div class="entries" id="entries">${s.entries.map(e => entryHtml(e, s)).join('') || '<div class="empty">Noch keine Einträge. Schreib unten die erste Nachricht, Idee, Entscheidung, ein Todo oder eine Frage.</div>'}</div>
      ${s.status === 'offen' ? `<div class="composer">
        <div class="ekinds">${KINDS.map(x => `<button class="ek ${x.id === composerKind ? 'on' : ''}" data-kind="${x.id}">${x.icon} ${x.name}</button>`).join('')}</div>
        <div class="crow">
          <textarea id="cBody" data-sid="${s.id}" rows="2" placeholder="${kindOf(composerKind).name} schreiben … (Strg+Enter sendet)"></textarea>
          <button class="btn gold" id="cSend">Senden</button>
        </div>
        <div class="crow meta ${['todo', 'entscheidung'].includes(composerKind) ? '' : 'hidden'}" id="cMeta">
          <input id="cOwner" data-sid="${s.id}" list="peopleList" placeholder="Verantwortlich">
          <input id="cDue" data-sid="${s.id}" placeholder="Frist (z. B. 15.12.2026)" class="${composerKind === 'todo' ? '' : 'hidden'}">
        </div>
      </div>` : ''}`;
    if ($('#cBody')) { $('#cBody').value = draft; $('#cOwner').value = ownerDraft; $('#cDue').value = dueDraft; }
    const en = $('#entries'); if (en) en.scrollTop = stick ? en.scrollHeight : prevTop;
    bindMain(s);
  }

  function bindMain(s) {
    const endBtn = $('#endSessionBtn'); if (endBtn) endBtn.onclick = () => openEnd(s.id);
    const re = $('#reopenBtn'); if (re) re.onclick = () => sessionAct({ type: 'reopenSession', sessionId: s.id });
    document.querySelectorAll('.composer .ek').forEach(b => b.onclick = () => { composerKind = b.dataset.kind; renderTalkMain(); $('#cBody') && $('#cBody').focus(); });
    const send = async () => {
      const body = $('#cBody').value.trim(); if (!body) return;
      const payload = { type: 'addEntry', sessionId: s.id, kind: composerKind, body };
      if (['todo', 'entscheidung'].includes(composerKind)) payload.owner = $('#cOwner').value.trim();
      if (composerKind === 'todo') payload.due = $('#cDue').value.trim();
      $('#cBody').value = ''; $('#cOwner').value = ''; $('#cDue').value = '';
      const r = await sessionAct(payload); if (!r) $('#cBody').value = body;
    };
    if ($('#cSend')) {
      $('#cSend').onclick = send;
      $('#cBody').onkeydown = e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } };
    }
    document.querySelectorAll('#entries .entry').forEach(el => {
      const id = el.dataset.id;
      const ed = el.querySelector('.ee-edit'); if (ed) ed.onclick = () => { editingEntry = id; renderTalkMain(); };
      const del = el.querySelector('.ee-del'); if (del) del.onclick = () => { if (confirm('Diesen Eintrag löschen?')) sessionAct({ type: 'deleteEntry', entryId: id }); };
      const dn = el.querySelector('.ee-done'); if (dn) dn.onchange = () => sessionAct({ type: 'updateEntry', entryId: id, done: dn.checked });
      const cancel = el.querySelector('.ee-cancel'); if (cancel) cancel.onclick = () => { editingEntry = null; renderTalkMain(); };
      const save = el.querySelector('.ee-save'); if (save) save.onclick = async () => {
        const kind = (el.querySelector('.ekinds .ek.on') || {}).dataset?.kind;
        const r = await sessionAct({ type: 'updateEntry', entryId: id, kind, body: el.querySelector('.ee-body').value, owner: el.querySelector('.ee-owner').value.trim(), due: el.querySelector('.ee-due').value.trim() });
        if (r) { editingEntry = null; renderTalkMain(); }
      };
      el.querySelectorAll('.ekinds .ek').forEach(b => b.onclick = () => { el.querySelectorAll('.ekinds .ek').forEach(x => x.classList.toggle('on', x === b)); });
    });
    const rx = $('#resEdit'); if (rx) rx.onclick = () => { resultEdit = true; renderTalkMain(); };
    const rc = $('#rsCancel'); if (rc) rc.onclick = () => { resultEdit = false; renderTalkMain(); };
    const rsv = $('#rsSave'); if (rsv) rsv.onclick = async () => { const r = await sessionAct({ type: 'updateResult', sessionId: s.id, summary: $('#rsSummary').value, openQuestions: $('#rsOpen').value }); if (r) { resultEdit = false; renderTalkMain(); } };
  }

  // ---------- Dialog: neues Gespräch ----------
  function openStart() {
    const sb = $('#sBlock');
    if (sb.options.length === 1) S.blocks.forEach(b => sb.add(new Option(`${b.id}. ${b.start} ${b.title}`, b.id)));
    sb.value = filterBlock || currentBlock() || '';
    $('#sTitle').value = ''; $('#sTopic').value = ''; $('#sPartsOther').value = ''; $('#sErr').textContent = '';
    document.querySelectorAll('#sParts button').forEach(b => b.classList.toggle('on', b.dataset.n === me));
    $('#sessionModal').classList.remove('hidden'); $('#sTitle').focus();
  }
  $('#newSessionBtn').onclick = openStart;
  document.querySelectorAll('#sParts button').forEach(b => b.onclick = () => b.classList.toggle('on', !b.classList.contains('on')));
  $('#sClose').onclick = () => $('#sessionModal').classList.add('hidden');
  $('#sessionModal').onclick = e => { if (e.target.id === 'sessionModal') $('#sessionModal').classList.add('hidden'); };
  $('#sStart').onclick = async () => {
    const title = $('#sTitle').value.trim(); if (!title) return $('#sErr').textContent = 'Bitte einen Titel eingeben.';
    const parts = [...document.querySelectorAll('#sParts button.on')].map(b => b.dataset.n).concat($('#sPartsOther').value.split(',').map(x => x.trim()).filter(Boolean));
    const r = await sessionAct({ type: 'startSession', title, topic: $('#sTopic').value.trim(), block: $('#sBlock').value ? +$('#sBlock').value : null, participants: [...new Set(parts)] });
    if (r && r.session) { selected = r.session.id; $('#sessionModal').classList.add('hidden'); setView('talk'); setTimeout(() => $('#cBody') && $('#cBody').focus(), 200); }
  };

  // ---------- Dialog: beenden ----------
  function openEnd(id) {
    const s = sessions().find(x => x.id === id); if (!s) return; endTarget = id;
    $('#eSummary').value = s.summary || '';
    $('#eOpen').value = s.openQuestions || s.entries.filter(e => e.kind === 'frage').map(e => '• ' + e.body).join('\n');
    const dec = s.entries.filter(e => e.kind === 'entscheidung'), todos = s.entries.filter(e => e.kind === 'todo');
    $('#eDecisions').innerHTML = dec.map(e => `<li>${esc(e.body)}${e.owner ? ` <span class="tag own">👤 ${esc(e.owner)}</span>` : ''}</li>`).join('') || '<li class="muted">keine</li>';
    $('#eTodos').innerHTML = todos.map(e => `<li>${esc(e.body)} <span class="tag own">👤 ${esc(e.owner || 'ohne')}</span>${e.due ? ` <span class="tag">⏳ ${esc(e.due)}</span>` : ''}</li>`).join('') || '<li class="muted">keine</li>';
    $('#eErr').textContent = '';
    $('#endModal').classList.remove('hidden'); $('#eSummary').focus();
  }
  $('#eClose').onclick = () => $('#endModal').classList.add('hidden');
  $('#endModal').onclick = e => { if (e.target.id === 'endModal') $('#endModal').classList.add('hidden'); };
  $('#eEnd').onclick = async () => {
    const r = await sessionAct({ type: 'endSession', sessionId: endTarget, summary: $('#eSummary').value, openQuestions: $('#eOpen').value });
    if (r) { $('#endModal').classList.add('hidden'); toast('🏁 Gespräch beendet – Ergebnis gespeichert'); }
  };

  // Personen-Vorschläge
  const dl = document.createElement('datalist'); dl.id = 'peopleList';
  dl.innerHTML = ['Simon', 'Lara', 'Robin', 'Stella', 'Bot'].map(n => `<option value="${n}">`).join('');
  document.body.appendChild(dl);
})();
