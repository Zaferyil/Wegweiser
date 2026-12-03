"""
Kepler Wegweiser – Demo-Datengenerator für den Neuromed Campus.

Erzeugt aus den OpenStreetMap-Gebäudeumrissen (tools/nmc-osm-extract.geojson)
SCHEMATISCHE Innenräume (Gänge + Räume), einen Wegegraphen und Beispiel-POIs.

WICHTIG: Die Innenräume sind NICHT echt. Sie dienen nur dazu, das System zu
testen, bis die echten Grundrisse vorliegen. Sobald echte Grundrisse da sind,
werden indoor.geojson / graph.json / pois.json mit dem Editor (editor.html)
neu erstellt und dieses Skript wird nicht mehr gebraucht.

Aufruf:  pip install shapely  &&  python tools/generate_demo.py
"""
import json, math, os
from collections import defaultdict
from shapely.geometry import shape, Polygon, MultiPolygon, LineString, Point, box, mapping
from shapely.ops import unary_union, nearest_points
from shapely import affinity

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "sites", "nmc")
SRC = os.path.join(HERE, "nmc-osm-extract.geojson")

LON0, LAT0 = 14.2965, 48.2806
KX = 111320 * math.cos(math.radians(LAT0))
KY = 110540


def to_local(c):
    return ((c[0] - LON0) * KX, (c[1] - LAT0) * KY)


def to_ll(x, y):
    return [round(LON0 + x / KX, 7), round(LAT0 + y / KY, 7)]


def geom_local(g):
    if g.geom_type == "Polygon":
        return Polygon([to_local(c) for c in g.exterior.coords], [[to_local(c) for c in r.coords] for r in g.interiors])
    if g.geom_type == "MultiPolygon":
        return MultiPolygon([geom_local(p) for p in g.geoms])
    if g.geom_type == "LineString":
        return LineString([to_local(c) for c in g.coords])
    if g.geom_type == "Point":
        return Point(to_local(g.coords[0]))
    raise ValueError(g.geom_type)


def geom_ll(g):
    """local shapely -> GeoJSON geometry dict in lon/lat"""
    def ring(r):
        return [to_ll(x, y) for x, y in r.coords]
    if g.geom_type == "Polygon":
        return {"type": "Polygon", "coordinates": [ring(g.exterior)] + [ring(i) for i in g.interiors]}
    if g.geom_type == "MultiPolygon":
        return {"type": "MultiPolygon", "coordinates": [geom_ll(p)["coordinates"] for p in g.geoms]}
    if g.geom_type == "LineString":
        return {"type": "LineString", "coordinates": ring(g)}
    if g.geom_type == "Point":
        return {"type": "Point", "coordinates": to_ll(g.x, g.y)}
    raise ValueError(g.geom_type)


def polys(g):
    if g.is_empty:
        return []
    if g.geom_type == "Polygon":
        return [g]
    if hasattr(g, "geoms"):
        return [p for x in g.geoms for p in polys(x)]
    return []


def lines(g):
    if g.is_empty:
        return []
    if g.geom_type == "LineString":
        return [g]
    if hasattr(g, "geoms"):
        return [p for x in g.geoms for p in lines(x)]
    return []


src = json.load(open(SRC))
F = src["features"]

# ------------------------------------------------------------------ Graph
nodes = {}   # id -> dict(id, x, y, level, kind, building)
edges = []   # (a, b, type)
_key = {}


def add_node(x, y, level, kind="corridor", building=None, nid=None, dedup=True):
    k = (round(x, 1), round(y, 1), level, kind)
    if dedup and k in _key:
        return _key[k]
    nid = nid or f"n{len(nodes)}"
    nodes[nid] = {"id": nid, "x": x, "y": y, "level": level, "kind": kind, "building": building}
    if dedup:
        _key[k] = nid
    return nid


def add_edge(a, b, t):
    if a != b:
        edges.append((a, b, t))


# ------------------------------------------------------------------ Gebäude
LEVELS = [
    {"id": 0, "short": "EG", "name": {"de": "Erdgeschoss", "en": "ground floor"}},
    {"id": 1, "short": "1. OG", "name": {"de": "1. Obergeschoss", "en": "1st floor"}},
    {"id": 2, "short": "2. OG", "name": {"de": "2. Obergeschoss", "en": "2nd floor"}},
    {"id": 3, "short": "3. OG", "name": {"de": "3. Obergeschoss", "en": "3rd floor"}},
]

bfeats = [f for f in F if f["properties"]["kind"] == "building"]
raw = {f["properties"]["osm"]: geom_local(shape(f["geometry"])).buffer(0) for f in bfeats}
raw_name = {f["properties"]["osm"]: f["properties"].get("name") for f in bfeats}

