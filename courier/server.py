#!/usr/bin/env python3
"""
Mini-Courier Planner -- web GUI backend
=======================================
A small, dependency-free HTTP server that

  * serves the single-page GUI in ./web
  * exposes a JSON API that runs the real pipeline from courier_planner.py
      GET  /api/datasets      -> available data sets + default capacities
      GET  /api/health        -> {"ok": true}
      POST /api/plan          -> {"dataset": "small"|"large", "capacity": 20}

Only the Python standard library is used -- nothing to pip install.

Run:
    python3 server.py                # http://127.0.0.1:8000
    python3 server.py --port 9000
    python3 server.py --open         # also open the browser
"""

import argparse
import json
import math
import mimetypes
import os
import sys
import time
import webbrowser
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

from courier_planner import (dijkstra, knapsack, load_graph, load_parcels,
                             merge_sort, nearest_neighbour_route)

HERE = os.path.dirname(os.path.abspath(__file__))
WEB_DIR = os.path.join(HERE, "web")
DATA_DIR = os.path.join(HERE, "data")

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

    # any junction cut off from the depot goes on the outer ring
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
            # keep the nodes of one ring from colliding (spacing along the ring)
            needed = len(members) * 26.0 / (2 * math.pi)
            radius = max(radius + 60.0, needed, 70.0 * d)
        for i, v in enumerate(members):
            angle = 0.0 if len(members) == 1 else 2 * math.pi * i / len(members) + d * 0.4
            positions[v] = (round(radius * math.cos(angle), 2),
                            round(radius * math.sin(angle), 2))
    return positions


# ---------------------------------------------------------------------------
# The plan endpoint payload
# ---------------------------------------------------------------------------
def _parcel_json(p):
    return {"id": p.id, "weight": p.weight, "priority": p.priority,
            "deadline": p.deadline, "dest": p.dest, "score": p.score}


def _dp_preview(parcels, dp, capacity, max_rows=30, max_cols=30):
    n = len(parcels)
    cols = min(capacity, max_cols) + 1
    if n <= max_rows:
        idxs = list(range(n + 1))
        truncated = False
    else:
        idxs = [0] + list(range(n - max_rows + 1, n + 1))
        truncated = True
    rows = []
    for i in idxs:
        rows.append({"label": "—" if i == 0 else parcels[i - 1].id,
                     "values": dp[i][:cols]})
    return {"rows": rows, "capacityShown": cols - 1,
            "totalRows": n + 1, "totalCols": capacity + 1,
            "truncated": truncated or capacity > max_cols}


