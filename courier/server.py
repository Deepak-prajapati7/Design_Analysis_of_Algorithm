#!/usr/bin/env python3
"""
Mini-Courier Planner -- web GUI backend
=======================================
A small, dependency-free HTTP server that

  * serves the single-page GUI in ./web and benchmark charts in ./outputs
  * exposes a JSON API that runs the real pipeline from courier_planner.py
      GET  /api/health                -> {"ok": true}
      GET  /api/datasets              -> available data sets + default capacities
      GET  /api/dataset/<id>/parcels  -> raw parcels + node list for editing
      POST /api/plan                  -> single-trip or multi-trip plan
      POST /api/shortest-path         -> Dijkstra shortest path between 2 nodes
      GET  /api/benchmarks            -> saved benchmark report & chart URLs
      POST /api/benchmarks/run        -> live correctness verification suite

Only the Python standard library is used -- nothing to pip install.

Run:
    python3 server.py                # http://127.0.0.1:8000
    python3 server.py --port 9000
    python3 server.py --open         # also open the browser
"""

import argparse
import itertools
import json
import math
import mimetypes
import os
import random
import sys
import time
import webbrowser
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

from courier_planner import (Parcel, build_path, dijkstra, knapsack,
                             load_graph, load_parcels, merge_sort,
                             nearest_neighbour_route)

HERE = os.path.dirname(os.path.abspath(__file__))
WEB_DIR = os.path.join(HERE, "web")
DATA_DIR = os.path.join(HERE, "data")
OUT_DIR = os.path.join(HERE, "outputs")

DEPOT = 0
MAX_DP_CELLS = 4_000_000        # guard: knapsack table memory (n * (W+1))
MAX_CAPACITY = 2000

# ---------------------------------------------------------------------------
# Data sets
# ---------------------------------------------------------------------------
DATASETS = {
    "small": {
        "label": "Small study set",
        "hint": "10 parcels, 10 junctions, 15 roads",
        "parcels": "parcels_small.csv",
        "graph": "graph_small.csv",
        "defaultCapacity": 20,
    },
    "large": {
        "label": "Large city set",
        "hint": "1000 parcels, 500 junctions, 1496 roads",
        "parcels": "parcels_large.csv",
        "graph": "graph_large.csv",
        "defaultCapacity": 150,
    },
}

_cache = {}


def get_dataset(dataset_id):
    """Load (and memoise) a data set from disk."""
    if dataset_id not in DATASETS:
        raise ValueError("unknown dataset %r" % (dataset_id,))
    if dataset_id not in _cache:
        spec = DATASETS[dataset_id]
        parcels = load_parcels(os.path.join(DATA_DIR, spec["parcels"]))
        graph = load_graph(os.path.join(DATA_DIR, spec["graph"]))
        _cache[dataset_id] = {"parcels": parcels, "graph": graph,
                              "layout": _layout(graph)}
    return _cache[dataset_id]


# ---------------------------------------------------------------------------
# Layout: where to draw each junction on the map
# ---------------------------------------------------------------------------
def _layout(graph):
    """Breadth-first radial layout.

    Depth from the depot becomes the radius, so the drawing reads like a
    delivery area: the warehouse in the middle and customers further out.
    Deterministic, cheap (O(V+E)), and good enough to draw 500 junctions.
    """
    depth = {DEPOT: 0}
    order = [DEPOT]
    q = deque([DEPOT])
    while q:
        u = q.popleft()
        for v, _w in sorted(graph.get(u, [])):
            if v not in depth:
                depth[v] = depth[u] + 1
                order.append(v)
                q.append(v)

    orphans = [v for v in graph if v not in depth]
    if orphans:
        ring = max(depth.values()) + 1 if depth else 0
        for v in orphans:
            depth[v] = ring
            order.append(v)

    rings = {}
    for v in order:
        rings.setdefault(depth[v], []).append(v)

    positions = {}
    radius = 0.0
    for d in sorted(rings):
        members = rings[d]
        if d:
            needed = len(members) * 26.0 / (2 * math.pi)
            radius = max(radius + 60.0, needed, 70.0 * d)
        for i, v in enumerate(members):
            angle = 0.0 if len(members) == 1 else 2 * math.pi * i / len(members) + d * 0.4
            positions[v] = (round(radius * math.cos(angle), 2),
                            round(radius * math.sin(angle), 2))
    return positions