# ---- Bauteile laut öffentlichem Lageplan Neuromed Campus (Buchstaben A–Z).
# Die OSM-Umrisse werden per Voronoi-Saatpunkten (lokale Meter) in Bauteile geteilt.
# Grenzen sind NÄHERUNGEN und werden mit den echten Grundrissen ersetzt.
from shapely.ops import voronoi_diagram
from shapely.geometry import MultiPoint


def split(geom, seeds):
    vor = voronoi_diagram(MultiPoint([Point(xy) for xy in seeds.values()]), envelope=geom.envelope.buffer(300))
    out = {}
    for cell in vor.geoms:
        k = next(k for k, xy in seeds.items() if cell.contains(Point(xy)))
        part = geom.intersection(cell)
        parts = [p for p in polys(part) if p.area > 150]
        if parts:
            out[k] = unary_union(parts)
    return out


BAU = {  # id: (Bezeichnung, Ebenen)
    "B": ("Bau B · Eingangshalle", 2), "C": ("Bau C", 4), "D": ("Bau D", 4), "G": ("Bau G", 3), "K": ("Bau K", 4),
    "AZ": ("Bau AZ", 3), "V": ("Bau V", 4), "R": ("Bau R", 4), "N": ("Bau N", 4), "L": ("Bau L", 4), "H": ("Bau H", 4),
    "J": ("Bau J", 4), "M": ("Bau M", 2), "I": ("Bau I · Kindergarten", 1),
}
parts = {}
parts.update(split(raw["relation/1429226"], {"D": (-40, 60), "G": (45, 30)}))
parts.update(split(raw["relation/1429224"], {"C": (-50, -20), "K": (60, -40)}))
east = unary_union([raw["relation/1443516"], raw["relation/1429830"], raw["way/99898774"]])
parts.update(split(east, {"B": (45, -15), "V": (90, 110), "R": (120, 55), "N": (190, 85), "L": (135, 0), "H": (215, -15), "J": (120, -85)}))
parts["AZ"] = raw["relation/1429831"]
parts["M"] = raw["way/99898809"]
parts["I"] = raw["way/99898753"]
used_osm = {"relation/1429226", "relation/1429224", "relation/1443516", "relation/1429830", "way/99898774", "relation/1429831", "way/99898809", "way/99898753"}
blds = []
for k, g in parts.items():
    g = g.buffer(0)
    blds.append({"id": k, "label": BAU[k][0], "levels": BAU[k][1], "geom": g, "area": g.area, "osm": "lt. Lageplan / OSM",
                 "name_osm": None})
n = 0
for osm, g in raw.items():
    if osm in used_osm:
        continue
    n += 1
    blds.append({"id": f"X{n}", "label": "Nebengebäude", "levels": 1, "geom": g, "area": g.area, "osm": osm, "name_osm": raw_name[osm]})

rooms = []       # dict(id, building, level, geom(local), door node id)
corridor_polys = defaultdict(list)  # level -> polys
cores = []       # dict(building, x, y, type)


