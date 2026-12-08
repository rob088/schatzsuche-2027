/**
 * Schatzsuche 2027 – Gespräche & Planung → Google Sheet (Sync-Entwurf)
 * ---------------------------------------------------------------------
 * Gebunden an das Sheet „Schatzsuche 2027 – Gespräche & Planung“.
 * Holt alle 5 Minuten (zeitgesteuerter Trigger) die Gespräche/Planungen aus
 * Supabase über die RPC-Funktion sz_sheets_export (nur mit Zugangscode) und
 * schreibt die Tabs:
 *   Sitzungen | Einträge | Entscheidungen | Todos
 * Abgleich per id (Spalte A): vorhandene Zeilen werden aktualisiert, neue
 * angehängt. Im Sheet gelöschte Quell-Einträge werden NICHT gelöscht, sondern
 * in der Spalte „Status (Sync)“ als „entfernt“ markiert.
 *
 * Zugangsdaten NUR in den Skript-Eigenschaften (nie im Code, nie im Repo):
 *   SUPABASE_URL       z. B. https://<projekt>.supabase.co
 *   SUPABASE_ANON_KEY  öffentlicher anon key
 *   ACCESS_CODE        Zugangscode des Tools
 */

var TABS = {
  sitzungen: {
    name: 'Sitzungen',
    cols: [
      ['id', 'ID'], ['titel', 'Titel'], ['thema', 'Thema'], ['station', 'Station'], ['teilnehmende', 'Teilnehmende'],
      ['status', 'Status'], ['startBerlin', 'Start (Berlin)'], ['gestartetVon', 'Gestartet von'],
      ['endeBerlin', 'Ende (Berlin)'], ['beendetVon', 'Beendet von'], ['zusammenfassung', 'Zusammenfassung'],
      ['entscheidungen', 'Entscheidungen'], ['todos', 'Todos'], ['offeneFragen', 'Offene Fragen'],
      ['aktualisiertBerlin', 'Aktualisiert (Berlin)']
    ]
  },
  eintraege: {
    name: 'Einträge',
    cols: [
      ['id', 'ID'], ['sitzungId', 'Sitzung-ID'], ['sitzung', 'Sitzung'], ['typ', 'Typ'], ['text', 'Text'],
      ['verantwortlich', 'Verantwortlich'], ['frist', 'Frist'], ['erledigt', 'Erledigt'], ['autor', 'Autor'],
      ['zeitBerlin', 'Zeit (Berlin)'], ['aktualisiertBerlin', 'Aktualisiert (Berlin)']
    ]
  },
  entscheidungen: {
    name: 'Entscheidungen',
    cols: [
      ['id', 'ID'], ['sitzungId', 'Sitzung-ID'], ['sitzung', 'Sitzung'], ['entscheidung', 'Entscheidung'],
      ['verantwortlich', 'Verantwortlich'], ['autor', 'Autor'], ['zeitBerlin', 'Zeit (Berlin)']
    ]
  },
  todos: {
    name: 'Todos',
    cols: [
      ['id', 'ID'], ['sitzungId', 'Sitzung-ID'], ['sitzung', 'Sitzung'], ['todo', 'Todo'],
      ['verantwortlich', 'Verantwortlich'], ['frist', 'Frist'], ['erledigt', 'Erledigt'], ['autor', 'Autor'],
      ['zeitBerlin', 'Zeit (Berlin)']
    ]
  }
};
var SYNC_COL = 'Status (Sync)';

