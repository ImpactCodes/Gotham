/*
 * Meldet dem umgebenden Fenster den Zustand der Einbettung. Aus dem Sandbox-Rahmen heraus ist das der einzige Weg nach außen;
 * gesendet werden nur feste Kennwörter, nie Inhalte der Karte. GOTHAM prüft Absender und Wortlaut.
 *   frame-written  aismap.js lief und hat den Kartenrahmen geschrieben
 *   loaded         der Kartenrahmen meldet „geladen" (sagt nichts über den Inhalt)
 *   script-failed  aismap.js wurde nicht geladen oder hat keinen Rahmen geschrieben
 */
(function () {
  'use strict';
  function tell(state) {
    try {
      var info = window.__gothamEmbed || { rejected: [], missing: [] };
      window.parent.postMessage({ source: 'gotham-embed', provider: 'vesselfinder', state: state, rejected: info.rejected.length, missing: info.missing.length }, '*');
    } catch (e) { /* kein umgebendes Fenster */ }
  }
  var frame = document.getElementById('vesselfinder');
  if (!frame || frame.tagName !== 'IFRAME') {
    document.body.className = 'is-failed';
    var note = document.getElementById('note');
    if (note) {
      note.textContent = 'Das Skript von VesselFinder wurde nicht geladen (www.vesselfinder.com/aismap.js). Die Karte kann nicht angezeigt werden.';
      note.hidden = false;
    }
    tell('script-failed');
    return;
  }
  frame.setAttribute('title', 'VesselFinder');
  frame.addEventListener('load', function () { tell('loaded'); });
  tell('frame-written');
})();