# ---------------------------------------------------------------------------
# Helpers for parcels, DP trace, and graph serialization
# ---------------------------------------------------------------------------
def _parcel_json(p):
    return {"id": p.id, "weight": p.weight, "priority": p.priority,
            "deadline": p.deadline, "dest": p.dest, "score": p.score}


def _parse_custom_parcels(raw_parcels, graph):
    """Validate and convert client-supplied parcel dicts into Parcel objects."""
    if not isinstance(raw_parcels, list) or not raw_parcels:
        raise ValueError("custom parcels must be a non-empty list")
    if len(raw_parcels) > 2000:
        raise ValueError("custom parcel list is limited to 2000 items")
    seen_ids = set()
    parsed = []
    for idx, item in enumerate(raw_parcels):
        if not isinstance(item, dict):
            raise ValueError("parcel entry %d must be an object" % (idx + 1))
        pid = str(item.get("id", "")).strip()
        if not pid:
            raise ValueError("parcel entry %d is missing an id" % (idx + 1))
        if pid in seen_ids:
            raise ValueError("duplicate parcel id %r" % pid)
        seen_ids.add(pid)
        try:
            weight = int(item["weight"])
            priority = int(item["priority"])
            deadline = int(item["deadline"])
            dest = int(item["dest"])
        except (KeyError, TypeError, ValueError) as exc:
            raise ValueError("invalid fields on parcel %s: %s" % (pid, exc))
        if weight < 1:
            raise ValueError("parcel %s weight must be at least 1 kg" % pid)
        if not (1 <= priority <= 10):
            raise ValueError("parcel %s priority must be between 1 and 10" % pid)
        if deadline < 0:
            raise ValueError("parcel %s deadline cannot be negative" % pid)
        if dest not in graph:
            raise ValueError("parcel %s destination node %d is not in this road graph" % (pid, dest))
        parsed.append(Parcel(pid, weight, priority, deadline, dest))
    return parsed


def _dp_preview(parcels, dp, capacity, max_rows=30, max_cols=30):
    n = len(parcels)
    cols = min(capacity, max_cols) + 1
    if n <= max_rows:
        idxs = list(range(n + 1))
        truncated = False
    else:
        idxs = [0] + list(range(n - max_rows + 1, n + 1))
        truncated = True

    # Recover full backtracking path: (i, w) -> taken bool
    trace = []
    w = capacity
    for i in range(n, 0, -1):
        taken = dp[i][w] != dp[i - 1][w]
        trace.append({"rowIndex": i, "col": w, "taken": taken,
                      "parcelId": parcels[i - 1].id,
                      "weight": parcels[i - 1].weight,
                      "score": parcels[i - 1].score,
                      "prevCol": w - parcels[i - 1].weight if taken else w,
                      "prevVal": dp[i - 1][w - parcels[i - 1].weight] if taken else dp[i - 1][w],
                      "skipVal": dp[i - 1][w],
                      "val": dp[i][w]})
        if taken:
            w -= parcels[i - 1].weight
    trace.reverse()

    rows = []
    for i in idxs:
        p = None if i == 0 else parcels[i - 1]
        rows.append({
            "rowIndex": i,
            "label": "—" if i == 0 else p.id,
            "weight": 0 if p is None else p.weight,
            "score": 0 if p is None else p.score,
            "values": dp[i][:cols],
        })
    return {"rows": rows, "capacityShown": cols - 1,
            "totalRows": n + 1, "totalCols": capacity + 1,
            "truncated": truncated or capacity > max_cols,
            "trace": trace}


