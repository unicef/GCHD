// Leaflet map (canvas renderer, no WebGL): choropleths from the summary tables and raster overlays.
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import type { BBox } from "./geo";
import type { Grid } from "./raster/grid";
import { dropMenu, escapeHtml } from "./ui";

// sequential ramp (light yellow -> dark red), colour-blind safe
const RAMP = ["#ffffcc", "#ffeda0", "#fed976", "#feb24c", "#fd8d3c", "#fc4e2a", "#e31a1c", "#b10026"];

let map: L.Map;
const OSM = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
let dataLayer: L.Layer | null = null;
let legend: L.Control | null = null;
// Choropleth fills: each unit is pieced together from vector-tile pieces, and semi-transparent pieces leave
// faint anti-aliasing seams where they meet. So fills are drawn opaque (with a hairline in the fill colour
// to close the seams) on their own pane, and the whole pane is made translucent at once.
const FILL_OPACITY = 0.75;
let fillRenderer: L.Renderer;
// Unit outlines: a pane above the fills that ignores the mouse, so hover and click reach the fills below.
let lineRenderer: L.Renderer;

// what is on the map now, for export
interface Shown {
  title: string; br: number[]; min?: number; note?: string;
  geojson?: GeoJSON.FeatureCollection; prop?: string; outlines?: GeoJSON.FeatureCollection;   // choropleth
  raster?: { canvas: HTMLCanvasElement; bounds: L.LatLngBounds };                  // pixel map
}
let shown: Shown | null = null;
/** Extra GeoJSON download offered with the current choropleth: properties per unit code (e.g. all hazards). */
export interface GeoJSONMore { label: string; thisLabel: string; name: string; props: () => Promise<Map<string, Record<string, unknown>>> }
let geojsonMore: GeoJSONMore | null = null;
function setGeojsonMore(m: GeoJSONMore | null) {
  geojsonMore = m;
  const b = map?.getContainer().querySelector<HTMLButtonElement>('.map-export [data-x="geojson"]');
  if (b && !b.disabled) b.textContent = m ? "GeoJSON ▾" : "GeoJSON";
}
let exportName = "GCHD_map";
export function setExportName(name: string) { exportName = name.replace(/[^\w.-]+/g, "_"); }

export function initMap(el: HTMLElement): L.Map {
  map = L.map(el, { preferCanvas: true, worldCopyJump: true }).setView([10, 20], 2);
  const fills = map.createPane("fills");
  fills.style.zIndex = "401";                         // above overlays (raster images, 400)
  fills.style.opacity = String(FILL_OPACITY);
  fillRenderer = L.canvas({ padding: 0.5, pane: "fills" });
  const lines = map.createPane("lines");
  lines.style.zIndex = "402";
  lines.style.pointerEvents = "none";
  lineRenderer = L.canvas({ padding: 0.5, pane: "lines" });
  // crossOrigin: OSM tiles allow CORS, so they can be drawn into the exported PNG
  L.tileLayer(OSM, {
    maxZoom: 12, attribution: "© OpenStreetMap contributors", crossOrigin: "anonymous",
  }).addTo(map);
  const ctl = new L.Control({ position: "topright" });
  ctl.onAdd = () => {
    const d = L.DomUtil.create("div", "map-export");
    d.innerHTML = `<button data-x="png" title="Download the map as a PNG image">PNG</button>`
      + `<button data-x="geojson" title="Download the mapped units and values as GeoJSON">GeoJSON</button>`;
    L.DomEvent.disableClickPropagation(d);
    d.querySelector<HTMLButtonElement>('[data-x="png"]')!.onclick = () => exportPng();
    const gj = d.querySelector<HTMLButtonElement>('[data-x="geojson"]')!;
    gj.onclick = () => {
      const more = geojsonMore;
      if (!more || !shown?.geojson) { void exportGeoJSON(); return; }
      dropMenu(gj, [
        { label: more.thisLabel, title: "The mapped value only", run: () => exportGeoJSON() },
        { label: more.label, title: "Every hazard as columns, joined on the unit code", run: async () => exportGeoJSON(await more.props(), more.name) },
      ]);
    };
    return d;
  };
  ctl.addTo(map);
  L.control.scale({ metric: true, imperial: false, position: "bottomleft" }).addTo(map);
  return map;
}

