// Konfiguration des Schatzsuche-Tools.
// Wird beim Deploy durch GitHub Actions aus den Repository-VARIABLEN
// SUPABASE_URL und SUPABASE_ANON_KEY erzeugt (siehe .github/workflows/deploy.yml).
// Der anon key ist öffentlich by design: Alle Tabellen sind per RLS gesperrt,
// Daten gibt es nur über die RPC-Funktionen mit Zugangscode.
// Sind beide Werte leer, läuft die Seite im LOKALEN DEMO-MODUS (nur dieser Browser).
window.SZ_CONFIG = {
  SUPABASE_URL: "",
  SUPABASE_ANON_KEY: "",
  REALTIME_TOPIC: "schatzsuche-2027",
  POLL_MS: 3000,
  HEARTBEAT_MS: 8000
};
