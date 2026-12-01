# Mini-Courier Planner — Code & Architecture Report

**Course:** Design & Analysis of Algorithms (ETCCDA302) — Capstone
**Project:** Mini-Courier Planner
**Contents of this report:** what every file does, how the algorithms work, how the backend
serves them, how the GUI renders them, and how one click travels through the whole system.

---

## 1. What the project does

A courier van starts at a depot (node `0`) with a weight limit. There are more parcels than it
can carry. The program answers four questions in one run:

1. **Which parcels matter most?** → merge-sort them by deadline, then priority.
2. **Which parcels go in this van?** → 0/1 knapsack DP maximises a score under the weight limit.
3. **How far is everything?** → Dijkstra shortest paths on the road network.
4. **In what order do we drive?** → nearest-neighbour tour over the chosen destinations, back to the depot.

It can be used two ways: from the command line (`courier_planner.py`) or through a browser GUI
(`server.py` + `web/`), which is a thin presentation layer over the same unmodified algorithms.

```
parcels.csv ──► Merge Sort ──► Knapsack DP ──► chosen parcels ──► destination nodes
               (deadline,      (max score,                            │
                priority)       weight ≤ W)                           ▼
graph.csv ────────────────────────────────────► Dijkstra per stop (distances + paths)
                                                                      │
                                                                      ▼
                                            Nearest-Neighbour tour: depot → … → depot
```

---

## 2. Repository map

```
courier/
├── courier_planner.py     231 lines  all four algorithms + the integrated planner (CLI)
├── benchmark.py           265 lines  correctness tests, scaling experiments, charts
├── server.py              375 lines  GUI backend: static server + JSON API
├── web/
│   ├── index.html         143 lines  GUI markup (toolbar, cards, map, timeline, tables)
│   ├── styles.css         551 lines  flat dark theme, tokens, responsive grid
│   └── app.js             412 lines  GUI logic: fetch, render, interactions
├── data/
│   ├── parcels_small.csv   10 parcels
│   ├── graph_small.csv     10 junctions, 15 roads
│   ├── parcels_large.csv   1000 parcels
│   └── graph_large.csv     500 junctions, 1496 road rows
├── outputs/               benchmark text report + 3 PNG charts + sample run log
├── README.md              assignment report: design, phases, results, viva notes
└── CODE_REPORT.md         this document
```

**Which file does what**

| File | Responsibility | Used by |
|---|---|---|
| `courier_planner.py` | The only place algorithms exist. Pure functions + one orchestrator (`plan_trip`). Also the CLI entry point. | `server.py`, `benchmark.py`, CLI |
| `benchmark.py` | Proves correctness against brute force / Floyd–Warshall, measures runtime, generates the large data set and charts. | run manually |
| `server.py` | HTTP server. Loads CSVs once, calls the planner, converts results to JSON, serves `web/`. | browser, `curl` |
| `web/index.html` | Structure only: header, controls, KPI cards, map `<svg>`, itinerary list, two tables, method notes. | browser |
| `web/styles.css` | All visual design: colour tokens, panels, grid, SVG styling, responsive rules. | browser |
| `web/app.js` | Everything interactive: read controls, `POST /api/plan`, draw SVG map, fill tables, handle errors. | browser |
| `data/*.csv` | Inputs. Editable by hand; `benchmark.py` regenerates the large pair (seeded RNG). | planner |
| `outputs/*` | Generated evidence: `benchmark_results.txt`, `chart1-3*.png`, `sample_run_output.txt`. | README/report |

Dependency direction is one-way: `web → server.py → courier_planner.py → data/`.
The algorithms never know a web server exists, which is why `benchmark.py` and the GUI always
produce identical numbers.

---

## 3. Data formats

### 3.1 Parcels — `data/parcels_*.csv`

```csv
id,weight,priority,deadline,dest
P1,5,8,4,3
P2,8,6,2,5
```

| Column | Type | Meaning |
|---|---|---|
| `id` | string | unique parcel id (`P1`, `P42`) |
| `weight` | int, kg | knapsack cost |
| `priority` | int 1–10 | business importance |
| `deadline` | int, hours from now | smaller = more urgent |
| `dest` | int | graph node of the customer |

**Score (the knapsack value)** — `courier_planner.py:44`:

```
score = priority + 3 × max(0, 12 − deadline)
```