def _graph_json(graph, layout):
    nodes = [{"id": n,
              "x": round(layout.get(n, (0.0, 0.0))[0], 2),
              "y": round(layout.get(n, (0.0, 0.0))[1], 2)} for n in sorted(graph)]
    edges = []
    seen = set()
    for u in sorted(graph):
        for v, w in graph[u]:
            key = (u, v) if u < v else (v, u)
            if u == v or key in seen:
                continue
            seen.add(key)
            edges.append([u, v, w])
    return {"nodes": nodes, "edges": edges, "depot": DEPOT}


def _plan_single_trip(sorted_parcels, graph, capacity):
    """Run knapsack + Dijkstra/NN routing on an already-sorted parcel list."""
    t1 = time.perf_counter()
    best, chosen, dp = knapsack(sorted_parcels, capacity)
    knapsack_ms = (time.perf_counter() - t1) * 1000

    chosen_ids = {p.id for p in chosen}
    left = [p for p in sorted_parcels if p.id not in chosen_ids]
    loaded = sum(p.weight for p in chosen)

    t2 = time.perf_counter()
    stops = sorted({p.dest for p in chosen})
    if stops:
        order, distance, path = nearest_neighbour_route(graph, stops)
    else:
        order, distance, path = [DEPOT, DEPOT], 0.0, [DEPOT]
    route_ms = (time.perf_counter() - t2) * 1000

    # Leg distances and exact road path per leg (single Dijkstra per leg start)
    legs = []
    road = {n: dijkstra(graph, n) for n in order[:-1]}
    for i in range(len(order) - 1):
        a, b = order[i], order[i + 1]
        dist_map, prev_map = road[a]
        leg_path = build_path(prev_map, b) if dist_map[b] < math.inf else [a, b]
        legs.append({
            "from": a,
            "to": b,
            "km": round(dist_map[b], 2),
            "path": leg_path,
            "parcels": [p.id for p in chosen if p.dest == b],
        })

    stop_parcels = {}
    for p in chosen:
        stop_parcels.setdefault(str(p.dest), []).append(p.id)

    return {
        "best": best,
        "chosen": chosen,
        "left": left,
        "loaded": loaded,
        "order": order,
        "distance": distance,
        "path": path,
        "legs": legs,
        "stopParcels": stop_parcels,
        "dp": _dp_preview(sorted_parcels, dp, capacity),
        "knapsackMs": knapsack_ms,
        "routeMs": route_ms,
    }


def _validate_capacity(capacity, num_parcels):
    capacity = int(capacity)
    if capacity < 1:
        raise ValueError("capacity must be at least 1 kg")
    if capacity > MAX_CAPACITY:
        raise ValueError("capacity is limited to %d kg in the GUI" % MAX_CAPACITY)
    if num_parcels * (capacity + 1) > MAX_DP_CELLS:
        raise ValueError("that capacity makes the DP table too large "
                         "(%d cells); try a smaller value" % (num_parcels * (capacity + 1)))
    return capacity


