-- =====================================================================
-- Schatzsuche 2027 – Live-Koordinationstool · Supabase-Schema (Entwurf)
-- ---------------------------------------------------------------------
-- Ersetzt den Node-Server (server.js). Grundprinzip Sicherheit:
--   * Alle Datentabellen: RLS aktiv + KEINE Policies + Rechte für anon/
--     authenticated entzogen  -> direkter Tabellenzugriff über die REST-API
--     ist unmöglich.
--   * Alle Lese-/Schreibzugriffe laufen über SECURITY-DEFINER-Funktionen
--     (RPC), die den Zugangscode prüfen. Gespeichert wird nur ein
--     bcrypt-Hash des Codes im privaten Schema sz_private (nicht über die
--     API erreichbar).
--   * Realtime: Datenbank sendet nur einen inhaltslosen "changed"-Ping
--     (Version + Zeit) über einen öffentlichen Broadcast-Kanal. Clients
--     holen danach den Stand per RPC (mit Code).
-- Idempotent: kann mehrfach ausgeführt werden.
-- =====================================================================

create schema if not exists extensions; -- auf Supabase vorhanden
create extension if not exists pgcrypto with schema extensions;

-- ---------- Rollen (auf Supabase vorhanden; lokal für Tests anlegen) ----
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin noinherit; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin noinherit; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin noinherit bypassrls; end if;
end $$;

-- ---------- Privates Schema: Zugangscode-Hash, Fehlversuche -------------
create schema if not exists sz_private;
revoke all on schema sz_private from public;

create table if not exists sz_private.access (
  id           int primary key default 1 check (id = 1),
  code_hash    text,                       -- bcrypt (pgcrypto crypt/gen_salt 'bf')
  updated_at   timestamptz not null default now()
);
insert into sz_private.access (id) values (1) on conflict do nothing;

create table if not exists sz_private.failed_attempts (
  id  bigserial primary key,
  at  timestamptz not null default now()
);
create index if not exists failed_attempts_at on sz_private.failed_attempts (at);

-- ---------- Öffentliche Datentabellen (per RLS gesperrt) ----------------
create table if not exists public.board_state (
  id             int primary key default 1 check (id = 1),
  version        bigint not null default 0,
  sessions_rev   bigint not null default 0,
  current_block  int,
  sheet_id       text not null default '',     -- wird vom Seed gesetzt (liegt nicht im Repo)
  sheet_name     text not null default '',
  hinweis        text not null default 'Von Bots manuell ins Sheet übernehmen. Leere Werte = unbekannt.',
  updated_at     timestamptz not null default now()
);
insert into public.board_state (id) values (1) on conflict do nothing;

create table if not exists public.blocks (
  id     int primary key,
  start  text not null,
  "end"  text not null,
  title  text not null,
  short  text not null,
  icon   text not null default ''
);

create table if not exists public.cards (
  id          text primary key,
  sort_order  bigint not null default 0,
  stage       text not null default 'eingang' check (stage in ('eingang','diskussion','entscheidung','uebergabe')),
  block       int not null,
  title       text not null,
  detail      text not null default '',
  owner       text not null default '',
  target_tab  text not null default '',
  field       text not null default '',
  value       text not null default '',
  notes       text not null default '',
  decision    text not null default '',
  source      text not null default '',
  handed_at   timestamptz,
  updated_by  text not null default '',
  updated_at  timestamptz not null default now()
);
create index if not exists cards_stage on public.cards (stage);

create table if not exists public.log (
  id         bigserial primary key,
  t          timestamptz not null default now(),
  who        text not null default '',
  msg        text not null default '',
  kind       text not null default 'board',   -- board | session | system
  session_id text
);
create index if not exists log_t on public.log (t);

create table if not exists public.presence (
  client_id  text primary key,
  name       text not null,
  last_seen  timestamptz not null default now()
);

-- Übergaben an die Bots: eine Zeile je Karte, die in "Übergabe" liegt
-- (wird per Trigger gepflegt, entspricht data/uebergabe.json → entscheidungen[])
create table if not exists public.handover (
  card_id        text primary key references public.cards (id) on delete cascade,
  handed_at      timestamptz,
  block_label    text not null default '',
  punkt          text not null default '',
  entscheidung   text not null default '',
  ziel_sheet_tab text not null default '',
  feld           text not null default '',
  wert           text not null default '',
  verantwortlich text not null default '',
  notizen        text not null default '',
  eingetragen_von text not null default '',
  uebernommen_ins_sheet boolean not null default false
);

-- ---------- NEU: Gespräch / Planung -------------------------------------
create table if not exists public.sessions (
  id             text primary key,
  title          text not null,
  topic          text not null default '',
  block          int,
  participants   text[] not null default '{}',
  status         text not null default 'offen' check (status in ('offen','beendet')),
  started_at     timestamptz not null default now(),
  started_by     text not null default '',
  ended_at       timestamptz,
  ended_by       text,
  summary        text not null default '',   -- Zusammenfassung
  open_questions text not null default '',   -- offene Fragen
  updated_at     timestamptz not null default now()
);

