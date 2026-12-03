/* Kepler Wegweiser – Hintergrundkarte
 * Versucht OpenFreeMap (Straßen, Gebäude der Umgebung). Ist das nicht erreichbar (offline, Firewall,
 * eingebettete Vorschau), wird eine schlichte lokale Karte verwendet – die Campusdaten bleiben vollständig.
 * Schriften für Beschriftungen sind in vendor/glyphs.js eingebettet.
 */
window.KWBasemap = async function (remoteUrl = 'https://tiles.openfreemap.org/styles/positron') {
  const glyphs = 'kwfont://{fontstack}/{range}';
  try {
    if (navigator.onLine === false) throw new Error('offline');
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    const res = await fetch(remoteUrl, { signal: ctrl.signal });
    clearTimeout(timer);
    if (!res.ok) throw new Error(res.status);
    const style = await res.json();
    style.glyphs = glyphs; // lokale Schriften: schneller und offline verfügbar
    // Gebäude der Hintergrundkarte entfernen – die App zeichnet eigene 3D-Gebäude (sites/<id>/surroundings.geojson)
    style.layers = style.layers.filter((l) => l['source-layer'] !== 'building');
    style.metadata = Object.assign({}, style.metadata, { kwRemote: true });
    return style;
  } catch (e) {
    console.info('Hintergrundkarte nicht erreichbar – lokale Karte wird verwendet.');
    return {
      version: 8, glyphs, sources: {}, metadata: { kwRemote: false },
      layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#eef0ec' } }],
    };
  }
};

/* Eingebettete Schriften (vendor/glyphs.js) über ein eigenes Protokoll bereitstellen */
(function () {
  const empty = new ArrayBuffer(0);
  maplibregl.addProtocol('kwfont', async (params) => {
    const m = params.url.match(/^kwfont:\/\/([^/]+)\/(\d+-\d+)/);
    const stack = m ? decodeURIComponent(m[1]).split(',')[0].trim().replace(/\s+/g, '-') : '';
    const b64 = m && window.KW_GLYPHS && (KW_GLYPHS[stack + '/' + m[2]] || KW_GLYPHS['Noto-Sans-Regular/' + m[2]]);
    if (!b64) return { data: empty };
    const bin = atob(b64); const buf = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
    return { data: buf.buffer };
  });
})();