def build_plan(dataset_id, capacity, custom_parcels=None, mode="single"):
    spec = DATASETS[dataset_id]
    data = get_dataset(dataset_id)
    graph = data["graph"]
    parcels = _parse_custom_parcels(custom_parcels, graph) if custom_parcels is not None else data["parcels"]
    capacity = _validate_capacity(capacity, len(parcels))

    if mode not in ("single", "multi"):
        raise ValueError("mode must be 'single' or 'multi'")

    # --- step 1: prioritise (merge sort) -------------------------------
    t0 = time.perf_counter()
    sorted_parcels = merge_sort(parcels)
    sort_ms = (time.perf_counter() - t0) * 1000

    # --- step 2 & 3: single trip or full multi-trip dispatch -----------
    trip1 = _plan_single_trip(sorted_parcels, graph, capacity)

    trips = []
    remaining = sorted_parcels
    trip_assignment = {}
    unschedulable = []

    if mode == "multi":
        trip_no = 1
        current_res = trip1
        while True:
            if not current_res["chosen"]:
                unschedulable = [p.id for p in remaining]
                break
            for p in current_res["chosen"]:
                trip_assignment[p.id] = trip_no
            trips.append({
                "tripNumber": trip_no,
                "capacity": capacity,
                "timing": {
                    "knapsack": round(current_res["knapsackMs"], 2),
                    "route": round(current_res["routeMs"], 2),
                },
                "totals": {
                    "considered": len(remaining),
                    "selected": len(current_res["chosen"]),
                    "left": len(current_res["left"]),
                    "weightLoaded": current_res["loaded"],
                    "bestScore": current_res["best"],
                    "stops": max(0, len(current_res["order"]) - 2),
                    "distance": round(current_res["distance"], 2),
                },
                "chosen": [p.id for p in current_res["chosen"]],
                "left": [p.id for p in current_res["left"]],
                "route": {
                    "order": current_res["order"],
                    "path": current_res["path"],
                    "legs": current_res["legs"],
                    "distance": round(current_res["distance"], 2),
                    "stopParcels": current_res["stopParcels"],
                },
                "dp": current_res["dp"],
            })
            remaining = current_res["left"]
            if not remaining:
                break
            trip_no += 1
            current_res = _plan_single_trip(remaining, graph, capacity)
    else:
        for p in trip1["chosen"]:
            trip_assignment[p.id] = 1

    knapsack_ms = sum(t["timing"]["knapsack"] for t in trips) if trips else trip1["knapsackMs"]
    route_ms = sum(t["timing"]["route"] for t in trips) if trips else trip1["routeMs"]
    total_ms = sort_ms + knapsack_ms + route_ms

    graph_payload = _graph_json(graph, data["layout"])
    fleet_distance = sum(t["totals"]["distance"] for t in trips) if trips else round(trip1["distance"], 2)
    fleet_selected = sum(t["totals"]["selected"] for t in trips) if trips else len(trip1["chosen"])
    fleet_score = sum(t["totals"]["bestScore"] for t in trips) if trips else trip1["best"]

    return {
        "dataset": dataset_id,
        "datasetLabel": spec["label"] + (" (custom)" if custom_parcels is not None else ""),
        "custom": custom_parcels is not None,
        "mode": mode,
        "capacity": capacity,
        "timing": {
            "sort": round(sort_ms, 2),
            "knapsack": round(knapsack_ms, 2),
            "route": round(route_ms, 2),
            "total": round(total_ms, 2),
        },
        "totals": {
            "parcels": len(parcels),
            "nodes": len(graph),
            "edges": len(graph_payload["edges"]),
            "selected": len(trip1["chosen"]),
            "left": len(trip1["left"]),
            "weightLoaded": trip1["loaded"],
            "bestScore": trip1["best"],
            "stops": max(0, len(trip1["order"]) - 2),
            "distance": round(trip1["distance"], 2),
            "dpCells": len(parcels) * (capacity + 1),
            "tripCount": len(trips) if trips else 1,
            "fleetSelected": fleet_selected,
            "fleetDistance": round(fleet_distance, 2),
            "fleetScore": fleet_score,
            "unschedulable": len(unschedulable),
        },
        "sorted": [_parcel_json(p) for p in sorted_parcels],
        "chosen": [p.id for p in trip1["chosen"]],
        "left": [p.id for p in trip1["left"]],
        "tripAssignment": trip_assignment,
        "unschedulable": unschedulable,
        "scoreByParcel": {p.id: p.score for p in sorted_parcels},
        "route": {
            "order": trip1["order"],
            "path": trip1["path"],
            "legs": trip1["legs"],
            "distance": round(trip1["distance"], 2),
            "stopParcels": trip1["stopParcels"],
        },
        "trips": trips,
        "graph": graph_payload,
        "dp": trip1["dp"],
    }


def compute_shortest_path(dataset_id, source, target):
    data = get_dataset(dataset_id)
    graph = data["graph"]
    source = int(source)
    target = int(target)
    if source not in graph:
        raise ValueError("source node %d not found in graph" % source)
    if target not in graph:
        raise ValueError("target node %d not found in graph" % target)
    dist, prev = dijkstra(graph, source)
    d = dist[target]
    if d == math.inf:
        return {"source": source, "target": target, "reachable": False,
                "distance": None, "path": []}
    return {"source": source, "target": target, "reachable": True,
            "distance": round(d, 2), "path": build_path(prev, target)}