create table if not exists public.session_entries (
  id          text primary key,
  session_id  text not null references public.sessions (id) on delete cascade,
  kind        text not null check (kind in ('nachricht','idee','entscheidung','todo','frage')),
  body        text not null,
  owner       text not null default '',      -- Verantwortlich (Todo/Entscheidung)
  due         text not null default '',      -- Frist (Todo), freier Text oder Datum
  done        boolean not null default false,
  author      text not null default '',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists session_entries_session on public.session_entries (session_id, created_at);


-- ---------- NEU (Basis): Raummanagement -----------------------------------
-- Räume/Orte werden NICHT vorbefüllt (nichts erfinden). Leere Felder = unbekannt.
create table if not exists public.rooms (
  id           text primary key,
  name         text not null,
  location     text not null default '',   -- Ort / Adresse
  capacity     text not null default '',   -- Kapazität (freier Text, z. B. "120")
  equipment    text not null default '',   -- Ausstattung / Notizen
  status       text not null default 'idee' check (status in ('idee','angefragt','wartet_freigabe','bestaetigt')),
  created_by   text not null default '',
  created_at   timestamptz not null default now(),
  updated_by   text not null default '',
  updated_at   timestamptz not null default now()
);

-- Belegung: Raum ↔ Station der Schatzkarte und/oder Karte ↔ Zeitfenster (Datum + von–bis, Europe/Berlin)
create table if not exists public.room_bookings (
  id           text primary key,
  room_id      text not null references public.rooms (id) on delete cascade,
  block        int,
  card_id      text references public.cards (id) on delete set null,
  slot_date    date,
  time_from    time,
  time_to      time,
  note         text not null default '',
  created_by   text not null default '',
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists room_bookings_room on public.room_bookings (room_id, slot_date);

-- ---------- Sperren: RLS an, keine Policies, Rechte entziehen -----------
do $$ declare t text; begin
  foreach t in array array['board_state','blocks','cards','log','presence','handover','sessions','session_entries','rooms','room_bookings'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
  end loop;
end $$;
revoke all on schema sz_private from public, anon, authenticated;
revoke all on all tables in schema sz_private from public, anon, authenticated;
revoke all on all sequences in schema public from public, anon, authenticated;

-- ---------- Hilfsfunktionen ----------------------------------------------
create or replace function public.sz__iso(t timestamptz) returns text
language sql immutable as $$
  select case when t is null then null
    else to_char(t at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') end
$$;

create or replace function public.sz__berlin(t timestamptz) returns text
language sql immutable as $$
  select case when t is null then ''
    else to_char(t at time zone 'Europe/Berlin', 'DD.MM.YYYY, HH24:MI:SS') end
$$;

create or replace function public.sz__clean(v text, n int default 4000) returns text
language sql immutable as $$ select left(coalesce(v, ''), n) $$;

create or replace function public.sz__id() returns text
language sql volatile as $$ select encode(extensions.gen_random_bytes(5), 'hex') $$;

-- Zugangscode prüfen (bcrypt).
-- Rückgabe: NULL = ok, sonst Fehlertext.
-- Bremse gegen Durchprobieren: max. 30 Fehlversuche in 10 Minuten.
-- Wichtig: Die RPCs geben bei falschem Code ein JSON {"error": ...} zurück statt
-- eine Exception zu werfen – sonst würde die Transaktion (und damit der
-- Fehlversuch-Zähler) zurückgerollt.
create or replace function public.sz__auth_error(p_code text) returns text
language plpgsql security definer set search_path = '' as $$
declare h text; fails int;
begin
  delete from sz_private.failed_attempts where at < now() - interval '1 day';
  select count(*) into fails from sz_private.failed_attempts where at > now() - interval '10 minutes';
  if fails >= 30 then
    return 'Zu viele Fehlversuche. Bitte 10 Minuten warten.';
  end if;
  select code_hash into h from sz_private.access where id = 1;
  if h is null or p_code is null or p_code = '' or extensions.crypt(p_code, h) <> h then
    insert into sz_private.failed_attempts default values;
    return 'Falscher Zugangscode';
  end if;
  return null;
end $$;

-- Zugangscode setzen/ändern (nur im SQL-Editor als postgres ausführen)
create or replace function sz_private.set_access_code(p_code text) returns text
language plpgsql security definer set search_path = '' as $$
begin
  if length(coalesce(p_code, '')) < 8 then raise exception 'Zugangscode zu kurz (mind. 8 Zeichen)'; end if;
  update sz_private.access set code_hash = extensions.crypt(p_code, extensions.gen_salt('bf', 10)), updated_at = now() where id = 1;
  delete from sz_private.failed_attempts;
  return 'Zugangscode gesetzt';
end $$;

-- Version hochzählen + inhaltslosen Realtime-Ping senden
create or replace function public.sz__bump(p_sessions boolean default false) returns bigint
language plpgsql security definer set search_path = '' as $$
declare v bigint;
begin
  update public.board_state
     set version = version + 1,
         sessions_rev = sessions_rev + case when p_sessions then 1 else 0 end,
         updated_at = now()
   where id = 1
  returning version into v;
  -- Nur "es hat sich etwas geändert" + Versionsnummer, keine Inhalte.
  -- realtime.send existiert nur auf Supabase; lokal (plain Postgres) wird übersprungen.
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'realtime' and p.proname = 'send') then
    begin
      execute 'select realtime.send($1, $2, $3, $4)'
        using jsonb_build_object('v', v), 'changed', 'schatzsuche-2027', false;
    exception when others then null;
    end;
  end if;
  return v;
end $$;

create or replace function public.sz__log(p_who text, p_msg text, p_kind text default 'board', p_session text default null) returns void
language sql security definer set search_path = '' as $$
  insert into public.log (who, msg, kind, session_id) values (public.sz__clean(p_who, 40), p_msg, p_kind, p_session)
$$;

-- ---------- Übergabe-Tabelle synchron halten ------------------------------
create or replace function public.sz__sync_handover() returns trigger
language plpgsql security definer set search_path = '' as $$
declare b record;
begin
  if new.stage = 'uebergabe' then
    select * into b from public.blocks where id = new.block;
    insert into public.handover as h (card_id, handed_at, block_label, punkt, entscheidung, ziel_sheet_tab, feld, wert, verantwortlich, notizen, eingetragen_von)
    values (new.id, new.handed_at, coalesce(b.id::text || '. ' || b.title, new.block::text || '. '), new.title, new.decision, new.target_tab, new.field, new.value, new.owner, new.notes, new.updated_by)
    on conflict (card_id) do update set handed_at = excluded.handed_at, block_label = excluded.block_label, punkt = excluded.punkt,
      entscheidung = excluded.entscheidung, ziel_sheet_tab = excluded.ziel_sheet_tab, feld = excluded.feld, wert = excluded.wert,
      verantwortlich = excluded.verantwortlich, notizen = excluded.notizen, eingetragen_von = excluded.eingetragen_von;
  else
    delete from public.handover where card_id = new.id;
  end if;
  return null;
end $$;
drop trigger if exists cards_sync_handover on public.cards;
create trigger cards_sync_handover after insert or update on public.cards
  for each row execute function public.sz__sync_handover();

-- ---------- JSON-Bausteine ------------------------------------------------
create or replace function public.sz__card_json(c public.cards) returns jsonb
language sql stable as $$
  select jsonb_build_object(
    'id', c.id, 'order', c.sort_order, 'stage', c.stage, 'notes', c.notes, 'decision', c.decision,
    'value', c.value, 'handedAt', public.sz__iso(c.handed_at), 'updatedBy', c.updated_by, 'updatedAt', public.sz__iso(c.updated_at),
    'block', c.block, 'title', c.title, 'detail', c.detail, 'owner', c.owner, 'targetTab', c.target_tab,
    'field', c.field, 'source', c.source)
$$;

create or replace function public.sz__handover_json() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'zeitstempel', public.sz__iso(h.handed_at),
      'zeitstempelBerlin', case when h.handed_at is null then '' else
         -- wie toLocaleString('de-DE'): 7.12.2026, 19:53:03
         regexp_replace(to_char(h.handed_at at time zone 'Europe/Berlin', 'FMDD.FMMM.YYYY, HH24:MI:SS'), '^0', '') end,
      'kartenId', h.card_id, 'block', h.block_label, 'punkt', h.punkt, 'entscheidung', h.entscheidung,
      'zielSheetTab', h.ziel_sheet_tab, 'feld', h.feld, 'wert', h.wert, 'verantwortlich', h.verantwortlich,
      'notizen', h.notizen, 'eingetragenVon', h.eingetragen_von, 'uebernommenInsSheet', h.uebernommen_ins_sheet)
    order by h.handed_at nulls last, h.card_id), '[]'::jsonb)
  from public.handover h