function save(blob: Blob, filename: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

/**
 * The mapped units with their values (choropleths only), as GeoJSON. Each unit is built from pieces clipped
 * to the vector-tile grid; the pieces are dissolved here so the file has no tile seams.
 */
export async function exportGeoJSON(extra?: Map<string, Record<string, unknown>>, name = exportName) {
  if (!shown?.geojson) { alert("GeoJSON export is available for district / region maps (choropleths)."); return; }
  const btn = map.getContainer().querySelector<HTMLButtonElement>('.map-export [data-x="geojson"]');
  if (btn) { btn.disabled = true; btn.textContent = "…"; }
  try {
    const { default: pc } = await import("polygon-clipping");
    const prop = shown.prop!;
    const features = shown.geojson.features.map((f) => {
      let geometry = f.geometry;
      if (geometry.type === "MultiPolygon" && geometry.coordinates.length > 1) {
        try {
          const [first, ...rest] = geometry.coordinates as any[];
          geometry = { type: "MultiPolygon", coordinates: pc.union(first, ...rest) as GeoJSON.Position[][][] };
        } catch (e) {
          console.warn(`could not dissolve ${f.properties?.ucode}; kept its tile pieces`, e);
        }
      }
      return {
        type: "Feature",
        properties: extra
          ? { ucode: f.properties?.ucode, name: f.properties?.name, ...(extra.get(String(f.properties?.ucode)) ?? {}) }
          : { ucode: f.properties?.ucode, name: f.properties?.name, [prop]: f.properties?.[prop] ?? null },
        geometry,
      };
    });
    save(new Blob([JSON.stringify({ type: "FeatureCollection", features })], { type: "application/geo+json" }), `${name}.geojson`);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = geojsonMore ? "GeoJSON ▾" : "GeoJSON"; }
  }
}

// PNG export: the current view redrawn at EXPORT_SCALE x its on-screen size (capped at EXPORT_MAX_PX on the
// long side): basemap tiles from a higher zoom level, choropleth polygons as vectors, raster pixels unsmoothed.
const EXPORT_SCALE = 4;
const EXPORT_MAX_PX = 6000;
const EXPORT_MAX_TILES = 400;

function loadImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((res) => {
    const i = new Image();
    i.crossOrigin = "anonymous";
    i.onload = () => res(i);
    i.onerror = () => res(null);
    i.src = url;
  });
}

/** OSM tiles covering the view, drawn at the export scale (ctx is in CSS pixels of the map view). */
async function drawBasemap(ctx: CanvasRenderingContext2D, W: number, H: number, s: number) {
  const zoom = map.getZoom();
  let z = Math.min(19, Math.round(zoom + Math.log2(s)));
  let tiles: { x: number; y: number; dx: number; dy: number; f: number }[] = [];
  for (;;) {
    const f = 2 ** (z - zoom);                         // z-level pixels per view CSS pixel
    const p0 = map.project(map.containerPointToLatLng([0, 0]), z);
    const n = 2 ** z;
    tiles = [];
    for (let ty = Math.floor(p0.y / 256); ty <= Math.floor((p0.y + H * f) / 256); ty++) {
      if (ty < 0 || ty >= n) continue;
      for (let tx = Math.floor(p0.x / 256); tx <= Math.floor((p0.x + W * f) / 256); tx++)
        tiles.push({ x: ((tx % n) + n) % n, y: ty, dx: (tx * 256 - p0.x) / f, dy: (ty * 256 - p0.y) / f, f });
    }
    if (tiles.length <= EXPORT_MAX_TILES || z <= Math.round(zoom)) break;
    z--;
  }
  const url = (t: { x: number; y: number }) => OSM.replace("{z}", String(z)).replace("{x}", String(t.x)).replace("{y}", String(t.y));
  for (let i = 0; i < tiles.length; i += 8) {           // a few at a time, to be polite to the OSM tile servers
    const batch = tiles.slice(i, i + 8);
    const imgs = await Promise.all(batch.map((t) => loadImage(url(t))));
    batch.forEach((t, k) => { if (imgs[k]) ctx.drawImage(imgs[k]!, t.dx, t.dy, 256 / t.f + 0.02, 256 / t.f + 0.02); });
  }
}