Raw priority alone would drop a low-priority parcel that is due in 2 hours. The urgency term
adds up to `3 × 11 = 33` extra points, so a near deadline can outweigh a higher priority.
`URGENCY_CAP = 12` and `URGENCY_WEIGHT = 3` are named constants at the top of the file, so the
formula can be retuned in one place.

### 3.2 Road network — `data/graph_*.csv`

```csv
u,v,distance
0,1,4
0,2,7
```

An undirected weighted edge list (`float` km). `load_graph` (`courier_planner.py:63`) turns it
into an adjacency list and **inserts both directions**, which is what makes it undirected:

```python
graph = {
    0: [(1, 4.0), (2, 7.0), (3, 5.0), ...],
    1: [(0, 4.0), ...],
    ...
}
```

### 3.3 Data set statistics (measured)

| | parcels | junk junctions | road rows | road length | destinations used |
|---|---|---|---|---|---|
| small | 10 | 10 | 15 | 2–8 km | 9 of 10 |
| large | 1000 | 500 | 1496 | 1–20 km | 430 |

The small graph is hand-made for viva tracing; the large one is generated by
`write_large_dataset()` with `random.seed(42)` (reproducible) as a random spanning tree plus
extra edges, so it is always connected.

---

## 4. Layer 1 — The algorithms (`courier_planner.py`)

Everything here is a pure function: no printing, no files, no globals mutated. That is what makes
them testable from both `benchmark.py` and `server.py`.

### 4.1 `Parcel` — the data object (`:28`)

```python
class Parcel:
    def __init__(self, pid, weight, priority, deadline, dest):
        self.id, self.weight, self.priority = pid, int(weight), int(priority)
        self.deadline, self.dest = int(deadline), int(dest)
        self.score = self.priority + URGENCY_WEIGHT * max(0, URGENCY_CAP - self.deadline)
```

`score` is computed once in the constructor, so the knapsack never recomputes it. Weights and
deadlines are cast to `int` because the DP table is indexed by integer capacity.

### 4.2 `merge_sort` — Phase 2a (`:83`)

```python
def merge_sort(items, key=sort_key):
    if len(items) <= 1:
        return items[:]
    mid = len(items) // 2
    left  = merge_sort(items[:mid], key)
    right = merge_sort(items[mid:], key)
    out, i, j = [], 0, 0
    while i < len(left) and j < len(right):
        if key(left[i]) <= key(right[j]):     # "<=" keeps the sort stable
            out.append(left[i]); i += 1
        else:
            out.append(right[j]); j += 1
    out.extend(left[i:]); out.extend(right[j:])
    return out
```

* **Sort key** (`:78`): `(p.deadline, -p.priority)` — earliest deadline first; on a tie, the higher
  priority first (negated because ascending compare).
* **Stable:** the `<=` on the left element means equal keys keep their original order. Stability
  matters here: two parcels with identical `(deadline, priority)` keep their CSV order, so the
  knapsack result is deterministic and reproducible.
* **Why merge sort:** always `O(n log n)`, unlike quicksort's `O(n²)` worst case. The benchmark
  measures it against insertion sort to make the difference visible.
* **Complexity:** `O(n log n)` time, `O(n)` extra space (the merged arrays).
* **Tie-break in the result:** because ties fall back to file order, the sorted list is exactly
  `P8, P2, P4, P1, P10, P6, P3, P9, P5, P7` on the small set — the same list printed in the README.

### 4.3 `knapsack` — Phase 2b (`:104`)

State definition: `dp[i][w]` = best total score using only the first `i` parcels with capacity `w`.

```python
dp = [[0] * (capacity + 1) for _ in range(n + 1)]
for i in range(1, n + 1):
    wt, val = parcels[i-1].weight, parcels[i-1].score
    for w in range(capacity + 1):
        dp[i][w] = dp[i-1][w]                          # option A: skip parcel i
        if wt <= w and dp[i-1][w-wt] + val > dp[i][w]:
            dp[i][w] = dp[i-1][w-wt] + val              # option B: take parcel i
```

Recurrence:

```
dp[i][w] = max( dp[i-1][w],  dp[i-1][w - weight_i] + score_i )
```

**Back-tracking** to recover *which* parcels were taken:

```python
chosen, w = [], capacity
for i in range(n, 0, -1):
    if dp[i][w] != dp[i-1][w]:      # the value changed here => parcel i was taken
        chosen.append(parcels[i-1])
        w -= parcels[i-1].weight
```

