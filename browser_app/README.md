# GCHD data assistant

A static web app at **https://unicef.github.io/GCHD/browser_app/app/**, with two tabs:

- **Basic tool** (opens first): the official numbers from the summary tables, chosen from menus. No API key and no raster analysis. See [Basic tool](#basic-tool).
- **AI tool**: users choose a country and ask questions in plain language, such as "How many children are exposed to river floods in each district?". An LLM, called with the user's own API key, turns the question into a plan. The plan runs in the user's browser on data from the [GCHD STAC catalog](https://unicef.github.io/GCHD/STAC_catalog/stac/catalog.json). There is no server.

## Basic tool

Choose a country, then:

1. **Level:**
   - ADM0 lists every hazard for the country, ranked by the number exposed.
   - ADM1 or ADM2 shows one hazard by unit.
2. **Region** (at ADM2): all districts, or the districts of one ADM1 unit. The map zooms to them.
3. **Hazard**, as listed in the summary tables for the country.
4. **Population:** children under 18 (all, girls, boys) or all ages (total, female, male).
5. **Map value:**
   - number exposed or % exposed;
   - hazard intensity (mean or max);
   - at ADM2 only, the country-scaled exposure index (0–10) and class (1–5). The ADM1 roll-up has no indices or classes.
6. **Show the hazard layer** draws the hazard pixels with unit outlines. It is for display only, from the COG overviews; the table keeps the official numbers.

What you get:

- **The view:** every change redraws the table (with CSV) and the map (PNG and GeoJSON export work as in the AI tool).
- **Starting view:** a newly loaded country opens on the country view (ADM0) for all children. Its bar chart shows the number exposed for every hazard; click a bar to map that hazard by district. A share link opens its own view instead.
- **Top 10 charts (ADM1/ADM2):** under the hazard card, four small bar charts rank the units (in the chosen province, if any) by the number exposed, % exposed, hazard mean and hazard max. Hover for details; click a bar for the unit's all-hazards profile. Units with no valid data are left out. When ten or more units tie for the highest value (e.g. many at 100% exposed, or the max of a binary hazard), the chart says so instead of drawing ten equal bars.
- **Downloads (ADM1/ADM2):** the **CSV** and **GeoJSON** buttons offer **This hazard** (the table or the mapped value) or **All hazards**: one row (or feature) per unit, joined on the unit code, with `<hazard_code>_exposed` and `<hazard_code>_pct_exposed` for every hazard, for the chosen population and province. Empty cells mean that hazard has no valid data for the unit.
- **Info panel:** shows the hazard's description, exposure rule, period, resolution and source, and its AGENTS.md usage notes.
- **Unit profile:** clicking a unit on the map shows all its hazards.
- **No-data rows:** rows with a `status` (for example 'No Data') keep their status and are grey on the map.
- **Share link:** the address bar always holds the current view, for example `#tool=basic&iso3=KEN&level=2&adm1=KEN_0001_V1&hazard=river_flood_100yr&pop=u18&sex=total&value=exposed`. Opening such a link loads the country and restores the view.

The SQL is built by the app (`web/src/basic_query.ts`) over the same per-country local tables the AI tool uses (`adm{0,1,2}_hazard`), and it goes through the same SQL guard. Share columns (`*rexp`) are percentages (0–100).

## How a request goes (AI tool)

1. **Choose a country.** The app loads that country's rows of the exposure tables into DuckDB-WASM: ADM0 is downloaded whole at start-up (0.3 MB, it also gives the country list), and ADM1/ADM2 come from per-country copies (Kenya: 0.4 MB; the largest country 4.7 MB). Boundaries come from the ADM0/1/2 PMTiles.
2. **Clarify.** The model asks short questions until the request is clear: the hazard, admin level, under-18 or all ages, sex, threshold and outputs.
3. **Explain.** The model calls `propose_plan`. A plan card lists the steps, what can and cannot be done, and the data route.
4. **Confirm.** The user clicks **Confirm**, **Edit** or **Cancel**. The tools that touch data refuse to run until the plan is confirmed, and they only accept that plan's id.
5. **Show.** The app shows the result table and a map (a choropleth, or a hazard pixel map), and offers a CSV download.
6. **Export the map.** The **PNG** button on the map redraws the current view at 4× its on-screen size (basemap tiles from a closer zoom level, polygons as vectors, hazard pixels unsmoothed; at most 6000 px on the long side) and saves it with its title, legend, a metric scale bar, OpenStreetMap attribution and a GCHD source line. The **GeoJSON** button saves the mapped units and their values, for use in a GIS (choropleths only). The GeoJSON polygons come from the boundary vector tiles (the tile pieces are dissolved into one shape per unit on export), so they are simplified; for exact boundaries, join the CSV to `adm*.parquet` on `ucode`.

## How the catalog's AGENTS.md reaches the model

- **System prompt:** it includes the "Data quality & usage notes", "Related collections" and "Additional notes" sections of `exposure/adm2_hazard/AGENTS.md`.
- **Plan check:** when the model proposes a plan, the app returns the "Data quality & usage notes" and "Additional notes" of each hazard in it with the tool result. The model sees those caveats before the user confirms.
- **On request:** the model can read any collection's full AGENTS.md with `describe_collection`.

"Additional notes" holds the hand-written notes from `STAC_catalog/config/agents/<collection id>.md`. A note added there and published with the catalog reaches the assistant without any change to the app.

## Data routes: summary tables first

| Route | Used when | Source | Numbers |
|---|---|---|---|
| **Summary** (default) | The tables can answer: any hazard in them, ADM0/1/2, default thresholds | `adm0/1/2_hazard` exposure tables (DuckDB SQL; one SELECT, checked by `sqlguard.ts`) | Official GCHD figures |
| **Raster** | Only for custom thresholds, combined hazards (any/all), hazards missing from the tables, or a pixel map | Hazard COGs and WorldPop 2025, read with geotiff.js | Computed in the browser |

The route is enforced in code as well as in the prompt. `route.ts` works out which route the request needs, and the app rejects a plan whose `data_route` does not match. It also rejects `zonal_stats` in a summary plan.

The raster route has two modes:
- **Exact mode**, when the country's full-resolution rasters total at most about 400 MB (most countries). It uses the WorldPop 100 m grid, processed tile by tile, with hazards sampled at full resolution, as in the GCHD pipeline.
  - Checked against the official ADM1 numbers for river flood: Bangladesh +0.8 % and Kenya +2.0 % in total, with per-unit differences at most 2.3 % of a unit's children.
- **Coarse mode**, when the area is too large for exact mode. It uses a coarser grid sampled from the COG overviews. It is allowed only for hazards whose native pixels are at least as coarse as that grid, so no averaged overview gets thresholded.
  - The COG overviews average the valid pixels only. Where "no hazard" is stored as nodata, as in flood depth, a coarse cell with a few flooded pixels counts as flooded over its whole area. Around São Paulo, 7.5 % of the 100 m cells are flooded, but 37 % of the ~1.6 km overview cells are, so a whole-Brazil run overstated exposure about tenfold.
  - A raster plan that would need this is rejected before the user confirms it, with the reason. The assistant then offers to compute one or a few ADM1 units instead (`units` in the plan and in `zonal_stats`).
- **Area:** exact or coarse mode is decided from the area actually computed (the bbox of the units asked for), not the whole country. São Paulo state (645 districts) runs in exact mode in about 50 s. Its river-flood numbers at the default threshold match the official ones with a median per-district difference of 0.08 % of the district's children (São Paulo city 71,593 against 69,263).

In both modes, exposed people = (exposed share computed in the browser) × (the unit's official population from the summary tables).

For heatwave, extreme heat, drought (ASI, SPI, SPEI) and malaria, the official tables were computed in Google Earth Engine on a different version of the layer than the catalog COGs. Raster-route numbers for these hazards can therefore differ from the official ones even at default thresholds: for heatwave frequency, Bangladesh came out 21 % lower. The app notes this whenever it applies.

## Privacy and hosting

- **API key:** the user's key is kept in the tab (`sessionStorage`, or `localStorage` if they tick "remember"). It is sent only to the chosen provider: `api.anthropic.com`, `api.openai.com` or `generativelanguage.googleapis.com`.
- **Hosts contacted:**
  - GitHub Pages: the app and the STAC catalog;
  - Azure blob `unidatadapmclimatechange` (`public`): the data;
  - jsDelivr: the DuckDB-WASM bundles;
  - OpenStreetMap tiles: the basemap;
  - the chosen LLM provider.
- **Hosting:** GitHub Pages only (the legacy build from `main`). Pages cannot send COOP/COEP headers, so DuckDB runs single-threaded.
- **Azure CORS:** the container allows GET and Range requests from any origin, but does not expose `Content-Range`. geotiff.js and PMTiles do not need it. DuckDB's HTTP reader does, so the app fetches files whole and hands them to DuckDB as in-memory files. For ADM1/ADM2 it fetches the per-country copies written by `STAC_catalog/pipeline/11_split_exposure.py` (`public/gchd_cog/exposure_by_country/<table>/<sha>/<ISO3>.parquet`). The `<sha>` folder comes from the table's `file:checksum` in the STAC catalog, so the copies always match the catalog's table version. If a copy is missing (for example after the tables are updated but before step 11 is run again), the app downloads the whole table instead (about 54 MB in all, once per session).
- **Map:** Leaflet with the canvas renderer, so no WebGL is needed.

## Models

- **Anthropic:** default `claude-opus-5-5`, through the official `@anthropic-ai/sdk` (`dangerouslyAllowBrowser`). It uses adaptive thinking, effort `medium`, the server-side refusal fallback, and a cached system prompt.
- **OpenAI** (Chat Completions with function tools): default `gpt-5`.
- **Gemini** (`generateContent` with function declarations): the default provider, with model `gemini-3.8-flash`, which is on Google's free tier. A model saved as `gemini-2.5-flash`, the earlier default that Google retires on 2026-12-01, is switched to the new default. Gemini sometimes ends a turn with no text and no tool call (only "thought" parts), often right after a confirmation; the app retries with a nudge, and after a confirmation the last retry requires a tool call (`functionCallingConfig` `ANY`).

The model field is editable, and each provider adapter keeps its own message history.

### A free Gemini key

The app shows these steps under the key field when Gemini is selected:

1. Open [Google AI Studio, API keys](https://aistudio.google.com/apikey) and sign in with a Google account. AI Studio creates a project; click **Create API key**.
2. **Do not set up billing** for that project. A project with no billing account stays on the free tier and cannot be charged; AI Studio shows its plan as "Free tier".

What users should know about the free tier:

- **Limits:** requests per minute and per day are limited for each project and model, and AI Studio shows the current limits. One question takes several requests.
  - On a per-minute 429, the app waits for the delay Google gives (`RetryInfo`, at most 65 s), up to 3 times, and shows the wait in the status line.
  - On a daily 429 (a `PerDay` quota id), it stops and explains that the limit resets at midnight Pacific time.
- **Data use:** on the free tier ("Unpaid Services"), Google may use prompts and responses to improve its products, and human reviewers may read them. The app sends the user's questions and the summary rows it reads, all public GCHD data. Users should not type personal or confidential information.
- **Terms:** users must be 18 or over, and free-tier use is restricted in the EEA, Switzerland and the UK. See the [Gemini API terms](https://ai.google.dev/gemini-api/terms) and [pricing](https://ai.google.dev/gemini-api/docs/pricing).

## Develop

```bash
cd browser_app
npm install
npm run dev          # http://localhost:5173 (sources in web/)
npm test             # unit tests: SQL guard, routing, rasterization, clipping, CSV, Basic tool SQL and share links
npm run build        # type-check + build into app/ (commit app/ so Pages serves it)
```

The end-to-end checks drive headless Chrome with WebGL disabled. They use real data and a mocked LLM, so they need no key:

```bash
npx vite preview --port 4173 &
node tests/e2e.mjs KEN                         # Basic tool (views, profile, hazard layer, share link), then the AI tool: summary flow + raster flow; lists the Parquet files fetched
NO_SPLIT=1 node tests/e2e.mjs BEN              # same, with the per-country tables blocked (whole-table fallback)
node tests/parity.mjs BGD river_flood_100yr    # raster route at default threshold vs the official ADM1 table
node tests/parity.mjs BRA river_flood_100yr 0.1 2 "São Paulo"   # custom threshold, districts of one state
node tests/parity.mjs BRA river_flood_100yr 0.1 2               # whole Brazil: the plan is rejected
```

## Files

| File | Role |
|---|---|
| `web/src/main.ts` | UI: tabs, settings, country, chat, plan cards, conversation loop |
| `web/src/basic.ts`, `basic_query.ts` | Basic tool: menus, table, map, info panel, unit profile; its SQL, column mapping and share-link state |
| `web/src/ui.ts` | Result table block shared by both tabs |
| `web/src/tools.ts` | Tool schemas; dispatcher with the plan / confirmation gate |
| `web/src/route.ts` | Summary-first routing rules |
| `web/src/prompt.ts` | System prompt with the catalog digest (hazards, rules, table columns) |
| `web/src/llm/` | Provider adapters (Anthropic SDK, OpenAI, Gemini) |
| `web/src/catalog.ts` | Walks the STAC catalog: collections, exposure rules, WorldPop and tile items |
| `web/src/duck.ts`, `sqlguard.ts` | DuckDB-WASM tables and the SQL guard |
| `web/src/boundaries.ts`, `geo.ts` | PMTiles → country polygons (clipped per tile, outlines without tile seams) |
| `web/src/raster/` | COG reading, analysis grid, rasterization, zonal engine (exact and coarse modes) |
| `web/src/map.ts` | Leaflet choropleths and raster overlays |