function tracePolys(ctx: CanvasRenderingContext2D, g: GeoJSON.Geometry) {
  const ring = (r: number[][]) => r.forEach(([lon, lat], i) => {
    const p = map.latLngToContainerPoint([lat, lon]);
    if (i) ctx.lineTo(p.x, p.y); else ctx.moveTo(p.x, p.y);
  });
  if (g.type === "Polygon") g.coordinates.forEach((r) => { ring(r); ctx.closePath(); });
  else if (g.type === "MultiPolygon") g.coordinates.forEach((pl) => pl.forEach((r) => { ring(r); ctx.closePath(); }));
  else if (g.type === "LineString") ring(g.coordinates);
  else if (g.type === "MultiLineString") g.coordinates.forEach(ring);
}

function drawData(ctx: CanvasRenderingContext2D, s: Shown) {
  if (s.geojson && s.prop) {
    // opaque fills on a layer of their own, then the layer at FILL_OPACITY (no seams; see fillRenderer)
    const off = document.createElement("canvas");
    off.width = ctx.canvas.width; off.height = ctx.canvas.height;
    const o = off.getContext("2d")!;
    o.setTransform(ctx.getTransform());
    o.lineWidth = 0.6;
    o.lineJoin = "round";
    for (const f of s.geojson.features) {
      o.beginPath();
      tracePolys(o, f.geometry);
      o.fillStyle = o.strokeStyle = colorFor(Number(f.properties?.[s.prop]), s.br);
      o.fill("nonzero");
      o.stroke();
    }
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = FILL_OPACITY;
    ctx.drawImage(off, 0, 0);
    ctx.restore();
    ctx.strokeStyle = "#555";
    ctx.lineWidth = 0.6;
    ctx.lineJoin = "round";
    for (const f of s.outlines?.features ?? []) {
      ctx.beginPath();
      tracePolys(ctx, f.geometry);
      ctx.stroke();
    }
  }
  if (s.raster) {
    const b = s.raster.bounds;
    const a = map.latLngToContainerPoint(b.getNorthWest()), c = map.latLngToContainerPoint(b.getSouthEast());
    ctx.globalAlpha = 0.85;
    ctx.imageSmoothingEnabled = false;                   // keep the hazard pixels crisp
    ctx.drawImage(s.raster.canvas, a.x, a.y, c.x - a.x, c.y - a.y);
    ctx.imageSmoothingEnabled = true;
    ctx.globalAlpha = 1;
    ctx.strokeStyle = "#555";
    ctx.lineWidth = 0.6;
    for (const f of s.outlines?.features ?? []) {
      ctx.beginPath();
      tracePolys(ctx, f.geometry);
      ctx.stroke();
    }
  }
}

/** The current view as a high-resolution PNG: basemap, data, title, legend, attribution and source. */
export async function exportPng(withBasemap = true): Promise<void> {
  const size = map.getSize();
  const W = size.x, H = size.y;
  const s = Math.max(2, Math.min(EXPORT_SCALE, EXPORT_MAX_PX / Math.max(W, H)));
  const btn = map.getContainer().querySelector<HTMLButtonElement>('.map-export [data-x="png"]');
  if (btn) { btn.disabled = true; btn.textContent = "…"; }
  try {
    const c = document.createElement("canvas");
    c.width = Math.round(W * s); c.height = Math.round(H * s);
    const ctx = c.getContext("2d")!;
    ctx.scale(s, s);
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, W, H);
    if (withBasemap) await drawBasemap(ctx, W, H, s);
    if (shown) drawData(ctx, shown);

    if (shown) {                                         // title
      ctx.font = "bold 15px system-ui, sans-serif";
      const w = ctx.measureText(shown.title).width;
      ctx.fillStyle = "rgba(255,255,255,0.9)";
      ctx.fillRect(8, 8, w + 16, 26);
      ctx.fillStyle = "#1d2733";
      ctx.fillText(shown.title, 16, 26);
      drawLegend(ctx, shown, W, H);
    }
    drawScaleBar(ctx, H);
    const foot = `${withBasemap ? "Basemap © OpenStreetMap contributors · " : ""}Data: UNICEF Global Child Hazard Database (GCHD)`;
    ctx.font = "11px system-ui, sans-serif";
    const fw = ctx.measureText(foot).width;
    ctx.fillStyle = "rgba(255,255,255,0.85)";
    ctx.fillRect(0, H - 18, fw + 12, 18);
    ctx.fillStyle = "#333";
    ctx.fillText(foot, 6, H - 5);

    let blob: Blob | null = null;
    try { blob = await new Promise<Blob | null>((res) => c.toBlob(res, "image/png")); } catch { blob = null; }
    if (!blob) {
      // a tile without CORS taints the canvas: export again without the basemap
      if (withBasemap) return await exportPng(false);
      throw new Error("could not create the PNG");
    }
    save(blob, `${exportName}.png`);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "PNG"; }
  }
}