* **Why DP and not greedy:** greedy by score-per-kg can waste capacity; DP evaluates all
  combinations implicitly. `benchmark.py` compares it to brute force over `2^n` subsets on 30
  random cases and it matches every time.
* **Complexity:** `O(n · W)` time **and** space — pseudo-polynomial, because it depends on the
  *value* of `W`, not its bit-length.
* **Returns:** `(best_value, chosen_parcels, dp_table)`; the table is returned so the GUI and CLI
  can display it.
* A `capacity` of 0 would still work (nothing fits) — the server rejects non-positive values first.

### 4.4 `dijkstra` — Phase 3a (`:129`)

```python
dist = {v: INF for v in graph}; prev = {v: None for v in graph}
dist[source] = 0; heap = [(0, source)]
while heap:
    d, u = heapq.heappop(heap)
    if d > dist[u]:
        continue                     # stale heap entry: u was already settled cheaper
    for v, w in graph[u]:
        nd = d + w
        if nd < dist[v]:
            dist[v] = nd; prev[v] = u
            heapq.heappush(heap, (nd, v))
```

* `prev` is stored so routes can be rebuilt, not just measured.
* The `if d > dist[u]: continue` line is the standard lazy-deletion trick: Python's heap has no
  `decrease-key`, so improved nodes are pushed again and old entries are skipped.
* **Correctness depends on non-negative weights** — guaranteed here (distances are km ≥ 1).
* **Complexity:** `O((V + E) log V)` with a binary heap.
* `build_path(prev, target)` (`:149`) walks `prev` backwards and reverses, giving the actual
  junction-by-junction road path (e.g. `0 → 3 → 6 → 7 → 4 → 3 → 0`).

### 4.5 `nearest_neighbour_route` — Phase 3b (`:160`)

```python
targets = set(stops) - {depot}
sp = {s: dijkstra(graph, s) for s in targets | {depot}}   # k+1 Dijkstra runs
order, total, current, full_path = [depot], 0.0, depot, [depot]
while targets:
    nxt = min(targets, key=lambda s: sp[current][0][s])    # closest unvisited stop
    total += sp[current][0][nxt]
    full_path += build_path(sp[current][1], nxt)[1:]
    order.append(nxt); targets.remove(nxt); current = nxt
total += sp[current][0][depot]                            # drive home
full_path += build_path(sp[current][1], depot)[1:]
```

* **Why a heuristic:** exact TSP is `O(k!)` (or `O(k² 2ᵏ)` with Held–Karp). NN is `O(k²)` after the
  distance lookups and was measured at **1.07× the optimal tour on average** (worst 1.20×).
* The `k+1` Dijkstra runs dominate the runtime for large graphs — one per stop plus the depot —
  which is exactly the bottleneck reported in the README's optimisation notes.
* `full_path` is the concatenation of the road paths between stops: it contains intermediate
  junctions, which is why the GUI route has more points than stops.

### 4.6 `plan_trip` — the integration (`:186`)

```python
sorted_parcels = merge_sort(parcels)                 # 1. prioritise
best, chosen, dp = knapsack(sorted_parcels, capacity)# 2. pack the van
stops = sorted({p.dest for p in chosen})             # 3. destinations
order, dist, path = nearest_neighbour_route(graph, stops)
return dict(sorted=..., best=..., chosen=..., dp=..., order=..., distance=..., path=..., left=...)
```

Key detail: **the knapsack receives the sorted list**, so the DP examines urgent parcels first and
its back-tracking produces a chosen set in priority order. `left` (parcels for the next trip) is
derived by identity: `[p.id for p in sorted_parcels if p not in chosen]`.

`print_dp_table` (`:215`) pretty-prints the first 21 capacity columns — used by the CLI demo.

---

## 5. Layer 2 — The backend (`server.py`)

### 5.1 Why the standard library

The project had no `flask`/`fastapi` installed and Python 3.9. Rather than add a dependency the
marker has to install, the API is built on `http.server.ThreadingHTTPServer`. Consequences:

* `python3 server.py` works on a bare machine — nothing to `pip install`.
* Threading server: one slow large-dataset plan does not block the page's static files.
* Hand-written routing is ~60 lines of the 375, all visible and explainable in a viva.

### 5.2 Module structure

