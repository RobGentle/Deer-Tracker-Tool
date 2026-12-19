# Deer Spot Finder

A mobile-friendly web page that scores ground-blind spots for whitetail on a piece
of public land. Draw a box on the map, pick your date and morning or evening sit,
and it shows a heat map plus the top 5 spots with coordinates and the reasons
behind each one.

Built for Illinois first, but the data sources cover the whole US.

## Using it

Open **https://robgentle.github.io/Deer-Tracker-Tool/** on your phone or computer (add it to
your home screen for one-tap access). It redeploys automatically on every merge to `main`.


1. Open the page and type the name of your public land into the search box (for example
   "Rice Lake State Fish and Wildlife Area"), or type coordinates. Pick a result to zoom
   there. If the whole area fits, you can tap **Use this whole area** as your box.
2. Draw the area you want to hunt (up to about 15 sq mi):
   - **Draw box:** drag across the map.
   - **Draw shape:** tap points along the boundary, then tap the first point (or **Finish**)
     to close it. **Undo** removes the last point.
   - From a search result, **Use the whole boundary** pulls the park's real outline from OpenStreetMap.

   Drag the yellow points to adjust any shape. Only ground inside the shape is scored.
3. Pick the date and **Morning** or **Evening**. Leave wind on **Use forecast**, or
   pick a wind by hand to see how spots change.
4. Tap **Find my best spots**. Each spot shows coordinates (copy or open in Google
   Maps), which way to face, the nearest road or parking, and the winds that work there.
5. Switch the map layer to see what drives the score: bedding, food, travel and pressure.

The area is saved in the page link, so you can bookmark it and rerun it the night
before each hunt.

## How spots are scored

Everything is computed on a grid of 20 to 30 m cells covering your box plus 600 m around it.

| Layer | What goes into it |
|---|---|
| **Bedding** | Thick cover (woods, brush, wetlands, tall grass) away from edges and roads; upper slopes, south-facing slopes in cold weather, and the downwind (leeward) side of high ground. |
| **Food** | Crop fields, hay and openings, weighted by season, strongest near cover. Small openings surrounded by cover are flagged as likely food plots. |
| **Travel** | Ground between bedding and food, boosted on woods/field edges, narrow strips of cover (fence rows, timber necks), creek corridors, benches and saddles. In the rut it leans toward bedding areas. |
| **Pressure** | Distance to roads, field lanes, trails, parking and buildings. Most public-land hunters stay within a few hundred yards of a lot or road. |
| **Spot score** | Travel within shooting range, enough cover to hide a ground blind, not inside the bedding core, scent blown away from where deer come from and are heading (with dawn and dusk thermals on slopes), a walk-in that doesn't cross bedding, and low pressure. Spots within 300 ft of a building are excluded. |

Scores are relative to the rest of your box (the best ground is 100).

The **movement by hour** chart rates each hour 0-10 from daylight (dawn and dusk peaks),
temperature drop versus the day before, pressure change, wind and rain.

## Data sources (all free, no keys)

- **Wind, temperature, pressure:** [Open-Meteo](https://open-meteo.com/) hourly forecast.
- **Elevation:** [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) (USGS 3DEP in the US, about 7 m pixels).
- **Woods, brush, grass, crops, water, buildings:** [Esri / Impact Observatory 10 m land cover](https://livingatlas.arcgis.com/landcoverexplorer) from Sentinel-2 satellite imagery, yearly.
- **Fence rows, creeks, roads, trails, parking, buildings, public-area names:** OpenStreetMap through the [Overpass API](https://overpass-api.de/).
- **Place search:** [Photon](https://photon.komoot.io/) (OpenStreetMap data).
- **Sunrise, sunset, legal light:** [SunCalc](https://github.com/mourner/suncalc).
- **Basemaps:** Esri World Imagery, USGS Topo, OpenStreetMap.

Map data can be incomplete or out of date. Always confirm boundaries, that the land is
public and open to hunting, and site rules with the Illinois DNR.

## Development

```bash
npm install
npm run dev      # local server at http://localhost:5173
npm test         # unit tests
npm run build    # dist/index.html, one self-contained file
```

`dist/index.html` works opened straight from disk or from any static host
(GitHub Pages, Netlify, Cloudflare Pages).

Code layout:

- `src/data/` downloads (weather, elevation, OpenStreetMap)
- `src/model/` the grid tools, terrain analysis, scoring and movement rating
- `src/analyze.ts` runs one analysis end to end
- `src/main.ts`, `src/ui/` the map page
