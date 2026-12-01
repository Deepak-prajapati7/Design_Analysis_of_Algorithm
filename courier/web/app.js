/* Mini-Courier Planner - front-end controller */
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);

  const el = {
    dataset: $("dataset"),
    datasetHint: $("datasetHint"),
    capacity: $("capacity"),
    capacityValue: $("capacityValue"),
    capacityNumber: $("capacityNumber"),
    planBtn: $("planBtn"),
    status: $("statusPill"),
    banner: $("banner"),
    map: $("map"),
    mapEmpty: $("mapEmpty"),
    routeSummary: $("routeSummary"),
    itinerary: $("itinerary"),
    parcelBody: document.querySelector("#parcelTable tbody"),
    dpTable: $("dpTable"),
    dpSummary: $("dpSummary"),
    dpNote: $("dpNote"),
    kpiSelected: $("kpiSelected"),
    kpiSelectedSub: $("kpiSelectedSub"),
    kpiWeight: $("kpiWeight"),
    kpiWeightSub: $("kpiWeightSub"),
    kpiScore: $("kpiScore"),
    kpiDistance: $("kpiDistance"),
    kpiDistanceSub: $("kpiDistanceSub"),
    kpiTime: $("kpiTime"),
    kpiTimeSub: $("kpiTimeSub"),
  };

  let datasets = [];
  let busy = false;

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

  async function api(path, options) {
    const res = await fetch(path, options);
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (e) { /* not json */ }
    if (!res.ok) {
      throw new Error((data && data.error) || "request failed (" + res.status + ")");
    }
    if (data === null) throw new Error("server returned an unreadable response");
    return data;
  }

  /* ---------------- capacity controls ---------------- */
  function syncCapacity(value, source) {
    const max = Number(el.capacity.max) || 100;
    let v = Math.round(Number(value));
    if (!Number.isFinite(v)) v = 20;
    v = Math.min(Math.max(v, 1), Math.max(max, 1));

    if (source !== "range") el.capacity.value = String(Math.min(v, max));
    if (source !== "number") el.capacityNumber.value = String(v);
    el.capacityValue.textContent = fmt(v) + " kg";

    const pct = ((Math.min(v, max) - 1) / Math.max(max - 1, 1)) * 100;
    el.capacity.style.setProperty("--fill", pct + "%");
    return v;
  }

  function currentDataset() {
    return datasets.find((d) => d.id === el.dataset.value) || datasets[0] || null;
  }

  function applyDataset() {
    const spec = currentDataset();
    if (!spec) return;
    el.datasetHint.textContent = fmt(spec.parcels) + " parcels · " + fmt(spec.nodes) + " junctions";
    el.capacity.max = String(Math.max(100, spec.defaultCapacity * 4));
    el.capacityNumber.max = "2000";
    syncCapacity(spec.defaultCapacity, "dataset");
    clearError();
  }

  /* ---------------- map ---------------- */
  function renderMap(data) {
    const svg = el.map;
    svg.textContent = "";
    const nodes = data.graph.nodes;
    if (!nodes.length) return;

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
    svg.setAttribute("viewBox", (cx - vw / 2) + " " + (cy - vh / 2) + " " + vw + " " + vh);

    const NS = "http://www.w3.org/2000/svg";
    const scale = Math.min(vw, vh);
    const nodeR = Math.max(scale * 0.006, 2.2);
    const depotR = nodeR * 2.6;

    const pos = new Map();
    nodes.forEach((n) => pos.set(n.id, n));

    // draw the whole road network only while it stays readable
    const dense = nodes.length > 200;
    if (!dense) {
      const edges = document.createElementNS(NS, "g");
      for (const e of data.graph.edges) {
        const a = pos.get(e[0]), b = pos.get(e[1]);
        if (!a || !b) continue;
        const line = document.createElementNS(NS, "line");
        line.setAttribute("class", "edge");
        line.setAttribute("x1", a.x); line.setAttribute("y1", a.y);
        line.setAttribute("x2", b.x); line.setAttribute("y2", b.y);
        edges.appendChild(line);
      }
      svg.appendChild(edges);
    }

    // route: the full road path on small graphs, stop-to-stop on busy ones
    const routeIds = dense ? (data.route.order || []) : (data.route.path || []);
    const routeNodes = routeIds.map((id) => pos.get(id)).filter(Boolean);
    if (routeNodes.length > 1) {
      const poly = document.createElementNS(NS, "polyline");
      poly.setAttribute("class", "route-line");
      poly.setAttribute("points", routeNodes.map((p) => p.x + "," + p.y).join(" "));
      svg.appendChild(poly);
    }

    if (!dense) {
      const g = document.createElementNS(NS, "g");
      for (const n of nodes) {
        if (n.id === data.graph.depot) continue;
        const c = document.createElementNS(NS, "circle");
        c.setAttribute("class", "node");
        c.setAttribute("cx", n.x); c.setAttribute("cy", n.y);
        c.setAttribute("r", nodeR);
        g.appendChild(c);
      }
      svg.appendChild(g);
    }

    const stops = (data.route.order || []).filter(
      (id, i, arr) => id !== data.graph.depot && arr.indexOf(id) === i);

    const stopGroup = document.createElementNS(NS, "g");
    const labelStops = stops.length <= 45;
    stops.forEach((id, idx) => {
      const p = pos.get(id);
      if (!p) return;
      const c = document.createElementNS(NS, "circle");
      c.setAttribute("class", "stop-dot");
      c.setAttribute("cx", p.x); c.setAttribute("cy", p.y);
      c.setAttribute("r", nodeR * 2.1);
      const parcels = data.route.stopParcels[String(id)] || [];
      const title = document.createElementNS(NS, "title");
      title.textContent = "Stop " + (idx + 1) + " · node " + id + " · " + parcels.length + " parcel(s)" +
        (parcels.length ? "\n" + parcels.slice(0, 12).join(", ") + (parcels.length > 12 ? "…" : "") : "");
      c.appendChild(title);
      stopGroup.appendChild(c);
      if (labelStops) {
        const t = document.createElementNS(NS, "text");
        t.setAttribute("class", "stop-label");
        t.setAttribute("x", p.x);
        t.setAttribute("y", p.y - nodeR * 3.2);
        t.textContent = String(idx + 1);
        stopGroup.appendChild(t);
      }
    });
    svg.appendChild(stopGroup);

    const depotNode = pos.get(data.graph.depot);
    if (depotNode) {
      const d = document.createElementNS(NS, "circle");
      d.setAttribute("class", "depot-dot");
      d.setAttribute("cx", depotNode.x); d.setAttribute("cy", depotNode.y);
      d.setAttribute("r", depotR);
      const title = document.createElementNS(NS, "title");
      title.textContent = "Depot (node 0)";
      d.appendChild(title);
      svg.appendChild(d);

      const t = document.createElementNS(NS, "text");
      t.setAttribute("class", "stop-label");
      t.setAttribute("x", depotNode.x);
      t.setAttribute("y", depotNode.y - depotR * 1.9);
      t.textContent = "DEPOT";
      svg.appendChild(t);
    }

    el.mapEmpty.hidden = stops.length > 0;
  }

  /* ---------------- itinerary ---------------- */
  function renderItinerary(data) {
    const list = el.itinerary;
    list.textContent = "";
    const legs = data.route.legs || [];

    if (!legs.length) {
      const li = document.createElement("li");
      li.className = "empty";
      li.textContent = "Nothing was loaded, so there is no trip to drive.";
      list.appendChild(li);
      el.routeSummary.textContent = "0 stops · 0 km";
      return;
    }

    const start = document.createElement("li");
    start.className = "depot";
    start.innerHTML = '<span class="dot"></span>' +
      '<div><p class="tl-title">Depot · node ' + data.graph.depot + '</p>' +
      '<p class="tl-sub">' + fmt(data.totals.selected) + ' parcels loaded · ' +
      fmt(data.totals.weightLoaded) + ' kg</p></div>' +
      '<span class="tl-km">start</span>';
    list.appendChild(start);

    legs.forEach((leg) => {
      const li = document.createElement("li");
      const parcels = leg.parcels || [];
      const sub = leg.to === data.graph.depot
        ? "back at the depot"
        : (parcels.length ? "deliver " + parcels.join(", ") : "pass through junction");
      li.innerHTML = '<span class="dot"></span>' +
        '<div><p class="tl-title">Node ' + leg.to + '</p>' +
        '<p class="tl-sub">' + sub + '</p></div>' +
        '<span class="tl-km">+' + fmt(leg.km, 1) + ' km</span>';
      list.appendChild(li);
    });

    el.routeSummary.textContent =
      fmt(data.totals.stops) + " stops · " + fmt(data.route.distance, 1) + " km total";
  }

  /* ---------------- parcels table ---------------- */
  function renderParcels(data) {
    const body = el.parcelBody;
    body.textContent = "";
    const chosen = new Set(data.chosen);
    const frag = document.createDocumentFragment();

    data.sorted.forEach((p, i) => {
      const tr = document.createElement("tr");
      const loaded = chosen.has(p.id);
      if (loaded) tr.className = "loaded";
      tr.innerHTML =
        "<td>" + (i + 1) + "</td>" +
        "<td><strong>" + p.id + "</strong></td>" +
        "<td>" + fmt(p.weight) + " kg</td>" +
        "<td>" + p.priority + "</td>" +
        "<td>" + fmt(p.deadline) + " h</td>" +
        '<td class="score">' + fmt(p.score) + "</td>" +
        "<td>" + p.dest + "</td>" +
        '<td><span class="tag ' + (loaded ? "on" : "off") + '">' +
        (loaded ? "loaded" : "next trip") + "</span></td>";
      frag.appendChild(tr);
    });
    body.appendChild(frag);
  }

  /* ---------------- DP table ---------------- */
  function renderDp(data) {
    const table = el.dpTable;
    table.textContent = "";
    const dp = data.dp;
    if (!dp || !dp.rows.length) {
      el.dpSummary.textContent = "–";
      return;
    }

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
      row.values.forEach((v) => {
        const td = document.createElement("td");
        td.textContent = String(v);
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
        ". The full table is computed by the DP on the server."
      : "Complete DP table: rows are parcels considered, columns are remaining capacity.";
  }

  /* ---------------- KPIs ---------------- */
  function renderKpis(data) {
    const t = data.totals;
    el.kpiSelected.textContent = fmt(t.selected);
    el.kpiSelectedSub.textContent = "of " + fmt(t.parcels) + " parcels · " + fmt(t.left) + " left behind";
    el.kpiWeight.textContent = fmt(t.weightLoaded) + " kg";
    el.kpiWeightSub.textContent = "capacity " + fmt(data.capacity) + " kg · " +
      fmt(t.weightLoaded / data.capacity * 100, 0) + "% used";
    el.kpiScore.textContent = fmt(t.bestScore);
    el.kpiDistance.textContent = fmt(t.distance, 1) + " km";
    el.kpiDistanceSub.textContent = fmt(t.stops) + " stops · Dijkstra shortest roads";
    el.kpiTime.textContent = fmt(data.timing.total, 1) + " ms";
    el.kpiTimeSub.textContent = "sort " + fmt(data.timing.sort, 1) +
      " · pack " + fmt(data.timing.knapsack, 1) + " · route " + fmt(data.timing.route, 1);
  }

  /* ---------------- run ---------------- */
  async function runPlan() {
    if (busy) return;
    const dataset = el.dataset.value;
    if (!dataset) return;
    const capacity = syncCapacity(el.capacityNumber.value, "number");

    busy = true;
    el.planBtn.disabled = true;
    el.planBtn.textContent = "Planning…";
    setStatus("planning…", "busy");
    clearError();

    try {
      const data = await api("/api/plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dataset: dataset, capacity: capacity }),
      });
      renderKpis(data);
      renderMap(data);
      renderItinerary(data);
      renderParcels(data);
      renderDp(data);
      setStatus("ready · " + data.datasetLabel);
    } catch (err) {
      showError(err.message);
      setStatus("error", "err");
    } finally {
      busy = false;
      el.planBtn.disabled = false;
      el.planBtn.textContent = "Run plan";
    }
  }

  /* ---------------- wiring ---------------- */
  el.capacity.addEventListener("input", () => syncCapacity(el.capacity.value, "range"));
  el.capacityNumber.addEventListener("input", () => syncCapacity(el.capacityNumber.value, "number"));
  el.capacityNumber.addEventListener("change", () => syncCapacity(el.capacityNumber.value, "number"));
  el.dataset.addEventListener("change", () => { applyDataset(); runPlan(); });
  el.planBtn.addEventListener("click", runPlan);
  el.capacityNumber.addEventListener("keydown", (e) => { if (e.key === "Enter") runPlan(); });

  async function boot() {
    setStatus("connecting…", "busy");
    try {
      datasets = await api("/api/datasets");
      el.dataset.textContent = "";
      for (const d of datasets) {
        const opt = document.createElement("option");
        opt.value = d.id;
        opt.textContent = d.label;
        el.dataset.appendChild(opt);
      }
      if (!datasets.length) throw new Error("no data sets are available on the server");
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
