import "leaflet/dist/leaflet.css";
import "./style.css";
import L from "leaflet";
import { analyze, MAX_AREA_KM2, type Analysis } from "./analyze";
import { bboxAreaKm2, type BBox } from "./model/grid";
import { compass, type Sit } from "./model/score";
import { localIso, sunTimes } from "./model/movement";
import { RAMPS, rampCss, renderLayer } from "./ui/heatmap";
import { parseCoords, searchPlaces, type Place } from "./data/geocode";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// ---------- Map ----------
const map = L.map("map", { zoomControl: true, preferCanvas: true }).setView([40.0, -89.2], 7);

const satellite = L.tileLayer(
  "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
  { maxZoom: 19, attribution: "Imagery © Esri, Maxar, Earthstar Geographics" },
);
const labels = L.tileLayer(
  "https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}",
  { maxZoom: 19, opacity: 0.8 },
);
const topo = L.tileLayer("https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/{z}/{y}/{x}", {
  maxZoom: 16,
  attribution: "USGS The National Map",
});
const streets = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 19,
  attribution: "© OpenStreetMap contributors",
});
const satWithLabels = L.layerGroup([satellite, labels]).addTo(map);
L.control.layers({ Satellite: satWithLabels, Topo: topo, Streets: streets }, undefined, { position: "topright" }).addTo(map);
L.control.scale({ imperial: true, metric: false }).addTo(map);

// ---------- State ----------
let box: BBox | null = null;
let boxRect: L.Rectangle | null = null;
let handles: L.Marker[] = [];
let overlay: L.ImageOverlay | null = null;
let spotLayer = L.layerGroup().addTo(map);
let last: Analysis | null = null;
let running: AbortController | null = null;

// ---------- Box drawing ----------
const drawBtn = $<HTMLButtonElement>("draw-btn");
const mapEl = $("map");
let drawing = false;

function setDrawing(on: boolean) {
  drawing = on;
  mapEl.classList.toggle("drawing", on);
  drawBtn.textContent = on ? "Cancel" : box ? "Redraw box" : "Draw box";
  if (on) {
    map.dragging.disable();
    $("area-hint").innerHTML = "Drag across the map to draw your box.";
    collapsePanelOnMobile();
  } else {
    map.dragging.enable();
  }
}

drawBtn.addEventListener("click", () => setDrawing(!drawing));

let dragStart: L.LatLng | null = null;
mapEl.addEventListener("pointerdown", (e) => {
  if (!drawing || (e.target as HTMLElement).closest(".leaflet-control")) return;
  e.preventDefault();
  mapEl.setPointerCapture(e.pointerId);
  dragStart = map.mouseEventToLatLng(e);
  setBox(L.latLngBounds(dragStart, dragStart), false);
});
mapEl.addEventListener("pointermove", (e) => {
  if (!drawing || !dragStart) return;
  setBox(L.latLngBounds(dragStart, map.mouseEventToLatLng(e)), false);
});
mapEl.addEventListener("pointerup", (e) => {
  if (!drawing || !dragStart) return;
  const end = map.mouseEventToLatLng(e);
  const b = L.latLngBounds(dragStart, end);
  dragStart = null;
  const px = map.latLngToContainerPoint(b.getNorthWest()).distanceTo(map.latLngToContainerPoint(b.getSouthEast()));
  setDrawing(false);
  if (px < 12) {
    clearBox();
    return;
  }
  setBox(b, true);
  expandPanel();
});

function setBox(b: L.LatLngBounds, final: boolean) {
  if (final && placeOutline) {
    placeOutline.remove();
    placeOutline = null;
    placeList.hidden = true;
  }
  box = { south: b.getSouth(), west: b.getWest(), north: b.getNorth(), east: b.getEast() };
  if (!boxRect) boxRect = L.rectangle(b, { color: "#ffd23f", weight: 2, fillOpacity: 0.05, interactive: false }).addTo(map);
  else boxRect.setBounds(b);
  if (final) {
    placeHandles();
    onBoxChanged();
  }
}

function placeHandles() {
  handles.forEach((h) => h.remove());
  handles = [];
  if (!box) return;
  const icon = L.divIcon({ className: "corner-handle", iconSize: [22, 22] });
  const corners: [number, number][] = [
    [box.north, box.west],
    [box.south, box.east],
  ];
  corners.forEach((c, k) => {
    const m = L.marker(c, { draggable: true, icon, keyboard: true, title: "Drag to resize" }).addTo(map);
    m.on("drag", () => {
      const other = handles[1 - k].getLatLng();
      setBox(L.latLngBounds(m.getLatLng(), other), false);
    });
    m.on("dragend", () => onBoxChanged());
    handles.push(m);
  });
}