# ---------------------------------------------------------------------------
# Live correctness verification (stdlib only, mirrors benchmark.py oracles)
# ---------------------------------------------------------------------------
def _random_parcels(rng, n, num_nodes):
    return [Parcel("P%d" % (i + 1), rng.randint(1, 15), rng.randint(1, 10),
                   rng.randint(1, 24), rng.randint(1, num_nodes - 1))
            for i in range(n)]


def _random_graph(rng, v, extra_edges_factor=2):
    g = {i: [] for i in range(v)}
    edges = set()

    def add(a, b):
        pair = (min(a, b), max(a, b))
        if a != b and pair not in edges:
            w = rng.randint(1, 20)
            edges.add(pair)
            g[a].append((b, w))
            g[b].append((a, w))
            return True
        return False

    for i in range(1, v):
        add(i, rng.randint(0, i - 1))
    for _ in range(v * extra_edges_factor):
        add(rng.randrange(v), rng.randrange(v))
    return g


def run_correctness_suite():
    """Run all 4 oracle checks against courier_planner.py and return JSON."""
    rng = random.Random(42)
    checks = []

    # 1. Merge sort vs Python built-in sorted()
    t0 = time.perf_counter()
    ok = True
    for n in (0, 1, 2, 10, 200):
        ps = _random_parcels(rng, n, 10)
        ok &= ([p.id for p in merge_sort(ps)] ==
               [p.id for p in sorted(ps, key=lambda p: (p.deadline, -p.priority))])
    checks.append({
        "name": "Merge sort vs built-in sorted()",
        "oracle": "Python Timsort on (deadline, -priority)",
        "cases": "5 sizes (n = 0, 1, 2, 10, 200)",
        "passed": bool(ok),
        "detail": "Exact stable ID sequence match" if ok else "Order mismatch detected",
        "ms": round((time.perf_counter() - t0) * 1000, 2),
    })

    # 2. Knapsack DP vs brute force over 2^n subsets
    t0 = time.perf_counter()
    ok = True
    for _ in range(30):
        ps = _random_parcels(rng, rng.randint(3, 12), 10)
        cap = rng.randint(5, 60)
        best = max(sum(p.score for p in c)
                   for r in range(len(ps) + 1) for c in itertools.combinations(ps, r)
                   if sum(p.weight for p in c) <= cap)
        val, chosen, _ = knapsack(ps, cap)
        ok &= (val == best and sum(p.weight for p in chosen) <= cap
               and sum(p.score for p in chosen) == val)
    checks.append({
        "name": "0/1 Knapsack DP vs brute force",
        "oracle": "Exhaustive search over all 2^n subsets",
        "cases": "30 random instances (n = 3..12)",
        "passed": bool(ok),
        "detail": "Optimal value & weight constraints verified" if ok else "Optimum mismatch",
        "ms": round((time.perf_counter() - t0) * 1000, 2),
    })

    # 3. Dijkstra vs Floyd-Warshall
    t0 = time.perf_counter()
    ok = True
    for _ in range(10):
        v = 25
        g = _random_graph(rng, v)
        fw = [[math.inf] * v for _ in range(v)]
        for i in range(v):
            fw[i][i] = 0
        for a, nbrs in g.items():
            for b, w in nbrs:
                fw[a][b] = min(fw[a][b], w)
        for k in range(v):
            for i in range(v):
                for j in range(v):
                    if fw[i][k] + fw[k][j] < fw[i][j]:
                        fw[i][j] = fw[i][k] + fw[k][j]
        d, _ = dijkstra(g, 0)
        ok &= all(d[j] == fw[0][j] for j in range(v))
    checks.append({
        "name": "Dijkstra vs Floyd-Warshall",
        "oracle": "All-pairs shortest paths O(V^3)",
        "cases": "10 random connected graphs (V = 25)",
        "passed": bool(ok),
        "detail": "All single-source distances identical" if ok else "Distance mismatch",
        "ms": round((time.perf_counter() - t0) * 1000, 2),
    })

    # 4. Nearest-Neighbour TSP vs brute-force optimal tour
    t0 = time.perf_counter()
    ratios = []
    for _ in range(20):
        g = _random_graph(rng, 30)
        stops = rng.sample(range(1, 30), 6)
        _, nn_len, _ = nearest_neighbour_route(g, stops)
        sp = {s: dijkstra(g, s)[0] for s in stops + [DEPOT]}
        opt = min(sp[DEPOT][p[0]] + sum(sp[p[i]][p[i + 1]] for i in range(5)) + sp[p[-1]][DEPOT]
                  for p in itertools.permutations(stops))
        ratios.append(nn_len / opt)
    avg_r = sum(ratios) / len(ratios)
    max_r = max(ratios)
    ok = min(ratios) >= 1 - 1e-9
    checks.append({
        "name": "Nearest-Neighbour TSP vs optimal tour",
        "oracle": "Exact permutation search (6! = 720 tours)",
        "cases": "20 graphs (V = 30, k = 6 stops)",
        "passed": bool(ok),
        "detail": "avg %.3fx optimal, worst %.3fx optimal" % (avg_r, max_r),
        "ms": round((time.perf_counter() - t0) * 1000, 2),
    })

    return {
        "allPassed": all(c["passed"] for c in checks),
        "totalMs": round(sum(c["ms"] for c in checks), 2),
        "checks": checks,
    }


