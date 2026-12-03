"""
Kepler Wegweiser – Anreise-Routen für feste Startpunkte vorberechnen (sites/<id>/arrival.json).
Die App berechnet Anreise-Routen live (routing.openstreetmap.de, OSRM). Ist das nicht erreichbar
(offline, Firewall, eingebettete Vorschau), nutzt sie diese vorberechneten Routen für die festen Startpunkte.
Aufruf: python tools/precompute_arrival.py sites/nmc
Daten: © OpenStreetMap-Mitwirkende, ODbL; Routing: FOSSGIS e.V. (routing.openstreetmap.de)
"""
import sys, json, os, time, urllib.request
from shapely.geometry import LineString

site_dir = sys.argv[1]
pois = {p["id"]: p for p in json.load(open(os.path.join(site_dir, "pois.json")))}

ORIGINS = [
    {"id": "hbf", "name": {"de": "Linz Hauptbahnhof", "en": "Linz main station"}, "coord": [14.29116, 48.29047]},
    {"id": "hauptplatz", "name": {"de": "Linz Hauptplatz", "en": "Linz main square"}, "coord": [14.28680, 48.30576]},
    {"id": "urfahr", "name": {"de": "Bahnhof Linz-Urfahr", "en": "Linz-Urfahr station"}, "coord": [14.27960, 48.31198]},
]
# Übergabepunkte: Auto -> Parken / Aussteigen, Rad & zu Fuß -> Eingänge
HANDOVER = {
    "car": ["tiefgarage-einfahrt", "behindertenparkplatz", "ausstiegszone", "parkplatz-24012017"],
    "bike": ["haupteingang", "haupteingang-az", "notfall-eingang"],
    "foot": ["haupteingang", "haupteingang-az", "notfall-eingang"],
}
PROFILE = {"car": "routed-car", "bike": "routed-bike", "foot": "routed-foot"}

routes = {}
for o in ORIGINS:
    for mode, targets in HANDOVER.items():
        for h in targets:
            c = pois[h]["coord"]
            url = f"https://routing.openstreetmap.de/{PROFILE[mode]}/route/v1/driving/{o['coord'][0]},{o['coord'][1]};{c[0]},{c[1]}?overview=full&geometries=geojson"
            req = urllib.request.Request(url, headers={"User-Agent": "kepler-wegweiser-precompute"})
            r = json.load(urllib.request.urlopen(req, timeout=20))["routes"][0]
            g = LineString(r["geometry"]["coordinates"]).simplify(0.00002)
            routes[f"{o['id']}|{mode}|{h}"] = {"d": round(r["distance"]), "t": round(r["duration"]),
                                                 "g": [[round(x, 5), round(y, 5)] for x, y in g.coords]}
            time.sleep(1.1)  # Nutzungsbedingungen: max. 1 Anfrage/s
out = {"attribution": "© OpenStreetMap-Mitwirkende · Routing: FOSSGIS e.V.", "origins": ORIGINS, "handover": HANDOVER, "routes": routes}
json.dump(out, open(os.path.join(site_dir, "arrival.json"), "w", encoding="utf8"), ensure_ascii=False, separators=(",", ":"))
print(len(routes), "Routen", os.path.getsize(os.path.join(site_dir, "arrival.json")) // 1024, "KB")