function clearBox() {
  box = null;
  boxRect?.remove();
  boxRect = null;
  handles.forEach((h) => h.remove());
  handles = [];
  clearResults();
  onBoxChanged();
}
$("clear-btn").addEventListener("click", clearBox);

function onBoxChanged() {
  const info = $("area-info");
  const analyzeBtn = $<HTMLButtonElement>("analyze-btn");
  $("clear-btn").hidden = !box;
  drawBtn.textContent = box ? "Redraw box" : "Draw box";
  if (!box) {
    info.hidden = true;
    analyzeBtn.disabled = true;
    $("area-hint").innerHTML = "Search for your public land, or zoom to it. Then tap <b>Draw box</b> and drag across the area you want to hunt.";
    history.replaceState(null, "", location.pathname + location.search);
    return;
  }
  const km2 = bboxAreaKm2(box);
  const acres = km2 * 247.105;
  const tooBig = km2 > MAX_AREA_KM2;
  info.hidden = false;
  info.classList.toggle("error", tooBig);
  info.textContent = tooBig
    ? `${Math.round(acres).toLocaleString()} acres is too big. Keep it under ${Math.round(MAX_AREA_KM2 * 247.105).toLocaleString()} acres.`
    : `${Math.round(acres).toLocaleString()} acres selected. Drag the yellow corners to adjust.`;
  analyzeBtn.disabled = tooBig;
  $("area-hint").textContent = "Box set. Pick your sit below.";
  history.replaceState(null, "", `#box=${[box.south, box.west, box.north, box.east].map((v) => v.toFixed(5)).join(",")}`);
}

// ---------- Search / locate ----------
const placeList = $<HTMLUListElement>("place-results");
let places: Place[] = [];
let searching: AbortController | null = null;
let placeOutline: L.Rectangle | null = null;

$("goto-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = $<HTMLInputElement>("goto-input");
  const text = input.value.trim();
  if (!text) return;
  input.blur(); // closes the phone keyboard
  const coords = parseCoords(text);
  if (coords) {
    placeList.hidden = true;
    map.setView(coords, 15);
    return;
  }
  searching?.abort();
  searching = new AbortController();
  placeList.hidden = false;
  placeList.innerHTML = `<li class="muted">Searching…</li>`;
  try {
    // Bias results toward what's on screen, or central Illinois at the start.
    const c = map.getZoom() >= 9 ? map.getCenter() : L.latLng(40.0, -89.2);
    places = await searchPlaces(text, [c.lat, c.lng], searching.signal);
    placeList.innerHTML = places.length
      ? places
          .map((p, k) => `<li><button type="button" data-k="${k}"><b>${esc(p.name)}</b><small>${esc(p.detail)}</small></button></li>`)
          .join("")
      : `<li class="muted">No places found. Try adding the county or "IL".</li>`;
  } catch (err) {
    if (!searching.signal.aborted) placeList.innerHTML = `<li class="muted error">Search failed: ${esc(String((err as Error).message ?? err))}</li>`;
  }
});

placeList.addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("button[data-k]");
  if (btn) goToPlace(places[Number(btn.dataset.k)]);
  if ((e.target as HTMLElement).id === "use-place-box" && placeOutline) {
    const b = placeOutline.getBounds();
    placeOutline.remove();
    placeOutline = null;
    placeList.hidden = true;
    setBox(b, true);
  }
});

function goToPlace(p: Place) {
  placeOutline?.remove();
  placeOutline = null;
  if (!p.bbox) {
    placeList.hidden = true;
    map.setView([p.lat, p.lon], 15);
    return;
  }
  const b = L.latLngBounds([p.bbox.south, p.bbox.west], [p.bbox.north, p.bbox.east]);
  const sheet = isMobile() ? panel.getBoundingClientRect().height : 0;
  map.fitBounds(b, { paddingTopLeft: [20, 20], paddingBottomRight: [20, 20 + sheet], maxZoom: 16 });
  const km2 = bboxAreaKm2(p.bbox);
  if (km2 <= MAX_AREA_KM2) {
    placeOutline = L.rectangle(b, { color: "#ffd23f", weight: 2, dashArray: "6 6", fill: false, interactive: false }).addTo(map);
    placeList.innerHTML = `<li class="place-pick"><b>${esc(p.name)}</b>
      <small>${Math.round(km2 * 247.105).toLocaleString()} acres. Use the whole area, or draw a smaller box inside it.</small>
      <button type="button" id="use-place-box" class="primary">Use this whole area</button></li>`;
  } else {
    placeList.innerHTML = `<li class="place-pick"><b>${esc(p.name)}</b>
      <small>Too big to score at once (${Math.round(km2 * 247.105).toLocaleString()} acres). Draw a box over the part you want to hunt.</small></li>`;
  }
}

