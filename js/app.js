/* Wegweiser – Hauptanwendung */
(function () {
  'use strict';
  const $ = (s) => document.querySelector(s);
  // Parameter aus ?… und zusätzlich aus #… (manche Vorschau-/App-Umgebungen verwerfen ?…, das #… bleibt erhalten)
  const params = new URLSearchParams(location.search);
  new URLSearchParams(location.hash.replace(/^#/, '')).forEach((v, k) => { if (!params.has(k)) params.set(k, v); });

  const CAT_ORDER = ['wichtig', 'ambulanz', 'klinik', 'station', 'diagnostik', 'therapie', 'service', 'verwaltung', 'wc', 'parken', 'oev'];
  const CAT_COLOR = {
    wichtig: '#e20000', ambulanz: '#00798c', klinik: '#30638e', station: '#6a4c93', diagnostik: '#edae49',
    therapie: '#3d9970', service: '#8d6e63', verwaltung: '#607d8b', wc: '#4a90d9', parken: '#1565c0', oev: '#2e7d32',
  };
  const BUILDING_COLORS = ['#f6c85f', '#6fb07f', '#5fa8d3', '#e07a7a', '#b68cd9', '#f19c65', '#7cc6b8', '#d4a5a5', '#9fb4d9', '#c3d07a'];

  const state = {
    lang: ['de', 'en'].includes(params.get('lang')) ? params.get('lang') : (localStorage.getItem('kw-lang') === 'en' ? 'en' : 'de'),
    siteId: params.get('site') || null,
    site: null, pois: [], poiById: new Map(), buildings: new Map(), graph: null,
    level: 0, from: null, to: null, accessible: params.get('acc') === '1' || (params.get('acc') !== '0' && localStorage.getItem('kw-acc') === '1'),
    route: null, kiosk: params.get('kiosk'), is3d: true, view: 'search', cat: null, mapCat: null,
    mode: ['walk', 'bike', 'car'].includes(params.get('mode')) ? params.get('mode') : 'car', viaParking: params.get('park') === '1', gps: null,
  };

  // ------------------------------------------------------------ i18n
  function t(key, ...args) {
    const d = I18N[state.lang] || I18N.de;
    let s = key.split('.').reduce((o, k) => (o || {})[k], d);
    if (s == null) s = key.split('.').reduce((o, k) => (o || {})[k], I18N.de) ?? key;
    return String(s).replace(/\{(\d)\}/g, (_, i) => args[i]);
  }
  const nm = (p) => p.name[state.lang] || p.name.de;
  const levelShort = (l) => (state.site.levels.find((x) => x.id === l) || {}).short ?? String(l);
  const levelName = (l) => { const x = state.site.levels.find((x) => x.id === l); return x ? (x.name[state.lang] || x.name.de) : String(l); };
  const buildingName = (id) => (state.buildings.get(id) || {}).label || id || '';
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ß/g, 'ss');

  function applyI18n() {
    document.documentElement.lang = state.lang;
    document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
    document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => { el.placeholder = t(el.dataset.i18nPlaceholder); });
    document.querySelectorAll('.lang button').forEach((b) => b.classList.toggle('active', b.dataset.lang === state.lang));
    const lq = document.getElementById('lang-quick'); if (lq) lq.textContent = state.lang === 'de' ? 'EN' : 'DE';
    $('#demo-banner').textContent = t('demoBanner');
  }

  // ------------------------------------------------------------ Laden
  async function getJSON(url) { const r = await fetch(url); if (!r.ok) throw new Error(url + ' ' + r.status); return r.json(); }

  let map;
  let arrival = null; // vorberechnete Anreise-Routen (Fallback ohne Routing-Dienst)
  async function init() {
    const sites = await getJSON('sites/index.json');
    const sel = $('#site-select');
    sel.innerHTML = sites.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');
    state.siteId = sites.some((s) => s.id === state.siteId) ? state.siteId : sites[0].id;
    sel.value = state.siteId;
    sel.addEventListener('change', () => { const u = new URL(location.href); u.search = ''; u.searchParams.set('site', sel.value); if (state.lang !== 'de') u.searchParams.set('lang', state.lang); location.href = u.toString(); });

    document.querySelectorAll('.lang button').forEach((b) => b.addEventListener('click', () => {
      state.lang = b.dataset.lang; localStorage.setItem('kw-lang', state.lang); applyI18n(); rerender(); updateUrl();
    }));
    applyI18n();

    const base = `sites/${state.siteId}/`;
    let [site, pois, graph, buildings, indoor, outdoor, surroundings] = await Promise.all([
      getJSON(base + 'site.json'), getJSON(base + 'pois.json'), getJSON(base + 'graph.json'),
      getJSON(base + 'buildings.geojson'), getJSON(base + 'indoor.geojson'), getJSON(base + 'outdoor.geojson'),
      getJSON(base + 'surroundings.geojson').catch(() => null),
    ]);
    arrival = await getJSON(base + 'arrival.json').catch(() => null);
    // Vorschau eines Editor-Entwurfs (?draft=1) – nur in diesem Browser
    if (params.get('draft') === '1') {
      try {
        const d = JSON.parse(localStorage.getItem('kw-draft-' + state.siteId) || 'null');
        if (d) {
          graph = d.graph; pois = d.pois; indoor = d.indoor;
          site.floorplans = {};
          for (const [l, p] of Object.entries(d.plans || {})) site.floorplans[l] = [{ url: p.dataUrl || p.src, corners: p.corners, opacity: p.opacity, hideSchematic: p.hideSchematic }];
          state.draft = true;
        }
      } catch (e) { console.warn('Entwurf nicht lesbar', e); }
    }
    state.site = site; state.pois = pois;
    pois.forEach((p) => state.poiById.set(p.id, p));
    buildings.features.forEach((f, i) => { f.properties.color = BUILDING_COLORS[i % BUILDING_COLORS.length]; state.buildings.set(f.properties.id, f.properties); });
    state.graph = new KWRouter.Graph(graph);
    $('#demo-banner').hidden = !site.demoIndoor && !state.draft;
    if (state.draft) setTimeout(() => { $('#demo-banner').textContent = 'Vorschau des Editor-Entwurfs (nur in diesem Browser gespeichert).'; }, 0);
    document.title = `Wegweiser – ${site.name}`;

    // Room features bekommen Kategorie + Name für Färbung/Beschriftung
    indoor.features.forEach((f) => {
      const p = f.properties;
      if (p.poi && state.poiById.has(p.poi)) { const poi = state.poiById.get(p.poi); p.cat = poi.category; }
    });
    state.indoor = indoor;

    buildLevels();
    await initMap(buildings, indoor, outdoor, surroundings);
    renderChips();
    renderResults();
    fillRouteSelects();
    bindUi();

    if (state.kiosk && state.poiById.has(state.kiosk)) {
      state.from = state.kiosk;
      document.body.classList.add('kiosk');
    }
    const from = params.get('from'), to = params.get('to');
    if (from && (state.poiById.has(from) || isExternal(from))) state.from = from;
    // per QR-Code / Link geöffnet: ohne Startpunkt -> „Mein Standort“ (wie in Navi-Apps üblich)
    if (to && (state.poiById.has(to) || to === '__wc')) { state.to = to; state.from = state.from || '__gps'; }
    // „Sie sind hier“-QR (nur from, ohne Ziel): Standort zeigen, Ziel wählen lassen, Route startet hier zu Fuß
    if (from && !to && state.poiById.has(from) && !state.kiosk) {
      state.here = from; state.mode = 'walk'; state.viaParking = false;
      const hp = state.poiById.get(from);
      if (hp.building) setLevel(hp.level);
      map.jumpTo({ center: hp.coord, zoom: 18.1, padding: mapPadding() });
      renderResults(); showHere();
    }
    const lv = parseInt(params.get('level'), 10);
    if (!Number.isNaN(lv)) setLevel(lv);
    // Startansicht: ganzer Campus im sichtbaren Kartenbereich (über dem Panel)
    state.buildingsGeo = buildings;
    if (!state.here && !to && !state.kiosk && !params.get('level')) fitCampus(buildings);
    if (!state.here && !state.kiosk) setTimeout(checkArrival, 1200);
  }
  function showHereView() {
    const hp = state.poiById.get(state.here);
    if (hp) map.flyTo({ center: hp.coord, zoom: 18.1, pitch: 45, bearing: state.site.bearing || 0, padding: mapPadding(), duration: 800 });
  }
  function fitPois(items) {
    if (!items.length) return fitCampus(state.buildingsGeo, true);
    const b = new maplibregl.LngLatBounds(items[0].coord, items[0].coord);
    items.forEach((p) => b.extend(p.coord));
    map.fitBounds(b, { padding: mapPadding(), maxZoom: 18.3, duration: 800, bearing: state.site.bearing || 0, pitch: state.is3d ? 40 : 0 });
  }
  function fitCampus(bl, animate) {
    if (!bl) return;
    state.buildingsGeo = bl;
    const cs = []; const walk = (c) => (typeof c[0] === 'number' ? cs.push(c) : c.forEach(walk));
    bl.features.forEach((f) => walk(f.geometry.coordinates));
    if (!cs.length) return;
    const b = new maplibregl.LngLatBounds(cs[0], cs[0]); cs.forEach((c) => b.extend(c));
    map.setPadding({ top: 0, bottom: 0, left: 0, right: 0 }); // gespeicherte Ränder früherer Kamerafahrten entfernen
    const mobile = innerWidth < 760;
    const pad = mobile ? { top: 50, bottom: Math.min((document.getElementById('panel') || {}).offsetHeight || innerHeight * 0.42, innerHeight * 0.6) + 20, left: 16, right: 56 } : { top: 60, bottom: 60, left: 440, right: 90 };
    const cam = map.cameraForBounds(b, { padding: pad, bearing: state.site.bearing || 0 });
    if (cam) map[animate ? 'flyTo' : 'jumpTo']({ ...cam, pitch: state.is3d ? 35 : 0, bearing: state.site.bearing || 0, zoom: cam.zoom + 0.15, padding: 0, duration: 900 });
  }

  // ------------------------------------------------------------ Karte
  function mix(a, b, t) { // Farbe a zu b mischen (t = Anteil von b)
    const p = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    const [x, y] = [p(a), p(b)];
    return '#' + x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('');
  }

  // Umgebung aus OpenStreetMap (lokale Datei): Straßen mit Namen, Grün, Wasser, Nachbargebäude in 3D.
  // Mit Online-Hintergrundkarte kommen Straßen von dort; die Gebäude immer von hier (einheitlich grau).
  function addSurroundings(sur, drawRoads) {
    if (!sur) return;
    map.addSource('sur', { type: 'geojson', data: sur });
    const k = (v) => ['==', ['get', 'k'], v];
    const c = (v) => ['==', ['get', 'c'], v];
    const W = (a, b) => ['interpolate', ['exponential', 1.6], ['zoom'], 13, a, 19, b];
    const M = (ma, mi, o) => ['match', ['get', 'c'], 'major', ma, 'minor', mi, o];
    const WC = (ma, mi, o) => ['interpolate', ['exponential', 1.6], ['zoom'], 13, M(ma[0], mi[0], o[0]), 19, M(ma[1], mi[1], o[1])];
    if (drawRoads) {
      map.addLayer({ id: 'sur-green', type: 'fill', source: 'sur', filter: k('green'), paint: { 'fill-color': '#dcebd5' } });
      map.addLayer({ id: 'sur-water', type: 'fill', source: 'sur', filter: k('water'), paint: { 'fill-color': '#b9d6ea' } });
      map.addLayer({ id: 'sur-waterway', type: 'line', source: 'sur', filter: k('waterway'), paint: { 'line-color': '#b9d6ea', 'line-width': W(1, 6) } });
      map.addLayer({ id: 'sur-parking', type: 'fill', source: 'sur', filter: k('parking'), paint: { 'fill-color': '#e6e8eb' } });
      map.addLayer({ id: 'sur-plaza', type: 'fill', source: 'sur', filter: k('plaza'), paint: { 'fill-color': '#ffffff' } });
      const road = ['all', k('road'), ['!', ['has', 't']]];
      map.addLayer({ id: 'sur-path', type: 'line', source: 'sur', minzoom: 15, filter: ['all', road, c('path')], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': W(0.6, 3), 'line-opacity': 0.95 } });
      map.addLayer({ id: 'sur-road-case', type: 'line', source: 'sur', filter: ['all', road, ['!', c('path')]], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#c9ced4',
        'line-width': WC([3, 26], [2, 18], [1, 9]) } });
      map.addLayer({ id: 'sur-rail', type: 'line', source: 'sur', filter: k('rail'), paint: { 'line-color': '#b4b9bf', 'line-width': W(0.8, 3), 'line-dasharray': [3, 2] } });
      map.addLayer({ id: 'sur-road', type: 'line', source: 'sur', filter: ['all', road, ['!', c('path')]], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: {
        'line-color': ['match', ['get', 'c'], 'major', '#fff4d6', '#ffffff'],
        'line-width': WC([2, 23], [1.2, 15], [0.5, 7]) } });
      map.addLayer({ id: 'sur-road-name', type: 'symbol', source: 'sur', minzoom: 14.5, filter: ['all', k('road'), ['has', 'n'], ['!', c('path')]], layout: {
        'symbol-placement': 'line', 'text-field': ['get', 'n'], 'text-font': ['Noto Sans Regular'], 'text-size': ['interpolate', ['linear'], ['zoom'], 15, 10, 18, 13],
        'text-max-angle': 30, 'symbol-spacing': 280, 'text-padding': 4 }, paint: { 'text-color': '#5a6570', 'text-halo-color': '#ffffff', 'text-halo-width': 1.6 } });
    }
    // Nachbargebäude nur flach (nicht 3D), damit nur die Klinik als 3D hervorsticht
    // Nachbargebäude unter die Beschriftungen der Hintergrundkarte legen (sonst verdecken sie Ortsnamen)
    const firstLabel = (map.getStyle().layers.find((l) => l.type === 'symbol' && !l.id.startsWith('sur-')) || {}).id;
    map.addLayer({ id: 'sur-buildings', type: 'fill', source: 'sur', minzoom: 13, filter: k('building'), paint: { 'fill-color': '#e4e6e9', 'fill-outline-color': '#d2d6db' } }, firstLabel);
  }

  async function initMap(buildings, indoor, outdoor, surroundings) {
    const s = state.site;
    const style = await KWBasemap();
    map = new maplibregl.Map({
      container: 'map',
      style,
      center: s.center, zoom: s.zoom, bearing: s.bearing || 0, pitch: s.pitch || 0,
      maxPitch: 65, attributionControl: false, hash: false,
    });
    map.addControl(new maplibregl.AttributionControl({ compact: true, customAttribution: '© OpenStreetMap-Mitwirkende · OpenFreeMap' }), 'bottom-right');
    map.on('error', (e) => console.warn('map', e && e.error && e.error.message));
    // 'style.load' statt 'load': funktioniert auch, wenn die Hintergrundkarte nicht erreichbar ist
    map.once('style.load', () => {
      const lvl = ['==', ['get', 'level'], state.level];
      map.addSource('outdoor', { type: 'geojson', data: outdoor });
      map.addSource('buildings', { type: 'geojson', data: buildings });
      map.addSource('indoor', { type: 'geojson', data: indoor });
      map.addSource('pois', { type: 'geojson', data: poisGeo() });
      map.addSource('route', { type: 'geojson', data: empty() });
      map.addSource('route-ext', { type: 'geojson', data: empty() });
      map.addSource('blabels', { type: 'geojson', data: { type: 'FeatureCollection', features: buildings.features.filter((f) => f.properties.levels > 1).map((f) => ({ type: 'Feature', properties: { label: f.properties.label.replace('Bau ', '') }, geometry: { type: 'Point', coordinates: f.properties.labelPos } })) } });

      addSurroundings(surroundings, !(style.metadata && style.metadata.kwRemote));
      map.addLayer({ id: 'campus', type: 'fill', source: 'outdoor', filter: ['==', ['get', 'kind'], 'campus'], paint: { 'fill-color': '#e9f3ea', 'fill-opacity': 0.6 } });
      map.addLayer({ id: 'parking', type: 'fill', source: 'outdoor', filter: ['==', ['get', 'kind'], 'parking'], paint: { 'fill-color': '#d6e4f5', 'fill-outline-color': '#9bb5d6' } });
      map.addLayer({ id: 'paths', type: 'line', source: 'outdoor', filter: ['==', ['get', 'kind'], 'path'], paint: { 'line-color': '#ffffff', 'line-width': ['interpolate', ['linear'], ['zoom'], 16, 1.5, 19, 5] } });
      map.addLayer({ id: 'bld-floor', type: 'fill', source: 'buildings', paint: { 'fill-color': ['interpolate', ['linear'], ['zoom'], 17.6, ['get', 'color'], 18, '#f3f4f6'], 'fill-opacity': 0.9 } });
      map.addLayer({ id: 'corridors', type: 'fill', source: 'indoor', filter: ['all', ['==', ['get', 'kind'], 'corridor'], lvl], paint: { 'fill-color': '#ffffff', 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 17.6, 0, 18, 1] } });
      map.addLayer({ id: 'rooms-line', type: 'line', source: 'indoor', filter: ['all', ['==', ['get', 'kind'], 'room'], lvl], paint: { 'line-color': '#aeb7c0', 'line-width': 0.6, 'line-opacity': ['interpolate', ['linear'], ['zoom'], 17.6, 0, 18, 1] } });
      map.addLayer({ id: 'bld-outline', type: 'line', source: 'buildings', paint: { 'line-color': '#7d8893', 'line-width': 1.2 } });
      // Räume der aktuellen Ebene als neutrale 3D-Blöcke (wie Wände von oben); Räume mit Ziel leicht eingefärbt
      map.addLayer({ id: 'rooms', type: 'fill-extrusion', source: 'indoor', filter: ['all', ['==', ['get', 'kind'], 'room'], lvl], paint: {
        'fill-extrusion-color': ['case', ['has', 'cat'], ['match', ['get', 'cat'], ...Object.entries(CAT_COLOR).map(([k, c]) => [k, mix(c, '#e9ecef', 0.8)]).flat(), '#e9ecef'], '#e9ecef'],
        'fill-extrusion-height': ['interpolate', ['linear'], ['zoom'], 17.7, 0, 18.1, 3.2], 'fill-extrusion-base': 0,
        'fill-extrusion-opacity': 0.92, 'fill-extrusion-vertical-gradient': true } });
      // ganze Bauteile als farbige 3D-Körper (Übersicht); beim Hineinzoomen werden stattdessen die Räume neutral in 3D sichtbar
      map.addLayer({ id: 'bld-3d', type: 'fill-extrusion', source: 'buildings', paint: {
        'fill-extrusion-color': ['get', 'color'], 'fill-extrusion-height': ['get', 'height'], 'fill-extrusion-base': 0,
        'fill-extrusion-opacity': ['interpolate', ['linear'], ['zoom'], 17.7, 0.9, 18, 0], 'fill-extrusion-vertical-gradient': true } });
      map.addLayer({ id: 'route-ext-casing', type: 'line', source: 'route-ext', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': 17 } });
      map.addLayer({ id: 'route-ext', type: 'line', source: 'route-ext', filter: ['!', ['get', 'estimate']], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#e20000', 'line-width': 11 } });
      map.addLayer({ id: 'route-ext-est', type: 'line', source: 'route-ext', filter: ['get', 'estimate'], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#5f6d7c', 'line-width': 4, 'line-dasharray': [1, 1.8] } });
      map.addLayer({ id: 'route-other', type: 'line', source: 'route', filter: ['!', curLevelRoute()], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#e20000', 'line-width': 4, 'line-opacity': 0.4, 'line-dasharray': [1, 2] } });
      map.addLayer({ id: 'route-casing', type: 'line', source: 'route', filter: curLevelRoute(), layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': 17 } });
      map.addLayer({ id: 'route-line', type: 'line', source: 'route', filter: curLevelRoute(), layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#e20000', 'line-width': 11 } });
      map.addLayer({ id: 'vertical', type: 'circle', source: 'indoor', filter: ['all', ['in', ['get', 'kind'], ['literal', ['elevator', 'stairs']]], lvl], minzoom: 17.8, paint: { 'circle-radius': 7, 'circle-color': ['match', ['get', 'kind'], 'elevator', '#37474f', '#90a4ae'], 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.5 } });
      map.addLayer({ id: 'vertical-label', type: 'symbol', source: 'indoor', filter: ['all', ['in', ['get', 'kind'], ['literal', ['elevator', 'stairs']]], lvl], minzoom: 17.8, layout: { 'text-field': ['match', ['get', 'kind'], 'elevator', '⇕', '⤴'], 'text-size': 11, 'text-font': ['Noto Sans Bold'], 'text-allow-overlap': true }, paint: { 'text-color': '#fff' } });
      map.addLayer({ id: 'entrances', type: 'circle', source: 'indoor', filter: ['==', ['get', 'kind'], 'entrance'], paint: { 'circle-radius': ['case', ['get', 'main'], 6, 4], 'circle-color': ['case', ['get', 'emergency'], '#d1495b', '#2e7d32'], 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.5 } });
      map.addLayer({ id: 'poi-dots', type: 'circle', source: 'pois', filter: poiFilter(), paint: { 'circle-radius': ['case', ['==', ['get', 'category'], 'wc'], 4, 6], 'circle-color': ['get', 'color'], 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.5 } });
      map.addLayer({ id: 'poi-labels', type: 'symbol', source: 'pois', filter: ['all', poiFilter(), ['!=', ['get', 'category'], 'wc']], minzoom: 16.4, layout: {
        'text-field': ['get', 'label'], 'text-size': ['interpolate', ['linear'], ['zoom'], 16.4, 10, 17.2, 11, 18.5, 12.5], 'text-font': ['Noto Sans Regular'], 'text-offset': [0, 0.9], 'text-anchor': 'top', 'text-max-width': 9, 'text-optional': true, 'symbol-sort-key': ['get', 'rank'] },
        paint: { 'text-color': '#263238', 'text-halo-color': '#fff', 'text-halo-width': 1.4 } });
      map.addLayer({ id: 'bld-label-bg', type: 'circle', source: 'blabels', maxzoom: 18.2, paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 15, 9, 17, 13], 'circle-color': '#ffffff', 'circle-stroke-color': '#7d8893', 'circle-stroke-width': 1, 'circle-pitch-alignment': 'viewport' } });
      map.addLayer({ id: 'bld-labels', type: 'symbol', source: 'blabels', maxzoom: 18.2, layout: { 'text-field': ['get', 'label'], 'text-size': ['interpolate', ['linear'], ['zoom'], 15, 10, 17, 13], 'text-font': ['Noto Sans Bold'], 'text-allow-overlap': true }, paint: { 'text-color': '#263238' } });

      updateFloorplan();
      const clickable = ['poi-dots', 'rooms'];
      clickable.forEach((id) => {
        map.on('click', id, (e) => { const p = e.features[0].properties; const pid = p.poi || p.id; if (pid && state.poiById.has(pid)) showDetail(pid, false); });
        map.on('mouseenter', id, (e) => { if (e.features[0].properties.poi || id === 'poi-dots') map.getCanvas().style.cursor = 'pointer'; });
        map.on('mouseleave', id, () => { map.getCanvas().style.cursor = ''; });
      });
      if (state.to) showRoute();
      else if (state.kiosk) { showMarkers(); renderKioskQr(); }
      document.querySelectorAll('.maplibregl-ctrl-attrib').forEach((el) => el.classList.remove('maplibregl-compact-show'));
      window.__kwReady = true;
    });
  }

  const empty = () => ({ type: 'FeatureCollection', features: [] });
  const curLevelRoute = () => ['any', ['get', 'outdoor'], ['==', ['get', 'level'], state.level]];
  const poiFilter = () => { const f = ['any', ['get', 'outdoor'], ['==', ['get', 'level'], state.level]]; return state.mapCat ? ['all', f, ['==', ['get', 'category'], state.mapCat]] : f; };

  function poisGeo() {
    return {
      type: 'FeatureCollection',
      features: state.pois.filter((p) => !p.id.startsWith('aufzug-')).map((p) => ({
        type: 'Feature',
        properties: { id: p.id, label: nm(p), category: p.category, color: CAT_COLOR[p.category] || '#555', level: p.level, outdoor: !p.building, rank: CAT_ORDER.indexOf(p.category) },
        geometry: { type: 'Point', coordinates: p.coord },
      })),
    };
  }

  // ------------------------------------------------------------ Ebenen
  function buildLevels() {
    const el = $('#levels');
    el.innerHTML = state.site.levels.slice().reverse().map((l) => `<button data-level="${l.id}" title="${esc(l.name.de)}">${esc(l.short)}</button>`).join('');
    el.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => setLevel(+b.dataset.level)));
    markLevel();
  }
  function markLevel() {
    const used = new Set();
    if (state.route) state.route.path.forEach((p) => { if (p.node.k !== 'outdoor' && p.node.k !== 'poi') used.add(p.node.l); });
    document.querySelectorAll('#levels button').forEach((b) => {
      b.classList.toggle('active', +b.dataset.level === state.level);
      b.classList.toggle('on-route', used.has(+b.dataset.level));
    });
  }
  function setLevel(l) {
    state.level = l;
    markLevel();
    if (!map || !map.getLayer('rooms')) return;
    const lvl = ['==', ['get', 'level'], l];
    map.setFilter('corridors', ['all', ['==', ['get', 'kind'], 'corridor'], lvl]);
    map.setFilter('rooms', ['all', ['==', ['get', 'kind'], 'room'], lvl]);
    map.setFilter('rooms-line', ['all', ['==', ['get', 'kind'], 'room'], lvl]);
    map.setFilter('vertical', ['all', ['in', ['get', 'kind'], ['literal', ['elevator', 'stairs']]], lvl]);
    map.setFilter('vertical-label', ['all', ['in', ['get', 'kind'], ['literal', ['elevator', 'stairs']]], lvl]);
    map.setFilter('poi-dots', poiFilter());
    map.setFilter('poi-labels', ['all', poiFilter(), ['!=', ['get', 'category'], 'wc']]);
    map.setFilter('route-line', curLevelRoute());
    map.setFilter('route-casing', curLevelRoute());
    map.setFilter('route-other', ['!', curLevelRoute()]);
    document.querySelectorAll('#steps li').forEach((li) => li.classList.toggle('dim', +li.dataset.level !== l && li.dataset.level !== ''));
    updateFloorplan();
  }

  // Echter Grundriss (Bild) für die aktuelle Ebene – wird im Editor ausgerichtet
  function updateFloorplan() {
    for (let i = 0; i < 20; i++) {
      const id = i ? 'floorplan' + i : 'floorplan';
      if (map.getLayer(id)) map.removeLayer(id);
      if (map.getSource(id)) map.removeSource(id);
    }
    const fps = (state.site.floorplans || {})[state.level];
    const list = Array.isArray(fps) ? fps : (fps ? [fps] : []);
    list.forEach((fp, i) => {
      const id = i ? 'floorplan' + i : 'floorplan';
      const url = /^(data:|blob:|https?:|sites\/)/.test(fp.url) ? fp.url : `sites/${state.siteId}/${fp.url}`;
      map.addSource(id, { type: 'image', url, coordinates: fp.corners });
      map.addLayer({ id, type: 'raster', source: id, paint: { 'raster-opacity': fp.opacity ?? 0.9, 'raster-fade-duration': 0 } }, 'bld-3d');
    });
    const hide = list.length && list.some((fp) => fp.hideSchematic !== false);
    ['rooms', 'rooms-line', 'corridors'].forEach((id) => map.setLayoutProperty(id, 'visibility', hide ? 'none' : 'visible'));
  }

  // ------------------------------------------------------------ Suche & Kategorien
  const SVG = (d, extra = '') => `<svg viewBox="0 0 24 24" aria-hidden="true">${d.split('|').map((x) => `<path d="${x}"/>`).join('')}${extra}</svg>`;
  const TXT = (s) => `<svg viewBox="0 0 24 24" aria-hidden="true"><text x="12" y="16.5" text-anchor="middle" font-size="${s.length > 1 ? 10.5 : 15}" font-weight="700" fill="currentColor" stroke="none" font-family="system-ui,sans-serif">${s}</text></svg>`;
  const ICON = {
    exit: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4H6v16h8M10 12h10M17 8.5l3.5 3.5-3.5 3.5"/></svg>',
    wichtig: SVG('M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.8-5.2 2.8 1-5.8-4.3-4.1 5.9-.9z'),
    ambulanz: SVG('M6 3.5v5.5a4 4 0 0 0 8 0V3.5|M10 13v2.5a4.5 4.5 0 0 0 9 0v-2', '<circle cx="19" cy="11.5" r="2"/>'),
    klinik: SVG('M4.5 20.5V6.5h15v14|M3 20.5h18|M10 20.5v-4h4v4|M12 9v5|M9.5 11.5h5'),
    station: SVG('M3 6.5v13|M3 15.5h18v4|M21 15.5v-2.5a3 3 0 0 0-3-3h-7.5v5.5', '<circle cx="6.8" cy="11.5" r="1.9"/>'),
    diagnostik: SVG('M3 12.5h4l2.5-6 4 12 3-6h4.5'),
    therapie: SVG('M12 20s-7.5-4.5-7.5-10.2A4.2 4.2 0 0 1 12 7.3a4.2 4.2 0 0 1 7.5 2.5C19.5 15.5 12 20 12 20z'),
    service: SVG('M5 9h11v5a5 5 0 0 1-5 5h-1a5 5 0 0 1-5-5z|M16 10.5h1.5a2 2 0 0 1 0 4H16|M8.5 3.5v3|M12.5 3.5v3'),
    verwaltung: SVG('M7 3.5h7l4 4v13H7z|M14 3.5v4h4|M10 12h5|M10 15.5h5'),
    wc: TXT('WC'), parken: TXT('P'),
    oev: SVG('M6.5 4h11a1.5 1.5 0 0 1 1.5 1.5V17H5V5.5A1.5 1.5 0 0 1 6.5 4z|M5 11.5h14|M7.5 20v-3|M16.5 20v-3', '<circle cx="8.5" cy="14.2" r=".6"/><circle cx="15.5" cy="14.2" r=".6"/>'),
    notfall: SVG('M10 4h4v6h6v4h-6v6h-4v-6H4v-4h6z'),
    info: SVG('M12 11v6|M12 7.5v.2', '<circle cx="12" cy="12" r="8.5"/>'),
    arrow: SVG('M5 12h14|M13 6l6 6-6 6'),
    route: SVG('M6 19a2 2 0 1 0 0-.1|M18 7a2 2 0 1 0 0-.1|M6 17V11a4 4 0 0 1 4-4h6'),
    map: SVG('M9 4.5l-5 2v13l5-2 6 2 5-2v-13l-5 2-6-2z|M9 4.5v13|M15 6.5v13'),
    share: SVG('M14 5l6 6-6 6|M20 11h-8a7 7 0 0 0-7 7v1'),
    phone: SVG('M6.5 3.5h3l1.5 4.5-2 1.5a11 11 0 0 0 5.5 5.5l1.5-2 4.5 1.5v3a2 2 0 0 1-2 2A16.5 16.5 0 0 1 4.5 5.5a2 2 0 0 1 2-2z'),
    clock: SVG('M12 7.5V12l3 2', '<circle cx="12" cy="12" r="8.5"/>'),
  };
  const visiblePois = () => state.pois.filter((p) => !p.id.startsWith('aufzug-'));
  let showAllCats = false;

  // Zuletzt angesehen (nur lokal im Browser)
  const recentKey = () => 'kw-recent-' + state.siteId;
  const getRecent = () => { try { return JSON.parse(localStorage.getItem(recentKey()) || '[]').filter((id) => state.poiById.has(id)); } catch (e) { return []; } };
  function pushRecent(id) {
    const r = [id, ...getRecent().filter((x) => x !== id)].slice(0, 4);
    try { localStorage.setItem(recentKey(), JSON.stringify(r)); } catch (e) { /* privat */ }
  }

  function renderChips() {
    // Chip-Leiste nur in der Kategorie-Ansicht: schnell zwischen Kategorien wechseln (horizontal scrollbar)
    const box = $('#chips');
    if (!state.cat || state.cat.startsWith('__')) { box.innerHTML = ''; box.hidden = true; return; }
    box.hidden = false;
    const cats = CAT_ORDER.filter((c) => state.pois.some((p) => p.category === c));
    box.innerHTML = cats.map((c) => `<button class="chip${state.cat === c ? ' active' : ''}" data-cat="${c}" style="--c:${CAT_COLOR[c]}">${ICON[c] || ''}${esc(t('cat.' + c))}</button>`).join('');
    box.querySelectorAll('.chip').forEach((b) => b.addEventListener('click', () => openCategory(b.dataset.cat)));
    const act = box.querySelector('.active'); if (act) act.scrollIntoView({ inline: 'center', block: 'nearest' });
  }
  function poiSub(p) {
    if (!p.building) return t('outdoorArea');
    return [buildingName(p.building), p.room].filter(Boolean).join(' · ');
  }
  function poiItem(p) {
    const lv = p.building ? levelShort(p.level) : '';
    return `<div class="card" style="--c:${CAT_COLOR[p.category]}">
      <button class="card-main" data-poi="${esc(p.id)}">
        <span class="lvl${lv ? '' : ' out'}">${lv ? esc(lv) : ICON.map}</span>
        <span class="card-txt"><b>${esc(nm(p))}</b><small>${esc(poiSub(p))}${p.demo ? ` <em class="demo-tag">${esc(t('demo'))}</em>` : ''}</small></span>
        <span class="card-go">${ICON.route}</span>
      </button>
    </div>`;
  }
  function lcard(p) {
    const where = p.building ? `${levelShort(p.level)} | ${buildingName(p.building)}` : t('outdoorArea');
    return `<button class="lcard" data-poi="${esc(p.id)}" style="--c:${CAT_COLOR[p.category]}"><b>${esc(nm(p))}</b><small>${esc(where)}</small></button>`;
  }
  function quickTile(cls, icon, title, sub, attr) {
    return `<button class="qtile ${cls}" ${attr}><span class="qi">${icon}</span><b>${esc(title)}</b><small>${esc(sub)}</small></button>`;
  }
  function visitHtml(visible) {
      const vi = state.site.visitorInfo || {};
      const L = (o) => (o ? o[state.lang] || o.de : '');
      let html = '<div class="visit">';
      if (vi.hours) html += `<div class="v-row"><span class="v-ic">${ICON.clock}</span><div><small>${esc(t('visitHours'))}</small><b>${esc(L(vi.hours))}</b>${vi.hoursNote ? `<p>${esc(L(vi.hoursNote))}</p>` : ''}</div></div>`;
      if (state.site.phone) html += `<a class="v-row" href="tel:${esc(state.site.phone.replace(/[^+\d]/g, ''))}"><span class="v-ic">${ICON.phone}</span><div><small>${esc(t('switchboard'))}</small><b>${esc(state.site.phone)}</b></div></a>`;
      if (state.site.address) html += `<div class="v-row"><span class="v-ic">${ICON.map}</span><div><small>${esc(state.site.fullName || state.site.name)}</small><b>${esc(state.site.address)}</b></div></div>`;
      html += '<div class="v-btns">'
        + (visible.some((p) => p.category === 'parken') ? `<button data-cat="parken">${ICON.parken}${esc(t('arrivalParking'))}</button>` : '')
        + (visible.some((p) => p.category === 'oev') ? `<button data-cat="oev">${ICON.oev}${esc(t('publicTransport'))}</button>` : '')
        + (state.poiById.has('cafeteria') ? `<button data-poi="cafeteria">${ICON.service}${esc(t('foodDrink'))}</button>` : '')
        + `</div><p class="v-note">${esc(t('infoNoWarranty'))}</p></div>`;
    return html;
  }
  // Handy: einfache Startseite mit großen Kacheln (gut für ältere Menschen)
  const isMobile = () => innerWidth < 760;
  function mobileHome(visible) {
    const has = (c) => visible.some((p) => p.category === c);
    const T = [];
    if (state.poiById.has('information')) T.push(`<button class="mtile" data-poi="information">${ICON.info}<span>${esc(nm(state.poiById.get('information')).split(' / ')[0])}</span></button>`);
    if (has('wc')) T.push(`<button class="mtile" data-quick="wc">${ICON.wc}<span>${esc(t('qWc'))}</span></button>`);
    if (state.poiById.has('cafeteria')) T.push(`<button class="mtile" data-poi="cafeteria">${ICON.service}<span>${esc(t('foodDrink'))}</span></button>`);
    for (const c of ['station', 'ambulanz', 'klinik']) if (has(c)) T.push(`<button class="mtile" data-cat="${c}">${ICON[c]}<span>${esc(t('cat.' + c))}</span></button>`);
    if (has('parken')) T.push(`<button class="mtile" data-cat="parken">${ICON.parken}<span>${esc(t('cat.parken'))}</span></button>`);
    T.push(`<button class="mtile" data-cat="__visit">${ICON.clock}<span>${esc(t('visitorInfo'))}</span></button>`);
    T.push(`<button class="mtile all" data-cat="__all">${ICON.arrow}<span>${esc(t('allTargets'))}</span></button>`);
    let h = '<div class="mtop">' + (state.poiById.has('notaufnahme') ? `<button class="memerg" data-quick="notaufnahme">${ICON.notfall}<span>${esc(nm(state.poiById.get('notaufnahme')).split(' / ')[0])}</span></button>` : '')
      + `<button class="memerg mexit" data-exit>${ICON.exit}<span>${esc(t('exitBtn'))}</span></button></div>`;
    return h + `<div class="mtiles">${T.join('')}</div>`;
  }
  function renderResults() {
    const q = norm($('#search').value.trim());
    $('#search-clear').hidden = !q;
    const visible = visiblePois();
    const box = $('#results');
    let html = '';
    document.body.classList.toggle('m-home', !q && !state.cat);
    document.body.classList.toggle('m-list', !!(q || state.cat));
    if (q) {
      const hits = visible.filter((p) => norm(Object.values(p.name).join(' ') + ' ' + t('cat.' + p.category) + ' ' + I18N.de.cat[p.category] + ' ' + I18N.en.cat[p.category] + ' ' + buildingName(p.building) + ' ' + (p.room || '')).includes(q));
      // Treffer im Namen zuerst, dann nach Kategorie
      const score = (p) => (norm(nm(p)).startsWith(q) ? 0 : norm(nm(p)).includes(q) ? 1 : 2);
      hits.sort((a, b) => score(a) - score(b) || CAT_ORDER.indexOf(a.category) - CAT_ORDER.indexOf(b.category) || nm(a).localeCompare(nm(b)));
      const wcs = hits.filter((p) => p.category === 'wc');
      const list = hits.filter((p) => p.category !== 'wc');
      html = `<div class="sec-head"><h3>${esc(t('hits', hits.length))}</h3></div>`;
      if (wcs.length) html += `<button class="card wc-near" data-quick="wc"><span class="lvl" style="--c:${CAT_COLOR.wc}">${ICON.wc}</span><span class="card-txt"><b>${esc(t('qWc'))}</b><small>${esc(t('places', wcs.length))}</small></span>${ICON.arrow}</button>`;
      html += list.length || wcs.length ? list.slice(0, 60).map(poiItem).join('') : `<p class="muted empty">${esc(t('noResults'))}</p>`;
    } else if (state.cat === '__visit' || state.cat === '__all') {
      const vis = state.cat === '__visit';
      html = `<div class="cat-head"><button class="back" data-home>‹ ${esc(t('back'))}</button><div class="cat-title"><span class="ci">${vis ? ICON.clock : ICON.arrow}</span><div><h2>${esc(t(vis ? 'visitorInfo' : 'allTargets'))}</h2></div></div></div>`;
      if (vis) html += visitHtml(visible);
      else {
        const cats = CAT_ORDER.filter((c) => visible.some((p) => p.category === c));
        const BAR = ['#e20000', '#575757', '#9c1006', '#333333'];
        html += '<div class="catbars">' + cats.map((c, i) => `<button class="catbar" data-cat="${c}" style="--b:${BAR[i % BAR.length]}"><span class="ci">${ICON[c] || ''}</span><b>${esc(t('cat.' + c))}</b><small>${visible.filter((p) => p.category === c).length}</small><span class="ar">→</span></button>`).join('') + '</div>';
      }
    } else if (state.cat) {
      const items = visible.filter((p) => p.category === state.cat).sort((a, b) => (a.building || 'zz').localeCompare(b.building || 'zz') || a.level - b.level || nm(a).localeCompare(nm(b)));
      html = `<div class="cat-head" style="--c:${CAT_COLOR[state.cat]}">
          <button class="back" data-home>‹ ${esc(t('categories'))}</button>
          <div class="cat-title"><span class="ci">${ICON[state.cat] || ''}</span><div><h2>${esc(t('cat.' + state.cat))}</h2><small>${esc(t('places', items.length))}</small></div></div>
          <button class="map-toggle${state.mapCat === state.cat ? ' on' : ''}" data-mapcat>${ICON.map}${esc(t(state.mapCat === state.cat ? 'shownOnMap' : 'showOnMap'))}</button>
        </div>`;
      // nach Gebäude gruppiert – so sieht man sofort, was nah beieinander liegt
      let lastB = null;
      for (const p of items) {
        const bkey = p.building || '';
        if (bkey !== lastB) { html += `<h4 class="grp">${esc(p.building ? buildingName(p.building) : t('outdoorArea'))}</h4>`; lastB = bkey; }
        html += poiItem(p);
      }
    } else {
      if (state.here && state.poiById.has(state.here)) {
        const hp = state.poiById.get(state.here);
        html += `<div class="here-card"><span class="hc-ic"><i></i></span><div><small>${esc(t('youAreHere'))}</small><b>${esc(nm(hp))}</b><span>${esc(hp.building ? levelShort(hp.level) + ' | ' + buildingName(hp.building) : t('outdoorArea'))}</span><p>${esc(t('hereHint'))}</p>${(() => { const lr = lastTrip(); return lr && lr.to !== state.here ? `<button class="hc-go" data-herego="${esc(lr.to)}">${esc(t('continueTo', nm(state.poiById.get(lr.to))))} ›</button>` : ''; })()}</div><button class="hc-x" data-clearhere aria-label="×">×</button></div>`;
      }
      if (isMobile()) {
        const lt = !state.here && lastTrip();
        if (lt) html += `<button class="resume" data-resume><span class="qi">${ICON.route}</span><span><small>${esc(t('continueRoute'))}</small><b>${esc(nm(state.poiById.get(lt.to)))}</b></span>${ICON.arrow}</button>`;
        html += mobileHome(visible);
      } else {
      // Startseite: wichtige Ziele (Chips) · Kategorien (Balken) · Bereiche mit Karten
      const IMP = [['notaufnahme', 'notfall'], ['__exit', 'exit'], ['information', 'info'], ['aufnahme', 'verwaltung'], ['__wc', 'wc'], ['labor', 'diagnostik'], ['cafeteria', 'service'], ['haupteingang', 'arrow'], ['tiefgarage', 'parken']];
      html += '<div class="imp-wrap"><button class="imp-nav prev" data-impnav="-1" aria-label="‹">‹</button><div class="imp-row">' + IMP.filter(([id]) => id === '__wc' || id === '__exit' || state.poiById.has(id)).map(([id, ic]) => {
        if (id === '__exit') return `<button class="imp exit" data-exit>${ICON.exit}<span>${esc(t('exitBtn'))}</span></button>`;
        const label = id === '__wc' ? t('qWc') : nm(state.poiById.get(id)).split(' / ')[0];
        return `<button class="imp${id === 'notaufnahme' ? ' urgent' : ''}" ${id === '__wc' || id === 'notaufnahme' ? `data-quick="${id === '__wc' ? 'wc' : id}"` : `data-poi="${esc(id)}"`}>${ICON[ic] || ''}<span>${esc(label)}</span></button>`;
      }).join('') + '</div><button class="imp-nav next" data-impnav="1" aria-label="›">›</button></div>';
      let last = null;
      try { last = JSON.parse(localStorage.getItem('kw-lastroute') || 'null'); } catch (e) { /* privat */ }
      if (!state.here && last && last.site === state.siteId && Date.now() - last.ts < 12 * 3600e3 && state.poiById.has(last.to)) {
        html += `<button class="resume" data-resume><span class="qi">${ICON.route}</span><span><small>${esc(t('continueRoute'))}</small><b>${esc(nm(state.poiById.get(last.to)))}</b></span>${ICON.arrow}</button>`;
      }
      const cats = CAT_ORDER.filter((c) => visible.some((p) => p.category === c));
      const BAR = ['#e20000', '#575757', '#9c1006', '#333333'];
      const shown = showAllCats ? cats : cats.slice(0, 5);
      html += `<div class="sec-head"><h3>${esc(t('categories'))}</h3></div><div class="catbars">`
        + shown.map((c, i) => `<button class="catbar" data-cat="${c}" style="--b:${BAR[i % BAR.length]}"><span class="ci">${ICON[c] || ''}</span><b>${esc(t('cat.' + c))}</b><small>${visible.filter((p) => p.category === c).length}</small><span class="ar">→</span></button>`).join('')
        + '</div>';
      if (cats.length > 5) html += `<button class="loadmore" data-morecats>${esc(t(showAllCats ? 'fewerCats' : 'loadMore'))}</button>`;
      // Bereiche des Klinikums (Stationen, Ambulanzen, Kliniken, …)
      const AREAS = [['station', ['station']], ['ambulanz', ['ambulanz']], ['klinik', ['klinik']], ['diagnostik', ['diagnostik', 'therapie']], ['service', ['service']]];
      html += `<h2 class="big-head">${esc(t('areas'))}</h2>`;
      for (const [key, cs] of AREAS) {
        const items = visible.filter((p) => cs.includes(p.category));
        if (!items.length) continue;
        const title = cs.length > 1 ? t('diagTher') : t('cat.' + key);
        html += `<div class="sec-head"><h3>${esc(title)}</h3><button class="link" data-showmap="${key}">${esc(t('showOnMap'))}</button></div><div class="lcards">`
          + items.slice(0, 4).map(lcard).join('') + '</div>';
        if (items.length > 4) html += `<button class="link more-link" data-cat="${key}">${esc(t('allOf', items.length))} ›</button>`;
      }
      html += `<h2 class="big-head">${esc(t('visitorInfo'))}</h2>` + visitHtml(visible);
      }
    }
    box.innerHTML = html;
    // Ziel gewählt -> direkt die Route mit „Start“ (Details gibt es über die Karte)
    box.querySelectorAll('[data-poi]').forEach((b) => b.addEventListener('click', () => routeTo(b.dataset.poi)));
    box.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => routeTo(b.dataset.go)));
    box.querySelectorAll('[data-cat]').forEach((b) => b.addEventListener('click', () => openCategory(b.dataset.cat)));
    box.querySelectorAll('[data-quick]').forEach((b) => b.addEventListener('click', () => routeTo(b.dataset.quick === 'wc' ? '__wc' : b.dataset.quick)));
    box.querySelectorAll('[data-home]').forEach((b) => b.addEventListener('click', () => { openCategory(null); if (state.here) showHereView(); else fitCampus(state.buildingsGeo, true); }));
    box.querySelectorAll('[data-resume]').forEach((b) => b.addEventListener('click', () => {
      const last = lastTrip() || JSON.parse(localStorage.getItem('kw-lastroute'));
      state.mode = last.mode || state.mode; state.viaParking = last.park === true; state.from = '__gps'; state.to = last.to; showRoute();
    }));
    box.querySelectorAll('[data-morecats]').forEach((b) => b.addEventListener('click', () => { showAllCats = !showAllCats; renderResults(); }));
    const row = box.querySelector('.imp-row');
    if (row) {
      const wrap = row.parentElement;
      const upd = () => { wrap.classList.toggle('at-start', row.scrollLeft < 4); wrap.classList.toggle('at-end', row.scrollLeft + row.clientWidth > row.scrollWidth - 4); };
      row.addEventListener('scroll', upd, { passive: true }); requestAnimationFrame(upd);
      wrap.querySelectorAll('[data-impnav]').forEach((b) => b.addEventListener('click', () => row.scrollBy({ left: +b.dataset.impnav * row.clientWidth * 0.7, behavior: 'smooth' })));
      // Mausrad senkrecht -> waagrecht scrollen
      row.addEventListener('wheel', (e) => { if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && row.scrollWidth > row.clientWidth) { const before = row.scrollLeft; row.scrollLeft += e.deltaY; if (row.scrollLeft !== before) e.preventDefault(); } }, { passive: false });
      // Mit der Maus ziehen
      let drag = null;
      row.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse') drag = { x: e.clientX, s: row.scrollLeft, moved: false }; });
      window.addEventListener('pointermove', (e) => { if (!drag) return; const dx = e.clientX - drag.x; if (Math.abs(dx) > 5) { drag.moved = true; row.style.scrollSnapType = 'none'; } row.scrollLeft = drag.s - dx; });
      window.addEventListener('pointerup', () => { if (drag && drag.moved) { row.addEventListener('click', (ev) => { ev.stopPropagation(); ev.preventDefault(); }, { capture: true, once: true }); } drag = null; row.style.scrollSnapType = ''; });
    }
    box.querySelectorAll('[data-clearhere]').forEach((b) => b.addEventListener('click', clearHere));
    box.querySelectorAll('[data-exit]').forEach((b) => b.addEventListener('click', goExit));
    box.querySelectorAll('[data-herego]').forEach((b) => b.addEventListener('click', () => goInside(state.here, b.dataset.herego)));
    box.querySelectorAll('[data-showmap]').forEach((b) => b.addEventListener('click', () => { openCategory(b.dataset.showmap); if (state.mapCat !== b.dataset.showmap) toggleMapCat(b.dataset.showmap); }));
    box.querySelectorAll('[data-mapcat]').forEach((b) => b.addEventListener('click', () => toggleMapCat(state.cat)));
  }
  function openCategory(c) {
    state.cat = c;
    if (state.mapCat && state.mapCat !== c) toggleMapCat(null);
    $('#search').value = '';
    renderChips(); renderResults();
    $('#view-search').scrollTop = 0;
  }
  function routeTo(id) {
    if (!id || (id !== '__wc' && !state.poiById.has(id))) return;
    state.to = id;
    // Start: am Info-Bildschirm der Bildschirm, sonst „Mein Standort“ (mit Auto/Rad/zu Fuß)
    state.from = state.here && state.here !== id ? state.here : (state.from && state.from !== id) ? state.from : (state.kiosk || '__gps');
    if (state.here) state.mode = 'walk';
    if (id !== '__wc') pushRecent(id);
    if (state.to !== id) state.to = id;
    showRoute();
  }
  // Kategorie auf der Karte hervorheben: nur deren Punkte zeigen und hinzoomen
  function toggleMapCat(c) {
    state.mapCat = state.mapCat === c ? null : c;
    if (map && map.getLayer('poi-dots')) {
      map.setFilter('poi-dots', poiFilter());
      map.setFilter('poi-labels', ['all', poiFilter(), ['!=', ['get', 'category'], 'wc']]);
    }
    if (state.mapCat) {
      const items = visiblePois().filter((p) => p.category === state.mapCat);
      if (items.length) {
        const b = new maplibregl.LngLatBounds(items[0].coord, items[0].coord);
        items.forEach((p) => b.extend(p.coord));
        // Ebene mit den meisten Treffern anzeigen
        const cnt = {}; items.filter((p) => p.building).forEach((p) => { cnt[p.level] = (cnt[p.level] || 0) + 1; });
        const best = Object.entries(cnt).sort((x, y) => y[1] - x[1])[0];
        if (best && +best[0] !== state.level) setLevel(+best[0]);
        map.fitBounds(b, { padding: mapPadding(), maxZoom: 18.2, duration: 800 });
      }
      if (innerWidth < 760) document.body.classList.add('sheet-collapsed');
    }
    renderResults();
  }

  // ------------------------------------------------------------ Views
  function setView(v) {
    state.view = v;
    ['search', 'detail', 'route'].forEach((x) => { $('#view-' + x).hidden = x !== v; document.body.classList.toggle('view-' + x, x === v); });
    document.body.classList.remove('sheet-collapsed');
    if (v !== 'route') { stopFollow(); setExt(null); }
    if (typeof showHere === 'function' && map) showHere();
  }

  let hereMarker = null;
  function showHere() {
    if (hereMarker) { hereMarker.remove(); hereMarker = null; }
    if (!state.here || state.view === 'route') return;
    const el = document.createElement('div'); el.className = 'here-pin';
    el.innerHTML = `<span class="hp-label">${esc(t('youAreHere'))}</span><svg class="hp-icon" viewBox="0 0 40 52" width="40" height="52" aria-hidden="true"><path d="M20 50.5C20 50.5 3 31.5 3 19.5a17 17 0 0 1 34 0c0 12-17 31-17 31z" fill="#e20000" stroke="#fff" stroke-width="3"/><circle cx="20" cy="19.5" r="7.5" fill="#fff" stroke="none"/></svg>`;
    hereMarker = new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat(state.poiById.get(state.here).coord).addTo(map);
  }
  function clearHere() {
    state.here = null; state.from = null; showHere(); renderResults();
  }
  let detailMarker = null;
  function showDetail(id, fly) {
    const p = state.poiById.get(id);
    if (!p) return;
    pushRecent(id);
    setView('detail');
    const rows = [];
    if (p.building) rows.push([t('building'), buildingName(p.building)]);
    if (p.building) rows.push([t('level'), levelName(p.level)]);
    if (p.room) rows.push([t('room'), p.room]);
    if (p.opening_hours) rows.push([t('openingHours'), p.opening_hours]);
    if (p.phone) rows.push([t('phone'), p.phone]);
    $('#detail').innerHTML = `
      <div class="detail-cat"><i style="background:${CAT_COLOR[p.category]}"></i>${esc(t('cat.' + p.category))}</div>
      <h2>${esc(nm(p))}</h2>
      ${p.demo ? `<p class="demo-note">⚠ ${esc(t('demoHint'))}</p>` : ''}
      <dl>${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
      <div class="detail-actions">
        <button class="btn d-go" id="d-to">${esc(t('navHere'))} <svg viewBox="0 0 24 24"><path d="M8 5l11 7-11 7z" fill="currentColor"/></svg></button>
      </div>
      <div class="qr-box">
        <div class="qr-img">${qrSvg(shareUrl(p.id), 4)}</div>
        <div><strong>${esc(t('scanTitle'))}</strong><p>${esc(t('scanText'))}</p></div>
      </div>
      <h4 class="d-h">${esc(t('place'))}</h4>
      <p class="d-place">${esc(p.building ? `${buildingName(p.building)} | ${levelName(p.level)}` : t('outdoorArea'))} | ${esc(state.site.name)}</p>
      <h4 class="d-h">${esc(t('functions'))}</h4>
      <button class="btn share-btn" id="d-share">${ICON.share} ${esc(t('share'))}</button>`;
    $('#d-share').onclick = () => share(p.id);
    $('#d-to').onclick = () => routeTo(p.id);
    if (p.building) setLevel(p.level);
    if (detailMarker) detailMarker.remove();
    detailMarker = new maplibregl.Marker({ element: pin('end'), anchor: 'bottom' }).setLngLat(p.coord).addTo(map);
    if (fly) map.flyTo({ center: p.coord, zoom: Math.max(map.getZoom(), 18.2), duration: 800, padding: mapPadding() });
  }

  // Eigene Position während der Führung: pulsierender Punkt mit Pfeil in Gehrichtung (Karte ist in Gehrichtung gedreht)
  const NAV_FIG = {
    walk: '<circle class="h" cx="13" cy="4.5" r="2.1"/><path d="M10 21l2.5-6.5L15 17v4M9 11l1.5-4 3 .8 2 3.7 2.5 1M10.5 7L7 9.5V13"/>',
    bike: '<circle cx="6" cy="16" r="3.5"/><circle cx="18" cy="16" r="3.5"/><path d="M6 16l4-7h6l2 7M10 9l3 7h-7M9 6.5h3M15 9l-1.2-3H16"/>',
    car: '<path d="M5 16.5V12l2-5h10l2 5v4.5M3.5 12h17M5 16.5h14v2h-2.5M5 16.5v2h2.5"/>',
  };
  // Eigene Position während der Führung: Figur (Fußgänger/Rad/Auto) im roten Kreis, davor ein Richtungspfeil.
  // Die Karte ist in Gehrichtung gedreht – der Pfeil zeigt deshalb immer nach vorn.
  function navPin(mode) {
    const d = document.createElement('div'); d.className = 'est-pin';
    d.innerHTML = '<i></i><i></i><em><svg viewBox="0 0 20 14"><path d="M10 1.5L18.5 12.5H1.5z" fill="#e20000" stroke="#fff" stroke-width="2" stroke-linejoin="round"/></svg></em>'
      + `<b><svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">${NAV_FIG[mode] || NAV_FIG.walk}</svg></b>`;
    return d;
  }
  function pin(kind) {
    const el = document.createElement('div');
    el.className = 'pin ' + kind;
    if (kind === 'end') el.innerHTML = '<svg viewBox="0 0 40 52"><path d="M20 50C20 50 37 31 37 18.5A17 17 0 0 0 3 18.5C3 31 20 50 20 50Z" fill="#333" stroke="#fff" stroke-width="3"/><path d="M14 30V9" stroke="#fff" stroke-width="2.6" stroke-linecap="round"/><path d="M15 9.5h12l-3 5 3 5H15z" fill="#e20000" stroke="#fff" stroke-width="1.2" stroke-linejoin="round"/></svg>';
    return el;
  }
  function mapPadding() {
    const mobile = innerWidth < 760;
    const ph = (document.getElementById('panel') || {}).offsetHeight || innerHeight * 0.42;
    return mobile ? { top: state.view === 'route' ? 140 : 40, bottom: state.view === 'route' ? innerHeight * 0.5 : Math.min(ph, innerHeight * 0.6), left: 20, right: 60 } : { top: 40, bottom: 40, left: 420, right: 80 };
  }

  // ------------------------------------------------------------ Route
  const isExternal = (id) => id === '__gps' || (typeof id === 'string' && id.startsWith('@'));
  function fillRouteSelects() {
    const visible = state.pois.filter((p) => !p.id.startsWith('aufzug-') && p.category !== 'wc');
    const groups = CAT_ORDER.map((c) => {
      const items = visible.filter((p) => p.category === c).sort((a, b) => nm(a).localeCompare(nm(b)));
      if (!items.length) return '';
      return `<optgroup label="${esc(t('cat.' + c))}">${items.map((p) => `<option value="${esc(p.id)}">${esc(nm(p))}${p.building ? ' · ' + esc(levelShort(p.level)) : ''}</option>`).join('')}</optgroup>`;
    }).join('');
    const ext = `<option value="__gps">${esc(t('myLocation'))}</option>`
      + (arrival ? `<optgroup label="${esc(t('arrivalFrom'))}">${arrival.origins.map((o) => `<option value="@${esc(o.id)}">${esc(o.name[state.lang] || o.name.de)}</option>`).join('')}</optgroup>` : '');
    const wcs = `<option value="__wc">${esc(t('cat.wc'))} (${esc(t('nearest'))})</option>`;
    $('#route-from').innerHTML = `<option value="">– ${esc(t('start'))} –</option>` + ext + groups;
    $('#route-to').innerHTML = `<option value="">– ${esc(t('dest'))} –</option>` + wcs + groups;
    if (state.from) $('#route-from').value = state.from;
    if (state.to) $('#route-to').value = state.to;
  }

  let markers = [];
  function showMarkers(startCoord) {
    markers.forEach((m) => m.remove()); markers = [];
    if (detailMarker) { detailMarker.remove(); detailMarker = null; }
    const sc = startCoord || (state.from && state.poiById.has(state.from) ? state.poiById.get(state.from).coord : null);
    if (sc) markers.push(new maplibregl.Marker({ element: pin(isExternal(state.from) ? 'me' : 'start') }).setLngLat(sc).addTo(map));
    if (state.to && state.poiById.has(state.to)) markers.push(new maplibregl.Marker({ element: pin('end'), anchor: 'bottom' }).setLngLat(state.poiById.get(state.to).coord).addTo(map));
  }

  function nearestWc(fromNode) {
    let best = null, bestD = Infinity;
    for (const p of state.pois) {
      if (p.category !== 'wc') continue;
      const r = state.graph.route(fromNode, p.node, { accessible: state.accessible });
      if (!r) continue;
      const d = KWRouter.instructions(r, { t, levelName, buildingName }).distance;
      if (d < bestD) { bestD = d; best = p.id; }
    }
    return best;
  }

  // ---- Anreise (Auto / Rad / zu Fuß) bis zum Campus
  const SPEED = { car: 8.5, bike: 4.2, walk: 1.25 };           // m/s für Schätzungen
  const PROFILE = { car: 'routed-car', bike: 'routed-bike', walk: 'routed-foot' };
  const DRIVE_TO = { 'tiefgarage-einfahrt': 'tiefgarage' };    // Zufahrt -> Fußweg beginnt hier
  function locate() {
    return new Promise((resolve) => {
      if (state.gps && Date.now() - state.gps.ts < 60000) return resolve(state.gps.c);
      if (!navigator.geolocation) return resolve(null);
      navigator.geolocation.getCurrentPosition(
        (pos) => { state.gps = { c: [pos.coords.longitude, pos.coords.latitude], ts: Date.now() }; resolve(state.gps.c); },
        () => resolve(null), { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 });
    });
  }
  // Liegt der Punkt auf dem Klinikgelände (Gebäude-Umriss + Rand von ca. 120 m)?
  let campusBox = null;
  function inCampus(c) {
    if (!campusBox && state.buildingsGeo) {
      let x0 = 180, y0 = 90, x1 = -180, y1 = -90;
      const walk = (a) => { if (typeof a[0] === 'number') { x0 = Math.min(x0, a[0]); x1 = Math.max(x1, a[0]); y0 = Math.min(y0, a[1]); y1 = Math.max(y1, a[1]); } else a.forEach(walk); };
      state.buildingsGeo.features.forEach((f) => walk(f.geometry.coordinates));
      const dy = 120 / 111320, dx = dy / Math.cos(((y0 + y1) / 2) * Math.PI / 180);
      campusBox = [x0 - dx, y0 - dy, x1 + dx, y1 + dy];
    }
    return !!campusBox && c[0] >= campusBox[0] && c[0] <= campusBox[2] && c[1] >= campusBox[1] && c[1] <= campusBox[3];
  }
  function nearestNode(c, maxDist) {
    let best = null, bd = maxDist;
    for (const n of state.graph.nodes.values()) {
      if (n.l !== 0 || !['outdoor', 'entrance', 'poi'].includes(n.k)) continue;
      const d = KWRouter.meters(c, n.c);
      if (d < bd) { bd = d; best = n; }
    }
    return best;
  }
  function handoverCandidates(mode) {
    if (mode === 'car') {
      if (!state.viaParking) return ['ausstiegszone'];
      return state.accessible ? ['behindertenparkplatz'] : ['tiefgarage-einfahrt', 'parkplatz-24012017'];
    }
    return ['haupteingang']; // Rad & zu Fuß: immer zum Haupteingang
  }
  async function externalLeg(originKey, coord, mode, h) {
    const key = `${originKey.replace('@', '')}|${mode === 'walk' ? 'foot' : mode}|${h}`;
    if (originKey.startsWith('@') && arrival && arrival.routes[key]) {
      const r = arrival.routes[key]; return { d: r.d, t: r.t, g: r.g, estimate: false };
    }
    const dest = state.poiById.get(h).coord;
    try {
      const ctrl = new AbortController(); const tm = setTimeout(() => ctrl.abort(), 6000);
      const res = await fetch(`https://routing.openstreetmap.de/${PROFILE[mode]}/route/v1/driving/${coord[0]},${coord[1]};${dest[0]},${dest[1]}?overview=full&geometries=geojson&steps=true`, { signal: ctrl.signal });
      clearTimeout(tm);
      const j = await res.json();
      const r = j.routes[0];
      return { d: Math.round(r.distance), t: Math.round(r.duration), g: r.geometry.coordinates, steps: r.legs && r.legs[0] ? r.legs[0].steps : null, estimate: false };
    } catch (e) {
      const d = KWRouter.meters(coord, dest) * 1.35;
      return { d: Math.round(d), t: Math.round(d / SPEED[mode]), g: [coord, dest], estimate: true };
    }
  }
  function setExt(leg) {
    if (map && map.getSource('route-ext')) map.getSource('route-ext').setData(leg ? { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { estimate: leg.estimate }, geometry: { type: 'LineString', coordinates: leg.g } }] } : empty());
  }
  const fmtMin = (sec) => { const m = Math.max(1, Math.round(sec / 60)); return m >= 60 ? `${Math.floor(m / 60)} ${t('hours')} ${m % 60} ${t('minutes')}` : `${m} ${t('minutes')}`; };
  const fmtDist = (m) => (m >= 1000 ? `${(m / 1000).toLocaleString(state.lang === 'de' ? 'de-AT' : 'en-GB', { maximumFractionDigits: 1 })} ${t('km')}` : `${Math.round(m)} ${t('meters')}`);

  let routeToken = 0;
  async function showRoute() {
    const token = ++routeToken;
    setView('route');
    fillRouteSelects();
    updateUrl();
    const sum = $('#route-summary'), list = $('#steps'), note = $('#route-note');
    note.hidden = true; note.textContent = '';
    $('#chip-acc').setAttribute('aria-pressed', String(state.accessible));
    $('#chip-park').setAttribute('aria-pressed', String(state.viaParking));
    document.querySelectorAll('#modes button').forEach((b) => { b.classList.toggle('active', b.dataset.mode === state.mode); b.setAttribute('aria-checked', String(b.dataset.mode === state.mode)); b.title = t('mode' + b.dataset.mode[0].toUpperCase() + b.dataset.mode.slice(1)); });
    if (!state.from || !state.to) { sum.innerHTML = ''; list.innerHTML = ''; setRoute(null); setExt(null); showMarkers(); setExternalUi(false); return; }

    // 1) Startpunkt bestimmen
    let startNode = null, startCoord = null, startLabel = '', leg = null, legMode = null, handover = null;
    const ext = isExternal(state.from);
    if (ext) {
      if (state.from === '__gps') {
        sum.innerHTML = `<p class="muted">${esc(t('locating'))}</p>`;
        startCoord = await locate();
        if (token !== routeToken) return;
        startLabel = t('myLocation');
        if (!startCoord) { note.hidden = false; note.textContent = t('gpsFailed'); }
      } else {
        const o = arrival && arrival.origins.find((x) => '@' + x.id === state.from);
        startCoord = o ? o.coord : null; startLabel = o ? (o.name[state.lang] || o.name.de) : '';
      }
      // Schon auf dem Klinikgelände / im Gebäude? Dann zu Fuß ab dem nächsten Wegpunkt (GPS im Haus ist ungenau)
      const onCampus = startCoord && (nearestNode(startCoord, 45) || (inCampus(startCoord) && nearestNode(startCoord, 500)));
      if (!startCoord) { startNode = state.poiById.get(state.site.defaultStart).node; startLabel = nm(state.poiById.get(state.site.defaultStart)); }
      else if (onCampus) {
        startNode = onCampus.id; state.mode = 'walk'; state.viaParking = false;
        note.hidden = false; note.textContent = t('onCampusNote');
      }
    } else {
      startNode = state.poiById.get(state.from).node;
      startLabel = nm(state.poiById.get(state.from));
    }
    const needLeg = ext && startCoord && !startNode;
    setExternalUi(needLeg);

    // 2) Ziel (nächstes WC abhängig vom Start)
    let toId = state.to;
    if (toId === '__wc') {
      const base = startNode || state.poiById.get(handoverCandidates('walk')[0]).node;
      toId = nearestWc(base);
      if (!toId) { sum.innerHTML = `<p class="muted">${esc(t('noRoute'))}</p>`; return; }
      state.to = toId; fillRouteSelects(); updateUrl();
    }
    const B = state.poiById.get(toId);

    // 3) Übergabepunkt (Parkplatz / Eingang) mit kürzestem Fußweg zum Ziel
    const walkRoute = (fromNode) => {
      let path = state.graph.route(fromNode, B.node, { accessible: state.accessible });
      let warn = false;
      if (!path && state.accessible) { path = state.graph.route(fromNode, B.node, {}); warn = !!path; }
      return path ? { path, warn, ins: KWRouter.instructions(path, { t, levelName, buildingName }) } : null;
    };
    let inner = null;
    if (needLeg) {
      legMode = state.mode;
      let best = null;
      for (const h of handoverCandidates(legMode)) {
        const wf = state.poiById.get(DRIVE_TO[h] || h);
        if (!wf) continue;
        const r = walkRoute(wf.node);
        if (r && (!best || r.ins.distance < best.r.ins.distance)) best = { h, r, wf };
      }
      if (!best) { sum.innerHTML = `<p class="muted">${esc(t('noRoute'))}</p>`; return; }
      handover = best;
      inner = best.r;
      leg = await externalLeg(state.from === '__gps' ? '__gps' : state.from, startCoord, legMode, best.h);
      if (token !== routeToken) return;
    } else {
      inner = walkRoute(startNode);
    }
    if (!inner) { sum.innerHTML = `<p class="muted">${esc(t('noRoute'))}</p>`; list.innerHTML = ''; setRoute(null); setExt(null); return; }
    const { path, ins, warn } = inner;
    state.route = { path, ins, leg, handover: handover && handover.h, legMode };

    // 4) Zusammenfassung
    const totalSec = (leg ? leg.t : 0) + ins.minutes * 60;
    const totalM = (leg ? leg.d : 0) + ins.distance;
    sum.innerHTML = `<div class="sum-top"><span class="big">${esc(fmtMin(totalSec))}</span> <span class="dist">${esc(fmtDist(totalM))}</span>${state.accessible && !warn ? ' <span class="acc-badge">♿</span>' : ''}</div>
      <div class="sum-dest">${esc(nm(B))}</div><small>${esc(B.building ? `${buildingName(B.building)} | ${levelName(B.level)}` : t('outdoorArea'))}</small>
      ${warn ? `<p class="demo-note">⚠ ${esc(t('noStepFree'))}</p>` : ''}`;
    if (leg && leg.estimate) { note.hidden = false; note.textContent = t('extEstimate'); }
    else if (leg && legMode === 'car') { note.hidden = false; note.textContent = t(state.viaParking ? 'afterPark' : 'dropOffNote'); }

    // 5) Schritte
    const first = path[0].node;
    const startName = needLeg ? nm(handover.wf) : (startNode && !state.poiById.has(state.from) ? startLabel : nm(state.poiById.get(state.from) || state.poiById.get(state.site.defaultStart)));
    const steps = [];
    if (leg) {
      const hp = state.poiById.get((state.site.navTargets || {})[handover.h] || handover.h);
      steps.push({ text: `${t(legMode === 'car' ? 'stepCar' : legMode === 'bike' ? 'stepBike' : 'stepFoot', nm(hp))} · ${fmtDist(leg.d)} · ${fmtMin(leg.t)}`, level: '', icon: legMode === 'car' ? '🚗' : legMode === 'bike' ? '🚲' : '🚶', ext: true });
      steps.push({ text: t(legMode === 'car' ? (state.viaParking ? 'stepPark' : 'stepDrop') : legMode === 'bike' ? 'stepBikePark' : 'stepStart', nm(handover.wf)), level: '', icon: legMode === 'car' ? (state.viaParking ? 'P' : '⇣') : '●', index: 0 });
    } else {
      steps.push({ text: t('stepStart', startName), level: first.l != null && state.poiById.get(state.from)?.building ? first.l : '', icon: '●', index: 0 });
    }
    steps.push(...ins.steps, { text: t('stepArrive', nm(B)), level: B.building ? B.level : '', icon: '⚑', index: path.length - 1 });
    list.innerHTML = steps.map((st) => `<li data-level="${st.level ?? ''}" data-index="${st.index ?? ''}" ${st.ext ? 'data-ext="1"' : ''}><span class="ic">${st.icon}</span><span>${esc(st.text)}${st.level !== '' && st.level != null ? ` <small>${esc(levelShort(st.level))}</small>` : ''}</span></li>`).join('');
    state.guide = { steps: steps.filter((st) => !st.ext && st.index != null), path, i: 0 };
    list.querySelectorAll('li').forEach((li) => li.addEventListener('click', () => {
      if (li.dataset.ext) { fitAll(leg.g); return; }
      if (li.dataset.level !== '') setLevel(+li.dataset.level);
      const n = path[+li.dataset.index].node;
      map.flyTo({ center: n.c, zoom: 19, duration: 600, padding: mapPadding() });
    }));

    // 6) Karte
    setRoute(path);
    setExt(leg);
    showMarkers(startCoord && !(startNode && !needLeg && !ext) ? startCoord : null);
    setLevel(first.l || 0);
    fitAll([...(leg ? leg.g : []), ...path.map((p) => p.node.c)]);
    if (state.kiosk) renderKioskQr();
  }
  function fitAll(coords) {
    if (!coords.length) return;
    const b = new maplibregl.LngLatBounds(coords[0], coords[0]);
    coords.forEach((c) => b.extend(c));
    map.fitBounds(b, { padding: mapPadding(), maxZoom: 18.6, duration: 800, pitch: state.is3d ? 30 : 0 });
  }
  function setExternalUi(on) {
    document.body.classList.toggle('route-ext-on', on);
    $('#chip-park').hidden = !(on && state.mode === 'car');
    $('#chip-google').hidden = !on;
  }

  function setRoute(path) {
    if (!path) state.route = null;
    const feats = [];
    if (path) {
      let cur = null;
      for (let i = 1; i < path.length; i++) {
        const a = path[i - 1].node, b = path[i].node;
        if (path[i].via === 'elevator' || path[i].via === 'stairs') { cur = null; continue; }
        const outdoor = (a.k === 'outdoor' || a.k === 'poi' || a.k === 'entrance') && (b.k === 'outdoor' || b.k === 'poi' || b.k === 'entrance');
        const key = outdoor ? 'out' : 'l' + b.l;
        if (!cur || cur.key !== key) { cur = { key, f: { type: 'Feature', properties: { level: outdoor ? 0 : b.l, outdoor }, geometry: { type: 'LineString', coordinates: [a.c] } } }; feats.push(cur.f); }
        cur.f.geometry.coordinates.push(b.c);
      }
    }
    if (map && map.getSource('route')) map.getSource('route').setData({ type: 'FeatureCollection', features: feats });
    markLevel();
  }

  // ---- Start: Auto/Rad -> Navigations-App des Handys; zu Fuß -> Mitlaufen auf der Karte
  let watchId = null, meMarker = null;
  // ---- Ausgang: vom wahrscheinlichen Standort zum nächsten Ausgang (oder zurück zum Auto)
  const EXITS = ['haupteingang', 'haupteingang-az'];
  async function goExit() {
    let from = null, why = '';
    const lr = readJson('kw-lastroute');
    const recent = lr && lr.site === state.siteId && Date.now() - lr.ts < 8 * 3600e3 && state.poiById.has(lr.to) && !EXITS.includes(lr.to);
    if (state.here && !EXITS.includes(state.here)) { from = state.here; }
    else if (recent) { from = lr.to; why = 'last'; }
    else {
      const c = await locate();
      if (c && inCampus(c)) { from = '__gps'; }
    }
    if (!from) { from = '__gps'; }
    // Mit dem Auto über den Parkplatz gekommen? Dann zurück zur Tiefgarage
    const pend = readJson('kw-pending');
    const car = recent && ((lr.mode === 'car' && lr.park) || (pend && pend.h === 'tiefgarage')) && state.poiById.has('tiefgarage');
    // Standard: Haupteingang (nur wer in der Tiefgarage geparkt hat, wird zum Auto geführt)
    const to = car ? 'tiefgarage' : (state.poiById.has('haupteingang') ? 'haupteingang' : EXITS.find((x) => state.poiById.has(x)));
    state.from = from; state.to = to; state.mode = 'walk'; state.viaParking = false;
    await showRoute();
    const note = $('#route-note');
    const msg = [why === 'last' ? t('exitFromLast', nm(state.poiById.get(from))) : '', car ? t('exitToCar') : ''].filter(Boolean).join(' ');
    if (msg) { note.hidden = false; note.textContent = msg + (note.textContent && note.textContent !== msg ? ' ' + note.textContent : ''); }
  }
  function startNav(opts) {
    const r = state.route;
    if (!r) return;
    try { localStorage.setItem('kw-lastroute', JSON.stringify({ site: state.siteId, to: state.to, mode: state.mode, park: state.viaParking, ts: Date.now() })); } catch (e) { /* privat */ }
    if (r.leg) {
      const tm = { car: 'driving', bike: 'bicycling', walk: 'walking' }[r.legMode];
      // Google Maps führt genau zum Übergabepunkt (Koordinaten): Haupteingang bzw. Tiefgarage, wenn „Über Parkplatz“ gewählt ist.
      // Den Namen, den Google am Ziel anzeigt, kann eine Web-App nicht festlegen – den Zielnamen zeigt unsere App.
      const navPoi = state.poiById.get((state.site.navTargets || {})[r.handover] || r.handover);
      try { localStorage.setItem('kw-pending', JSON.stringify({ site: state.siteId, to: state.to, h: DRIVE_TO[r.handover] || r.handover, ts: Date.now() })); } catch (e) { /* privat */ }
      const url = `https://www.google.com/maps/dir/?api=1&destination=${navPoi.coord[1].toFixed(6)},${navPoi.coord[0].toFixed(6)}&travelmode=${tm}`;
      if (!opts || !opts.google) { primeTap(); startOutdoor(r, navPoi, url); return; }
      // Google Maps in neuem Tab öffnen – die App bleibt im eigenen Tab.
      // (Mit 'noopener' liefert window.open immer null; deshalb opener danach selbst trennen.)
      const w = window.open(url, '_blank');
      if (w) { try { w.opener = null; } catch (e) { /* egal */ } }
      else location.href = url; // nur wenn der Browser neue Tabs blockiert
      return;
    }
    if (watchId != null || document.body.classList.contains('following')) { stopFollow(); return; }
    // Schritt-für-Schritt-Führung (im Gebäude gibt es kein verlässliches GPS)
    document.body.classList.add('following');
    $('#btn-start').firstElementChild.textContent = t('stopNav');
    if (innerWidth < 760) document.body.classList.add('sheet-collapsed');
    startGuide();
    // GPS-Punkt nur zeigen, wenn man wirklich vor Ort ist (nahe der Route) – sonst nicht wegspringen
    if (navigator.geolocation) {
      let warned = false;
      watchId = navigator.geolocation.watchPosition((pos) => {
        const c = [pos.coords.longitude, pos.coords.latitude];
        const near = Math.min(...r.path.map((p) => distM(c, p.node.c))) < 120 && pos.coords.accuracy < 60;
        // Läuft die Schritt-Erkennung, zeigt nur der rote Pfeil die Position (GPS ist im Haus zu ungenau)
        if (state.guide && state.guide.auto) { if (meMarker) { meMarker.remove(); meMarker = null; } return; }
        if (!near) {
          if (meMarker) { meMarker.remove(); meMarker = null; }
          if (!warned) { warned = true; toast(t('gpsFar')); }
          return;
        }
        if (!meMarker) meMarker = new maplibregl.Marker({ element: pin('me') }).setLngLat(c).addTo(map);
        else meMarker.setLngLat(c);
      }, () => {}, { enableHighAccuracy: true, maximumAge: 2000 });
    }
  }
  function distM(a, b) {
    const k = Math.PI / 180, x = (b[0] - a[0]) * k * Math.cos(((a[1] + b[1]) / 2) * k), y = (b[1] - a[1]) * k;
    return Math.sqrt(x * x + y * y) * 6371000;
  }
  // ---- Ankunft: von Google Maps zurück -> automatisch in die Führung im Klinikum wechseln
  const ENTRANCES = ['haupteingang', 'notfall-eingang', 'haupteingang-az', 'tiefgarage', 'ausstiegszone'];
  const TRIP_MAX_MS = 8 * 3600e3;
  function readJson(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } }
  // zuletzt gewähltes Ziel (für „Weiter zu …“ nach dem Scannen eines „Sie sind hier“-Schilds)
  function lastTrip() {
    const cands = [readJson('kw-pending'), readJson('kw-lastroute')].filter((x) => x && x.site === state.siteId && Date.now() - x.ts < TRIP_MAX_MS && state.poiById.has(x.to));
    return cands.sort((a, b) => b.ts - a.ts)[0] || null;
  }
  // Sensor-Erlaubnis und Sprachausgabe müssen direkt im Tipp freigeschaltet werden (iPhone)
  function primeTap() {
    if (window.KWPdr && !params.has('pdrsim')) KWPdr.requestPermission();
    try { if (voiceOn() && 'speechSynthesis' in window) speechSynthesis.speak(new SpeechSynthesisUtterance('')); } catch (e) { /* egal */ }
  }
  async function goInside(fromId, toId) {
    primeTap();
    try { localStorage.removeItem('kw-pending'); } catch (e) { /* privat */ }
    hideArrival();
    stopFollow();
    state.from = fromId; state.to = toId; state.mode = 'walk'; state.viaParking = false;
    await showRoute();
    if (state.route && !state.route.leg) startNav();
  }
  let arrivalBusy = false;
  function checkArrival() {
    const pend = readJson('kw-pending');
    if (!pend || pend.site !== state.siteId || Date.now() - pend.ts > TRIP_MAX_MS || !state.poiById.has(pend.to)) return;
    if (arrivalBusy || document.body.classList.contains('following') || $('#arrive-card')) return;
    if (!navigator.geolocation) return;
    arrivalBusy = true;
    navigator.geolocation.getCurrentPosition((pos) => {
      arrivalBusy = false;
      const c = [pos.coords.longitude, pos.coords.latitude];
      const ids = [...new Set([pend.h, ...ENTRANCES])].filter((id) => state.poiById.has(id));
      const d = ids.map((id) => ({ id, d: distM(c, state.poiById.get(id).coord) })).sort((a, b) => a.d - b.d);
      if (!d.length || d[0].d > 350) return; // noch nicht am Klinikum
      const planned = d.find((x) => x.id === pend.h);
      const start = planned && planned.d <= d[0].d + 40 ? planned.id : d[0].id;
      showArrival(start, pend.to);
    }, () => { arrivalBusy = false; }, { enableHighAccuracy: true, timeout: 10000, maximumAge: 15000 });
  }
  function showArrival(startId, toId) {
    hideArrival();
    const el = document.createElement('div'); el.id = 'arrive-card'; el.className = 'arrive-card';
    el.innerHTML = `<button class="ac-x" data-ac="x" aria-label="×">×</button>
      <small>${esc(t('arrivedTitle'))}</small>
      <b>${esc(t('continueTo', nm(state.poiById.get(toId))))}</b>
      <span>${esc(t('fromStart', nm(state.poiById.get(startId))))}</span>
      <button class="ac-go" data-ac="go">${esc(t('letsGo'))} ›</button>`;
    el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-ac]'); if (!b) return;
      if (b.dataset.ac === 'go') goInside(startId, toId);
      else { try { localStorage.removeItem('kw-pending'); } catch (x) { /* privat */ } hideArrival(); }
    });
    document.body.appendChild(el);
    speak(t('arrivedTitle'));
  }
  function hideArrival() { const el = document.getElementById('arrive-card'); if (el) el.remove(); }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && state.site) setTimeout(checkArrival, 600); });

  // ---- Navigation bis zum Klinikum direkt in der App (OpenStreetMap-Routing, GPS)
  let od = null; // laufende Außen-Navigation
  const MAN_IC = { left: '↰', 'slight left': '↖', 'sharp left': '↰', right: '↱', 'slight right': '↗', 'sharp right': '↱', straight: '↑', uturn: '↶' };
  function manText(st, last) {
    const m = st.maneuver || {}, mod = m.modifier || 'straight', road = st.name || st.ref || '';
    const on = (x) => (road ? t('odOn', x, road) : x);
    if (m.type === 'arrive' || last) return { ic: '⚑', tx: t('odArrive', od ? od.destName : '') };
    if (m.type === 'depart') return { ic: '↑', tx: road ? t('odDepart', road) : t('odDepart0') };
    if (m.type === 'roundabout' || m.type === 'rotary' || m.type === 'roundabout turn') return { ic: '⟲', tx: on(m.exit ? t('odRoundExit', m.exit) : t('odRound')) };
    if (m.type === 'merge' || m.type === 'on ramp') return { ic: MAN_IC[mod] || '↑', tx: on(t('odRamp')) };
    if (m.type === 'off ramp') return { ic: MAN_IC[mod] || '↗', tx: on(t('odOffRamp')) };
    if (m.type === 'fork') return { ic: MAN_IC[mod] || '↑', tx: on(t(mod.includes('left') ? 'odKeepL' : 'odKeepR')) };
    if ((m.type === 'new name' || m.type === 'continue') && (mod === 'straight' || !mod)) return { ic: '↑', tx: on(t('odStraight')) };
    return { ic: MAN_IC[mod] || '↑', tx: on(t('odTurn.' + mod.replace(' ', '_'))) };
  }
  // Meter-Koordinaten relativ zu einem Bezugspunkt
  function toXY(c, o) { const k = Math.PI / 180; return [(c[0] - o[0]) * k * Math.cos(o[1] * k) * 6371000, (c[1] - o[1]) * k * 6371000]; }
  function prepGeom(g) { const cum = [0]; for (let i = 1; i < g.length; i++) cum.push(cum[i - 1] + distM(g[i - 1], g[i])); return cum; }
  function snap(c, from, to) {
    const g = od.g, cum = od.cum; let best = null;
    for (let i = 1; i < g.length; i++) {
      if (cum[i] < from || cum[i - 1] > to) continue;
      const a = toXY(g[i - 1], c), b = toXY(g[i], c), dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy || 1;
      const f = Math.max(0, Math.min(1, -(a[0] * dx + a[1] * dy) / L)), px = a[0] + f * dx, py = a[1] + f * dy, d = Math.hypot(px, py);
      if (!best || d < best.d) best = { d, s: cum[i - 1] + f * (cum[i] - cum[i - 1]), c: [g[i - 1][0] + f * (g[i][0] - g[i - 1][0]), g[i - 1][1] + f * (g[i][1] - g[i - 1][1])], brg: Math.atan2((g[i][0] - g[i - 1][0]) * Math.cos(g[i][1] * Math.PI / 180), g[i][1] - g[i - 1][1]) * 180 / Math.PI };
    }
    return best;
  }
  function setOdRoute(leg) {
    od.g = leg.g; od.cum = prepGeom(leg.g); od.total = od.cum[od.cum.length - 1] || 1; od.t = leg.t;
    od.steps = (leg.steps || []).map((st, i, arr) => ({ st, ...manText(st, i === arr.length - 1) }));
    let a = 0; od.steps.forEach((x) => { x.at = a; a += x.st.distance || 0; });
    const k = od.total / (a || od.total); od.steps.forEach((x) => { x.at *= k; }); // auf Geometrie-Länge skalieren
    od.s = 0; od.si = 0; od.said = {}; od.off = 0;
    setExt(leg);
  }
  async function fetchOdRoute(c) {
    const r = await externalLeg('__gps', c, od.mode, od.h);
    if (!od) return false;
    if (r && !r.estimate) { setOdRoute(r); return true; }
    return false;
  }
  async function startOutdoor(r, navPoi, gUrl) {
    stopFollow();
    od = { mode: r.legMode, h: r.handover, wf: DRIVE_TO[r.handover] || r.handover, to: state.to, dest: state.poiById.get(r.handover).coord, destName: nm(navPoi), gUrl, watch: null, lock: null, last: null, rerouting: false, lastReroute: 0 };
    document.body.classList.add('following', 'od-on');
    $('#btn-start').firstElementChild.textContent = t('stopNav');
    if (innerWidth < 760) document.body.classList.add('sheet-collapsed');
    setOdRoute(r.leg);
    renderOd();
    keepAwake(true);
    const sim = params.has('gpssim');
    if (!r.leg.steps && !sim) { const c = await locate(); if (c && od) await fetchOdRoute(c); renderOd(); }
    if (!od) return;
    if (sim) {
      // Test am Computer: Position fährt die Route ab
      const v = od.mode === 'car' ? 60 : od.mode === 'bike' ? 25 : 12; let sv = 0;
      od.simTimer = setInterval(() => { sv = Math.min(od.total, sv + v); const p = pointAt(sv); onOdPos({ coords: { longitude: p[0], latitude: p[1], accuracy: 8 } }); }, 1000);
    } else if (navigator.geolocation) {
      od.watch = navigator.geolocation.watchPosition(onOdPos, () => {}, { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 });
    }
  }
  function pointAt(sv) {
    const g = od.g, cum = od.cum;
    for (let i = 1; i < g.length; i++) if (cum[i] >= sv) { const f = (sv - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1); return [g[i - 1][0] + f * (g[i][0] - g[i - 1][0]), g[i - 1][1] + f * (g[i][1] - g[i - 1][1])]; }
    return g[g.length - 1];
  }
  function onOdPos(pos) {
    if (!od) return;
    const c = [pos.coords.longitude, pos.coords.latitude], acc = pos.coords.accuracy || 50;
    // Angekommen am Übergabepunkt (Parkplatz / Eingang)?
    if (distM(c, od.dest) < Math.max(30, Math.min(60, acc)) || (od.total - od.s < 25 && od.s > 0)) return odArrived();
    let sp = snap(c, od.s - 60, od.s + 600) || snap(c, -1, Infinity);
    if (!sp) return;
    const offLimit = od.mode === 'car' ? 45 : 30;
    if (sp.d > offLimit && acc < 40) {
      od.off++;
      if (od.off >= 2 && !od.rerouting && Date.now() - od.lastReroute > 12000) {
        od.rerouting = true; od.lastReroute = Date.now(); toast(t('odReroute'));
        fetchOdRoute(c).then((ok) => { if (od) { od.rerouting = false; if (ok) { speak(t('odReroute')); onOdPos(pos); } } });
      }
    } else od.off = 0;
    if (sp.d <= offLimit) od.s = Math.max(od.s, sp.s);
    const shown = sp.d <= offLimit ? sp.c : c;
    if (!meMarker) meMarker = new maplibregl.Marker({ element: navPin(od.mode) }).setLngLat(shown).addTo(map);
    else meMarker.setLngLat(shown);
    while (od.si < od.steps.length - 1 && od.steps[od.si + 1].at <= od.s + 3) od.si++;
    renderOd();
    // Sprachansagen vor dem nächsten Manöver
    const nx = od.steps[od.si + 1];
    if (nx && nx.ic !== '↑' && nx.ic !== '⚑') { // „geradeaus weiter“ nur anzeigen, nicht ansagen
      const rest = nx.at - od.s, far = od.mode === 'car' ? 400 : 80, near = od.mode === 'car' ? 70 : 20;
      if (rest <= near && !od.said['n' + od.si]) { od.said['n' + od.si] = od.said['f' + od.si] = 1; speak(nx.tx); }
      else if (rest <= far && rest > near * 1.5 && !od.said['f' + od.si]) { od.said['f' + od.si] = 1; speak(t('sayIn', roundDist(rest)) + ' ' + nx.tx); }
    }
    const z = od.mode === 'car' ? 16.6 : 17.6;
    map.easeTo({ center: shown, zoom: Math.max(z, Math.min(map.getZoom(), 19)), bearing: sp.brg, pitch: 50, duration: 900, padding: mapPadding() });
  }
  const roundDist = (m) => (m > 300 ? Math.round(m / 100) * 100 : m > 100 ? Math.round(m / 50) * 50 : Math.max(10, Math.round(m / 10) * 10));
  function renderOd() {
    if (!od) return;
    let el = $('#oguide');
    if (!el) {
      el = document.createElement('div'); el.id = 'oguide'; document.body.appendChild(el);
      el.addEventListener('click', (e) => {
        const b = e.target.closest('[data-o]'); if (!b || !od) return;
        if (b.dataset.o === 'end') stopFollow();
        else if (b.dataset.o === 'google') { const u = od.gUrl; const w = window.open(u, '_blank'); if (w) { try { w.opener = null; } catch (x) { /* egal */ } } else location.href = u; }
        else if (b.dataset.o === 'voice') { setVoice(!voiceOn()); renderOd(); }
      });
    }
    const cur = od.steps[od.si], nx = od.steps[od.si + 1];
    const restAll = Math.max(0, od.total - od.s), restT = od.t * restAll / od.total;
    const main = nx || cur || { ic: '↑', tx: t('odFollow') };
    const dist = nx ? roundDist(Math.max(0, nx.at - od.s)) : null;
    const then = od.steps[od.si + 2];
    el.hidden = false;
    patchHtml(el, [`<div class="g-top"><small class="od-rest"></small>
        <button data-o="voice" class="g-voice${voiceOn() ? ' on' : ''}" aria-label="${esc(t(voiceOn() ? 'voiceOff' : 'voiceOn'))}">${voiceOn() ? '<svg viewBox="0 0 24 24"><path d="M4 9h4l5-4v14l-5-4H4z" fill="currentColor"/><path d="M16 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>' : '<svg viewBox="0 0 24 24"><path d="M4 9h4l5-4v14l-5-4H4z" fill="currentColor"/><path d="M16.5 9.5l5 5m0-5l-5 5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>'}</button>
        <button data-o="google" class="g-auto">Google Maps</button>
        <button data-o="end" class="g-end">${esc(t('stopNav'))}</button></div>`,
      `<div class="g-main"><span class="g-ic">${main.ic}</span><b>${dist != null ? `<span class="od-dist">${esc(t('inMeters', dist).replace(' m', ' m'))}</span>` : ''}${esc(main.tx)}</b></div>
      ${then ? `<p class="g-hint">${esc(t('odThen'))}: ${esc(then.tx)}</p>` : ''}
      <p class="od-to">${esc(t('odTo', od.destName))} → ${esc(nm(state.poiById.get(od.to)) || '')}</p>`]);
    el.querySelector('.od-rest').textContent = `${fmtMin(restT)} · ${fmtDist(restAll)}`;
  }
  function odArrived() {
    if (!od) return;
    const wf = od.wf, to = od.to, walk = od.mode === 'walk';
    stopFollow();
    setExt(null);
    try { localStorage.removeItem('kw-pending'); } catch (e) { /* privat */ }
    if (!state.poiById.has(wf) || !state.poiById.has(to)) return;
    // zu Fuß direkt weiter ins Gebäude; mit Auto/Rad erst nach dem Aussteigen (Karte mit „Los geht’s“)
    if (walk) { speak(t('arrivedTitle')); goInside(wf, to); } else showArrival(wf, to);
  }
  function stopOutdoor() {
    if (!od) return;
    if (od.watch != null && navigator.geolocation) navigator.geolocation.clearWatch(od.watch);
    if (od.simTimer) clearInterval(od.simTimer);
    od = null;
    keepAwake(false);
    document.body.classList.remove('od-on');
    const el = document.getElementById('oguide'); if (el) el.hidden = true;
  }
  // Bildschirm während der Navigation anlassen
  let wakeLock = null;
  async function keepAwake(on) {
    try {
      if (on && 'wakeLock' in navigator) { wakeLock = await navigator.wakeLock.request('screen'); }
      else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
    } catch (e) { /* nicht unterstützt */ }
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && (od || document.body.classList.contains('following'))) keepAwake(true); });

  // ---- Schritt-für-Schritt-Führung, optional automatisch über Bewegungssensoren (Prototyp)
  let estMarker = null;
  const isVert = (st) => st && (st.icon === '⇕' || st.icon === '⤴');
  const isTurn = (st) => st && (st.icon === '↰' || st.icon === '↱');
  // ---- Sprachansage (Sprachausgabe des Handys, kein Internet nötig)
  // Standard: aus – nur wer sie einschaltet, bekommt Sprachansagen (neuer Schlüssel, alter wurde beim Start automatisch gesetzt)
  const voiceOn = () => { try { return localStorage.getItem('kw-voice-on') === '1'; } catch (x) { return false; } };
  function setVoice(on) {
    try { localStorage.setItem('kw-voice-on', on ? '1' : '0'); } catch (x) { /* privat */ }
    const c = document.getElementById('chip-voice'); if (c) c.setAttribute('aria-pressed', on ? 'true' : 'false');
    const m = document.getElementById('menu-voice'); if (m) m.checked = on;
    if (!on && 'speechSynthesis' in window) speechSynthesis.cancel();
  }
  function speak(text) {
    if (!voiceOn() || !('speechSynthesis' in window) || !text) return;
    const L = state.lang === 'en' ? 'en' : 'de';
    const txt = text.replace(/(\d+)\s?m\b/g, L === 'en' ? '$1 metres' : '$1 Meter').replace(/[‹›⚑↑↰↱⇕⤴⌂⇱]/g, '').replace(/\bEG\b/g, L === 'en' ? 'ground floor' : 'Erdgeschoss').replace(/\b(\d)\. OG\b/g, L === 'en' ? 'floor $1' : '$1. Obergeschoss');
    try {
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(txt);
      u.lang = L === 'en' ? 'en-GB' : 'de-DE';
      const v = speechSynthesis.getVoices().find((x) => x.lang && x.lang.toLowerCase().startsWith(L));
      if (v) u.voice = v;
      u.rate = 0.95;
      speechSynthesis.speak(u);
    } catch (x) { /* keine Sprachausgabe */ }
  }
  function announce(g, st, nx, rest) {
    const key = g.i + (g.done ? 'd' : '');
    if (g.spoken !== key) { g.spoken = key; speak(st.text); return; }
    // Vorankündigung kurz vor dem Abbiegen / der Treppe
    if (g.auto && nx && !g.wait && !g.done && rest <= 6 && (isTurn(nx) || isVert(nx)) && g.pre !== g.i) {
      g.pre = g.i; speak(t('sayIn', rest) + ' ' + nx.text);
    }
  }

  function startGuide() {
    const g = state.guide; if (!g || !g.steps.length) return;
    // Meter entlang der Route je Wegpunkt (Aufzug/Treppe = 0 m)
    g.cum = [0];
    for (let k = 1; k < g.path.length; k++) {
      const v = g.path[k].via === 'elevator' || g.path[k].via === 'stairs';
      g.cum.push(g.cum[k - 1] + (v ? 0 : distM(g.path[k - 1].node.c, g.path[k].node.c)));
    }
    g.i = 0; g.s = 0; g.n = 0; g.wait = false; g.auto = false; g.done = false; g.spoken = null; g.pre = null;
    g.stepLen = +(localStorage.getItem('kw-steplen') || 0.7);
    renderGuide(true);
    const sim = params.has('pdrsim');
    if (sim) { setAuto(true, true); return; }
    // Erlaubnis muss direkt im Tipp auf „Start“ angefragt werden (iPhone)
    KWPdr.requestPermission().then((ok) => (ok ? KWPdr.probe(1500) : false)).then((ok) => {
      if (!document.body.classList.contains('following')) return;
      if (ok) setAuto(true); else { toast(t('pdrUnavailable')); renderGuide(); }
    });
  }
  const sAt = (i) => state.guide.cum[state.guide.steps[i].index];
  function setAuto(on, sim) {
    const g = state.guide; g.auto = on;
    if (on) KWPdr.start({ step: onPdrStep, turn: onPdrTurn }, { sim: sim || params.has('pdrsim') });
    else KWPdr.stop();
    renderGuide();
  }
  function onPdrStep() {
    const g = state.guide; if (!g || g.wait || g.done) return;
    g.n++; g.s += g.stepLen;
    const nx = g.steps[g.i + 1];
    if (nx) {
      const sn = sAt(g.i + 1);
      if (isVert(nx)) { if (g.s >= sn - 1) { g.s = sn; g.i++; g.wait = true; } }
      else if (isTurn(nx)) {
        if (params.has('pdrsim') && g.s >= sn + 0.5) onPdrTurn(60);
        else if (g.s >= sn + 5) { g.i++; } // keine Drehung erkannt: trotzdem weiter, damit nichts hängen bleibt
      } else if (g.s >= sn - (g.i + 1 === g.steps.length - 1 ? 2 : 0)) { g.i++; }
      if (g.i === g.steps.length - 1) g.done = true;
    }
    g.s = Math.min(g.s, g.cum[g.cum.length - 1]);
    renderGuide();
  }
  function onPdrTurn() {
    const g = state.guide; if (!g || g.wait || g.done) return;
    const nx = g.steps[g.i + 1];
    if (isTurn(nx) && Math.abs(g.s - sAt(g.i + 1)) < 12) { g.i++; g.s = sAt(g.i); if (g.i === g.steps.length - 1) g.done = true; renderGuide(); }
  }
  function posAt(sv) {
    const g = state.guide;
    for (let k = 1; k < g.path.length; k++) {
      if (g.cum[k] >= sv && g.cum[k] > g.cum[k - 1]) {
        const a = g.path[k - 1].node, b = g.path[k].node, f = (sv - g.cum[k - 1]) / (g.cum[k] - g.cum[k - 1]);
        return { c: [a.c[0] + (b.c[0] - a.c[0]) * f, a.c[1] + (b.c[1] - a.c[1]) * f], l: b.l || 0, brg: Math.atan2((b.c[0] - a.c[0]) * Math.cos(a.c[1] * Math.PI / 180), b.c[1] - a.c[1]) * 180 / Math.PI };
      }
    }
    const z = g.path[g.path.length - 1].node; return { c: z.c, l: z.l || 0, brg: map.getBearing() };
  }
  // Karte nur dort neu schreiben, wo sich etwas geändert hat – sonst gehen Fingertipps beim Gehen verloren
  function patchHtml(el, parts) {
    if (el.children.length !== parts.length || el.dataset.slots !== String(parts.length)) {
      el.innerHTML = parts.map(() => '<div class="slot"></div>').join(''); el.dataset.slots = String(parts.length);
    }
    parts.forEach((h, i) => { const c = el.children[i]; if (c._h !== h) { c.innerHTML = h; c._h = h; c.hidden = !h; } });
  }
  function renderGuide(fly) {
    const g = state.guide; if (!g || !g.steps.length) return;
    let el = $('#guide');
    if (!el) {
      el = document.createElement('div'); el.id = 'guide'; document.body.appendChild(el);
      el.addEventListener('click', (e) => {
        const b = e.target.closest('button'); if (!b) return;
        const G = state.guide;
        if (b.dataset.g === 'end') { stopFollow(); return; }
        if (b.dataset.g === 'auto') { setAuto(!G.auto); return; }
        if (b.dataset.g === 'voice') {
          const on = !voiceOn(); setVoice(on);
          if (on) G.spoken = null;
          renderGuide(); return;
        }
        if (b.dataset.g === 'len') { G.stepLen = Math.round(Math.max(0.4, Math.min(1, G.stepLen + +b.dataset.d)) * 100) / 100; try { localStorage.setItem('kw-steplen', G.stepLen); } catch (x) { /* privat */ } renderGuide(); return; }
        if (b.dataset.g === 'floor') { G.wait = false; renderGuide(true); return; }
        G.i = Math.max(0, Math.min(G.steps.length - 1, G.i + (+b.dataset.g)));
        G.s = sAt(G.i); G.wait = isVert(G.steps[G.i]) && G.auto; G.done = G.i === G.steps.length - 1;
        renderGuide(true);
      });
    }
    const st = g.steps[g.i], last = g.i === g.steps.length - 1, nx = g.steps[g.i + 1];
    const rest = nx ? Math.max(0, Math.round(sAt(g.i + 1) - g.s)) : 0;
    const lvl = st.level !== '' && st.level != null ? `<em>${esc(levelShort(st.level))}</em>` : '';
    let hint = '';
    if (g.auto && nx && !g.wait && !g.done) hint = `<p class="g-hint">${rest <= 8 ? `<b>${esc(t('inMeters', rest))}:</b> ${esc(nx.text)}` : esc(t('nextIn', rest))}</p>`;
    const action = g.wait
      ? `<button data-g="floor" class="g-next g-floor">${esc(t('reachedFloor', levelName(+st.level)))}</button>`
      : `<button data-g="-1" ${g.i === 0 ? 'disabled' : ''}>‹ ${esc(t('prevStep'))}</button><button data-g="1" class="g-next" ${last ? 'disabled' : ''}>${esc(t(last ? 'arrived' : 'nextStep'))} ›</button>`;
    el.hidden = false;
    patchHtml(el, [`<div class="g-top"><small>${esc(t('stepOf', g.i + 1, g.steps.length))}</small>
        <button data-g="voice" class="g-voice${voiceOn() ? ' on' : ''}" aria-label="${esc(t(voiceOn() ? 'voiceOff' : 'voiceOn'))}" title="${esc(t(voiceOn() ? 'voiceOff' : 'voiceOn'))}">${voiceOn() ? '<svg viewBox="0 0 24 24"><path d="M4 9h4l5-4v14l-5-4H4z" fill="currentColor"/><path d="M16 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>' : '<svg viewBox="0 0 24 24"><path d="M4 9h4l5-4v14l-5-4H4z" fill="currentColor"/><path d="M16.5 9.5l5 5m0-5l-5 5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>'}</button>
        <button data-g="auto" class="g-auto${g.auto ? ' on' : ''}">${esc(t(g.auto ? 'autoOn' : 'autoOff'))}</button>
        <button data-g="end" class="g-end">${esc(t('stopNav'))}</button></div>`,
      `<div class="g-main"><span class="g-ic">${g.done ? '⚑' : st.icon}</span><b>${esc(st.text)}</b>${lvl}</div>${hint}`,
      `${g.auto ? `<div class="g-dbg"><span class="g-cnt"></span><span>${esc(t('stepLength'))} <button data-g="len" data-d="-0.05">−</button> ${g.stepLen.toFixed(2).replace('.', ',')} m <button data-g="len" data-d="0.05">+</button></span></div>` : ''}`,
      `<div class="g-btns${g.wait ? ' one' : ''}">${action}</div>`]);
    const cnt = el.querySelector('.g-cnt'); if (cnt) cnt.textContent = `👣 ${g.n} · ${Math.round(g.s)} m`;
    announce(g, st, nx, rest);
    // Karte: geschätzte Position (Auto) bzw. Anfang des Schritts (manuell)
    const p = g.auto ? posAt(g.s) : { c: g.path[st.index].node.c, l: g.path[st.index].node.l || 0, brg: null };
    const lv = g.wait ? +st.level : (st.level !== '' && st.level != null ? +st.level : p.l);
    if (!g.wait && lv !== state.level) setLevel(lv);
    if (g.auto) {
      if (!estMarker) { estMarker = new maplibregl.Marker({ element: navPin() }).setLngLat(p.c).addTo(map); }
      else estMarker.setLngLat(p.c);
    } else if (estMarker) { estMarker.remove(); estMarker = null; }
    let brg = p.brg;
    if (brg == null) {
      const n = g.path[st.index].node, nn = g.path[Math.min(g.path.length - 1, (nx || st).index)].node;
      brg = nx && nn !== n ? Math.atan2((nn.c[0] - n.c[0]) * Math.cos(n.c[1] * Math.PI / 180), nn.c[1] - n.c[1]) * 180 / Math.PI : map.getBearing();
    }
    map[fly ? 'flyTo' : 'easeTo']({ center: p.c, zoom: 19.3, pitch: 50, bearing: brg, duration: fly ? 900 : 450, padding: mapPadding() });
  }
  function stopFollow() {
    if (watchId != null && navigator.geolocation) navigator.geolocation.clearWatch(watchId);
    watchId = null;
    if (meMarker) { meMarker.remove(); meMarker = null; }
    document.body.classList.remove('following');
    if (window.KWPdr) KWPdr.stop();
    if ('speechSynthesis' in window) speechSynthesis.cancel();
    stopOutdoor();
    if (estMarker) { estMarker.remove(); estMarker = null; }
    const ge = document.querySelector('#guide'); if (ge) ge.hidden = true;
    const b = document.querySelector('#btn-start span'); if (b) b.textContent = t('startNav');
  }

  // ---- Teilen & QR-Code
  const PUBLIC_BASE = (document.querySelector('meta[name="kw-public-url"]') || {}).content || '';
  function shareUrl(toId) {
    const u = new URL(PUBLIC_BASE || location.href, location.href);
    u.search = ''; u.hash = '';
    u.searchParams.set('site', state.siteId);
    if (state.kiosk) u.searchParams.set('from', state.kiosk);   // am Info-Bildschirm: Start = Bildschirm
    u.searchParams.set('to', toId);
    if (state.accessible) u.searchParams.set('acc', '1');
    if (state.lang !== 'de') u.searchParams.set('lang', state.lang);
    u.hash = u.searchParams.toString(); // Kopie im #, falls ?… unterwegs verloren geht
    return u.toString();
  }
  function share(toId) {
    const p = state.poiById.get(toId);
    const url = shareUrl(toId);
    const text = t('shareText', nm(p), state.site.fullName || state.site.name);
    const dlg = $('#share-dialog');
    $('#share-name').textContent = nm(p);
    $('#share-wa').href = 'https://wa.me/?text=' + encodeURIComponent(text + '\n' + url);
    $('#share-mail').href = 'mailto:?subject=' + encodeURIComponent(text) + '&body=' + encodeURIComponent(text + '\n\n' + url);
    $('#share-copy').onclick = async () => {
      try { await navigator.clipboard.writeText(url); } catch (e) {
        const i = document.createElement('input'); i.value = url; document.body.appendChild(i); i.select();
        try { document.execCommand('copy'); } catch (e2) { /* egal */ } i.remove();
      }
      dlg.close(); toast(t('linkCopied'));
    };
    const more = $('#share-more');
    more.hidden = !navigator.share;
    more.onclick = async () => { dlg.close(); try { await navigator.share({ title: 'Wegweiser', text, url }); } catch (e) { /* abgebrochen */ } };
    dlg.querySelectorAll('a').forEach((a) => { a.onclick = () => setTimeout(() => dlg.close(), 50); });
    dlg.showModal();
  }
  function openQr(url) {
    $('#qr-code').innerHTML = qrSvg(url, 6);
    $('#qr-link').value = url;
    $('#qr-dialog').showModal();
  }
  let toastTimer = null;
  function toast(msg) {
    const el = $('#toast'); el.textContent = msg; el.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
  }
  function routeUrl() {
    const u = new URL(location.href);
    u.search = '';
    u.searchParams.set('site', state.siteId);
    if (state.from) u.searchParams.set('from', state.from);
    if (state.to) u.searchParams.set('to', state.to);
    if (isExternal(state.from)) { u.searchParams.set('mode', state.mode); if (state.viaParking) u.searchParams.set('park', '1'); }
    if (state.accessible) u.searchParams.set('acc', '1');
    if (state.lang !== 'de') u.searchParams.set('lang', state.lang);
    return u.toString();
  }
  function updateUrl() {
    const u = new URL(routeUrl());
    if (state.kiosk) u.searchParams.set('kiosk', state.kiosk);
    try { history.replaceState(null, '', u); } catch (e) { /* eingebettet */ }
  }
  function qrSvg(text, cell) {
    const q = qrcode(0, 'M'); q.addData(text); q.make();
    return q.createSvgTag({ cellSize: cell, margin: 2, scalable: true });
  }
  function renderKioskQr() {
    $('#kiosk-qr').hidden = false;
    $('#kiosk-qr-code').innerHTML = qrSvg(state.to && state.to !== '__wc' ? shareUrl(state.to) : routeUrl(), 4);
  }

  // ------------------------------------------------------------ UI-Bindungen
  function bindUi() {
    $('#search').addEventListener('input', () => { if (state.view !== 'search') setView('search'); renderResults(); });
    $('#search').addEventListener('focus', () => document.body.classList.remove('sheet-collapsed'));
    $('#search-clear').addEventListener('click', () => { $('#search').value = ''; renderResults(); $('#search').focus(); });
    const menu = $('#menu');
    const setMenu = (open) => { menu.hidden = !open; $('#btn-menu').setAttribute('aria-expanded', String(open)); document.body.classList.toggle('menu-open', open); };
    $('#btn-menu').addEventListener('click', () => setMenu(menu.hidden));
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setMenu(false); });
    $('#menu-acc').checked = state.accessible;
    $('#menu-acc').addEventListener('change', (e) => { state.accessible = e.target.checked; try { localStorage.setItem('kw-acc', state.accessible ? '1' : '0'); } catch (x) { /* privat */ } if (state.view === 'route') showRoute(); });
    $('#menu-home').addEventListener('click', () => { setMenu(false); if (state.view === 'route') { setRoute(null); markers.forEach((m) => m.remove()); markers = []; } setView('search'); openCategory(null); fitCampus(state.buildingsGeo, true); });
    // Große Schrift (für ältere/sehschwache Besucher), wird gemerkt
    const setBig = (v) => {
      document.body.classList.toggle('big', v);
      $('#menu-big').checked = v; $('#big-quick').setAttribute('aria-pressed', v ? 'true' : 'false');
      $('#big-quick').title = t('bigText'); $('#big-quick').setAttribute('aria-label', t('bigText'));
      try { localStorage.setItem('kw-big', v ? '1' : '0'); } catch (x) { /* privat */ }
    };
    let big0 = false; try { big0 = localStorage.getItem('kw-big') === '1'; } catch (x) { /* privat */ }
    setBig(big0 || params.get('big') === '1');
    $('#big-quick').addEventListener('click', () => { setBig(!document.body.classList.contains('big')); if (state.guide && document.body.classList.contains('following')) renderGuide(); });
    $('#menu-big').addEventListener('change', (e) => setBig(e.target.checked));
    setVoice(voiceOn());
    $('#chip-voice').addEventListener('click', () => setVoice(!voiceOn()));
    $('#chip-google').addEventListener('click', () => startNav({ google: true }));
    $('#menu-voice').addEventListener('change', (e) => setVoice(e.target.checked));
    $('#lang-quick').addEventListener('click', () => document.querySelector(`.lang button[data-lang="${state.lang === 'de' ? 'en' : 'de'}"]`).click());
    document.querySelectorAll('[data-back]').forEach((b) => b.addEventListener('click', () => {
      const fromRoute = state.view === 'route';
      setView('search');
      if (detailMarker) { detailMarker.remove(); detailMarker = null; }
      if (fromRoute) { setRoute(null); markers.forEach((m) => m.remove()); markers = []; }
      // Karte zurück zur Übersicht (bzw. zum „Sie sind hier“-Punkt)
      if (state.cat) fitPois(visiblePois().filter((p) => p.category === state.cat));
      else if (state.here) showHereView();
      else fitCampus(state.buildingsGeo, true);
    }));
    $('#route-from').addEventListener('change', (e) => { state.from = e.target.value || null; showRoute(); });
    $('#route-to').addEventListener('change', (e) => { state.to = e.target.value || null; showRoute(); });
    $('#swap').addEventListener('click', () => {
      if (isExternal(state.from) || state.to === '__wc') return; // „Mein Standort“ kann kein Ziel sein
      [state.from, state.to] = [state.to, state.from]; showRoute();
    });
    const setAcc = (v) => { state.accessible = v; $('#menu-acc').checked = v; try { localStorage.setItem('kw-acc', v ? '1' : '0'); } catch (e) { /* privat */ } };
    $('#chip-acc').addEventListener('click', () => { setAcc(!state.accessible); showRoute(); });
    $('#chip-park').addEventListener('click', () => { state.viaParking = !state.viaParking; showRoute(); });
    document.querySelectorAll('#modes button').forEach((b) => b.addEventListener('click', () => { state.mode = b.dataset.mode; setExternalUi(true); showRoute(); }));
    $('#btn-start').addEventListener('click', () => startNav());
    $('#btn-share-route').addEventListener('click', () => { if (state.to && state.to !== '__wc') share(state.to); });
    $('#btn-qr').addEventListener('click', () => openQr(state.to && state.to !== '__wc' ? shareUrl(state.to) : routeUrl()));
    $('#btn-3d').addEventListener('click', () => {
      state.is3d = !state.is3d;
      map.easeTo({ pitch: state.is3d ? 45 : 0, duration: 600 });
      $('#btn-3d').textContent = state.is3d ? '2D' : '3D';
    });
    $('#btn-3d').textContent = '2D';
    $('#btn-center').addEventListener('click', () => map.flyTo({ center: state.site.center, zoom: state.site.zoom, bearing: state.site.bearing || 0, pitch: state.is3d ? 45 : 0 }));
    // Höhe des Bottom-Sheets für Kartenknöpfe merken
    if (window.ResizeObserver) new ResizeObserver(() => document.documentElement.style.setProperty('--ph', $('#panel').offsetHeight + 'px')).observe($('#panel'));
    $('#sheet-toggle').addEventListener('click', () => document.body.classList.toggle('sheet-collapsed'));
  }

  function rerender() {
    renderChips(); renderResults(); fillRouteSelects();
    if (map && map.getSource('pois')) map.getSource('pois').setData(poisGeo());
    if (state.view === 'route') showRoute();
    else if (state.view === 'detail') { const m = $('#detail h2'); if (m) setView('search'); }
  }

  init().catch((e) => { console.error(e); document.body.insertAdjacentHTML('beforeend', `<div class="fatal">Fehler beim Laden: ${esc(e.message)}</div>`); });
})();