| Part | Lines | What it does |
|---|---|---|
| `DATASETS` | 36–57 | registry: id → label, hint, CSV filenames, default capacity |
| `get_dataset()` | 67 | loads CSVs **once** into `_cache` (parcels, graph, layout) |
| `_layout()` | 83 | computes x/y for every junction (radial BFS) |
| `_parcel_json()` | 131 | serialises one parcel |
| `_dp_preview()` | 136 | trims the DP table to ≤31 rows × ≤31 columns |
| `build_plan()` | 154 | the core: runs the pipeline, times it, assembles the JSON payload |
| `Handler` | 262 | one class: `do_GET`, `do_POST`, `_static`, helpers |
| `main()` | 348 | argparse (`--port`, `--host`, `--open`), bind `127.0.0.1`, serve forever |

### 5.3 `build_plan()` — what one request actually runs

```python
t0 = perf_counter(); sorted_parcels = merge_sort(parcels);  sort_ms = ...
t1 = perf_counter(); best, chosen, dp = knapsack(sorted_parcels, capacity); knapsack_ms = ...
t2 = perf_counter(); order, distance, path = nearest_neighbour_route(graph, stops); route_ms = ...
```

Then it derives the extras the GUI needs:

| Extra | How it is computed | Why |
|---|---|---|
| `legs` | one Dijkstra per leg start, `km = road[from][to]` | per-hop distance for the itinerary |
| `legs[].parcels` | `[p.id for p in chosen if p.dest == to]` | "deliver P1, P10 at node 3" |
| `stopParcels` | map node → parcel ids | map tooltips |
| `timing` | the three `perf_counter` deltas | honest per-stage numbers on screen |
| `totals` | counts, weight, score, stops, distance, `dpCells` | KPI cards |
| `graph.nodes` | id + x/y from `_layout` | map coordinates |
| `graph.edges` | adjacency list de-duplicated to `[u, v, w]` | draw the roads once |
| `dp` | `_dp_preview(...)` | bounded DP table for the browser |

**Empty-trip edge case:** if nothing fits (`chosen == []`), stops are empty and the code returns
`order = [0, 0]`, `distance = 0`, `path = [0]` instead of failing — the GUI then shows
"Nothing was loaded, so there is no trip to drive."

### 5.4 `_layout()` — drawing 500 junctions without coordinates

The CSV has no coordinates, so the backend invents them:

1. BFS from the depot records each junction's **depth** (hop count).
2. Junctions are grouped into rings by depth; ring radius grows with depth (`70 × depth`) and is
   widened if a ring holds many nodes (`count × 26 / 2π`) so dots never collide.
3. Angle is spread evenly around the ring, offset per depth so rings don't align.
4. Unreachable junctions are pushed to an outer ring.
5. Coordinates are rounded to 2 decimals to keep the JSON small.

Result: warehouse in the middle, customers further out — deterministic, `O(V + E)`, and cheap
enough to run once per dataset at startup.

### 5.5 HTTP API

| Method | Path | Body / query | Response |
|---|---|---|---|
| GET | `/api/health` | – | `{"ok": true}` |
| GET | `/api/datasets` | – | `[{id, label, hint, parcels, nodes, defaultCapacity}]` |
| POST | `/api/plan` | `{"dataset": "small"\|"large", "capacity": 20}` | full plan object (below) |
| GET | `/`, `/styles.css`, `/app.js` | – | static files from `web/` |

Response shape of `POST /api/plan` (abridged):

```json
{
  "dataset": "small", "datasetLabel": "Small study set", "capacity": 20,
  "timing":  { "sort": 0.02, "knapsack": 0.05, "route": 0.05, "total": 0.12 },
  "totals":  { "parcels": 10, "nodes": 10, "edges": 15, "selected": 4, "left": 6,
               "weightLoaded": 20, "bestScore": 128, "stops": 3, "distance": 30.0, "dpCells": 210 },
  "sorted":  [ { "id": "P8", "weight": 9, "priority": 10, "deadline": 2, "dest": 6, "score": 40 }, ... ],
  "chosen":  ["P8", "P1", "P10", "P3"],
  "left":    ["P2", "P4", "P6", "P9", "P5", "P7"],
  "route":   { "order": [0,3,6,7,0], "path": [0,3,6,7,4,3,0],
               "legs": [ { "from": 0, "to": 3, "km": 5.0, "parcels": ["P1","P10"] }, ... ],
               "distance": 30.0, "stopParcels": { "3": ["P1","P10"], ... } },
  "graph":   { "nodes": [ { "id": 1, "x": 64.47, "y": 27.26 }, ... ],
               "edges": [ [0,1,4.0], ... ], "depot": 0 },
  "dp":      { "rows": [ { "label": "—", "values": [0,0,...] }, ... ],
               "capacityShown": 20, "totalRows": 11, "totalCols": 21, "truncated": false }
}
```