$("locate-btn").addEventListener("click", () => {
  if (!navigator.geolocation) return setStatus("Location isn't available in this browser.", true);
  navigator.geolocation.getCurrentPosition(
    (p) => map.setView([p.coords.latitude, p.coords.longitude], 15),
    () => setStatus("Couldn't get your location.", true),
    { enableHighAccuracy: true, timeout: 10_000 },
  );
});

// ---------- Sit controls ----------
const dateInput = $<HTMLInputElement>("date-input");
const windSelect = $<HTMLSelectElement>("wind-select");
windSelect.addEventListener("change", () => ($("mph-field").hidden = windSelect.value === "forecast"));

/** Next sit from now: this morning, this evening or tomorrow morning. */
function defaultSit(): { date: string; sit: Sit } {
  const now = new Date();
  const offset = -now.getTimezoneOffset() * 60;
  const today = localIso(now, offset).slice(0, 10);
  const c = map.getCenter();
  const sun = sunTimes(today, c.lat, c.lng);
  if (now.getTime() < sun.sunrise.getTime() + 60 * 60_000) return { date: today, sit: "morning" };
  if (now.getTime() < sun.sunset.getTime() - 90 * 60_000) return { date: today, sit: "evening" };
  return { date: localIso(new Date(now.getTime() + 86_400_000), offset).slice(0, 10), sit: "morning" };
}
const ds = defaultSit();
dateInput.value = ds.date;
(document.querySelector(`input[name=sit][value=${ds.sit}]`) as HTMLInputElement).checked = true;

// ---------- Analyze ----------
function setStatus(msg: string, error = false) {
  const s = $("status");
  s.textContent = msg;
  s.classList.toggle("error", error);
}

$("analyze-btn").addEventListener("click", async () => {
  if (!box) return;
  running?.abort();
  running = new AbortController();
  const btn = $<HTMLButtonElement>("analyze-btn");
  btn.disabled = true;
  btn.textContent = "Working…";
  const sit = (document.querySelector("input[name=sit]:checked") as HTMLInputElement).value as Sit;
  const windOverride =
    windSelect.value === "forecast"
      ? undefined
      : { fromDeg: Number(windSelect.value), mph: Number($<HTMLInputElement>("mph-input").value) || 0 };
  try {
    last = await analyze({ box, date: dateInput.value, sit, windOverride, onProgress: (m) => setStatus(m), signal: running.signal });
    setStatus("");
    showResults(last, sit);
  } catch (e) {
    if (!running.signal.aborted) setStatus(e instanceof Error ? e.message : String(e), true);
  } finally {
    btn.disabled = false;
    btn.textContent = "Find my best spots";
  }
});

function clearResults() {
  overlay?.remove();
  overlay = null;
  spotLayer.clearLayers();
  $("results").hidden = true;
  last = null;
}

/** Clock time at the hunt area (uses the forecast's UTC offset when there is one). */
let areaOffsetSec: number | null = null;
const fmtTime = (d: Date) => {
  if (areaOffsetSec == null) return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const [h, m] = localIso(d, areaOffsetSec).slice(11, 16).split(":").map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};

