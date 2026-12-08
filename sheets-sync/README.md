# Sheet-Sync: „Schatzsuche 2027 – Gespräche & Planung“

Ein Google Apps Script, das an das Sheet **„Schatzsuche 2027 – Gespräche & Planung“** gebunden ist und alle 5 Minuten die Gespräche/Planungen aus Supabase holt
(RPC `sz_sheets_export`, nur mit Zugangscode) und in vier Tabs schreibt: **Sitzungen, Einträge, Entscheidungen, Todos** (Abgleich per ID in Spalte A: aktualisieren/anhängen; Entferntes wird markiert, nie gelöscht).

## Einrichten (einmalig, im Sheet)
1. Sheet öffnen → **Erweiterungen → Apps Script**.
2. Den Inhalt von `Code.gs` komplett einfügen (altes `myFunction` ersetzen) → Speichern (💾).
3. Zahnrad **Projekteinstellungen** → ganz unten **Skripteigenschaften → Skripteigenschaften bearbeiten** → drei Einträge anlegen:
   * `SUPABASE_URL` = `https://<projekt-ref>.supabase.co`
   * `SUPABASE_ANON_KEY` = anon/publishable key
   * `ACCESS_CODE` = Zugangscode des Tools
   Speichern. (Diese Werte stehen nur in den Skripteigenschaften, nie im Code/Repo.)
4. Im Editor Funktion **`installTrigger`** wählen → **Ausführen** → Berechtigungen prüfen/erlauben (Konto wählen → „Erweitert“ → „Zu … wechseln“ → Zulassen). Das legt den 5-Minuten-Trigger an.
5. Optional sofort testen: Funktion **`syncSchatzsuche`** ausführen. Danach erscheinen die Tabs mit Daten (leer, solange noch kein Gespräch geführt wurde – nur die Kopfzeilen).

Danach gibt es im Sheet das Menü **Schatzsuche → Jetzt synchronisieren**.