def make_indoor(b):
    poly = b["geom"].simplify(0.6)
    if b["area"] < 350:
        c = poly.representative_point()
        for lv in range(b["levels"]):
            nid = add_node(c.x, c.y, lv, "corridor", b["id"])
            b.setdefault("hub", {})[lv] = nid
            rooms.append({"id": f"{b['id']}-{lv}-R1", "building": b["id"], "level": lv, "geom": poly, "door": nid})
        return
    mrr = poly.minimum_rotated_rectangle
    pts = list(mrr.exterior.coords)
    e1 = (pts[1][0] - pts[0][0], pts[1][1] - pts[0][1])
    e2 = (pts[2][0] - pts[1][0], pts[2][1] - pts[1][1])
    e = e1 if math.hypot(*e1) >= math.hypot(*e2) else e2
    ang = math.degrees(math.atan2(e[1], e[0]))
    org = poly.centroid
    rp = affinity.rotate(poly, -ang, origin=org)
    inner = rp.buffer(-4.5)
    if inner.is_empty:
        inner = rp.buffer(-2)
    minx, miny, maxx, maxy = inner.bounds
    segs = []
    h = maxy - miny
    cy = (miny + maxy) / 2
    ys = [cy] if h < 34 else [cy + k * 24 for k in range(-6, 7) if miny + 3 < cy + k * 24 < maxy - 3]
    for y in ys:
        segs += [l for l in lines(LineString([(minx - 9, y), (maxx + 9, y)]).intersection(inner)) if l.length > 4]
    cx = (minx + maxx) / 2
    xs = [cx + k * 34 for k in range(-12, 13) if minx + 3 < cx + k * 34 < maxx - 3]
    for x in xs:
        segs += [l for l in lines(LineString([(x, miny - 9), (x, maxy + 9)]).intersection(inner)) if l.length > 4]
    if not segs:
        c = rp.representative_point()
        segs = [LineString([(c.x - 3, c.y), (c.x + 3, c.y)])]
    net = unary_union(segs)
    parts = lines(net)
    # nur zusammenhängendes Netz behalten (größte Komponente + angeschlossene)
    comp = {}
    def find(i):
        while comp.get(i, i) != i:
            i = comp[i]
        return i
    for i in range(len(parts)):
        for j in range(i + 1, len(parts)):
            if parts[i].distance(parts[j]) < 0.05:
                comp[find(i)] = find(j)
    groups = defaultdict(list)
    for i in range(len(parts)):
        groups[find(i)].append(parts[i])
    gl = sorted(groups.values(), key=lambda g: -sum(p.length for p in g))
    main = gl[0]
    for g in gl[1:]:
        a, c = nearest_points(unary_union(main), unary_union(g))
        link = LineString([a, c])
        if rp.buffer(0.5).contains(link):
            main += g + [link]
    parts = lines(unary_union(main))
    corr = unary_union(parts).buffer(1.6, cap_style=2, join_style=2).intersection(rp)
    # Räume: Streifen von 7 m quer zur Längsachse
    area = rp.difference(corr.buffer(0.25))
    room_geoms = []
    bx0, by0, bx1, by1 = rp.bounds
    x = bx0
    while x < bx1:
        strip = box(x, by0 - 1, x + 7.5, by1 + 1)
        for p in polys(area.intersection(strip)):
            if p.area > 14:
                room_geoms.append(p.buffer(-0.25))
        x += 7.5
    corr_union = unary_union(parts)
    doors = []
    for rg in room_geoms:
        c = rg.representative_point()
        d = corr_union.project(nearest_points(corr_union, c)[0])
        doors.append(d)
    # Graph je Ebene: jede Linie mit Endpunkten + Türpunkten
    line_pts = []
    for ln in parts:
        ts = {0.0, ln.length}
        line_pts.append((ln, ts))
    door_ref = []
    for rg in room_geoms:
        c = rg.representative_point()
        best = min(range(len(parts)), key=lambda i: parts[i].distance(c))
        t = parts[best].project(c)
        line_pts[best][1].add(t)
        door_ref.append((best, t))

    def back(px, py):
        p = affinity.rotate(Point(px, py), ang, origin=org)
        return p.x, p.y

    corr_world = affinity.rotate(corr, ang, origin=org)
    # Kerne (Aufzug + Treppe)
    L = corr_union.length
    core_pos = [0.5] if (maxx - minx) < 70 else [0.18, 0.82]
    core_pts = []
    for cp in core_pos:
        target = Point(minx + cp * (maxx - minx), cy)
        best = min(range(len(parts)), key=lambda i: parts[i].distance(target))
        t = parts[best].project(target)
        line_pts[best][1].add(t)
        core_pts.append((best, t))
    for lv in range(b["levels"]):
        corridor_polys[lv].append((b["id"], corr_world))
        idmap = {}
        for i, (ln, ts) in enumerate(line_pts):
            ids = []
            for t in sorted(ts):
                p = ln.interpolate(t)
                wx, wy = back(p.x, p.y)
                nid = add_node(wx, wy, lv, "corridor", b["id"])
                idmap[(i, round(t, 3))] = nid
                ids.append(nid)
            for a, c in zip(ids, ids[1:]):
                add_edge(a, c, "corridor")
        for k, rg in enumerate(room_geoms):
            i, t = door_ref[k]
            rooms.append({"id": f"{b['id']}-{lv}-R{k+1:02d}", "building": b["id"], "level": lv,
                          "geom": affinity.rotate(rg, ang, origin=org), "door": idmap[(i, round(t, 3))]})
        for ci, (i, t) in enumerate(core_pts):
            cn = idmap[(i, round(t, 3))]
            n = nodes[cn]
            # Aufzug/Treppe leicht versetzt neben dem Gang
            ox, oy = back(parts[i].interpolate(t).x, parts[i].interpolate(t).y + 2.2)
            sx, sy = back(parts[i].interpolate(t).x, parts[i].interpolate(t).y - 2.2)
            el = add_node(ox, oy, lv, "elevator", b["id"], nid=f"{b['id']}-L{ci+1}-{lv}", dedup=False)
            st = add_node(sx, sy, lv, "stairs", b["id"], nid=f"{b['id']}-T{ci+1}-{lv}", dedup=False)
            add_edge(cn, el, "corridor")
            add_edge(cn, st, "corridor")
            if lv > 0:
                add_edge(f"{b['id']}-L{ci+1}-{lv-1}", el, "elevator")
                add_edge(f"{b['id']}-T{ci+1}-{lv-1}", st, "stairs")
            if lv == 0:
                cores.append({"building": b["id"], "elevator": (ox, oy), "stairs": (sx, sy)})
    b["corr_nodes0"] = [nid for nid, n in nodes.items() if n["building"] == b["id"] and n["level"] == 0 and n["kind"] == "corridor"]