function showResults(a: Analysis, sit: Sit) {
  $("results").hidden = false;
  areaOffsetSec = a.forecast?.utcOffsetSeconds ?? null;
  const { wind, sun } = a;
  const arrowRot = (wind.fromDeg + 180) % 360;
  $("conditions").innerHTML = `
    <div class="cond">
      <div class="wind"><span class="arrow" style="transform: rotate(${arrowRot}deg)" aria-hidden="true">↑</span>
        <div><b>${compass(wind.fromDeg)} wind, ${Math.round(wind.mph)} mph</b>
        <small>${wind.source === "forecast" ? `forecast for your ${sit} sit` : "set by you"}</small></div></div>
      ${a.tempF != null ? `<div><b>${Math.round(a.tempF)}°F</b><small>during the sit</small></div>` : ""}
      <div><b>${fmtTime(sit === "morning" ? sun.legalStart : sun.sunset)}</b>
        <small>${sit === "morning" ? `legal light (sunrise ${fmtTime(sun.sunrise)})` : `sunset (legal until ${fmtTime(sun.legalEnd)})`}</small></div>
    </div>`;

  renderMovement(a);
  renderSpots(a);
  const notes = [...a.warnings, ...a.result.notes];
  if (a.landCoverYear) notes.push(`Woods, brush and fields come from ${a.landCoverYear} satellite land cover (10 m), plus OpenStreetMap.`);
  $("notes").innerHTML = notes.map((n) => `<p class="note">${esc(n)}</p>`).join("");
  drawLayer();
  if (boxRect) {
    // Keep the box clear of the bottom sheet on phones.
    const sheet = isMobile() ? panel.getBoundingClientRect().height : 0;
    map.fitBounds(boxRect.getBounds(), { paddingTopLeft: [20, 20], paddingBottomRight: [20, 20 + sheet] });
  }
}

function renderMovement(a: Analysis) {
  const el = $("movement");
  if (!a.hours.length) {
    el.innerHTML = "";
    return;
  }
  const legal = (t: string) => {
    const h = Number(t.slice(11, 13));
    const off = a.forecast!.utcOffsetSeconds;
    const s = Number(localIso(a.sun.legalStart, off).slice(11, 13));
    const e = Number(localIso(a.sun.legalEnd, off).slice(11, 13));
    return h >= s && h <= e;
  };
  const best = a.hours.reduce((b, h) => (h.rating > b.rating ? h : b), a.hours[0]);
  const label = (h: number) => (h === 0 ? "12a" : h < 12 ? `${h}a` : h === 12 ? "12p" : `${h - 12}p`);
  el.innerHTML = `
    <h3>Deer movement by hour <small>best around ${label(best.hour)}</small></h3>
    <div class="bars" role="table" aria-label="Deer movement rating by hour, 0 to 10">
      ${a.hours
        .map(
          (h) => `<div class="bar ${legal(h.time) ? "" : "dark"}" role="row" tabindex="0"
            title="${label(h.hour)}: ${h.rating}/10 · ${Math.round(h.weather.tempF)}°F · ${compass(h.weather.windFromDeg)} ${Math.round(h.weather.windMph)} mph">
            <span class="fill" role="cell" style="height:${Math.max(3, h.rating * 10)}%"></span>
            <span class="lbl" role="cell">${label(h.hour)}</span></div>`,
        )
        .join("")}
    </div>
    <p class="fine">0-10 rating from daylight, temperature change, pressure, wind and rain. Faded bars are outside legal shooting light.</p>`;
}

function renderSpots(a: Analysis) {
  spotLayer.clearLayers();
  const list = $("spots");
  if (!a.result.spots.length) {
    list.innerHTML = `<li class="empty">No good ground spots found in this box. Try a bigger box or one with more woods and fields.</li>`;
    return;
  }
  list.innerHTML = a.result.spots
    .map((s, k) => {
      const coords = `${s.lat.toFixed(5)}, ${s.lon.toFixed(5)}`;
      const names = a.areaNames[k]?.length ? `<div class="place">${esc(a.areaNames[k].join(" · "))}</div>` : "";
      return `<li class="spot" data-k="${k}">
        <div class="spot-head"><span class="badge">${s.rank}</span>
          <div><b>Score ${s.score}</b>${names}</div></div>
        <div class="coords"><code>${coords}</code>
          <button type="button" class="copy" data-coords="${coords}">Copy</button>
          <a href="https://www.google.com/maps/search/?api=1&query=${s.lat.toFixed(6)},${s.lon.toFixed(6)}" target="_blank" rel="noopener">Google Maps</a></div>
        <ul class="reasons">${s.reasons.slice(0, 6).map((r) => `<li>${esc(r)}</li>`).join("")}</ul>
        <dl>
          ${s.deerFrom ? `<dt>Face</dt><dd>${s.deerFrom}, where deer should come from</dd>` : ""}
          ${s.walkIn ? `<dt>Access</dt><dd>${esc(s.walkIn)}</dd>` : ""}
          <dt>Good winds</dt><dd>${s.goodWinds.length ? s.goodWinds.join(", ") : "none clean, hunt it with care"}</dd>
        </dl></li>`;
    })
    .join("");

  a.result.spots.forEach((s, k) => {
    const icon = L.divIcon({ className: "spot-marker", html: `<span>${s.rank}</span>`, iconSize: [30, 30] });
    L.marker([s.lat, s.lon], { icon, title: `Spot ${s.rank}` })
      .bindPopup(`<b>Spot ${s.rank}</b> · score ${s.score}<br>${s.lat.toFixed(5)}, ${s.lon.toFixed(5)}<br>${esc(s.reasons[0] ?? "")}`)
      .on("click", () => highlightSpot(k))
      .addTo(spotLayer);
  });
}