/**
 * Metric scale bar, bottom left above the source line. Measured along the map's vertical centre, as Leaflet's
 * own scale control does (web mercator: the scale changes with latitude, so it is exact there only).
 */
function drawScaleBar(ctx: CanvasRenderingContext2D, H: number) {
  const y = map.getSize().y / 2;
  const maxPx = 120;
  const metres = map.distance(map.containerPointToLatLng([0, y]), map.containerPointToLatLng([maxPx, y]));
  const pow = 10 ** Math.floor(Math.log10(metres));
  const nice = [5, 2, 1].map((k) => k * pow).find((v) => v <= metres) ?? pow;
  const px = (maxPx * nice) / metres;
  const label = nice >= 1000 ? `${nice / 1000} km` : `${nice} m`;
  const x = 12, yb = H - 30;
  ctx.font = "11px system-ui, sans-serif";
  const lw = ctx.measureText(label).width;
  ctx.fillStyle = "rgba(255,255,255,0.85)";
  ctx.fillRect(x - 8, yb - 21, px + lw / 2 + 14, 28);
  // two-tone bar: halves in black and white
  ctx.fillStyle = "#1d2733";
  ctx.fillRect(x, yb - 4, px / 2, 5);
  ctx.fillStyle = "#fff";
  ctx.fillRect(x + px / 2, yb - 4, px / 2, 5);
  ctx.strokeStyle = "#1d2733";
  ctx.lineWidth = 1;
  ctx.strokeRect(x, yb - 4, px, 5);
  ctx.font = "11px system-ui, sans-serif";
  ctx.fillStyle = "#1d2733";
  ctx.fillText("0", x - 3, yb - 8);
  ctx.fillText(label, x + px - ctx.measureText(label).width / 2, yb - 8);
}

/** Legend title lines: a trailing "(units)" or "(group)" goes on its own line, so the legend stays narrow. */
export function titleLines(title: string): string[] {
  const m = title.match(/^(.*\S)\s+(\([^()]*\))$/);
  return m ? [m[1], m[2]] : [title];
}

function drawLegend(ctx: CanvasRenderingContext2D, s: Shown, W: number, H: number) {
  const labels = legendLabels(s.br, s.min);
  const rows = labels.length + 1;
  const lh = 17, pad = 8, bw = 190;
  const tl = titleLines(s.title), th = (tl.length - 1) * 15;
  const bh = pad * 2 + 20 + th + rows * lh + (s.note ? 16 : 0);
  const x = W - bw - 10, y = H - bh - 26;
  ctx.fillStyle = "rgba(255,255,255,0.92)";
  ctx.fillRect(x, y, bw, bh);
  ctx.strokeStyle = "#bbb";
  ctx.strokeRect(x, y, bw, bh);
  ctx.fillStyle = "#1d2733";
  ctx.font = "bold 12px system-ui, sans-serif";
  tl.forEach((t, i) => ctx.fillText(t.length > 28 ? t.slice(0, 27) + "…" : t, x + pad, y + pad + 12 + i * 15));
  ctx.font = "12px system-ui, sans-serif";
  [...labels.map((l, i) => ({ l, c: classColor(i, s.br) })), { l: "no data", c: "#cccccc" }].forEach((r, i) => {
    const yy = y + pad + 22 + th + i * lh;
    ctx.fillStyle = r.c;
    ctx.fillRect(x + pad, yy, 16, 11);
    ctx.strokeStyle = "#999";
    ctx.strokeRect(x + pad, yy, 16, 11);
    ctx.fillStyle = "#1d2733";
    ctx.fillText(r.l, x + pad + 24, yy + 10);
  });
  if (s.note) {
    ctx.font = "10px system-ui, sans-serif";
    ctx.fillStyle = "#555";
    ctx.fillText(s.note.length > 34 ? s.note.slice(0, 33) + "…" : s.note, x + pad, y + bh - pad);
  }
}