for b in blds:
    if not b["id"].startswith("X"):   # Nebengebäude: nur Umriss, nicht begehbar (keine Daten)
        make_indoor(b)

# ------------------------------------------------------------------ Verbindungsgänge zwischen Gebäuden (EG + 1. OG)
by_id = {b["id"]: b for b in blds}
for i, a in enumerate(blds):
    for c in blds[i + 1:]:
        if a["geom"].distance(c["geom"]) > 1.5:
            continue
        for lv in (0, 1):
            if lv >= min(a["levels"], c["levels"]):
                continue
            na = [n for n in nodes.values() if n["building"] == a["id"] and n["level"] == lv and n["kind"] == "corridor"]
            nc = [n for n in nodes.values() if n["building"] == c["id"] and n["level"] == lv and n["kind"] == "corridor"]
            if not na or not nc:
                continue
            best = min(((p, q) for p in na for q in nc), key=lambda pq: math.hypot(pq[0]["x"] - pq[1]["x"], pq[0]["y"] - pq[1]["y"]))
            d = math.hypot(best[0]["x"] - best[1]["x"], best[0]["y"] - best[1]["y"])
            seg = LineString([(best[0]["x"], best[0]["y"]), (best[1]["x"], best[1]["y"])])
            if d < 45 and a["geom"].union(c["geom"]).buffer(1.5).contains(seg):
                add_edge(best[0]["id"], best[1]["id"], "corridor")
                corridor_polys[lv].append(("link", seg.buffer(1.4, cap_style=2)))

# ------------------------------------------------------------------ Außenwege (OSM)
okey = {}
for f in F:
    p = f["properties"]
    if p["kind"] != "path":
        continue
    hw = p.get("highway")
    t = "steps" if hw == "steps" else "outdoor"
    prev = None
    for c in f["geometry"]["coordinates"]:
        k = (round(c[0], 7), round(c[1], 7))
        if k not in okey:
            x, y = to_local(c)
            okey[k] = add_node(x, y, 0, "outdoor", None, nid=f"o{len(okey)}", dedup=False)
        if prev:
            add_edge(prev, okey[k], t)
        prev = okey[k]
out_nodes = [n for n in nodes.values() if n["kind"] == "outdoor"]


def nearest(cands, x, y):
    return min(cands, key=lambda n: (n["x"] - x) ** 2 + (n["y"] - y) ** 2)


def dist(n, x, y):
    return math.hypot(n["x"] - x, n["y"] - y)


# ------------------------------------------------------------------ Eingänge
entrances = []
for f in F:
    p = f["properties"]
    if p["kind"] != "entrance" or p.get("barrier") or p.get("access") == "private":
        continue
    x, y = to_local(f["geometry"]["coordinates"])
    pt = Point(x, y)
    b = min((b for b in blds if not b["id"].startswith("X")), key=lambda b: b["geom"].distance(pt))
    if b["geom"].distance(pt) > 4:
        continue
    entrances.append({"x": x, "y": y, "building": b["id"], "osm": p["osm"], "name": p.get("name"),
                      "main": p.get("entrance") == "main", "emergency": bool(p.get("emergency")), "demo": False})
have = {e["building"] for e in entrances}
for b in blds:
    if b["id"] not in have and not b["id"].startswith("X"):
        o = min(out_nodes, key=lambda n: b["geom"].distance(Point(n["x"], n["y"])))
        p = nearest_points(b["geom"].exterior if b["geom"].geom_type == "Polygon" else b["geom"].boundary, Point(o["x"], o["y"]))[0]
        entrances.append({"x": p.x, "y": p.y, "building": b["id"], "osm": None, "name": None, "main": False, "emergency": False, "demo": True})
for i, e in enumerate(entrances):
    nid = add_node(e["x"], e["y"], 0, "entrance", e["building"], nid=f"E{i+1}", dedup=False)
    e["node"] = nid
    bb = by_id[e["building"]]
    inner = nearest([nodes[k] for k in bb.get("corr_nodes0", [])] or [nodes[bb["hub"][0]]], e["x"], e["y"])
    add_edge(nid, inner["id"], "corridor")
    o = nearest(out_nodes, e["x"], e["y"])
    add_edge(nid, o["id"], "outdoor")