### 5.6 Validation, limits and failure behaviour

| Guard | Where | Behaviour |
|---|---|---|
| unknown dataset | `do_POST` | `400 {"error": "invalid request: unknown dataset 'x'"}` |
| non-JSON body | `json.loads` in `try` | `400` with the parse message |
| `capacity < 1` | `build_plan` | `400 "capacity must be at least 1 kg"` |
| `capacity > 2000` | `build_plan` | `400` with the allowed limit |
| `n × (W+1) > 4,000,000` | `build_plan` | `400` "DP table too large", so one request can't exhaust RAM |
| unexpected exception | `do_POST` | traceback to the server console, `500` to the client — the server stays up |
| path traversal (`/../server.py`) | `_static` | normalises the path, requires it to start with `web/`, else `404` |
| browser caching | all responses | `Cache-Control: no-store` while developing |

All error bodies are `{"error": "..."}`, so the frontend has exactly one error path to handle.

---

## 6. Layer 3 — The front end (`web/`)

Three files, no framework, no build step. `index.html` is structure, `styles.css` is looks,
`app.js` is behaviour.

### 6.1 `index.html` — sections top to bottom

| Element (id) | Content | Filled by |
|---|---|---|
| `.topbar` (`statusPill`) | title, pipeline subtitle, a status dot | `boot()` / `runPlan()` |
| `.toolbar` (`dataset`, `capacity`, `capacityNumber`, `planBtn`) | data set picker, slider, exact number, Run plan | `applyDataset()`, `syncCapacity()` |
| `#banner` | hidden-by-default error strip | `showError()` |
| `.kpis` (5 cards) | parcels loaded, weight used, score, distance, run time | `renderKpis()` |
| `.grid-map` (`#map`, `#mapEmpty`) | `<svg>` for roads/route/stops | `renderMap()` |
| `.timeline` (`#itinerary`, `#routeSummary`) | stop-by-stop timeline with km per hop | `renderItinerary()` |
| `#parcelTable` | merge-sorted queue with loaded/next-trip status | `renderParcels()` |
| `#dpTable` (`#dpSummary`, `#dpNote`) | knapsack DP preview | `renderDp()` |
| Method panel (`.algo-grid`) | static explanation of the four algorithms | never (static) |

The markup carries `aria-label` on the SVG and real `<label for>` on inputs; numbers are rendered
by JS as text nodes, never as HTML strings from the API.

The markup carries `aria-label` on the SVG and real `<label for>` on inputs; numbers are rendered
by JS as text nodes, never as HTML strings from the API.

### 6.2 `app.js` — functions, in reading order

| Function | Purpose |
|---|---|
| `api(path, options)` | one `fetch` wrapper: parses JSON, throws `Error(data.error)` on non-2xx |
| `setStatus()` / `showError()` / `clearError()` | the three bits of UI state (ready / busy / offline) |
| `syncCapacity(value, source)` | keeps slider, number box and "20 kg" label in sync; clamps 1…max; paints the slider fill via a CSS variable |
| `applyDataset()` | sets the hint text, slider max (`max(100, default×4)`), default capacity |
| `renderKpis(data)` | writes the five KPI cards from `data.totals` / `data.timing` |
| `renderMap(data)` | builds the SVG (see below) |
| `renderItinerary(data)` | depot row + one row per leg; last leg reads "back at the depot" |
| `renderParcels(data)` | one `<tr>` per sorted parcel, `.loaded` class for chosen ones |
| `renderDp(data)` | header row `0…capacityShown`, then one row per DP row |
| `runPlan()` | the only place that calls `/api/plan`; guards re-entry with `busy` |
| `boot()` | `GET /api/datasets` → fill `<select>` → `applyDataset()` → first `runPlan()` |

**`renderMap` in detail** (the only non-obvious drawing code):

1. Compute the bounding box of all node coordinates; pad by 34 units.
2. Expand the viewBox to a 4:3 ratio so the drawing fills the panel without distortion.
3. **Dense graphs** (`nodes > 200`): skip the 1496 background roads and the junction dots — at
   that density they turn into noise — and draw the tour as stop-to-stop segments.
