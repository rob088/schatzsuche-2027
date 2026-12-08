// =====================================================================
// Backend-Adapter für das Schatzsuche-Tool
//   1. Supabase (Produktion): supabase-js → RPC-Funktionen sz_* (Zugangscode
//      wird serverseitig gegen bcrypt-Hash geprüft) + Realtime-Broadcast
//      "changed" (nur Ping, keine Inhalte) + Polling-Fallback.
//   2. Lokaler Demo-Modus (wenn config.js leer ist): gleiche Logik im Browser,
//      Speicherung in localStorage, Sync zwischen Tabs per BroadcastChannel.
// Schnittstelle: SZBackend.create() → { mode, getState, action, sessionAction,
//   heartbeat, exportUebergabe, onChange }
// =====================================================================
(function () {
  const cfg = Object.assign({ SUPABASE_URL: '', SUPABASE_ANON_KEY: '', REALTIME_TOPIC: 'schatzsuche-2027' }, window.SZ_CONFIG || {});
  const STAGES = ['eingang', 'diskussion', 'entscheidung', 'uebergabe'];
  const STAGE_DE = { eingang: 'Eingang', diskussion: 'Diskussion', entscheidung: 'Entscheidung', uebergabe: 'Übergabe' };
  const OWNERS = ['Simon', 'Lara', 'Robin', 'Stella', 'Bot', ''];
  const KINDS = ['nachricht', 'idee', 'entscheidung', 'todo', 'frage'];
  const KIND_DE = { nachricht: 'Nachricht', idee: 'Idee', entscheidung: 'Entscheidung', todo: 'Todo', frage: 'Frage' };
  const nowIso = () => new Date().toISOString();
  const clean = (v, n = 4000) => String(v ?? '').slice(0, n);
  const rid = () => [...crypto.getRandomValues(new Uint8Array(5))].map(b => b.toString(16).padStart(2, '0')).join('');
  const berlin = t => t ? new Date(t).toLocaleString('de-DE', { timeZone: 'Europe/Berlin', year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';
  const berlinPad = t => t ? new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(t)).replace(',', '') .replace(/(\d\d)\.(\d\d)\.(\d{4}) (\d\d:\d\d:\d\d)/, '$1.$2.$3, $4') : '';

  // ---------------------------------------------------------------- Supabase
  function supabaseBackend() {
    const sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      realtime: { params: { eventsPerSecond: 5 } },
    });
    async function rpc(fn, args) {
      const { data, error } = await sb.rpc(fn, args);
      if (error) return { error: error.message || 'Serverfehler' };
      return data;
    }
    return {
      mode: 'supabase',
      getState: code => rpc('sz_get_state', { p_code: code }),
      action: (code, a) => rpc('sz_action', { p_code: code, p_action: a }),
      sessionAction: (code, a) => rpc('sz_session_action', { p_code: code, p_action: a }),
      heartbeat: (code, client, name) => rpc('sz_heartbeat', { p_code: code, p_client: client, p_name: name }),
      exportUebergabe: code => rpc('sz_export_uebergabe', { p_code: code }),
      roomAction: (code, a) => rpc('sz_room_action', { p_code: code, p_action: a }),
      onChange(cb) {
        // Öffentlicher Broadcast-Kanal: enthält nur {"v": <version>} – keine Inhalte.
        const ch = sb.channel(cfg.REALTIME_TOPIC, { config: { broadcast: { self: false } } });
        ch.on('broadcast', { event: 'changed' }, payload => cb(payload && payload.payload));
        ch.subscribe(status => cb({ status }));
        return () => sb.removeChannel(ch);
      },
    };
  }

  // ---------------------------------------------------------------- Lokaler Demo-Modus
  const LS = 'sz_local_db_v1';
  // Demo-Modus: akzeptiert jeden nicht-leeren Code (Daten liegen nur im eigenen Browser).
  // In Produktion prüft Supabase den Code serverseitig gegen einen bcrypt-Hash – im Repo steht kein Code/Hash.
  function localBackend() {
    let bc = null; try { bc = new BroadcastChannel('sz_local'); } catch {}
    const listeners = [];
    if (bc) bc.onmessage = () => listeners.forEach(f => f({}));
    window.addEventListener('storage', e => { if (e.key === LS) listeners.forEach(f => f({})); });

    async function load() {
      const raw = localStorage.getItem(LS);
      if (raw) return JSON.parse(raw);
      let seed;
      try { const r = await fetch('mock-seed.json', { cache: 'no-store' }); if (!r.ok) throw 0; seed = await r.json(); }
      catch { seed = { state: { version: 0, currentBlock: null, cards: [], log: [] }, blocks: [], uebergabeMeta: { sheetId: '', sheetName: '', hinweis: '' } }; }
      const db = { version: seed.state.version || 0, currentBlock: seed.state.currentBlock ?? null, blocks: seed.blocks,
        cards: seed.state.cards, log: seed.state.log.map(l => ({ ...l, kind: 'system' })), sessions: [], rooms: [], presence: {}, meta: seed.uebergabeMeta };
      localStorage.setItem(LS, JSON.stringify(db));
      return db;
    }
    function save(db, notify = true) { localStorage.setItem(LS, JSON.stringify(db)); if (notify && bc) bc.postMessage('changed'); }
    const log = (db, who, msg, kind = 'board', sid = null) => { db.log.push({ t: nowIso(), who, msg, kind, sessionId: sid }); if (db.log.length > 1000) db.log.shift(); };
    const auth = async code => String(code || '').trim() ? null : 'Falscher Zugangscode';
    const blk = (db, id) => db.blocks.find(b => b.id === id);
    const sessionJson = s => ({ ...s, startedBerlin: berlinPad(s.startedAt), endedBerlin: berlinPad(s.endedAt), entries: s.entries.slice().sort((a, b) => a.createdAt.localeCompare(b.createdAt)) });

    function boardAction(db, a) {
      const who = clean(a.name, 40) || 'Unbekannt';
      const card = a.cardId && db.cards.find(k => k.id === a.cardId);
      switch (a.type) {
        case 'addCard': {
          const k = { id: rid(), order: Date.now(), block: Number(a.block) || 2, title: clean(a.title, 200) || 'Neuer Punkt', detail: clean(a.detail), owner: OWNERS.includes(a.owner) ? a.owner : '', targetTab: clean(a.targetTab, 80), field: clean(a.field, 200), value: '', notes: '', decision: '', stage: 'eingang', source: 'Im Call ergänzt', handedAt: null, updatedBy: who, updatedAt: nowIso() };
          db.cards.push(k); log(db, who, `hat „${k.title}“ im Eingang ergänzt.`); return { ok: true, card: k };
        }
        case 'updateCard': {
          if (!card) return { error: 'Karte nicht gefunden' };
          const f = a.fields || {}, changed = [];
          for (const key of ['title', 'detail', 'notes', 'decision', 'targetTab', 'field', 'value']) if (key in f && f[key] !== card[key]) { card[key] = clean(f[key]); changed.push(key); }
          if ('owner' in f && OWNERS.includes(f.owner) && f.owner !== card.owner) { card.owner = f.owner; changed.push('owner'); }
          if ('block' in f && blk(db, Number(f.block)) && Number(f.block) !== card.block) { card.block = Number(f.block); changed.push('block'); }
          if (!changed.length) return { ok: true, nochange: true };
          card.updatedBy = who; card.updatedAt = nowIso();
          const de = { title: 'Titel', detail: 'Beschreibung', notes: 'Notizen', decision: 'Entscheidung', targetTab: 'Ziel-Tab', field: 'Feld', value: 'Wert', owner: 'Verantwortlich', block: 'Block' };
          log(db, who, `hat bei „${card.title}“ ${changed.map(c => de[c]).join(', ')} geändert.`); return { ok: true };
        }
        case 'moveCard': {
          if (!card) return { error: 'Karte nicht gefunden' };
          const to = a.stage; if (!STAGES.includes(to)) return { error: 'Unbekannte Stufe' };
          if (to === card.stage) return { ok: true, nochange: true };
          if (to === 'uebergabe' && !card.decision.trim()) return { error: 'Bitte zuerst einen Entscheidungstext eintragen, dann kann der Schatz übergeben werden.' };
          const from = card.stage; card.stage = to; card.updatedBy = who; card.updatedAt = nowIso();
          if (to === 'uebergabe') card.handedAt = nowIso(); else if (from === 'uebergabe') card.handedAt = null;
          log(db, who, to === 'uebergabe' ? `💰 Schatz geborgen: „${card.title}“ an die Bots übergeben.` : `hat „${card.title}“ von ${STAGE_DE[from]} nach ${STAGE_DE[to]} verschoben.`);
          return { ok: true };
        }
        case 'deleteCard': {
          if (!card) return { error: 'Karte nicht gefunden' };
          db.cards = db.cards.filter(k => k !== card); log(db, who, `hat „${card.title}“ entfernt.`); return { ok: true };
        }
        case 'setBlock': {
          const b = a.block === null ? null : Number(a.block);
          db.currentBlock = blk(db, b) ? b : null;
          log(db, who, db.currentBlock ? `hat die Station auf Block ${b} „${blk(db, b).title}“ gesetzt.` : 'hat die Station auf „automatisch nach Uhrzeit“ gestellt.');
          return { ok: true };
        }
        default: return { error: 'Unbekannte Aktion' };
      }
    }

    function sessionAction(db, a) {
      const who = clean(a.name, 40) || 'Unbekannt';
      let s = a.sessionId && db.sessions.find(x => x.id === a.sessionId);
      if (a.type === 'startSession') {
        const b = blk(db, Number(a.block)) ? Number(a.block) : null;
        const parts = (Array.isArray(a.participants) ? a.participants : []).map(x => clean(x, 40)).filter(x => x.trim());
        s = { id: rid(), title: clean(a.title, 200) || 'Gespräch', topic: clean(a.topic, 500), block: b, participants: parts, status: 'offen',
          startedAt: nowIso(), startedBy: who, endedAt: null, endedBy: null, summary: '', openQuestions: '', updatedAt: nowIso(), entries: [] };
        db.sessions.push(s);
        log(db, who, `💬 hat das Gespräch „${s.title}“ gestartet${b ? ` (Station ${b})` : ''}${parts.length ? ' · Teilnehmende: ' + parts.join(', ') : ''}.`, 'session', s.id);
        return { ok: true, session: sessionJson(s) };
      }
      if (a.type === 'addEntry') {
        if (!s) return { error: 'Gespräch nicht gefunden' };
        if (s.status === 'beendet') return { error: 'Dieses Gespräch ist beendet. Zum Weiterschreiben bitte wieder öffnen.' };
        const kd = KINDS.includes(a.kind) ? a.kind : 'nachricht';
        if (!String(a.body || '').trim()) return { error: 'Bitte einen Text eingeben.' };
        const e = { id: rid(), sessionId: s.id, kind: kd, body: clean(a.body), owner: clean(a.owner, 40), due: clean(a.due, 60), done: false, author: who, createdAt: nowIso(), updatedAt: nowIso() };
        e.createdBerlin = berlinPad(e.createdAt);
        s.entries.push(e); s.updatedAt = nowIso();
        log(db, who, `${KIND_DE[kd]} in „${s.title}“: ${e.body.slice(0, 140)}${e.owner ? ' · Verantwortlich: ' + e.owner : ''}${e.due ? ' · Frist: ' + e.due : ''}`, 'session', s.id);
        return { ok: true, entry: e };
      }
      if (a.type === 'updateEntry' || a.type === 'deleteEntry') {
        let e = null; for (const x of db.sessions) { const f = x.entries.find(y => y.id === a.entryId); if (f) { e = f; s = x; } }
        if (!e) return { error: 'Eintrag nicht gefunden' };
        if (a.type === 'deleteEntry') {
          s.entries = s.entries.filter(y => y !== e);
          log(db, who, `hat in „${s.title}“ einen Eintrag (${KIND_DE[e.kind]}) entfernt: ${e.body.slice(0, 100)}`, 'session', s.id);
        } else {
          if (KINDS.includes(a.kind)) e.kind = a.kind;
          if ('body' in a && String(a.body).trim()) e.body = clean(a.body);
          if ('owner' in a) e.owner = clean(a.owner, 40);
          if ('due' in a) e.due = clean(a.due, 60);
          if ('done' in a) e.done = !!a.done;
          e.updatedAt = nowIso();
          log(db, who, `hat in „${s.title}“ einen Eintrag (${KIND_DE[e.kind]}) bearbeitet: ${e.body.slice(0, 100)}${e.kind === 'todo' && e.done ? ' · ✔ erledigt' : ''}`, 'session', s.id);
        }
        s.updatedAt = nowIso();
        return { ok: true };
      }
      if (['endSession', 'reopenSession', 'updateResult'].includes(a.type)) {
        if (!s) return { error: 'Gespräch nicht gefunden' };
        if ('summary' in a) s.summary = clean(a.summary);
        if ('openQuestions' in a) s.openQuestions = clean(a.openQuestions);
        if (a.type === 'endSession') {
          if (!s.openQuestions.trim()) s.openQuestions = s.entries.filter(e => e.kind === 'frage').map(e => '• ' + e.body).join('\n');
          s.status = 'beendet'; s.endedAt = s.endedAt || nowIso(); s.endedBy = who;
          log(db, who, `🏁 hat das Gespräch „${s.title}“ beendet · ${s.entries.filter(e => e.kind === 'entscheidung').length} Entscheidung(en), ${s.entries.filter(e => e.kind === 'todo').length} Todo(s).`, 'session', s.id);
        } else if (a.type === 'reopenSession') {
          s.status = 'offen'; log(db, who, `hat das Gespräch „${s.title}“ wieder geöffnet.`, 'session', s.id);
        } else log(db, who, `hat das Ergebnis von „${s.title}“ bearbeitet.`, 'session', s.id);
        s.updatedAt = nowIso();
        return { ok: true, session: sessionJson(s) };
      }
      return { error: 'Unbekannte Aktion' };
    }


    // ----- Raummanagement (Basis) – gleiche Regeln wie sz_room_action -----
    const RSTATUS = ['idee', 'angefragt', 'wartet_freigabe', 'bestaetigt'];
    const RSTATUS_DE = { idee: 'Idee', angefragt: 'Angefragt', wartet_freigabe: 'Wartet auf Freigabe', bestaetigt: 'Bestätigt' };
    const fmtDate = d => d ? d.split('-').reverse().join('.') : '';
    function bookingConflicts(db, k) {
      if (!k.date || !k.from || !k.to) return [];
      return (db.rooms || []).flatMap(r => r.bookings).filter(o => o.id !== k.id && o.roomId === k.roomId && o.date === k.date && o.from && o.to && k.from < o.to && o.from < k.to).map(o => o.id);
    }
    function roomsJson(db) {
      return (db.rooms || []).map(r => ({ ...r, bookings: r.bookings.slice().sort((a, b) => ((a.date || '9999') + (a.from || '99')).localeCompare((b.date || '9999') + (b.from || '99')))
        .map(k => ({ ...k, conflicts: bookingConflicts(db, k), incomplete: !(k.date && k.from && k.to) })) }));
    }
    function roomAction(db, a) {
      const who = clean(a.name, 40) || 'Unbekannt';
      db.rooms = db.rooms || [];
      let r = a.roomId && db.rooms.find(x => x.id === a.roomId);
      if (a.type === 'addRoom') {
        if (!String(a.roomName || '').trim()) return { error: 'Bitte einen Namen für den Raum/Ort eingeben.' };
        r = { id: rid(), name: clean(a.roomName, 200), location: clean(a.location, 300), capacity: clean(a.capacity, 60), equipment: clean(a.equipment),
          status: RSTATUS.includes(a.status) ? a.status : 'idee', createdBy: who, createdAt: nowIso(), updatedBy: who, updatedAt: nowIso(), bookings: [] };
        db.rooms.push(r);
        log(db, who, `🏛️ hat den Raum „${r.name}“ angelegt (Status: ${RSTATUS_DE[r.status]}).`, 'room');
        return { ok: true, roomId: r.id, rooms: roomsJson(db) };
      }
      if (a.type === 'updateRoom' || a.type === 'deleteRoom') {
        if (!r) return { error: 'Raum nicht gefunden' };
        if (a.type === 'deleteRoom') { db.rooms = db.rooms.filter(x => x !== r); log(db, who, `hat den Raum „${r.name}“ entfernt.`, 'room'); }
        else {
          if (a.roomName && String(a.roomName).trim()) r.name = clean(a.roomName, 200);
          for (const f of ['location', 'capacity', 'equipment']) if (f in a) r[f] = clean(a[f]);
          if (a.status && RSTATUS.includes(a.status) && a.status !== r.status) { log(db, who, `hat den Status von Raum „${r.name}“ auf „${RSTATUS_DE[a.status]}“ gesetzt.`, 'room'); r.status = a.status; }
          r.updatedBy = who; r.updatedAt = nowIso();
        }
        return { ok: true, rooms: roomsJson(db) };
      }
      if (['addBooking', 'updateBooking', 'deleteBooking'].includes(a.type)) {
        let k = null;
        if (a.type !== 'addBooking') { for (const x of db.rooms) { const f = x.bookings.find(y => y.id === a.bookingId); if (f) { k = f; if (!r) r = x; } } if (!k) return { error: 'Belegung nicht gefunden' }; }
        if (!r) return { error: 'Raum nicht gefunden' };
        if (a.type === 'deleteBooking') {
          r.bookings = r.bookings.filter(y => y !== k); log(db, who, `hat eine Belegung von Raum „${r.name}“ entfernt.`, 'room');
          return { ok: true, rooms: roomsJson(db) };
        }
        const isNew = a.type === 'addBooking';
        const block = (isNew || 'block' in a) ? (blk(db, Number(a.block)) ? Number(a.block) : null) : k.block;
        let cid = (isNew || 'cardId' in a) ? (a.cardId || null) : k.cardId;
        if (cid && !db.cards.some(c => c.id === cid)) return { error: 'Karte nicht gefunden' };
        const date = (isNew || 'date' in a) ? (a.date || null) : k.date;
        const from = (isNew || 'from' in a) ? (a.from || null) : k.from;
        const to = (isNew || 'to' in a) ? (a.to || null) : k.to;
        if ((date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) || [from, to].some(t => t && !/^\d{2}:\d{2}$/.test(t))) return { error: 'Datum oder Uhrzeit ungültig.' };
        if (from && to && to <= from) return { error: '„bis“ muss nach „von“ liegen.' };
        if (isNew) {
          k = { id: rid(), roomId: r.id, block, cardId: cid, date, from, to, note: clean(a.note, 500), createdBy: who, createdAt: nowIso() };
          r.bookings.push(k);
        } else {
          const oldRoom = r;
          const target = a.roomId ? db.rooms.find(x => x.id === a.roomId) : r;
          Object.assign(k, { block, cardId: cid, date, from, to }); if ('note' in a) k.note = clean(a.note, 500);
          if (target !== oldRoom) { oldRoom.bookings = oldRoom.bookings.filter(y => y !== k); k.roomId = target.id; target.bookings.push(k); r = target; }
        }
        const slot = [fmtDate(date), (from || to) ? `${from || '?'}–${to || '?'} Uhr` : ''].filter(Boolean).join(' ');
        const card = cid && db.cards.find(c => c.id === cid);
        log(db, who, `🏛️ hat Raum „${r.name}“ belegt${slot ? ': ' + slot : ''}${block ? ` · Station ${block}` : ''}${card ? ` · Karte „${card.title}“` : ''}.`, 'room');
        return { ok: true, bookingId: k.id, conflicts: bookingConflicts(db, k), rooms: roomsJson(db) };
      }
      return { error: 'Unbekannte Aktion' };
    }

    function handover(db) {
      return db.cards.filter(k => k.stage === 'uebergabe').sort((a, b) => (a.handedAt || '').localeCompare(b.handedAt || '')).map(k => {
        const b = blk(db, k.block) || {};
        return { zeitstempel: k.handedAt, zeitstempelBerlin: berlin(k.handedAt), kartenId: k.id, block: `${b.id}. ${b.title || ''}`, punkt: k.title, entscheidung: k.decision, zielSheetTab: k.targetTab, feld: k.field, wert: k.value, verantwortlich: k.owner, notizen: k.notes, eingetragenVon: k.updatedBy, uebernommenInsSheet: false };
      });
    }

    return {
      mode: 'local',
      async getState(code) {
        const err = await auth(code); if (err) return { error: err };
        const db = await load();
        const pres = Object.entries(db.presence || {}).filter(([, p]) => Date.now() - p.t < 25000).map(([, p]) => p.name);
        return { version: db.version, currentBlock: db.currentBlock, cards: db.cards, log: db.log.slice(-150), blocks: db.blocks,
          presence: [...new Set(pres)], sessions: db.sessions.map(sessionJson).sort((a, b) => b.startedAt.localeCompare(a.startedAt)),
          rooms: roomsJson(db) };
      },
      async action(code, a) {
        const err = await auth(code); if (err) return { error: err };
        const db = await load(); const r = boardAction(db, a);
        if (!r.error && !r.nochange) { db.version++; save(db); } return r;
      },
      async sessionAction(code, a) {
        const err = await auth(code); if (err) return { error: err };
        const db = await load(); const r = sessionAction(db, a);
        if (!r.error) { db.version++; save(db); } return r;
      },
      async heartbeat(code, client, name) {
        const err = await auth(code); if (err) return { error: err };
        const db = await load(); db.presence = db.presence || {};
        const before = JSON.stringify(Object.values(db.presence).filter(p => Date.now() - p.t < 25000).map(p => p.name).sort());
        if (client && name) db.presence[client] = { name, t: Date.now() };
        for (const k of Object.keys(db.presence)) if (Date.now() - db.presence[k].t > 3600000) delete db.presence[k];
        const pres = [...new Set(Object.values(db.presence).filter(p => Date.now() - p.t < 25000).map(p => p.name))];
        save(db, JSON.stringify(pres.slice().sort()) !== before);
        return { presence: pres };
      },
      async roomAction(code, a) {
        const err = await auth(code); if (err) return { error: err };
        const db = await load(); const r = roomAction(db, a);
        if (!r.error) { db.version++; save(db); } return r;
      },
      async exportUebergabe(code) {
        const err = await auth(code); if (err) return { error: err };
        const db = await load();
        return { ...db.meta, exportiertAm: nowIso(), entscheidungen: handover(db) };
      },
      onChange(cb) { listeners.push(cb); return () => {}; },
    };
  }

  function unconfiguredBackend() {
    const err = { error: 'Das Tool ist noch nicht mit der Datenbank verbunden. Bitte später erneut versuchen.' };
    return { mode: 'unconfigured', getState: async () => err, action: async () => err, sessionAction: async () => err,
      roomAction: async () => err, heartbeat: async () => err, exportUebergabe: async () => err, onChange() { return () => {}; } };
  }

  window.SZBackend = {
    create() {
      const useSb = !!(cfg.SUPABASE_URL && cfg.SUPABASE_ANON_KEY && window.supabase);
      if (useSb) return supabaseBackend();
      // Auf der öffentlichen Pages-Adresse niemals still in den Demo-Modus fallen (sonst sieht jeder
      // nur seine eigenen Browser-Daten und jeder Code ginge). Demo nur lokal bzw. mit ?demo=1.
      const local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) || new URLSearchParams(location.search).get('demo') === '1';
      return local ? localBackend() : unconfiguredBackend();
    },
    csv(rows) {
      const cols = ['zeitstempel', 'zeitstempelBerlin', 'block', 'punkt', 'entscheidung', 'zielSheetTab', 'feld', 'wert', 'verantwortlich', 'notizen', 'eingetragenVon', 'kartenId'];
      const esc = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
      return '\uFEFF' + [cols.join(';'), ...rows.map(r => cols.map(c => esc(r[c])).join(';'))].join('\r\n');
    },
  };
})();
