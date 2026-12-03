/* Kepler Wegweiser – Grundriss-Editor
 * Ablauf: Plan-Bild laden → ausrichten → Gänge/Aufzüge/Treppen/Eingänge/Ziele zeichnen
 *         → „Im Wegweiser testen“ (Entwurf im Browser) → „Dateien exportieren“ → in sites/<id>/ ablegen.
 */
(function () {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const params = new URLSearchParams(location.search);
  const CATS = ['wichtig', 'ambulanz', 'klinik', 'station', 'diagnostik', 'therapie', 'service', 'verwaltung', 'wc', 'parken', 'oev'];
  const CAT_LABEL = { wichtig: 'Wichtige Ziele', ambulanz: 'Ambulanz', klinik: 'Klinik', station: 'Station', diagnostik: 'Diagnostik', therapie: 'Therapie', service: 'Service', verwaltung: 'Verwaltung / Seminar', wc: 'WC', parken: 'Parken', oev: 'Öffentl. Verkehr' };
  const KIND_COLOR = { corridor: '#0b6e8a', outdoor: '#8a9aa6', elevator: '#37474f', stairs: '#90a4ae', entrance: '#2e7d32', poi: '#d1495b' };
  const HINT = {
    pan: 'Karte frei bewegen.',
    plan: 'Plan-Bild mit der Maus ziehen.',
    corridor: 'Klicken = Punkt setzen und mit vorherigem verbinden. Auf vorhandenen Punkt klicken = verbinden. Esc / Rechtsklick = Linie beenden.',
    elevator: 'Klick setzt einen Aufzug. Gleicher Schacht-Name auf allen Ebenen = verbunden.',
    stairs: 'Klick setzt eine Treppe (Schacht-Name wie beim Aufzug).',
    entrance: 'Klick auf die Gebäudekante: Eingang wird mit Gang und Außenweg verbunden.',
    poi: 'Klick auf einen Raum: Ziel anlegen. Klick auf ein Ziel: bearbeiten.',
    delete: 'Klick auf Punkt oder Ziel löscht es.',
  };

  const S = {
    siteId: params.get('site') || 'nmc', site: null, level: 0, mode: 'pan',
    nodes: new Map(), edges: [], pois: [], indoor: null, buildings: null,
    plans: {}, chain: null, lastShaft: {}, dirty: false,
  };
  let map;

  // ---------------------------------------------------------- Geometrie
  const R = 6371000;
  function meters(a, b) { const k = Math.cos((a[1] + b[1]) / 2 * Math.PI / 180); return Math.hypot((b[0] - a[0]) * Math.PI / 180 * R * k, (b[1] - a[1]) * Math.PI / 180 * R); }
  function offset(c, dx, dy) { const k = Math.cos(c[1] * Math.PI / 180); return [c[0] + dx / (R * k) * 180 / Math.PI, c[1] + dy / R * 180 / Math.PI]; }
  function inRing(pt, ring) { let c = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const [xi, yi] = ring[i], [xj, yj] = ring[j]; if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi) c = !c; } return c; }
  function inPoly(pt, g) { const ps = g.type === 'Polygon' ? [g.coordinates] : g.coordinates; return ps.some((p) => inRing(pt, p[0]) && !p.slice(1).some((h) => inRing(pt, h))); }
  function buildingAt(pt) { const f = S.buildings.features.find((f) => inPoly(pt, f.geometry)); return f ? f.properties.id : null; }

  // ---------------------------------------------------------- Laden
  async function getJSON(u) { const r = await fetch(u, { cache: 'no-store' }); if (!r.ok) throw new Error(u); return r.json(); }
  const draftKey = () => 'kw-draft-' + S.siteId;

  async function load() {
    const sites = await getJSON('sites/index.json');
    $('#site').innerHTML = sites.map((s) => `<option value="${s.id}">${s.name}</option>`).join('');
    $('#site').value = S.siteId;
    $('#site').onchange = () => { location.search = '?site=' + $('#site').value; };
    const base = `sites/${S.siteId}/`;
    const [site, graph, pois, indoor, buildings] = await Promise.all([
      getJSON(base + 'site.json'), getJSON(base + 'graph.json'), getJSON(base + 'pois.json'), getJSON(base + 'indoor.geojson'), getJSON(base + 'buildings.geojson'),
    ]);
    S.site = site; S.buildings = buildings;
    let draft = null;
    try { draft = JSON.parse(localStorage.getItem(draftKey()) || 'null'); } catch (e) { /* ignore */ }
    const g = draft ? draft.graph : graph;
    g.nodes.forEach((n) => S.nodes.set(n.id, { ...n }));
    // vertikale Kanten werden aus Schacht-Namen (s) erzeugt
    S.edges = g.edges.filter(([a, b, t]) => t !== 'elevator' && t !== 'stairs' && S.nodes.has(a) && S.nodes.has(b));
    S.pois = draft ? draft.pois : pois;
    S.indoor = draft ? draft.indoor : indoor;
    S.plans = draft ? draft.plans || {} : {};
    // vorhandene (bereits exportierte) Pläne übernehmen
    if (!draft && site.floorplans) for (const [l, list] of Object.entries(site.floorplans)) {
      const fp = Array.isArray(list) ? list[0] : list;
      if (fp) S.plans[l] = { ...fp, src: base + fp.url };
    }
    status(draft ? 'Entwurf aus diesem Browser geladen.' : 'Daten vom Server geladen.');

    $('#level').innerHTML = site.levels.map((l) => `<option value="${l.id}">${l.short} – ${l.name.de}</option>`).join('');
    $('#level').onchange = () => { S.level = +$('#level').value; S.chain = null; refresh(); showPlan(); };
    $('#clear-building').innerHTML = buildings.features.map((f) => `<option value="${f.properties.id}">${f.properties.label}</option>`).join('');
    document.querySelector('#poi-form select[name=category]').innerHTML = CATS.map((c) => `<option value="${c}">${CAT_LABEL[c]}</option>`).join('');
    initMap();
  }

  // ---------------------------------------------------------- Karte
  async function initMap() {
    map = new maplibregl.Map({ container: 'map', style: await KWBasemap(), center: S.site.center, zoom: 18, bearing: S.site.bearing || 0 });
    map.once('style.load', () => {
      map.addSource('bld', { type: 'geojson', data: S.buildings });
      map.addSource('indoor', { type: 'geojson', data: S.indoor });
      map.addSource('e-edges', { type: 'geojson', data: fc() });
      map.addSource('e-nodes', { type: 'geojson', data: fc() });
      map.addSource('e-pois', { type: 'geojson', data: fc() });
      map.addSource('e-other', { type: 'geojson', data: fc() });
      map.addLayer({ id: 'bld', type: 'fill', source: 'bld', paint: { 'fill-color': '#f3e6c4', 'fill-opacity': 0.35 } });
      map.addLayer({ id: 'bld-line', type: 'line', source: 'bld', paint: { 'line-color': '#7a6a3a', 'line-width': 1.2 } });
      map.addLayer({ id: 'bld-label', type: 'symbol', source: 'bld', layout: { 'text-field': ['get', 'label'], 'text-font': ['Noto Sans Bold'], 'text-size': 12 }, paint: { 'text-color': '#7a6a3a', 'text-halo-color': '#fff', 'text-halo-width': 1.5 } });
      map.addLayer({ id: 'rooms', type: 'line', source: 'indoor', filter: lvl(['==', ['get', 'kind'], 'room']), paint: { 'line-color': '#b0bac3', 'line-width': 0.7 } });
      map.addLayer({ id: 'e-other', type: 'line', source: 'e-other', paint: { 'line-color': '#999', 'line-width': 1, 'line-dasharray': [2, 2] } });
      map.addLayer({ id: 'e-edges', type: 'line', source: 'e-edges', paint: { 'line-color': ['match', ['get', 't'], 'outdoor', '#8a9aa6', 'steps', '#b07', '#0b6e8a'], 'line-width': 3 } });
      map.addLayer({ id: 'e-nodes', type: 'circle', source: 'e-nodes', paint: { 'circle-radius': ['match', ['get', 'k'], 'corridor', 3.5, 'outdoor', 2.5, 6], 'circle-color': ['get', 'color'], 'circle-stroke-color': ['case', ['get', 'chain'], '#ff0', '#fff'], 'circle-stroke-width': ['case', ['get', 'chain'], 3, 1] } });
      map.addLayer({ id: 'e-node-label', type: 'symbol', source: 'e-nodes', filter: ['has', 's'], layout: { 'text-field': ['get', 's'], 'text-size': 10, 'text-offset': [0, 1.2], 'text-font': ['Noto Sans Regular'] } });
      map.addLayer({ id: 'e-pois', type: 'circle', source: 'e-pois', paint: { 'circle-radius': 7, 'circle-color': '#d1495b', 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } });
      map.addLayer({ id: 'e-poi-label', type: 'symbol', source: 'e-pois', layout: { 'text-field': ['get', 'name'], 'text-size': 11, 'text-offset': [0, 1.1], 'text-anchor': 'top', 'text-font': ['Noto Sans Regular'] }, paint: { 'text-halo-color': '#fff', 'text-halo-width': 1.5 } });
      refresh(); showPlan(); bindUi();
      window.__edReady = true;
    });
  }
  const fc = (features = []) => ({ type: 'FeatureCollection', features });
  const lvl = (f) => ['all', f, ['==', ['get', 'level'], S.level]];

  function refresh() {
    if (!map || !map.getSource('e-nodes')) return;
    const L = S.level;
    const nodes = [...S.nodes.values()].filter((n) => n.l === L || (L !== 0 && n.k === 'outdoor' && false));
    map.getSource('e-nodes').setData(fc(nodes.map((n) => ({ type: 'Feature', properties: { id: n.id, k: n.k, color: KIND_COLOR[n.k] || '#555', chain: n.id === S.chain, ...(n.s ? { s: n.s } : {}) }, geometry: { type: 'Point', coordinates: n.c } }))));
    const ef = [];
    for (const [a, b, t] of S.edges) {
      const A = S.nodes.get(a), B = S.nodes.get(b);
      if (A && B && A.l === L && B.l === L) ef.push({ type: 'Feature', properties: { t }, geometry: { type: 'LineString', coordinates: [A.c, B.c] } });
    }
    map.getSource('e-edges').setData(fc(ef));
    map.getSource('e-pois').setData(fc(S.pois.filter((p) => p.level === L).map((p) => ({ type: 'Feature', properties: { id: p.id, name: p.name.de }, geometry: { type: 'Point', coordinates: p.coord } }))));
    map.setFilter('rooms', lvl(['==', ['get', 'kind'], 'room']));
    const plan = S.plans[L];
    map.setLayoutProperty('rooms', 'visibility', plan && plan.hideSchematic !== false ? 'none' : 'visible');
  }

  // ---------------------------------------------------------- Plan-Bild
  function corners(p) {
    const w = p.widthM, h = p.widthM * p.aspect;
    const a = p.rot * Math.PI / 180;
    const pt = (x, y) => offset(p.center, x * Math.cos(a) + y * Math.sin(a), -x * Math.sin(a) + y * Math.cos(a));
    return [pt(-w / 2, h / 2), pt(w / 2, h / 2), pt(w / 2, -h / 2), pt(-w / 2, -h / 2)];
  }
  function showPlan() {
    if (!map || !map.getSource('e-nodes')) return;
    const p = S.plans[S.level];
    $('#plan-controls').hidden = !p;
    if (map.getLayer('plan')) map.removeLayer('plan');
    if (map.getSource('plan')) map.removeSource('plan');
    if (p) {
      if (!p.corners) p.corners = corners(p);
      map.addSource('plan', { type: 'image', url: p.dataUrl || p.src, coordinates: p.corners });
      map.addLayer({ id: 'plan', type: 'raster', source: 'plan', paint: { 'raster-opacity': p.opacity ?? 0.8, 'raster-fade-duration': 0 } }, 'rooms');
      $('#plan-width').value = p.widthM ?? 150; $('#plan-width-o').value = Math.round(p.widthM ?? 150);
      $('#plan-rot').value = p.rot ?? 0; $('#plan-rot-o').value = (p.rot ?? 0) + '°';
      $('#plan-op').value = p.opacity ?? 0.8;
      $('#plan-hide-schematic').checked = p.hideSchematic !== false;
    }
    refresh();
  }
  function updatePlan() {
    const p = S.plans[S.level]; if (!p) return;
    if (p.widthM == null) return; // exportierter Plan ohne Parameter: nur Ecken
    p.corners = corners(p);
    const src = map.getSource('plan'); if (src) src.setCoordinates(p.corners);
    save();
  }
  function loadImage(file) {
    const fr = new FileReader();
    fr.onload = () => {
      const img = new Image();
      img.onload = () => {
        // auf max. 2400 px verkleinern (Speicher im Browser begrenzt)
        const scale = Math.min(1, 2400 / Math.max(img.width, img.height));
        // 2 px transparenter Rand: verhindert, dass die Kartenbibliothek die Randpixel über das Bild hinaus „verschmiert“
        const w = Math.round(img.width * scale), h = Math.round(img.height * scale), pad = 2;
        const cv = document.createElement('canvas'); cv.width = w + 2 * pad; cv.height = h + 2 * pad;
        const cx = cv.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(pad, pad, w, h); cx.drawImage(img, pad, pad, w, h);
        S.plans[S.level] = { name: file.name, dataUrl: cv.toDataURL('image/webp', 0.85), center: map.getCenter().toArray(), widthM: 150, rot: -(map.getBearing()), aspect: img.height / img.width, opacity: 0.8, hideSchematic: true };
        S.plans[S.level].corners = corners(S.plans[S.level]);
        showPlan(); save(); setMode('plan');
      };
      img.src = fr.result;
    };
    fr.readAsDataURL(file);
  }

  // ---------------------------------------------------------- Bearbeiten
  let seq = Date.now() % 100000;
  const newId = (p) => `${p}${(seq++).toString(36)}`;
  function addNode(c, k, extra = {}) {
    const b = buildingAt(c);
    if (k === 'corridor' && !b && S.level === 0) k = 'outdoor';
    const n = { id: newId(k === 'outdoor' ? 'o' : 'e'), c: [+c[0].toFixed(7), +c[1].toFixed(7)], l: S.level, k, b: k === 'outdoor' ? null : b, ...extra };
    S.nodes.set(n.id, n); return n;
  }
  function addEdge(a, b, t) { if (a !== b && !S.edges.some(([x, y]) => (x === a && y === b) || (x === b && y === a))) S.edges.push([a, b, t]); }
  function edgeType(a, b) { return (a.k === 'outdoor' || b.k === 'outdoor') ? 'outdoor' : 'corridor'; }
  function nearestNode(c, maxM, pred = () => true) {
    let best = null, bd = maxM;
    for (const n of S.nodes.values()) { if (n.l !== S.level || !pred(n)) continue; const d = meters(c, n.c); if (d < bd) { bd = d; best = n; } }
    return best;
  }
  function hitNode(e) {
    const f = map.queryRenderedFeatures([[e.point.x - 7, e.point.y - 7], [e.point.x + 7, e.point.y + 7]], { layers: ['e-nodes'] })[0];
    return f ? S.nodes.get(f.properties.id) : null;
  }
  function hitPoi(e) {
    const f = map.queryRenderedFeatures([[e.point.x - 8, e.point.y - 8], [e.point.x + 8, e.point.y + 8]], { layers: ['e-pois'] })[0];
    return f ? S.pois.find((p) => p.id === f.properties.id) : null;
  }
  function snap(from, c, shift) {
    if (!from || shift || !$('#snap').checked) return c;
    // auf 0/90° relativ zur Kartenrotation (bzw. Plan-Drehung) einrasten
    const p = S.plans[S.level];
    const base = (p && p.rot != null ? -p.rot : map.getBearing()) * Math.PI / 180;
    const k = Math.cos(from[1] * Math.PI / 180);
    const dx = (c[0] - from[0]) * k, dy = c[1] - from[1];
    const ang = Math.atan2(dy, dx) - base;
    const q = Math.round(ang / (Math.PI / 2)) * (Math.PI / 2);
    if (Math.abs(ang - q) > 0.2) return c;
    const len = Math.hypot(dx, dy);
    return [from[0] + Math.cos(q + base) * len / k, from[1] + Math.sin(q + base) * len];
  }

  function onClick(e) {
    const c = e.lngLat.toArray();
    const shift = e.originalEvent.shiftKey;
    if (S.mode === 'corridor') {
      const hit = hitNode(e);
      const prev = S.chain ? S.nodes.get(S.chain) : null;
      const n = hit || addNode(snap(prev && prev.c, c, shift), 'corridor');
      if (prev) addEdge(prev.id, n.id, edgeType(prev, n));
      S.chain = n.id;
    } else if (S.mode === 'elevator' || S.mode === 'stairs') {
      const def = S.lastShaft[S.mode] || (S.mode === 'elevator' ? 'Aufzug-1' : 'Treppe-1');
      const name = prompt(`${S.mode === 'elevator' ? 'Aufzug' : 'Treppe'} – Schacht-Name (auf allen Ebenen gleich):`, def);
      if (!name) return;
      S.lastShaft[S.mode] = name;
      const near = nearestNode(c, 25, (n) => n.k === 'corridor');
      const n = addNode(c, S.mode, { s: S.mode[0].toUpperCase() + ':' + name, b: buildingAt(c) || (near && near.b) });
      if (near) addEdge(near.id, n.id, 'corridor');
    } else if (S.mode === 'entrance') {
      const n = addNode(c, 'entrance', { b: buildingAt(c) || (nearestNode(c, 30, (x) => x.k === 'corridor') || {}).b || null });
      const inside = nearestNode(c, 30, (x) => x.k === 'corridor' && x.id !== n.id);
      const out = nearestNode(c, 40, (x) => x.k === 'outdoor');
      if (inside) addEdge(n.id, inside.id, 'corridor');
      if (out) addEdge(n.id, out.id, 'outdoor');
      if (!inside || !out) status('Hinweis: Eingang ' + (!inside ? 'ohne Gang' : 'ohne Außenweg') + ' – bitte Verbindung mit „Gang / Weg“ zeichnen.');
    } else if (S.mode === 'poi') {
      const hp = hitPoi(e);
      editPoi(hp, c);
    } else if (S.mode === 'delete') {
      const hp = hitPoi(e);
      if (hp) { S.pois = S.pois.filter((p) => p !== hp); }
      else {
        const hn = hitNode(e);
        if (hn) {
          const used = S.pois.filter((p) => p.node === hn.id);
          if (used.length && !confirm(`Punkt wird von ${used.length} Ziel(en) benutzt (${used.map((p) => p.name.de).join(', ')}). Trotzdem löschen?`)) return;
          S.nodes.delete(hn.id);
          S.edges = S.edges.filter(([a, b]) => a !== hn.id && b !== hn.id);
          used.forEach((p) => { const nn = nearestNode(p.coord, 30, (x) => x.k !== 'outdoor'); p.node = nn ? nn.id : p.node; });
          if (S.chain === hn.id) S.chain = null;
        }
      }
    } else return;
    refresh(); save();
  }

  function editPoi(existing, c) {
    const dlg = $('#poi-dialog'), f = $('#poi-form');
    const p = existing || {};
    f.de.value = p.name ? p.name.de || '' : ''; f.en.value = p.name ? p.name.en || '' : '';
    f.category.value = p.category || 'ambulanz'; f.room.value = p.room || ''; f.phone.value = p.phone || ''; f.opening_hours.value = p.opening_hours || '';
    $('#poi-delete').hidden = !existing;
    dlg.returnValue = '';
    dlg.onclose = () => {
      if (dlg.returnValue === 'delete' && existing) { S.pois = S.pois.filter((x) => x !== existing); refresh(); save(); return; }
      if (dlg.returnValue !== 'ok') return;
      const name = { de: f.de.value.trim() };
      if (f.en.value.trim()) name.en = f.en.value.trim();
      const target = existing || { id: newId('poi-'), coord: [+c[0].toFixed(7), +c[1].toFixed(7)], level: S.level, demo: false };
      Object.assign(target, { name, category: f.category.value, room: f.room.value.trim() || null, demo: false });
      ['phone', 'opening_hours'].forEach((k) => { if (f[k].value.trim()) target[k] = f[k].value.trim(); else delete target[k]; });
      if (!existing) {
        target.building = buildingAt(c);
        let n = nearestNode(c, 25, (x) => x.k === 'corridor' || x.k === 'outdoor' || x.k === 'entrance');
        if (!n) { n = addNode(c, 'corridor'); status('Hinweis: Ziel hat keinen Gang in der Nähe – bitte mit „Gang / Weg“ anbinden.'); }
        target.node = n.id;
        S.pois.push(target);
      }
      refresh(); save();
    };
    dlg.showModal();
  }

  function clearBuildingLevel() {
    const b = $('#clear-building').value, L = S.level;
    const label = (S.buildings.features.find((f) => f.properties.id === b) || {}).properties.label;
    if (!confirm(`Alle Demo-Gänge, -Räume und -Ziele von „${label}“ auf Ebene ${L} löschen?\n(Eingänge und Außenwege bleiben.)`)) return;
    const del = new Set([...S.nodes.values()].filter((n) => n.b === b && n.l === L && n.k !== 'entrance' && n.k !== 'outdoor').map((n) => n.id));
    del.forEach((id) => S.nodes.delete(id));
    S.edges = S.edges.filter(([x, y]) => !del.has(x) && !del.has(y));
    S.pois = S.pois.filter((p) => !(p.building === b && p.level === L));
    S.indoor = { ...S.indoor, features: S.indoor.features.filter((f) => !(f.properties.building === b && f.properties.level === L && f.properties.kind !== 'entrance')) };
    map.getSource('indoor').setData(S.indoor);
    refresh(); save();
    status(`${del.size} Punkte gelöscht. Jetzt neu zeichnen.`);
  }

  // ---------------------------------------------------------- Speichern / Export
  function verticalEdges() {
    const shafts = new Map();
    for (const n of S.nodes.values()) if (n.s && (n.k === 'elevator' || n.k === 'stairs')) {
      if (!shafts.has(n.s)) shafts.set(n.s, []);
      shafts.get(n.s).push(n);
    }
    const out = [];
    for (const list of shafts.values()) {
      list.sort((a, b) => a.l - b.l);
      for (let i = 1; i < list.length; i++) out.push([list[i - 1].id, list[i].id, list[i].k]);
    }
    return out;
  }
  function graphOut() { return { nodes: [...S.nodes.values()], edges: [...S.edges, ...verticalEdges()] }; }
  function save() {
    try {
      localStorage.setItem(draftKey(), JSON.stringify({ graph: graphOut(), pois: S.pois, indoor: S.indoor, plans: S.plans, savedAt: new Date().toISOString() }));
      status('Entwurf gespeichert ' + new Date().toLocaleTimeString() + '');
    } catch (e) {
      status('⚠ Entwurf zu groß für den Browser-Speicher – bitte exportieren.');
    }
  }
  function status(t) { $('#status').textContent = t; }
  function download(name, data, type = 'application/json') {
    const blob = data instanceof Blob ? data : new Blob([typeof data === 'string' ? data : JSON.stringify(data)], { type });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  async function exportAll() {
    const site = JSON.parse(JSON.stringify(S.site));
    site.floorplans = {};
    for (const [l, p] of Object.entries(S.plans)) {
      const file = p.dataUrl ? `plans/ebene-${l}.webp` : p.url;
      site.floorplans[l] = [{ url: file, corners: p.corners, opacity: p.opacity ?? 0.9, hideSchematic: p.hideSchematic !== false, center: p.center, widthM: p.widthM, rot: p.rot, aspect: p.aspect }];
      if (p.dataUrl) download(`ebene-${l}.webp`, await (await fetch(p.dataUrl)).blob());
    }
    download('graph.json', graphOut());
    download('pois.json', S.pois);
    download('indoor.geojson', S.indoor);
    download('site.json', JSON.stringify(site, null, 2));
    status(`Exportiert. Dateien nach sites/${S.siteId}/ kopieren (Bilder nach sites/${S.siteId}/plans/).`);
  }

  // ---------------------------------------------------------- UI
  function setMode(m) {
    S.mode = m; S.chain = null;
    document.querySelectorAll('#tools button').forEach((b) => b.classList.toggle('active', b.dataset.mode === m));
    document.body.className = 'mode-' + m;
    $('#mode-hint').textContent = HINT[m];
    if (map) { m === 'plan' ? map.dragPan.disable() : map.dragPan.enable(); }
    refresh();
  }
  function bindUi() {
    document.querySelectorAll('#tools button').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
    setMode('pan');
    map.on('click', onClick);
    map.on('contextmenu', () => { S.chain = null; refresh(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { S.chain = null; refresh(); } });
    $('#plan-file').addEventListener('change', (e) => { if (e.target.files[0]) loadImage(e.target.files[0]); e.target.value = ''; });
    $('#plan-width').addEventListener('input', (e) => { const p = S.plans[S.level]; if (!p) return; p.widthM = +e.target.value; $('#plan-width-o').value = p.widthM; updatePlan(); });
    $('#plan-rot').addEventListener('input', (e) => { const p = S.plans[S.level]; if (!p) return; p.rot = +e.target.value; $('#plan-rot-o').value = p.rot + '°'; updatePlan(); });
    $('#plan-op').addEventListener('input', (e) => { const p = S.plans[S.level]; if (!p) return; p.opacity = +e.target.value; map.setPaintProperty('plan', 'raster-opacity', p.opacity); save(); });
    $('#plan-hide-schematic').addEventListener('change', (e) => { const p = S.plans[S.level]; if (!p) return; p.hideSchematic = e.target.checked; refresh(); save(); });
    $('#plan-remove').addEventListener('click', () => { if (confirm('Plan-Bild dieser Ebene entfernen?')) { delete S.plans[S.level]; showPlan(); save(); } });
    // Plan ziehen
    let drag = null;
    map.on('mousedown', (e) => { const p = S.plans[S.level]; if (S.mode !== 'plan' || !p || p.widthM == null) return; drag = { start: e.lngLat.toArray(), center: p.center.slice() }; });
    map.on('mousemove', (e) => { if (!drag) return; const p = S.plans[S.level]; const c = e.lngLat.toArray(); p.center = [drag.center[0] + c[0] - drag.start[0], drag.center[1] + c[1] - drag.start[1]]; p.corners = corners(p); map.getSource('plan').setCoordinates(p.corners); });
    map.on('mouseup', () => { if (drag) { drag = null; save(); } });
    $('#clear-btn').addEventListener('click', clearBuildingLevel);
    $('#export').addEventListener('click', exportAll);
    $('#preview').addEventListener('click', () => { save(); window.open(`index.html?site=${S.siteId}&draft=1`, '_blank'); });
    $('#reset-draft').addEventListener('click', () => { if (confirm('Entwurf in diesem Browser verwerfen und Serverdaten neu laden?')) { localStorage.removeItem(draftKey()); location.reload(); } });
  }

  load().catch((e) => { console.error(e); status('Fehler: ' + e.message); });
})();
