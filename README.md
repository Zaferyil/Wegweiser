# Projekt 02 · Kepler Wegweiser

**Digitale Wegführung für die Standorte des Kepler Universitätsklinikums**

Erster Standort: **Neuromed Campus**, Wagner-Jauregg-Weg 15, 4020 Linz.

> **Status: Demo / Prototyp.** Die Gebäudeumrisse, Außenwege, Eingänge, Parkplätze und Haltestellen stammen
> aus OpenStreetMap. Die Gebäudebezeichnungen (B, C, D, G, K, AZ, V, R, N, L, H, J, M, I) folgen dem
> öffentlichen Lageplan. Die Grenzen zwischen den Bauteilen sind angenähert. **Die Innenräume (Gänge, Räume, Etagen)
> und die Lage der Ambulanzen und Stationen sind schematisch und noch nicht bestätigt.** In der App sind sie
> mit „Demo-Lage“ markiert. Sie werden durch die echten Grundrisse ersetzt (siehe unten).

## Funktionen

- Karte mit farbigen 3D-Bauteilen; beim Hineinzoomen erscheinen die Räume der gewählten Etage als neutrale 3D-Blöcke
- Umgebung mit Straßen und Straßennamen, Nachbargebäuden (flach), Grünflächen und Bahn – als lokale Datei, funktioniert auch offline
- Suche und Kategorien: Wichtige Ziele, Ambulanzen, Kliniken, Stationen, Diagnostik, Therapie, Service, WC, Parken, Öffentlicher Verkehr
- Etagenwahl (EG bis 3. OG)
- Routenberechnung über Gebäude und Etagen hinweg, mit Wegbeschreibung Schritt für Schritt
- **Barrierefrei-Modus:** nur Aufzüge, keine Treppen oder Stufen. Gibt es keinen stufenfreien Weg, zeigt die App einen Hinweis.
- „Nächstes WC“ als Ziel
- **Anreise ab „Mein Standort“** mit Auto, Fahrrad oder zu Fuß: Strecke bis Parkplatz/Eingang (routing.openstreetmap.de), danach Fußweg im Haus. Mit Auto wahlweise „Über Parkplatz“ (Tiefgarage, bei Barrierefrei Behindertenparkplätze) oder Aussteigen vor dem Haupteingang. „Start“ öffnet für Auto/Rad die Navigation des Handys (Google Maps); zu Fuß zeigt die Karte den eigenen Standort.
- Vorberechnete Anreise von Linz Hbf, Hauptplatz und Bahnhof Urfahr (`sites/nmc/arrival.json`, `tools/precompute_arrival.py`), falls der Routing-Dienst nicht erreichbar ist
- **QR-Code und Teilen** bei jedem Ziel: Wer den Code scannt, bekommt am Handy die Route von „Mein Standort“ zum Ziel. Die öffentliche Adresse für QR-Codes steht in `index.html` (`<meta name="kw-public-url">`).
- „Route fortsetzen“ nach dem Parken
- **QR-Code:** die Route aufs Handy mitnehmen
- **Kiosk-Modus** für Info-Bildschirme: fester Standort („Sie sind hier“) und ein dauerhaft sichtbarer QR-Code
- Sprache: **Deutsch** (Standard), optional **Englisch**
- Mobil: Bedienfeld als Bottom-Sheet
- **Grundriss-Editor** (`editor.html`), um echte Pläne einzupflegen
- Mehrere Standorte möglich (`sites/index.json`)
- Kein Login, kein Tracking, keine Cookies. Nur die Spracheinstellung wird lokal im Browser gespeichert.

## Starten

Die App besteht nur aus statischen Dateien und braucht kein Build-Werkzeug.
Jeder Webserver genügt, z. B. IIS, nginx, Apache oder lokal mit Python:

```bash
cd neuromed-navi
python3 -m http.server 8080
```

Danach `http://localhost:8080/` öffnen. Wichtig: die App über einen Webserver öffnen, nicht per Doppelklick auf `index.html`.

Die Hintergrundkarte kommt von OpenFreeMap (`tiles.openfreemap.org`, kostenlos, kein API-Schlüssel).
Dafür braucht der Browser Internet. Alle anderen Teile liegen lokal im Projekt (`vendor/`).

### Nützliche Links (URL-Parameter)

| Zweck | URL |
|---|---|
| Normale Ansicht | `index.html` |
| Route direkt öffnen | `index.html?site=nmc&from=haupteingang&to=amb-ms` |
| Barrierefreie Route | `…&acc=1` |
| Englisch | `…&lang=en` |
| Kiosk am Info-Schalter | `index.html?site=nmc&kiosk=information` |
| QR-Code-Aufkleber „Sie sind hier“ | `index.html?site=nmc&from=<ziel-id>` |
| Editor-Entwurf testen | `index.html?site=nmc&draft=1` |