export function fitBBox(b: BBox) {
  map.fitBounds([[b[1], b[0]], [b[3], b[2]]], { padding: [10, 10] });
}

function clear() {
  if (dataLayer) map.removeLayer(dataLayer);
  if (legend) map.removeControl(legend);
  dataLayer = legend = null;
  shown = null;
  setGeojsonMore(null);
}

/** Class breaks: quantiles of the finite values (unique, ascending), at most RAMP.length classes.
 *  When many values equal the minimum (e.g. units with 0 exposed), the minimum gets its own class
 *  and the other classes are quantiles of the values above it, so they do not collapse into one. */
export function breaks(values: number[], n = RAMP.length): number[] {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!v.length) return [];
  const q = (a: number[], k: number) => {
    const out: number[] = [];
    for (let i = 1; i < k; i++) out.push(a[Math.min(a.length - 1, Math.floor((i / k) * a.length))]);
    return out;
  };
  const lo = v[0], above = v.filter((x) => x > lo);
  if (above.length && v.length - above.length >= v.length / n) return [...new Set([lo, ...q(above, n - 1)])];
  return [...new Set(q(v, n))];
}

const classColor = (i: number, br: number[]) => RAMP[Math.round((i / Math.max(1, br.length)) * (RAMP.length - 1))];

function colorFor(x: number, br: number[]): string {
  if (!Number.isFinite(x)) return "#cccccc";
  let i = 0;
  while (i < br.length && x > br[i]) i++;
  return classColor(i, br);
}

const fmt = (x: number) => Math.abs(x) >= 1000 ? Math.round(x).toLocaleString() : Number(x.toPrecision(3)).toString();

/** Legend labels; `min` is the smallest value shown, so a class holding only the minimum reads "0", not "≤ 0". */
export function legendLabels(br: number[], min?: number): string[] {
  if (!br.length) return Number.isFinite(min) ? [fmt(min!)] : [];
  return [-Infinity, ...br].map((lo, i) => {
    const hi = br[i];
    if (i === 0) return min === hi ? fmt(hi) : `≤ ${fmt(hi)}`;
    return hi === undefined ? `> ${fmt(lo)}` : `${fmt(lo)} – ${fmt(hi)}`;
  });
}

function addLegend(title: string, br: number[], extra?: string, min?: number) {
  legend = new L.Control({ position: "bottomright" });
  legend.onAdd = () => {
    const d = L.DomUtil.create("div", "legend");
    const rows = [`<b>${titleLines(title).map(escapeHtml).join("<br>")}</b>`];
    legendLabels(br, min).forEach((label, i) => rows.push(`<i style="background:${classColor(i, br)}"></i>${label}`));
    rows.push(`<i style="background:#cccccc"></i>no data`);
    if (extra) rows.push(`<small>${extra}</small>`);
    d.innerHTML = rows.join("<br>");
    return d;
  };
  legend.addTo(map);
}

/** Choropleth of one numeric property of the features. */
export function showChoropleth(fc: GeoJSON.FeatureCollection, prop: string, title: string, outlines: GeoJSON.FeatureCollection, note?: string,
                               onClick?: (ucode: string) => void, more?: GeoJSONMore) {
  clear();
  const vals = fc.features.map((f) => Number(f.properties?.[prop]));
  const br = breaks(vals);
  const min = Math.min(...vals.filter(Number.isFinite));
  const fills = L.geoJSON(fc, {
    renderer: fillRenderer,
    pane: "fills",
    style: (f) => {
      const c = colorFor(Number(f?.properties?.[prop]), br);
      return { stroke: true, color: c, weight: 0.6, opacity: 1, fillOpacity: 1, fillColor: c, fillRule: "nonzero" };
    },
    onEachFeature: (f, layer) => {
      const v = Number(f.properties?.[prop]);
      layer.bindTooltip(`${f.properties?.name ?? f.properties?.ucode}<br>${title}: ${Number.isFinite(v) ? fmt(v) : "no data"}`
        + (onClick ? "<br><small>Click for all hazards</small>" : ""), { sticky: true });
      if (onClick) layer.on("click", () => onClick(String(f.properties?.ucode)));
    },
  } as L.GeoJSONOptions);
  const lines = L.geoJSON(outlines, { renderer: lineRenderer, pane: "lines", interactive: false, style: () => ({ color: "#555", weight: 0.6 }) } as L.GeoJSONOptions);
  dataLayer = L.layerGroup([fills, lines]).addTo(map);
  addLegend(title, br, note, min);
  shown = { title, br, min, note, geojson: fc, prop, outlines };
  setGeojsonMore(more ?? null);
}