4. **Small graphs**: draw every road (`.edge`), every junction (`.node`), and the full road path
   (`route.path`, including intermediate junctions) as one solid `.route-line` polyline.
5. Draw numbered stop circles, each with an SVG `<title>` tooltip listing its parcel ids.
6. Draw the depot last (larger orange dot + "DEPOT" label), then hide the "Run a plan…" placeholder.

### 6.3 `styles.css` — design system

The theme is deliberately flat and light: **no gradients, no glows, no animation**, only a 1px
card border and a barely-there shadow. One accent colour and neutral surfaces carry all the
emphasis, so the data is the only thing that catches the eye.

* **Tokens** in `:root` (`color-scheme: light`): page `#f6f7f9`, white surfaces with
  `#f7f8fa` / `#eef1f5` steps, borders `#e1e5eb` / `#edf0f4`, three text levels
  (`#11161c` / `#4f5a69` / `#6f7b8a`), accent `#2563eb`, success green `#0f8a66`,
  depot amber `#b0691b`, error red `#c0392b`, radius 10px / 8px.
* **Typography:** system UI stack, 14px base, 17px page title, 13px panel titles,
  11–12px labels; numbers use `font-variant-numeric: tabular-nums` so columns line up.
* **Layout:** `.app` is a 1240px centred column with a 16px gap; `.toolbar` is a wrapping flex row
  with `align-items: flex-end` so labels and controls sit on a baseline; `.kpis` is
  `repeat(5, minmax(0, 1fr))` → 3 columns ≤1080px → 2 columns ≤720px; `.grid-2` is `1.32fr 1fr`
  and collapses to one column ≤1080px.
* **Matched row heights:** the map row uses `.grid-map` (`align-items: stretch`) with the panel as
  a flex column, so the map and the itinerary always share a bottom edge; the SVG grows to fill.
* **Scroll containment:** both tables live in `.table-wrap` with `max-height` and a sticky
  `<thead>`, so 1000 parcel rows never stretch the page.
* **Map styling:** `.edge` thin slate roads, `.node` muted dots, `.route-line` one solid green
  2px polyline (no dashes), `.stop-dot` accent blue, `.depot-dot` amber, `.stop-label` with a dark
  stroke halo so numbers stay readable over roads.
* **Itinerary as a timeline:** each `<li>` is a grid (body + km) with a `::before` vertical rule
  and an absolutely positioned hollow `.dot`; the depot row's dot is amber.
* **State styling:** `.tag.on/.off` for loaded / next-trip, `.status.ok/.busy/.err` for the header
  dot (colour only, no pill), `.data-table tr.loaded` for a green tint plus a 2px left inset bar.

---

## 7. One click, end to end

1. The page loads `app.js`; `boot()` calls `GET /api/datasets`.
2. `server.py` loads both CSVs into `_cache` (once), builds the radial layout, returns counts.
3. `applyDataset()` fills the hint and capacity controls; `runPlan()` fires automatically.
4. `runPlan()` reads `dataset` and `capacity`, sets the button to "Planning…", status "planning…".
5. `fetch("/api/plan", {POST, JSON body})` hits `Handler.do_POST`.
6. `do_POST` parses/validates the body, then `build_plan(dataset, capacity)`.
7. `merge_sort` → `knapsack` → `nearest_neighbour_route` run with `perf_counter` around each.
8. `build_plan` computes legs, tooltips, nodes/edges and the DP preview, returns a dict.
9. `do_POST` serialises it with `json.dumps` and sends `200` + `Content-Type: application/json`.
10. `app.js` resumes: `renderKpis` → `renderMap` → `renderItinerary` → `renderParcels` → `renderDp`.
11. Status becomes "ready · Small study set"; the button re-enables in `finally`, so a failed
    request can never leave the UI stuck in "Planning…".

Measured on this machine, same numbers as the assignment report:

| Data set | Capacity | Loaded | Weight | Score | Stops | Distance | Server time |
|---|---|---|---|---|---|---|---|
| small | 20 kg | 4 (`P8,P1,P10,P3`) | 20 kg | 128 | 3 (`0→3→6→7→0`) | 30 km | ~0.1 ms |
| large | 150 kg | 82 | 150 kg | 2349 | 75 | 1084 km | ~70 ms |
| small | 12 kg | 3 | 11 kg (92%) | 88 | 3 | 26 km | ~0.1 ms |

---

## 8. Layer 4 — Evidence generation (`benchmark.py`)

