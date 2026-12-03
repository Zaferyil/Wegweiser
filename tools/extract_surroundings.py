"""
Kepler Wegweiser – Umgebung (Straßen, Gebäude, Grünflächen, Wasser) aus OpenStreetMap
als lokale GeoJSON-Datei, damit die Karte auch ohne externen Kartendienst (und offline) Straßen zeigt.

Aufruf:
  1. OSM-Daten laden (z. B. 4 Kacheln):
     curl -o sur1.xml "https://api.openstreetmap.org/api/0.6/map?bbox=<minlon>,<minlat>,<maxlon>,<maxlat>"
  2. python tools/extract_surroundings.py sites/nmc sur1.xml sur2.xml ...
Daten: © OpenStreetMap-Mitwirkende, ODbL.
"""
import sys, json, os, math
import xml.etree.ElementTree as ET
from shapely.geometry import shape, Polygon, MultiPolygon, LineString, box, mapping
from shapely.ops import unary_union, linemerge

site_dir = sys.argv[1]
files = sys.argv[2:]

nodes, ways, rels = {}, {}, {}
for fn in files:
    root = ET.parse(fn).getroot()
    for n in root.iter("node"):
        nodes[n.get("id")] = (float(n.get("lon")), float(n.get("lat")))
    for w in root.iter("way"):
        ways[w.get("id")] = ([nd.get("ref") for nd in w.findall("nd")], {t.get("k"): t.get("v") for t in w.findall("tag")})
    for r in root.iter("relation"):
        rels[r.get("id")] = ([(m.get("type"), m.get("ref"), m.get("role")) for m in r.findall("member")], {t.get("k"): t.get("v") for t in r.findall("tag")})

bounds = None
for fn in files:
    b = ET.parse(fn).getroot().find("bounds")
    bb = box(float(b.get("minlon")), float(b.get("minlat")), float(b.get("maxlon")), float(b.get("maxlat")))
    bounds = bb if bounds is None else bounds.union(bb)
bounds = bounds.envelope

# Campus-Gebäude und -Wege zeichnet die App selbst -> hier auslassen
campus = None
bl = json.load(open(os.path.join(site_dir, "buildings.geojson")))
own = unary_union([shape(f["geometry"]).buffer(0) for f in bl["features"]])
od = json.load(open(os.path.join(site_dir, "outdoor.geojson")))
campus = next(shape(f["geometry"]) for f in od["features"] if f["properties"]["kind"] == "campus")


def coords(refs):
    return [nodes[r] for r in refs if r in nodes]


def rings_from(members, role):
    segs = [coords(ways[ref][0]) for t, ref, rl in members if t == "way" and rl == role and ref in ways]
    segs = [s for s in segs if len(s) > 1]
    rings = []
    while segs:
        r = segs.pop(0)
        changed = True
        while r[0] != r[-1] and changed:
            changed = False
            for i, s in enumerate(segs):
                if s[0] == r[-1]: r += s[1:]; segs.pop(i); changed = True; break
                if s[-1] == r[-1]: r += s[::-1][1:]; segs.pop(i); changed = True; break
                if s[-1] == r[0]: r = s[:-1] + r; segs.pop(i); changed = True; break
                if s[0] == r[0]: r = s[::-1][:-1] + r; segs.pop(i); changed = True; break
        if len(r) >= 4 and r[0] == r[-1]:
            rings.append(r)
    return rings


def area_of(tags, refs=None, members=None):
    try:
        if refs is not None:
            c = coords(refs)
            if len(c) < 4 or c[0] != c[-1]:
                return None
            return Polygon(c).buffer(0)
        outer = rings_from(members, "outer")
        inner = rings_from(members, "inner")
        if not outer:
            return None
        g = unary_union([Polygon(o).buffer(0) for o in outer])
        if inner:
            g = g.difference(unary_union([Polygon(i).buffer(0) for i in inner]))
        return g
    except Exception:
        return None


GREEN = {("leisure", "park"), ("leisure", "garden"), ("leisure", "playground"), ("leisure", "pitch"), ("leisure", "sports_centre"),
         ("landuse", "grass"), ("landuse", "meadow"), ("landuse", "forest"), ("landuse", "recreation_ground"), ("landuse", "cemetery"),
         ("landuse", "allotments"), ("landuse", "village_green"), ("natural", "wood"), ("natural", "scrub"), ("natural", "grassland"),
         ("landuse", "orchard")}
ROAD = {"motorway": "major", "trunk": "major", "primary": "major", "secondary": "major", "motorway_link": "major", "trunk_link": "major",
        "primary_link": "major", "secondary_link": "major", "tertiary": "minor", "tertiary_link": "minor", "residential": "minor",
        "unclassified": "minor", "living_street": "minor", "service": "service", "pedestrian": "path", "footway": "path",
        "path": "path", "cycleway": "path", "steps": "path", "track": "service"}