# ------------------------------------------------------------------ POIs
POIS = []


# Englische Namen (optional) – Fachabteilungen behalten ihren deutschen Eigennamen
EN = {
    "haupteingang": "Main entrance", "notfall-eingang": "Emergency entrance (OSM)", "haupteingang-az": "Main entrance building AZ",
    "information": "Information desk", "aufnahme": "Patient admission", "notaufnahme": "Emergency department",
    "cafeteria": "Cafeteria", "kiosk": "Kiosk", "kapelle": "Chapel / quiet room", "seelsorge": "Pastoral care",
    "sozialdienst": "Social services", "patientenvertretung": "Patient services / complaints", "kindergarten": "Kindergarten",
    "hoersaal": "Lecture hall / seminar room", "direktion": "Administration", "speisesaal": "Dining hall",
    "tiefgarage": "Underground car park", "tiefgarage-einfahrt": "Car park entrance", "bankomat": "ATM",
    "ausstiegszone": "Drop-off zone (taxi / pick-up)", "behindertenparkplatz": "Accessible parking (visitors)",
    "labor": "Laboratory / blood sampling", "radiologie": "Neuroradiology – registration (MRI / CT)",
    "neurophysiologie": "Neurophysiology (EEG / EMG)", "physikalische": "Physical medicine and rehabilitation",
    "wc-": "Toilets", "parkplatz-": "Car park",
}


def poi(pid, name, cat, x, y, level, node, building=None, room=None, demo=True, extra=None, **kw):
    nm = {"de": name["de"]}
    en = name.get("en") or EN.get(pid) or next((v for k, v in EN.items() if k.endswith("-") and pid.startswith(k)), None)
    if en:
        nm["en"] = en
    d = {"id": pid, "name": nm, "category": cat, "coord": to_ll(x, y), "level": level, "node": node,
         "building": building, "room": room, "demo": demo}
    if extra:
        d.update(extra)
    d.update(kw)
    POIS.append(d)


used_rooms = set()


def take_room(building=None, level=0, near=None, min_area=0, exclude_buildings=()):
    cands = [r for r in rooms if r["id"] not in used_rooms and r["level"] == level and r["geom"].area >= min_area
             and (building is None or r["building"] == building) and r["building"] not in exclude_buildings
             and not r["building"].startswith("X") and r["building"] not in ("I", "M")]
    if not cands:
        cands = [r for r in rooms if r["id"] not in used_rooms and r["level"] == level and not r["building"].startswith("X") and r["building"] not in ("I", "M")]
    if near is not None:
        cands.sort(key=lambda r: r["geom"].centroid.distance(Point(near)))
    r = cands[0]
    used_rooms.add(r["id"])
    return r


def room_poi(pid, name, cat, room, **kw):
    c = room["geom"].representative_point()
    poi(pid, name, cat, c.x, c.y, room["level"], room["door"], room["building"], room["id"], **kw)


main_e = next((e for e in entrances if e["name"] == "Haupteingang WJ"), entrances[0])
em_e = next((e for e in entrances if e["emergency"]), main_e)
M = (main_e["x"], main_e["y"])
EM = (em_e["x"], em_e["y"])
main_b = main_e["building"]

# Eingänge als POI
poi("haupteingang", {"de": "Haupteingang"}, "wichtig", main_e["x"], main_e["y"], 0, main_e["node"], main_b, demo=False,
    note="OSM: Haupteingang WJ")
poi("notfall-eingang", {"de": "Notfall-Eingang", "en": "Emergency entrance"}, "wichtig", em_e["x"], em_e["y"], 0, em_e["node"], em_e["building"], demo=False,
    note="OSM: emergency_ward_entrance")
az_e = min((e for e in entrances if e["building"] == "AZ"), key=lambda e: e["y"], default=None)
if az_e:
    poi("haupteingang-az", {"de": "Haupteingang Bau AZ (Niedernharter Straße)"}, "wichtig",
        az_e["x"], az_e["y"], 0, az_e["node"], "AZ", demo=False, note="Lageplan: Haupteingang AZ")

room_poi("information", {"de": "Information / Portier"}, "wichtig", take_room(main_b, 0, M))
room_poi("aufnahme", {"de": "Patientenaufnahme"}, "wichtig", take_room(main_b, 0, M))
room_poi("notaufnahme", {"de": "Notaufnahme / Erstversorgung"}, "wichtig", take_room("K", 0, (60, -75), 25), note="Lageplan: rotes Kreuz an Bau K")
room_poi("cafeteria", {"de": "Cafeteria"}, "service", take_room(main_b, 0, M, 30))
room_poi("kiosk", {"de": "Kiosk / Trafik"}, "service", take_room(main_b, 0, M))
room_poi("kapelle", {"de": "Kapelle / Raum der Stille"}, "service", take_room(None, 0, (M[0] + 60, M[1] - 40)))
room_poi("seelsorge", {"de": "Seelsorge"}, "service", take_room(None, 1, M))
room_poi("sozialdienst", {"de": "Sozialdienst"}, "service", take_room(None, 1, M))
room_poi("patientenvertretung", {"de": "Patientenservice / Beschwerden"}, "service", take_room(main_b, 1, M))