This file is the proof that the four algorithms are correct and fast; it imports them from
`courier_planner.py` and never duplicates logic.

| Function | Purpose |
|---|---|
| `timeit(fn, *args, repeat=3)` | best-of-3 wall clock in ms (best-of kills OS noise) |
| `random_parcels(n, nodes)` | random parcels for tests |
| `random_graph(v, factor)` | connected graph: random spanning tree + `2V` extra edges |
| `insertion_sort` | slow `O(n²)` baseline so merge sort's advantage is measurable |
| `correctness_tests()` | four cross-checks (below) |
| `scaling_experiments()` | sorting, knapsack, Dijkstra, NN-TSP runtime curves |
| `write_large_dataset()` | writes `parcels_large.csv` + `graph_large.csv` (seed 42) |
| `pipeline_timing()` | times each stage on small vs large |
| `make_charts()` | three PNGs into `outputs/` |

### 8.1 The four correctness tests

| Test | Oracle | Scale | Result |
|---|---|---|---|
| Merge sort | Python's `sorted(key=sort_key)` | n = 0,1,2,10,200 | PASS |
| Knapsack DP | brute force over all `2ⁿ` subsets | 30 random cases | PASS |
| Dijkstra | Floyd–Warshall `O(V³)` on the same graph | 10 random graphs, V=25 | PASS |
| NN-TSP | brute force over all `k!` tours | 20 cases, k=6 | PASS — avg 1.071× optimal, worst 1.203× |

Each test also asserts the *side conditions*, not just the value: the knapsack result must
respect the capacity **and** its scores must sum to the reported optimum, and the NN ratio is
checked to never drop below 1.0 (a tour cannot be cheaper than optimal).

### 8.2 What the scaling experiments show

| Experiment | Sizes | Expected shape | Observed |
|---|---|---|---|
| merge vs insertion vs built-in | n = 100 … 4000 | `n log n` vs `n²` | 4× n → merge ≈4.6× slower, insertion ≈14× slower |
| knapsack | `(n, W)` = 50×100 … 400×800 | linear in `n·W` (cells) | 16× cells → ≈17× time (2.9 → 48.6 ms) |
| Dijkstra | V = 100 … 4000 | `(V+E) log V` | near-linear in V |
| NN-TSP | k = 5 … 80 on 500 nodes | `k+1` Dijkstra runs dominate | grows ≈linearly, not quadratically |
| full pipeline | small vs large | route is the slowest stage | large: sort 3.6 ms, knapsack ~20 ms, route ~40–70 ms |

---

## 9. Verified behaviour of the GUI build

Checked by hitting the running server and by driving the page:

| Check | Result |
|---|---|
| `GET /api/health` | `{"ok": true}` |
| `GET /api/datasets` | both sets with correct parcel/junction counts |
| `POST /api/plan` small, 20 kg | `P8,P1,P10,P3` · 128 · `0→3→6→7→0` · 30 km — matches README |
| `POST /api/plan` large, 150 kg | 82 parcels · 75 stops · 1084 km — matches README |
| capacity 12 kg on small | 3 parcels · 11 kg · 88 · 26 km, "92% used" |
| unknown dataset / capacity 0 / bad JSON | JSON `400` with a readable message |
| oversized capacity (1900 on large) | accepted (1.9M cells) but guarded above 4M cells |
| `/../server.py` | `404` (path traversal blocked) |
| static MIME types | `text/html`, `text/css`, `text/javascript` |
| page interactions | dataset switch, capacity slider ↔ number sync, Run plan, error banner, no console errors |
| large-set map | 75 stops + tour drawn, background roads suppressed for legibility |
| layout at 1400 px | 5 KPI cards in one row, map and itinerary share one bottom edge |
| layout at 430 px | single column, no horizontal page overflow (`scrollWidth == clientWidth`), tables scroll inside their panels |

---

## 10. How to run everything

```bash
cd courier

# 1. GUI (no installs needed)
python3 server.py                 # http://127.0.0.1:8000
python3 server.py --open          # same + opens the browser
python3 server.py --port 9000     # different port
python3 server.py --host 0.0.0.0  # only if you really want LAN access

# 2. Command-line demo (prints sorted list, DP table, route)
python3 courier_planner.py

# 3. Evidence: tests, timings, new large data set, charts (needs matplotlib)
pip install matplotlib
python3 benchmark.py
```