$("spots").addEventListener("click", async (e) => {
  const t = e.target as HTMLElement;
  if (t.classList.contains("copy")) {
    try {
      await navigator.clipboard.writeText(t.dataset.coords!);
      t.textContent = "Copied";
      setTimeout(() => (t.textContent = "Copy"), 1500);
    } catch {
      t.textContent = "Select and copy";
    }
    return;
  }
  if (t.closest("a")) return;
  const li = t.closest<HTMLElement>(".spot");
  if (li && last) {
    const s = last.result.spots[Number(li.dataset.k)];
    map.setView([s.lat, s.lon], Math.max(map.getZoom(), 16));
    highlightSpot(Number(li.dataset.k));
    collapsePanelOnMobile();
  }
});

function highlightSpot(k: number) {
  document.querySelectorAll(".spot").forEach((el, j) => el.classList.toggle("active", j === k));
}

// ---------- Layers ----------
const LAYER_INFO: Record<string, { ramp: keyof typeof RAMPS; low: string; high: string; floor: number }> = {
  stand: { ramp: "orange", low: "Fair", high: "Best", floor: 0.2 },
  cover: { ramp: "blue", low: "Thin cover", high: "Woods / thick brush", floor: 0.2 },
  bedding: { ramp: "blue", low: "Some cover", high: "Likely bedding", floor: 0.15 },
  food: { ramp: "blue", low: "Some food", high: "Best food", floor: 0.1 },
  travel: { ramp: "blue", low: "Some travel", high: "Heavy travel", floor: 0.15 },
  pressure: { ramp: "blue", low: "Some pressure", high: "Heavy pressure", floor: 0.15 },
};

function drawLayer() {
  overlay?.remove();
  overlay = null;
  const which = (document.querySelector("input[name=layer]:checked") as HTMLInputElement).value;
  const legend = $("legend");
  if (!last || which === "none") {
    legend.innerHTML = "";
    return;
  }
  const info = LAYER_INFO[which];
  const { grid, result } = last;
  const values = result.layers[which as "stand" | "cover" | "bedding" | "food" | "travel" | "pressure"];
  const url = renderLayer(grid, values, RAMPS[info.ramp], {
    floor: info.floor,
    mask: which === "stand" ? (i) => result.layers.inBox[i] === 1 : undefined,
  });
  const b = grid.bbox;
  overlay = L.imageOverlay(url, [[b.south, b.west], [b.north, b.east]], {
    opacity: Number($<HTMLInputElement>("opacity-input").value),
    className: "heat",
  }).addTo(map);
  boxRect?.bringToFront();
  legend.innerHTML = `<div class="legend"><span>${info.low}</span><span class="ramp" style="background:${rampCss(RAMPS[info.ramp])}"></span><span>${info.high}</span></div>`;
}
$("layer-picker").addEventListener("change", drawLayer);
$("opacity-input").addEventListener("input", (e) => overlay?.setOpacity(Number((e.target as HTMLInputElement).value)));

// ---------- Panel (bottom sheet on phones) ----------
const panel = $("panel");
const toggle = $("panel-toggle");
const isMobile = () => window.matchMedia("(max-width: 720px)").matches;
function collapsePanelOnMobile() {
  if (isMobile()) {
    panel.classList.add("collapsed");
    toggle.setAttribute("aria-expanded", "false");
  }
}
function expandPanel() {
  panel.classList.remove("collapsed");
  toggle.setAttribute("aria-expanded", "true");
}
toggle.addEventListener("click", () => (panel.classList.contains("collapsed") ? expandPanel() : collapsePanelOnMobile()));
panel.addEventListener("transitionend", () => map.invalidateSize());

// ---------- Restore a box from the link ----------
const m = location.hash.match(/box=([-\d.]+),([-\d.]+),([-\d.]+),([-\d.]+)/);
if (m) {
  const [s, w, n, e] = m.slice(1).map(Number);
  const b = L.latLngBounds([s, w], [n, e]);
  setBox(b, true);
  map.fitBounds(b, { padding: [20, 20] });
}