# Kliniken (Namen aus öffentlichen Quellen, LAGE = DEMO)
klin = [
    ("nmaz", "Neuromedizinisches Ambulanzzentrum (NMAZ)", "ambulanz", 0),
    ("neurologie", "Universitätsklinik für Neurologie – Sekretariat", "klinik", 1),
    ("neurochirurgie", "Universitätsklinik für Neurochirurgie – Sekretariat", "klinik", 1),
    ("psychiatrie", "Klinik für Psychiatrie – Sekretariat", "klinik", 1),
    ("kjp", "Kinder- und Jugendpsychiatrie – Sekretariat", "klinik", 1),
    ("anaesthesie", "Anästhesiologie und Intensivmedizin", "klinik", 2),
    ("physikalische", "Physikalische Medizin und Rehabilitation", "therapie", 0),
    ("psychosomatik-tk", "Psychosomatische Tagesklinik", "therapie", 0),
]
amb = [
    ("amb-neurologie", "Neurologische Ambulanz"),
    ("amb-kopfschmerz", "Kopfschmerzambulanz"),
    ("amb-epilepsie", "Epilepsieambulanz"),
    ("amb-ms", "MS-Ambulanz (Multiple Sklerose)"),
    ("amb-parkinson", "Ambulanz für Bewegungsstörungen / Parkinson"),
    ("amb-gedaechtnis", "Gedächtnisambulanz"),
    ("amb-neurochirurgie", "Neurochirurgische Ambulanz"),
    ("amb-psychiatrie", "Psychiatrische Ambulanz"),
    ("amb-schlaf", "Schlaflabor"),
]
diag = [
    ("radiologie", "Neuroradiologie – Anmeldung (MRT / CT)", 0),
    ("neurophysiologie", "Neurophysiologie (EEG / EMG / NLG)", 0),
    ("labor", "Labor / Blutabnahme", 0),
    ("neuropathologie", "Neuropathologie", 2),
]
amb_b = main_b
spread = ["N", "J", "C", "R", "H", "L", "D", "V"]
for k, (pid, name, cat, lv) in enumerate(klin):
    room_poi(pid, {"de": name}, cat, take_room(amb_b if lv == 0 else spread[k % len(spread)], lv, M if lv == 0 else None, 20))
for pid, name in amb:
    room_poi(pid, {"de": name}, "ambulanz", take_room(None, 0, M))
for pid, name, lv in diag:
    room_poi(pid, {"de": name}, "diagnostik", take_room(None, lv, (M[0] + 40, M[1])))
# Stationen
stationen = [("st-stroke", "Stroke Unit", 1), ("st-neuro-a", "Neurologie Station A", 1), ("st-neuro-b", "Neurologie Station B", 2),
             ("st-nch", "Neurochirurgie Station", 2), ("st-its", "Neuro-Intensivstation", 1), ("st-psy-a", "Psychiatrie Station A", 2),
             ("st-psy-b", "Psychiatrie Station B", 3), ("st-geronto", "Gerontopsychiatrie", 3), ("st-kjp", "Kinder- und Jugendpsychiatrie Station", 2)]
bigb = [b["id"] for b in sorted([b for b in blds if b["levels"] >= 4], key=lambda b: -b["area"])]
for k, (pid, name, lv) in enumerate(stationen):
    b = bigb[k % len(bigb)]
    room_poi(pid, {"de": name}, "station", take_room(b, lv, None, 20))
room_poi("kindergarten", {"de": "Kindergarten"}, "service",
         next(r for r in rooms if r["building"] == "I" and r["level"] == 0), note="Lageplan: Bau I")
# Seminar / Verwaltung
room_poi("hoersaal", {"de": "Hörsaal / Seminarraum"}, "verwaltung", take_room(None, 0, (M[0] + 80, M[1] + 30), 40))
room_poi("direktion", {"de": "Direktion / Verwaltung"}, "verwaltung", take_room(None, 3, None))