| Symptom | Cause | Fix |
|---|---|---|
| Page says "offline · Could not reach the planner API" | server not running / wrong port | start `python3 server.py`, open the printed URL |
| `Address already in use` | port taken | `python3 server.py --port 8001` |
| `ModuleNotFoundError: courier_planner` | started from another folder | run from inside `courier/` |
| `benchmark.py` fails on `matplotlib` | not installed | `pip install matplotlib` |
| Map empty | no parcels selected at that capacity | raise the capacity |

---

## 11. Design decisions and trade-offs

| Decision | Why | Cost |
|---|---|---|
| Algorithms stay in one dependency-free module | CLI, GUI and tests always agree; easy to explain | `courier_planner.py` mixes algorithms with CSV parsing |
| Standard-library HTTP server | runs anywhere with Python 3, no install step | no automatic routing/validation/type coercion — hand-written |
| Layout computed in Python, drawn as SVG | no JS chart library, no extra downloads, exact control | radial layout is not geographic; route lines can cross |
| Dense graphs drop background roads | 1496 lines hide the actual result | the big map shows the tour, not the whole network |
| DP table truncated to 31×31 for the API | 1000×151 = 151k cells would bloat the JSON | GUI says "preview of 1,001 rows" |
| Capacity guard at 4M cells | keeps a stray request from exhausting RAM | very large capacities are refused in the GUI |
| `perf_counter` timing returned in the payload | the screen shows real measurements, not claims | numbers vary slightly per run |

### Known limitations (inherited from the algorithms)

* **Nearest neighbour has no worst-case guarantee** — on adversarial graphs it can be far from
  optimal; measured 1.07× on average here.
* **Deadlines are not checked against travel time** — a parcel can be "selected" even if the route
  arrives late. Adding time windows means tracking arrival times along `full_path`.
* **Knapsack weights must be integers** and memory is `O(n·W)` (a 1-D array would give `O(W)` if
  only the value were needed, but back-tracking needs the table).
* **One trip per request.** The parcel list is split into `chosen` / `left`; repeating the cycle on
  `left` until it is empty is the natural next step (the README lists it as future work).
* **Undirected roads only.** One-way streets need a directed graph and `load_graph` changes.

### Where to change things

| Goal | File | What to edit |
|---|---|---|
| retune the urgency bonus | `courier_planner.py:17-19` | `URGENCY_CAP`, `URGENCY_WEIGHT` |
| add a data set | `server.py` `DATASETS` | add id, labels, two CSV filenames, default capacity |
| change what the KPI cards show | `web/index.html` + `renderKpis()` | markup + one function |
| recolour the GUI | `web/styles.css` `:root` | the CSS variables |
| change the map density threshold | `web/app.js` `renderMap()` | `nodes.length > 200` |
| change how many DP rows the API sends | `server.py` `_dp_preview()` | `max_rows`, `max_cols` |
| change the route heuristic (e.g. add 2-opt) | `courier_planner.py` `nearest_neighbour_route()` | post-process `order` before returning |

---

## 12. File-by-file cheat sheet (for a viva)

* **`courier_planner.py`** — "the algorithms file: `Parcel` + CSV loaders, `merge_sort`
  (`O(n log n)`, stable), `knapsack` (`O(nW)` DP with back-tracking), `dijkstra` (heap,
  `O((V+E) log V)`, returns `dist` **and** `prev`), `build_path`, `nearest_neighbour_route`
  (`k+1` Dijkstra runs, greedy tour), and `plan_trip` which chains them."
* **`benchmark.py`** — "proves each algorithm against an oracle (built-in sort, brute-force
  knapsack, Floyd–Warshall, brute-force TSP), then measures how runtime grows with n, n·W, V and k,
  and draws the three charts."
* **`server.py`** — "a stdlib HTTP server: `/api/datasets` lists the CSVs, `/api/plan` runs the
  pipeline and returns JSON with timings, and everything else is a static file from `web/`. It
  caches the parsed graphs, computes a radial layout for the map, and guards against bad input."
* **`web/index.html`** — "the layout: controls, 5 KPI cards, an SVG map, an itinerary list, the
  parcel table and the DP table."
* **`web/styles.css`** — "the theme and the responsive grid; SVG classes for roads, route, stops
  and depot."
* **`web/app.js`** — "fetch the data, then render: KPIs, SVG map (roads, route, numbered stops),
  itinerary, parcel table, DP table; handle loading and error states."