$$;

create or replace function public.sz__entry_json(e public.session_entries) returns jsonb
language sql stable as $$
  select jsonb_build_object('id', e.id, 'sessionId', e.session_id, 'kind', e.kind, 'body', e.body, 'owner', e.owner,
    'due', e.due, 'done', e.done, 'author', e.author, 'createdAt', public.sz__iso(e.created_at),
    'createdBerlin', public.sz__berlin(e.created_at), 'updatedAt', public.sz__iso(e.updated_at))
$$;

create or replace function public.sz__session_json(s public.sessions) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', s.id, 'title', s.title, 'topic', s.topic, 'block', s.block,
    'participants', to_jsonb(s.participants), 'status', s.status,
    'startedAt', public.sz__iso(s.started_at), 'startedBerlin', public.sz__berlin(s.started_at), 'startedBy', s.started_by,
    'endedAt', public.sz__iso(s.ended_at), 'endedBerlin', public.sz__berlin(s.ended_at), 'endedBy', s.ended_by,
    'summary', s.summary, 'openQuestions', s.open_questions, 'updatedAt', public.sz__iso(s.updated_at),
    'entries', coalesce((select jsonb_agg(public.sz__entry_json(e) order by e.created_at, e.id)
                         from public.session_entries e where e.session_id = s.id), '[]'::jsonb))
$$;

-- =====================================================================
-- RPC: sz_get_state – kompletter Stand (Board + Logbuch + Gespräche)
-- =====================================================================
create or replace function public.sz_get_state(p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare st public.board_state; auth_err text;
begin
  auth_err := public.sz__auth_error(p_code);
  if auth_err is not null then return jsonb_build_object('error', auth_err); end if;
  select * into st from public.board_state where id = 1;
  return jsonb_build_object(
    'version', st.version,
    'sessionsRev', st.sessions_rev,
    'currentBlock', st.current_block,
    'cards', coalesce((select jsonb_agg(public.sz__card_json(c) order by c.sort_order, c.id) from public.cards c), '[]'::jsonb),
    'log', coalesce((select jsonb_agg(jsonb_build_object('t', public.sz__iso(l.t), 'who', l.who, 'msg', l.msg, 'kind', l.kind, 'sessionId', l.session_id) order by l.id)
                     from (select * from public.log order by id desc limit 150) l), '[]'::jsonb),
    'blocks', coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'start', b.start, 'end', b."end", 'title', b.title, 'short', b.short, 'icon', b.icon) order by b.id) from public.blocks b), '[]'::jsonb),
    'presence', coalesce((select jsonb_agg(distinct p.name) from public.presence p where p.last_seen > now() - interval '25 seconds'), '[]'::jsonb),
    'sessions', coalesce((select jsonb_agg(public.sz__session_json(s) order by s.started_at desc) from public.sessions s), '[]'::jsonb),
    'rooms', public.sz__rooms_json()
  );
end $$;

