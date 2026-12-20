/*
 * Liest die Parameter der Einbettung aus der Adresse, prüft sie und setzt nur gültige Werte als Variablen für aismap.js.
 * Namen wie die Variablen des Anbieters: width, height, latitude, longitude, zoom, names, mmsi, imo, show_track.
 * Ungültige Werte werden verworfen (nie ungeprüft weitergereicht) und unten auf der Seite genannt.
 * Klassisches Skript ohne Module, weil es vor dem Anbieterskript synchron laufen muss.
 */
(function () {
  'use strict';
  var q = new URLSearchParams(window.location.search);
  var rejected = [];

  function num(name, min, max, integer) {
    var raw = q.get(name);
    if (raw === null) return undefined;
    if (!/^-?\d{1,3}(\.\d{1,6})?$/.test(raw)) { rejected.push(name); return undefined; }
    var v = Number(raw);
    if (!isFinite(v) || v < min || v > max || (integer && Math.floor(v) !== v)) { rejected.push(name); return undefined; }
    return String(v);
  }
  function bool(name) {
    var raw = q.get(name);
    if (raw === null) return undefined;
    if (raw !== 'true' && raw !== 'false') { rejected.push(name); return undefined; }
    return raw === 'true';
  }
  function digits(name, count) {
    var raw = q.get(name);
    if (raw === null) return undefined;
    if (!new RegExp('^\\d{' + count + '}$').test(raw)) { rejected.push(name); return undefined; }
    return raw;
  }
  function size(name, fallback) {
    var raw = q.get(name);
    if (raw === null) return fallback;
    var m = /^(\d{1,4})(%|px)?$/.exec(raw);
    if (!m) { rejected.push(name); return fallback; }
    return m[2] === '%' ? m[1] + '%' : m[1];
  }

  var latitude = num('latitude', -85, 85, false);
  var longitude = num('longitude', -180, 180, false);
  var zoom = num('zoom', 2, 18, true);
  var names = bool('names');
  var showTrack = bool('show_track');
  var mmsi = digits('mmsi', 9);
  var imo = digits('imo', 7);

  // Breite füllt den Rahmen; die Höhe wertet aismap.js nur in Pixeln aus (Prozent würde dort zu 400 px)
  window.width = size('width', '100%');
  window.height = size('height', String(Math.max(400, window.innerHeight || 400)));
  if (String(window.height).slice(-1) === '%') window.height = String(Math.max(400, window.innerHeight || 400));
  if (latitude !== undefined) window.latitude = latitude;
  if (longitude !== undefined) window.longitude = longitude;
  if (zoom !== undefined) window.zoom = zoom;
  window.names = names === true;
  if (mmsi !== undefined) window.mmsi = mmsi;
  if (imo !== undefined) window.imo = imo;
  if (showTrack === true && (mmsi !== undefined || imo !== undefined)) window.show_track = true;

  var missing = [];
  if (latitude === undefined) missing.push('latitude');
  if (longitude === undefined) missing.push('longitude');
  if (zoom === undefined) missing.push('zoom');
  window.__gothamEmbed = { rejected: rejected, missing: missing };

  if (rejected.length || missing.length) {
    var note = document.getElementById('note');
    if (note) {
      var parts = [];
      if (rejected.length) parts.push('Verworfene Parameter: ' + rejected.join(', '));
      if (missing.length) parts.push('Ohne ' + missing.join(', ') + ' zeigt die Karte den Standardausschnitt des Anbieters.');
      note.textContent = parts.join(' · ');
      note.hidden = false;
    }
  }
})();