/** Outline only (country chosen, nothing computed yet). */
export function showOutline(fc: GeoJSON.FeatureCollection, outlines: GeoJSON.FeatureCollection) {
  clear();
  const fills = L.geoJSON(fc, {
    renderer: fillRenderer,
    pane: "fills",
    style: () => ({ stroke: false, fillColor: "#1cabe2", fillOpacity: 0.1 }),
    onEachFeature: (f, layer) => layer.bindTooltip(String(f.properties?.name ?? ""), { sticky: true }),
  } as L.GeoJSONOptions);
  const lines = L.geoJSON(outlines, { renderer: lineRenderer, pane: "lines", interactive: false, style: () => ({ color: "#1cabe2", weight: 1 }) } as L.GeoJSONOptions);
  dataLayer = L.layerGroup([fills, lines]).addTo(map);
}

const mercY = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (Math.max(Math.min(lat, 85), -85) * Math.PI) / 360));

/** Raster overlay of a grid (re-projected row by row to web mercator so it lines up on the basemap). */
export function showRaster(g: Grid, values: Float32Array, title: string, mask?: Uint8Array, note?: string,
                           outlines?: GeoJSON.FeatureCollection) {
  clear();
  const finite: number[] = [];
  for (let i = 0; i < values.length; i += Math.max(1, Math.floor(values.length / 20000)))
    if (Number.isFinite(values[i]) && (!mask || mask[i])) finite.push(values[i]);
  const br = breaks(finite);
  const H = Math.min(2048, Math.max(g.height, 256));
  const canvas = document.createElement("canvas");
  canvas.width = g.width; canvas.height = H;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(g.width, H);
  const top = g.y0, bottom = g.y0 - g.height * g.dx;
  const m0 = mercY(top), m1 = mercY(bottom);
  const hex = (c: string) => [1, 3, 5].map((k) => parseInt(c.slice(k, k + 2), 16));
  const lut = RAMP.map(hex);
  for (let y = 0; y < H; y++) {
    const m = m0 + ((y + 0.5) / H) * (m1 - m0);
    const lat = (Math.atan(Math.sinh(m)) * 180) / Math.PI;
    const row = Math.min(g.height - 1, Math.max(0, Math.floor((top - lat) / g.dx)));
    for (let x = 0; x < g.width; x++) {
      const i = row * g.width + x, o = (y * g.width + x) * 4;
      const v = values[i];
      if (!Number.isFinite(v) || (mask && !mask[i])) { img.data[o + 3] = 0; continue; }
      let k = 0;
      while (k < br.length && v > br[k]) k++;
      const [r, gg, b] = lut[RAMP.indexOf(classColor(k, br))];
      img.data[o] = r; img.data[o + 1] = gg; img.data[o + 2] = b; img.data[o + 3] = 200;
    }
  }
  ctx.putImageData(img, 0, 0);
  const bounds: L.LatLngBoundsExpression = [[bottom, g.x0], [top, g.x0 + g.width * g.dx]];
  const layers: L.Layer[] = [L.imageOverlay(canvas.toDataURL(), bounds, { opacity: 0.85 })];
  if (outlines) layers.push(L.geoJSON(outlines, { renderer: lineRenderer, pane: "lines", interactive: false, style: () => ({ color: "#555", weight: 0.6 }) } as L.GeoJSONOptions));
  dataLayer = L.layerGroup(layers).addTo(map);
  const min = finite.reduce((a, b) => Math.min(a, b), Infinity);
  addLegend(title, br, note, min);
  shown = { title, br, min, note, raster: { canvas, bounds: L.latLngBounds(bounds) }, outlines };
}
