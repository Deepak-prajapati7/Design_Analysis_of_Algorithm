/* Mini-Courier Planner - full-stack interactive controller */
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);

  const el = {
    tabBtnPlanner: $("tabBtnPlanner"),
    tabBtnBenchmarks: $("tabBtnBenchmarks"),
    tabPlanner: $("tabPlanner"),
    tabBenchmarks: $("tabBenchmarks"),

    dataset: $("dataset"),
    datasetHint: $("datasetHint"),
    modeSingle: $("modeSingle"),
    modeMulti: $("modeMulti"),
    capacity: $("capacity"),
    capacityValue: $("capacityValue"),
    capacityNumber: $("capacityNumber"),
    planBtn: $("planBtn"),
    resetBtn: $("resetBtn"),
    status: $("statusPill"),
    banner: $("banner"),

    tripStrip: $("tripStrip"),
    tripTabs: $("tripTabs"),
    fleetStats: $("fleetStats"),

    kpiSelected: $("kpiSelected"),
    kpiSelectedSub: $("kpiSelectedSub"),
    kpiWeight: $("kpiWeight"),
    kpiWeightSub: $("kpiWeightSub"),
    kpiScore: $("kpiScore"),
    kpiDistance: $("kpiDistance"),
    kpiDistanceSub: $("kpiDistanceSub"),
    kpiTime: $("kpiTime"),
    kpiTimeSub: $("kpiTimeSub"),

    mapWrap: $("mapWrap"),
    map: $("map"),
    mapEmpty: $("mapEmpty"),
    toggleWeights: $("toggleWeights"),
    toggleAllRoads: $("toggleAllRoads"),
    animateBtn: $("animateBtn"),
    zoomIn: $("zoomIn"),
    zoomOut: $("zoomOut"),
    zoomReset: $("zoomReset"),
    pathInspector: $("pathInspector"),

    routeSummary: $("routeSummary"),
    itinerary: $("itinerary"),

    toggleAddFormBtn: $("toggleAddFormBtn"),
    addParcelForm: $("addParcelForm"),
    newId: $("newId"),
    newWeight: $("newWeight"),
    newPriority: $("newPriority"),
    newDeadline: $("newDeadline"),
    newDest: $("newDest"),
    parcelSearch: $("parcelSearch"),
    parcelBody: document.querySelector("#parcelTable tbody"),

    dpTable: $("dpTable"),
    dpSummary: $("dpSummary"),
    dpInspect: $("dpInspect"),
    dpNote: $("dpNote"),

    runBenchBtn: $("runBenchBtn"),
    checksGrid: $("checksGrid"),
    chartsGrid: $("chartsGrid"),
    benchReportLog: $("benchReportLog"),
    sampleRunLog: $("sampleRunLog"),
  };

  const state = {
    apiBase: "",
    datasets: [],
    mode: "single",
    busy: false,
    customParcels: null,
    datasetNodes: [],
    planData: null,
    activeTripIndex: 0,
    parcelFilter: "all",
    searchQuery: "",
    highlightedLegIndex: null,
    inspectedPath: null,
    baseViewBox: null,
    viewBox: null,
    animId: null,
    benchmarksLoaded: false,
  };

  const setStatus = (text, cls) => {
    el.status.textContent = text;
    el.status.className = "status" + (cls ? " " + cls : "");
  };

  const showError = (msg) => {
    el.banner.textContent = msg;
    el.banner.hidden = false;
  };
  const clearError = () => { el.banner.hidden = true; };

  const fmt = (n, d = 0) =>
    Number(n).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });

  async function api(path, options, baseOverride) {
    const base = baseOverride !== undefined ? baseOverride : state.apiBase;
    const res = await fetch(base + path, options);
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (_e) { /* non-json */ }
    if (!res.ok) {
      throw new Error((data && data.error) || "request failed (" + res.status + ")");
    }
    if (data === null) throw new Error("server returned an unreadable response");
    return data;
  }

  async function resolveApiBase() {
    const candidates = window.location.protocol === "file:"
      ? ["http://127.0.0.1:8000", "http://localhost:8000"]
      : ["", "http://127.0.0.1:8000", "http://localhost:8000"];

    for (const base of candidates) {
      try {
        const health = await api("/api/health", undefined, base);
        if (health && health.ok) {
          state.apiBase = base;
          return;
        }
      } catch (_err) {
        // try next candidate
      }
    }
    throw new Error('Could not find running backend on current origin or port 8000');
  }

  /* ---------------- tabs ---------------- */
  function switchTab(tab) {
    const isPlanner = tab === "planner";
    el.tabBtnPlanner.classList.toggle("active", isPlanner);
    el.tabBtnBenchmarks.classList.toggle("active", !isPlanner);
    el.tabBtnPlanner.setAttribute("aria-selected", String(isPlanner));
    el.tabBtnBenchmarks.setAttribute("aria-selected", String(!isPlanner));
    el.tabPlanner.hidden = !isPlanner;
    el.tabBenchmarks.hidden = isPlanner;
    if (!isPlanner && !state.benchmarksLoaded) {
      loadBenchmarks();
    }
  }

  /* ---------------- capacity & dataset controls ---------------- */
  function syncCapacity(value, source) {
    const sliderMax = Number(el.capacity.max) || 100;
    const hardMax = Number(el.capacityNumber.max) || 2000;
    let v = Math.round(Number(value));
    if (!Number.isFinite(v)) v = 20;
    v = Math.min(Math.max(v, 1), hardMax);

    if (source !== "range") el.capacity.value = String(Math.min(v, sliderMax));
    if (source !== "number") el.capacityNumber.value = String(v);
    el.capacityValue.textContent = fmt(v) + " kg";

    const pct = ((Math.min(v, sliderMax) - 1) / Math.max(sliderMax - 1, 1)) * 100;
    el.capacity.style.setProperty("--fill", pct + "%");
    return v;
  }

  function currentDataset() {
    return state.datasets.find((d) => d.id === el.dataset.value) || state.datasets[0] || null;
  }

  function applyDataset() {
    const spec = currentDataset();
    if (!spec) return;
    state.customParcels = null;
    state.inspectedPath = null;
    state.highlightedLegIndex = null;
    state.baseViewBox = null;
    state.viewBox = null;
    el.resetBtn.hidden = true;
    el.datasetHint.textContent = fmt(spec.parcels) + " parcels · " + fmt(spec.nodes) + " junctions";
    el.capacity.max = String(Math.max(100, spec.defaultCapacity * 4));
    el.capacityNumber.max = "2000";
    el.toggleWeights.checked = spec.nodes <= 60;
    el.toggleAllRoads.checked = spec.nodes <= 200;
    syncCapacity(spec.defaultCapacity, "dataset");
    clearError();
  }

  function activeTripPayload() {
    const d = state.planData;
    if (!d) return null;
    if (d.mode === "multi" && d.trips && d.trips.length) {
      const idx = Math.min(state.activeTripIndex, d.trips.length - 1);
      const t = d.trips[idx];
      return {
        isMulti: true,
        tripNumber: t.tripNumber,
        totals: t.totals,
        chosen: t.chosen,
        left: t.left,
        route: t.route,
        dp: t.dp,
        timing: t.timing,
      };
    }
    return {
      isMulti: false,
      tripNumber: 1,
      totals: d.totals,
      chosen: d.chosen,
      left: d.left,
      route: d.route,
      dp: d.dp,
      timing: d.timing,
    };
  }

  /* ---------------- multi-trip strip ---------------- */
  function renderTripStrip() {
    const d = state.planData;
    if (!d || d.mode !== "multi" || !d.trips.length) {
      el.tripStrip.hidden = true;
      return;
    }
    el.tripStrip.hidden = false;
    el.tripTabs.textContent = "";
    d.trips.forEach((t, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "trip-pill" + (idx === state.activeTripIndex ? " active" : "");
      btn.textContent = "Trip " + t.tripNumber + " (" + t.totals.selected + "p · " + fmt(t.totals.distance, 0) + " km)";
      btn.addEventListener("click", () => {
        state.activeTripIndex = idx;
        state.highlightedLegIndex = null;
        stopAnimation();
        renderAllActiveTrip();
      });
      el.tripTabs.appendChild(btn);
    });

    el.fleetStats.textContent = "";
    const parts = [
      ["Trips", fmt(d.totals.tripCount)],
      ["Delivered", fmt(d.totals.fleetSelected) + " / " + fmt(d.totals.parcels)],
      ["Fleet distance", fmt(d.totals.fleetDistance, 1) + " km"],
      ["Total score", fmt(d.totals.fleetScore)],
    ];
    parts.forEach(([k, v]) => {
      const span = document.createElement("span");
      span.appendChild(document.createTextNode(k + ": "));
      const strong = document.createElement("strong");
      strong.textContent = v;
      span.appendChild(strong);
      el.fleetStats.appendChild(span);
    });
    if (d.totals.unschedulable > 0) {
      const warn = document.createElement("span");
      warn.className = "fleet-warn";
      warn.textContent = fmt(d.totals.unschedulable) + " parcel(s) > " + fmt(d.capacity) + " kg capacity";
      el.fleetStats.appendChild(warn);
    }
  }

  /* ---------------- KPIs ---------------- */
  function renderKpis() {
    const d = state.planData;
    const active = activeTripPayload();
    if (!d || !active) return;

    const t = active.totals;
    el.kpiSelected.textContent = fmt(t.selected);
    el.kpiSelectedSub.textContent = active.isMulti
      ? "Trip " + active.tripNumber + " of " + d.totals.tripCount + " · " + fmt(t.left) + " remaining after"
      : "of " + fmt(d.totals.parcels) + " parcels · " + fmt(t.left) + " left behind";

    el.kpiWeight.textContent = fmt(t.weightLoaded) + " kg";
    el.kpiWeightSub.textContent = "capacity " + fmt(d.capacity) + " kg · " +
      fmt((t.weightLoaded / d.capacity) * 100, 0) + "% used";

    el.kpiScore.textContent = fmt(t.bestScore);
    el.kpiDistance.textContent = fmt(t.distance, 1) + " km";
    el.kpiDistanceSub.textContent = fmt(t.stops) + " stops · Dijkstra shortest roads";

    el.kpiTime.textContent = fmt(d.timing.total, 1) + " ms";
    el.kpiTimeSub.textContent = "sort " + fmt(d.timing.sort, 1) +
      " · pack " + fmt(d.timing.knapsack, 1) + " · route " + fmt(d.timing.route, 1);
  }

  /* ---------------- map ---------------- */
  function computeBaseViewBox(nodes) {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const n of nodes) {
      minX = Math.min(minX, n.x); maxX = Math.max(maxX, n.x);
      minY = Math.min(minY, n.y); maxY = Math.max(maxY, n.y);
    }
    const pad = 34;
    const w = Math.max(maxX - minX, 1);
    const h = Math.max(maxY - minY, 1);
    const targetRatio = 4 / 3;
    let vw = w + pad * 2;
    let vh = h + pad * 2;
    if (vw / vh > targetRatio) vh = vw / targetRatio;
    else vw = vh * targetRatio;
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    return { x: cx - vw / 2, y: cy - vh / 2, w: vw, h: vh };
  }

  function applyViewBox() {
    if (!state.viewBox) return;
    const vb = state.viewBox;
    el.map.setAttribute("viewBox", vb.x + " " + vb.y + " " + vb.w + " " + vb.h);
  }

  function zoomMap(factor, anchorXRatio = 0.5, anchorYRatio = 0.5) {
    if (!state.viewBox || !state.baseViewBox) return;
    const vb = state.viewBox;
    const newW = Math.min(Math.max(vb.w * factor, state.baseViewBox.w * 0.1), state.baseViewBox.w * 2);
    const newH = Math.min(Math.max(vb.h * factor, state.baseViewBox.h * 0.1), state.baseViewBox.h * 2);
    vb.x += (vb.w - newW) * anchorXRatio;
    vb.y += (vb.h - newH) * anchorYRatio;
    vb.w = newW;
    vb.h = newH;
    applyViewBox();
  }

  function renderMap() {
    const d = state.planData;
    const active = activeTripPayload();
    const svg = el.map;
    svg.textContent = "";
    if (!d || !active) return;

    const nodes = d.graph.nodes;
    if (!nodes.length) return;

    if (!state.baseViewBox) {
      state.baseViewBox = computeBaseViewBox(nodes);
      state.viewBox = { ...state.baseViewBox };
    }
    applyViewBox();

    const NS = "http://www.w3.org/2000/svg";
    const scale = Math.min(state.baseViewBox.w, state.baseViewBox.h);
    const nodeR = Math.max(scale * 0.0065, 2.2);
    const depotR = nodeR * 2.5;

    const pos = new Map();
    nodes.forEach((n) => pos.set(n.id, n));

    const showAllRoads = el.toggleAllRoads.checked;
    const showWeights = el.toggleWeights.checked && showAllRoads && d.graph.edges.length <= 80;

    if (showAllRoads) {
      const edgesG = document.createElementNS(NS, "g");
      for (const e of d.graph.edges) {
        const a = pos.get(e[0]), b = pos.get(e[1]);
        if (!a || !b) continue;
        const line = document.createElementNS(NS, "line");
        line.setAttribute("class", "edge");
        line.setAttribute("x1", a.x); line.setAttribute("y1", a.y);
        line.setAttribute("x2", b.x); line.setAttribute("y2", b.y);
        edgesG.appendChild(line);

        if (showWeights) {
          const wt = document.createElementNS(NS, "text");
          wt.setAttribute("class", "edge-weight");
          wt.setAttribute("x", ((a.x + b.x) / 2).toFixed(1));
          wt.setAttribute("y", ((a.y + b.y) / 2).toFixed(1));
          wt.textContent = String(e[2]);
          edgesG.appendChild(wt);
        }
      }
      svg.appendChild(edgesG);
    }

    // Active route polyline (full road path!)
    const routeIds = (active.route.path && active.route.path.length > 1)
      ? active.route.path
      : (active.route.order || []);
    const routeNodes = routeIds.map((id) => pos.get(id)).filter(Boolean);
    if (routeNodes.length > 1) {
      const poly = document.createElementNS(NS, "polyline");
      poly.setAttribute("class", "route-line");
      poly.setAttribute("points", routeNodes.map((p) => p.x + "," + p.y).join(" "));
      svg.appendChild(poly);
    }

    // Highlighted itinerary leg
    if (state.highlightedLegIndex !== null && active.route.legs[state.highlightedLegIndex]) {
      const leg = active.route.legs[state.highlightedLegIndex];
      const legNodes = (leg.path || [leg.from, leg.to]).map((id) => pos.get(id)).filter(Boolean);
      if (legNodes.length > 1) {
        const legPoly = document.createElementNS(NS, "polyline");
        legPoly.setAttribute("class", "leg-highlight");
        legPoly.setAttribute("points", legNodes.map((p) => p.x + "," + p.y).join(" "));
        svg.appendChild(legPoly);
      }
    }

    // Dijkstra inspected shortest path
    if (state.inspectedPath && state.inspectedPath.reachable && state.inspectedPath.path.length > 1) {
      const spNodes = state.inspectedPath.path.map((id) => pos.get(id)).filter(Boolean);
      if (spNodes.length > 1) {
        const spPoly = document.createElementNS(NS, "polyline");
        spPoly.setAttribute("class", "sp-line");
        spPoly.setAttribute("points", spNodes.map((p) => p.x + "," + p.y).join(" "));
        svg.appendChild(spPoly);
      }
    }

    // Background junctions (clickable for Dijkstra inspector)
    const showNodes = showAllRoads || nodes.length <= 200;
    if (showNodes) {
      const g = document.createElementNS(NS, "g");
      for (const n of nodes) {
        if (n.id === d.graph.depot) continue;
        const c = document.createElementNS(NS, "circle");
        c.setAttribute("class", "node");
        c.setAttribute("cx", n.x); c.setAttribute("cy", n.y);
        c.setAttribute("r", nodeR);
        c.dataset.nodeId = String(n.id);
        const title = document.createElementNS(NS, "title");
        title.textContent = "Junction " + n.id + " (click to trace Dijkstra path from Depot 0)";
        c.appendChild(title);
        g.appendChild(c);
      }
      svg.appendChild(g);
    }

    const stops = (active.route.order || []).filter(
      (id, i, arr) => id !== d.graph.depot && arr.indexOf(id) === i);

    const stopGroup = document.createElementNS(NS, "g");
    const labelStops = stops.length <= 45;
    stops.forEach((id, idx) => {
      const p = pos.get(id);
      if (!p) return;
      const c = document.createElementNS(NS, "circle");
      const isInspected = state.inspectedPath && state.inspectedPath.target === id;
      c.setAttribute("class", "stop-dot" + (isInspected ? " selected-node" : ""));
      c.setAttribute("cx", p.x); c.setAttribute("cy", p.y);
      c.setAttribute("r", nodeR * 2.1);
      c.dataset.nodeId = String(id);
      const parcels = active.route.stopParcels[String(id)] || [];
      const title = document.createElementNS(NS, "title");
      title.textContent = "Stop " + (idx + 1) + " · Node " + id + " · " + parcels.length + " parcel(s)" +
        (parcels.length ? "\n" + parcels.slice(0, 12).join(", ") + (parcels.length > 12 ? "…" : "") : "") +
        "\nClick to inspect Dijkstra shortest path";
      c.appendChild(title);
      stopGroup.appendChild(c);

      if (labelStops) {
        const t = document.createElementNS(NS, "text");
        t.setAttribute("class", "stop-label");
        t.setAttribute("x", p.x);
        t.setAttribute("y", p.y - nodeR * 3.1);
        t.textContent = (idx + 1) + " (#" + id + ")";
        stopGroup.appendChild(t);
      }
    });
    svg.appendChild(stopGroup);

    const depotNode = pos.get(d.graph.depot);
    if (depotNode) {
      const dep = document.createElementNS(NS, "circle");
      dep.setAttribute("class", "depot-dot");
      dep.setAttribute("cx", depotNode.x); dep.setAttribute("cy", depotNode.y);
      dep.setAttribute("r", depotR);
      dep.dataset.nodeId = String(d.graph.depot);
      const title = document.createElementNS(NS, "title");
      title.textContent = "Depot (node 0)";
      dep.appendChild(title);
      svg.appendChild(dep);

      const t = document.createElementNS(NS, "text");
      t.setAttribute("class", "stop-label");
      t.setAttribute("x", depotNode.x);
      t.setAttribute("y", depotNode.y - depotR * 1.8);
      t.textContent = "DEPOT";
      svg.appendChild(t);
    }

    el.mapEmpty.hidden = stops.length > 0;
  }

  async function inspectShortestPath(targetNodeId) {
    if (!state.planData) return;
    try {
      const res = await api("/api/shortest-path", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          dataset: state.planData.dataset,
          source: state.planData.graph.depot,
          target: targetNodeId,
        }),
      });
      state.inspectedPath = res;
      el.pathInspector.textContent = "";
      const left = document.createElement("span");
      if (!res.reachable) {
        left.textContent = "Node " + res.target + " is unreachable from Depot " + res.source + ".";
      } else {
        const strong = document.createElement("strong");
        strong.textContent = "Dijkstra Depot " + res.source + " → Node " + res.target + ": " + fmt(res.distance, 1) + " km";
        left.appendChild(strong);
        left.appendChild(document.createTextNode("  ·  road path: " + res.path.join(" → ")));
      }
      const clearBtn = document.createElement("button");
      clearBtn.type = "button";
      clearBtn.className = "btn-sm";
      clearBtn.textContent = "Clear";
      clearBtn.addEventListener("click", () => {
        state.inspectedPath = null;
        el.pathInspector.innerHTML = '<span class="muted">Dijkstra inspector: click any junction on the map to compute its shortest road path from Depot 0.</span>';
        renderMap();
      });
      el.pathInspector.appendChild(left);
      el.pathInspector.appendChild(clearBtn);
      renderMap();
    } catch (err) {
      showError(err.message);
    }
  }

  /* ---------------- van animation ---------------- */
  function stopAnimation() {
    if (state.animId !== null) {
      cancelAnimationFrame(state.animId);
      state.animId = null;
    }
    const old = el.map.querySelector(".van-marker");
    if (old) old.remove();
    el.animateBtn.classList.remove("active");
    el.animateBtn.querySelector("span").textContent = "Animate";
  }

  function startAnimation() {
    if (state.animId !== null) {
      stopAnimation();
      return;
    }
    const d = state.planData;
    const active = activeTripPayload();
    if (!d || !active || !active.route.path || active.route.path.length < 2) return;

    const pos = new Map();
    d.graph.nodes.forEach((n) => pos.set(n.id, n));
    const pts = active.route.path.map((id) => pos.get(id)).filter(Boolean);
    if (pts.length < 2) return;

    const segs = [];
    let totalLen = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const dx = pts[i + 1].x - pts[i].x;
      const dy = pts[i + 1].y - pts[i].y;
      const len = Math.hypot(dx, dy);
      if (len > 0) {
        segs.push({ a: pts[i], b: pts[i + 1], len, start: totalLen });
        totalLen += len;
      }
    }
    if (!segs.length) return;

    const NS = "http://www.w3.org/2000/svg";
    const scale = Math.min(state.baseViewBox.w, state.baseViewBox.h);
    const marker = document.createElementNS(NS, "circle");
    marker.setAttribute("class", "van-marker");
    marker.setAttribute("r", String(Math.max(scale * 0.015, 4.2)));
    marker.setAttribute("cx", pts[0].x);
    marker.setAttribute("cy", pts[0].y);
    el.map.appendChild(marker);

    el.animateBtn.classList.add("active");
    el.animateBtn.querySelector("span").textContent = "Stop";

    const durationMs = Math.min(Math.max(segs.length * 450, 2500), 9000);
    const t0 = performance.now();

    function tick(now) {
      const progress = Math.min((now - t0) / durationMs, 1);
      const dist = progress * totalLen;
      let seg = segs[segs.length - 1];
      for (const s of segs) {
        if (dist <= s.start + s.len) { seg = s; break; }
      }
      const local = seg.len ? (dist - seg.start) / seg.len : 1;
      marker.setAttribute("cx", String(seg.a.x + (seg.b.x - seg.a.x) * local));
      marker.setAttribute("cy", String(seg.a.y + (seg.b.y - seg.a.y) * local));
      if (progress < 1) {
        state.animId = requestAnimationFrame(tick);
      } else {
        stopAnimation();
      }
    }
    state.animId = requestAnimationFrame(tick);
  }

  /* ---------------- itinerary ---------------- */
  function renderItinerary() {
    const d = state.planData;
    const active = activeTripPayload();
    const list = el.itinerary;
    list.textContent = "";
    if (!d || !active) return;

    const legs = active.route.legs || [];
    if (!legs.length) {
      const li = document.createElement("li");
      li.className = "empty";
      li.textContent = "Nothing fits in this trip capacity, so there is no route to drive.";
      list.appendChild(li);
      el.routeSummary.textContent = "0 stops · 0 km";
      return;
    }

    const start = document.createElement("li");
    start.className = "depot";
    const startDot = document.createElement("span");
    startDot.className = "dot";
    const startBody = document.createElement("div");
    const startTitle = document.createElement("p");
    startTitle.className = "tl-title";
    startTitle.textContent = "Depot · node " + d.graph.depot;
    const startSub = document.createElement("p");
    startSub.className = "tl-sub";
    startSub.textContent = fmt(active.totals.selected) + " parcels loaded · " + fmt(active.totals.weightLoaded) + " kg";
    startBody.append(startTitle, startSub);
    const startKm = document.createElement("span");
    startKm.className = "tl-km";
    startKm.textContent = "start";
    start.append(startDot, startBody, startKm);
    list.appendChild(start);

    legs.forEach((leg, idx) => {
      const li = document.createElement("li");
      if (state.highlightedLegIndex === idx) li.className = "active-leg";

      const dot = document.createElement("span");
      dot.className = "dot";

      const body = document.createElement("div");
      const title = document.createElement("p");
      title.className = "tl-title";
      title.textContent = leg.to === d.graph.depot ? "Return to Depot · node " + leg.to : "Stop " + (idx + 1) + " · node " + leg.to;

      const sub = document.createElement("p");
      sub.className = "tl-sub";
      const parcels = leg.parcels || [];
      sub.textContent = leg.to === d.graph.depot
        ? "trip complete"
        : (parcels.length ? "deliver " + parcels.join(", ") : "pass through junction");

      body.append(title, sub);
      if (leg.path && leg.path.length > 2) {
        const pathEl = document.createElement("p");
        pathEl.className = "tl-path";
        pathEl.textContent = "via " + leg.path.join(" → ");
        body.appendChild(pathEl);
      }

      const km = document.createElement("span");
      km.className = "tl-km";
      km.textContent = "+" + fmt(leg.km, 1) + " km";

      li.append(dot, body, km);
      li.addEventListener("mouseenter", () => {
        state.highlightedLegIndex = idx;
        renderMap();
      });
      li.addEventListener("mouseleave", () => {
        state.highlightedLegIndex = null;
        renderMap();
      });
      li.addEventListener("click", () => {
        state.highlightedLegIndex = state.highlightedLegIndex === idx ? null : idx;
        renderItinerary();
        renderMap();
      });
      list.appendChild(li);
    });

    el.routeSummary.textContent =
      fmt(active.totals.stops) + " stops · " + fmt(active.route.distance, 1) + " km total";
  }

  /* ---------------- parcels table ---------------- */
  function renderParcels() {
    const d = state.planData;
    const active = activeTripPayload();
    const body = el.parcelBody;
    body.textContent = "";
    if (!d || !active) return;

    const activeChosen = new Set(active.chosen);
    const unschedulable = new Set(d.unschedulable || []);
    const tripAssign = d.tripAssignment || {};
    const q = state.searchQuery.trim().toLowerCase();

    const frag = document.createDocumentFragment();
    let shown = 0;

    d.sorted.forEach((p, i) => {
      const loadedActive = activeChosen.has(p.id);
      const assignedTrip = tripAssign[p.id];
      const isTooHeavy = unschedulable.has(p.id);

      if (state.parcelFilter === "loaded" && !loadedActive) return;
      if (state.parcelFilter === "left" && loadedActive) return;
      if (q && !p.id.toLowerCase().includes(q) && !String(p.dest).includes(q)) return;
      shown++;

      const tr = document.createElement("tr");
      if (loadedActive) tr.className = "loaded";

      const cells = [
        String(i + 1),
        p.id,
        fmt(p.weight) + " kg",
        String(p.priority),
        fmt(p.deadline) + " h",
        fmt(p.score),
        String(p.dest),
      ];

      cells.forEach((val, cIdx) => {
        const td = document.createElement("td");
        if (cIdx === 1) {
          const strong = document.createElement("strong");
          strong.textContent = val;
          td.appendChild(strong);
        } else {
          td.textContent = val;
        }
        tr.appendChild(td);
      });

      const tdStatus = document.createElement("td");
      const tag = document.createElement("span");
      if (isTooHeavy) {
        tag.className = "tag warn";
        tag.textContent = "too heavy";
      } else if (loadedActive) {
        tag.className = "tag on";
        tag.textContent = active.isMulti ? "trip " + active.tripNumber : "loaded";
      } else if (d.mode === "multi" && assignedTrip) {
        tag.className = "tag off";
        tag.textContent = "trip " + assignedTrip;
      } else {
        tag.className = "tag off";
        tag.textContent = "next trip";
      }
      tdStatus.appendChild(tag);
      tr.appendChild(tdStatus);

      const tdAction = document.createElement("td");
      if (d.sorted.length > 1) {
        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "row-del";
        delBtn.title = "Remove " + p.id + " and re-plan";
        delBtn.setAttribute("aria-label", "Remove parcel " + p.id);
        delBtn.textContent = "×";
        delBtn.addEventListener("click", () => removeParcel(p.id));
        tdAction.appendChild(delBtn);
      }
      tr.appendChild(tdAction);

      frag.appendChild(tr);
    });

    if (!shown) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 9;
      td.className = "empty";
      td.textContent = "No parcels match your filter.";
      tr.appendChild(td);
      frag.appendChild(tr);
    }

    body.appendChild(frag);
  }

  /* ---------------- DP table ---------------- */
  function renderDp() {
    const active = activeTripPayload();
    const table = el.dpTable;
    table.textContent = "";
    if (!active || !active.dp || !active.dp.rows.length) {
      el.dpSummary.textContent = "–";
      return;
    }

    const dp = active.dp;
    const traceMap = new Map();
    (dp.trace || []).forEach((step) => {
      traceMap.set(step.rowIndex + ":" + step.col, step);
    });

    const head = document.createElement("thead");
    const hr = document.createElement("tr");
    const corner = document.createElement("th");
    corner.textContent = "parcel \\ w";
    hr.appendChild(corner);
    for (let w = 0; w <= dp.capacityShown; w++) {
      const th = document.createElement("th");
      th.textContent = String(w);
      hr.appendChild(th);
    }
    head.appendChild(hr);
    table.appendChild(head);

    const body = document.createElement("tbody");
    dp.rows.forEach((row) => {
      const tr = document.createElement("tr");
      const tdLabel = document.createElement("td");
      tdLabel.textContent = row.label;
      tr.appendChild(tdLabel);

      row.values.forEach((v, w) => {
        const td = document.createElement("td");
        td.textContent = String(v);
        const step = traceMap.get(row.rowIndex + ":" + w);
        if (step) {
          td.className = step.taken ? "dp-taken" : "dp-skip";
        }
        td.addEventListener("mouseenter", () => {
          if (step) {
            el.dpInspect.textContent = step.taken
              ? "dp[" + step.parcelId + "][" + w + "] = " + step.val +
                " · TOOK " + step.parcelId + " (+" + step.score + " from w=" + step.prevCol + " [" + step.prevVal + "] > skip " + step.skipVal + ")"
              : "dp[" + step.parcelId + "][" + w + "] = " + step.val + " · SKIPPED " + step.parcelId;
          } else {
            el.dpInspect.textContent = row.rowIndex === 0
              ? "dp[0][" + w + "] = 0 (base case)"
              : "dp[" + row.label + "][" + w + "] = " + v + " (weight " + row.weight + " kg, score " + row.score + ")";
          }
        });
        tr.appendChild(td);
      });
      body.appendChild(tr);
    });
    table.appendChild(body);

    el.dpSummary.textContent =
      fmt(dp.totalRows) + " rows × " + fmt(dp.totalCols) + " capacity columns";
    el.dpNote.textContent = dp.truncated
      ? "Preview shows " + dp.rows.length + " of " + fmt(dp.totalRows) +
        " rows and capacities 0–" + dp.capacityShown + " of " + fmt(dp.totalCols - 1) +
        ". Full DP runs on the Python backend."
      : "Complete DP table with backtracking path highlighted from bottom-right optimum.";
  }

  /* ---------------- custom parcel editing ---------------- */
  function ensureCustomParcels() {
    if (state.customParcels !== null) return;
    if (state.planData && state.planData.sorted) {
      state.customParcels = state.planData.sorted.map((p) => ({
        id: p.id, weight: p.weight, priority: p.priority, deadline: p.deadline, dest: p.dest,
      }));
    }
  }

  function removeParcel(parcelId) {
    ensureCustomParcels();
    if (!state.customParcels || state.customParcels.length <= 1) return;
    state.customParcels = state.customParcels.filter((p) => p.id !== parcelId);
    el.resetBtn.hidden = false;
    runPlan();
  }

  function addParcel(e) {
    e.preventDefault();
    ensureCustomParcels();
    const id = el.newId.value.trim();
    if (!id) return;
    const item = {
      id,
      weight: Number(el.newWeight.value),
      priority: Number(el.newPriority.value),
      deadline: Number(el.newDeadline.value),
      dest: Number(el.newDest.value),
    };
    state.customParcels.push(item);
    el.resetBtn.hidden = false;
    // Suggest next parcel ID
    const match = id.match(/^([A-Za-z]*)(\d+)$/);
    if (match) {
      el.newId.value = match[1] + (Number(match[2]) + 1);
    } else {
      el.newId.value = "";
    }
    runPlan();
  }

  /* ---------------- plan execution ---------------- */
  function renderAllActiveTrip() {
    renderTripStrip();
    renderKpis();
    renderMap();
    renderItinerary();
    renderParcels();
    renderDp();
  }

  async function runPlan() {
    if (state.busy) return;
    const dataset = el.dataset.value;
    if (!dataset) return;
    const capacity = syncCapacity(el.capacityNumber.value, "number");

    stopAnimation();
    state.busy = true;
    el.planBtn.disabled = true;
    el.planBtn.textContent = "Planning…";
    setStatus("planning…", "busy");
    clearError();

    try {
      const payload = { dataset, capacity, mode: state.mode };
      if (state.customParcels !== null) {
        payload.parcels = state.customParcels;
      }
      const data = await api("/api/plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      state.planData = data;
      state.activeTripIndex = 0;
      state.highlightedLegIndex = null;
      if (data.graph && data.graph.nodes) {
        const maxNode = Math.max(...data.graph.nodes.map((n) => n.id));
        el.newDest.max = String(maxNode);
      }
      renderAllActiveTrip();
      setStatus("ready · " + data.datasetLabel);
    } catch (err) {
      showError(err.message);
      setStatus("error", "err");
    } finally {
      state.busy = false;
      el.planBtn.disabled = false;
      el.planBtn.textContent = "Run plan";
    }
  }

  /* ---------------- benchmarks & verification ---------------- */
  async function loadBenchmarks() {
    try {
      const data = await api("/api/benchmarks");
      state.benchmarksLoaded = true;
      el.benchReportLog.textContent = data.reportText || "No benchmark_results.txt found.";
      el.sampleRunLog.textContent = data.sampleText || "No sample_run_output.txt found.";

      el.chartsGrid.textContent = "";
      if (data.charts && data.charts.length) {
        data.charts.forEach((c) => {
          const card = document.createElement("article");
          card.className = "chart-card";
          const img = document.createElement("img");
          img.src = state.apiBase + c.url;
          img.alt = c.title;
          img.loading = "lazy";
          const h3 = document.createElement("h3");
          h3.textContent = c.title;
          const p = document.createElement("p");
          p.textContent = c.description;
          card.append(img, h3, p);
          el.chartsGrid.appendChild(card);
        });
      } else {
        el.chartsGrid.innerHTML = '<div class="empty">No PNG charts found in outputs/. Run benchmark.py to generate them.</div>';
      }
      await runCorrectnessSuite();
    } catch (err) {
      showError("Could not load benchmarks: " + err.message);
    }
  }

  async function runCorrectnessSuite() {
    el.runBenchBtn.disabled = true;
    el.runBenchBtn.textContent = "Running tests…";
    try {
      const res = await api("/api/benchmarks/run", { method: "POST", body: "{}" });
      el.checksGrid.textContent = "";
      res.checks.forEach((c) => {
        const card = document.createElement("article");
        card.className = "check-card";
        const head = document.createElement("div");
        head.className = "check-head";
        const h3 = document.createElement("h3");
        h3.textContent = c.name;
        const badge = document.createElement("span");
        badge.className = "tag " + (c.passed ? "on" : "warn");
        badge.textContent = c.passed ? "PASS" : "FAIL";
        head.append(h3, badge);

        const meta = document.createElement("p");
        meta.className = "check-meta";
        meta.textContent = c.oracle + " · " + c.cases;

        const detail = document.createElement("p");
        detail.className = "check-detail";
        detail.textContent = c.detail + " (" + fmt(c.ms, 1) + " ms)";

        card.append(head, meta, detail);
        el.checksGrid.appendChild(card);
      });
    } catch (err) {
      showError("Correctness test failed: " + err.message);
    } finally {
      el.runBenchBtn.disabled = false;
      el.runBenchBtn.textContent = "Run correctness tests";
    }
  }

  /* ---------------- map interaction (click node, pan, wheel zoom) ---------------- */
  let dragState = null;
  el.map.addEventListener("pointerdown", (e) => {
    if (e.target.dataset && e.target.dataset.nodeId !== undefined) return;
    if (!state.viewBox) return;
    dragState = { x: e.clientX, y: e.clientY, vx: state.viewBox.x, vy: state.viewBox.y };
    el.mapWrap.classList.add("dragging");
    el.map.setPointerCapture(e.pointerId);
  });

  el.map.addEventListener("pointermove", (e) => {
    if (!dragState || !state.viewBox) return;
    const rect = el.map.getBoundingClientRect();
    const dx = ((e.clientX - dragState.x) / Math.max(rect.width, 1)) * state.viewBox.w;
    const dy = ((e.clientY - dragState.y) / Math.max(rect.height, 1)) * state.viewBox.h;
    state.viewBox.x = dragState.vx - dx;
    state.viewBox.y = dragState.vy - dy;
    applyViewBox();
  });

  const endDrag = () => {
    dragState = null;
    el.mapWrap.classList.remove("dragging");
  };
  el.map.addEventListener("pointerup", endDrag);
  el.map.addEventListener("pointercancel", endDrag);

  el.map.addEventListener("click", (e) => {
    const nodeId = e.target.dataset && e.target.dataset.nodeId;
    if (nodeId !== undefined) {
      inspectShortestPath(Number(nodeId));
    }
  });

  el.mapWrap.addEventListener("wheel", (e) => {
    if (!state.viewBox) return;
    e.preventDefault();
    const rect = el.map.getBoundingClientRect();
    const rx = (e.clientX - rect.left) / Math.max(rect.width, 1);
    const ry = (e.clientY - rect.top) / Math.max(rect.height, 1);
    zoomMap(e.deltaY < 0 ? 0.85 : 1.18, rx, ry);
  }, { passive: false });

  /* ---------------- wiring ---------------- */
  el.tabBtnPlanner.addEventListener("click", () => switchTab("planner"));
  el.tabBtnBenchmarks.addEventListener("click", () => switchTab("benchmarks"));

  [el.modeSingle, el.modeMulti].forEach((btn) => {
    btn.addEventListener("click", () => {
      state.mode = btn.dataset.mode;
      el.modeSingle.classList.toggle("active", state.mode === "single");
      el.modeMulti.classList.toggle("active", state.mode === "multi");
      runPlan();
    });
  });

  el.capacity.addEventListener("input", () => syncCapacity(el.capacity.value, "range"));
  el.capacityNumber.addEventListener("input", () => syncCapacity(el.capacityNumber.value, "number"));
  el.capacityNumber.addEventListener("change", () => syncCapacity(el.capacityNumber.value, "number"));
  el.dataset.addEventListener("change", () => { applyDataset(); runPlan(); });
  el.planBtn.addEventListener("click", runPlan);
  el.capacityNumber.addEventListener("keydown", (e) => { if (e.key === "Enter") runPlan(); });
  el.resetBtn.addEventListener("click", () => {
    state.customParcels = null;
    el.resetBtn.hidden = true;
    runPlan();
  });

  el.toggleWeights.addEventListener("change", renderMap);
  el.toggleAllRoads.addEventListener("change", renderMap);
  el.animateBtn.addEventListener("click", startAnimation);
  el.zoomIn.addEventListener("click", () => zoomMap(0.8));
  el.zoomOut.addEventListener("click", () => zoomMap(1.25));
  el.zoomReset.addEventListener("click", () => {
    if (state.baseViewBox) {
      state.viewBox = { ...state.baseViewBox };
      applyViewBox();
    }
  });

  el.toggleAddFormBtn.addEventListener("click", () => {
    el.addParcelForm.hidden = !el.addParcelForm.hidden;
    if (!el.addParcelForm.hidden && state.planData) {
      el.newId.value = "P" + (state.planData.sorted.length + 1);
      el.newId.focus();
    }
  });
  el.addParcelForm.addEventListener("submit", addParcel);

  el.parcelSearch.addEventListener("input", () => {
    state.searchQuery = el.parcelSearch.value;
    renderParcels();
  });

  document.querySelectorAll(".filter-pills .pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      document.querySelectorAll(".filter-pills .pill").forEach((p) => p.classList.remove("active"));
      pill.classList.add("active");
      state.parcelFilter = pill.dataset.filter;
      renderParcels();
    });
  });

  el.runBenchBtn.addEventListener("click", runCorrectnessSuite);

  async function boot() {
    setStatus("connecting…", "busy");
    try {
      await resolveApiBase();
      state.datasets = await api("/api/datasets");
      el.dataset.textContent = "";
      for (const d of state.datasets) {
        const opt = document.createElement("option");
        opt.value = d.id;
        opt.textContent = d.label;
        el.dataset.appendChild(opt);
      }
      if (!state.datasets.length) throw new Error("no data sets are available on the server");
      applyDataset();
      await runPlan();
    } catch (err) {
      setStatus("offline", "err");
      showError("Could not reach the planner API: " + err.message +
        '. Start it with "python3 server.py" inside the courier folder.');
    }
  }

  boot();
})();