# WCs + Aufzüge
for b in blds:
    if b["id"].startswith("X") or b["id"] in ("I", "M") or not any(c["building"] == b["id"] for c in cores):
        continue
    for lv in range(b["levels"]):
        core = next(c for c in cores if c["building"] == b["id"])
        r = take_room(b["id"], lv, core["elevator"])
        room_poi(f"wc-{b['id']}-{lv}", {"de": "WC"}, "wc", r, accessible=True)
for n in nodes.values():
    if n["kind"] == "elevator" and n["level"] == 0 and by_id[n["building"]]["levels"] > 1:
        bl = by_id[n["building"]]["label"]
        poi(f"aufzug-{n['id']}", {"de": f"Aufzug ({bl})", "en": f"Elevator ({bl})"}, "service", n["x"], n["y"], 0, n["id"], n["building"])

# Außen-POIs (echt aus OSM)
def outdoor_poi(pid, name, cat, lonlat, demo=False, **kw):
    x, y = to_local(lonlat)
    o = nearest(out_nodes, x, y)
    nid = add_node(x, y, 0, "poi", None, nid=f"P-{pid}", dedup=False)
    add_edge(nid, o["id"], "outdoor")
    poi(pid, name, cat, x, y, 0, nid, demo=demo, **kw)

for f in F:
    p = f["properties"]
    if p["kind"] == "bus_stop":
        outdoor_poi("bus-" + p["osm"].split("/")[1], {"de": f"Bushaltestelle {p['name']}", "en": f"Bus stop {p['name']}"}, "oev", f["geometry"]["coordinates"])
outdoor_poi("tiefgarage", {"de": "Tiefgarage"}, "parken", [14.2953918, 48.2814426], note="OSM: parking=underground")
outdoor_poi("tiefgarage-einfahrt", {"de": "Tiefgarage – Einfahrt"}, "parken", [14.2945868, 48.2807493])
outdoor_poi("ausstiegszone", {"de": "Ein- und Ausstiegszone (Taxi / Abholung)"}, "parken", to_ll(-25, 8), note="Lageplan")
outdoor_poi("behindertenparkplatz", {"de": "Behindertenparkplätze (Besucher)"}, "parken", to_ll(-105, 95), note="Lageplan: ♿ P bei Bau D")
outdoor_poi("bankomat", {"de": "Bankomat"}, "service", [14.2971978, 48.2810990], note="OSM: amenity=atm")
for f in F:
    p = f["properties"]
    if p["kind"] == "parking" and p.get("parking") != "underground":
        g = geom_local(shape(f["geometry"]))
        if g.area > 600:
            c = g.representative_point()
            outdoor_poi("parkplatz-" + p["osm"].split("/")[1], {"de": "Parkplatz"}, "parken", to_ll(c.x, c.y))
sp = next((b for b in blds if b["id"] == "M"), None)
if sp:
    c = sp["geom"].representative_point()
    hub = sp["hub"][0] if "hub" in sp else nearest([nodes[k] for k in sp["corr_nodes0"]], c.x, c.y)["id"]
    poi("speisesaal", {"de": "Speisesaal"}, "service", c.x, c.y, 0, hub, sp["id"], demo=False,
        opening_hours="Mo-Su 11:00-13:00", note="OSM: Speisesaal, Mo-Su 11-13 Uhr")

# Kleine Nebengebäude ohne Eingang ans Wegenetz
for b in blds:
    if "hub" in b:
        for e in entrances:
            if e["building"] == b["id"]:
                add_edge(e["node"], b["hub"][0], "corridor")

# ------------------------------------------------------------------ Graph prüfen (Zusammenhang)
adj = defaultdict(set)
for a, b, t in edges:
    adj[a].add(b); adj[b].add(a)
start = main_e["node"]
seen = {start}; stack = [start]
while stack:
    u = stack.pop()
    for v in adj[u]:
        if v not in seen:
            seen.add(v); stack.append(v)
unreach = [p["id"] for p in POIS if p["node"] not in seen]
for p in POIS:
    if p["node"] not in seen:
        n = nodes[p["node"]]
        o = nearest([nodes[k] for k in seen if nodes[k]["kind"] == "outdoor"], n["x"], n["y"])
        add_edge(p["node"], o["id"], "outdoor")
        seen.add(p["node"])
print("Knoten:", len(nodes), "Kanten:", len(edges), "erreichbar:", len(seen), "POIs:", len(POIS), "unerreichbare POIs:", unreach)
# unerreichbare Außenwege-Inseln entfernen
keep = seen | {n for p in POIS for n in [p["node"]]}
nodes = {k: v for k, v in nodes.items() if k in keep}
edges = [e for e in edges if e[0] in keep and e[1] in keep]

# ------------------------------------------------------------------ Schreiben
os.makedirs(OUT, exist_ok=True)


