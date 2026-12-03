/* Kepler Wegweiser – Wegeberechnung (Dijkstra) + Wegbeschreibung */
(function () {
  const R = 6371000;
  function meters(a, b) {
    const k = Math.cos((a[1] + b[1]) / 2 * Math.PI / 180);
    const dx = (b[0] - a[0]) * Math.PI / 180 * R * k;
    const dy = (b[1] - a[1]) * Math.PI / 180 * R;
    return Math.hypot(dx, dy);
  }
  function bearing(a, b) {
    const k = Math.cos((a[1] + b[1]) / 2 * Math.PI / 180);
    return Math.atan2((b[0] - a[0]) * k, b[1] - a[1]) * 180 / Math.PI;
  }

  // Kosten pro Kantentyp (in "Meter-Äquivalent")
  const COST = {
    corridor: (d) => d,
    outdoor: (d) => d * 1.05,
    steps: (d) => d * 1.3 + 5,
    stairs: () => 14,        // pro Etage
    elevator: () => 22,      // pro Etage inkl. Wartezeit
  };

  class Graph {
    constructor(data) {
      this.nodes = new Map();
      this.adj = new Map();
      for (const n of data.nodes) { this.nodes.set(n.id, n); this.adj.set(n.id, []); }
      for (const [a, b, t] of data.edges) {
        if (!this.nodes.has(a) || !this.nodes.has(b)) continue;
        const d = meters(this.nodes.get(a).c, this.nodes.get(b).c);
        this.adj.get(a).push({ to: b, t, d });
        this.adj.get(b).push({ to: a, t, d });
      }
    }

    route(from, to, opts = {}) {
      if (!this.nodes.has(from) || !this.nodes.has(to)) return null;
      const dist = new Map([[from, 0]]);
      const prev = new Map();
      const heap = [[0, from]];
      const push = (x) => { heap.push(x); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
      const pop = () => { const top = heap[0]; const last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
      while (heap.length) {
        const [d, u] = pop();
        if (u === to) break;
        if (d > (dist.get(u) ?? Infinity)) continue;
        for (const e of this.adj.get(u)) {
          if (opts.accessible && (e.t === 'stairs' || e.t === 'steps')) continue;
          const nd = d + COST[e.t](e.d);
          if (nd < (dist.get(e.to) ?? Infinity)) { dist.set(e.to, nd); prev.set(e.to, { from: u, t: e.t }); push([nd, e.to]); }
        }
      }
      if (!dist.has(to)) return null;
      const path = []; let cur = to;
      while (cur !== from) { const p = prev.get(cur); path.push({ id: cur, via: p.t }); cur = p.from; }
      path.push({ id: from, via: null });
      path.reverse();
      return path.map((p) => ({ ...p, node: this.nodes.get(p.id) }));
    }
  }

  /** Wegbeschreibung erzeugen. levelName(l) -> Text, buildingName(b) -> Text, t(key,...args) */
  function instructions(path, { t, levelName, buildingName }) {
    const steps = [];
    let walkDist = 0, levelChanges = 0;
    let acc = 0, accStart = 0, pendingTurn = null;
    const flush = (i) => {
      if (acc < 1) { pendingTurn = null; return; }
      const m = Math.max(1, Math.round(acc));
      const key = pendingTurn || 'stepStraight';
      steps.push({ text: t(key, m), level: path[accStart].node.l, index: accStart, icon: pendingTurn ? (pendingTurn.includes('Left') ? '↰' : '↱') : '↑' });
      acc = 0; pendingTurn = null; accStart = i;
    };
    let indoorB = path[0].node.k === 'outdoor' || path[0].node.k === 'poi' ? null : path[0].node.b;
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1].node, b = path[i].node, via = path[i].via;
      if (via === 'elevator' || via === 'stairs') {
        flush(i - 1);
        // aufeinanderfolgende Etagenwechsel zusammenfassen
        let j = i;
        while (j + 1 < path.length && path[j + 1].via === via) j++;
        const target = path[j].node.l;
        steps.push({ text: t(via === 'elevator' ? 'stepElevator' : 'stepStairs', levelName(target)), level: target, index: j, icon: via === 'elevator' ? '⇕' : '⤴' });
        levelChanges += Math.abs(target - a.l);
        i = j; accStart = j;
        continue;
      }
      // Gebäude betreten / verlassen
      const bIndoor = b.k !== 'outdoor' && b.k !== 'poi' && b.k !== 'entrance';
      if (bIndoor && b.b && b.b !== indoorB) {
        flush(i - 1);
        steps.push({ text: t('stepEnter', buildingName(b.b)), level: b.l, index: i, icon: '⌂' });
        indoorB = b.b;
      } else if ((b.k === 'outdoor') && indoorB) {
        flush(i - 1);
        steps.push({ text: t('stepExit'), level: b.l, index: i, icon: '⇱' });
        indoorB = null;
      }
      const d = meters(a.c, b.c);
      walkDist += d;
      if (i >= 2 && acc > 6) {
        const p = path[i - 2].node;
        if (p.l === a.l && meters(p.c, a.c) > 0.5 && d > 0.5) {
          let diff = bearing(a.c, b.c) - bearing(p.c, a.c);
          while (diff > 180) diff -= 360; while (diff < -180) diff += 360;
          if (Math.abs(diff) > 38 && d > 3) {
            flush(i - 1);
            pendingTurn = Math.abs(diff) < 62 ? (diff < 0 ? 'stepSlightLeft' : 'stepSlightRight') : (diff < 0 ? 'stepLeft' : 'stepRight');
          }
        }
      }
      acc += d;
    }
    flush(path.length - 1);
    const seconds = walkDist / 1.1 + levelChanges * 25;
    return { steps, distance: Math.round(walkDist), minutes: Math.max(1, Math.round(seconds / 60)) };
  }

  window.KWRouter = { Graph, instructions, meters };
})();