-- =====================================================================
-- RPC: sz_heartbeat – "An Bord"-Anzeige (Presence ohne Realtime-Presence)
-- =====================================================================
create or replace function public.sz_heartbeat(p_code text, p_client text, p_name text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare auth_err text;
begin
  auth_err := public.sz__auth_error(p_code);
  if auth_err is not null then return jsonb_build_object('error', auth_err); end if;
  if coalesce(p_client, '') <> '' and coalesce(p_name, '') <> '' then
    insert into public.presence (client_id, name, last_seen) values (public.sz__clean(p_client, 64), public.sz__clean(p_name, 40), now())
    on conflict (client_id) do update set name = excluded.name, last_seen = now();
  end if;
  delete from public.presence where last_seen < now() - interval '1 hour';
  return jsonb_build_object('presence', coalesce((select jsonb_agg(distinct p.name) from public.presence p where p.last_seen > now() - interval '25 seconds'), '[]'::jsonb));
end $$;

-- =====================================================================
-- RPC: sz_action – Board-Aktionen (1:1 Port von server.js act())
-- =====================================================================
create or replace function public.sz_action(p_code text, p_action jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a jsonb := coalesce(p_action, '{}'::jsonb);
  typ text := a ->> 'type';
  who text := coalesce(nullif(public.sz__clean(a ->> 'name', 40), ''), 'Unbekannt');
  card public.cards;
  f jsonb;
  changed text[] := '{}';
  k text; nv text;
  auth_err text;
  stages text[] := array['eingang','diskussion','entscheidung','uebergabe'];
  stage_de jsonb := '{"eingang":"Eingang","diskussion":"Diskussion","entscheidung":"Entscheidung","uebergabe":"Übergabe"}';
  owners text[] := array['Simon','Lara','Robin','Stella','Bot',''];
  de jsonb := '{"title":"Titel","detail":"Beschreibung","notes":"Notizen","decision":"Entscheidung","targetTab":"Ziel-Tab","field":"Feld","value":"Wert","owner":"Verantwortlich","block":"Block"}';
  colmap jsonb := '{"title":"title","detail":"detail","notes":"notes","decision":"decision","targetTab":"target_tab","field":"field","value":"value"}';
  to_stage text; from_stage text; b int; nid text; res jsonb;
begin
  auth_err := public.sz__auth_error(p_code);
  if auth_err is not null then return jsonb_build_object('error', auth_err); end if;
  if a ? 'cardId' and coalesce(a ->> 'cardId', '') <> '' then
    select * into card from public.cards where id = a ->> 'cardId' for update;
  end if;

  if typ = 'addCard' then
    nid := public.sz__id();
    b := case when (a ->> 'block') ~ '^\d+$' then (a ->> 'block')::int else 0 end;
    if b = 0 then b := 2; end if;
    insert into public.cards (id, sort_order, block, title, detail, owner, target_tab, field, source, updated_by)
    values (nid, (extract(epoch from clock_timestamp()) * 1000)::bigint, b,
            coalesce(nullif(public.sz__clean(a ->> 'title', 200), ''), 'Neuer Punkt'),
            public.sz__clean(a ->> 'detail'),
            case when (a ->> 'owner') = any (owners) then a ->> 'owner' else '' end,
            public.sz__clean(a ->> 'targetTab', 80), public.sz__clean(a ->> 'field', 200), 'Im Call ergänzt', who)
    returning * into card;
    perform public.sz__log(who, format('hat „%s“ im Eingang ergänzt.', card.title));
    perform public.sz__bump();
    return jsonb_build_object('ok', true, 'card', public.sz__card_json(card));

  elsif typ = 'updateCard' then
    if card.id is null then return jsonb_build_object('error', 'Karte nicht gefunden'); end if;
    f := coalesce(a -> 'fields', '{}'::jsonb);
    foreach k in array array['title','detail','notes','decision','targetTab','field','value'] loop
      if f ? k then
        nv := public.sz__clean(f ->> k);
        if nv is distinct from (to_jsonb(card) ->> (colmap ->> k)) then
          execute format('update public.cards set %I = $1 where id = $2', colmap ->> k) using nv, card.id;
          changed := array_append(changed, k);
        end if;
      end if;
    end loop;
    if f ? 'owner' and (f ->> 'owner') = any (owners) and (f ->> 'owner') is distinct from card.owner then
      update public.cards set owner = f ->> 'owner' where id = card.id; changed := array_append(changed, 'owner');
    end if;
    if f ? 'block' and (f ->> 'block') ~ '^\d+$' and exists (select 1 from public.blocks where id = (f ->> 'block')::int)
       and (f ->> 'block')::int <> card.block then
      update public.cards set block = (f ->> 'block')::int where id = card.id; changed := array_append(changed, 'block');
    end if;
    if coalesce(array_length(changed, 1), 0) = 0 then return jsonb_build_object('ok', true); end if;
    update public.cards set updated_by = who, updated_at = now() where id = card.id;
    select * into card from public.cards where id = card.id;
    perform public.sz__log(who, format('hat bei „%s“ %s geändert.', card.title,
      (select string_agg(de ->> x, ', ' order by o) from unnest(changed) with ordinality u(x, o))));
    perform public.sz__bump();
    return jsonb_build_object('ok', true);

  elsif typ = 'moveCard' then
    if card.id is null then return jsonb_build_object('error', 'Karte nicht gefunden'); end if;
    to_stage := a ->> 'stage';
    if to_stage is null or not (to_stage = any (stages)) then return jsonb_build_object('error', 'Unbekannte Stufe'); end if;
    if to_stage = card.stage then return jsonb_build_object('ok', true); end if;
    if to_stage = 'uebergabe' and btrim(card.decision) = '' then
      return jsonb_build_object('error', 'Bitte zuerst einen Entscheidungstext eintragen, dann kann der Schatz übergeben werden.');
    end if;
    from_stage := card.stage;
    update public.cards set stage = to_stage, updated_by = who, updated_at = now(),
      handed_at = case when to_stage = 'uebergabe' then now() when from_stage = 'uebergabe' then null else handed_at end
    where id = card.id;
    perform public.sz__log(who, case when to_stage = 'uebergabe'
      then format('💰 Schatz geborgen: „%s“ an die Bots übergeben.', card.title)
      else format('hat „%s“ von %s nach %s verschoben.', card.title, stage_de ->> from_stage, stage_de ->> to_stage) end);
    perform public.sz__bump();
    return jsonb_build_object('ok', true);

  elsif typ = 'deleteCard' then
    if card.id is null then return jsonb_build_object('error', 'Karte nicht gefunden'); end if;
    delete from public.cards where id = card.id;
    perform public.sz__log(who, format('hat „%s“ entfernt.', card.title));
    perform public.sz__bump();
    return jsonb_build_object('ok', true);

  elsif typ = 'setBlock' then
    b := case when (a ->> 'block') ~ '^\d+$' then (a ->> 'block')::int end;
    if not exists (select 1 from public.blocks where id = b) then b := null; end if;
    update public.board_state set current_block = b where id = 1;
    perform public.sz__log(who, case when b is not null
      then format('hat die Station auf Block %s „%s“ gesetzt.', b, (select title from public.blocks where id = b))
      else 'hat die Station auf „automatisch nach Uhrzeit“ gestellt.' end);
    perform public.sz__bump();
    return jsonb_build_object('ok', true);

  else
    return jsonb_build_object('error', 'Unbekannte Aktion');
  end if;
end $$;

-- =====================================================================
-- RPC: sz_export_uebergabe – entspricht /api/export.json (uebergabe.json)
-- =====================================================================
create or replace function public.sz_export_uebergabe(p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare st public.board_state; auth_err text;
begin
  auth_err := public.sz__auth_error(p_code);
  if auth_err is not null then return jsonb_build_object('error', auth_err); end if;
  select * into st from public.board_state where id = 1;
  return jsonb_build_object('sheetId', st.sheet_id, 'sheetName', st.sheet_name, 'hinweis', st.hinweis,
    'exportiertAm', public.sz__iso(now()), 'entscheidungen', public.sz__handover_json());
end $$;

-- =====================================================================
-- RPC: sz_session_action – Gespräch / Planung
--   startSession  {title, topic, block, participants[]}
--   addEntry      {sessionId, kind: nachricht|idee|entscheidung|todo|frage, body, owner, due}
--   updateEntry   {entryId, body?, owner?, due?, done?, kind?}
--   deleteEntry   {entryId}
--   endSession    {sessionId, summary, openQuestions}
--   reopenSession {sessionId}
--   updateResult  {sessionId, summary?, openQuestions?}
-- Jeder Start, Eintrag und jedes Ende wird automatisch mit Zeitstempel
-- (Europe/Berlin in der Anzeige) ins Logbuch geschrieben.
-- =====================================================================
create or replace function public.sz_session_action(p_code text, p_action jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a jsonb := coalesce(p_action, '{}'::jsonb);
  typ text := a ->> 'type';
  who text := coalesce(nullif(public.sz__clean(a ->> 'name', 40), ''), 'Unbekannt');
  s public.sessions; e public.session_entries;
  auth_err text;
  kinds text[] := array['nachricht','idee','entscheidung','todo','frage'];
  kind_de jsonb := '{"nachricht":"Nachricht","idee":"Idee","entscheidung":"Entscheidung","todo":"Todo","frage":"Frage"}';
  nid text; b int; parts text[]; kd text; n int;
begin
  auth_err := public.sz__auth_error(p_code);
  if auth_err is not null then return jsonb_build_object('error', auth_err); end if;

  if typ = 'startSession' then
    b := case when (a ->> 'block') ~ '^\d+$' then (a ->> 'block')::int end;
    if not exists (select 1 from public.blocks where id = b) then b := null; end if;
    select coalesce(array_agg(public.sz__clean(x, 40)), '{}') into parts
      from jsonb_array_elements_text(case when jsonb_typeof(a -> 'participants') = 'array' then a -> 'participants' else '[]'::jsonb end) x
     where btrim(x) <> '';
    nid := public.sz__id();
    insert into public.sessions (id, title, topic, block, participants, started_by)
    values (nid, coalesce(nullif(public.sz__clean(a ->> 'title', 200), ''), 'Gespräch'), public.sz__clean(a ->> 'topic', 500), b, parts, who)
    returning * into s;
    perform public.sz__log(who, format('💬 hat das Gespräch „%s“ gestartet%s%s.', s.title,
      case when b is not null then format(' (Station %s)', b) else '' end,
      case when coalesce(array_length(parts, 1), 0) > 0 then ' · Teilnehmende: ' || array_to_string(parts, ', ') else '' end), 'session', s.id);
    perform public.sz__bump(true);
    return jsonb_build_object('ok', true, 'session', public.sz__session_json(s));
  end if;

  if typ in ('addEntry') then
    select * into s from public.sessions where id = a ->> 'sessionId' for update;
    if s.id is null then return jsonb_build_object('error', 'Gespräch nicht gefunden'); end if;
    if s.status = 'beendet' then return jsonb_build_object('error', 'Dieses Gespräch ist beendet. Zum Weiterschreiben bitte wieder öffnen.'); end if;
    kd := a ->> 'kind'; if kd is null or not (kd = any (kinds)) then kd := 'nachricht'; end if;
    if btrim(coalesce(a ->> 'body', '')) = '' then return jsonb_build_object('error', 'Bitte einen Text eingeben.'); end if;
    nid := public.sz__id();
    insert into public.session_entries (id, session_id, kind, body, owner, due, author)
    values (nid, s.id, kd, public.sz__clean(a ->> 'body'), public.sz__clean(a ->> 'owner', 40), public.sz__clean(a ->> 'due', 60), who)
    returning * into e;
    update public.sessions set updated_at = now() where id = s.id;
    perform public.sz__log(who, format('%s in „%s“: %s%s%s', kind_de ->> kd, s.title, left(e.body, 140),
      case when e.owner <> '' then ' · Verantwortlich: ' || e.owner else '' end,
      case when e.due <> '' then ' · Frist: ' || e.due else '' end), 'session', s.id);
    perform public.sz__bump(true);
    return jsonb_build_object('ok', true, 'entry', public.sz__entry_json(e));
  end if;

  if typ in ('updateEntry', 'deleteEntry') then
    select * into e from public.session_entries where id = a ->> 'entryId' for update;
    if e.id is null then return jsonb_build_object('error', 'Eintrag nicht gefunden'); end if;
    select * into s from public.sessions where id = e.session_id;
    if typ = 'deleteEntry' then
      delete from public.session_entries where id = e.id;
      perform public.sz__log(who, format('hat in „%s“ einen Eintrag (%s) entfernt: %s', s.title, kind_de ->> e.kind, left(e.body, 100)), 'session', s.id);
    else
      if a ? 'kind' and (a ->> 'kind') = any (kinds) then e.kind := a ->> 'kind'; end if;
      if a ? 'body' and btrim(a ->> 'body') <> '' then e.body := public.sz__clean(a ->> 'body'); end if;
      if a ? 'owner' then e.owner := public.sz__clean(a ->> 'owner', 40); end if;
      if a ? 'due' then e.due := public.sz__clean(a ->> 'due', 60); end if;
      if a ? 'done' then e.done := coalesce((a ->> 'done')::boolean, false); end if;
      update public.session_entries set kind = e.kind, body = e.body, owner = e.owner, due = e.due, done = e.done, updated_at = now() where id = e.id;
      perform public.sz__log(who, format('hat in „%s“ einen Eintrag (%s) bearbeitet: %s%s', s.title, kind_de ->> e.kind, left(e.body, 100),
        case when e.kind = 'todo' then case when e.done then ' · ✔ erledigt' else '' end else '' end), 'session', s.id);
    end if;
    update public.sessions set updated_at = now() where id = s.id;
    perform public.sz__bump(true);
    return jsonb_build_object('ok', true);
  end if;

  if typ in ('endSession', 'reopenSession', 'updateResult') then
    select * into s from public.sessions where id = a ->> 'sessionId' for update;
    if s.id is null then return jsonb_build_object('error', 'Gespräch nicht gefunden'); end if;
    if a ? 'summary' then s.summary := public.sz__clean(a ->> 'summary'); end if;
    if a ? 'openQuestions' then s.open_questions := public.sz__clean(a ->> 'openQuestions'); end if;
    if typ = 'endSession' then
      -- Offene Fragen aus Einträgen vom Typ "frage" automatisch ergänzen, falls Feld leer
      if btrim(s.open_questions) = '' then
        select string_agg('• ' || body, E'\n' order by created_at) into s.open_questions
          from public.session_entries where session_id = s.id and kind = 'frage';
        s.open_questions := coalesce(s.open_questions, '');
      end if;
      update public.sessions set status = 'beendet', ended_at = coalesce(ended_at, now()), ended_by = who,
        summary = s.summary, open_questions = s.open_questions, updated_at = now() where id = s.id returning * into s;
      select count(*) into n from public.session_entries where session_id = s.id and kind = 'entscheidung';
      perform public.sz__log(who, format('🏁 hat das Gespräch „%s“ beendet · %s Entscheidung(en), %s Todo(s).', s.title, n,
        (select count(*) from public.session_entries where session_id = s.id and kind = 'todo')), 'session', s.id);
    elsif typ = 'reopenSession' then
      update public.sessions set status = 'offen', updated_at = now() where id = s.id returning * into s;
      perform public.sz__log(who, format('hat das Gespräch „%s“ wieder geöffnet.', s.title), 'session', s.id);
    else
      update public.sessions set summary = s.summary, open_questions = s.open_questions, updated_at = now() where id = s.id returning * into s;
      perform public.sz__log(who, format('hat das Ergebnis von „%s“ bearbeitet.', s.title), 'session', s.id);
    end if;
    perform public.sz__bump(true);
    return jsonb_build_object('ok', true, 'session', public.sz__session_json(s));
  end if;

  return jsonb_build_object('error', 'Unbekannte Aktion');
end $$;

-- =====================================================================
-- RPC: sz_sheets_export – für das Google Apps Script (Sheets-Sync)
-- Liefert flache Zeilen für die Tabs Sitzungen, Einträge, Entscheidungen, Todos.
-- =====================================================================
create or replace function public.sz_sheets_export(p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare auth_err text;
begin
  auth_err := public.sz__auth_error(p_code);
  if auth_err is not null then return jsonb_build_object('error', auth_err); end if;
  return jsonb_build_object(
    'exportiertAm', public.sz__iso(now()),
    'sitzungen', coalesce((select jsonb_agg(jsonb_build_object(
        'id', s.id, 'titel', s.title, 'thema', s.topic,
        'station', coalesce((select b.id || '. ' || b.title from public.blocks b where b.id = s.block), ''),
        'teilnehmende', array_to_string(s.participants, ', '), 'status', s.status,
        'startBerlin', public.sz__berlin(s.started_at), 'gestartetVon', s.started_by,
        'endeBerlin', public.sz__berlin(s.ended_at), 'beendetVon', coalesce(s.ended_by, ''),
        'zusammenfassung', s.summary,
        'entscheidungen', coalesce((select string_agg('• ' || e.body, E'\n' order by e.created_at) from public.session_entries e where e.session_id = s.id and e.kind = 'entscheidung'), ''),
        'todos', coalesce((select string_agg('• ' || e.body || case when e.owner <> '' then ' – ' || e.owner else '' end || case when e.due <> '' then ' – Frist: ' || e.due else '' end || case when e.done then ' ✔' else '' end, E'\n' order by e.created_at) from public.session_entries e where e.session_id = s.id and e.kind = 'todo'), ''),
        'offeneFragen', s.open_questions,
        'aktualisiertBerlin', public.sz__berlin(s.updated_at)) order by s.started_at) from public.sessions s), '[]'::jsonb),
    'eintraege', coalesce((select jsonb_agg(jsonb_build_object(
        'id', e.id, 'sitzungId', e.session_id, 'sitzung', s.title, 'typ', e.kind, 'text', e.body,
        'verantwortlich', e.owner, 'frist', e.due, 'erledigt', case when e.kind = 'todo' then case when e.done then 'ja' else 'nein' end else '' end,
        'autor', e.author, 'zeitBerlin', public.sz__berlin(e.created_at), 'aktualisiertBerlin', public.sz__berlin(e.updated_at))
        order by e.created_at, e.id) from public.session_entries e join public.sessions s on s.id = e.session_id), '[]'::jsonb),
    'entscheidungen', coalesce((select jsonb_agg(jsonb_build_object(
        'id', e.id, 'sitzungId', e.session_id, 'sitzung', s.title, 'entscheidung', e.body, 'verantwortlich', e.owner,
        'autor', e.author, 'zeitBerlin', public.sz__berlin(e.created_at))
        order by e.created_at, e.id) from public.session_entries e join public.sessions s on s.id = e.session_id where e.kind = 'entscheidung'), '[]'::jsonb),
    'todos', coalesce((select jsonb_agg(jsonb_build_object(
        'id', e.id, 'sitzungId', e.session_id, 'sitzung', s.title, 'todo', e.body, 'verantwortlich', e.owner, 'frist', e.due,
        'erledigt', case when e.done then 'ja' else 'nein' end, 'autor', e.author, 'zeitBerlin', public.sz__berlin(e.created_at))
        order by e.created_at, e.id) from public.session_entries e join public.sessions s on s.id = e.session_id where e.kind = 'todo'), '[]'::jsonb)
  );
end $$;


-- ---------- Raummanagement: JSON + Konflikt-Hinweis -------------------------
-- Konflikt = gleicher Raum, gleiches Datum, überschneidende Zeitfenster.
-- Fehlt bei einer Belegung Datum oder eine Uhrzeit, gibt es keinen Konflikt-Hinweis
-- (stattdessen "Zeitfenster unvollständig").
create or replace function public.sz__rooms_json() returns jsonb
language sql stable security definer set search_path = '' as $$
  with bk as (
    select b.*, r.name as room_name,
      (select coalesce(jsonb_agg(o.id order by o.time_from), '[]'::jsonb)
         from public.room_bookings o
        where o.room_id = b.room_id and o.id <> b.id
          and b.slot_date is not null and o.slot_date = b.slot_date
          and b.time_from is not null and b.time_to is not null and o.time_from is not null and o.time_to is not null
          and b.time_from < o.time_to and o.time_from < b.time_to) as conflicts
    from public.room_bookings b join public.rooms r on r.id = b.room_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', r.id, 'name', r.name, 'location', r.location, 'capacity', r.capacity, 'equipment', r.equipment, 'status', r.status,
      'createdBy', r.created_by, 'createdAt', public.sz__iso(r.created_at), 'updatedBy', r.updated_by, 'updatedAt', public.sz__iso(r.updated_at),
      'bookings', coalesce((select jsonb_agg(jsonb_build_object(
          'id', k.id, 'roomId', k.room_id, 'block', k.block, 'cardId', k.card_id,
          'date', to_char(k.slot_date, 'YYYY-MM-DD'), 'from', to_char(k.time_from, 'HH24:MI'), 'to', to_char(k.time_to, 'HH24:MI'),
          'note', k.note, 'createdBy', k.created_by, 'createdAt', public.sz__iso(k.created_at),
          'conflicts', k.conflicts,
          'incomplete', (k.slot_date is null or k.time_from is null or k.time_to is null))
          order by k.slot_date nulls last, k.time_from nulls last, k.created_at) from bk k where k.room_id = r.id), '[]'::jsonb))
    order by r.created_at, r.name), '[]'::jsonb)
  from public.rooms r
$$;

-- =====================================================================
-- RPC: sz_room_action – Raummanagement (Basis)
--   addRoom       {roomName, location, capacity, equipment, status, name=<wer>}
--   updateRoom    {roomId, roomName?, location?, capacity?, equipment?, status?, name=<wer>}
--   deleteRoom    {roomId}
--   addBooking    {roomId, block?, cardId?, date? YYYY-MM-DD, from? HH:MM, to? HH:MM, note?}
--   updateBooking {bookingId, ...}
--   deleteBooking {bookingId}
-- =====================================================================
create or replace function public.sz_room_action(p_code text, p_action jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a jsonb := coalesce(p_action, '{}'::jsonb);
  typ text := a ->> 'type';
  who text := coalesce(nullif(public.sz__clean(a ->> 'name', 40), ''), 'Unbekannt');
  auth_err text;
  r public.rooms; k public.room_bookings;
  statuses text[] := array['idee','angefragt','wartet_freigabe','bestaetigt'];
  status_de jsonb := '{"idee":"Idee","angefragt":"Angefragt","wartet_freigabe":"Wartet auf Freigabe","bestaetigt":"Bestätigt"}';
  nid text; b int; cid text; d date; tf time; tt time; conflicts jsonb; slot_txt text;
begin
  auth_err := public.sz__auth_error(p_code);
  if auth_err is not null then return jsonb_build_object('error', auth_err); end if;

  if typ = 'addRoom' then
    if btrim(coalesce(a ->> 'roomName', '')) = '' then return jsonb_build_object('error', 'Bitte einen Namen für den Raum/Ort eingeben.'); end if;
    nid := public.sz__id();
    insert into public.rooms (id, name, location, capacity, equipment, status, created_by, updated_by)
    values (nid, public.sz__clean(a ->> 'roomName', 200), public.sz__clean(a ->> 'location', 300), public.sz__clean(a ->> 'capacity', 60),
            public.sz__clean(a ->> 'equipment'), case when (a ->> 'status') = any (statuses) then a ->> 'status' else 'idee' end, who, who)
    returning * into r;
    perform public.sz__log(who, format('🏛️ hat den Raum „%s“ angelegt (Status: %s).', r.name, status_de ->> r.status), 'room');
    perform public.sz__bump();
    return jsonb_build_object('ok', true, 'roomId', r.id, 'rooms', public.sz__rooms_json());
  end if;

  if typ in ('updateRoom', 'deleteRoom') then
    select * into r from public.rooms where id = a ->> 'roomId' for update;
    if r.id is null then return jsonb_build_object('error', 'Raum nicht gefunden'); end if;
    if typ = 'deleteRoom' then
      delete from public.rooms where id = r.id;
      perform public.sz__log(who, format('hat den Raum „%s“ entfernt.', r.name), 'room');
    else
      if a ? 'roomName' and btrim(a ->> 'roomName') <> '' then r.name := public.sz__clean(a ->> 'roomName', 200); end if;
      if a ? 'location' then r.location := public.sz__clean(a ->> 'location', 300); end if;
      if a ? 'capacity' then r.capacity := public.sz__clean(a ->> 'capacity', 60); end if;
      if a ? 'equipment' then r.equipment := public.sz__clean(a ->> 'equipment'); end if;
      if a ? 'status' and (a ->> 'status') = any (statuses) and (a ->> 'status') <> r.status then
        perform public.sz__log(who, format('hat den Status von Raum „%s“ auf „%s“ gesetzt.', r.name, status_de ->> (a ->> 'status')), 'room');
        r.status := a ->> 'status';
      end if;
      update public.rooms set name = r.name, location = r.location, capacity = r.capacity, equipment = r.equipment, status = r.status,
        updated_by = who, updated_at = now() where id = r.id;
    end if;
    perform public.sz__bump();
    return jsonb_build_object('ok', true, 'rooms', public.sz__rooms_json());
  end if;

  if typ in ('addBooking', 'updateBooking', 'deleteBooking') then
    if typ = 'addBooking' then
      select * into r from public.rooms where id = a ->> 'roomId';
    else
      select * into k from public.room_bookings where id = a ->> 'bookingId' for update;
      if k.id is null then return jsonb_build_object('error', 'Belegung nicht gefunden'); end if;
      select * into r from public.rooms where id = coalesce(a ->> 'roomId', k.room_id);
    end if;
    if r.id is null then return jsonb_build_object('error', 'Raum nicht gefunden'); end if;

    if typ = 'deleteBooking' then
      delete from public.room_bookings where id = k.id;
      perform public.sz__log(who, format('hat eine Belegung von Raum „%s“ entfernt.', r.name), 'room');
      perform public.sz__bump();
      return jsonb_build_object('ok', true, 'rooms', public.sz__rooms_json());
    end if;

    -- Felder lesen (bei update: fehlende Schlüssel = unverändert)
    if typ = 'addBooking' or a ? 'block' then
      b := case when (a ->> 'block') ~ '^\d+$' then (a ->> 'block')::int end;
      if not exists (select 1 from public.blocks where id = b) then b := null; end if;
    else b := k.block; end if;
    if typ = 'addBooking' or a ? 'cardId' then
      cid := nullif(a ->> 'cardId', '');
      if cid is not null and not exists (select 1 from public.cards where id = cid) then return jsonb_build_object('error', 'Karte nicht gefunden'); end if;
    else cid := k.card_id; end if;
    begin
      if typ = 'addBooking' or a ? 'date' then d := nullif(a ->> 'date', '')::date; else d := k.slot_date; end if;
      if typ = 'addBooking' or a ? 'from' then tf := nullif(a ->> 'from', '')::time; else tf := k.time_from; end if;
      if typ = 'addBooking' or a ? 'to' then tt := nullif(a ->> 'to', '')::time; else tt := k.time_to; end if;
    exception when others then
      return jsonb_build_object('error', 'Datum oder Uhrzeit ungültig.');
    end;
    if tf is not null and tt is not null and tt <= tf then return jsonb_build_object('error', '„bis“ muss nach „von“ liegen.'); end if;

    if typ = 'addBooking' then
      nid := public.sz__id();
      insert into public.room_bookings (id, room_id, block, card_id, slot_date, time_from, time_to, note, created_by)
      values (nid, r.id, b, cid, d, tf, tt, public.sz__clean(a ->> 'note', 500), who) returning * into k;
    else
      update public.room_bookings set room_id = r.id, block = b, card_id = cid, slot_date = d, time_from = tf, time_to = tt,
        note = case when a ? 'note' then public.sz__clean(a ->> 'note', 500) else note end, updated_at = now()
      where id = k.id returning * into k;
    end if;
    slot_txt := concat_ws(' ', case when d is not null then to_char(d, 'DD.MM.YYYY') end,
      case when tf is not null or tt is not null then coalesce(to_char(tf, 'HH24:MI'), '?') || '–' || coalesce(to_char(tt, 'HH24:MI'), '?') || ' Uhr' end);
    perform public.sz__log(who, format('🏛️ hat Raum „%s“ belegt%s%s%s.', r.name, case when slot_txt <> '' then ': ' || slot_txt else '' end,
      case when b is not null then format(' · Station %s', b) else '' end,
      case when cid is not null then format(' · Karte „%s“', (select title from public.cards where id = cid)) else '' end), 'room');
    perform public.sz__bump();

    select x -> 'conflicts' into conflicts from jsonb_array_elements(
      (select coalesce(jsonb_agg(bb), '[]'::jsonb) from jsonb_array_elements(public.sz__rooms_json()) rr, jsonb_array_elements(rr -> 'bookings') bb)) x
      where x ->> 'id' = k.id;
    return jsonb_build_object('ok', true, 'bookingId', k.id, 'conflicts', coalesce(conflicts, '[]'::jsonb), 'rooms', public.sz__rooms_json());
  end if;

  return jsonb_build_object('error', 'Unbekannte Aktion');
end $$;

-- ---------- Ausführungsrechte: nur die öffentlichen RPCs -----------
do $$ declare r record; begin
  for r in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname like 'sz\_%' loop
    execute format('revoke all on function %s from public, anon, authenticated', r.sig);
  end loop;
  for r in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'sz_private' loop
    execute format('revoke all on function %s from public, anon, authenticated', r.sig);
  end loop;
end $$;
grant execute on function public.sz_get_state(text) to anon, authenticated;
grant execute on function public.sz_heartbeat(text, text, text) to anon, authenticated;
grant execute on function public.sz_action(text, jsonb) to anon, authenticated;
grant execute on function public.sz_session_action(text, jsonb) to anon, authenticated;
grant execute on function public.sz_export_uebergabe(text) to anon, authenticated;
grant execute on function public.sz_sheets_export(text) to anon, authenticated;
grant execute on function public.sz_room_action(text, jsonb) to anon, authenticated;

-- Supabase: PostgREST-Schema-Cache neu laden
notify pgrst, 'reload schema';