/** Hauptfunktion: wird vom 5-Minuten-Trigger und vom Menü aufgerufen. */
function syncSchatzsuche() {
  var props = PropertiesService.getScriptProperties();
  var url = (props.getProperty('SUPABASE_URL') || '').replace(/\/+$/, '');
  var key = props.getProperty('SUPABASE_ANON_KEY') || '';
  var code = props.getProperty('ACCESS_CODE') || '';
  if (!url || !key || !code) throw new Error('Skript-Eigenschaften SUPABASE_URL, SUPABASE_ANON_KEY und ACCESS_CODE setzen.');

  var res = UrlFetchApp.fetch(url + '/rest/v1/rpc/sz_sheets_export', {
    method: 'post',
    contentType: 'application/json',
    headers: { apikey: key, Authorization: 'Bearer ' + key },
    payload: JSON.stringify({ p_code: code }),
    muteHttpExceptions: true
  });
  var status = res.getResponseCode();
  if (status !== 200) throw new Error('Supabase antwortet mit HTTP ' + status + ': ' + res.getContentText().slice(0, 300));
  var data = JSON.parse(res.getContentText());
  if (data && data.error) throw new Error('Supabase: ' + data.error);

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var report = [];
  Object.keys(TABS).forEach(function (k) {
    var r = upsertTab_(ss, TABS[k], data[k] || []);
    report.push(TABS[k].name + ': ' + r.updated + ' aktualisiert, ' + r.added + ' neu, ' + r.removed + ' entfernt');
  });
  var stamp = Utilities.formatDate(new Date(), 'Europe/Berlin', 'dd.MM.yyyy HH:mm:ss');
  props.setProperty('LAST_SYNC', stamp + ' · ' + report.join(' | '));
  Logger.log(stamp + ' · ' + report.join(' | '));
}

/** Upsert per id in Spalte A. */
function upsertTab_(ss, tab, rows) {
  var sh = ss.getSheetByName(tab.name) || ss.insertSheet(tab.name);
  var header = tab.cols.map(function (c) { return c[1]; }).concat([SYNC_COL]);
  var width = header.length;
  var values = sh.getLastRow() > 0 ? sh.getRange(1, 1, sh.getLastRow(), Math.max(sh.getLastColumn(), width)).getValues() : [];
  if (values.length === 0 || String(values[0][0]) !== 'ID') {
    sh.getRange(1, 1, 1, width).setValues([header]).setFontWeight('bold');
    sh.setFrozenRows(1);
    values = [header];
  }
  var index = {};
  for (var i = 1; i < values.length; i++) { var id = String(values[i][0]); if (id) index[id] = i; }

  var seen = {}, updated = 0, added = 0, removed = 0, append = [];
  rows.forEach(function (r) {
    var line = tab.cols.map(function (c) { var v = r[c[0]]; return v === null || v === undefined ? '' : v; }).concat(['aktiv']);
    seen[String(r.id)] = true;
    if (index.hasOwnProperty(String(r.id))) {
      var rowIdx = index[String(r.id)];
      var current = values[rowIdx].slice(0, width).map(String);
      if (JSON.stringify(current) !== JSON.stringify(line.map(String))) {
        sh.getRange(rowIdx + 1, 1, 1, width).setValues([line]);
        updated++;
      }
    } else {
      append.push(line);
      added++;
    }
  });
  if (append.length) sh.getRange(sh.getLastRow() + 1, 1, append.length, width).setValues(append);

  // Quellseitig entfernte Einträge markieren (nicht löschen)
  var syncIdx = width - 1;
  for (var j = 1; j < values.length; j++) {
    var rid = String(values[j][0]);
    if (rid && !seen[rid] && String(values[j][syncIdx]) !== 'entfernt') {
      sh.getRange(j + 1, width).setValue('entfernt');
      removed++;
    }
  }
  return { updated: updated, added: added, removed: removed };
}

/** Einmalig ausführen: legt den 5-Minuten-Trigger an (ersetzt vorhandene). */
function installTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'syncSchatzsuche') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('syncSchatzsuche').timeBased().everyMinutes(5).create();
}

/** Menü im Sheet. */
function onOpen() {
  SpreadsheetApp.getUi().createMenu('Schatzsuche')
    .addItem('Jetzt synchronisieren', 'syncSchatzsuche')
    .addItem('5-Minuten-Trigger einrichten', 'installTrigger')
    .addToUi();
}