def read_benchmark_artifacts():
    """Load saved benchmark report text and available chart paths."""
    report_path = os.path.join(OUT_DIR, "benchmark_results.txt")
    sample_path = os.path.join(OUT_DIR, "sample_run_output.txt")
    report_text = ""
    sample_text = ""
    if os.path.isfile(report_path):
        with open(report_path, "r", encoding="utf-8") as fh:
            report_text = fh.read()
    if os.path.isfile(sample_path):
        with open(sample_path, "r", encoding="utf-8") as fh:
            sample_text = fh.read()

    charts = []
    for fname, title, desc in (
        ("chart1_sorting.png", "Sorting runtime vs input size",
         "Insertion sort O(n²) vs Merge sort O(n log n) vs Python Timsort."),
        ("chart2_scaling.png", "Algorithm scaling curves",
         "Knapsack O(n·W), Dijkstra O((V+E) log V), and NN-TSP O(k²) + (k+1) Dijkstra runs."),
        ("chart3_stage_comparison.png", "Pipeline stage breakdown",
         "Log-scale comparison of sort, knapsack, and routing on small vs large datasets."),
    ):
        if os.path.isfile(os.path.join(OUT_DIR, fname)):
            charts.append({"url": "/outputs/" + fname, "title": title, "description": desc})

    return {
        "reportText": report_text,
        "sampleText": sample_text,
        "charts": charts,
    }


# ---------------------------------------------------------------------------
# HTTP layer
# ---------------------------------------------------------------------------
CONTENT_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
}