def build_plan(dataset_id, capacity):
    spec = DATASETS[dataset_id]
    data = get_dataset(dataset_id)
    parcels, graph = data["parcels"], data["graph"]

    capacity = int(capacity)
    if capacity < 1:
        raise ValueError("capacity must be at least 1 kg")
    if capacity > MAX_CAPACITY:
        raise ValueError("capacity is limited to %d kg in the GUI" % MAX_CAPACITY)
    if len(parcels) * (capacity + 1) > MAX_DP_CELLS:
        raise ValueError("that capacity makes the DP table too large "
                         "(%d cells); try a smaller value" % (len(parcels) * (capacity + 1)))

    # --- step 1: prioritise (merge sort) -------------------------------
    t0 = time.perf_counter()
    sorted_parcels = merge_sort(parcels)
    sort_ms = (time.perf_counter() - t0) * 1000

    # --- step 2: pack one van (0/1 knapsack DP) ------------------------
    t1 = time.perf_counter()
    best, chosen, dp = knapsack(sorted_parcels, capacity)
    knapsack_ms = (time.perf_counter() - t1) * 1000

    chosen_ids = {p.id for p in chosen}
    left = [p for p in sorted_parcels if p.id not in chosen_ids]
    loaded = sum(p.weight for p in chosen)

    # --- step 3: route (Dijkstra + nearest neighbour) -------------------
    t2 = time.perf_counter()
    stops = sorted({p.dest for p in chosen})
    if stops:
        order, distance, path = nearest_neighbour_route(graph, stops)
    else:
        order, distance, path = [DEPOT, DEPOT], 0.0, [DEPOT]
    route_ms = (time.perf_counter() - t2) * 1000

    # distance of each leg, for the itinerary
    legs = []
    road = {n: dijkstra(graph, n)[0] for n in order[:-1]}
    for i in range(len(order) - 1):
        a, b = order[i], order[i + 1]
        legs.append({"from": a, "to": b, "km": round(road[a][b], 2),
                     "parcels": [p.id for p in chosen if p.dest == b]})

    # parcels waiting at each stop (for the map tooltips)
    stop_parcels = {}
    for p in chosen:
        stop_parcels.setdefault(str(p.dest), []).append(p.id)

    layout = data["layout"]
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

    total_ms = sort_ms + knapsack_ms + route_ms
    return {
        "dataset": dataset_id,
        "datasetLabel": spec["label"],
        "capacity": capacity,
        "timing": {"sort": round(sort_ms, 2), "knapsack": round(knapsack_ms, 2),
                   "route": round(route_ms, 2), "total": round(total_ms, 2)},
        "totals": {
            "parcels": len(parcels), "nodes": len(graph), "edges": len(edges),
            "selected": len(chosen), "left": len(left),
            "weightLoaded": loaded, "bestScore": best,
            "stops": max(0, len(order) - 2), "distance": round(distance, 2),
            "dpCells": len(parcels) * (capacity + 1),
        },
        "sorted": [_parcel_json(p) for p in sorted_parcels],
        "chosen": [p.id for p in chosen],
        "left": [p.id for p in left],
        "scoreByParcel": {p.id: p.score for p in sorted_parcels},
        "route": {
            "order": order,
            "path": path,
            "legs": legs,
            "distance": round(distance, 2),
            "stopParcels": stop_parcels,
        },
        "graph": {"nodes": nodes, "edges": edges, "depot": DEPOT},
        "dp": _dp_preview(sorted_parcels, dp, capacity),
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
    server_version = "CourierPlanner/1.0"

    # -- helpers --------------------------------------------------------
    def _send(self, status, body, content_type):
        if isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _json(self, status, payload):
        self._send(status, json.dumps(payload), "application/json; charset=utf-8")

    def _error(self, status, message):
        self._json(status, {"error": message})

    def log_message(self, fmt, *args):        # quieter, tidier console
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

        return self._static(path)

    def do_POST(self):
        path = urlparse(self.path).path
        if path != "/api/plan":
            return self._error(404, "not found")

        try:
            length = int(self.headers.get("Content-Length") or 0)
            raw = self.rfile.read(length) if length else b"{}"
            payload = json.loads(raw.decode("utf-8") or "{}")
            if not isinstance(payload, dict):
                raise ValueError("request body must be a JSON object")
            dataset = str(payload.get("dataset", "small"))
            capacity = int(payload.get("capacity", DATASETS.get(dataset, {}).get("defaultCapacity", 20)))
        except (ValueError, TypeError, KeyError) as exc:
            return self._error(400, "invalid request: %s" % exc)

        if dataset not in DATASETS:
            return self._error(400, "invalid request: unknown dataset %r" % dataset)

        try:
            return self._json(200, build_plan(dataset, capacity))
        except ValueError as exc:
            return self._error(400, str(exc))
        except Exception as exc:                       # keep the server alive
            import traceback
            traceback.print_exc()
            return self._error(500, "planning failed: %s" % exc)

    # -- static files ---------------------------------------------------
    def _static(self, path):
        if path in ("", "/"):
            path = "/index.html"
        rel = path.lstrip("/")
        full = os.path.normpath(os.path.join(WEB_DIR, rel))
        if not full.startswith(WEB_DIR + os.sep) or not os.path.isfile(full):
            return self._error(404, "not found")
        ext = os.path.splitext(full)[1].lower()
        ctype = CONTENT_TYPES.get(ext) or mimetypes.guess_type(full)[0] or "application/octet-stream"
        with open(full, "rb") as fh:
            self._send(200, fh.read(), ctype)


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