def dump(name, obj):
    with open(os.path.join(OUT, name), "w", encoding="utf8") as fh:
        json.dump(obj, fh, ensure_ascii=False, separators=(",", ":"))


campus = next(f for f in F if f["properties"]["kind"] == "campus")
outdoor = [{"type": "Feature", "properties": {"kind": "campus"}, "geometry": campus["geometry"]}]
for f in F:
    p = f["properties"]
    if p["kind"] in ("parking", "path"):
        outdoor.append({"type": "Feature", "properties": {"kind": p["kind"], "highway": p.get("highway")}, "geometry": f["geometry"]})
dump("outdoor.geojson", {"type": "FeatureCollection", "features": outdoor})

bf = []
for b in blds:
    c = b["geom"].representative_point()
    bf.append({"type": "Feature", "properties": {"id": b["id"], "label": b["label"], "levels": b["levels"], "osm": b["osm"],
                                                 "height": b["levels"] * 3.6, "labelPos": to_ll(c.x, c.y), "fromSitePlan": not b["id"].startswith("X")},
               "geometry": geom_ll(b["geom"])})
dump("buildings.geojson", {"type": "FeatureCollection", "features": bf})

ind = []
for lv, lst in corridor_polys.items():
    for bid, g in lst:
        for p in polys(g):
            ind.append({"type": "Feature", "properties": {"kind": "corridor", "level": lv, "building": bid}, "geometry": geom_ll(p)})
poi_by_room = {p["room"]: p["id"] for p in POIS if p.get("room")}
for r in rooms:
    # kleiner Abstand zwischen Räumen -> in 3D als Wände/Fugen sichtbar
    inset = r["geom"].buffer(-0.3, join_style=2)
    for p in polys(inset if not inset.is_empty else r["geom"]):
        ind.append({"type": "Feature", "properties": {"kind": "room", "level": r["level"], "building": r["building"], "room": r["id"],
                                                      "poi": poi_by_room.get(r["id"])}, "geometry": geom_ll(p)})
for c in cores:
    pass
for n in nodes.values():
    if n["kind"] in ("elevator", "stairs"):
        ind.append({"type": "Feature", "properties": {"kind": n["kind"], "level": n["level"], "building": n["building"]},
                    "geometry": {"type": "Point", "coordinates": to_ll(n["x"], n["y"])}})
for e in entrances:
    ind.append({"type": "Feature", "properties": {"kind": "entrance", "level": 0, "main": e["main"], "emergency": e["emergency"], "demo": e["demo"]},
                "geometry": {"type": "Point", "coordinates": to_ll(e["x"], e["y"])}})
dump("indoor.geojson", {"type": "FeatureCollection", "features": ind})

dump("graph.json", {
    "nodes": [dict({"id": n["id"], "c": to_ll(n["x"], n["y"]), "l": n["level"], "k": n["kind"], "b": n["building"]},
                   **({"s": n["id"].rsplit("-", 1)[0]} if n["kind"] in ("elevator", "stairs") else {})) for n in nodes.values()],
    "edges": [[a, b, t] for a, b, t in edges],
})
dump("pois.json", POIS)
dump("site.json", {
    "id": "nmc",
    "name": "Neuromed Campus",
    "fullName": "Neuromed Campus Linz",
    "address": "Wagner-Jauregg-Weg 15, 4020 Linz",
    "phone": "+43 5 7680 87-0",
    # Google-Maps-Ziel je Übergabepunkt (Auto ohne Parken: Aussteigen vor dem Haupteingang)
    "navTargets": {"ausstiegszone": "haupteingang"},
    # Besucherinfo (Startseite) – bitte mit dem Haus abstimmen
    "visitorInfo": {"hours": {"de": "Allgemein täglich 14:00–18:00 Uhr", "en": "Generally daily 2–6 pm"}, "hoursNote": {"de": "Neuro-Intensivstation: 14:30–16:00 und 19:00–20:00 Uhr oder nach telefonischer Vereinbarung. Einzelne Stationen können abweichende Zeiten haben.", "en": "Neuro intensive care: 2:30–4 pm and 7–8 pm or by arrangement by phone. Some wards may have different hours."}},
    "center": [14.2962, 48.2806], "zoom": 17.2, "bearing": -20, "pitch": 45,
    "levels": LEVELS,
    "defaultStart": "haupteingang",
    "demoIndoor": True,
    "floorplans": {},
    "sources": [
        "Gebäudeumrisse, Wege, Eingänge, Parkplätze, Haltestellen: © OpenStreetMap-Mitwirkende (ODbL)",
        "Innenräume, Raumzuordnung und Etagen: DEMO – noch keine echten Grundrisse",
    ],
})
print("geschrieben nach", os.path.abspath(OUT))