class Handler(BaseHTTPRequestHandler):
    server_version = "CourierPlanner/1.1"

    # -- helpers --------------------------------------------------------
    def _cors_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")

    def _send(self, status, body, content_type):
        if isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self._cors_headers()
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors_headers()
        self.end_headers()

    def _json(self, status, payload):
        self._send(status, json.dumps(payload), "application/json; charset=utf-8")

    def _error(self, status, message):
        self._json(status, {"error": message})

    def _read_json_body(self):
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b"{}"
        payload = json.loads(raw.decode("utf-8") or "{}")
        if not isinstance(payload, dict):
            raise ValueError("request body must be a JSON object")
        return payload

    def log_message(self, fmt, *args):
        sys.stderr.write("  %s  %s\n" % (time.strftime("%H:%M:%S"), fmt % args))

    # -- routes ---------------------------------------------------------
    def do_GET(self):
        path = urlparse(self.path).path

        if path == "/api/health":
            return self._json(200, {"ok": True})

        if path == "/api/datasets":
            out = []
            for key, spec in DATASETS.items():
                data = get_dataset(key)
                out.append({
                    "id": key, "label": spec["label"], "hint": spec["hint"],
                    "parcels": len(data["parcels"]),
                    "nodes": len(data["graph"]),
                    "defaultCapacity": spec["defaultCapacity"],
                })
            return self._json(200, out)

        if path.startswith("/api/dataset/") and path.endswith("/parcels"):
            parts = path.split("/")
            if len(parts) == 5:
                dataset_id = parts[3]
                if dataset_id not in DATASETS:
                    return self._error(404, "unknown dataset %r" % dataset_id)
                data = get_dataset(dataset_id)
                return self._json(200, {
                    "dataset": dataset_id,
                    "parcels": [_parcel_json(p) for p in data["parcels"]],
                    "nodes": sorted(data["graph"].keys()),
                })

        if path == "/api/benchmarks":
            return self._json(200, read_benchmark_artifacts())

        if path.startswith("/outputs/"):
            return self._static_from_dir(OUT_DIR, path[len("/outputs/"):], {".png", ".txt"})

        return self._static(path)

    def do_POST(self):
        path = urlparse(self.path).path

        if path == "/api/plan":
            try:
                payload = self._read_json_body()
                dataset = str(payload.get("dataset", "small"))
                if dataset not in DATASETS:
                    return self._error(400, "invalid request: unknown dataset %r" % dataset)
                capacity = int(payload.get("capacity", DATASETS[dataset]["defaultCapacity"]))
                custom_parcels = payload.get("parcels")
                mode = str(payload.get("mode", "single"))
            except (ValueError, TypeError, KeyError) as exc:
                return self._error(400, "invalid request: %s" % exc)

            try:
                return self._json(200, build_plan(dataset, capacity, custom_parcels, mode))
            except ValueError as exc:
                return self._error(400, str(exc))
            except Exception as exc:
                import traceback
                traceback.print_exc()
                return self._error(500, "planning failed: %s" % exc)

        if path == "/api/shortest-path":
            try:
                payload = self._read_json_body()
                dataset = str(payload.get("dataset", "small"))
                if dataset not in DATASETS:
                    return self._error(400, "invalid request: unknown dataset %r" % dataset)
                source = int(payload.get("source", DEPOT))
                target = int(payload["target"])
            except (ValueError, TypeError, KeyError) as exc:
                return self._error(400, "invalid request: %s" % exc)
            try:
                return self._json(200, compute_shortest_path(dataset, source, target))
            except ValueError as exc:
                return self._error(400, str(exc))

        if path == "/api/benchmarks/run":
            try:
                return self._json(200, run_correctness_suite())
            except Exception as exc:
                import traceback
                traceback.print_exc()
                return self._error(500, "benchmark verification failed: %s" % exc)

        return self._error(404, "not found")

    # -- static files ---------------------------------------------------
    def _static_from_dir(self, base_dir, rel, allowed_exts=None):
        full = os.path.normpath(os.path.join(base_dir, rel.lstrip("/")))
        if not full.startswith(base_dir + os.sep) or not os.path.isfile(full):
            return self._error(404, "not found")
        ext = os.path.splitext(full)[1].lower()
        if allowed_exts is not None and ext not in allowed_exts:
            return self._error(404, "not found")
        ctype = CONTENT_TYPES.get(ext) or mimetypes.guess_type(full)[0] or "application/octet-stream"
        with open(full, "rb") as fh:
            self._send(200, fh.read(), ctype)

    def _static(self, path):
        if path in ("", "/"):
            path = "/index.html"
        return self._static_from_dir(WEB_DIR, path)


def main():
    parser = argparse.ArgumentParser(description="Mini-Courier Planner web GUI")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--open", action="store_true", help="open the GUI in a browser")
    args = parser.parse_args()

    if not os.path.isdir(WEB_DIR):
        sys.exit("Missing web/ directory next to server.py")

    httpd = ThreadingHTTPServer((args.host, args.port), Handler)
    url = "http://%s:%d/" % (args.host, args.port)
    print("Mini-Courier Planner")
    print("  serving %s" % url)
    print("  data     %s" % DATA_DIR)
    print("  stop with Ctrl+C\n")
    if args.open:
        webbrowser.open(url)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nstopped")
    finally:
        httpd.server_close()


if __name__ == "__main__":
    main()