def height(tags):
    for k in ("height", "building:height"):
        if k in tags:
            try:
                return float(tags[k].replace("m", "").strip())
            except ValueError:
                pass
    if "building:levels" in tags:
        try:
            return float(tags["building:levels"]) * 3.2 + (2 if tags.get("roof:shape", "flat") != "flat" else 0)
        except ValueError:
            pass
    return {"house": 8, "detached": 8, "garage": 3, "garages": 3, "shed": 3, "cabin": 3, "roof": 4, "apartments": 15,
            "industrial": 9, "commercial": 12, "school": 12}.get(tags.get("building"), 10)


def r6(g):
    m = mapping(g)
    def rnd(c):
        if isinstance(c, (list, tuple)) and c and isinstance(c[0], (int, float)):
            return [round(c[0], 6), round(c[1], 6)]
        return [rnd(x) for x in c]
    m["coordinates"] = rnd(m["coordinates"])
    return m


feats = []


def add_area(g, props):
    if g is None or g.is_empty:
        return
    g = g.intersection(bounds)
    if g.is_empty:
        return
    g = g.simplify(0.000004, preserve_topology=True)
    if g.geom_type in ("Polygon", "MultiPolygon"):
        feats.append({"type": "Feature", "properties": props, "geometry": r6(g)})


def handle_area(tags, g):
    if g is None:
        return
    if "building" in tags or "building:part" in tags:
        if "building:part" in tags and "building" not in tags:
            return
        c = g.representative_point()
        if own.buffer(0.00003).contains(c) or (campus.contains(c) and own.buffer(0.0002).intersects(g)):
            return
        h = height(tags)
        mh = 0.0
        if "min_height" in tags:
            try: mh = float(tags["min_height"])
            except ValueError: pass
        add_area(g, {"k": "building", "h": round(h, 1), "mh": mh})
    elif any((k, tags.get(k)) in GREEN for k in ("leisure", "landuse", "natural")):
        add_area(g, {"k": "green"})
    elif tags.get("natural") == "water" or tags.get("waterway") == "riverbank" or tags.get("landuse") == "basin":
        add_area(g, {"k": "water"})
    elif tags.get("amenity") == "parking" and tags.get("parking") not in ("underground", "multi-storey"):
        c = g.representative_point()
        if not campus.contains(c):
            add_area(g, {"k": "parking"})
    elif tags.get("area:highway") or (tags.get("highway") == "pedestrian" and tags.get("area") == "yes"):
        add_area(g, {"k": "plaza"})


for wid, (refs, tags) in ways.items():
    if not tags:
        continue
    hw = tags.get("highway")
    if hw in ROAD and tags.get("area") != "yes":
        c = coords(refs)
        if len(c) < 2:
            continue
        ln = LineString(c)
        cls = ROAD[hw]
        if cls in ("path", "service") and campus.buffer(0.00005).contains(ln):
            continue  # Campuswege zeichnet die App selbst
        g = ln.intersection(bounds)
        if g.is_empty:
            continue
        for part in (g.geoms if hasattr(g, "geoms") else [g]):
            if part.geom_type != "LineString":
                continue
            p = {"k": "road", "c": cls}
            if tags.get("name"):
                p["n"] = tags["name"]
            if tags.get("tunnel") in ("yes", "building_passage"):
                p["t"] = 1
            if tags.get("bridge") == "yes":
                p["b"] = 1
            feats.append({"type": "Feature", "properties": p, "geometry": r6(part)})
        continue
    if tags.get("railway") in ("tram", "rail", "light_rail"):
        c = coords(refs)
        if len(c) >= 2:
            g = LineString(c).intersection(bounds)
            if not g.is_empty and g.geom_type == "LineString":
                feats.append({"type": "Feature", "properties": {"k": "rail"}, "geometry": r6(g)})
        continue
    if tags.get("waterway") in ("river", "stream", "canal"):
        c = coords(refs)
        if len(c) >= 2:
            g = LineString(c).intersection(bounds)
            if not g.is_empty and g.geom_type == "LineString":
                feats.append({"type": "Feature", "properties": {"k": "waterway"}, "geometry": r6(g)})
        continue
    handle_area(tags, area_of(tags, refs=refs))

for rid, (members, tags) in rels.items():
    if tags.get("type") != "multipolygon":
        continue
    handle_area(tags, area_of(tags, members=members))

# Grünflächen unter Gebäude, Gebäude zuletzt
order = {"green": 0, "water": 1, "parking": 2, "plaza": 3, "waterway": 4, "rail": 5, "road": 6, "building": 7}
feats.sort(key=lambda f: order.get(f["properties"]["k"], 9))
out = {"type": "FeatureCollection", "attribution": "© OpenStreetMap-Mitwirkende, ODbL", "bbox": list(bounds.bounds), "features": feats}
path = os.path.join(site_dir, "surroundings.geojson")
json.dump(out, open(path, "w", encoding="utf8"), ensure_ascii=False, separators=(",", ":"))
from collections import Counter
print(Counter(f["properties"]["k"] for f in feats), os.path.getsize(path) // 1024, "KB")
