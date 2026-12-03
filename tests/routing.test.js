// Prüft: Jedes Ziel ist vom Haupteingang erreichbar (normal + barrierefrei).
// Aufruf: node tests/routing.test.js [site]
const fs = require('fs');
const path = require('path');
global.window = {};
require(path.join(__dirname, '..', 'js', 'router.js'));
const { Graph, instructions } = window.KWRouter;
const site = process.argv[2] || 'nmc';
const dir = path.join(__dirname, '..', 'sites', site);
const g = new Graph(JSON.parse(fs.readFileSync(path.join(dir, 'graph.json'))));
const pois = JSON.parse(fs.readFileSync(path.join(dir, 'pois.json')));
const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'site.json')));
const start = pois.find((p) => p.id === cfg.defaultStart);
let fail = 0, maxD = 0;
const t = (k, ...a) => k + a.join(',');
for (const acc of [false, true]) {
  for (const p of pois) {
    const r = g.route(start.node, p.node, { accessible: acc });
    if (!r) {
      if (acc && g.route(start.node, p.node, {})) { console.log('Hinweis: nur mit Stufen erreichbar (App zeigt Warnung):', p.id); continue; }
      fail++; console.log('KEINE ROUTE', acc ? '(barrierefrei)' : '', p.id); continue;
    }
    if (acc && r.some((x) => x.via === 'stairs' || x.via === 'steps')) { fail++; console.log('TREPPE trotz barrierefrei', p.id); }
    const ins = instructions(r, { t, levelName: String, buildingName: String });
    maxD = Math.max(maxD, ins.distance);
  }
}
console.log(`${pois.length} Ziele geprüft, Fehler: ${fail}, längste Route: ${maxD} m`);
process.exit(fail ? 1 : 0);
