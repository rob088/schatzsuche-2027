# Schatzsuche 2027 – Live-Koordinationstool (Pages + Supabase)

Statisches Frontend für **GitHub Pages** (`docs/`), Daten und Live-Sync über **Supabase** (Postgres + Realtime).
Das Repo ist **öffentlich** und enthält deshalb **keine** Zugangsdaten, keinen Zugangscode, keine Kartendaten/Seeds.

* Zugangscode: wird **nur serverseitig** als bcrypt-Hash in Supabase gespeichert (`sz_private.access`). Alle Tabellen sind per RLS gesperrt; Zugriff nur über SECURITY-DEFINER-RPCs, die den Code prüfen.
* Realtime: Die Datenbank sendet nur einen inhaltslosen Ping (`changed`, Versionsnummer) auf dem Broadcast-Kanal `schatzsuche-2027`. Die Clients holen danach den Stand per RPC (mit Code). Zusätzlich Polling alle 3 s als Fallback.
* Funktionen: Board (Eingang → Diskussion → Entscheidung → Übergabe), Schatzkarte, Logbuch, Exporte (JSON/CSV), **Gespräch / Planung** (Sitzungen mit Protokoll, Ergebnis, Todos), **Raummanagement (Basis)**.
* Ohne `SUPABASE_URL`/`SUPABASE_ANON_KEY` läuft die Seite im **lokalen Demo-Modus** (Daten nur im eigenen Browser).

## Dateien

| Pfad | Zweck |
|---|---|
| `docs/` | Frontend (index.html, app.js, talk.js, rooms.js, backend.js, style.css, config.js-Platzhalter) |
| `supabase/schema.sql` | Tabellen, RLS, RPCs (idempotent). **Enthält keine Kartendaten.** |
| `sheets-sync/Code.gs` | Google Apps Script für den Sheet-Sync (Sitzungen, Einträge, Entscheidungen, Todos) |
| `.github/workflows/deploy.yml` | Deploy auf Pages bei jedem Push auf `main`; erzeugt `docs/config.js` aus Repository-Variablen |

## Deploy – Schritte

1. **Supabase-Projekt** (kostenlos, Region EU / Frankfurt) anlegen.
2. **SQL-Editor**: `supabase/schema.sql` ausführen. Danach den Seed (liegt bewusst *nicht* im Repo) und den Zugangscode setzen:
   `select sz_private.set_access_code('<ZUGANGSCODE>');` (mind. 8 Zeichen; nur im SQL-Editor ausführen, nie committen).
3. **Realtime**: Settings → Realtime → *Allow public access* eingeschaltet lassen (der Ping-Kanal ist öffentlich und enthält keine Inhalte).
4. **Repository-Variablen** (Settings → Secrets and variables → Actions → *Variables*):
   `SUPABASE_URL` = Projekt-URL, `SUPABASE_ANON_KEY` = anon/publishable key (öffentlich by design). **Niemals** den service_role/secret key verwenden.
   CLI: `gh variable set SUPABASE_URL -R rob088/schatzsuche-2027 -b "https://<ref>.supabase.co"`.
5. **Pages**: Settings → Pages → Source **GitHub Actions** (CLI: `gh api -X POST repos/rob088/schatzsuche-2027/pages -f build_type=workflow`).
6. Push auf `main` → Actions deployed → `https://rob088.github.io/schatzsuche-2027/?code=<ZUGANGSCODE>`.
7. **Sheet-Sync** (siehe `sheets-sync/README.md`).

## Zugangscode ändern
Im SQL-Editor: `select sz_private.set_access_code('<NEUER CODE>');` – alte Links funktionieren dann nicht mehr.

## Lokal testen
`cd docs && python3 -m http.server 8095` → Demo-Modus (ohne Supabase). Mit Postgres + PostgREST-Ersatz siehe Entwicklungsnotizen (nicht Teil des Repos).
