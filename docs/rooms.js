// =====================================================================
// NEU (Basis): Raummanagement
// Räume/Orte: Name, Ort, Kapazität, Ausstattung/Notizen, Status
// (Idee / Angefragt / Wartet auf Freigabe / Bestätigt).
// Belegung: Raum ↔ Station der Schatzkarte und/oder Karte ↔ Zeitfenster
// (Datum, von–bis, Europe/Berlin) mit einfachem Konflikt-Hinweis.
// Es werden keine Räume vorbefüllt; leere Felder bleiben leer (= unbekannt).
// =====================================================================
(function () {
  const RSTATUS = [
    { id: 'idee', name: 'Idee', icon: '💭' },
    { id: 'angefragt', name: 'Angefragt', icon: '📨' },
    { id: 'wartet_freigabe', name: 'Wartet auf Freigabe', icon: '⏸️' },
    { id: 'bestaetigt', name: 'Bestätigt', icon: '✅' },
  ];
  const stOf = s => RSTATUS.find(x => x.id === s) || RSTATUS[0];
  let editRoom = null, editBooking = null, bookingRoom = null;
  const rooms = () => (S && S.rooms) || [];
  const blk = id => (S.blocks || []).find(b => b.id === id);
  const fmtDate = d => d ? d.split('-').reverse().join('.') : '';
  const val = v => v ? esc(v) : '<i class="muted">– unbekannt –</i>';

  function slotText(k) {
    const parts = [];
    if (k.date) parts.push(fmtDate(k.date));
    if (k.from || k.to) parts.push(`${k.from || '?'}–${k.to || '?'} Uhr`);
    return parts.join(' · ') || 'Zeitfenster offen';
  }
  function bookingHtml(k, room) {
    const b = k.block ? blk(k.block) : null;
    const card = k.cardId ? S.cards.find(c => c.id === k.cardId) : null;
    const conflict = (k.conflicts || []).length > 0;
    return `<div class="bk ${conflict ? 'conflict' : ''}" data-id="${k.id}">
      <div class="bk-t">🗓️ ${esc(slotText(k))} <span class="muted small">(Berlin)</span></div>
      <div class="bk-m">${b ? `<span>${b.icon} Station ${b.id}: ${esc(b.short)}</span>` : ''}${card ? `<span>🃏 ${esc(card.title)}</span>` : ''}${k.note ? `<span>📝 ${esc(k.note)}</span>` : ''}</div>
      ${conflict ? `<div class="bk-warn">⚠️ Überschneidung mit ${(k.conflicts || []).length} weitere${(k.conflicts || []).length === 1 ? 'n' : 'n'} Belegung(en) dieses Raums</div>` : ''}
      ${k.incomplete ? '<div class="bk-inc">Zeitfenster unvollständig – kein Konflikt-Check</div>' : ''}
      <button class="link bk-edit">bearbeiten</button>
    </div>`;
  }

  function renderRooms() {
    if (!S) return;
    const f = $('#roomStatusSel').value;
    const list = rooms().filter(r => !f || r.status === f);
    const conflictsTotal = rooms().flatMap(r => r.bookings).filter(k => (k.conflicts || []).length).length;
    $('#roomGrid').innerHTML = (conflictsTotal ? `<div class="roomwarn">⚠️ ${conflictsTotal} Belegung(en) überschneiden sich zeitlich.</div>` : '') +
      (list.map(r => {
        const st = stOf(r.status);
        return `<article class="room ${r.status}" data-id="${r.id}">
          <header class="room-h">
            <h3>🏛️ ${esc(r.name)}</h3>
            <select class="room-status" title="Status">${RSTATUS.map(x => `<option value="${x.id}" ${x.id === r.status ? 'selected' : ''}>${x.icon} ${x.name}</option>`).join('')}</select>
          </header>
          <dl class="room-d">
            <dt>Ort</dt><dd>${val(r.location)}</dd>
            <dt>Kapazität</dt><dd>${val(r.capacity)}</dd>
            <dt>Ausstattung / Notizen</dt><dd>${val(r.equipment)}</dd>
          </dl>
          <div class="room-b">
            <div class="room-bh"><b>Belegung</b> <small>${r.bookings.length}</small><button class="btn bk-add">+ Belegung</button></div>
            ${r.bookings.map(k => bookingHtml(k, r)).join('') || '<div class="empty small">Noch keine Belegung</div>'}
          </div>
          <footer class="room-f"><span class="muted small">angelegt ${esc(r.createdBy || '')}</span><button class="link room-edit">bearbeiten</button></footer>
        </article>`;
      }).join('') || `<div class="empty roomempty">Noch keine Räume eingetragen.<br>Mit „+ Raum / Ort“ einen Raum anlegen. <br><small>Es werden keine Räume automatisch übernommen.</small></div>`);

    document.querySelectorAll('#roomGrid .room').forEach(el => {
      const id = el.dataset.id;
      el.querySelector('.room-status').onchange = e => roomAct({ type: 'updateRoom', roomId: id, status: e.target.value });
      el.querySelector('.room-edit').onclick = () => openRoom(id);
      el.querySelector('.bk-add').onclick = () => openBooking(id, null);
      el.querySelectorAll('.bk').forEach(bk => bk.querySelector('.bk-edit').onclick = () => openBooking(id, bk.dataset.id));
    });
  }
  window.renderRooms = renderRooms;
  $('#roomStatusSel').onchange = () => renderRooms();

  // ---------- Raum-Dialog ----------
  function openRoom(id) {
    editRoom = id || null;
    const r = id ? rooms().find(x => x.id === id) : null;
    $('#rDlgTitle').textContent = r ? '🏛️ Raum / Ort bearbeiten' : '🏛️ Neuer Raum / Ort';
    $('#rName').value = r ? r.name : ''; $('#rLocation').value = r ? r.location : ''; $('#rCapacity').value = r ? r.capacity : '';
    $('#rEquipment').value = r ? r.equipment : ''; $('#rStatus').value = r ? r.status : 'idee';
    $('#rDelete').style.display = r ? '' : 'none'; $('#rErr').textContent = '';
    $('#roomModal').classList.remove('hidden'); $('#rName').focus();
  }
  $('#addRoomBtn').onclick = () => openRoom(null);
  $('#rClose').onclick = () => $('#roomModal').classList.add('hidden');
  $('#roomModal').onclick = e => { if (e.target.id === 'roomModal') $('#roomModal').classList.add('hidden'); };
  $('#rSave').onclick = async () => {
    const roomName = $('#rName').value.trim(); if (!roomName) return $('#rErr').textContent = 'Bitte einen Namen eingeben.';
    const p = { roomName, location: $('#rLocation').value.trim(), capacity: $('#rCapacity').value.trim(), equipment: $('#rEquipment').value.trim(), status: $('#rStatus').value };
    const r = await roomAct(editRoom ? { type: 'updateRoom', roomId: editRoom, ...p } : { type: 'addRoom', ...p });
    if (r) { $('#roomModal').classList.add('hidden'); toast('Gespeichert'); }
  };
  $('#rDelete').onclick = async () => {
    if (!editRoom || !confirm('Diesen Raum mit allen Belegungen entfernen?')) return;
    const r = await roomAct({ type: 'deleteRoom', roomId: editRoom }); if (r) $('#roomModal').classList.add('hidden');
  };

  // ---------- Belegungs-Dialog ----------
  function fillSelects() {
    const rs = $('#bRoom'); rs.innerHTML = rooms().map(r => `<option value="${r.id}">${esc(r.name)}</option>`).join('');
    const bb = $('#bBlock'); if (bb.options.length === 1) S.blocks.forEach(b => bb.add(new Option(`${b.id}. ${b.start} ${b.title}`, b.id)));
    const bc = $('#bCard');
    bc.innerHTML = '<option value="">– keine –</option>' + S.cards.slice().sort((a, b) => a.block - b.block || a.order - b.order).map(c => `<option value="${c.id}">${c.block}. ${esc(c.title)}</option>`).join('');
  }
  function openBooking(roomId, bookingId) {
    fillSelects();
    editBooking = bookingId || null; bookingRoom = roomId;
    let k = null;
    if (bookingId) for (const r of rooms()) { const f = r.bookings.find(x => x.id === bookingId); if (f) { k = f; bookingRoom = r.id; } }
    $('#bDlgTitle').textContent = k ? '🗓️ Belegung bearbeiten' : '🗓️ Neue Belegung';
    $('#bRoom').value = bookingRoom; $('#bDate').value = k ? (k.date || '') : ''; $('#bFrom').value = k ? (k.from || '') : ''; $('#bTo').value = k ? (k.to || '') : '';
    $('#bBlock').value = k && k.block ? k.block : ''; $('#bCard').value = k && k.cardId ? k.cardId : ''; $('#bNote').value = k ? k.note : '';
    $('#bDelete').style.display = k ? '' : 'none'; $('#bErr').textContent = '';
    previewConflict();
    $('#bookingModal').classList.remove('hidden');
  }
  // Vorab-Hinweis im Dialog (die verbindliche Prüfung macht der Server)
  function previewConflict() {
    const roomId = $('#bRoom').value, d = $('#bDate').value, f = $('#bFrom').value, t = $('#bTo').value;
    const box = $('#bConflict');
    const room = rooms().find(r => r.id === roomId);
    if (!room || !d || !f || !t) { box.classList.add('hidden'); return; }
    const hits = room.bookings.filter(o => o.id !== editBooking && o.date === d && o.from && o.to && f < o.to && o.from < t);
    if (hits.length) { box.textContent = `⚠️ Überschneidung: ${hits.map(slotText).join(', ')}`; box.classList.remove('hidden'); }
    else box.classList.add('hidden');
  }
  ['bRoom', 'bDate', 'bFrom', 'bTo'].forEach(id => $('#' + id).onchange = previewConflict);
  $('#bClose').onclick = () => $('#bookingModal').classList.add('hidden');
  $('#bookingModal').onclick = e => { if (e.target.id === 'bookingModal') $('#bookingModal').classList.add('hidden'); };
  $('#bSave').onclick = async () => {
    const p = { roomId: $('#bRoom').value, date: $('#bDate').value, from: $('#bFrom').value, to: $('#bTo').value,
      block: $('#bBlock').value ? +$('#bBlock').value : null, cardId: $('#bCard').value || null, note: $('#bNote').value.trim() };
    const r = await roomAct(editBooking ? { type: 'updateBooking', bookingId: editBooking, ...p } : { type: 'addBooking', ...p });
    if (r) {
      $('#bookingModal').classList.add('hidden');
      toast((r.conflicts || []).length ? '⚠️ Gespeichert – Achtung: zeitliche Überschneidung!' : 'Belegung gespeichert');
    }
  };
  $('#bDelete').onclick = async () => {
    if (!editBooking || !confirm('Diese Belegung entfernen?')) return;
    const r = await roomAct({ type: 'deleteBooking', bookingId: editBooking }); if (r) $('#bookingModal').classList.add('hidden');
  };
})();