Die IDs der Ziele stehen in `sites/nmc/pois.json` (Feld `id`).

## Echte Grundrisse einpflegen (Editor)

1. `editor.html` öffnen und die Ebene wählen.
2. **Grundriss-Bild** laden (PNG/JPG/WebP; ein PDF vorher als Bild exportieren).
3. Mit **„Plan verschieben“** sowie den Reglern *Breite* und *Drehung* das Bild genau auf die Gebäude legen.
4. Unter **„Demo-Daten ersetzen“** das Gebäude wählen und die Demo-Gänge und -Ziele dieser Ebene löschen.
5. Zeichnen:
   - **Gang / Weg:** Punkte entlang der Flure klicken. Ein Klick auf einen vorhandenen Punkt verbindet. Esc beendet die Linie.
   - **Aufzug / Treppe:** auf allen Ebenen denselben Schacht-Namen verwenden (z. B. `B-Aufzug-1`). Die Etagen werden dann automatisch verbunden.
   - **Eingang:** auf die Gebäudekante klicken. Er wird mit dem nächsten Gang und dem nächsten Außenweg verbunden.
   - **Ziel / Raum:** Name (Deutsch, optional Englisch), Kategorie, Raumnummer, Telefon und Öffnungszeiten eintragen.
6. **„Im Wegweiser testen“** öffnet die App mit dem Entwurf. Der Entwurf ist nur in diesem Browser gespeichert.
7. **„Dateien exportieren“** lädt `graph.json`, `pois.json`, `indoor.geojson`, `site.json` und die Plan-Bilder herunter.
   Die Bilder nach `sites/nmc/plans/` kopieren, alle anderen Dateien nach `sites/nmc/`.

Hat eine Ebene ein Plan-Bild, zeigt die App statt der schematischen Räume das echte Bild.

Nach dem Einpflegen prüfen, ob alle Ziele erreichbar sind:

```bash
node tests/routing.test.js nmc
```

## Weiteren Standort hinzufügen (z. B. Med Campus III)

1. Ordner `sites/<id>/` mit `site.json`, `buildings.geojson`, `outdoor.geojson`, `indoor.geojson`, `graph.json` und `pois.json` anlegen.
   Am einfachsten den Ordner `sites/nmc` kopieren und anpassen.
2. Den Standort in `sites/index.json` eintragen. Er erscheint dann in der Standortwahl oben links.

## Projektstruktur

```
index.html            Wegweiser (Besucher-App)
editor.html           Grundriss-Editor
css/  js/             Oberfläche, Routing (js/router.js), Texte DE/EN (js/i18n.js)
vendor/               MapLibre GL JS 4.7 (BSD-3), qrcode-generator (MIT)
sites/index.json      Liste der Standorte
sites/nmc/            Daten Neuromed Campus
  site.json           Name, Adresse, Kartenausschnitt, Ebenen, Grundriss-Bilder
  buildings.geojson   Gebäude/Bauteile
  outdoor.geojson     Campusfläche, Wege, Parkplätze
  indoor.geojson      Räume und Gänge je Ebene
  graph.json          Wegenetz: Knoten (id, c=[lon,lat], l=Ebene, k=Art, b=Gebäude, s=Schacht) und Kanten [a, b, Art]
  pois.json           Ziele (id, name.de/en, category, level, node, building, room, demo …)
  surroundings.geojson  Umgebung aus OSM: Straßen (mit Namen), Gebäude mit Höhe, Grün, Wasser
tools/extract_surroundings.py  erzeugt surroundings.geojson aus OSM-Downloads (Aufruf im Kopf der Datei)
tools/generate_demo.py  erzeugt die Demo-Daten aus dem OSM-Auszug (wird mit echten Plänen nicht mehr gebraucht)
tests/routing.test.js   prüft die Erreichbarkeit aller Ziele
```

## Offene Punkte

- Echte Grundrisse je Gebäude und Ebene beschaffen und einpflegen
- Lage, Raumnummern, Telefonnummern und Öffnungszeiten der Ambulanzen und Stationen mit der Klinik abstimmen
- Anzahl der Etagen je Bauteil prüfen (derzeit angenommen)
- Abstimmung mit IT, Datenschutz und Unternehmenskommunikation (Logo, Farben, Hosting)
- Weitere Standorte: Med Campus III, Med Campus IV usw.

## Datenquellen und Lizenzen

- Karten- und Gebäudedaten: © OpenStreetMap-Mitwirkende, ODbL. Eine Namensnennung in der Karte ist Pflicht und bereits eingebaut.
- Hintergrundkarte: OpenFreeMap / OpenMapTiles
- MapLibre GL JS: BSD-3-Clause (`vendor/maplibre-LICENSE.txt`). qrcode-generator: MIT.
