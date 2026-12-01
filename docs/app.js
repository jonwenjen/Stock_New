/* 週三選股雷達 - front end. Plain JS, no build step. All data comes from data/*.json. */
(() => {
  "use strict";

  // ---------- tiny DOM + format helpers (text is always inserted as text, never as HTML) ----------
  const h = (tag, attrs, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === "class") el.className = v;
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? "" : v);
    }
    for (const kid of kids.flat(Infinity)) {
      if (kid == null || kid === false) continue;
      el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    return el;
  };
  const ok = (v) => v != null && Number.isFinite(+v);
  const nf = (d) => new Intl.NumberFormat("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
  const num = (v, d = 2) => (ok(v) ? nf(d).format(v) : "–");
  const px = (v) => (ok(v) ? nf(Math.abs(v) >= 1000 ? 0 : Math.abs(v) >= 100 ? 1 : 2).format(v) : "–");
  const pct = (v, d = 1) => (ok(v) ? (v > 0 ? "+" : "") + nf(d).format(v * 100) + "%" : "–");
  const pctRaw = (v, d = 1) => (ok(v) ? (v > 0 ? "+" : "") + nf(d).format(v) + "%" : "–");
  const signed = (v, d = 0) => (ok(v) ? (v > 0 ? "+" : "") + nf(d).format(v) : "–");
  const cls = (v) => (!ok(v) || +v === 0 ? "" : v > 0 ? "up" : "down");
  const numEl = (text, v) => h("span", { class: "num " + cls(v) }, text);
  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const fileOf = (sym) => sym.replace(/[^A-Za-z0-9_-]/g, "_");
  const HZ = { "1w": "一週", "1m": "一月", "1q": "一季" };
  const level = (s) => (s >= 0.45 ? 2 : s >= 0.15 ? 1 : s > -0.15 ? 0 : s > -0.45 ? -1 : -2);
  const ARROW = { 2: "▲▲", 1: "▲", 0: "■", "-1": "▼", "-2": "▼▼" };

  const pill = (f) => h("span", { class: "pill s" + level(f.score) }, ARROW[level(f.score)], " ", f.label);
  const meter = (score) => {
    const w = Math.min(50, Math.abs(score) * 50);
    const bar = h("i");
    bar.style.cssText = `width:${w}%;${score >= 0 ? "left:50%" : `left:${50 - w}%`};background:var(--score)`;
    return h("span", { class: "meter", role: "img", "aria-label": `分數 ${signed(score, 2)}` }, bar);
  };
  const mkChip = (m, sym) => h("span", { class: "chip mk" }, m === "TW" ? (sym && sym.endsWith(".TWO") ? "上櫃" : "台股") : "美股");
  const nameCell = (r) => (r && r.symbol && bySymbol.has(r.symbol)
    ? h("a", { class: "nm-cell", href: (() => { const { name, p } = parseHash(); p.set("s", r.symbol); return "#" + name + "?" + p; })() }, h("b", {}, r.name), h("span", { class: "code" }, r.code))
    : h("span", { class: "nm-cell" }, h("b", {}, r.name), h("span", { class: "code" }, r.code)));

  function spark(values, neutral = false) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 100 30");
    svg.setAttribute("preserveAspectRatio", "none");
    svg.setAttribute("aria-hidden", "true");
    if (values.length < 2) return svg;
    const lo = Math.min(...values), hi = Math.max(...values), span = hi - lo || 1;
    const pts = values.map((v, i) => `${(i / (values.length - 1)) * 100},${27 - ((v - lo) / span) * 24}`);
    const up = values[values.length - 1] >= values[0];
    const path = document.createElementNS(svg.namespaceURI, "polyline");
    path.setAttribute("points", pts.join(" "));
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", neutral ? "var(--ink-2)" : `var(${up ? "--up" : "--down"})`);
    path.setAttribute("stroke-width", "1.6");
    path.setAttribute("vector-effect", "non-scaling-stroke");
    svg.append(path);
    return svg;
  }

  // ---------- data ----------
  const cache = new Map();
  const load = (name) => {
    if (!cache.has(name)) {
      cache.set(name, fetch(`data/${name}.json`).then((r) => {
        if (!r.ok) throw new Error(`data/${name}.json → HTTP ${r.status}`);
        return r.json();
      }));
    }
    return cache.get(name);
  };
  let S = null; // summary.json
  let U = []; // universe.json
  let E = []; // etf.json
  let FUNDS = []; // funds.json
  let LEAD = { cards: [], series: {} }; // leading.json
  // "?" link from a number to its entry in the knowledge page
  // Supplementary NHI premium (二代健保): 2.11% of one dividend payment of NT$20,000 or more, the whole payment.
  const NHI = { rate: 0.0211, min: 20000 };
  const sharesLabel = (n) => (n >= 1000 ? `${Math.floor(n / 1000)} 張` + (n % 1000 ? ` ${n % 1000} 股` : "") : `${n} 股`);
  const divRows = (r) => {
    const d = r.div_last;
    if (!d || !ok(d.cash) || d.cash <= 0) return [["最近一次配息（估）", "–"]];
    const need = Math.ceil(NHI.min / d.cash);
    return [["最近一次配息（估）", `每股 ${num(d.cash, 2)} 元（${d.date.slice(2).replace(/-/g, "/")}，近一年 ${d.n12} 次）`],
      ["單次股利達 2 萬元的持股", h("span", {}, `約 ${sharesLabel(need)}`, help("nhi", "二代健保補充保費"))]];
  };
  const help = (id, label) => h("a", { class: "help", href: "#learn?k=" + id, title: "看這個指標的解說",
    "aria-label": (label || "") + "解說", onclick: (e) => e.stopPropagation() }, "?");
  const CARD_KB = { vixts: "vix", breadth_tw: "breadth", breadth_us: "breadth" };
  const calibNote = () => {
    const C = S.calibration || {};
    const rows = [];
    for (const mk of ["TW", "US"]) for (const [k, v] of Object.entries(C[mk] || {})) rows.push({ ...v, mk, hz: k });
    if (!rows.length) return null;
    return h("div", { class: "stack" }, table([
      { key: "m", label: "市場", left: true, cell: (r) => mkChip(r.mk) },
      { key: "h", label: "期間", left: true, cell: (r) => HZ[r.hz] },
      { key: "k", label: "斜率", tip: "跑贏中位數機率＝50% ＋ 斜率 × 排名分數（−1 至 +1）", cell: (r) => h("b", { class: "num" }, num(r.k, 3)) },
      { key: "b", label: "Brier（樣本外）", cell: (r) => h("span", { class: "num" }, num(r.brier, 4)) },
      { key: "c", label: "一律 50%", cell: (r) => h("span", { class: "num" }, num(r.brier_coin, 4)) },
      { key: "e", label: "有優勢", left: true, cell: (r) => (r.edge ? "是" : h("span", { class: "muted" }, "否")) }], rows, { csv: false }),
      h("p", { class: "small" }, "網站不再顯示「上漲機率」，因為股價漲跌大半取決於大盤，而分數只能比較股票之間的強弱。這裡衡量的是：排名較前的股票，跑贏同市場中位數股票的機率高多少。樣本外是把約三年的資料切成五段，每一段只用之前的資料估計再預測。沒有優勢的市場，網站一律顯示 50%。",
        help("pup", "相對勝率")));
  };
  // Two-level navigation: five groups, each holding the views that are read together.
  const NAV = [
    ["市場總覽", [["overview", "總覽與預測"], ["safety", "市場安全"], ["alerts", "漲跌預警"]]],
    ["核心選股", [["picks", "精選 20 檔"], ["fund", "財報指標"], ["watch", "自選"], ["compare", "比較"]]],
    ["籌碼與聰明錢", [["flows", "外資法人"], ["margin", "融資融券"], ["smart", "名人・議員・董監"]]],
    ["資產配置", [["etf", "ETF"], ["funds", "基金"]]],
    ["輿情與知識", [["podcast", "Podcast"], ["learn", "指標與模型解說"], ["method", "方法與來源"]]]];
  let AI = null; // ai.json - commentary written by Claude during the weekly run
  let MK = null; // market.json - risk score, regime, alerts (optional)
  // Personal watchlist, kept in this browser only.
  const WATCH = new Set();
  try { JSON.parse(localStorage.getItem("watch") || "[]").forEach((x) => WATCH.add(x)); } catch (e) { /* storage unavailable */ }
  const paintWatch = () => { const el = document.getElementById("watch-chip"); if (el) el.textContent = `★ 自選 ${WATCH.size}`; };
  const toggleWatch = (sym) => {
    if (WATCH.has(sym)) WATCH.delete(sym); else WATCH.add(sym);
    try { localStorage.setItem("watch", JSON.stringify([...WATCH])); } catch (e) { /* storage unavailable */ }
    paintWatch();
  };
  // A star that works inside a card that is itself a button (so it cannot be a <button>).
  const star = (sym) => {
    const nm = (bySymbol.get(sym) || {}).name || sym;
    const el = h("button", { type: "button", class: "star", "aria-pressed": String(WATCH.has(sym)), "aria-label": "加入或移出自選：" + nm, title: "加入或移出自選" }, WATCH.has(sym) ? "★" : "☆");
    el.addEventListener("click", (e) => { e.stopPropagation(); e.preventDefault(); toggleWatch(sym);
      el.textContent = WATCH.has(sym) ? "★" : "☆"; el.setAttribute("aria-pressed", String(WATCH.has(sym))); });
    return el;
  };
  // Official trading flags (處置, 注意, 除權息) come first: they change what can actually be traded.
  const OFFICIAL = /處置|注意|除息|除權/;
  const tagChips = (r, max = 99) => {
    const tags = [...(r.tags || [])].sort((a, b) => OFFICIAL.test(b[0]) - OFFICIAL.test(a[0]));
    return tags.length ? h("div", { class: "tags" }, tags.slice(0, max).map(([t, tone]) =>
      h("span", { class: "chip " + (OFFICIAL.test(t) ? "flag" : tone > 0 ? "add" : tone < 0 ? "cut" : "") }, t)),
      tags.length > max ? h("span", { class: "small muted" }, `＋${tags.length - max}`) : null) : null;
  };
  // Rank within the stock's own market, and the chance of beating that market's median stock.
  const rankText = (r) => (r.rank ? `排名 ${r.rank[0]}／${r.rank[1]}` : "");
  // A yield's change reads in basis points (+2.41% of 4.9% is +12bp, not +2.41 points).
  const chgText = (i, c, d) => (/10Y/.test(i.symbol) && ok(c) ? signed(i.close * c / (1 + c) * 100, 0) + "bp" : pct(c, d));
  const rankCol = { key: "1", label: "同市場排名", left: true, val: (r) => (r.rank ? r.rank[0] / r.rank[1] : null), cell: (r) => h("span", { class: "num small" }, r.rank ? rankText(r) : "–") };
  const riskLevelOf = (v) => (v < 30 ? "低" : v < 50 ? "中等" : v < 70 ? "偏高" : "高");  // market.RISK_LEVELS
  const musd = (v) => (!ok(v) ? "–" : Math.abs(v) >= 1e6 ? "US" + "\u0024" + num(v / 1e6, 1) + "M" : "US" + "\u0024" + nf(0).format(Math.round(v / 1e3)) + "K");
  const relText = (r, h1 = "1m") => {
    const f = (r.horizons || {})[h1];
    if (!f) return null;
    if (f.p_beat == null) return `${HZ[h1]}跑贏中位數：無可驗證優勢`;
    return `${HZ[h1]}跑贏同市場中位數 ${nf(0).format(f.p_beat * 100)}%`;
  };
  // Risk levels get their own colours: they must not borrow the up/down colours, which swap.
  const RISK_CLS = { s1: "rk0", s0: "rk1", "s-1": "rk2", "s-2": "rk3" };
  const diffBadges = (r) => {
    const d = r.diff;
    if (!d) return null;
    return [d.new ? h("span", { class: "chip mk" }, "NEW") : d.move ? h("span", { class: "chip " + (d.move > 0 ? "add" : "cut") }, (d.move > 0 ? "↑" : "↓") + Math.abs(d.move)) : null,
      d.weeks >= 2 ? h("span", { class: "chip" }, `連續 ${d.weeks} 週`) : null];
  };
  // replaceChildren()/append() print a null argument as the text "null": every optional section on this
  // site is written `cond ? node : null`, so drop empties once here instead of at each of the ~30 call sites.
  for (const fn of ["replaceChildren", "append", "prepend"]) {
    const orig = Element.prototype[fn];
    Element.prototype[fn] = function (...kids) { return orig.apply(this, kids.flat(Infinity).filter((k) => k != null && k !== false)); };
  }
  const bySymbol = new Map();
  let libP = null;
  const chartLib = () => libP || (libP = new Promise((resolve, reject) => {
    const sc = document.createElement("script");
    sc.src = "https://cdn.jsdelivr.net/npm/lightweight-charts@4.2.0/dist/lightweight-charts.standalone.production.js";
    sc.onload = resolve; sc.onerror = () => { libP = null; reject(new Error("圖表程式載入失敗")); };
    document.head.append(sc);
  }));
  function deferChart(make, height) {
    const ph = h("div", { class: "chart-wait", style: `min-height:${height}px` }, h("span", { class: "state" }, "圖表載入中…"));
    chartLib().then(() => { let tries = 0; const swap = () => { if (ph.parentNode) ph.replaceWith(make()); else if (tries++ < 300) requestAnimationFrame(swap); }; swap(); })
      .catch((e) => ph.replaceChildren(h("span", { class: "state stale" }, e.message)));
    return ph;
  }
  function searchBox(onPick, opts = {}) {
    const sugg = h("div", { class: "sugg", role: "listbox" });
    const q = h("input", { type: "search", placeholder: opts.placeholder || "搜尋名稱或代號", "aria-label": opts.label || "搜尋個股", autocomplete: "off",
      oninput: () => {
        const v = q.value.trim().toLowerCase();
        const hits = v ? [...bySymbol.values()].filter((r) => (opts.filter ? opts.filter(r) : true) && (r.name + " " + (r.code || "") + " " + r.symbol).toLowerCase().includes(v)).slice(0, 8) : [];
        sugg.replaceChildren(...hits.map((r) => h("button", { type: "button", class: "sugg-item", role: "option", onclick: () => { q.value = ""; sugg.replaceChildren(); onPick(r); } },
          h("b", {}, r.name), " ", h("span", { class: "muted small num" }, r.code || r.symbol), " ",
          h("span", { class: "chip" }, r.kind === "fund" ? "基金" : r.kind === "etf" ? "ETF" : r.market === "US" ? "美股" : r.symbol.endsWith(".TWO") ? "上櫃" : "台股"))));
      },
      onkeydown: (e) => { if (e.key === "Enter") { const first = sugg.querySelector(".sugg-item"); if (first) first.click(); } else if (e.key === "Escape") { q.value = ""; sugg.replaceChildren(); } } });
    const box = h("div", { class: "searchbox" + (opts.cls ? " " + opts.cls : "") }, q, sugg);
    box.input = q;
    return box;
  }
  const compareList = () => { try { return JSON.parse(localStorage.getItem("compare") || "[]"); } catch (e) { return []; } };
  const goCompare = (list) => { const l = [...new Set(list)].slice(-4); try { localStorage.setItem("compare", JSON.stringify(l)); } catch (e) { /* storage unavailable */ }
    setHash("compare", l.length ? { c: l.join(",") } : {}); };

  // ---------- sortable table ----------
  // Rows and cards that open a chart carry data-sym; hovering or touching one starts fetching its chart file.
  const rowSym = (r) => (r && typeof r === "object" ? (r.symbol && bySymbol.has(r.symbol) ? r.symbol
    : r.code && bySymbol.has(r.code + ".TW") ? r.code + ".TW" : r.ticker && bySymbol.has(r.ticker) ? r.ticker : null) : null);
  const preload = (e) => { if (e.pointerType && e.pointerType !== "mouse") return;
    const el = e.target.closest && e.target.closest("[data-sym]"); if (el) load("charts/" + fileOf(el.dataset.sym)).catch(() => {}); };
  document.addEventListener("pointerover", preload, { passive: true });
  document.addEventListener("focusin", preload);

  function table(cols, rows, opts = {}) {
    let sortKey = opts.sort || null, dir = opts.dir || -1;
    const tbody = h("tbody");
    const ths = cols.map((c) => h("th", { class: c.left ? "l" : null, "data-sort": c.val ? c.key : null,
      scope: "col", title: c.tip || null }, c.val ? h("button", { type: "button", class: "th-sort" }, c.label) : c.label));
    const draw = () => {
      const col = cols.find((c) => c.key === sortKey);
      const data = col ? [...rows].sort((a, b) => {
        const x = col.val(a), y = col.val(b);
        if (!ok(x) && !ok(y)) return 0;
        if (!ok(x)) return 1;
        if (!ok(y)) return -1;
        return (x - y) * dir;
      }) : rows;
      tbody.replaceChildren(...data.map((r) => {
        // a row naming a stock outside the watch list has no drawer to open: not clickable (review 2026-11-15)
        const can = opts.onRow && (rowSym(r) || !(r && typeof r === "object" && (r.code || r.symbol)));
        const tr = h("tr", { class: can ? "click" : null, "data-sym": rowSym(r) },
          cols.map((c, ci) => h(ci === 0 ? "th" : "td", { class: [c.left ? "l" : "", c.wrap ? "wrap" : ""].join(" ").trim() || null, scope: ci === 0 ? "row" : null }, c.cell(r))));
        if (can) {
          tr.addEventListener("click", (e) => { if (!e.target.closest("a,button,input")) opts.onRow(r); });
          if (!tr.querySelector("a[href]")) {  // no link to reach: the row itself takes the focus
            tr.tabIndex = 0;
            tr.addEventListener("keydown", (e) => { if (e.key === "Enter") opts.onRow(r); });
          }
        }
        return tr;
      }));
      ths.forEach((th, i) => th.setAttribute("aria-sort",
        cols[i].key === sortKey && cols[i].val ? (dir < 0 ? "descending" : "ascending") : "none"));
    };
    ths.forEach((th, i) => {
      if (!cols[i].val) return;
      th.querySelector(".th-sort").addEventListener("click", () => {
        if (sortKey === cols[i].key) dir = -dir; else { sortKey = cols[i].key; dir = -1; }
        draw();
      });
    });
    draw();
    const wrap = h("div", { class: "tbl-wrap" }, h("table", {}, h("thead", {}, h("tr", {}, ths)), tbody));
    // Export what is on screen: the current filter and sort order, as text.
    const exportCsv = () => downloadCsv(opts.csv || "table",
      [cols.map((c) => c.label), ...[...tbody.rows].map((tr) => [...tr.cells].map((td) => td.textContent.replace(/\s+/g, " ").trim()))]);
    const el = h("div", { class: "tbl" }, wrap, opts.csv === false || (!opts.csv && rows.length < 6) ? null : h("div", { class: "tbl-tools" },
      h("button", { class: "linkish", type: "button", onclick: exportCsv }, "匯出 CSV")));
    el.setRows = (r) => { rows = r; draw(); };
    return el;
  }
  function downloadCsv(name, lines) {
    const esc = (v) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    // The byte-order mark makes Excel read the file as UTF-8, so Chinese text is not garbled.
    const blob = new Blob(["\uFEFF" + lines.map((l) => l.map(esc).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" });
    const a = h("a", { href: URL.createObjectURL(blob), download: `${name}-${S ? S.data_date : "data"}.csv` });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  // ---------- price chart (candles + volume + MAs, switchable range) ----------
  const RANGES = [["1d", "天"], ["1w", "週"], ["1m", "月"], ["3m", "季"], ["6m", "2季"],
    ["ytd", "當年"], ["2y", "2年"], ["5y", "5年"], ["all", "所有"]];
  const charts = new Set();      // re-theme callbacks of the charts on screen
  const liveCharts = new Set();  // their disposers: a view's charts are destroyed when the view is left

  function themeOpts() {
    return {
      layout: { background: { color: "transparent" }, textColor: css("--ink-2"), fontFamily: css("--mono"), fontSize: 11 },
      grid: { vertLines: { color: css("--line-soft") }, horzLines: { color: css("--line-soft") } },
      rightPriceScale: { borderColor: css("--line") },
      timeScale: { borderColor: css("--line"), rightOffset: 2 },
      crosshair: { mode: 0, vertLine: { color: css("--ink-3"), labelBackgroundColor: css("--ink-2") },
        horzLine: { color: css("--ink-3"), labelBackgroundColor: css("--ink-2") } },
    };
  }
  const toWeekly = (rows) => {
    const out = [];
    let cur = null, key = null;
    for (const r of rows) {
      const d = new Date(r[0] + "T00:00:00Z");
      const k = Math.floor((d.getTime() / 864e5 + 3) / 7); // Monday-based week number
      if (k !== key) { cur = [r[0], r[1], r[2], r[3], r[4], r[5]]; out.push(cur); key = k; }
      else { cur[2] = Math.max(cur[2], r[2]); cur[3] = Math.min(cur[3], r[3]); cur[4] = r[4]; cur[5] += r[5]; }
    }
    return out;
  };
  const sma = (rows, n) => {
    const out = [];
    let sum = 0;
    for (let i = 0; i < rows.length; i++) {
      sum += rows[i][4];
      if (i >= n) sum -= rows[i - n][4];
      if (i >= n - 1) out.push({ time: rows[i][0], value: sum / n });
    }
    return out;
  };
  // autoSize measures the container asynchronously; fitting before that squeezes the bars to one edge.
  const fit = (chart) => requestAnimationFrame(() => requestAnimationFrame(() => chart.timeScale().fitContent()));
  const isoBack = (iso, days) => new Date(Date.parse(iso + "T00:00:00Z") - days * 864e5).toISOString().slice(0, 10);

  function selectBars(data, range) {
    const d = data.d || [], w = data.w || [], intr = data.i || [];
    const last = d.length ? d[d.length - 1][0] : null;
    if (!last) return { rows: [], unit: "日" };
    if (range === "1d" || range === "1w") {
      if (intr.length) {
        const dayOf = (t) => Math.floor(t / 86400);
        const days = [...new Set(intr.map((b) => dayOf(b[0])))];
        const keep = new Set(range === "1d" ? days.slice(-1) : days.slice(-5));
        if (range === "1d" || days.length >= 3) {
          return { rows: intr.filter((b) => keep.has(dayOf(b[0]))), unit: "5 分", intraday: true };
        }
      }
      return { rows: d.slice(range === "1d" ? -5 : -5), unit: "日", fallback: true };
    }
    const from = { "1m": isoBack(last, 31), "3m": isoBack(last, 92), "6m": isoBack(last, 183),
      ytd: last.slice(0, 4) + "-01-01", "2y": isoBack(last, 731), "5y": isoBack(last, 1827) }[range];
    if (range === "5y") return { rows: toWeekly(d.filter((r) => r[0] >= from)), unit: "週" };
    if (range === "all") {
      const recent = toWeekly(d);
      const first = recent.length ? recent[0][0] : "9999";
      return { rows: [...w.filter((r) => r[0] < first), ...recent], unit: "週" };
    }
    return { rows: d.filter((r) => r[0] >= from), unit: "日" };
  }

  function priceChart(symbol, opts = {}) {
    if (!window.LightweightCharts) return deferChart(() => priceChart(symbol, opts), 380);
    const state = { range: opts.range || "6m", data: null };
    const readout = h("div", { class: "readout", "aria-live": "off" });
    const box = h("div", { class: "chart loading" + (opts.small ? " sm" : "") });
    const note = h("div", { class: "chart-note" });
    const seg = h("div", { class: "seg", role: "group", "aria-label": "圖表區間" },
      RANGES.map(([k, label]) => h("button", { type: "button", "data-r": k, "aria-pressed": String(k === state.range),
        onclick: () => { state.range = k; draw(); } }, label)));
    const legend = h("div", { class: "readout" },
      [["--ma1", "MA20", ""], ["--ma2", "MA60", "dashed"], ["--ma3", "MA120", "dotted"]].map(([c, t, st]) => {
        const k = h("span", { class: "key" });
        k.style.cssText = st ? `background:none;height:0;border-top:2px ${st} var(${c})` : `background:var(${c})`;
        return h("span", {}, k, t);
      }));
    const coneKey = h("span", { hidden: true }, h("span", { class: "key dash" }), "預測區間（±1σ）");
    legend.append(coneKey);
    const root = h("div", { class: "stack" }, h("div", { class: "chart-bar" }, seg, legend), readout, box, note);

    const chart = LightweightCharts.createChart(box, { ...themeOpts(), autoSize: true,
      // the wheel scrolls the page (and the drawer); zoom with the range buttons, a drag or a pinch
      handleScroll: { mouseWheel: false, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
      handleScale: { mouseWheel: false, pinch: true, axisPressedMouseMove: false }, localization: { locale: "zh-TW" } });
    const candle = chart.addCandlestickSeries({ priceLineVisible: false });
    const navLine = chart.addLineSeries({ lineWidth: 2, priceLineVisible: false }); // funds: one NAV a day, no candles
    const vol = chart.addHistogramSeries({ priceScaleId: "vol", priceFormat: { type: "volume" }, priceLineVisible: false, lastValueVisible: false });
    chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 }, visible: false });
    chart.priceScale("right").applyOptions({ scaleMargins: { top: 0.06, bottom: 0.2 } });
    const mas = [20, 60, 120].map(() => chart.addLineSeries({ lineWidth: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false }));
    // Forecast cone: the model's one-standard-deviation range, drawn into the days after the last bar.
    const cone = [0, 1, 2].map((i) => chart.addLineSeries({ lineWidth: 1, lineStyle: i === 2 ? 3 : 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false }));
    const fcOf = () => { const it = bySymbol.get(symbol) || (S && S.indices.find((x) => x.symbol === symbol)); return it && it.horizons; };
    const nextDays = (iso, n) => { const out = []; let t = Date.parse(iso + "T00:00:00Z");
      while (out.length < n) { t += 864e5; const d = new Date(t).getUTCDay(); if (d !== 0 && d !== 6) out.push(new Date(t).toISOString().slice(0, 10)); } return out; };
    let rowsByTime = new Map();
    // Support, stop and the one-month reference target as labelled lines (stocks and ETFs).
    const planLines = opts.plan ? [["support", "支撐", "--pl-support"], ["stop", "停損", "--pl-stop"], ["target", "+1σ 上緣", "--band"]]
      .filter(([k]) => ok(opts.plan[k])).map(([k, t, c]) => [candle.createPriceLine({ price: opts.plan[k], title: t, lineWidth: 1, lineStyle: 2, axisLabelVisible: true }), c]) : [];

    const applyTheme = () => {
      chart.applyOptions(themeOpts());
      const up = css("--up"), down = css("--down");
      // up candles hollow, down candles filled: readable without telling red from green
      candle.applyOptions({ upColor: css("--surface"), downColor: down, borderUpColor: up, borderDownColor: down, wickUpColor: up, wickDownColor: down });
      mas.forEach((m, i) => m.applyOptions({ lineStyle: [0, 2, 1][i] }));
      ["--ma1", "--ma2", "--ma3"].forEach((c, i) => mas[i].applyOptions({ color: css(c) }));
      cone.forEach((c) => c.applyOptions({ color: css("--ink-3") }));
      planLines.forEach(([l, c]) => l.applyOptions({ color: css(c) }));
      navLine.applyOptions({ color: css("--ink") });
      if (state.data) draw();
    };
    const show = (r) => {
      if (!r) { readout.replaceChildren(); return; }
      const t = typeof r[0] === "number" ? new Date(r[0] * 1000).toISOString().slice(0, 16).replace("T", " ") : r[0];
      const prev = rowsByTime.get("prev:" + r[0]);
      const chg = prev ? r[4] / prev - 1 : null;
      if (state.data && state.data.line) {
        readout.replaceChildren(...[h("span", {}, t), h("span", {}, "淨值 ", h("b", {}, num(r[4], r[4] < 100 ? 4 : 2))),
          chg != null ? h("span", {}, "較前一筆 ", h("b", { class: cls(chg) }, pct(chg, 2))) : null].filter(Boolean));
        return;
      }
      // replaceChildren() would print a null argument as the text "null", hence the filter.
      readout.replaceChildren(...[h("span", {}, t),
        ...[["開", r[1]], ["高", r[2]], ["低", r[3]], ["收", r[4]]].map(([k, v]) => h("span", {}, k + " ", h("b", {}, px(v)))),
        chg != null ? h("span", {}, "漲跌 ", h("b", { class: cls(chg) }, pct(chg, 2))) : null,
        r[5] ? h("span", {}, "量 ", h("b", {}, nf(0).format(r[5]))) : null].filter(Boolean));
    };
    function draw() {
      const { rows, unit, intraday, fallback } = selectBars(state.data, state.range);
      seg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.r === state.range)));
      const up = css("--up"), down = css("--down");
      rowsByTime = new Map();
      rows.forEach((r, i) => { rowsByTime.set(r[0], r); if (i) rowsByTime.set("prev:" + r[0], rows[i - 1][4]); });
      // Intraday bars use numeric timestamps, daily bars use date strings; the library cannot hold
      // both at once, so every series is emptied before the new window is loaded.
      [candle, navLine, vol, ...mas, ...cone].forEach((s) => s.setData([]));
      const isLine = !!state.data.line;
      if (isLine) navLine.setData(rows.map((r) => ({ time: r[0], value: r[4] })));
      else {
        candle.setData(rows.map((r) => ({ time: r[0], open: r[1], high: r[2], low: r[3], close: r[4] })));
        vol.setData(rows.map((r) => ({ time: r[0], value: r[5], color: (r[4] >= r[1] ? up : down) + "66" })));
      }
      chart.priceScale("right").applyOptions({ scaleMargins: { top: 0.06, bottom: isLine ? 0.06 : 0.2 } });
      // Moving averages are computed on the full daily history, then clipped to the window.
      const daily = state.data.d || [];
      const first = rows.length ? rows[0][0] : null;
      const showMA = !intraday && unit === "日" && rows.length > 5;
      mas.forEach((s, i) => s.setData(showMA ? sma(daily, [20, 60, 120][i]).filter((p) => p.time >= first) : []));
      legend.hidden = !showMA;
      const fc = fcOf();
      const steps = { "1m": 21, "3m": 21, "6m": 63, ytd: 63, "2y": 63 }[state.range];
      const hasCone = !!(fc && steps && !intraday && unit === "日" && rows.length > 5 && rows[rows.length - 1][0] === daily[daily.length - 1][0]);
      if (hasCone) {
        const last = rows[rows.length - 1], days = nextDays(last[0], steps);
        const anchors = [[0, "low", "high"], [5, fc["1w"]], [21, fc["1m"]], [63, fc["1q"]]].filter(([d]) => d <= steps);
        const at = (d, key) => { // straight lines between the horizons the model actually forecasts
          for (let i = 1; i < anchors.length; i++) {
            const [d0, f0] = [anchors[i - 1][0], anchors[i - 1][1]], [d1, f1] = anchors[i];
            if (d <= d1) { const v0 = d0 === 0 ? last[4] : (key === "mid" ? (f0.low + f0.high) / 2 : f0[key]);
              const v1 = key === "mid" ? (f1.low + f1.high) / 2 : f1[key]; return v0 + ((v1 - v0) * (d - d0)) / (d1 - d0); }
          }
          return null;
        };
        ["high", "low", "mid"].forEach((key, i) => cone[i].setData([{ time: last[0], value: last[4] },
          ...days.map((t, j) => ({ time: t, value: at(j + 1, key) }))]));
      }
      coneKey.hidden = !hasCone;
      legend.hidden = !showMA && !hasCone;
      chart.applyOptions({ timeScale: { timeVisible: !!intraday, secondsVisible: false } });
      fit(chart);
      show(rows[rows.length - 1]);
      const start = (state.data.w && state.data.w[0] ? state.data.w[0][0] : daily[0] && daily[0][0]) || "";
      note.textContent = (isLine ? `每日淨值・${rows.length} 筆` : `${unit}K・${rows.length} 根`) +
        (fallback ? (isLine ? "・基金每日只有一個淨值，顯示最近 5 筆" : "・此標的無分時資料，改以最近 5 根日 K 呈現") : "") +
        (intraday ? "・分時資料為更新當下的最近交易日" : "") + (start ? `・歷史資料起始 ${start}` : "") +
        (hasCone ? "・右側虛線是以現價為中心的一個標準差區間（常態下約三分之二落在其中，實際比例見首頁），不是目標價" : "");
    }
    chart.subscribeCrosshairMove((p) => {
      if (!p.time) { const { rows } = selectBars(state.data || {}, state.range); show(rows[rows.length - 1]); return; }
      const key = typeof p.time === "object" ? `${p.time.year}-${String(p.time.month).padStart(2, "0")}-${String(p.time.day).padStart(2, "0")}` : p.time;
      show(rowsByTime.get(key));
    });
    charts.add(applyTheme);
    let alive = true;
    root.destroy = () => { if (!alive) return; alive = false; charts.delete(applyTheme); liveCharts.delete(root.destroy); chart.remove(); };
    liveCharts.add(root.destroy);
    load("charts/" + fileOf(symbol)).then((d) => { if (!alive) return; state.data = d; box.classList.remove("loading"); applyTheme(); })
      .catch(() => { if (alive) { box.classList.remove("loading"); box.replaceChildren(h("div", { class: "empty" }, "這檔標的目前沒有圖表資料")); } });
    return root;
  }

  // ---------- flow chart (bars with sign colour + TAIEX line in its own panel) ----------
  // opts: { line, scale, digits, marks: [[value, title], ...] } - marks draw labelled reference lines.
  function flowChart(history, series, label, unit, opts = {}) {
    if (!window.LightweightCharts) return deferChart(() => flowChart(history, series, label, unit, opts), 300);
    const scale = opts.scale || 1, digits = opts.digits || 0;
    const rows = history.filter((r) => ok(r[series])).map((r) => ({ ...r, [series]: r[series] * scale }));
    const readout = h("div", { class: "readout" });
    const top = h("div", { class: "chart sm" }), bottom = h("div", { class: "chart sm" });
    const state = { n: 60 };
    const seg = h("div", { class: "seg", role: "group", "aria-label": "區間" },
      [[20, "月"], [60, "季"], [120, "2季"], [9999, "所有"]].map(([n, t]) =>
        h("button", { type: "button", "aria-pressed": String(n === state.n), "data-n": n, onclick: () => { state.n = n; draw(); } }, t)));
    const root = h("div", { class: "stack" }, h("div", { class: "chart-bar" }, seg, readout),
      h("h4", {}, `${label}（${unit}）`), top, h("h4", {}, "加權指數"), bottom);
    const mk = (el) => LightweightCharts.createChart(el, { ...themeOpts(), autoSize: true, handleScroll: false, handleScale: false });
    const c1 = mk(top), c2 = mk(bottom);
    const isLine = !!opts.line || series === "margin_bal" || series === "short_units";
    const whole = { type: "price", precision: 0, minMove: 1 };
    const fmt = { type: "price", precision: digits, minMove: 1 / 10 ** digits };
    const s1 = isLine ? c1.addLineSeries({ lineWidth: 2, priceLineVisible: false, priceFormat: fmt })
      : c1.addHistogramSeries({ priceLineVisible: false, lastValueVisible: false, priceFormat: whole });
    const markLines = (opts.marks || []).map(([price, title]) =>
      s1.createPriceLine({ price, title, lineWidth: 1, lineStyle: 2, axisLabelVisible: true, color: css("--band") }));
    if (markLines.length) {  // keep the reference levels in view: the distance to them is the point of the chart
      const lv = opts.marks.map(([p]) => p);
      s1.applyOptions({ autoscaleInfoProvider: (orig) => {
        const r = orig();
        if (r && r.priceRange) {
          r.priceRange.minValue = Math.min(r.priceRange.minValue, Math.min(...lv) - 3);
          r.priceRange.maxValue = Math.max(r.priceRange.maxValue, Math.max(...lv) + 3);
        }
        return r;
      } });
    }
    const s2 = c2.addLineSeries({ lineWidth: 2, priceLineVisible: false, priceFormat: whole });
    const byDate = new Map(rows.map((r) => [r.date, r]));
    const show = (r) => {
      if (!r) return;
      readout.replaceChildren(...[h("span", {}, r.date), h("span", {}, label + " ", h("b", { class: isLine ? "" : cls(r[series]) },
        (isLine ? num(r[series], digits) : signed(r[series], 1)) + " " + unit)),
        ok(r.twii) ? h("span", {}, "加權 ", h("b", {}, num(r.twii, 0))) : null].filter(Boolean));
    };
    const applyTheme = () => { c1.applyOptions(themeOpts()); c2.applyOptions(themeOpts()); draw(); };
    function draw() {
      seg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(+b.dataset.n === state.n)));
      const win = rows.slice(-state.n), up = css("--up"), down = css("--down");
      s1.setData(win.map((r) => (isLine ? { time: r.date, value: r[series] } : { time: r.date, value: r[series], color: r[series] >= 0 ? up : down })));
      if (isLine) s1.applyOptions({ color: css("--ma1") });
      markLines.forEach((l) => l.applyOptions({ color: css("--ink-3") }));
      s2.applyOptions({ color: css("--ink-2") });
      s2.setData(win.filter((r) => ok(r.twii)).map((r) => ({ time: r.date, value: r.twii })));
      fit(c1); fit(c2);
      show(win[win.length - 1]);
    }
    const onMove = (p) => {
      if (!p.time) return show(rows[rows.length - 1]);
      const key = typeof p.time === "object" ? `${p.time.year}-${String(p.time.month).padStart(2, "0")}-${String(p.time.day).padStart(2, "0")}` : p.time;
      show(byDate.get(key));
    };
    c1.subscribeCrosshairMove(onMove); c2.subscribeCrosshairMove(onMove);
    charts.add(applyTheme);
    const dispose = () => { charts.delete(applyTheme); liveCharts.delete(dispose); c1.remove(); c2.remove(); };
    root.destroy = dispose;
    liveCharts.add(dispose);
    applyTheme();
    return root;
  }

  // ---------- drawer ----------
  // The open drawer is part of the URL (#view?s=SYMBOL), so a reload, the Back button and a
  // shared link all land on the same thing. openDrawer/closeDrawer only change the hash;
  // route() then calls showDrawer/hideDrawer.
  let drawerEl = null, drawerSym = null, lastFocus = null, current = null;
  const parseHash = () => {
    const [n, q] = location.hash.slice(1).split("?");
    return { name: views[n] ? n : "overview", p: new URLSearchParams(q || "") };
  };
  const setHash = (name, params) => {
    const q = new URLSearchParams(params).toString();
    const next = "#" + name + (q ? "?" + q : "");
    if (location.hash === next) route(); else location.hash = next;
  };
  function hideDrawer() {
    if (!drawerEl) return;
    drawerEl.querySelectorAll(".stack").forEach((n) => n.destroy && n.destroy());
    drawerEl.remove(); drawerEl = null; drawerSym = null;
    document.body.style.overflow = "";
    document.querySelectorAll("body > header, body > main, body > footer").forEach((el) => { el.inert = false; });
    if (lastFocus && document.contains(lastFocus)) lastFocus.focus();
  }
  const viewParams = () => { const p = parseHash().p; p.delete("s"); return Object.fromEntries(p); };
  const closeDrawer = () => { if (drawerEl) setHash(current || "overview", viewParams()); };
  function openDrawer(symbol) {
    if (!bySymbol.has(symbol) && !S.indices.some((i) => i.symbol === symbol)) return;
    lastFocus = document.activeElement;
    setHash(current || "overview", { ...viewParams(), s: symbol });
  }
  // One score for every horizon; what differs per horizon is the width of the range and the
  // base rates. Stocks show the chance of beating their market's median stock; indices show how
  // often they have risen over that span in the last five years.
  function forecastGrid(horizons, item) {
    const stock = item && item.rank;
    const rows = Object.entries(horizons).map(([k, f]) => [
      h("span", { class: "h" }, "未來" + HZ[k]),
      h("span", { class: "b" },
        h("span", { class: "small muted num" }, `一個標準差區間 ${px(f.low)} – ${px(f.high)}`),
        stock ? h("span", { class: "small" }, f.p_beat == null ? "跑贏同市場中位數：這個期間沒有可驗證的優勢"
          : ["同排名股票跑贏同市場中位數的比例 ", h("b", { class: "num" }, nf(0).format(f.p_beat * 100) + "%"), h("span", { class: "muted" }, "（擲硬幣 50%；屬上限）")]) : null,
        ok(f.p_up) && !stock ? h("span", { class: "small muted" }, "近 5 年上漲比率 " + nf(0).format(f.p_up * 100) + "%") : null)]);
    return h("div", { class: "stack", style: "gap:8px" },
      stock ? h("div", { class: "row" }, h("span", { class: "small" }, rankText(item) + "（同市場）")) : null,
      h("div", { class: "fc" }, rows));
  }
  const GRADE = { 優異: 2, 良好: 1, 普通: 0, 偏弱: -1, 落後: -2 };
  const gradePill = (r) => (r.grade ? h("span", { class: "pill s" + GRADE[r.grade] }, r.grade) : h("span", { class: "muted small" }, "未滿一年"));
  const scoreCell = (r) => (ok(r.score)
    ? h("span", { class: "row", style: "justify-content:flex-end;flex-wrap:nowrap" }, meter((r.score - 50) / 50), h("b", { class: "num" }, num(r.score, 0)))
    : h("span", { class: "muted" }, "–"));
  const beatText = (v) => (ok(v) ? `贏過 ${num(v, 0)}%` : "–");
  const FP = [["1m", "1 個月"], ["3m", "3 個月"], ["6m", "6 個月"], ["ytd", "今年以來"], ["1y", "1 年"], ["3y", "3 年累積"], ["5y", "5 年累積"], ["10y", "10 年累積"]];

  function fundDrawer(r) {
    const part = (k, label, hint) => [h("span", {}, label), ok(r.parts[k]) ? meter((r.parts[k] - 50) / 50) : h("span", { class: "muted small" }, "無資料"),
      h("span", { class: "num", title: hint }, ok(r.parts[k]) ? num(r.parts[k], 0) : "–")];
    const info = [["基金公司", r.company], ["類別", r.industry], ["計價幣別", r.currency], ["風險等級", r.rr ? "RR" + r.rr : null],
      ["晨星星等", r.stars ? "★".repeat(r.stars) : null], ["經理費", ok(r.fee) ? num(r.fee, 2) + "%" : null], ["成立日", r.inception],
      ["基金規模", ok(r.aum) ? num(r.aum / 1e8, 0) + " 億 " + (r.aum_currency || "") : null], ["配息", r.dist || "不配息／累積"],
      ["經理人", r.manager], ["對比指數", r.bench_name]].filter(([, v]) => v);
    return [
      h("div", { class: "drawer-head" },
        h("div", {}, h("div", { class: "t" }, r.name, h("span", { class: "chip mk" }, r.group), gradePill(r), star(r.symbol)),
          h("div", { class: "row" }, h("span", { class: "p num" }, num(r.close, r.close < 100 ? 4 : 2)), numEl(pct(r.chg1d, 2), r.chg1d),
            h("span", { class: "muted small" }, `淨值日 ${r.date}・${r.currency}`))),
        h("button", { class: "close", type: "button", onclick: closeDrawer }, "關閉")),
      h("div", { class: "panel" }, priceChart(r.symbol, { range: "2y" })),
      h("div", { class: "panel stack" }, h("div", { class: "sec-head" }, h("h3", {}, "績效評估"), scoreCell(r)),
        h("p", {}, r.verdict),
        h("div", { class: "factors" },
          part("peer", "同類排名", "近 1／3／5 年贏過同類基金的比例"), part("excess", "勝過同類平均", "年化報酬與同類平均的差距"),
          part("sharpe", "風險調整報酬", "Sharpe ratio 在同組基金中的位置"), part("drawdown", "抗跌", "三年最大回檔在同組基金中的位置"),
          part("consistency", "穩定度", "6 個月、1 年、3 年、5 年中贏過一半同類的期數比例")),
        h("p", { class: "chart-note" }, "五個面向各換算成 0–100 分，權重為同類排名 35%、勝過同類平均 20%、風險調整報酬 20%、抗跌 15%、穩定度 10%；風險調整報酬與抗跌是在同組基金裡比。管理費超過 1% 的部分，每 0.5 個百分點扣 5 分" + (r.fee_penalty ? `（本基金扣 ${num(r.fee_penalty, 0)} 分）` : "") + "。這樣比的是「同一類裡挑哪一檔」，而不是哪個市場過去漲最多。")),
      h("div", { class: "panel" }, h("h3", {}, "各期間報酬與同類排名"), table([
        { key: "p", label: "期間", left: true, cell: ([, label]) => label },
        { key: "f", label: "本基金", cell: ([k]) => numEl(pct(r.ret[k]), r.ret[k]) },
        { key: "b", label: "對比指數", cell: ([k]) => numEl(pct(r.bench[k]), r.bench[k]) },
        { key: "c", label: "同類平均", cell: ([k]) => numEl(pct(r.cat[k]), r.cat[k]) },
        { key: "r", label: "同類排名", cell: ([k]) => h("span", { class: "num" }, r.rank[k] ? `${r.rank[k].rank} / ${r.rank[k].total}` : "–") },
        { key: "w", label: "贏過同類", cell: ([k]) => h("span", { class: "num" }, r.rank[k] ? num(r.rank[k].beat, 0) + "%" : "–") }],
      FP.filter(([k]) => ok(r.ret[k]))),
        h("p", { class: "chart-note" }, `報酬為${r.currency}計價、含配息，來源為鉅亨網（晨星資料）。` + (ok(r.ret_1y_twd) && r.currency !== "新台幣" ? `換算新台幣的近一年報酬為 ${pct(r.ret_1y_twd)}。` : ""))),
      h("div", { class: "grid g2" },
        h("div", { class: "panel" }, h("h3", {}, "風險"), h("div", { class: "kv" }, [
          ["年化波動（3 年）", ok(r.vol_3y) ? num(r.vol_3y * 100, 1) + "%" : "–"], ["年化波動（1 年）", ok(r.vol_1y) ? num(r.vol_1y * 100, 1) + "%" : "–"],
          ["最大回檔（3 年）", pct(r.mdd_3y)], ["最大回檔（1 年）", pct(r.mdd_1y)], ["Sharpe（3 年）", num(r.sharpe, 2)],
          ["正報酬月份比例", ok(r.win_months) ? num(r.win_months * 100, 0) + "%" : "–"]].map(([k, v]) =>
          h("div", {}, h("div", { class: "k" }, k), h("div", { class: "v num" }, v)))),
          h("p", { class: "chart-note", style: "margin-top:10px" }, "風險數字由每日淨值計算，淨值不含配息還原。")),
        h("div", { class: "panel" }, h("h3", {}, "基金資料"), h("div", { class: "src" }, info.map(([k, v]) => [h("span", { class: "muted" }, k), h("span", {}, v)])))),
      h("div", { class: "panel" }, h("h3", {}, "淨值趨勢（技術面）"), forecastGrid(r.horizons, r),
        h("p", { class: "chart-note" }, "只看淨值走勢的趨勢與動能，與上方的績效評估是兩回事：績效看過去值不值得持有，趨勢看目前的方向。")),
    ];
  }

  function showDrawer(symbol) {
    hideDrawer();
    const r = bySymbol.get(symbol), ix = S.indices.find((i) => i.symbol === symbol);
    const item = r || ix;
    if (!item) return;
    drawerSym = symbol;
    if (r && r.kind === "fund") {
      const fd = h("div", { class: "drawer", role: "dialog", "aria-modal": "true", "aria-label": r.name + " 績效評估" }, fundDrawer(r));
      drawerEl = h("div", { class: "scrim", onclick: (e) => { if (e.target === drawerEl) closeDrawer(); } }, fd);
      document.body.append(drawerEl);
      document.body.style.overflow = "hidden";
      document.querySelectorAll("body > header, body > main, body > footer").forEach((el) => { el.inert = true; });
      fd.querySelector(".close").focus();
      return;
    }
    const body = [];
    body.push(h("div", { class: "drawer-head" },
      h("div", {}, h("div", { class: "t" }, item.name, r ? h("span", { class: "num muted small" }, r.code) : null, r ? mkChip(r.market, r.symbol) : null,
        r ? h("span", { class: "chip" }, r.industry) : null, r ? star(symbol) : null),
      h("div", { class: "row" }, h("span", { class: "p num" }, px(item.close)), numEl(pct(item.chg1d, 2), item.chg1d),
        h("span", { class: "muted small" }, "資料日 " + item.date)),
      r ? tagChips(r) : null),
      h("div", { class: "row", style: "gap:6px;flex-wrap:nowrap;align-self:flex-start" },
        r && r.kind !== "fund" ? h("button", { class: "chip", type: "button", onclick: () => goCompare([...compareList(), symbol]) }, "＋比較") : null,
        h("button", { class: "close", type: "button", onclick: closeDrawer }, "關閉"))));
    if (r && r.plan) {
      const v = [r.watch_first ? h("span", { class: "chip warn", style: "white-space:normal;text-align:left" }, "先觀察：" + r.watch_first.join("・")) : null,
        r.rank ? h("span", { class: "chip mk" }, rankText(r) + "（同市場）") : null,
        ok(r.plan.stop) ? h("span", { class: "chip mk" }, `停損 ${px(r.plan.stop)}` + (ok(r.plan.stop_pct) ? `（−${num(r.plan.stop_pct * 100, 1)}%）` : "") + (ok(r.plan.size) ? `・上限 ${num(r.plan.size * 100, 0)}%` : "")) : null,
        (r.rsi || 0) >= 75 ? h("span", { class: "chip warn" }, `RSI ${num(r.rsi, 0)} 過熱`) : null].filter(Boolean);
      if (v.length) body.push(h("div", { class: "verdict" }, v));
    }
    if (r && r.market === "TW") body.push(marketLine());
    body.push(h("div", { class: "panel" }, priceChart(symbol, { range: "6m", plan: r && r.plan })));
    if (item.horizons) body.push(h("div", { class: "panel" }, h("h3", {}, "相對強弱與區間", help("labels", "預測標籤")), forecastGrid(item.horizons, r), r ? rsLine(r) : null));
    if (r) {
      const F = [["tech", "技術（慢速分數＋距 52 週高點）"], ["chips", "籌碼"], ["fund", "基本面"]];
      const W = ((r.market === "US" ? S.weights_us : S.weights) || {})["1m"] || {};
      const C = r.contrib || {};
      body.push(h("div", { class: "grid g2" },
        h("div", { class: "panel" }, h("h3", {}, "排名從哪裡來（−1 至 +1）", help("score", "分數")), h("div", { class: "factors" },
          F.map(([k, t]) => [h("span", {}, t), ok(r.factors[k]) ? meter(r.factors[k]) : h("span", { class: "muted small" }, "無資料"),
            h("span", { class: "num" }, ok(r.factors[k]) ? signed(r.factors[k], 2) : "–")]),
          h("span", {}, h("b", {}, "綜合")), meter(r.overall), h("b", { class: "num" }, signed(r.overall, 2))),
          h("p", { class: "small", style: "margin-top:8px" }, `綜合 ${signed(r.overall, 2)} ＝ ` + F.filter(([k]) => ok(C[k])).map(([k, t]) => `${t.replace(/（.*）/, "")} ${signed(C[k], 2)}`).join(" ＋ ")
            + `（權重 技術 ${num(W.tech || 0, 2)}・籌碼 ${num(W.chips || 0, 2)}・基本面 ${num(W.fund || 0, 2)}，缺資料的項目不計）`),
          h("p", { class: "small muted" }, `參考（不直接計分）：趨勢 ${ok(r.factors.trend) ? signed(r.factors.trend, 2) : "–"}・動能 ${ok(r.factors.momentum) ? signed(r.factors.momentum, 2) : "–"}・Podcast 聲量 ${ok(r.factors.buzz) ? signed(r.factors.buzz, 2) : "–"}（權重 0）`),
          r.setup ? h("p", { style: "margin-top:10px" }, h("span", { class: "chip mk" }, r.setup)) : null,
          h("p", { class: "chart-note", style: "margin-top:8px" }, "籌碼與基本面的權重都還沒有用足夠歷史驗證，實際影響也不同：拿掉籌碼，台股前 12 名會換 4 檔；拿掉基本面只換 1 檔。本站從 2026 年 11 月起保存個股法人與收盤資料，累積後再依事先寫好的規則決定權重。", help("tactical", "籌碼分與基本面分"))),
        h("div", { class: "panel" }, h("h3", {}, "支持與反方的數據", help("contra", "支持與反方的數據")),
          h("div", { class: "contra" },
            h("div", {}, h("b", { class: "small" }, "支持（讓排名較前的數據）"),
              h("ul", { class: "why" }, r.reasons.length ? r.reasons.map((t) => h("li", { class: "pro" }, t)) : h("li", { class: "muted" }, "沒有"))),
            h("div", {}, h("b", { class: "small" }, "反方（同一份資料裡不利的事實）"),
              h("ul", { class: "why" }, (r.contra || r.risks).length ? (r.contra || r.risks).map((t) => h("li", { class: "con" }, t)) : h("li", { class: "muted" }, "沒有")))),
          h("p", { class: "chart-note" }, "兩欄都由固定規則產生，不是看多或看空的結論，也不改變排名。"))));
      body.push(h("div", { class: "panel" }, h("h3", {}, "風控與出場", help("size", "部位上限")),
        entryText(r) ? h("p", { class: "small" }, entryText(r)) : null,
        h("div", { class: "plan" }, planCells(r)),

        r.watch_first ? h("p", { class: "small" }, h("span", { class: "chip warn" }, "先觀察"), " " + r.watch_first.join("；") + "。這些不代表會漲或會跌，是買進前要先想清楚的事實：股東少、漲得平穩又急的股票，反轉時可能連續跳空穿過停損；停損很遠代表同樣的虧損預算只能買很少。") : null,
        r.plan.stop_note || r.plan.stop_hit ? h("p", { class: "small muted" }, r.plan.stop_hit ? `收盤已低於先前的停損 ${px(r.plan.stop_hit)}。` : r.plan.stop_note) : null,
        r.kind !== "etf" ? exitRules(r) : null,
        h("p", { class: "chart-note" }, "+1σ 上緣只是波動區間的上緣，不是目標價：回測中排名前 20% 的股票，21 個交易日內收盤碰到它的約 40%（盤中最高價約 46%），碰到 −1σ 下緣的約 21%；樣本是大漲期間的今日名單，比例偏高。停損用來控制虧損與部位，不是預測：被停損的股票 20 個交易日後有 62% 高於出場價，和任意一天的 57% 相近；停損把最差 5% 部位的虧損從約 −19% 縮小到約 −16%，報酬沒有顯著差異。" +
          (ok(r.plan.size) ? `部位上限＝1% ÷ 停損距離：就算停損出場，這一檔也只讓整體資金虧 1%。以 100 萬資金為例，這檔最多約 ${num(r.plan.size * 100, 0)} 萬。依停損距離分配是降低波動的設定，不會提高報酬。` : ""))));
      const pctv = (v, d = 1) => (ok(v) ? pct(v, d) : "–");
      const KV = r.kind === "etf"
        ? [["關鍵數據", [["類別", r.industry], ["近一月", pct(r.r20)], ["近一季", pct(r.r60)], ["今年以來", pct(r.ytd)], ["近一年" + (r.market === "TW" ? "（含息）" : "（不含息）"), pct(r.r250)],
          ["近 12 月配息率", ok(r.dist12) ? num(r.dist12 * 100, 1) + "%" : "–"], ...(r.market === "TW" ? divRows(r) : []), ["折溢價", ok(r.prem) ? signed(r.prem, 2) + "%" + (r.nav_date ? `（沿用 ${r.nav_date.slice(5)}）` : r.nav_time ? `（${r.nav_time.slice(0, 5)}）` : "") : "–"],
          ["規模", ok(r.aum) ? nf(0).format(r.aum / 1e8) + " 億" : "–"], ["單日申購贖回", ok(r.flow_day) ? signed(r.flow_day / 1e8, 1) + " 億" : "–"],
          ["一年最大回檔", pct(r.mdd)], ["年化波動", ok(r.vol_ann) ? num(r.vol_ann * 100, 0) + "%" : "–"], ["RSI(14)", num(r.rsi, 0)],
          ["外資 5 日", ok(r.foreign5) ? signed(r.foreign5, 0) + " 張" : "–"], ["投信 5 日", ok(r.trust5) ? signed(r.trust5, 0) + " 張" : "–"]]]]
        : r.market === "TW"
        ? [["基本面", [["本益比", num(r.pe, 1)], ["股價淨值比", num(r.pb, 2)],
            ["ROE（近四季，淨值比 ÷ 本益比推算）", ok(r.roe) ? num(r.roe * 100, 1) + "%" : "–"],
            ["殖利率", ok(r.yield) ? num(r.yield, 2) + "%" + (r.yield_odd ? "（異常，疑似一次性配發，不計分）" : "") : "–"],
            ...divRows(r),
            ["月營收年增", pctRaw(r.rev_yoy)], ["近 3 月營收年增", pctv(r.rev_yoy3)], ["累計營收年增", pctRaw(r.rev_cum_yoy)],
            ["3 月／12 月營收", ok(r.rev_ratio) ? pct(r.rev_ratio - 1, 0) : "–"],
            ["單月營收為近 12 個月最高", r.rev_hi12 == null ? "–" : r.rev_hi12 ? "是" : "否"],
            [`今年累計 EPS${r.eps_period ? "（" + r.eps_period.replace("Q", " 年前 ") + " 季）" : ""}`, num(r.eps, 2)], ["近四季 EPS", num(r.eps_ttm, 2)],
            ["合約負債季增", ok(r.cl_qoq) && !/金融|保險/.test(r.industry) ? pct(r.cl_qoq, 0) : "–"],
            ["毛利率／營益率（今年累計）", ok(r.gm) ? `${num(r.gm, 1)}%／${ok(r.om) ? num(r.om, 1) + "%" : "–"}` : ok(r.om) ? `–／${num(r.om, 1)}%` : "–"],
            ["稅後純益率（今年累計）", ok(r.nm) ? num(r.nm, 1) + "%" : "–"],
            ok(r.pe_pct) ? ["本益比位階（自身 5 年月底）", `${num(r.pe_pct * 100, 0)}%（${r.pe_band[0]}–${r.pe_band[2]} 倍，中位 ${r.pe_band[1]}）`]
              : ["本益比同業位階", r.pe_peer ? `同業中 ${num(r.pe_peer[0] * 100, 0)}% 的本益比比它低（${r.pe_peer[1]} 家；自身 5 年位階要存滿 24 個月）` : "–"],
            ["淨值比位階（5 年月底）", ok(r.pb_pct) ? `${num(r.pb_pct * 100, 0)}%（${r.pb_band[0]}–${r.pb_band[2]} 倍）` : "–"],
            ["配發率（殖利率 × 本益比）", ok(r.payout) ? num(r.payout * 100, 0) + "%" + (r.payout > 1 ? "（高於獲利）" : "") : "–"]]],
          ["籌碼", [["融資餘額", ok(r.margin) ? num(r.margin, 0) + " 張" : "–"], ["融資 5 日變化", pct(r.margin_chg5)],
            ["估算融資維持率", ok(r.maint_est) ? num(r.maint_est * 100, 0) + "%" : "–"],
            ["千張大戶持股", r.tdcc ? num(r.tdcc.big1000, 1) + "%" + (ok(r.tdcc.chg1000) ? `（週 ${signed(r.tdcc.chg1000, 2)}）` : "") : "–"],
            ["股東人數週變化", r.tdcc && ok(r.tdcc.chg_holders) ? pct(r.tdcc.chg_holders) : "–"],
            ["外資持股比例", ok(r.qfii) ? num(r.qfii, 1) + "%" : "–"], ["外資持股 20 日", ok(r.qfii_chg20) ? signed(r.qfii_chg20, 2) + " pp" : "–"],
            ["外資尚可投資", ok(r.qfii_room) ? num(r.qfii_room, 1) + "%" : "–"],
            ["董監質押比", ok(r.insider_pledge) ? pct(r.insider_pledge).replace("+", "") : "–"],
            ["當沖比率（最新一日）", ok(r.daytrade) ? num(r.daytrade * 100, 0) + "%" + (r.daytrade_date ? `（${r.daytrade_date.slice(5)}）` : "") : "–"]]],
          ["技術", [["RSI(14)", num(r.rsi, 0)], ["純超額強度", ok(r.imom) ? signed(r.imom, 1) : "–"], ["距 52 週高點", ok(r.hi52) ? pct(r.hi52 - 1) : "–"]]]]
        : [["基本面", [["本益比 (TTM)", num(r.pe, 1)], ["EPS (TTM)", num(r.eps_ttm, 2)], ["EPS 年增", pctRaw(r.eps_yoy, 0)], ["營收年增", pctRaw(r.rev_yoy, 0)]]],
          ["申報持股", [["議員買 / 賣", `${r.congress_buys ?? 0} / ${r.congress_sells ?? 0}`], ["名人基金淨加碼", signed(r.guru_net, 0)],
            ["內部人 90 日買進", r.insider_us ? r.insider_us.buys + " 筆・" + musd(r.insider_us.buy_value) : "–"],
            ["內部人 90 日賣出", r.insider_us ? r.insider_us.sells + " 筆・" + musd(r.insider_us.sell_value) : "–"]]],
          ["技術", [["RSI(14)", num(r.rsi, 0)], ["年化波動", ok(r.vol_ann) ? num(r.vol_ann * 100, 0) + "%" : "–"], ["純超額強度", ok(r.imom) ? signed(r.imom, 1) : "–"]]]];
      const kvGrid = (rows) => h("div", { class: "kv" }, rows.map(([k, v]) => h("div", {}, h("div", { class: "k" }, k),
        h("div", { class: "v num " + (/^[+-][\d.,]+%$/.test(v) ? cls(parseFloat(v)) : "") }, v))));
      const flowTable = r.market === "TW" && r.kind !== "etf" && ok(r.foreign5) ? h("div", { class: "table-wrap" }, h("table", { class: "mini" },
        h("caption", { class: "small muted" }, "法人買賣超（張，正數為買超）"),
        h("thead", {}, h("tr", {}, h("th", { scope: "col" }, ""), ["5 日", "10 日", "20 日"].map((t) => h("th", { scope: "col", class: "num" }, t)))),
        h("tbody", {}, [["外資", "foreign"], ["投信", "trust"], ["自營商（自行買賣）", "dealer"]].map(([t, k]) => h("tr", {}, h("th", { scope: "row" }, t),
          [5, 10, 20].map((n) => { const v = r[k + n]; return h("td", { class: "num " + cls(v) }, ok(v) ? signed(v, 0) : "–"); })))))) : null;
      body.push(h("div", { class: "panel" }, h("h3", {}, "關鍵數據"),
        KV.map(([g, rows]) => [KV.length > 1 ? h("h4", { class: "kv-g" }, g) : null,
          g === "籌碼" && flowTable ? [flowTable, h("p", { class: "chart-note" }, "自營商的避險部位多為權證避險，不列入。", help("dealer", "自營商"))] : null, kvGrid(rows)])));
    }
    const drawer = h("div", { class: "drawer", role: "dialog", "aria-modal": "true", "aria-label": item.name + " 詳細資料" }, body);
    drawerEl = h("div", { class: "scrim", onclick: (e) => { if (e.target === drawerEl) closeDrawer(); } }, drawer);
    document.body.append(drawerEl);
    document.body.style.overflow = "hidden";
    document.querySelectorAll("body > header, body > main, body > footer").forEach((el) => { el.inert = true; });
    drawer.querySelector(".close").focus();
    const title = drawer.querySelector(".drawer-head .t");
    if (title) document.title = item.name + "｜週三選股雷達";
  }
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeDrawer(); });

  // ---------- views ----------
  const head = (title, lead) => h("div", { class: "stack" }, h("h1", { class: "h2" }, title), lead ? h("p", { class: "lead" }, lead) : null);
  const statBox = (k, v, s, c) => h("div", { class: "stat" }, h("div", { class: "k" }, k),
    h("div", { class: "v " + (/[\u4e00-\u9fff]{2}/.test(v) ? "txt " : "num ") + (c || "") }, v), s ? h("div", { class: "s" }, s) : null);
  const mdLite = (text) => text.split(/\n+/).filter((l) => l.trim()).map((l) =>
    (l.startsWith("#") ? h("h4", {}, l.replace(/^#+\s*/, "")) : h("p", {}, l.replace(/\*\*/g, ""))));

  // Commentary must come from this build's digest (review 2026-11-14d, H): the same data date is not
  // enough - the notes of 2026-11-13 kept numbers from before a rebuild. Otherwise the text is withheld.
  const aiFresh = () => !!AI && AI.data_date === S.data_date && (!S.digest_sha || AI.digest_sha === S.digest_sha);
  const aiBlock = (title, text) => {
    if (!AI || !text) return null;
    if (!aiFresh()) return h("div", { class: "panel" }, h("div", { class: "sec-head" }, h("h3", {}, title),
      h("span", { class: "chip warn" }, "Claude 觀點尚未依本次數據更新")),
      h("p", { class: "small muted" }, "這段文字要用本次建置的數據重寫後才會顯示；頁面上其餘的數字都由固定規則計算，不受影響。"));
    return h("div", { class: "panel" }, h("div", { class: "sec-head" }, h("h3", {}, title),
      h("span", { class: "chip mk" }, "Claude 依本次數據撰寫")),
      h("div", { class: "ai note" }, mdLite(text)));
  };
  // The market phase and the short-term pullback risk, in one line (review 2026-11-14d, C9; Taiwan only).
  const marketLine = () => {
    if (!MK || !MK.risk) return null;
    const G = MK.regime || {}, R = MK.risk;
    const b = (R.buckets || []).find((x) => x.level === R.name);
    return h("p", { class: "small" }, h("b", {}, "市場環境（台股）："),
      `${G.name || "–"}${ok(G.days) ? ` 第 ${G.days} 日` : ""}・短期回檔風險 ${num(R.score, 0)}（${R.name}` +
      (b && b.dd20 ? `；歷來同等級 20 日內跌逾 5% 約 ${num(b.dd20.dd * 100, 0)}%` + (ok(b.dd20.n_eff) && b.dd20.n_eff < 10 ? `，但只有約 ${b.dd20.n_eff} 段獨立行情` : "") : "") + "）", help("riskscore", "短期回檔風險"));
  };
  const entryText = (r) => (r.entry ? `入選：${r.entry.date}（當時收盤 ${px(r.entry.close)}）・至今 ${pct(r.entry.chg)}` : null);
  const rsLine = (r) => (r.rs ? h("p", { class: "small" }, `相對 ${r.market === "US" ? "SPY" : "0050"}：` +
    [["rs20", "近 20 日"], ["rs60", "60 日"], ["rs120", "120 日"]].map(([k, t]) => `${t} ${ok(r.rs[k]) ? signed(r.rs[k] * 100, 1) : "–"}`).join("、") +
    " 個百分點（只顯示，不計分）", help("rs", "相對大盤強弱")) : null);
  const exitRules = (r) => {
    const R = S.pick_rules || { keep_tw: 30, keep_us: 20 };
    return h("p", { class: "small" }, h("b", {}, "出場規則（本站事先寫定，不是預測）："),
      `${r.market === "US" ? "美股" : "台股"}排名跌出前 ${r.market === "US" ? R.keep_us : R.keep_tw}，或被列為處置股，就移出名單；` +
      (r.plan && ok(r.plan.stop) ? `停損 ${px(r.plan.stop)}，入選時固定、之後只上移；` : "") +
      "照精選追蹤時，在下一份名單公布後的下一個交易日開盤調整。名單不看均線或投信連續賣超：20 日均線出場在回測中換手 20 倍、年化少約 23 個百分點。");
  };
  const whyList = (r, nPro, nCon) => h("ul", { class: "why" },
    r.reasons.slice(0, nPro).map((t) => h("li", { class: "pro" }, h("span", { class: "why-k" }, "支持"), t)),
    (r.contra || r.risks).slice(0, nCon).map((t) => h("li", { class: "con" }, h("span", { class: "why-k" }, "反方"), t)));

  const planCells = (r) => [["支撐", px(r.plan.support)],
    ["停損" + (ok(r.plan.stop_pct) ? `（−${num(r.plan.stop_pct * 100, 1)}%）` : ""), px(r.plan.stop)],
    ["一個月 +1σ 上緣（非目標）", px(r.plan.target)],
    ["ATR%（日均波幅）", ok(r.plan.atr_pct) ? num(r.plan.atr_pct * 100, 1) + "%" : "–"],
    ["部位上限", ok(r.plan.size) ? num(r.plan.size * 100, 0) + "% 資金" : "–"]].map(([k, v]) =>
    h("div", {}, h("div", { class: "k" }, k), h("div", { class: "v num" }, v)));
  const dual = (r) => (ok(r.tactical) || ok(r.structural) ? h("div", { class: "dual" },
    [["structural", "基本面"], ["tactical", "籌碼"]].map(([k, t]) => h("span", {}, t, ok(r[k]) ? meter(r[k]) : null,
      h("b", { class: "num" }, ok(r[k]) ? signed(r[k], 2) : "–"))),
    r.setup ? h("span", { class: "chip mk" }, r.setup) : null) : null);
  const TONE = { 1: ["s1", "偏多訊號"], 0: ["s0", "中性"], "-1": ["s-1", "偏空訊號"] };
  // Evidence grade (tested weekly on this site's data) and where today's value sits in its own year.
  const EV_TIP = { A: "五年以上資料、兩段期間方向一致", B: "有統計關係，但樣本短或前後不一致", C: "和加權指數之後的漲跌、回檔沒有可測的關係", D: "歷史資料不足一百二十個交易日" };
  const evidenceRow = (e) => (e ? h("div", { class: "row small", style: "gap:8px" },
    h("span", { class: "chip ev ev-" + e.grade, title: EV_TIP[e.grade] }, `證據 ${e.grade}・${e.text}`),
    ok(e.pct) ? h("span", { class: "muted num" }, `高於一年 ${num(e.pct * 100, 0)}% 的日子`) : null) : null);
  const leadCards = (keys) => {
    const cards = LEAD.cards.filter((c) => !keys || keys.includes(c.key));
    return cards.length ? h("div", { class: "leads" }, cards.map((c) => h("div", { class: "lead-card" },
      h("div", { class: "row", style: "justify-content:space-between" }, h("span", { class: "nm" }, c.name, help(CARD_KB[c.key] || c.key, c.name)),
        c.tone ? h("span", { class: "pill " + TONE[c.tone][0] }, TONE[c.tone][1]) : null),
      h("div", { class: "row" }, h("b", { class: "num lv" }, c.value_text), h("span", { class: "small muted num" }, c.change_text)),
      c.spark && c.spark.length > 2 ? spark(c.spark, true) : null,
      evidenceRow(c.evidence),
      h("p", { class: "small" }, c.reading)))) : null;
  };

  const leadGroups = () => [...new Set(LEAD.cards.map((c) => c.group || "其他"))].map((g) =>
    h("div", { class: "stack" }, h("h4", {}, g), leadCards(LEAD.cards.filter((c) => (c.group || "其他") === g).map((c) => c.key))));
  // Open interest by strike: puts to the left (support below the index), calls to the right (resistance above).
  function optionLadder(o) {
    const top = Math.max(...o.ladder.map((r) => Math.max(r[1], r[2]))) || 1;
    const bar = (v, side) => { const b = h("i", { class: side }); b.style.width = (v / top) * 100 + "%"; return b; };
    const rows = [];
    let spotDone = false;
    [...o.ladder].reverse().forEach(([k, c, pv]) => {
      if (!spotDone && k < o.spot) { rows.push(h("div", { class: "spot" }, `加權指數 ${num(o.spot, 0)}`)); spotDone = true; }
      const tag = [k === o.call_wall ? "買權最大" : null, k === o.put_wall ? "賣權最大" : null, k === o.max_pain ? "Max Pain" : null].filter(Boolean).join("・") || null;
      rows.push(h("div", { class: "lr" }, h("span", { class: "p" }, h("span", { class: "num small" }, pv ? num(pv, 0) : ""), bar(pv, "put")),
        h("span", { class: "k num" }, num(k, 0), tag ? h("span", { class: "chip" + (tag === "Max Pain" ? "" : " mk") }, tag) : null),
        h("span", { class: "c" }, bar(c, "call"), h("span", { class: "num small" }, c ? num(c, 0) : ""))));
    });
    return h("div", { class: "stack" },
      h("div", { class: "row" }, h("b", {}, `${o.expiry.slice(5).replace("-", "/")} 結算${o.monthly ? "（月選）" : "（週選）"}`),
        h("span", { class: "small muted" }, `賣權最大 ${num(o.put_wall, 0)}・買權最大 ${num(o.call_wall, 0)}・Max Pain ${num(o.max_pain, 0)}`)),
      h("p", { class: "chart-note" }, "賣權最大只看指數以下、買權最大只看指數以上，而且都在指數上下 20% 以內：指數上方的賣權已是價內，不是支撐；離指數太遠的履約價多是指數大幅變動前留下的部位。"),
      h("div", { class: "ladder" }, h("div", { class: "lr head" }, h("span", { class: "p" }, "賣權未平倉（口）"), h("span", { class: "k" }, "履約價"), h("span", { class: "c" }, "買權未平倉（口）")), rows));
  }
  const REGIME = { risk_on: ["風險偏好", "rk0", "信用利差仍窄、半導體領漲：股市拉回較可能是買點，可維持股票型與科技型部位。"],
    risk_off: ["風險趨避", "rk2", "信用利差偏高或快速擴大，且半導體落後：宜提高債券、多重資產或現金比重，不急著攤平股票型部位。"],
    mixed: ["輪動／觀望", "rk1", "信用市場與半導體領導地位的訊號不一致：問題較可能出在類股輪動，而不是整體資金面。分散配置、避免單押科技。"] };
  const regimePanel = () => {
    const g = LEAD.regime;
    if (!g) return null;
    const [name, tone, text] = REGIME[g.state];
    return h("div", { class: "panel stack" }, h("div", { class: "sec-head" }, h("h3", {}, "目前的風險環境", help("regime", "風險環境判讀")), h("span", { class: "pill " + tone }, name)),
      h("p", {}, text), leadCards(["hy", "semis"]),
      h("p", { class: "chart-note" }, "由美國高收益債利差與半導體相對強弱（SOXX ÷ SPY）合併判讀，切點為市場常用的經驗值，尚未用本站資料驗證。"));
  };

  const views = {
    async overview() {
      const main = S.indices.filter((i) => i.horizons);
      const funnel = () => {
        if (!MK || !MK.risk) return null;
        const R = MK.risk, G = MK.regime, D = S.picks_diff || {}, warn = MK.alerts.filter((a) => a.level === 2);
        const mark = h("i"); mark.style.left = Math.max(0, Math.min(100, R.score)) + "%";
        const step = (n, title, body, href, link) => h("div", { class: "fn" }, h("div", { class: "fn-h" }, h("span", { class: "fn-n" }, n), h("b", {}, title)), body,
          h("a", { class: "small", href }, link));
        return h("div", { class: "panel stack" }, h("div", { class: "sec-head" }, h("h3", {}, "本週決策順序"), h("span", { class: "small muted" }, "先看能放多少部位，再看放在哪裡")),
          h("div", { class: "funnel" },
            step("1", "短期回檔風險與持股水位", h("div", { class: "stack", style: "gap:6px" },
              h("div", { class: "row" }, h("b", { class: "num", style: "font-size:22px" }, num(R.score, 0)), h("span", { class: "pill " + RISK_CLS[R.tone] }, R.name + "風險"),
                ok(MK.risk_prev) ? h("span", { class: "small muted num" }, `較 ${(MK.risk_prev_date || "").slice(5).replace("-", "/")} ${signed(R.score - MK.risk_prev, 0)}`) : h("span", { class: "small muted" }, "上週尚無資料")),
              h("div", { class: "riskbar", role: "img", "aria-label": `風險分數 ${num(R.score, 0)}，滿分 100` }, mark),
              h("div", { class: "riskbar-scale", "aria-hidden": "true" }, ["低", "中等", "偏高", "高"].map((t) => h("span", {}, t))),
              h("div", {}, "參考持股水位 ", h("b", {}, R.exposure), h("span", { class: "small muted" }, "（經驗法則，未經驗證）")),
              h("div", { class: "small muted" }, `市場週期：${G.name}（第 ${G.days} 個交易日）`)), "#safety", "看組成與歷史回檔機率"),
            step("2", "要先留意的警報", warn.length ? h("ul", { class: "why" }, warn.slice(0, 4).map((a) => h("li", { class: "con" }, a.title)),
              warn.length > 4 ? h("li", { class: "muted" }, `另有 ${warn.length - 4} 項`) : null) : h("p", { class: "muted" }, `目前沒有警戒等級的警報（留意 ${MK.alerts.filter((a) => a.level === 1).length} 項）。`), "#safety", `全部 ${MK.alerts.length} 項警報（警戒 ${warn.length}・留意 ${MK.alerts.length - warn.length}）`),
            step("3", "本週名單的變化", h("div", { class: "stack", style: "gap:6px" },
              h("div", {}, S.picks.slice(0, 3).map((r) => r.name).join("、"), h("span", { class: "muted small" }, " 等 20 檔")),
              D.ref_date ? h("div", { class: "small" }, `較 ${D.ref_date.slice(5)} 名單：新進 ${D.new} 檔` + (D.dropped.length ? `，移出 ${D.dropped.map((x) => x.name).join("、")}` : "，沒有移出")) : h("div", { class: "small muted" }, "下次更新起顯示與上期名單的差異"),
              h("div", { class: "small muted" }, "每檔附部位上限：風險高時，總部位先縮，再談選股。")), "#picks", "看精選 20 檔"),
            step("4", "接下來兩週的事件", (S.calendar || []).length ? h("ul", { class: "cal" }, (() => {
              const mine = (S.calendar || []).filter((c) => c.symbol && (WATCH.has(c.symbol) || S.picks.some((p) => p.symbol === c.symbol)));
              const rest = (S.calendar || []).filter((c) => !mine.includes(c) && !c.symbol);
              return [...mine, ...rest].slice(0, 5).map((c) => h("li", {}, h("b", { class: "num" }, c.date.slice(5).replace("-", "/")), " ", c.text,
                mine.includes(c) ? h("span", { class: "chip mk", style: "margin-left:4px" }, WATCH.has(c.symbol) ? "自選" : "精選") : null));
            })()) : h("p", { class: "muted" }, "沒有已知事件。"), "#method", "完整行事曆在「方法與來源」"),
            ),
          h("p", { class: "small" }, "訂閱：", h("a", { href: "calendar.ics" }, "行事曆（iCal）"), "・", h("a", { href: "feed.xml" }, "本週變化（Atom）")),
          h("p", { class: "chart-note" }, "持股水位是依風險等級給的一般性區間，不是個人化建議；風險分數的切點與歷史表現見「市場安全」。"));
      };
      const weeklyCard = () => {
        const W = S.weekly;
        if (!W) return null;
        if (!W.ref) return h("p", { class: "state" }, `本週變化：本站從 ${W.week} 起每週保存快照，下週三起顯示和上週相比的變化。`);
        const items = [];
        if (W.risk) items.push(h("li", {}, `短期回檔風險 ${num(W.risk.prev, 0)} → ${num(W.risk.now, 0)}（${W.risk.prev_name || "–"} → ${W.risk.name}）`
          + (W.risk.drivers.length ? "，主要來自 " + W.risk.drivers.map((d) => `${d.name} ${num(d.from, 0)}→${num(d.to, 0)}`).join("、") : "")));
        if ((W.cards || []).length) items.push(h("li", {}, "位置大幅移動的指標：" + W.cards.map((c) => `${c.name}（一年百分位 ${num(c.from * 100, 0)} → ${num(c.to * 100, 0)}）`).join("、")));
        if ((W.picks_in || []).length) items.push(h("li", {}, "新進精選：" + W.picks_in.map((x) => x.name).join("、")));
        if ((W.picks_out || []).length) items.push(h("li", {}, "移出精選：" + W.picks_out.map((x) => `${x.name}（${x.why}）`).join("、")));
        return h("div", { class: "panel stack" }, h("div", { class: "sec-head" }, h("h3", {}, "本週變化"), h("span", { class: "small muted num" }, `較 ${W.ref_date}（${W.ref}）`)),
          items.length ? h("ul", { class: "why" }, items) : h("p", { class: "muted" }, "和上週相比沒有明顯變化。"));
      };
      return [
        weeklyCard(),
        funnel(),
        h("div", { class: "tiles" }, S.indices.map((i) => h("button", { class: "tile", type: "button", onclick: () => openDrawer(i.symbol) },
          h("span", { class: "nm" }, i.name, i.date && i.date < S.data_date ? h("span", { class: "small muted num", title: "這個序列的最新資料日（來源公布較晚）" }, ` ${i.date.slice(5).replace("-", "/")}`) : null),
          h("span", { class: "px num" }, px(i.close)),
          h("span", { class: "chg" }, h("span", { class: "num " + cls(i.chg1d) }, "日 " + chgText(i, i.chg1d, 2)), h("span", { class: "num " + cls(i.chg5d) }, "週 " + chgText(i, i.chg5d))),
          spark(i.spark)))),
        h("div", { class: "grid g2" },
          h("div", { class: "panel note" }, h("h3", {}, "本週判讀"), S.narrative.map((n) => h("div", {}, h("h4", {}, n.title), h("p", {}, n.text)))),
          h("div", { class: "panel stack" }, h("h3", {}, "趨勢預測：一週／一月／一季"),
            main.map((i) => h("div", { class: "stack" }, h("div", { class: "row" }, h("b", {}, i.name), h("span", { class: "num muted small" }, px(i.close)),
              h("button", { class: "chip", type: "button", onclick: () => openDrawer(i.symbol) }, "看圖")), forecastGrid(i.horizons))),
            h("p", { class: "chart-note" }, "區間是一個標準差，中心是現價，不是方向預測；上漲比率是近 5 年的歷史統計。" + (() => {
              const t = (S.indices.find((i) => i.symbol === "TWII") || {}).horizons || {};
              const c = Object.keys(HZ).filter((k) => t[k] && ok(t[k].cov)).map((k) => `${HZ[k]} ${num(t[k].cov * 100, 0)}%`);
              return c.length ? `過去 5 年同樣算法的區間，加權指數實際落在其中的比例：${c.join("、")}（常態假設是 68%；期間越長，趨勢越容易衝出區間）。` : "";
            })(),
              h("a", { href: "#learn?k=labels" }, "各種標籤與機率代表什麼？")))),
        aiBlock("AI 觀點", AI && AI.market),
        LEAD.cards.length ? h("div", { class: "panel stack" }, h("h3", {}, "領先指標"), leadGroups(),
          h("p", { class: "chart-note" }, "每張卡每週都用本站資料檢驗：它顯示的數值，和加權指數之後 5 日、20 日的報酬及 20 日內的最大回檔有沒有關係（落後一日，避免用到收盤後才知道的資訊）。A 有支持、B 證據弱、C 無證據、D 歷史不足。只有 A、B 級而且方向和解讀一致的卡才標偏多／偏空，其餘只顯示目前數值在自己一年歷史中的位置。這些指標都不計入任何分數。")) : null,
        (LEAD.options || []).length ? h("div", { class: "panel stack" }, h("h3", {}, "台指選擇權未平倉分布", help("optwall", "選擇權未平倉")),
          h("div", { class: "grid g2" }, LEAD.options.map(optionLadder)),
          h("p", { class: "chart-note" }, `${LEAD.options[0].date} 的未平倉量，各列出未平倉最多的履約價。賣方通常在最大未平倉的價位防守，結算前指數常被壓縮在支撐與壓力之間。`)) : null,
        h("div", { class: "panel" }, h("h3", {}, "台灣加權指數"), priceChart("TWII", { range: "6m" })),
      ];
    },

    async picks() {
      // Portfolio budget: the per-stock caps assume one stock at a time; this scales them to a total.
      const budgetPanel = () => {
        const ex = (MK && MK.risk && MK.risk.exposure_pct) || 50;
        const load = (k, d) => { try { const v = localStorage.getItem(k); return v === null || v === "" ? d : +v; } catch (e) { return d; } };
        const save = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* storage unavailable */ } };
        const fxRate = (S.indices.find((x) => x.symbol === "USDTWD") || {}).close || 32;
        const field = (key, def, attrs, label) => { const el = h("input", { type: "number", value: load(key, def), ...attrs, "aria-label": label, oninput: () => { save(key, el.value); draw(); } }); return el; };
        const cash = field("budget_cash", 1000000, { min: 0, step: 10000, style: "width:8em" }, "總資金（台幣）");
        const share = field("budget_share", ex, { min: 0, max: 100, step: 5, style: "width:4.5em" }, "股票比例（%）");
        const tw = field("budget_tw", 60, { min: 0, max: 100, step: 10, style: "width:4.5em" }, "股票中台股的比例（%）");
        const out = h("div", { class: "stack", style: "gap:6px" });
        const divOf = (x) => (x.r.market === "TW" && x.r.div_last && ok(x.r.div_last.cash) && x.shares ? x.shares * x.r.div_last.cash : null);
        const lots = (n) => (n >= 1000 ? `${Math.floor(n / 1000)} 張` + (n % 1000 ? ` ${n % 1000} 股` : "") : `${n} 股（零股）`);
        const draw = () => {
          const A = Math.max(0, +cash.value || 0), B = Math.min(100, Math.max(0, +share.value || 0)) / 100, T = Math.min(100, Math.max(0, +tw.value || 0)) / 100;
          const rows = [];
          let loss = 0;
          [["TW", T], ["US", 1 - T]].forEach(([mk, part]) => {
            const ps = S.picks.filter((r) => r.market === mk);
            const raw = ps.map((r) => Math.min(0.25, 0.01 / Math.max((r.plan && r.plan.stop_pct) || 0.05, 0.01)));
            const sum = raw.reduce((a, x) => a + x, 0) || 1;
            ps.forEach((r, k) => {
              const amt = A * B * part * raw[k] / sum, price = mk === "US" ? r.close * fxRate : r.close;
              loss += amt * ((r.plan && r.plan.stop_pct) || 0);
              rows.push({ r, amt, shares: price ? Math.floor(amt / price) : 0 });
            });
          });
          const small = rows.filter((x) => x.r.market === "TW" && x.amt > 0 && x.amt < 23400).length;
          out.replaceChildren(
            h("p", { class: "small" }, `股票部位 ${nf(0).format(A * B)} 元：台股 ${num(T * 100, 0)}%、美股 ${num((1 - T) * 100, 0)}%。每個市場內依停損距離分配：停損越近可以放越多，單檔最多 25%。如果全部同時停損，約虧 ${nf(0).format(loss)} 元（總資金的 ${num(A ? loss / A * 100 : 0, 1)}%）。`),
            table([{ key: "n", label: "精選", left: true, cell: (x) => h("span", {}, x.r.name, " ", mkChip(x.r.market, x.r.symbol)) },
              { key: "s", label: "停損距離", val: (x) => x.r.plan && x.r.plan.stop_pct, cell: (x) => h("span", { class: "num" }, x.r.plan && ok(x.r.plan.stop_pct) ? num(x.r.plan.stop_pct * 100, 1) + "%" : "–") },
              { key: "a", label: "試算金額（台幣）", val: (x) => x.amt, cell: (x) => h("span", { class: "num" }, nf(0).format(x.amt)) },
              { key: "q", label: "約當股數", val: (x) => x.shares, cell: (x) => h("span", { class: "num" }, x.r.market === "TW" ? (x.shares ? lots(x.shares) : "不足 1 股") : (x.shares ? `${x.shares} 股` : "不足 1 股（可買零碎股）")) },
              { key: "dv", label: "單次股利（估）", tip: "最近一次每股配息 × 約當股數；單次 2 萬元以上全額扣 2.11% 二代健保補充保費", val: (x) => divOf(x),
                cell: (x) => { const v = divOf(x); return v == null ? h("span", { class: "muted" }, "–") : h("span", { class: "num" + (v >= NHI.min ? " warn-text" : "") }, nf(0).format(v) + (v >= NHI.min ? `（補充保費約 ${nf(0).format(Math.min(v, 1e7) * NHI.rate)}）` : "")); } }],
              rows, { csv: "budget", sort: "a" }),
            small ? h("p", { class: "chart-note" }, `有 ${small} 檔台股單筆金額低於約 2.34 萬元：多數券商最低手續費 20 元，實際費率會比牌告高。`) : null,
            rows.some((x) => (divOf(x) || 0) >= NHI.min) ? h("p", { class: "chart-note" }, "標示的幾檔，照最近一次的配息估算，單次股利會達 2 萬元，發放時會全額扣 2.11% 二代健保補充保費。這是發放金額的估計，下次配息可能不同；ETF 配息中屬於收益平準金或資本利得的部分不扣，實際會比這裡少。", help("nhi", "二代健保補充保費")) : null);
        };
        draw();
        return h("div", { class: "panel stack" }, h("div", { class: "row", style: "flex-wrap:wrap;gap:8px" }, h("b", {}, "部位預算"), "總資金", cash, "元・股票比例", share, "%・其中台股", tw, "%"), out,
          h("p", { class: "chart-note" }, `股票比例預設 ${ex}%，取自短期回檔風險等級（${MK && MK.risk ? MK.risk.name : "–"}）；這是控制總部位的經驗法則，未經驗證，可自行調整。美股精選沒有可驗證的選股優勢，美股比例可以設成 0。台股與美股預設 60／40，只是中性的起點。數字只存在這個瀏覽器。`));
      };
      const portfolioPanel = () => {
        const P = S.portfolio;
        if (!P || !P.TW) return null;
        const box = (mk, label) => {
          const x = P[mk];
          if (!x) return null;
          return h("div", { class: "stack", style: "gap:4px" }, h("b", {}, label),
            h("div", { class: "small" }, `β ${ok(x.beta) ? num(x.beta, 2) : "–"}・年化波動 ${num(x.vol * 100, 0)}%・平均相關 ${ok(x.avg_corr) ? num(x.avg_corr, 2) : "–"}`),
            x.basis === "weekly" ? h("div", { class: "small muted" }, `台美收盤時間不同、休市日也不同，合計改用近 ${x.weeks} 週的週報酬計算；β 是台股對加權指數、美股對 S&P 500 各自的 β 依 60／40 加權。`) : null,
            h("div", { class: "small" }, `一個月虧損超過 ${num(-x.loss95_1m * 100, 1)}%：依過去波動估計，大約每 20 個月會遇到一次。`),
            ok(x.hi52) ? h("div", { class: "small muted" }, `距 52 週高點中位數 ${pct(x.hi52 - 1)}（全體 ${pct(x.hi52_all - 1)}）・近 60 日漲幅中位數 ${pct(x.r60)}（全體 ${pct(x.r60_all)}）`) : null,
            (x.stress || []).length ? h("div", { class: "small" }, h("b", {}, "歷史重演"), `（近 5 年 ${mk === "US" ? "SPY" : "0050"} 最差的 20 日）：`,
              x.stress.map((t) => `${t.to.slice(0, 7)} ${pct(t.bench, 0)}，名單 ${pct(t.picks, 0)}`).join("；")) : null,
            (x.industries || []).length ? h("div", { class: "small" }, h("b", {}, "產業占比"), "（依預設權重）：",
              x.industries.slice(0, 5).map(([n, w, k]) => `${n} ${num(w * 100, 0)}%（${k} 檔）`).join("、") +
              (x.top_pair ? `；走勢最接近：${x.top_pair[0]}／${x.top_pair[1]}（60 日相關 ${num(x.top_pair[2], 2)}）` : "")) : null);
        };
        return h("div", { class: "panel stack" }, h("h3", {}, "這 20 檔放在一起的風險"),
          h("div", { class: "grid g3" }, box("TW", `台股 ${P.TW.n} 檔`), box("US", P.US ? `美股 ${P.US.n} 檔（美元計）` : "美股"), box("ALL", "合計（台幣計，台股 60%／美股 40%）")),
          h("p", { class: "chart-note" }, "依預設權重（停損越近權重越大）與近 60 日波動推估；急跌初期，近期波動會低估之後的風險，所以這不是最壞情況。名單集中在股價接近一年高點、近期大漲的股票，本質上是押動能延續。產業上限算的是檔數，權重卻依停損距離分配，所以停損近的同產業股票可能合計占很大比例。歷史重演是把今天的名單放回過去最差的幾段行情（當時還沒上市的股票用 β 換算），不含最近 60 個交易日，因為名單正是依那段表現選出來的；它是重演，不是預測。"));
      };
      const filter = { m: "ALL" };
      const grid = h("div", { class: "picks" });
      const draw = () => grid.replaceChildren(...S.picks.filter((r) => filter.m === "ALL" || r.market === filter.m).map((r, i) =>
        h("article", { class: "pick", "data-sym": r.symbol },
          h("div", { class: "pick-top" },
            h("div", { class: "pick-id" }, h("div", { class: "rk" }, `#${i + 1}・${r.industry}`, diffBadges(r)),
              h("h3", { class: "t" }, h("a", { class: "pick-link", href: "#picks?s=" + encodeURIComponent(r.symbol) }, r.name), h("span", { class: "num muted small" }, r.code), mkChip(r.market, r.symbol), star(r.symbol))),
            h("div", { class: "pick-px" }, h("div", { class: "p num" }, px(r.close)), h("div", { class: "num small " + cls(r.chg5d) }, "週 " + pct(r.chg5d)))),
          h("div", { class: "scorebar" }, "綜合", meter(r.overall), h("b", { class: "num" }, signed(r.overall, 2)),
            h("span", { class: "chip mk" }, rankText(r)), r.kept ? h("span", { class: "chip", title: "排名仍在緩衝範圍內，續留名單" }, "續留") : null),
          r.watch_first ? h("div", { class: "tags" }, h("span", { class: "chip warn", style: "white-space:normal;text-align:left", title: "不代表會漲或會跌：買進前要先想清楚的事實" }, "先觀察：" + r.watch_first.join("・"))) : null,
          tagChips(r, r.watch_first ? 2 : 3),
          h("div", { class: "hz" }, relText(r) || "", dual(r)),
          whyList(r, 3, 2),
          entryText(r) ? h("p", { class: "small muted" }, entryText(r)) : null,
          h("div", { class: "plan" }, planCells(r)),
          null)));
      const seg = h("div", { class: "seg", role: "group", "aria-label": "市場" }, [["ALL", "全部"], ["TW", "台股"], ["US", "美股"]].map(([k, t]) =>
        h("button", { type: "button", "aria-pressed": String(k === "ALL"), onclick: (e) => {
          filter.m = k; seg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b === e.currentTarget))); draw();
        } }, t)));
      draw();
      const FW = S.follow || { rows: [], summary: {} };
      const trackRows = [...FW.rows].reverse();
      const track = h("div", { class: "panel stack" }, h("h3", {}, "照著精選操作的實際結果", help("track", "實際追蹤")),
        h("div", { class: "row", style: "gap:16px;flex-wrap:wrap" }, ["TW", "US"].map((m) => {
          const x = FW.summary[m];
          const full = x && x.weeks >= ((FW.rules || {}).min_weeks || 26);
          return x ? h("div", { class: "small" }, mkChip(m), " ", h("b", {}, x.verdict),
            x.weeks ? `・已計 ${x.weeks} 週，平均每週超額 ${pct(x.mean_excess, 2)}，累積 ${pct(x.growth, 1)}（同期 ${m === "TW" ? "0050" : "SPY"} ${pct(x.bench_growth, 1)}）` : "",
            full ? `・最大回檔 ${pct(x.max_dd, 1)}・持有 20 個交易日的平均超額 ${pct(x.t20_mean, 2)}，${num((x.beat_share || 0) * 100, 0)}% 的週次贏過 ${m === "TW" ? "0050" : "SPY"}` : "") : null;
        })),
        trackRows.length ? table([
          { key: "d", label: "名單日", left: true, cell: (r) => h("span", { class: "num" }, r.date) },
          { key: "m", label: "市場", left: true, cell: (r) => mkChip(r.market) },
          { key: "e", label: "賣出日", cell: (r) => h("span", { class: "num" }, r.open ? `${r.exit}（持有中）` : r.exit) },
          { key: "n", label: "檔數（換進）", cell: (r) => h("span", { class: "num" }, `${r.n}（${r.new ?? "–"}）` + (r.limit_skip ? `・漲停買不到 ${r.limit_skip}` : "")) },
          { key: "r", label: "扣成本報酬", val: (r) => r.net, cell: (r) => numEl(pct(r.net, 2), r.net) },
          { key: "b", label: "同期 0050／SPY", val: (r) => r.bench, cell: (r) => numEl(pct(r.bench, 2), r.bench) },
          { key: "x", label: "超額報酬", val: (r) => r.excess, cell: (r) => numEl(pct(r.excess, 2), r.excess) },
          { key: "w", label: "跑贏同市場中位數的檔數", val: (r) => r.beat_median, cell: (r) => h("span", { class: "num" }, ok(r.beat_median) ? num(r.beat_median * 100, 0) + "%" : "–") }], trackRows, { csv: "follow" })
          : h("div", { class: "empty" }, "從下週開始累積：每週的名單會在下一個交易日開盤買進、下一份名單公布後的下一個交易日開盤賣出。"),
        h("p", { class: "chart-note" }, "規則在第一週計分前寫定：名單公布後的下一個交易日開盤等權持有；下一份名單公布後的下一個交易日開盤調整。續留的股票不買賣、不扣成本，換進換出的股票扣來回成本（台股 0.585%：手續費兩次加證交稅；美股 0.1%）。進場那天若開盤就漲停，視為買不到，該檔當週以現金計。對照同市場的 0050／SPY 與同市場個股中位數。累積滿 26 週之前一律標「樣本不足」，勝率、持有 20 日的超額與最大回檔也等到那時才顯示；之後平均每週超額的 t 值低於 1，就寫「實際追蹤尚未顯示優勢」。"));
      return [h("div", { class: "sec-head" }, head("精選 20 檔", `從 ${S.counts.tw} 檔台股與 ${S.counts.us} 檔美股中，依同市場排名挑選：處置股不選、上週精選排名仍在前段就續留、同產業最多 3 檔、走勢高度相關的不重複挑。台股在前、美股在後。點卡片看圖表與完整數據。`), seg),
        h("p", { class: "small muted" }, "排名是同一市場內的相對強弱（台股 1 名最強），不是漲跌預測；百分比是過去約三年同排名的股票跑贏同市場中位數的比例。美股沒有測到可驗證的選股優勢，照實標示。部位上限＝願意承擔 1% 資金虧損時，這檔最多買多少。",
          h("a", { href: "#learn?k=picks" }, "選股規則")),
        marketLine(),
        (() => {
          const E = S.regime_edge, by = (E && E.by) || {}, now = E && by[E.now];
          if (!now) return null;
          const bear = by.bear;
          return h("p", { class: "small" }, h("b", {}, "排名在不同市場階段的實測"), `（今日名單回測，偏高，只能當上限）：目前是「${now.name}」，過去同階段 ${now.days} 個交易日（${now.segments} 段），前 12 名之後 20 日平均比中位數多 ${num(now.spread * 100, 1)} 個百分點` +
            (bear && E.now !== "bear" ? `；「${bear.name}」只有 ${bear.days} 天（${bear.segments} 段），多 ${num(bear.spread * 100, 1)} 個百分點，排名 IC ${signed(bear.ic, 2)}` : "") + "。本站不依階段改權重，也不停止選股。", help("regimeedge", "排名在不同市場階段的表現"));
        })(),
        (() => {
          const P = (S.portfolio || {}).TW;
          return P ? h("p", { class: "small" }, `台股精選放在一起：β ${num(P.beta, 2)}・年化波動 ${num(P.vol * 100, 0)}%・一個月 95% 虧損界線 ${pct(P.loss95_1m, 1)}。`,
            h("button", { class: "linkish", type: "button", onclick: () => document.getElementById("picks-risk").scrollIntoView({ block: "start" }) }, "看組合風險與部位預算 ↓")) : null;
        })(),
        (S.picks_diff || {}).ref_date ? h("p", { class: "small" }, `與 ${S.picks_diff.ref_date} 的名單相比：新進 ${S.picks_diff.new} 檔（標示 NEW）` +
          (S.picks_diff.dropped.length ? `；移出 ${S.picks_diff.dropped.map((x) => x.name).join("、")}。` : "；沒有移出。") + "↑↓ 是名次變化，「連續 n 週」是連續上榜的週數。") : null,
        grid, h("div", { id: "picks-risk" }, portfolioPanel()), budgetPanel(), track,
        (() => {  // the first version's "past picks so far", back as a rough, immediate view (2026-11-19)
          const rows = [...(S.picks_track || [])].reverse().flatMap((c) => ["TW", "US"].filter((m) => c[m]).map((m) => ({ date: c.date, m, ...c[m] })));
          if (!rows.length) return null;
          return h("div", { class: "panel stack" }, h("h3", {}, "各週名單至今（粗略）"),
            table([{ key: "d", label: "名單日", left: true, cell: (r) => h("span", { class: "num" }, r.date) },
              { key: "m", label: "市場", left: true, cell: (r) => mkChip(r.m) },
              { key: "n", label: "檔數", cell: (r) => h("span", { class: "num" }, r.n) },
              { key: "t", label: "經過交易日", cell: (r) => h("span", { class: "num" }, r.days) },
              { key: "r", label: "名單平均", cell: (r) => numEl(pct(r.ret, 2), r.ret) },
              { key: "b", label: "同期指數", tip: "台股對加權指數，美股對 S&P 500（價格指數，不含股利）", cell: (r) => numEl(pct(r.bench, 2), r.bench) },
              { key: "x", label: "相差", cell: (r) => numEl(pct(r.excess, 2), r.excess) },
              { key: "w", label: "贏過指數的檔數比例", cell: (r) => h("span", { class: "num" }, ok(r.win) ? num(r.win * 100, 0) + "%" : "–") }], rows, { csv: "picks_so_far" }),
            h("p", { class: "chart-note" }, "每份名單從名單日收盤到最新收盤的等權平均，和同期的加權指數或 S&P 500 比較。不扣交易成本、指數不含股利、不管後來有沒有移出名單，所以只是粗略的即時參考；正式的成績看上面「照著精選操作的實際結果」（隔日開盤進出、扣成本、滿 26 週才下結論）。名單才經過幾天時，差異幾乎都是雜訊。"));
        })()];
    },

    async compare() {
      const P0 = parseHash().p;
      let list = (P0.get("c") || "").split(",").filter((x) => bySymbol.has(x)).slice(0, 4);
      if (!list.length) list = compareList().filter((x) => bySymbol.has(x));
      const rows = list.map((x) => bySymbol.get(x));
      const add = searchBox((r) => goCompare([...list, r.symbol]), { placeholder: "加入股票或 ETF（最多 4 檔）", label: "加入比較", filter: (r) => r.kind !== "fund" });
      const F = [
        ["收盤", (r) => px(r.close)], ["週漲跌", (r) => pct(r.chg5d)], ["近一月", (r) => pct(r.r20)], ["近一季", (r) => pct(r.r60)], ["今年以來", (r) => pct(r.ytd)],
        ["同市場排名", (r) => rankText(r) || "–"], ["綜合分", (r) => (ok(r.overall) ? signed(r.overall, 2) : "–")],
        ["技術貢獻", (r) => (r.contrib && ok(r.contrib.tech) ? signed(r.contrib.tech, 2) : "–")], ["籌碼貢獻", (r) => (r.contrib && ok(r.contrib.chips) ? signed(r.contrib.chips, 2) : "–")],
        ["基本面貢獻", (r) => (r.contrib && ok(r.contrib.fund) ? signed(r.contrib.fund, 2) : "–")],
        ["本益比", (r) => num(r.pe, 1)], ["本益比位階（5 年）", (r) => (ok(r.pe_pct) ? num(r.pe_pct * 100, 0) + "%" : "–")], ["殖利率", (r) => (ok(r.yield) ? num(r.yield, 2) + "%" : "–")],
        ["近四季 EPS", (r) => num(r.eps_ttm, 2)], ["月營收年增", (r) => pctRaw(r.rev_yoy)], ["外資 5 日（張）", (r) => (ok(r.foreign5) ? signed(r.foreign5, 0) : "–")],
        ["外資持股比例", (r) => (ok(r.qfii) ? num(r.qfii, 1) + "%" : "–")], ["當沖比率", (r) => (ok(r.daytrade) ? num(r.daytrade * 100, 0) + "%" : "–")],
        ["年化波動", (r) => (ok(r.vol_ann) ? num(r.vol_ann * 100, 0) + "%" : "–")], ["距 52 週高點", (r) => (ok(r.hi52) ? pct(r.hi52 - 1) : "–")],
        ["停損距離", (r) => (r.plan && ok(r.plan.stop_pct) ? num(r.plan.stop_pct * 100, 1) + "%" : "–")], ["先觀察", (r) => (r.watch_first ? r.watch_first.join("・") : "–")]];
      const tableEl = rows.length ? h("div", { class: "tbl-wrap" }, h("table", { class: "compare" },
        h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "項目"), rows.map((r) => h("th", { scope: "col" }, h("a", { class: "nm-cell", href: "#compare?c=" + list.join(",") + "&s=" + encodeURIComponent(r.symbol) }, h("b", {}, r.name), h("span", { class: "code" }, r.code)), " ",
          h("button", { class: "linkish", type: "button", "aria-label": "從比較移除 " + r.name, onclick: () => goCompare(list.filter((x) => x !== r.symbol)) }, "移除"))))),
        h("tbody", {}, F.map(([label, f]) => h("tr", {}, h("th", { scope: "row" }, label), rows.map((r) => h("td", { class: "num wrap" }, f(r)))))))) : null;
      // prices rebased to 100 at the start of the last 120 sessions, one line per stock (no red/green: these are not up/down marks)
      const chartBox = h("div", { class: "chart", style: "height:260px" });
      if (rows.length) {
        chartLib().then(async () => {
          // the box may not be in the page yet (or have width 0): wait a frame and size to the panel
          if (!chartBox.isConnected || !chartBox.clientWidth) await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          const chart = LightweightCharts.createChart(chartBox, { height: 260, autoSize: true, layout: { background: { color: "transparent" }, textColor: css("--ink-2") },
            grid: { vertLines: { color: css("--line-soft") }, horzLines: { color: css("--line-soft") } }, rightPriceScale: { borderColor: css("--line") }, timeScale: { borderColor: css("--line") } });
          const colours = ["--ma1", "--ma2", "--ma3", "--ink"], styles = [0, 2, 1, 3];
          for (const [i, r] of rows.entries()) {
            try {
              const d = (await load("charts/" + fileOf(r.symbol))).d.slice(-120);
              const base = d[0][4];
              chart.addLineSeries({ color: css(colours[i]), lineWidth: 2, lineStyle: styles[i], title: r.name, priceLineVisible: false })
                .setData(d.map((x) => ({ time: x[0], value: (x[4] / base) * 100 })));
            } catch (e) { /* a missing chart file only drops that line */ }
          }
          chart.timeScale().fitContent();
        });
      }
      return [head("比較", "把 2 到 4 檔股票或 ETF 的事實並排，價格走勢以 120 個交易日前為 100。比較清單寫在網址裡，可以直接分享。"),
        h("div", { class: "panel stack" }, add,
          !rows.length ? h("p", { class: "state" }, "還沒有選股票。可以在上方搜尋，或在任何一檔的詳細資料按「＋比較」。") : null,
          rows.length ? h("div", { class: "row small", style: "flex-wrap:wrap;gap:8px" }, "快速加入精選：",
            S.picks.filter((r) => !list.includes(r.symbol)).slice(0, 6).map((r) => h("button", { class: "chip", type: "button", onclick: () => goCompare([...list, r.symbol]) }, r.name))) : null),
        rows.length ? h("div", { class: "panel stack" }, h("h3", {}, "價格走勢（起點＝100）"), chartBox,
          h("p", { class: "chart-note" }, "線型依序為實線、虛線、點線、長虛線，不用紅綠，因為這裡比的是相對走勢，不是漲跌。")) : null,
        tableEl ? h("div", { class: "panel stack" }, h("h3", {}, "並排比較"), tableEl,
          h("p", { class: "chart-note" }, "數字都不上色：哪一檔比較好取決於你看重什麼，網站不替你判斷。排名與貢獻只比較同一市場內的強弱。")) : null];
    },

    async flows() {
      const F = await load("flows"), s = F.summary || {};
      const state = { key: "foreign" };
      const SER = { foreign: "外資買賣超", trust: "投信買賣超", dealer: "自營商買賣超", total: "三大法人合計" };
      const holder = h("div");
      const drawChart = () => holder.replaceChildren(flowChart(F.history, state.key, SER[state.key], "億元"));
      const seg = h("div", { class: "seg", role: "group", "aria-label": "法人別" }, Object.entries(SER).map(([k, t]) =>
        h("button", { type: "button", "aria-pressed": String(k === state.key), onclick: (e) => {
          state.key = k; seg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b === e.currentTarget))); drawChart();
        } }, t.replace("買賣超", ""))));
      drawChart();
      const cols = (unitLabel) => [
        { key: "n", label: "個股", left: true, cell: (r) => nameCell(r) },
        { key: "v", label: "5 日金額（億）", val: (r) => r.value, cell: (r) => numEl(signed(r.value, 1), r.value) },
        { key: "l", label: unitLabel, val: (r) => r.lots, cell: (r) => numEl(signed(r.lots, 0), r.lots) },
        { key: "s", label: "連續天數", val: (r) => r.streak, cell: (r) => numEl(r.streak ? `${r.streak > 0 ? "連買" : "連賣"} ${Math.abs(r.streak)} 日` : "–", r.streak) }];
      const open = (r) => bySymbol.has(r.code + ".TW") && openDrawer(r.code + ".TW");
      const recent = F.history.filter((r) => ok(r.foreign)).slice(-10).reverse();
      const fut = s.futures;
      return [
        head("外資與三大法人", `集中市場三大法人買賣超（資料至 ${s.last_date || "–"}）。外資連續性與金額是台股中短線最重要的籌碼指標。`),
        h("div", { class: "stats" },
          statBox("外資最新一日", signed(s.foreign_1d, 0) + " 億", s.foreign_streak ? `${s.foreign_streak > 0 ? "連買" : "連賣"} ${Math.abs(s.foreign_streak)} 日` : "", cls(s.foreign_1d)),
          statBox("外資近 5 日", signed(s.foreign_5d, 0) + " 億", "", cls(s.foreign_5d)),
          statBox("外資近 20 日", signed(s.foreign_20d, 0) + " 億", "", cls(s.foreign_20d)),
          statBox("投信近 5 日", signed(s.trust_5d, 0) + " 億", "", cls(s.trust_5d)),
          statBox("自營商近 5 日", signed(s.dealer_5d, 0) + " 億", "", cls(s.dealer_5d)),
          fut ? statBox("外資台指期淨未平倉", signed(fut.net_oi, 0) + " 口", fut.date, cls(fut.net_oi)) : null),
        h("div", { class: "panel stack" }, h("div", { class: "sec-head" }, h("h3", {}, "每日買賣超"), seg), holder),
        h("div", { class: "grid g2" },
          h("div", { class: "panel" }, h("h3", {}, "外資近 5 日買超前 15"), table(cols("張數"), F.foreign_buy, { onRow: open })),
          h("div", { class: "panel" }, h("h3", {}, "外資近 5 日賣超前 15"), table(cols("張數"), F.foreign_sell, { onRow: open })),
          h("div", { class: "panel" }, h("h3", {}, "投信近 5 日買超前 15"), table(cols("張數"), F.trust_buy, { onRow: open })),
          h("div", { class: "panel" }, h("h3", {}, "投信近 5 日賣超前 15"), table(cols("張數"), F.trust_sell, { onRow: open }))),
        (() => {
          const rows = U.filter((r) => r.market === "TW" && ok(r.qfii_chg20));
          if (rows.length < 10) return null;
          const qcols = [
            { key: "n", label: "個股", left: true, cell: (r) => h("span", {}, nameCell(r), " ", mkChip(r.market, r.symbol)) },
            { key: "p", label: "外資持股", val: (r) => r.qfii, cell: (r) => h("span", { class: "num" }, num(r.qfii, 1) + "%") },
            { key: "c", label: "20 日變化", val: (r) => r.qfii_chg20, cell: (r) => numEl(signed(r.qfii_chg20, 2) + " pp", r.qfii_chg20) },
            { key: "r", label: "尚可投資", tip: "距法令上限還能買的比例", val: (r) => r.qfii_room, cell: (r) => h("span", { class: "num" }, ok(r.qfii_room) ? num(r.qfii_room, 1) + "%" : "–") },
            { key: "w", label: "週漲跌", val: (r) => r.chg5d, cell: (r) => numEl(pct(r.chg5d), r.chg5d) }];
          const sorted = [...rows].sort((a, b) => b.qfii_chg20 - a.qfii_chg20);
          return h("div", { class: "grid g2" },
            h("div", { class: "panel stack" }, h("h3", {}, "外資持股比例增加最多（20 日）", help("qfii", "外資持股比例")), table(qcols, sorted.slice(0, 15), { csv: false, onRow: (r) => openDrawer(r.symbol) })),
            h("div", { class: "panel stack" }, h("h3", {}, "外資持股比例減少最多（20 日）"), table(qcols, sorted.slice(-15).reverse(), { csv: false, onRow: (r) => openDrawer(r.symbol) }),
              h("p", { class: "chart-note" }, "買賣超是流量，持股比例是存量：比例已在高檔的股票，再賣的空間比再買大。上櫃股的 20 日變化要累積幾週存檔後才會出現。")));
        })(),
        (() => {  // review 2026-11-14d, C10f: what happened over 20 sessions, no stage names
          const tw = U.filter((r) => r.market === "TW" && r.grid);
          if (tw.length < 20) return null;
          const CELLS = [["up_buy", "股價漲・法人買超"], ["up_sell", "股價漲・法人賣超"], ["dn_buy", "股價跌・法人買超"], ["dn_sell", "股價跌・法人賣超"]];
          const list = h("div", { class: "small", style: "min-height:1.5em" });
          const show = (k, t) => list.replaceChildren(h("b", {}, t + "："), ...tw.filter((r) => r.grid === k).sort((a, b) => a.rank[0] - b.rank[0])
            .flatMap((r, i) => [i ? "、" : "", h("a", { href: `#flows?s=${encodeURIComponent(r.symbol)}` }, r.name)]));
          return h("div", { class: "panel stack" }, h("h3", {}, "法人與股價對照（近 20 日，描述）", help("flowgrid", "法人與股價對照")),
            h("div", { class: "grid g4" }, CELLS.map(([k, t]) => h("button", { type: "button", class: "stat statbtn", onclick: () => show(k, t) },
              h("div", { class: "k" }, t), h("div", { class: "v num" }, tw.filter((r) => r.grid === k).length + " 檔")))),
            list,
            h("p", { class: "chart-note" }, "依近 20 個交易日的股價漲跌（還原除權息）與外資加投信 20 日買賣超，把觀察名單的台股分成四格。這是近 20 日的事實分類，不是階段判斷；同一格的股票之後可能漲也可能跌。點格子列出個股。"));
        })(),
        h("div", { class: "panel stack" }, h("h3", {}, "投信首買：安靜一段時間後開始連買", help("trust", "投信首買")),
          (F.trust_first || []).length ? table([
            { key: "n", label: "個股", left: true, cell: (r) => nameCell(r) },
            { key: "s", label: "連買天數", val: (r) => r.streak, cell: (r) => h("span", { class: "num" }, r.streak + " 日") },
            { key: "q", label: "先前無買超", val: (r) => r.quiet, cell: (r) => h("span", { class: "num" }, r.quiet + " 日") },
            { key: "v", label: "買超金額（億）", val: (r) => r.value, cell: (r) => numEl(signed(r.value, 1), r.value) },
            { key: "l", label: "張數", val: (r) => r.lots, cell: (r) => h("span", { class: "num" }, num(r.lots, 0)) },
            { key: "f", label: "同期外資（億）", val: (r) => r.foreign_value, cell: (r) => numEl(signed(r.foreign_value, 1), r.foreign_value) }],
          F.trust_first, { sort: "v", onRow: open })
            : h("div", { class: "empty" }, "目前沒有符合條件的個股"),
          h("p", { class: "chart-note" }, "條件：先前至少 10 個交易日投信沒有任何買超日，最近連續 2–6 日買超且合計 5,000 萬元以上。用來區分「剛被納入研究名單」與「已經被買很久」的股票；同期外資也買超的更值得留意。未計入分數。")),
        h("div", { class: "panel" }, h("h3", {}, "近 10 個交易日明細（億元）"), table([
          { key: "d", label: "日期", left: true, cell: (r) => h("span", { class: "num" }, r.date) },
          { key: "f", label: "外資", cell: (r) => numEl(signed(r.foreign, 1), r.foreign) },
          { key: "t", label: "投信", cell: (r) => numEl(signed(r.trust, 1), r.trust) },
          { key: "de", label: "自營商", cell: (r) => numEl(signed(r.dealer, 1), r.dealer) },
          { key: "to", label: "合計", cell: (r) => numEl(signed(r.total, 1), r.total) },
          { key: "x", label: "加權指數", cell: (r) => h("span", { class: "num" }, num(r.twii, 0)) }], recent)),
      ];
    },

    async margin() {
      const F = await load("flows"), s = F.summary || {};
      const open = (r) => bySymbol.has(r.code + ".TW") && openDrawer(r.code + ".TW");
      const usage = { key: "u", label: "融資使用率", tip: "融資餘額 ÷ 融資限額", val: (r) => r.usage, cell: (r) => h("span", { class: "num" }, ok(r.usage) ? num(r.usage * 100, 1) + "%" : "–") };
      const shortR = { key: "sr", label: "券資比", tip: "融券餘額 ÷ 融資餘額", val: (r) => r.short_ratio, cell: (r) => h("span", { class: "num" }, ok(r.short_ratio) ? num(r.short_ratio * 100, 1) + "%" : "–") };
      const cols = [
        { key: "n", label: "個股", left: true, cell: (r) => nameCell(r) },
        { key: "m", label: "融資餘額（張）", val: (r) => r.margin, cell: (r) => h("span", { class: "num" }, num(r.margin, 0)) },
        { key: "c", label: "5 日變化", val: (r) => r.chg, cell: (r) => numEl(pct(r.chg), r.chg) },
        { key: "p", label: "股價 5 日", val: (r) => r.price_chg5, cell: (r) => numEl(pct(r.price_chg5), r.price_chg5) },
        usage, shortR,
        { key: "f", label: "訊號", left: true, cell: (r) => (r.chg > 0.05 && r.price_chg5 < -0.02 ? h("span", { class: "chip warn" }, "資增價跌")
          : r.chg < -0.03 && r.price_chg5 > 0.01 ? h("span", { class: "chip" }, "資減價漲") : "") }];
      const riskCols = [
        { key: "n", label: "個股", left: true, cell: (r) => nameCell(r) },
        { key: "me", label: "估算維持率", tip: "收盤價 ÷（估算融資成本 × 0.6）", val: (r) => r.maint_est,
          cell: (r) => (ok(r.maint_est) ? h("b", { class: "num" + (r.maint_est < 1.4 ? " warn-t" : "") }, num(r.maint_est * 100, 0) + "%") : "–") },
        { key: "co", label: "估算融資成本", val: (r) => r.cost, cell: (r) => h("span", { class: "num" }, px(r.cost)) },
        { key: "cl", label: "收盤", val: (r) => r.close, cell: (r) => h("span", { class: "num" }, px(r.close)) },
        { key: "r", label: "近 20 日股價", val: (r) => r.r20, cell: (r) => numEl(pct(r.r20), r.r20) },
        usage,
        { key: "v", label: "融資市值（億）", val: (r) => r.value, cell: (r) => h("span", { class: "num" }, num(r.value, 1)) },
        { key: "c", label: "融資 5 日變化", val: (r) => r.chg, cell: (r) => numEl(pct(r.chg), r.chg) },
        shortR,
        { key: "f", label: "狀態", left: true, cell: (r) => (ok(r.chg) && r.chg > 0.02 ? h("span", { class: "chip warn" }, "仍在加碼融資")
          : ok(r.chg) && r.chg < -0.1 ? h("span", { class: "chip" }, "融資大減，可能已斷頭") : "") }];
      const state = { key: "maint" };
      const SER = {
        maint: ["融資維持率", () => flowChart(F.history, "maint", "大盤融資維持率（估算）", "%",
          { line: true, scale: 100, digits: 1, marks: [[130, "追繳線 130%"], [166.7, "新倉起始 167%"]] })],
        margin_bal: ["融資餘額", () => flowChart(F.history, "margin_bal", "融資餘額", "億元")],
        short_units: ["融券餘額", () => flowChart(F.history, "short_units", "融券餘額", "張")] };
      const hasMaint = F.history.some((r) => ok(r.maint));
      if (!hasMaint) state.key = "margin_bal";
      const holder = h("div");
      const drawChart = () => holder.replaceChildren(SER[state.key][1]());
      const seg = h("div", { class: "seg", role: "group", "aria-label": "指標" }, Object.entries(SER).filter(([k]) => k !== "maint" || hasMaint).map(([k, [label]]) =>
        h("button", { type: "button", "aria-pressed": String(k === state.key), onclick: (e) => {
          state.key = k; seg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b === e.currentTarget))); drawChart();
        } }, label)));
      drawChart();
      const tone = { 充裕: "mk", 正常: "", 偏低: "warn", 斷頭壓力大: "warn" }[s.maint_status] || "";
      return [
        head("融資融券", "融資是散戶槓桿的溫度計。融資維持率看的是這些槓桿離被迫賣出還有多遠：低於 130% 會被追繳，補不出錢就斷頭，賣壓會再把股價往下推。"),
        h("div", { class: "stats" },
          ok(s.maint) ? h("div", { class: "stat" }, h("div", { class: "k" }, "大盤融資維持率（估算）", help("maint", "融資維持率")),
            h("div", { class: "v num" }, num(s.maint * 100, 1) + "%"),
            h("div", { class: "s" }, h("span", { class: "chip " + tone }, s.maint_status), ok(s.maint_chg5) ? ` 一週 ${signed(s.maint_chg5 * 100, 1)} 個百分點` : "")) : null,
          ok(s.maint_cushion) ? statBox("距追繳線的緩衝", num(s.maint_cushion * 100, 1) + "%", "擔保品再跌這麼多，整體就到 130%") : null,
          ok(s.maint_low20) ? statBox("近 20 日最低維持率", num(s.maint_low20 * 100, 1) + "%", "") : null,
          statBox("融資餘額", num(s.margin_bal, 0) + " 億", ok(s.margin_days) ? `約 ${num(s.margin_days, 1)} 日成交值` : "集中市場"),
          statBox("融資一週／一月", `${pct(s.margin_chg5)}／${pct(s.margin_chg20)}`, "", cls(s.margin_chg5)),
          statBox("融券餘額", num(s.short_units, 0) + " 張", ok(s.short_ratio) ? `券資比 ${num(s.short_ratio * 100, 1)}%` : "")),
        h("div", { class: "panel stack" }, h("div", { class: "sec-head" }, h("h3", {}, "走勢"), seg), holder,
          hasMaint ? h("p", { class: "chart-note" }, "融資維持率＝融資擔保品市值 ÷ 融資金額。證交所只公布各股融資張數與全市場融資金額，本站以每日收盤價估算擔保品市值，與券商實際逐戶計算的數字會有出入，適合看水位與方向。") : null),
        leadCards(["retail", "pcr", "sbl"]) ? h("div", { class: "panel stack" }, h("h3", {}, "期貨、選擇權與借券部位"), leadCards(["retail", "pcr", "sbl"]),
          h("p", { class: "chart-note" }, "融資融券是現股的散戶槓桿；期貨與借券反應更快。偏多／偏空為市場常見解讀，未計入分數。")) : null,
        F.sbl ? h("div", { class: "grid g2" }, [["up", "借券賣出餘額增幅前 15（5 日）"], ["down", "借券賣出餘額減幅前 15（5 日）"]].map(([k, title]) =>
          h("div", { class: "panel" }, h("h3", {}, title), table([
            { key: "n", label: "個股", left: true, cell: (r) => nameCell(r) },
            { key: "c", label: "借券餘額變化", val: (r) => r.chg, cell: (r) => numEl(pct(r.chg), r.chg) },
            { key: "v", label: "餘額市值（億）", val: (r) => r.value, cell: (r) => h("span", { class: "num" }, num(r.value, 1)) },
            { key: "s", label: "融券變化", tip: "同期散戶融券餘額的變化", val: (r) => r.short_chg, cell: (r) => numEl(pct(r.short_chg), r.short_chg) },
            { key: "x", label: "借券÷融券", val: (r) => r.sbl_vs_short, cell: (r) => h("span", { class: "num" }, ok(r.sbl_vs_short) ? num(r.sbl_vs_short, 0) + " 倍" : "–") }],
          F.sbl[k], { onRow: open }),
          k === "up" ? h("p", { class: "chart-note" }, (F.sbl.stale ? "本次更新未取得借券資料，以下沿用上次的結果。" : "") + `${F.sbl.ref_date} 至 ${F.sbl.date}，僅列借券餘額市值 5 億元以上個股。借券大增而融券持平，代表放空來自法人而非散戶。`) : null))) : null,
        h("div", { class: "panel stack" }, h("h3", {}, "斷頭壓力觀察：個股融資維持率（估算）", help("maint_stock", "個股融資維持率")),
          (F.margin_risk || []).length ? table(riskCols, F.margin_risk, { onRow: open })
            : h("div", { class: "empty" }, "目前沒有估算維持率低於 145%、或「融資使用率 10% 以上且近 20 日跌逾 15%」的個股"),
          h("p", { class: "chart-note" }, "列出融資市值 3 億元以上、估算維持率低於 145%，或融資使用率 10% 以上且近 20 日跌逾 15% 的個股。交易所不公布融資戶的買進成本，這裡假設融資餘額增加當天以收盤價買進、逐日推估平均成本，並校正到加總等於大盤維持率，所以是粗略的估算。低於 130% 的部位視為已被追繳，因此最低顯示 130%；130–145% 代表再跌幾個百分點就會有新一批追繳。")),
        h("div", { class: "grid g2" },
          h("div", { class: "panel" }, h("h3", {}, "融資增幅前 15（5 日）"), table(cols, F.margin_up, { onRow: open }),
            h("p", { class: "chart-note" }, `比較基準日 ${F.margin_ref_date || "–"}，僅列融資餘額 2,000 張以上個股。`)),
          h("div", { class: "panel" }, h("h3", {}, "融資減幅前 15（5 日）"), table(cols, F.margin_down, { onRow: open }))),
        h("div", { class: "panel stack" }, h("div", { class: "sec-head" }, h("h3", {}, "怎麼看這些指標"), h("a", { class: "small", href: "#learn?k=maint" }, "完整解說")), h("div", { class: "src" }, [
          ["融資維持率", "167% 左右是新融資部位的起點（上市股票融資六成）。150% 以上屬正常；跌到 140% 附近代表多數融資戶已虧損；逼近 130% 時追繳與斷頭會形成連鎖賣壓，但也常是急跌的尾聲。"],
          ["融資使用率", "融資餘額占該股融資限額的比例。越高代表散戶槓桿越集中，下跌時賣壓越重。"],
          ["券資比", "融券餘額 ÷ 融資餘額。偏高代表放空的人多，股價轉強時容易出現回補買盤（軋空）。"],
          ["融資相當於幾日成交值", "融資餘額 ÷ 當日成交值。數字越大，融資一旦集中出場，市場越難消化。"]]
          .map(([k, v]) => [h("b", {}, k), h("span", { class: "small" }, v)]))),
      ];
    },

    async smart() {
      const M = await load("smart_money");
      const C = M.congress || { trades: [], by_ticker: [] };
      const tradeTbl = table([
        { key: "d", label: "交易日", left: true, cell: (r) => h("span", { class: "num" }, r.traded) },
        { key: "n", label: "議員", left: true, cell: (r) => `${r.name}（${r.party}・${r.chamber === "Senate" ? "參" : "眾"}）` },
        { key: "t", label: "代號", left: true, cell: (r) => h("b", { class: "num" }, r.ticker) },
        { key: "k", label: "買賣", left: true, cell: (r) => h("span", { class: "chip " + (r.type === "buy" ? "add" : r.type === "sell" ? "cut" : "") }, r.type === "buy" ? "買進" : r.type === "sell" ? "賣出" : "其他") },
        { key: "a", label: "金額區間", left: true, cell: (r) => h("span", { class: "num" }, r.amount) },
        { key: "f", label: "申報日", cell: (r) => h("span", { class: "num muted" }, r.filed) }], C.trades.slice(0, 20), { csv: "congress-trades" });
      // Twenty rows keep this panel as tall as its neighbour; the rest is one click away.
      const cap = { n: 20 };
      const filtered = () => { const v = q.value.trim().toLowerCase();
        return C.trades.filter((r) => !v || r.name.toLowerCase().includes(v) || r.ticker.toLowerCase().includes(v)); };
      const more = h("button", { class: "linkish", type: "button", onclick: () => { cap.n = cap.n === 20 ? 200 : 20; redraw(); } });
      const redraw = () => { const all = filtered(); tradeTbl.setRows(all.slice(0, cap.n));
        more.textContent = cap.n === 20 ? `顯示全部 ${Math.min(all.length, 200)} 筆` : "只顯示 20 筆"; more.hidden = all.length <= 20; };
      const q = h("input", { type: "search", id: "congress-q", placeholder: "篩選議員或代號", "aria-label": "篩選議員交易",
        oninput: () => redraw() });
      redraw();
      const ACT = { new: "新建倉", add: "加碼", cut: "減碼", hold: "持平", exit: "出清" };
      return [
        head("名人・議員・董監持股", "美國國會議員依法申報的交易、知名投資人 13F 季報持股，以及台股董監事持股與質押。申報都有時間差，請當作方向參考而非即時訊號。"),
        h("div", { class: "grid g2 top wide" },
          h("div", { class: "panel" }, h("h3", {}, "議員近 90 日交易最多的股票"), table([
            { key: "t", label: "代號", left: true, cell: (r) => h("b", { class: "num" }, r.ticker) },
            { key: "b", label: "買進筆數", val: (r) => r.buys, cell: (r) => numEl(r.buys, r.buys) },
            { key: "s", label: "賣出筆數", val: (r) => r.sells, cell: (r) => numEl(r.sells, -r.sells) },
            { key: "n", label: "淨買", val: (r) => r.net, cell: (r) => numEl(signed(r.net), r.net) },
            { key: "m", label: "議員", left: true, wrap: true, cell: (r) => r.members.slice(0, 4).join("、") + (r.members.length > 4 ? ` 等 ${r.members.length} 人` : "") }],
          C.by_ticker.slice(0, 20), { onRow: (r) => bySymbol.has(r.ticker) && openDrawer(r.ticker) })),
          h("div", { class: "panel stack" }, h("div", { class: "sec-head" }, h("h3", {}, "最新議員交易申報"), q), tradeTbl, more,
            C.live === false ? h("p", { class: "chart-note" }, "本週來源無法連線，顯示上次成功取得的資料。") : null)),
        h("h3", {}, "名人基金 13F 持股（美國 SEC 季報）"),
        h("div", { class: "grid g2 top" }, (M.gurus || []).map((g) => h("div", { class: "panel" },
          h("div", { class: "guru-head" }, h("div", {}, h("b", {}, g.person), h("div", { class: "small muted" }, g.name)),
            h("div", { class: "small muted num" }, `${g.period} 季報・${num(g.total_value / 1e8, 0)} 億美元・${g.positions} 檔`)),
          // 13F is due 45 days after quarter end: a period more than 135 days old means a filing was missed
          g.nt_after || (new Date(S.data_date) - new Date(g.period)) / 864e5 > 135
            ? h("p", { class: "small warn-text" }, g.nt_after ? `${g.nt_after} 起改由其他申報人揭露（13F-NT），這裡的持股停在 ${g.period}。` : `最新一季申報尚未取得，持股停在 ${g.period}，已落後超過一季。`) : null,
          table([
            { key: "n", label: "持股", left: true, cell: (r) => h("span", { class: "nm-cell" }, r.ticker ? h("b", {}, r.ticker) : h("span", { class: "muted", title: "SEC 申報只有 CUSIP，查不到對應的交易代號（多為海外註冊公司）" }, "代號未知"), h("span", { class: "code" }, r.name.slice(0, 24))) },
            { key: "w", label: "權重", cell: (r) => h("span", { class: "num" }, num(r.weight * 100, 1) + "%") },
            { key: "a", label: "上季動作", left: true, cell: (r) => h("span", { class: "chip " + r.action }, ACT[r.action] + (ok(r.chg) && r.action !== "hold" ? " " + pct(r.chg, 0) : "")) }],
          g.top.slice(0, 8), { onRow: (r) => bySymbol.has(r.ticker) && openDrawer(r.ticker) }),
          g.exits && g.exits.length ? h("p", { class: "small", style: "margin-top:8px" }, "上季出清：", g.exits.map((e) => h("span", { class: "chip exit", style: "margin-right:4px" }, e.ticker || e.name))) : null))),
        (M.us_insiders && M.us_insiders.trades.length) ? h("div", { class: "grid g2 top" },
          h("div", { class: "panel stack" }, h("h3", {}, "美股內部人 90 日買賣（SEC Form 4）", help("form4", "內部人交易")), table([
            { key: "t", label: "代號", left: true, cell: (r) => h("span", {}, h("b", { class: "num" }, r.ticker), " ", h("span", { class: "small muted" }, r.name)) },
            { key: "b", label: "買進", val: (r) => r.buy_value, cell: (r) => numEl(r.buys ? r.buys + " 筆 " + musd(r.buy_value) : "–", r.buys ? 1 : 0) },
            { key: "s", label: "賣出", val: (r) => r.sell_value, cell: (r) => numEl(r.sells ? r.sells + " 筆 " + musd(r.sell_value) : "–", r.sells ? -1 : 0) },
            { key: "u", label: "非預定賣出", tip: "不在 10b5-1 預定計畫內的賣出金額", val: (r) => r.sell_unplanned, cell: (r) => h("span", { class: "num" }, r.sell_unplanned ? musd(r.sell_unplanned) : "–") },
            { key: "l", label: "最近一筆", cell: (r) => h("span", { class: "num small" }, r.last || "–") }], M.us_insiders.by_ticker, { sort: "b", onRow: (r) => bySymbol.has(r.ticker) && openDrawer(r.ticker) })),
          h("div", { class: "panel stack" }, h("h3", {}, "最新內部人交易"), table([
            { key: "d", label: "交易日", left: true, cell: (r) => h("span", { class: "num" }, r.date) },
            { key: "t", label: "代號", left: true, cell: (r) => h("b", { class: "num" }, r.ticker) },
            { key: "o", label: "內部人", left: true, wrap: true, cell: (r) => r.owner + "（" + r.role + "）" },
            { key: "k", label: "買賣", left: true, cell: (r) => h("span", { class: "chip " + (r.type === "buy" ? "add" : "cut") }, (r.type === "buy" ? "買進" : "賣出") + (r.planned ? "・預定" : "")) },
            { key: "v", label: "金額", cell: (r) => h("span", { class: "num" }, musd(r.value)) }],
            [...M.us_insiders.trades].sort((a, b) => (b.type === "buy") - (a.type === "buy") || (b.date > a.date ? 1 : -1)).slice(0, 30), { csv: "us-insiders" }),
            h("p", { class: "chart-note" }, "只列公開市場的買進與賣出，不含股票獎酬、贈與、行使選擇權與扣稅。「預定」是 10b5-1 預先排定的交易，參考性較低。內部人賣股的理由很多，買進通常只有一個：認為股價被低估。"))) : null,
        h("div", { class: "panel" }, h("h3", {}, "台股董監持股與質押（觀察名單）"), table([
          { key: "n", label: "個股", left: true, cell: (r) => nameCell(r) },
          { key: "p", label: "質押比", val: (r) => r.pledge, cell: (r) => h("span", { class: "num" }, num(r.pledge * 100, 1) + "%") },
          { key: "c", label: "持股較選任時", val: (r) => r.chg, cell: (r) => numEl(pct(r.chg), r.chg) },
          { key: "h", label: "董監持股（張）", val: (r) => r.held, cell: (r) => h("span", { class: "num" }, num(r.held / 1000, 0)) },
          { key: "t", label: "主要持股人", left: true, wrap: true, cell: (r) => r.top.map((t) => t.name).join("、") }],
        M.tw_insiders || [], { sort: "p", onRow: (r) => openDrawer(r.code + ".TW") }),
          h("p", { class: "chart-note" }, "質押比偏高代表大股東以持股借款，股價下跌時有追繳與賣壓風險。")),
      ];
    },

    async fund() {
      const P0 = parseHash().p;
      const state = { m: P0.get("m") || "ALL", q: (P0.get("q") || "").toLowerCase(),
        cols: P0.get("cols") || (window.matchMedia("(max-width: 560px)").matches ? "core" : "all") };
      // the filter, search and column set live in the address, so a filtered table can be shared
      const keep = () => { const p = new URLSearchParams(); if (state.m !== "ALL") p.set("m", state.m); if (state.q) p.set("q", state.q);
        if (state.cols !== "all") p.set("cols", state.cols); if (state.quad && state.quad !== "ALL") p.set("quad", state.quad);
        const sym = parseHash().p.get("s"); if (sym) p.set("s", sym);
        history.replaceState(null, "", "#fund" + (p.toString() ? "?" + p : "")); };
      const cols = [
        { key: "n", label: "個股", left: true, cell: (r) => h("span", {}, nameCell(r), " ", mkChip(r.market, r.symbol)) },
        { key: "i", label: "產業", left: true, cell: (r) => r.industry },
        { key: "c", label: "收盤", val: (r) => r.close, cell: (r) => h("span", { class: "num" }, px(r.close)) },
        { key: "w", label: "週漲跌", val: (r) => r.chg5d, cell: (r) => numEl(pct(r.chg5d), r.chg5d) },
        { key: "pe", label: "本益比", val: (r) => r.pe, cell: (r) => h("span", { class: "num" }, num(r.pe, 1)) },
        { key: "pp", label: "本益比位階", tip: "台股：目前本益比高於過去 5 年多少比例的月底", val: (r) => r.pe_pct, cell: (r) => h("span", { class: "num" }, ok(r.pe_pct) ? num(r.pe_pct * 100, 0) + "%" : "–") },
        { key: "pb", label: "淨值比", val: (r) => r.pb, cell: (r) => h("span", { class: "num" }, num(r.pb, 2)) },
        { key: "y", label: "殖利率", tip: "超過 15%，或隱含配發率超過 150% 的標「異常」，不計分", val: (r) => (r.yield_odd ? null : r.yield), cell: (r) => h("span", { class: "num" }, ok(r.yield) ? num(r.yield, 1) + "%" + (r.yield_odd ? "（異常）" : "") : "–") },
        { key: "rv", label: "營收年增", tip: "台股為最新月營收，美股為最新一季", val: (r) => r.rev_yoy, cell: (r) => numEl(pctRaw(r.rev_yoy), r.rev_yoy) },
        { key: "rm", label: "營收動能", tip: "近 3 個月平均營收 ÷ 近 12 個月平均營收 − 1（僅台股）", val: (r) => (ok(r.rev_ratio) ? r.rev_ratio - 1 : null),
          cell: (r) => (ok(r.rev_ratio) ? h("span", {}, numEl(pct(r.rev_ratio - 1, 0), r.rev_ratio - 1),
            r.rev_cross === "up" ? h("span", { class: "chip add", style: "margin-left:4px" }, "剛轉強") : r.rev_cross === "down" ? h("span", { class: "chip cut", style: "margin-left:4px" }, "剛轉弱") : null) : "–") },
        { key: "cl", label: "合約負債季增", tip: "客戶預付款的季增率（僅台股；占資產比重低的公司意義不大）", val: (r) => (/金融|保險/.test(r.industry) ? null : r.cl_qoq),
          cell: (r) => (ok(r.cl_qoq) && !/金融|保險/.test(r.industry) ? h("span", {}, numEl(pct(r.cl_qoq, 0), r.cl_qoq), ok(r.cl_share) ? h("span", { class: "small muted num" }, ` 占資產 ${num(r.cl_share, 0)}%`) : null) : "–") },
        { key: "r3", label: "近 3 月營收年增", tip: "近 3 個月營收合計和去年同期比（僅台股；只顯示，不計分）", val: (r) => r.rev_yoy3,
          cell: (r) => (ok(r.rev_yoy3) ? h("span", {}, numEl(pct(r.rev_yoy3, 0), r.rev_yoy3), r.rev_hi12 ? h("span", { class: "small muted" }, "・12 月高") : null) : "–") },
        { key: "roe", label: "ROE", tip: "台股：淨值比 ÷ 本益比推算的近四季 ROE；只顯示，不計分", val: (r) => r.roe, cell: (r) => h("span", { class: "num" }, ok(r.roe) ? num(r.roe * 100, 1) + "%" : "–") },
        { key: "e", label: "近四季 EPS", tip: "台股以收盤價 ÷ 本益比推算，美股為近四季合計；虧損股沒有本益比，顯示 –", val: (r) => r.eps_ttm, cell: (r) => h("span", { class: "num" }, num(r.eps_ttm, 2)) },
        { key: "eg", label: "EPS 年增", val: (r) => r.eps_yoy, cell: (r) => numEl(pctRaw(r.eps_yoy, 0), r.eps_yoy) },
        { key: "r", label: "RSI", val: (r) => r.rsi, cell: (r) => h("span", { class: "num" }, num(r.rsi, 0)) },
        { key: "im", label: "純超額強度", tip: "扣掉大盤漲跌後，個股自己的動能（約為標準差倍數）", val: (r) => r.imom, cell: (r) => h("span", { class: "num" }, ok(r.imom) ? signed(r.imom, 1) : "–") },
        { key: "tc", label: "籌碼分", tip: "外資、投信、融資（只有台股）", val: (r) => r.tactical, cell: (r) => h("span", { class: "num" }, ok(r.tactical) ? signed(r.tactical, 2) : "–") },
        { key: "st", label: "基本面分", tip: "財報＋申報持股", val: (r) => r.structural, cell: (r) => h("span", { class: "num" }, ok(r.structural) ? signed(r.structural, 2) : "–") },
        { key: "o", label: "綜合分", val: (r) => r.overall, cell: (r) => h("span", { class: "row", style: "justify-content:flex-end;flex-wrap:nowrap" }, meter(r.overall), h("b", { class: "num" }, signed(r.overall, 2))) }];
      const SETS = { core: ["精簡", ["n", "c", "w", "o"]], val: ["評價", ["n", "c", "pe", "pp", "pb", "roe", "y"]], grow: ["成長", ["n", "rv", "r3", "rm", "cl", "e", "eg"]],
        chips: ["籌碼", ["n", "w", "tc", "st", "o"]], tech: ["技術", ["n", "c", "w", "r", "im", "o"]], all: ["全部", null] };
      if (!SETS[state.cols]) state.cols = "all";
      const makeTable = () => { const keys = SETS[state.cols][1];
        const t = table(keys ? cols.filter((c) => keys.includes(c.key)) : cols, U, { sort: keys && !keys.includes("o") ? keys[1] : "o", csv: "fundamentals", onRow: (r) => openDrawer(r.symbol) });
        // table row <-> dot: hovering a row rings its dot
        t.addEventListener("pointerover", (e) => { const tr = e.target.closest("tr[data-sym]");
          svg.querySelectorAll(".sc-dot.hl").forEach((n) => n.classList.remove("hl"));
          if (tr) { const dot = svg.querySelector(`.sc-dot[data-sym="${CSS.escape(tr.dataset.sym)}"]`); if (dot) { dot.classList.add("hl"); svg.append(dot); } } });
        return t; };
      let tbl;
      const QUAD = { ALL: ["全部", () => true], pp: ["基本面佳・籌碼強", (r) => r.structural >= 0 && r.tactical >= 0], pn: ["基本面佳・籌碼弱", (r) => r.structural >= 0 && r.tactical < 0],
        np: ["基本面弱・籌碼強", (r) => r.structural < 0 && r.tactical >= 0], nn: ["基本面弱・籌碼弱", (r) => r.structural < 0 && r.tactical < 0] };
      state.quad = QUAD[P0.get("quad")] ? P0.get("quad") : "ALL";
      const inMarket = (r) => state.m === "ALL" || (state.m === "TWO" ? r.symbol.endsWith(".TWO") : state.m === "TW" ? r.market === "TW" && !r.symbol.endsWith(".TWO") : r.market === state.m);
      const shown = () => U.filter((r) => inMarket(r) &&
        (!state.q || (r.name + r.code + r.industry).toLowerCase().includes(state.q)) &&
        (state.quad === "ALL" || (ok(r.tactical) && ok(r.structural) && QUAD[state.quad][1](r))));
      // Scatter: x = short-term read, y = structural read. Click a dot for the stock, a corner label to filter the table.
      const NS = "http://www.w3.org/2000/svg", W = 640, H = 340, P = 34;
      const sx = (v) => P + ((v + 1) / 2) * (W - 2 * P), sy = (v) => H - P - ((v + 1) / 2) * (H - 2 * P);
      const svg = document.createElementNS(NS, "svg");
      svg.setAttribute("viewBox", `0 0 ${W} ${H}`); svg.setAttribute("class", "scatter"); svg.setAttribute("role", "img");
      svg.setAttribute("aria-label", "籌碼分與基本面分的象限散佈圖");
      const el = (tag, attrs, text) => { const n = document.createElementNS(NS, tag); Object.entries(attrs).forEach(([k, v]) => n.setAttribute(k, v)); if (text != null) n.textContent = text; return n; };
      const quadBtns = h("div", { class: "seg", role: "group", "aria-label": "象限" }, Object.entries(QUAD).map(([k, [t]]) =>
        h("button", { type: "button", "data-q": k, "aria-pressed": String(k === "ALL"), onclick: () => { state.quad = k; apply(); } }, t)));
      const drawScatter = () => {
        const rows = shown().filter((r) => ok(r.tactical) && ok(r.structural));
        svg.replaceChildren(
          el("rect", { x: P, y: P, width: W - 2 * P, height: H - 2 * P, class: "sc-frame" }),
          el("line", { x1: sx(0), y1: P, x2: sx(0), y2: H - P, class: "sc-axis" }), el("line", { x1: P, y1: sy(0), x2: W - P, y2: sy(0), class: "sc-axis" }),
          el("text", { x: W - P - 6, y: P + 14, "text-anchor": "end", class: "sc-q" }, "基本面佳・籌碼強"), el("text", { x: P + 6, y: P + 14, class: "sc-q" }, "基本面佳・籌碼弱"),
          el("text", { x: W - P - 6, y: H - P - 6, "text-anchor": "end", class: "sc-q" }, "基本面弱・籌碼強"), el("text", { x: P + 6, y: H - P - 6, class: "sc-q" }, "基本面弱・籌碼弱"),
          el("text", { x: W / 2, y: H - 8, "text-anchor": "middle", class: "sc-l" }, "籌碼分 →"), el("text", { x: 12, y: H / 2, "text-anchor": "middle", class: "sc-l", transform: `rotate(-90 12 ${H / 2})` }, "基本面分 →"),
          ...rows.map((r) => { const c = el("circle", { cx: sx(r.tactical), cy: sy(r.structural), r: S.picks.some((x) => x.symbol === r.symbol) ? 5.5 : 4,
            class: "sc-dot " + (r.market === "TW" ? "tw" : "us") + (S.picks.some((x) => x.symbol === r.symbol) ? " pick" : ""), "data-sym": r.symbol, tabindex: 0 });
            c.append(el("title", {}, `${r.name} ${r.code}｜籌碼 ${signed(r.tactical, 2)}・基本面 ${signed(r.structural, 2)}・綜合 ${signed(r.overall, 2)}`));
            c.addEventListener("click", () => openDrawer(r.symbol));
            c.addEventListener("keydown", (e) => { if (e.key === "Enter") openDrawer(r.symbol); });
            return c; }));
      };
      const count = h("span", { class: "small muted" });
      const apply = () => { const rows = shown(); tbl.setRows(rows); drawScatter(); keep();
        count.textContent = rows.length ? `${rows.length} 檔` : "沒有符合的個股";
        quadBtns.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.q === state.quad))); };
      tbl = makeTable();
      drawScatter();
      const segOf = (label, items, key, after) => { const g = h("div", { class: "seg", role: "group", "aria-label": label }, items.map(([k, t]) =>
        h("button", { type: "button", "aria-pressed": String(k === state[key]), onclick: (e) => {
          state[key] = k; g.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b === e.currentTarget))); if (after) after(); apply();
        } }, t))); return g; };
      const seg = segOf("市場", [["ALL", "全部"], ["TW", "上市"], ["TWO", "上櫃"], ["US", "美股"]], "m");
      const colSeg = segOf("欄位組", Object.entries(SETS).map(([k, [t]]) => [k, t]), "cols", () => { const nt = makeTable(); tbl.replaceWith(nt); tbl = nt; });
      const q = h("input", { type: "search", id: "fund-q", placeholder: "搜尋名稱、代號或產業", "aria-label": "搜尋個股", value: state.q,
        oninput: () => { state.q = q.value.trim().toLowerCase(); apply(); } });
      queueMicrotask(apply);
      return [
        head("財報與各項指標", "觀察名單全部個股的評價、成長與技術指標。點欄位標題排序，點列看圖表。台股財報來自證交所公開資訊，美股來自 SEC XBRL 申報。"),
        h("p", { class: "small muted" }, "每個欄位的意義與本站的計分方式：", h("a", { href: "#learn?k=pe" }, "基本面與財報解說"), "。合約負債（客戶預付款）季增常領先營收一到兩季，", h("a", { href: "#learn?k=cl" }, "說明在此"), "。"),
        h("div", { class: "panel stack" }, h("div", { class: "sec-head" }, h("h3", {}, "因子象限圖：籌碼 × 基本面", help("tactical", "籌碼分與基本面分")), quadBtns),
          svg, h("p", { class: "chart-note" }, "每個點是一檔股票（藍＝台股、灰＝美股，較大的點是本週精選）。點一下看個股，按象限按鈕會同時篩選下方表格；滑過表格的列，對應的點會被圈出來。")),
        h("div", { class: "panel stack" }, h("div", { class: "row", style: "flex-wrap:wrap;gap:8px" }, seg, colSeg, q, count), tbl,
          h("p", { class: "chart-note" }, "篩選、搜尋與欄位組都會寫進網址，可以直接分享這張表的目前狀態。")),
        (S.industries || []).length ? h("div", { class: "panel stack" }, h("h3", {}, "台股產業概況（上市＋上櫃，近 20 日成交值 2,000 萬以上、5 檔以上的產業）", help("industry", "產業概況")), table([
          { key: "n", label: "產業", left: true, cell: (g) => g.name },
          { key: "c", label: "檔數", val: (g) => g.n, cell: (g) => h("span", { class: "num" }, g.n) },
          { key: "m", label: "近一月相對大盤", tip: "產業內報酬中位數減加權指數（都用未還原收盤）", val: (g) => g.rel20, cell: (g) => numEl(ok(g.rel20) ? signed(g.rel20 * 100, 1) + " pp" : "–", g.rel20) },
          { key: "q", label: "近一季相對大盤", val: (g) => g.rel60, cell: (g) => numEl(ok(g.rel60) ? signed(g.rel60 * 100, 1) + " pp" : "–", g.rel60) },
          { key: "s", label: "成交值占比", val: (g) => g.share, cell: (g) => h("span", { class: "num" }, ok(g.share) ? num(g.share * 100, 1) + "%" : "–") },
          { key: "d", label: "占比變化", tip: "近 20 日對前 20 日，百分點", val: (g) => g.share_chg, cell: (g) => h("span", { class: "num" }, ok(g.share_chg) ? signed(g.share_chg * 100, 1) + " pp" : "–") },
          { key: "k", label: "強勢股家數", tip: "60 日報酬在全體流動股前 20% 的家數", val: (g) => g.strong, cell: (g) => h("span", { class: "num" }, g.strong) },
          { key: "b", label: "產業內最強／最弱（20 日）", left: true, wrap: true, cell: (g) => h("span", { class: "small" },
            g.best ? `${g.best[1]} ${pct(g.best[2], 0)}` : "–", "／", g.worst ? `${g.worst[1]} ${pct(g.worst[2], 0)}` : "–") },
          { key: "w", label: "觀察名單／精選", val: (g) => g.watch, cell: (g) => h("span", { class: "num" }, `${g.watch ?? 0}／${g.picks ?? 0}`) }], S.industries, { sort: "s", csv: "industries" }),
          h("p", { class: "chart-note" }, "描述成交集中在哪些產業，不是預測。本站檢驗：成交值占比上升的產業之後 20 日沒有比較強，產業內落後的股票也沒有追上同業（約 900 檔流動股，之後 20 日反而少 2.2%），所以這裡不用「輪動」「補漲」。")) : null,
      ];
    },

    async watch() {
      // #watch?add=NXPI,2330.TW adds symbols from a link (a name not tracked yet waits for the next update)
      // names are separated by "~" (fund ids such as F-B15,080 contain a comma); a plain comma list also works
      const adds = ((parseHash().p.get("add") || "").toUpperCase().match(/F-[A-Z0-9]+(?:,\d+(?![\w.]))?|[^,~\s]+/g) || [])
        .filter((x) => /^[A-Z0-9.^,-]{1,20}$/.test(x));
      if (adds.length) {
        adds.forEach((x) => { if (!WATCH.has(x)) toggleWatch(x); });
        history.replaceState(null, "", "#watch");  // a reload must not re-add a name removed later
      }
      const issues = (r) => [r.overall <= -0.15 ? "綜合評分偏空" : null, ok(r.tactical) && r.tactical <= -0.3 ? "籌碼明顯轉弱" : null,
        ok(r.rsi) && r.rsi >= 75 ? "RSI 過熱" : null, ok(r.maint_est) && r.maint_est < 1.4 ? "融資維持率偏低" : null,
        ...(r.tags || []).filter(([, tone]) => tone < 0).map(([t]) => t)].filter(Boolean);
      // A fund's warning signs are about whether it still earns its place, not about next week.
      const fundIssues = (r) => [["偏弱", "落後"].includes(r.grade) ? `績效評等${r.grade}` : null,
        ok(r.beat && r.beat["3y"]) && r.beat["3y"] < 40 ? `3 年同類排名只贏 ${num(r.beat["3y"], 0)}%` : null,
        ok(r.excess_ann) && r.excess_ann <= -0.03 ? `年化落後指數 ${num(-r.excess_ann * 100, 1)} 個百分點` : null,
        ok(r.mdd_3y) && r.mdd_3y <= -0.35 ? `3 年最大回檔 ${pct(r.mdd_3y, 0)}` : null,
        r.horizons && r.horizons["1m"].score <= -0.45 ? "近期淨值明顯走低" : null].filter(Boolean);
      const holder = h("div", { class: "stack", style: "gap:20px" });
      // Add anything the site covers - stocks, ETFs and funds - by name or code.
      const pool = [...bySymbol.values()].filter((r) => r && r.symbol && r.name);
      const sugg = h("div", { class: "sugg" });
      const q = h("input", { type: "search", id: "watch-q", placeholder: "輸入名稱或代號加入自選，例如 台積電、0050、安聯台灣科技", "aria-label": "搜尋要加入自選的股票、ETF 或基金",
        oninput: () => {
          const v = q.value.trim().toLowerCase();
          const hits = v ? pool.filter((r) => (r.name + " " + (r.code || "") + " " + r.symbol).toLowerCase().includes(v)).slice(0, 8) : [];
          sugg.replaceChildren(...hits.map((r) => h("button", { type: "button", class: "sugg-item", onclick: () => {
            if (!WATCH.has(r.symbol)) toggleWatch(r.symbol);
            q.value = ""; sugg.replaceChildren(); draw();
          } }, WATCH.has(r.symbol) ? "★ " : "☆ ", h("b", {}, r.name), " ", h("span", { class: "muted small num" }, r.code || r.symbol), " ",
            h("span", { class: "chip" }, r.kind === "fund" ? "基金" : r.kind === "etf" ? "ETF" : r.market === "US" ? "美股" : "台股"))));
        } });
      const draw = () => {
        const rows = [...WATCH].map((s) => bySymbol.get(s) || { symbol: s, gone: true });
        const live = rows.filter((r) => !r.gone && r.kind !== "fund"), gone = rows.filter((r) => r.gone), funds = rows.filter((r) => r.kind === "fund");
        const rm = (r) => h("button", { class: "linkish", type: "button", onclick: (e) => { e.stopPropagation(); toggleWatch(r.symbol); draw(); } }, "移除");
        holder.replaceChildren(...[
          !rows.length ? h("div", { class: "panel empty stack", style: "align-items:center" }, h("div", {}, "還沒有自選標的"),
            h("div", { class: "small" }, "用上方搜尋框加入，或在任何個股、ETF、基金的詳細頁與表格上按 ☆。名單只存在這台裝置的瀏覽器，不會上傳。"),
            h("div", { class: "row" }, h("a", { href: "#picks" }, "從精選 20 檔挑"), h("a", { href: "#funds" }, "從基金評比挑"))) : null,
          rows.length ? (() => {  // backup / move the list: a link that rebuilds it on any device (#watch?add=...)
            const link = location.origin + location.pathname + "#watch?add=" + [...WATCH].map(encodeURIComponent).join("~");
            const btn = h("button", { class: "linkish", type: "button", onclick: async () => {
              try { await navigator.clipboard.writeText(link); btn.textContent = "已複製連結"; } catch (e) { window.prompt("複製這個連結：", link); }
            } }, "複製自選清單連結");
            return h("p", { class: "small muted" }, "名單只存在這台裝置。要備份或搬到手機，", btn, "，在另一台裝置打開即可加入。");
          })() : null,
          rows.length ? h("div", { class: "stats" },
            statBox("自選股票／ETF", String(live.length), live.length ? `排名在前四分之一 ${live.filter((r) => r.rank && r.rank[0] / r.rank[1] <= 0.25).length}・後四分之一 ${live.filter((r) => r.rank && r.rank[0] / r.rank[1] > 0.75).length}` : ""),
            statBox("自選基金", String(funds.length), funds.length ? `優異或良好 ${funds.filter((r) => ["優異", "良好"].includes(r.grade)).length} 檔` : ""),
            statBox("有警訊", String(live.filter((r) => issues(r).length).length + funds.filter((r) => fundIssues(r).length).length), "見「需要留意」欄"),
            MK && MK.risk ? statBox("目前市場風險", `${num(MK.risk.score, 0)}・${MK.risk.name}`, `參考持股 ${MK.risk.exposure}`) : null) : null,
          live.length ? h("div", { class: "panel stack" }, h("h3", {}, "股票與 ETF 健檢"), table([
            { key: "n", label: "標的", left: true, cell: (r) => h("span", {}, nameCell(r), " ", mkChip(r.market, r.symbol)) },
            { key: "c", label: "收盤", val: (r) => r.close, cell: (r) => h("span", { class: "num" }, px(r.close)) },
            { key: "w", label: "週漲跌", val: (r) => r.chg5d, cell: (r) => numEl(pct(r.chg5d), r.chg5d) },
            { key: "o", label: "綜合分", val: (r) => r.overall, cell: (r) => h("span", { class: "row", style: "justify-content:flex-end;flex-wrap:nowrap" }, meter(r.overall), h("b", { class: "num" }, signed(r.overall, 2))) },
            { key: "2", label: "同市場排名", val: (r) => r.rank && -r.rank[0], cell: (r) => h("span", { class: "num" }, r.rank ? `${r.rank[0]}／${r.rank[1]}` : "–") },
            { key: "t", label: "籌碼分", val: (r) => r.tactical, cell: (r) => h("span", { class: "num" }, ok(r.tactical) ? signed(r.tactical, 2) : "–") },
            { key: "s", label: "基本面分", val: (r) => r.structural, cell: (r) => h("span", { class: "num" }, ok(r.structural) ? signed(r.structural, 2) : "–") },
            { key: "sp", label: "停損價（距離）", val: (r) => r.plan && r.plan.stop_pct, cell: (r) => h("span", { class: "num" }, r.plan ? `${px(r.plan.stop)}（−${num((r.plan.stop_pct || 0) * 100, 1)}%）` : "–") },
            { key: "ps", label: "部位上限", val: (r) => r.plan && r.plan.size, cell: (r) => h("span", { class: "num" }, r.plan && ok(r.plan.size) ? num(r.plan.size * 100, 0) + "%" : "–") },
            { key: "i", label: "需要留意", left: true, wrap: true, cell: (r) => { const x = issues(r); return x.length ? x.map((t) => h("span", { class: "chip cut", style: "margin:0 4px 2px 0" }, t)) : h("span", { class: "muted" }, "沒有警訊"); } },
            { key: "x", label: "", cell: rm }], live, { sort: "o", csv: "watchlist", onRow: (r) => openDrawer(r.symbol) }),
            h("p", { class: "chart-note" }, "「需要留意」彙整各分頁的負面訊號：評分偏空、籌碼轉弱、過熱、融資壓力，以及處置、注意股、外資賣超、借券大增等標籤。沒有警訊不代表安全，只代表規則沒有觸發。")) : null,
          funds.length ? h("div", { class: "panel stack" }, h("h3", {}, "基金健檢"), table([
            { key: "n", label: "基金", left: true, wrap: true, cell: (r) => h("span", {}, h("b", { style: "font-weight:500" }, r.name), " ", h("span", { class: "chip" }, r.currency)) },
            { key: "e", label: "績效評等", left: true, val: (r) => r.score, cell: (r) => gradePill(r) },
            { key: "s", label: "評分", val: (r) => r.score, cell: (r) => scoreCell(r) },
            { key: "1m", label: "1 月", val: (r) => r.ret["1m"], cell: (r) => numEl(pct(r.ret["1m"]), r.ret["1m"]) },
            { key: "1y", label: "1 年", val: (r) => r.ret["1y"], cell: (r) => numEl(pct(r.ret["1y"]), r.ret["1y"]) },
            { key: "3y", label: "3 年累積", val: (r) => r.ret["3y"], cell: (r) => numEl(pct(r.ret["3y"], 0), r.ret["3y"]) },
            { key: "x", label: "年化勝過指數", val: (r) => r.excess_ann, cell: (r) => numEl(ok(r.excess_ann) ? signed(r.excess_ann * 100, 1) + " pp" : "–", r.excess_ann) },
            { key: "b3", label: "同類 3 年", val: (r) => r.beat["3y"], cell: (r) => h("span", { class: "num" }, beatText(r.beat["3y"])) },
            { key: "d", label: "3 年最大回檔", val: (r) => r.mdd_3y, cell: (r) => numEl(pct(r.mdd_3y, 0), r.mdd_3y) },
            { key: "t", label: "淨值趨勢", left: true, cell: (r) => (r.horizons ? pill(r.horizons["1m"]) : "–") },
            { key: "i", label: "需要留意", left: true, wrap: true, cell: (r) => { const x = fundIssues(r); return x.length ? x.map((t) => h("span", { class: "chip cut", style: "margin:0 4px 2px 0" }, t)) : h("span", { class: "muted" }, "沒有警訊"); } },
            { key: "xx", label: "", cell: rm }], funds, { sort: "s", csv: "watchlist-funds", onRow: (r) => openDrawer(r.symbol) }),
            h("p", { class: "chart-note" }, "基金看的是「還值不值得持有」：評等偏弱或落後、3 年同類排名在後段、長期落後對比指數、回檔過深都會列出。淨值趨勢只看最近的方向，與績效評等是兩回事。")) : null,
          gone.length ? h("div", { class: "panel stack" }, h("h3", {}, "本週沒有資料"),
            h("p", { class: "small" }, "這些標的本週沒有資料：剛加入觀察名單的股票要等下一次更新才有數字；台股觀察名單取成交金額前段，會隨成交量進出；基金若來源暫時取不到也會出現在這裡。"),
            h("div", { class: "row" }, gone.map((r) => h("span", { class: "chip" }, r.symbol, " ", rm(r))))) : null].filter(Boolean));
      };
      draw();
      return [head("自選股與基金", "把想追蹤的股票、ETF 與基金集中在一頁，每週更新後一次看完評分、停損距離、基金績效與各分頁的警訊。"),
        h("div", { class: "panel stack" }, q, sugg), holder];
    },

    async funds() {
      const state = { g: "ALL" };
      const groups = [...new Set(FUNDS.map((r) => r.group))];
      const cols = [
        { key: "n", label: "基金", left: true, wrap: true, cell: (r) => h("span", {}, star(r.symbol), " ", h("b", { style: "font-weight:500" }, r.name), " ", h("span", { class: "chip" }, r.currency)) },
        { key: "g", label: "類型", left: true, cell: (r) => h("span", { class: "chip mk" }, r.group) },
        { key: "e", label: "績效評等", left: true, val: (r) => r.score, cell: (r) => gradePill(r) },
        { key: "s", label: "評分", val: (r) => r.score, cell: (r) => scoreCell(r) },
        { key: "1m", label: "1 月", val: (r) => r.ret["1m"], cell: (r) => numEl(pct(r.ret["1m"]), r.ret["1m"]) },
        { key: "3m", label: "3 月", val: (r) => r.ret["3m"], cell: (r) => numEl(pct(r.ret["3m"]), r.ret["3m"]) },
        { key: "1y", label: "1 年", val: (r) => r.ret["1y"], cell: (r) => numEl(pct(r.ret["1y"]), r.ret["1y"]) },
        { key: "3y", label: "3 年累積", val: (r) => r.ret["3y"], cell: (r) => numEl(pct(r.ret["3y"], 0), r.ret["3y"]) },
        { key: "x", label: "年化勝過指數", tip: "年化報酬減對比指數年化報酬（百分點）", val: (r) => r.excess_ann, cell: (r) => numEl(ok(r.excess_ann) ? signed(r.excess_ann * 100, 1) + " pp" : "–", r.excess_ann) },
        { key: "b1", label: "同類 1 年", val: (r) => r.beat["1y"], cell: (r) => h("span", { class: "num" }, beatText(r.beat["1y"])) },
        { key: "b3", label: "同類 3 年", val: (r) => r.beat["3y"], cell: (r) => h("span", { class: "num" }, beatText(r.beat["3y"])) },
        { key: "sh", label: "Sharpe", val: (r) => r.sharpe, cell: (r) => h("span", { class: "num" }, num(r.sharpe, 2)) },
        { key: "v", label: "年化波動", val: (r) => r.vol_3y, cell: (r) => h("span", { class: "num" }, ok(r.vol_3y) ? num(r.vol_3y * 100, 0) + "%" : "–") },
        { key: "d", label: "最大回檔", val: (r) => r.mdd_3y, cell: (r) => numEl(pct(r.mdd_3y, 0), r.mdd_3y) },
        { key: "t", label: "淨值趨勢", left: true, cell: (r) => (r.horizons ? pill(r.horizons["1m"]) : "–") }];
      const tbl = table(cols, FUNDS, { sort: "s", onRow: (r) => openDrawer(r.symbol) });
      const seg = h("div", { class: "seg", role: "group", "aria-label": "基金類型" }, [["ALL", "全部"], ...groups.map((g) => [g, g])].map(([k, v]) =>
        h("button", { type: "button", "aria-pressed": String(k === "ALL"), onclick: (e) => {
          state.g = k; seg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b === e.currentTarget)));
          tbl.setRows(FUNDS.filter((r) => state.g === "ALL" || r.group === state.g));
        } }, v)));
      const graded = FUNDS.filter((r) => ok(r.score));
      const top = (rows) => rows.slice(0, 2).map((r) => `${r.name}（${num(r.score, 0)}）`).join("、") || "–";
      return [
        head("基金", "台灣投資人常買的境內與境外基金。除了報酬，更重要的是這份報酬是怎麼來的：有沒有贏過同類基金與對比指數、承擔了多少波動與回檔。"),
        FUNDS.length ? h("div", { class: "stats" }, groups.map((g) => {
          const rows = graded.filter((r) => r.group === g);
          return statBox(`${g}・評分最高`, top(rows), `${rows.length} 檔有評等`);
        })) : null,
        regimePanel(),
        aiBlock("本週基金觀察", AI && AI.fund),
        FUNDS.length ? h("div", { class: "panel stack" }, seg, tbl,
          h("p", { class: "chart-note" }, "績效評分 0–100：同類排名 35%、勝過同類平均 20%、Sharpe 20%、抗跌（三年最大回檔）15%、穩定度 10%，管理費超過 1% 另外扣分。Sharpe 與回檔在 10 檔以上的組內用百分位，否則用固定區間。75 以上優異、60 良好、45 普通、30 偏弱。報酬為原幣計價、含配息；點列看完整評估。"))
          : h("div", { class: "empty" }, "尚無基金資料，下次更新後會出現"),
      ];
    },

    // Is the market safe, what is gathering or losing momentum, and how good were past calls (market.json).
    async safety() {
      const M = await load("market");
      const R = M.risk, G = M.regime, B = M.breadth, F = M.futures, L = M.linkage, A = M.accuracy, X = M.stress;
      const HD = { "1w": "5 日", "1m": "20 日", "1q": "60 日" };
      const riskBar = (v) => {
        const bar = h("i");
        bar.style.cssText = `left:0;width:${Math.max(2, Math.min(100, v))}%;background:var(${v >= 50 ? "--warn" : "--ink-3"});opacity:${v >= 70 || v < 30 ? 1 : 0.6}`;
        return h("span", { class: "meter plain", role: "img", "aria-label": `風險 ${num(v, 0)}` }, bar);
      };
      const LV = { 2: ["rk3", "警戒"], 1: ["rk2", "留意"], 0: ["rk0", "改善"] };
      const fwd = (c) => (c ? h("span", { class: "num" }, num(c.up * 100, 0) + "%", h("span", { class: "muted small" }, `（${pct(c.avg)}）`)) : "–");
      const fwdCols = Object.entries(HD).map(([k, t]) => ({ key: k, label: `之後 ${t}上漲比率（平均報酬）`, val: (r) => r[k] && r[k].up, cell: (r) => fwd(r[k]) }));
      const O = M.index_outlook;
      const bo = B.breakout || {};
      const BO = { confirmed: ["真突破：指數創高、廣度同步", "s0"], false_risk: ["假突破風險：指數創高、廣度沒跟上", "rk2"],
        washout: ["超賣：指數破底、廣度極低", "rk1"], divergence_up: ["底部背離：指數破底、廣度回升", "s0"], none: ["指數不在近 20 日高低點，沒有突破要驗證", "s0"] };
      const momTable = (rows) => table([
        { key: "n", label: "個股", left: true, cell: (r) => h("span", {}, nameCell(r), " ", mkChip(r.market, r.symbol)) },
        { key: "c", label: "收盤", cell: (r) => h("span", { class: "num" }, px(r.close)) },
        { key: "w", label: "週漲跌", val: (r) => r.chg5d, cell: (r) => numEl(pct(r.chg5d), r.chg5d) },
        { key: "t", label: "籌碼分", val: (r) => r.tactical, cell: (r) => numEl(signed(r.tactical, 2), r.tactical) },
        { key: "d", label: "較上週", val: (r) => r.tactical_chg, cell: (r) => numEl(ok(r.tactical_chg) ? signed(r.tactical_chg, 2) : "–", r.tactical_chg) },
        { key: "rk", label: "同市場排名", val: (r) => r.rank && -r.rank[0], cell: (r) => h("span", { class: "num" }, r.rank ? `${r.rank[0]}／${r.rank[1]}` : "–") },
        { key: "pb", label: "一月跑贏中位數", val: (r) => r.p_beat && r.p_beat["1m"], cell: (r) => h("span", { class: "num" }, r.p_beat && ok(r.p_beat["1m"]) ? num(r.p_beat["1m"] * 100, 0) + "%" : "–") },
        { key: "g", label: "符合條件", left: true, wrap: true, cell: (r) => r.tags.map((t) => h("span", { class: "chip", style: "margin:0 4px 2px 0" }, t)) }],
      rows, { onRow: (r) => openDrawer(r.symbol) });
      const calib = (k, src) => {
        const c = (src || A.backtest)[k];
        if (!c) return null;
        return h("div", { class: "stack" }, h("h4", {}, `${HD[k]}：${nf(0).format(c.n)} 筆`),
          table([{ key: "l", label: "評分等級", left: true, cell: (r) => r.label },
            { key: "n", label: "筆數", cell: (r) => h("span", { class: "num" }, nf(0).format(r.n)) },
            { key: "p", label: "模型：跑贏中位數", cell: (r) => h("span", { class: "num" }, ok(r.p) ? num(r.p * 100, 0) + "%" : "–") },
            { key: "b", label: "實際跑贏中位數", cell: (r) => h("span", { class: "num" }, ok(r.beat) ? num(r.beat * 100, 0) + "%" : "–") },
            { key: "u", label: "實際上漲", cell: (r) => h("span", { class: "num muted" }, ok(r.up) ? num(r.up * 100, 0) + "%" : "–") }], c.bins, { csv: false }),
          h("p", { class: "small" }, `樣本外 Brier ${num(c.brier, 4)}，一律回答 50% 是 ${num(c.brier_coin, 4)}：` +
            (c.edge ? "模型略好，排名有一點參考價值。" : "沒有比較好，排名沒有可驗證的優勢。") + `這段期間個股上漲的比例是 ${num(c.base_up * 100, 0)}%，那是行情，不是模型的功勞。`));
      };
      const live = Object.entries(HD).map(([k, t]) => ({ k, t, ...(A.live[k] || { n: 0 }) }));
      return [
        head("市場安全", "把分散在各頁的訊號合成五個問題的答案：現在大盤是否安全、哪些股票正在累積上漲動能、未來 5／20／60 日的歷史上漲比率、哪些股票可能轉弱、過去的判斷準不準。所有切點都是固定規則，並附上它們過去的實際表現。"),
        h("div", { class: "stats" },
          statBox("市場風險分數（0–100）", num(R.score, 0), `${R.name}風險・參考持股 ${R.exposure}` + (ok(M.risk_prev) ? `・較 ${(M.risk_prev_date || "").slice(5).replace("-", "/")} ${signed(R.score - M.risk_prev, 0)}` : "")),
          statBox("市場週期", G.name, `自 ${G.since} 起第 ${G.days} 個交易日` + (G.prev_name ? `・前一階段 ${G.prev_name}` : "")),
          statBox("廣度指數（0–100）", num(B.value, 0), `月線上 ${num(B.above20 * 100, 0)}%・季線上 ${num(B.above60 * 100, 0)}%`),
          F ? statBox("台指期淨未平倉（外資／投信）", `${signed(F.net_oi, 0)}／${ok(F.trust_oi) ? signed(F.trust_oi, 0) : "–"}`, ok(F.all_oi) ? `三大法人合計 ${signed(F.all_oi, 0)} 口・不計入風險分數` : "不計入風險分數") : null,
          O ? statBox("加權指數近 5 年上漲比率", Object.entries(HD).map(([k]) => (ok(O[k].p_up) ? num(O[k].p_up * 100, 0) : "–") + "%").join(" / "), "5 / 20 / 60 個交易日之後；是歷史比例，不是預測") : null),
        h("div", { class: "panel stack" }, h("div", { class: "sec-head" }, h("h3", {}, "風險警報", help("alerts", "自動風險警報")),
          h("span", { class: "small muted" }, `${M.alerts.filter((a) => a.level === 2).length} 項警戒・${M.alerts.filter((a) => a.level === 1).length} 項留意`)),
          M.alerts.length ? h("div", { class: "alert-list" }, M.alerts.map((a) => h("div", { class: "alert lv" + a.level },
            h("span", { class: "pill " + LV[a.level][0] }, LV[a.level][1]), h("div", {}, h("b", {}, a.title), h("div", { class: "small" }, a.text)))))
            : h("p", { class: "muted" }, "目前沒有觸發任何警報。"),
          h("p", { class: "chart-note" }, "警報由固定規則在每次更新時自動檢查（風險分數、週期轉變、廣度、外資現貨與期貨、融資維持率、VIX、信用利差、半導體、匯率、金融壓力）。本站每週更新一次，警報反映的是資料日當天的狀態。")),
        h("div", { class: "grid g2" },
          h("div", { class: "panel stack" }, h("div", { class: "sec-head" }, h("h3", {}, "風險分數的組成", help("riskscore", "市場風險分數")), h("span", { class: "pill " + RISK_CLS[R.tone] }, `${num(R.score, 0)}・${R.name}風險`)),
            h("div", { class: "risk-parts" }, R.parts.map((p) => h("div", { class: "rp" },
              h("div", { class: "row", style: "justify-content:space-between" }, h("b", {}, p.name, h("span", { class: "muted small" }, ` 權重 ${p.share ?? p.weight}%`)), h("span", { class: "num" }, num(p.risk, 0))),
              riskBar(p.risk), h("div", { class: "small" }, p.reading)))),
            h("p", { class: "chart-note" }, "每項 0 代表安全、100 代表危險，依權重加權平均；缺資料的項目會被剔除，權重依剩下的項目重新換算成合計 100%。30 以下低風險、30–50 中等、50–70 偏高、70 以上高風險。參考持股水位是依風險等級給的一般性區間，不是個人化建議。")),
          h("div", { class: "panel stack" }, h("div", { class: "sec-head" }, h("h3", {}, "市場週期", help("cycle", "市場週期判斷")), h("span", { class: "pill " + (G.state === "bull" ? "s1" : G.state === "bear" ? "s-2" : G.state === "range" ? "s0" : "s-1") }, G.name)),
            h("div", { class: "kv" }, [["加權指數", px(G.close)], ["季線（60 日）", px(G.ma60)], ["年線（200 日）", px(G.ma200)], ["距一年高點", pct(G.drawdown)]].map(([k, v]) =>
              h("div", {}, h("div", { class: "k" }, k), h("div", { class: "v num" }, v)))),
            ok(G.drawdown) && G.drawdown <= -0.1 ? h("p", { class: "small" }, `指數距一年高點 ${pct(G.drawdown)}。過去每一次跌破 −20% 之後發生了什麼、跌深時最常見的幾種錯誤：`,
              h("a", { href: "#learn?k=disc_crash" }, "投資方法與紀律"), "。") : null,
            table([{ key: "s", label: "階段", left: true, cell: (r) => h("span", {}, r.name, r.cur ? h("span", { class: "chip mk", style: "margin-left:6px" }, "目前") : null) },
              { key: "sh", label: "占比", cell: (r) => h("span", { class: "num" }, num(r.share * 100, 0) + "%") }, ...fwdCols],
            ["bull", "range", "pullback", "rebound", "bear"].filter((k) => G.stats[k]).map((k) => ({ name: { bull: "多頭趨勢", range: "高檔盤整", pullback: "多頭回檔", rebound: "空頭反彈", bear: "空頭趨勢" }[k], cur: k === G.state, ...G.stats[k] }))),
            h("p", { class: "chart-note" }, `依收盤價與季線、年線的位置分成五個階段，新階段須連續 3 日成立才算轉變。各欄為該階段之後 5／20／60 個交易日的上漲比率，括號內為平均報酬。統計自 ${G.sample_from} 起的每一個交易日，樣本彼此重疊，且這段期間台股整體大漲，各階段之後的上漲比率都偏高，請比較階段之間的差異而不是絕對數字。`))),
        O ? h("div", { class: "panel stack" }, h("h3", {}, "加權指數：未來 5／20／60 日", help("horizons", "近 5 年上漲比率")),
          table([{ key: "h", label: "期間", left: true, cell: (r) => r.t },
            { key: "p", label: "近 5 年上漲比率", cell: (r) => h("span", { class: "num" }, ok(r.p_up) ? num(r.p_up * 100, 0) + "%" : "–") },
            { key: "r", label: "預估區間", cell: (r) => h("span", { class: "num" }, `${px(r.low)} – ${px(r.high)}`) },
            { key: "b", label: `歷史上「${G.name}」階段之後的上漲比率`, cell: (r) => (r.base ? h("span", { class: "num" }, `${num(r.base.up * 100, 0)}%（平均 ${pct(r.base.avg)}，${r.base.n} 日）`) : "–") }],
          Object.entries(HD).map(([k, t]) => ({ t, ...O[k] }))),
          h("p", { class: "chart-note" }, "兩欄都是歷史統計：近 5 年上漲比率看全部日子；週期階段比率只看指數處在同一週期階段時之後的實際結果。兩者差距大時，代表模型的短線訊號與長期統計不一致，判斷應更保守。")) : null,
        R.series.length ? h("div", { class: "panel stack" }, h("h3", {}, "風險分數的歷史與驗證"),
          flowChart(R.series, "v", "風險分數（可回溯版）", "0–100", { line: true, digits: 0, marks: [[70, "高風險"], [30, "低風險"]] }),
          (() => {
            const hv = R.series[R.series.length - 1].v;
            return h("p", { class: "small" }, `今日分數 ${num(R.score, 0)}（${R.parts.length} 項）；可回溯版 ${num(hv, 0)}（${R.history_parts.length} 項，屬「${riskLevelOf(hv)}」）。下表的歷史比例是用可回溯版分等級統計的，對照時請看標「目前」的那一列。`);
          })(),
          table([{ key: "l", label: "當時的風險等級", left: true, cell: (r) => h("span", {}, r.level, r.level === riskLevelOf(R.series[R.series.length - 1].v) ? h("span", { class: "chip mk", style: "margin-left:6px" }, "目前") : null) }, { key: "s", label: "占比", cell: (r) => h("span", { class: "num" }, num(r.share * 100, 0) + "%") },
            { key: "d", label: "之後 20 日內跌逾 5% 的比例", cell: (r) => h("span", { class: "num" + (r.dd20 && r.dd20.n_eff < 10 ? " muted" : "") }, r.dd20 ? `${num(r.dd20.dd * 100, 0)}%（${r.dd20.n} 日` +
              (ok(r.dd20.n_eff) ? `，約 ${r.dd20.n_eff} 段獨立行情，95% 區間 ${num(r.dd20.ci[0] * 100, 0)}–${num(r.dd20.ci[1] * 100, 0)}%` : "") + "）" : "–") }], R.buckets),
            h("p", { class: "chart-note" }, "這裡只列回檔比例：各等級之後的漲跌比率並不隨分數單調變化（例如「中等」之後一季上漲的比例反而高於「低」），風險分數分辨不了報酬。"),
          h("p", { class: "chart-note" }, `歷史分數只用能回溯多年的項目（${R.history_parts.join("、")}），所以與上方的今日分數不完全相同。統計自 ${R.sample_from} 起；樣本重疊、期間以多頭為主，高風險等級的天數很少，結論只能當參考。風險分數分辨得出之後的回檔機率，分辨不了之後的報酬；持股水位規則未經驗證，初步回測（單一多頭期、樣本重疊）顯示在相同平均持股下回檔較小，但報酬低於全額持有。`)) : null,
        h("div", { class: "grid g2" },
          h("div", { class: "panel stack" }, h("div", { class: "sec-head" }, h("h3", {}, "市場廣度指數", help("breadthidx", "廣度指數")), h("span", { class: "pill " + (BO[bo.kind] || BO.none)[1] }, (BO[bo.kind] || BO.none)[0])),
            flowChart(B.series, "v", "廣度指數", "0–100", { line: true, digits: 0, marks: [[80, "過熱"], [20, "超賣"]] }),
            h("p", { class: "chart-note" }, `台股觀察名單中站上月線與季線的個股比例各半，最新一日另以近 10 日漲跌家數比（${ok(B.ad_ratio) ? num(B.ad_ratio, 2) : "–"}）微調。指數創 20 日新高時廣度在 60 以上且沒有下降，才算有多數個股支持的真突破。`)),
          F ? h("div", { class: "panel stack" }, h("div", { class: "sec-head" }, h("h3", {}, "台指期法人淨未平倉", help("fut", "外資台指期")), h("span", { class: "small muted num" }, F.date)),
            flowChart(F.series, "v", "淨未平倉", "口", { line: true, digits: 0 }),
            h("p", { class: "chart-note" }, `外資淨未平倉（圖）：過去一年 ${signed(F.min_250, 0)} 至 ${signed(F.max_250, 0)} 口。外資的淨空單有很大一部分是投信槓桿 ETF 多單的對手：最新一日外資 ${signed(F.net_oi, 0)}、投信 ${ok(F.trust_oi) ? signed(F.trust_oi, 0) : "–"}、三大法人合計 ${ok(F.all_oi) ? signed(F.all_oi, 0) : "–"} 口${ok(F.all_chg20) ? `，合計 20 日變化 ${signed(F.all_chg20, 0)} 口` : ""}。外資淨未平倉與指數水位的相關約 −0.9，單看它會一直顯示「偏空」，所以 2026 年 11 月起不再計入風險分數，只供參考。`)) : null),
        h("div", { class: "grid g2" },
          L ? h("div", { class: "panel stack" }, h("h3", {}, "國際市場連動", help("linkage", "國際連動")),
            table([{ key: "n", label: "市場", left: true, cell: (r) => r.name },
              { key: "5", label: "近 5 日", cell: (r) => numEl(pct(r.r5), r.r5) }, { key: "20", label: "近 20 日", cell: (r) => numEl(pct(r.r20), r.r20) },
              { key: "c", label: "相關係數", tip: `近 ${L.n} 個交易日`, cell: (r) => h("span", { class: "num" }, signed(r.corr, 2)) },
              { key: "b", label: "敏感度", tip: "該市場變動 1% 時，加權指數平均變動幾 %", cell: (r) => h("span", { class: "num" }, signed(r.beta, 2)) },
              { key: "d", label: "資料日", cell: (r) => h("span", { class: "num small" }, r.date.slice(5)) }], L.drivers),
            h("p", { class: "small" }, `三者合計可解釋加權指數近 ${L.n} 日每日漲跌的 ${num(L.r2 * 100, 0)}%。` + (L.has_pending
              ? `在最新台股收盤之後，這些市場又有變動，依敏感度推算對下一個交易日的影響約 ${pct(L.implied_next, 2)}。` : "美股最新收盤已反映在台股最近一個交易日，目前沒有尚未反映的變動。")),
            h("p", { class: "chart-note" }, "美股以前一晚收盤對應台股當日（美股先收盤），匯率以當日對應。相關係數為正代表同向，美元／台幣為負代表台幣貶值時台股傾向下跌。相關不等於因果，且關係會隨時間改變。匯率資料來自 Fed，有數日落差。")) : null,
          X ? h("div", { class: "panel stack" }, h("div", { class: "sec-head" }, h("h3", {}, "全球金融壓力（OFR FSI）", help("fsi", "金融壓力指數")), h("span", { class: "small muted num" }, X.date)),
            h("div", { class: "row" }, h("b", { class: "num", style: "font-size:22px" }, signed(X.value, 2)), h("span", { class: "small muted" }, `20 日 ${signed(X.chg20, 2)}・高於過去五年 ${num(X.pct_5y * 100, 0)}% 的日子`)),
            h("div", { class: "spark-wide" }, spark(X.series.slice(-250).map((r) => r[1]))),
            h("div", { class: "kv" }, X.parts.map((p) => h("div", {}, h("div", { class: "k" }, p.name), h("div", { class: "v num" }, signed(p.value, 2), h("span", { class: "small muted" }, `（${signed(p.chg20, 2)}）`))))),
            h("p", { class: "chart-note" }, "美國財政部金融研究辦公室（OFR）每日公布，由 33 個金融市場變數合成，分為信用、股票估值、融資、避險資產、波動率五類。0 代表長期平均，正值代表壓力高於平均；括號內為 20 日變化。適合判斷全球資金面是否出問題。")) : null),
        h("div", { class: "panel stack" }, h("h3", {}, "正在累積上漲動能", help("accum", "動能累積與轉弱")),
          M.accumulating.length ? momTable(M.accumulating) : h("p", { class: "muted" }, "本週沒有符合條件的個股。"),
          h("p", { class: "chart-note" }, "籌碼分數為正，且六項條件至少符合四項：站上月線、月漲幅未過熱（0–15%）、RSI 45–68、法人連買、短線分數較上週上升、結構面佳。找的是「剛開始轉強、還沒漲多」的股票，不是已經漲最多的。")),
        h("div", { class: "panel stack" }, h("h3", {}, "可能即將轉弱", help("accum", "動能累積與轉弱")),
          M.weakening.length ? momTable(M.weakening) : h("p", { class: "muted" }, "本週沒有符合條件的個股。"),
          h("p", { class: "chart-note" }, "股價仍在季線之上或綜合評分尚未轉空，但六項警訊至少出現三項：籌碼分數下滑、跌破月線、超買後回落、外資連賣、融資增而股價跌、動能落後趨勢。已經明顯走空的股票請看「漲跌預警」。")),
        h("div", { class: "panel stack" }, h("h3", {}, "過去的預測準不準", help("accuracy", "預測準確度")),
          h("h4", {}, "一、本站實際發布過的預測"),
          table([{ key: "t", label: "期間", left: true, cell: (r) => r.t },
            { key: "n", label: "已到期筆數", cell: (r) => h("span", { class: "num" }, r.n ? `${nf(0).format(r.n)}（${r.snapshots} 次發布）` : "尚未到期") },
            { key: "h", label: "排名前半跑贏中位數的比例", cell: (r) => h("span", { class: "num" }, ok(r.hit) ? num(r.hit * 100, 0) + "%" : "–") },
            { key: "u", label: "前半相對中位數", cell: (r) => numEl(pct(r.bull_ret), r.bull_ret) },
            { key: "d", label: "後半相對中位數", cell: (r) => numEl(pct(r.bear_ret), r.bear_ret) },
], live),
          h("p", { class: "small" }, `自 ${A.first_snapshot} 起，每次更新都會把所有個股與指數的預測存檔（目前 ${A.snapshots} 次），期間走完後自動與實際結果比對。累積的次數還少時，這張表的數字不具代表性。`),
          A.index_log.length ? table([{ key: "d", label: "發布日", left: true, cell: (r) => h("span", { class: "num" }, r.date) },
            { key: "s", label: "指數", left: true, cell: (r) => (bySymbol.get(r.symbol) || S.indices.find((i) => i.symbol === r.symbol) || { name: r.symbol }).name },
            { key: "h", label: "期間", left: true, cell: (r) => HD[r.h] },
            { key: "p", label: "當時顯示的上漲比率", cell: (r) => h("span", { class: "num" }, num(r.p_up * 100, 0) + "%") },
            { key: "r", label: "實際漲跌", cell: (r) => numEl(pct(r.ret), r.ret) },
            { key: "i", label: "落在區間內", cell: (r) => (r.in_range ? "✓" : "✗") }], [...A.index_log].reverse()) : null,
          calibNote() ? h("h4", {}, "二、跑贏中位數機率的校準（樣本外）") : null, calibNote(),
          h("h4", {}, calibNote() ? "三、技術面分數的歷史回測（約三年）" : "二、技術面分數的歷史回測（約三年）"),
          h("div", { class: "grid g2" }, Object.keys(HD).map((k) => calib(k))),
          A.backtest_us && Object.keys(A.backtest_us).length ? h("details", {}, h("summary", { class: "small" }, "美股的同一張表"),
            h("div", { class: "grid g2" }, Object.keys(HD).map((k) => calib(k, A.backtest_us)))) : null,
          h("p", { class: "small" }, "讀法：「模型：跑贏中位數」是網站依排名給的機率，「實際跑贏中位數」是之後真的跑贏同市場中位數股票的比例。兩欄越接近、且由強勢偏空往強勢偏多逐步升高，排名越可信。「實際上漲」主要反映這段期間的大盤行情。"),
          h("p", { class: "chart-note" }, `回測只能重建技術面分數（籌碼與基本面沒有歷史快照），樣本是現在的熱門股（倖存者偏差），且期間以多頭為主${S.selection_bias ? `：${S.selection_bias.from} 到 ${S.selection_bias.to}（${S.selection_bias.days} 個交易日），今日名單等權上漲 ${pct(S.selection_bias.today, 0)}，當時成交值前 90 名只有 ${pct(S.selection_bias.pit, 0)}，所以所有優勢數字都只是上限` : ""}。若高分組的實際上漲比率沒有明顯高於低分組，就表示分數的區分力有限：請把它當成篩選與排序工具，搭配上方的市場風險與部位控制使用。精選個股的實際表現見「精選 20 檔」頁。`)),
      ];
    },

    async alerts() {
      // Event alerts (2026-11-19): what changed, each category shown with what the back-test found.
      const CATS = [
        ["up", "剛轉強／站上季線", "台股：排名一週上升 20 名以上（美股 10 名）的股票，之後 20 日平均比同日中位數多約 1.9%（t 2.0），但回檔也較深；剛站上季線則沒有可測的差異。美股都沒有證據。"],
        ["dn", "剛轉弱／跌破季線", "排名一週大跌之後，和中位數沒有可測的差異；剛跌破季線的台股之後略弱（約 −0.7%，t −1.0），不顯著。這裡是讓你重新檢查，不是賣出訊號。"],
        ["hot", "波動與乖離", "台股高於月線 3 倍 ATR 以上的股票，之後 20 日平均反而多約 2.9%（t 2.9），但回檔較深；低於月線 3 倍 ATR 的少約 3.6%（t −3.2）。爆量長紅之後多約 3.6%（t 2.5）。美股都沒有可測差異。乖離大代表波動大，不代表一定會跌。"],
        ["div", "基本面與籌碼背離", "基本面分 ≥ 0.5 而籌碼分 ≤ −0.4（或相反）。個股籌碼資料只有約 100 個交易日，還無法檢驗之後的表現，只描述。"]];
      const p = parseHash().p;
      const state = { m: p.get("m") || "ALL", c: CATS.some(([k]) => k === p.get("c")) ? p.get("c") : "up" };
      const keep = () => { const q = new URLSearchParams(); if (state.m !== "ALL") q.set("m", state.m); if (state.c !== "up") q.set("c", state.c);
        history.replaceState(null, "", "#alerts" + (q.toString() ? "?" + q : "")); };
      const rows = U.filter((r) => r.kind !== "etf" && r.alerts && r.alerts.cats.length);
      const inMk = (r) => state.m === "ALL" || r.market === state.m;
      const evCell = (r, cat) => h("div", { class: "stack", style: "gap:3px" },
        h("span", {}, r.alerts.items.join("；")),
        cat && (r.alerts.weeks || {})[cat] > 1 ? h("span", { class: "small muted" }, `連續 ${r.alerts.weeks[cat]} 週在這一類`) : null);
      const cols = (cat) => [
        { key: "n", label: "個股", left: true, cell: (r) => h("span", {}, star(r.symbol), " ", nameCell(r), " ", mkChip(r.market, r.symbol)) },
        { key: "c", label: "收盤", val: (r) => r.close, cell: (r) => h("span", { class: "num" }, px(r.close)) },
        { key: "w", label: "週漲跌", val: (r) => r.chg5d, cell: (r) => numEl(pct(r.chg5d), r.chg5d) },
        rankCol,
        { key: "e", label: "發生了什麼", left: true, wrap: true, cell: (r) => evCell(r, cat) },
        { key: "a", label: "ATR%", tip: "近 14 日平均每日波動幅度。乖離大但 ATR% 也高的股票，本來就波動大", val: (r) => r.plan && r.plan.atr_pct, cell: (r) => h("span", { class: "num" }, r.plan && ok(r.plan.atr_pct) ? num(r.plan.atr_pct * 100, 1) + "%" : "–") },
        { key: "g", label: "距季線", tip: "收盤相對 60 日均線", val: (r) => r.alerts.ma60_gap, cell: (r) => numEl(ok(r.alerts.ma60_gap) ? pct(r.alerts.ma60_gap) : "–", r.alerts.ma60_gap) },
        { key: "s", label: "停損參考", tip: "現價 − 2.5 倍 ATR 與支撐 − 0.5 倍 ATR 取低者；控制虧損用，不是預測", val: (r) => r.plan && r.plan.stop, cell: (r) => h("span", { class: "num" }, r.plan && ok(r.plan.stop) ? px(r.plan.stop) : "–") }];
      const box = h("div", { class: "stack" });
      const mine = () => rows.filter((r) => WATCH.has(r.symbol) && inMk(r));
      const watchBox = h("div");
      const tabs = h("div", { class: "seg", role: "group", "aria-label": "警報類別" });
      const draw = () => {
        keep();
        tabs.replaceChildren(...CATS.map(([k, t]) => h("button", { type: "button", "aria-pressed": String(k === state.c), onclick: () => { state.c = k; draw(); } },
          `${t}（${rows.filter((r) => inMk(r) && r.alerts.cats.includes(k)).length}）`)));
        const [, title, note] = CATS.find(([k]) => k === state.c);
        const list = rows.filter((r) => inMk(r) && r.alerts.cats.includes(state.c)).sort((a, b) => a.rank[0] / a.rank[1] - b.rank[0] / b.rank[1]);
        box.replaceChildren(h("h3", {}, title), list.length ? table(cols(state.c), list, { onRow: (r) => openDrawer(r.symbol) }) : h("div", { class: "empty" }, "這一類本週沒有個股"),
          h("p", { class: "chart-note" }, "過去 3 年回測：" + note));
        const w = mine();
        watchBox.replaceChildren(w.length ? h("div", { class: "panel stack" }, h("h3", {}, "★ 自選股的警報"),
          table(cols(null), w, { onRow: (r) => openDrawer(r.symbol) })) : null);
      };
      const seg = h("div", { class: "seg", role: "group", "aria-label": "市場" }, [["ALL", "全部"], ["TW", "台股"], ["US", "美股"]].map(([k, t]) =>
        h("button", { type: "button", "aria-pressed": String(k === state.m), onclick: (e) => {
          state.m = k; seg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b === e.currentTarget))); draw(); } }, t)));
      draw();
      return [
        h("div", { class: "sec-head" }, head("漲跌預警", "這週發生了什麼：排名大幅變動、站上或跌破季線、乖離或爆量、基本面與籌碼方向相反。全部是描述，不計分；每一類下方附過去 3 年的回測結果。"), seg),
        watchBox,
        h("div", { class: "panel stack" }, tabs, box),
        h("p", { class: "small muted" }, "回測用今天的名單、2023–2026 年每週一期，數字只是上限；兩個市場共 24 個檢定，即使全部無效也預期有約 1 個 |t| ≥ 2。月線交叉與 MACD 翻正、翻負也測過，之後的表現沒有差異，所以不列為警報。排名變化和上一個週次的快照比較；網站每週一、三、五更新，同一週內的變化在下一週才會算進來。"),
      ];
    },

    async podcast() {
      const P = await load("podcasts");
      const hot = P.hot || [];
      const fresh = aiFresh();
      const notes = (fresh && AI.podcast && AI.podcast.stocks) || {};
      const nm = (s) => (bySymbol.get(s) || {}).name || (P.names || {})[s] || s;
      // 量化快覽膠囊 (review 2026-11-14d, G6): only where the symbol is structured data, never by
      // matching names in free text (that is how "Apple Podcasts" became AAPL).
      const capsule = (sym) => {
        const r = bySymbol.get(sym);
        if (!r || r.kind === "fund") return h("span", { class: "chip" }, nm(sym));
        const f5 = r.market === "TW" && ok(r.foreign5) ? r.foreign5 : null;
        const label = `${r.name} ${r.code || ""}` + (r.rank ? `，同市場排名 ${r.rank[0]}／${r.rank[1]}` : "") +
          (ok(f5) ? `，外資近 5 日${f5 >= 0 ? "買超" : "賣超"} ${nf(0).format(Math.abs(f5))} 張` : "") + "，開啟詳細資料";
        return h("button", { class: "chip capsule", type: "button", "aria-label": label, onclick: () => openDrawer(sym) },
          r.name, r.rank ? h("span", { class: "num muted" }, `・排名 ${r.rank[0]}／${r.rank[1]}`) : null,
          ok(f5) ? h("span", { class: "num " + cls(f5) }, `・外資 5 日 ${signed(f5, 0)} 張`) : null);
      };
      const whereText = (e) => {
        const w = e.where;
        if (!w) return e.show;
        return `${e.show}（${w.kind === "title" ? "標題" : w.kind === "chapter" ? `${w.at} ${w.text}` : "簡介：" + w.text}）`;
      };
      const D = P.drift || {};
      const cells = (D.cells || []);
      const driftRow = (mk, hh) => cells.find((c) => c.market === mk && c.h === hh);
      const driftTable = cells.length ? h("div", { class: "panel stack" }, h("h3", {}, "被提及之後的表現（歷史統計）", help("drift", "被提及之後的表現")),
        table([{ key: "m", label: "市場與期間", left: true, cell: (x) => `${x.market === "TW" ? "台股（對 0050）" : "美股（對 SPY）"}・之後 ${x.h} 日` },
          { key: "n", label: "事件數", val: (x) => x.n, cell: (x) => h("span", { class: "num" }, nf(0).format(x.n)) },
          { key: "a", label: "平均超額", cell: (x) => h("span", { class: "num" }, ok(x.mean) ? signed(x.mean * 100, 2) + "%" : `樣本不足（${x.n}／${D.min_n}）`) },
          { key: "d", label: "中位數", cell: (x) => h("span", { class: "num" }, ok(x.median) ? signed(x.median * 100, 2) + "%" : "–") },
          { key: "p", label: "為正的比例", cell: (x) => h("span", { class: "num" }, ok(x.pos) ? num(x.pos * 100, 0) + "%" : "–") },
          { key: "j", label: "扣除該股平常表現後", cell: (x) => h("span", { class: "num" }, ok(x.adj) ? `${signed(x.adj * 100, 2)}%（t ${ok(x.adj_t) ? num(x.adj_t, 1) : "–"}）` : "–") },
          { key: "t", label: "t（月叢集）", cell: (x) => h("span", { class: "num" }, ok(x.t) ? num(x.t, 1) : "–") }],
          ["TW", "US"].flatMap((mk) => [5, 20].map((hh) => driftRow(mk, hh)).filter(Boolean)), { csv: "podcast_drift" }),
        h("p", { class: "chart-note" }, `事件是某檔股票在 ${D.fresh_days || 28} 天內第一次被追蹤的節目提到（只比對標題與簡介）。從節目日期後第一個交易日開盤起算，和同期間的 0050（台股）或 SPY（美股）比較；「扣除該股平常表現」是減去這檔股票在任意一週的平均超額，因為今天的熱門股本來就常跑贏大盤。舊集數用今天的名單比對，只找得到現在仍熱門的股票，結果偏好。` +
          (P.history ? `資料：${P.history.shows} 個節目、${nf(0).format(P.history.events)} 筆提及，最早 ${P.history.since}。` : "") + "這是歷史統計，不表示被提到的股票之後會漲或會跌；本站不依節目調整權重，聲量權重維持 0。")) : null;
      return [
        head("Podcast 提及", "近兩週 12 個中英文財經 Podcast 的標題與簡介中比對到的個股與 ETF，以及它們目前的數據。提及次數只代表注意力，不計入任何分數；被提及之後的表現見下方的歷史統計。"),
        aiBlock("本週 Podcast 話題解讀", AI && AI.podcast && AI.podcast.overview),
        fresh && Object.keys(notes).length ? h("div", { class: "row small", style: "gap:6px;flex-wrap:wrap" }, "文中提到：", Object.keys(notes).map(capsule)) : null,
        h("div", { class: "panel stack" }, h("h3", {}, "被提及的個股"), hot.length ? table([
          { key: "n", label: "標的", left: true, cell: (r) => h("span", {}, star(r.symbol), " ", nameCell(r), " ", mkChip(r.market, r.symbol)) },
          { key: "m", label: "提及集數", val: (r) => r.mentions, cell: (r) => h("b", { class: "num" }, r.mentions) },
          { key: "c", label: "收盤", val: (r) => r.close, cell: (r) => h("span", { class: "num" }, px(r.close)) },
          { key: "w", label: "週漲跌", val: (r) => r.chg5d, cell: (r) => numEl(pct(r.chg5d), r.chg5d) },
          rankCol,
          { key: "v", label: "目前數據", left: true, wrap: true, cell: (r) => h("div", { class: "stack", style: "gap:4px" },
            h("span", {}, r.facts || "–"),
            r.signal ? h("span", { class: "chip" + (/融資 5 日增/.test(r.signal) ? " warn" : ""), title: "外資 5 日買賣超 ≥ 0.15 日均量、融資 5 日增減 2%／5% 的組合，只描述現況" }, r.signal) : null,
            h("span", { class: "small muted" }, [r.first12 ? "12 週來首次被提及" : null, r.weeks > 1 ? `連續 ${r.weeks} 週被提及` : null,
              !r.first12 && ok(r.prior12) ? `近 12 週有 ${r.prior12} 週被提及` : null].filter(Boolean).join("・")),
            notes[r.symbol] ? h("span", { class: "small muted" }, "Claude：" + notes[r.symbol]) : null,
            h("span", { class: "small muted" }, "出處：" + r.episodes.map(whereText).join("・"))) }],
        hot, { sort: "m", onRow: (r) => openDrawer(r.symbol) })
          : h("div", { class: "empty" }, "近兩週節目標題與簡介中沒有比對到觀察名單內的標的"),
        hot.length ? h("p", { class: "chart-note" }, "「目前數據」由規則列出，不判斷方向。只讀標題與簡介，沒有收聽音訊；章節時間戳讓你可以自己去聽那一段。") : null),
        driftTable,
        h("div", { class: "grid g2" }, (P.shows || []).filter((s) => s.episodes.length).map((s) => h("div", { class: "panel" },
          h("h3", {}, s.name), s.episodes.map((e) => h("div", { class: "ep" },
            h("div", { class: "ep-t" }, e.link ? h("a", { href: e.link, target: "_blank", rel: "noopener noreferrer" }, e.title) : e.title),
            h("div", { class: "small muted num" }, e.date),
            e.summary ? h("div", { class: "small" }, e.summary) : null,
            e.mentions.length ? h("div", { class: "row" }, e.mentions.map(capsule)) : null))))),
      ];
    },

    async etf() {
      const state = { m: "ALL", c: "ALL" };
      const cats = [...new Set(E.map((r) => r.industry))];
      const cols = [
        { key: "n", label: "ETF", left: true, cell: (r) => h("span", {}, star(r.symbol), " ", nameCell(r), " ", mkChip(r.market, r.symbol)) },
        { key: "i", label: "類別", left: true, cell: (r) => h("span", { class: "chip" + (/槓桿|反向/.test(r.industry) ? " warn" : "") }, r.industry) },
        { key: "c", label: "收盤", val: (r) => r.close, cell: (r) => h("span", { class: "num" }, px(r.close)) },
        { key: "w", label: "週", val: (r) => r.chg5d, cell: (r) => numEl(pct(r.chg5d), r.chg5d) },
        { key: "m", label: "月", val: (r) => r.r20, cell: (r) => numEl(pct(r.r20), r.r20) },
        { key: "q", label: "季", val: (r) => r.r60, cell: (r) => numEl(pct(r.r60), r.r60) },
        { key: "y", label: "今年", val: (r) => r.ytd, cell: (r) => numEl(pct(r.ytd), r.ytd) },
        { key: "1y", label: "一年", tip: "台股 ETF 含配息還原；美股 ETF 是價格報酬（不含配息），兩者不宜直接比", val: (r) => r.r250, cell: (r) => numEl(pct(r.r250), r.r250) },
        { key: "dv", label: "近 12 月配息率", tip: "僅台股 ETF：由除息參考價推算", val: (r) => r.dist12, cell: (r) => h("span", { class: "num" }, ok(r.dist12) ? num(r.dist12 * 100, 1) + "%" : "–") },
        { key: "pm", label: "折溢價", tip: "市價相對預估淨值；溢價 1% 以上等於多付錢", val: (r) => r.prem, cell: (r) => h("span", { class: "num" + (r.nav_date ? " muted" : ok(r.prem) && Math.abs(r.prem) >= 1 ? " warn-text" : ""), title: r.nav_date ? `本次未取得，沿用 ${r.nav_date} 的折溢價` : null }, ok(r.prem) ? signed(r.prem, 2) + "%" : "–") },
        { key: "au", label: "規模（億）", val: (r) => r.aum, cell: (r) => h("span", { class: "num" }, ok(r.aum) ? nf(0).format(r.aum / 1e8) : "–") },
        { key: "d", label: "一年最大回檔", val: (r) => r.mdd, cell: (r) => numEl(pct(r.mdd), r.mdd) },
        { key: "v", label: "年化波動", val: (r) => r.vol_ann, cell: (r) => h("span", { class: "num" }, ok(r.vol_ann) ? num(r.vol_ann * 100, 0) + "%" : "–") },
        { key: "f", label: "外資 5 日（張）", tip: "僅台股 ETF", val: (r) => r.foreign5, cell: (r) => numEl(ok(r.foreign5) ? signed(r.foreign5, 0) : "–", r.foreign5) },
        { key: "o", label: "綜合分", val: (r) => r.overall, cell: (r) => h("span", { class: "row", style: "justify-content:flex-end;flex-wrap:nowrap" }, meter(r.overall), h("b", { class: "num" }, signed(r.overall, 2))) }];
      const tbl = table(cols, E, { sort: "o", onRow: (r) => openDrawer(r.symbol) });
      const apply = () => tbl.setRows(E.filter((r) => (state.m === "ALL" || r.market === state.m) && (state.c === "ALL" || r.industry === state.c)));
      const seg = h("div", { class: "seg", role: "group", "aria-label": "市場" }, [["ALL", "全部"], ["TW", "台股"], ["US", "美股"]].map(([k, v]) =>
        h("button", { type: "button", "aria-pressed": String(k === "ALL"), onclick: (e) => {
          state.m = k; seg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b === e.currentTarget))); apply();
        } }, v)));
      const sel = h("select", { id: "etf-cat", "aria-label": "ETF 類別", onchange: () => { state.c = sel.value; apply(); } },
        h("option", { value: "ALL" }, "所有類別"), cats.map((c) => h("option", { value: c }, c)));
      const best = (rows) => rows.slice(0, 3).map((r) => `${r.name}（${signed(r.overall, 2)}）`).join("、") || "–";
      // leveraged and inverse funds move by design, not by trend: left out of the strongest / weakest lists
      const plain = E.filter((r) => !/槓桿|反向/.test(r.industry || ""));
      const tw = plain.filter((r) => r.market === "TW"), us = plain.filter((r) => r.market === "US");
      return [
        head("ETF", "台股熱門與核心 ETF、美股主要市值型／產業／債券／商品 ETF。ETF 沒有個別財報，分數只看價格趨勢與動能，台股 ETF 另計外資與投信買賣超。"),
        E.length ? h("div", { class: "stats" },
          statBox("台股 ETF 最強", best(tw), `共 ${tw.length} 檔`), statBox("台股 ETF 最弱", best([...tw].reverse()), ""),
          statBox("美股 ETF 最強", best(us), `共 ${us.length} 檔`), statBox("美股 ETF 最弱", best([...us].reverse()), "")) : null,
        regimePanel(),
        aiBlock("本週 ETF 觀察", AI && AI.etf),
        E.length ? h("div", { class: "panel stack" }, h("div", { class: "row" }, seg, sel), tbl,
          h("p", { class: "chart-note" }, "槓桿型與反向型 ETF 每日重新平衡，長期持有會有耗損；反向型分數高，代表的是大盤走弱。點列看圖表與參考價位。"))
          : h("div", { class: "empty" }, "尚無 ETF 資料，下次更新後會出現"),
      ];
    },

    async learn() {
      if (!window.KB) await new Promise((ok_, bad) => { const sc = document.createElement("script"); sc.src = "knowledge.js"; sc.onload = ok_; sc.onerror = () => bad(new Error("knowledge.js")); document.head.append(sc); });
      const KB = window.KB || [];
      const USE = { score: ["mk", "計入分數"], context: ["", "僅供判讀"], plan: ["warn", "操作參考"], info: ["", "觀念"] };
      const live = (it) => {
        if (!it.live) return null;
        const [kind, key] = it.live.split(":");
        const f = S.tw_flow || {};
        if (kind === "card") { const c = LEAD.cards.find((x) => x.key === key); return c ? `${c.value_text}（${c.change_text}）` : null; }
        if (kind === "fut") return f.futures ? `${signed(f.futures.net_oi, 0)} 口` : null;
        if (kind === "calib") { const c = (S.calibration || {}).TW || {};
          return Object.keys(c).length ? "台股斜率 " + Object.entries(c).map(([k, v]) => `${HZ[k]} ${num(v.k, 2)}`).join("・") : null; }
        if (key === "foreign_5d") return ok(f.foreign_5d) ? `近 5 日 ${signed(f.foreign_5d, 0)} 億元` : null;
        if (key === "margin_bal") return ok(f.margin_bal) ? `${num(f.margin_bal, 0)} 億元（一週 ${pct(f.margin_chg5)}）` : null;
        if (key === "maint") return ok(f.maint) ? `${num(f.maint * 100, 1)}%（${f.maint_status}）` : null;
        return null;
      };
      const body = h("div", { class: "stack", style: "gap:24px" });
      const count = h("span", { class: "small muted" });
      const draw = (q) => {
        let n = 0;
        const groups = KB.map((g) => {
          const items = g.items.filter((it) => !q || [it.t, it.what, it.how, it.read, it.note].join(" ").toLowerCase().includes(q));
          n += items.length;
          return items.length ? h("section", { class: "stack", id: "kbg-" + KB.indexOf(g) }, h("h3", {}, g.group), !q ? h("p", { class: "lead" }, g.lead) : null,
            h("div", { class: "kbs" }, items.map((it) => { const lv = live(it); return h("article", { class: "kb", id: "kb-" + it.id },
              h("div", { class: "kb-h" }, h("b", {}, it.t), h("span", { class: "chip " + USE[it.use][0] }, USE[it.use][1]),
                lv ? h("span", { class: "chip", title: "本週數值" }, "目前 " + lv) : null),
              h("p", {}, it.what),
              h("dl", {}, [["本站怎麼算", it.how], ["怎麼解讀", it.read], ["留意", it.note]].filter(([, v]) => v).map(([k, v]) => [h("dt", {}, k), h("dd", {}, v)]))); }))) : null;
        }).filter(Boolean);
        count.textContent = q ? `找到 ${n} 則` : `共 ${n} 則`;
        body.replaceChildren(...(groups.length ? groups : [h("div", { class: "empty" }, "沒有符合的項目")]));
      };
      const q = h("input", { type: "search", id: "kb-q", placeholder: "搜尋指標，例如 融資維持率、RSI、停損", "aria-label": "搜尋指標解說",
        oninput: () => draw(q.value.trim().toLowerCase()) });
      draw("");
      return [
        head("指標與模型解說", "本站每個數字是什麼、怎麼算、背後代表什麼，以及各種預測標籤該怎麼解讀。標示「計入分數」的會影響預測，「僅供判讀」的只顯示給你參考，「操作參考」是價位與部位的計算方式。"),
        h("div", { class: "panel stack kb-nav" }, h("div", { class: "row" }, q, count),
          h("div", { class: "row" }, KB.map((g, i) => h("button", { class: "chip", type: "button", onclick: () => {
            q.value = ""; draw(""); document.getElementById("kbg-" + i).scrollIntoView({ block: "start" }); } }, g.group)))),
        body,
      ];
    },

    async method() {
      const tools = await load("tools").catch(() => []);
      const BT = S.backtest || {};
      const bt = BT.TW || BT;
      const W = S.weights || {};
      const G = { tech: "技術面（趨勢＋動能）", chips: "籌碼面", fund: "基本面", buzz: "Podcast 聲量（只顯示，不計分）" };
      const PR = S.preregistered || [];
      const prereg = PR.length ? h("div", { class: "panel stack" }, h("h3", {}, "預先登錄的檢驗"),
        h("p", { class: "small" }, "下列檢驗在資料到齊之前就把規則寫死，資料滿了只判定一次，不會看了結果再改條件。進度是目前已存檔或回補的資料量。"),
        table([{ key: "n", label: "檢驗", left: true, wrap: true, cell: (t) => h("span", {}, h("b", {}, t.name), h("br"), h("span", { class: "small muted" }, t.hypothesis)) },
          { key: "r", label: "判定規則", left: true, wrap: true, cell: (t) => h("span", { class: "small" }, t.rule) },
          { key: "d", label: "資料與判定時間", left: true, wrap: true, cell: (t) => h("span", { class: "small" }, `${t.data}；${t.judge}`) },
          { key: "p", label: "進度", val: (t) => t.have / t.need, cell: (t) => h("span", { class: "num small" }, `${t.have}／${t.need}（${num(Math.min(1, t.have / t.need) * 100, 0)}%）`) }],
          PR, { csv: false })) : null;
      return [
        head("方法與資料來源", "所有分數都由公開資料以固定規則計算，沒有人工挑選。以下說明計算方式、回測結果與每個來源本週的取得狀態。"),
        prereg,
        h("div", { class: "grid g2" },
          h("div", { class: "panel stack" }, h("h3", {}, "因子權重"),
            table([{ key: "g", label: "因子", left: true, cell: (r) => G[r] },
              ...Object.keys(HZ).map((k) => ({ key: k, label: HZ[k], cell: (r) => h("span", { class: "num" }, nf(0).format(((W[k] || {})[r] || 0) * 100) + "%") }))],
            Object.keys(G)),
            S.weights_us ? h("p", { class: "small" }, "上表為台股。美股的籌碼來自議員交易與 13F 申報，落後數週，所以權重較低：" +
              Object.keys(HZ).map((k) => `${HZ[k]} 技術 ${nf(0).format(S.weights_us[k].tech * 100)}%／籌碼 ${nf(0).format(S.weights_us[k].chips * 100)}%／基本面 ${nf(0).format(S.weights_us[k].fund * 100)}%`).join("；") + "。") : null,
            h("p", { class: "small" }, h("a", { href: "#learn" }, "每個指標與預測的原理，見「指標與模型解說」")),
            h("p", { class: "small" }, "每個因子先壓縮到 −1 至 +1：趨勢看均線排列與季線斜率；動能看波動度調整後的報酬、MACD、RSI；台股籌碼看外資／投信買賣超占成交量比重、連續天數與融資變化；美股籌碼看議員交易與 13F 增減；基本面看營收與 EPS 成長、近 3 月對 12 月的營收動能、本益比、殖利率。缺少的因子會自動剔除並重新分配權重。"),
            h("p", { class: "small" }, "預測區間＝現價 ×（1 ± σ），以現價為中心、不依分數偏移；σ 為近 60 日波動度乘以天數平方根。三個期間用同一個分數，只有區間寬度不同。Podcast 聲量的權重為 0，只顯示不計分。")),
          h("div", { class: "panel stack" }, h("h3", {}, "技術面分數回測"),
            Object.values(bt).some(Boolean) ? table([
              { key: "h", label: "期間", left: true, cell: (k) => HZ[k] },
              { key: "ic", label: "IC", tip: "分數排名與後續報酬排名的相關係數", cell: (k) => h("span", { class: "num" }, bt[k] ? signed(bt[k].ic, 3) : "–") },
              { key: "t", label: "高分組報酬", cell: (k) => numEl(bt[k] ? pct(bt[k].top_ret, 2) : "–", bt[k] && bt[k].top_ret) },
              { key: "a", label: "全體平均", cell: (k) => numEl(bt[k] ? pct(bt[k].avg_ret, 2) : "–", bt[k] && bt[k].avg_ret) },
              { key: "b", label: "低分組報酬", cell: (k) => numEl(bt[k] ? pct(bt[k].bottom_ret, 2) : "–", bt[k] && bt[k].bottom_ret) },
              { key: "w", label: "高分組勝過平均", cell: (k) => h("span", { class: "num" }, bt[k] ? nf(0).format(bt[k].top_beats_avg * 100) + "%" : "–") }],
            Object.keys(HZ)) : h("div", { class: "empty" }, "樣本不足，尚無回測結果"),
            BT.US ? h("p", { class: "small" }, "上表為台股。美股的 IC：" + Object.keys(HZ).map((k) => `${HZ[k]} ${BT.US[k] ? signed(BT.US[k].ic, 3) : "–"}`).join("、") +
              "，接近 0，代表美股的分數沒有可驗證的選股能力，所以美股的相對勝率一律顯示「無可驗證優勢」。") : null,
            h("p", { class: "small" }, "做法：過去約三年每 5 個交易日，用當時能取得的價格資料計算技術面分數，比較分數最高與最低各 20% 個股在之後一週／一月／一季的平均報酬。"),
            S.backtest_imom && Object.values(S.backtest_imom).some(Boolean) ? h("p", { class: "small" }, "對照：純超額強度（扣掉大盤後的個股動能）的 IC 為 " +
              Object.keys(HZ).map((k) => `${HZ[k]} ${S.backtest_imom[k] ? signed(S.backtest_imom[k].ic, 3) : "–"}`).join("、") + "。目前只列為參考欄位，未計入分數。", help("imom", "純超額強度")) : null,
            h("p", { class: "small muted" }, "限制：樣本是「現在」的熱門股，存在倖存者偏差" + (S.selection_bias ? `（${S.selection_bias.from} 到 ${S.selection_bias.to} 的 ${S.selection_bias.days} 個交易日，今日名單等權 ${pct(S.selection_bias.today, 0)}，當時成交值前 90 名只有 ${pct(S.selection_bias.pit, 0)}，所以 IC 與跑贏比例都只是上限）` : "") + "；籌碼與基本面因子沒有足夠歷史資料，未納入回測；過去績效不代表未來。"))),
        (() => {  // 因子體檢 (review 2026-11-14d, C7 + C11)
          const FC = S.factor_check;
          if (!FC || !FC.TW) return null;
          const L = FC.labels || {};
          const rowsOf = (mk) => Object.entries(FC[mk] || {}).map(([k, v]) => ({ k, name: L[k] || k, ...v, pit: mk === "TW" ? (FC.pit || {})[k] : null }));
          const icCell = (v, hh) => h("span", { class: "num" }, ok(v.ic[hh]) ? `${signed(v.ic[hh], 3)}（${ok(v.t[hh]) ? num(v.t[hh], 1) : "–"}）` : "–");
          const cols = [{ key: "n", label: "因子", left: true, wrap: true, cell: (v) => v.name },
            { key: "5", label: "之後 5 日 IC（t）", val: (v) => v.ic[5], cell: (v) => icCell(v, 5) },
            { key: "10", label: "10 日", val: (v) => v.ic[10], cell: (v) => icCell(v, 10) },
            { key: "20", label: "20 日", val: (v) => v.ic[20], cell: (v) => icCell(v, 20) },
            { key: "g", label: "等級", cell: (v) => h("span", { class: "chip ev ev-" + v.grade, title: EV_TIP[v.grade] }, `${v.grade}・${({ A: "有支持", B: "證據弱", C: "無證據", D: "歷史不足" })[v.grade]}`) },
            { key: "c", label: "和技術分數的相關", val: (v) => v.corr_tech, cell: (v) => h("span", { class: "num" }, ok(v.corr_tech) ? num(v.corr_tech, 2) : "–") },
            { key: "p", label: "當時名單 20 日 IC", tip: "當時成交值前 90 名的上市股；只有報酬類因子算得出", cell: (v) => h("span", { class: "num" }, v.pit && ok(v.pit.ic) ? `${signed(v.pit.ic, 3)}（${v.pit.grade}）` : "–") }];
          return h("div", { class: "panel stack" }, h("h3", {}, "因子體檢：每個因子之後 5／10／20 日的排序能力", help("factorcheck", "因子體檢")),
            h("div", { class: "small" }, h("b", {}, "台股")), table(cols, rowsOf("TW"), { csv: "factor_check_tw" }),
            FC.US ? [h("div", { class: "small" }, h("b", {}, "美股")), table(cols, rowsOf("US"), { csv: "factor_check_us" })] : null,
            (FC.pending || []).length ? h("p", { class: "small" }, "歷史不足、還不能檢驗（D）：" + FC.pending.map((x) => `${x.name}（${x.have}／${x.need} ${x.unit}）`).join("、") + "。") : null,
            h("p", { class: "chart-note" }, "IC 是每週依因子把股票排序，和之後 5／10／20 個交易日報酬排序的相關係數；隔一個交易日開盤才算進場，t 值已修正重疊期間，等級規則和領先指標相同（A：150 期以上、|t| ≥ 2、前後兩段同號；B：|t| ≥ 2；C：無證據；D：不足 24 期）。名單是今天的熱門股，數字只是上限：同期今日名單等權上漲約 93%，當時成交值前 90 名只有約 47%。表中約 30 個檢定，即使全部無效也預期有 1–2 個 |t| ≥ 2；和技術分數高度相關的因子，等級再好也大多是同一件事。新因子要進分數，必須在當時名單上 20 日達 A 級，而且扣掉技術分數後的增量 IC |t| ≥ 2，並仍受預先登錄的規則約束。"));
        })(),
        calibNote() ? h("div", { class: "panel stack" }, h("h3", {}, "跑贏中位數機率的校準"), calibNote()) : null,
        (S.calendar || []).length ? h("div", { class: "panel stack" }, h("h3", {}, "接下來兩週的行事曆"), table([
          { key: "d", label: "日期", left: true, cell: (r) => h("span", { class: "num" }, r.date) },
          { key: "k", label: "類別", left: true, cell: (r) => h("span", { class: "chip" }, r.kind) },
          { key: "t", label: "內容", left: true, wrap: true, cell: (r) => r.text }], S.calendar, { csv: "calendar", onRow: (r) => r.symbol && openDrawer(r.symbol) }),
          h("p", { class: "chart-note" }, "除權息與處置資料來自證交所公告，只列本站追蹤的台股與 ETF；結算日與公布截止日依規則推算。")) : null,
        S.quality ? h("details", { class: "panel" }, h("summary", {}, h("b", {}, "資料品質報告"), h("span", { class: "small muted" }, "（點開）")),
          h("div", { class: "stack", style: "margin-top:10px" },
            h("p", { class: "small" }, "建置時會自動刪除不可能的 K 棒（週末、休市日、單日跳動超過漲跌幅後又回到原價），並依證交所「除權除息計算結果表」把除權息前的價格等比例還原，讓均線、報酬與停損不會把配息當成下跌。下表列出本次被處理的序列。"),
            table([{ key: "s", label: "標的", left: true, cell: ([sym]) => (bySymbol.get(sym) || { name: sym }).name + " " + sym },
              { key: "n", label: "處理內容", left: true, wrap: true, cell: ([, n]) => n.slice(0, 4).join("；") + (n.length > 4 ? `；另 ${n.length - 4} 項` : "") }],
            Object.entries(S.quality.cleaned || {}), { csv: "quality" }),
            h("p", { class: "small" }, "欄位覆蓋率：" + Object.entries(S.quality.coverage || {}).map(([mk, c]) => `${mk === "TW" ? "台股" : "美股"} ` +
              Object.entries(c).map(([k, v]) => `${k} ${num(v * 100, 0)}%`).join("、")).join("；") + "。"),
            ...["TW", "US"].filter((mk) => (S.quality.behind || {})[mk] && S.quality.behind[mk].length).map((mk) =>
              h("p", { class: "small" }, `${mk === "TW" ? "台股" : "美股"}最後一根 K 棒比同市場晚的標的：${S.quality.behind[mk].join("、")}（照常評分，週漲跌可能差一天）。`)))) : null,
        h("div", { class: "panel" }, h("h3", {}, "本週資料來源狀態"), h("div", { class: "src" }, S.sources.map((s) => [
          h("span", { class: "dot " + (s.ok ? "ok" : "bad") }, s.ok ? (s.fb ? "↺ 備援取得" : "✓ 成功") : "✕ 未取得"),
          h("span", {}, s.url ? h("a", { href: s.url, target: "_blank", rel: "noopener noreferrer" }, s.name) : s.name, s.note ? h("span", { class: "muted" }, "　" + s.note) : null)]))),
        h("div", { class: "panel stack" }, h("h3", {}, "基金績效怎麼評"),
          h("p", { class: "small" }, "報酬、對比指數報酬、同類平均與同類排名採用鉅亨網基金頁提供的晨星資料（含配息）；年化波動、最大回檔、Sharpe、正報酬月份比例由本站用每日淨值自行計算。評分把五個面向各換算成 0–100 分再加權：同類排名 35%（近 1／3／5 年贏過同類的比例，3 年權重最高）、3 年年化報酬勝過同類平均 20%（±5 個百分點對應 0／100 分；同類平均和排名矛盾時改用對比指數）、Sharpe 20%、抗跌 15%、穩定度 10%（6 個月到 5 年各期間贏過一半同類的比例）；管理費超過 1% 每 0.5 個百分點扣 5 分。"),
          h("p", { class: "small muted" }, "限制：淨值不含配息還原，配息級別的回檔會被高估，所以名單優先選累積級別；Sharpe 的無風險利率依計價幣別取固定值；過去績效不代表未來。")),
        h("div", { class: "panel stack" }, h("h3", {}, "更新方式與 AI 觀點"),
          h("p", { class: "small" }, "每週一、三、五清晨約 5 點（台北時間）由 Claude 排程自動執行：抓取資料、計算分數、撰寫觀點，然後直接推送到 GitHub。「AI 觀點」「Podcast 話題解讀」「ETF 觀察」「基金觀察」四段文字由當次執行的 Claude 只根據本頁同一批數據撰寫，並經過程式檢查資料日期一致才會發布；其餘數字與判讀全部由固定規則計算。")),
        tools.length ? h("div", { class: "panel" }, h("h3", {}, "參考的開源投資與 AI 工具（GitHub 星數排序）"), table([
          { key: "n", label: "專案", left: true, cell: (r) => h("a", { href: r.url, target: "_blank", rel: "noopener noreferrer" }, r.name) },
          { key: "s", label: "星數", cell: (r) => h("span", { class: "num" }, nf(0).format(r.stars)) },
          { key: "d", label: "說明", left: true, wrap: true, cell: (r) => r.desc }], tools),
          h("p", { class: "chart-note" }, "本站的因子設計參考了這類專案常見的做法（多因子評分、技術指標、籌碼追蹤、LLM 摘要），每週自動更新清單。")) : null,
      ];
    },
  };

  // ---------- router ----------
  const app = document.getElementById("app");
  function drawNav(name) {
    const gi = Math.max(0, NAV.findIndex(([, vs]) => vs.some(([v]) => v === name)));
    const SHORT = { 市場總覽: "總覽", 核心選股: "選股", 籌碼與聰明錢: "籌碼", 資產配置: "配置", 輿情與知識: "知識" };
    document.getElementById("groups").replaceChildren(...NAV.map(([label, vs], i) =>
      h("a", { href: "#" + vs[0][0], "aria-current": i === gi ? "page" : null, "aria-label": label },
        h("span", { class: "lg" }, label), h("span", { class: "sm", "aria-hidden": "true" }, SHORT[label] || label))));
    const sub = NAV[gi][1].map(([v, label]) => h("a", { href: "#" + v, "aria-current": v === name ? "page" : null }, label));
    document.getElementById("tabs").replaceChildren(...sub);
    // Scroll the strip itself: scrollIntoView would also move the browser's Tab starting point past the skip link.
    const cur = document.querySelector('#groups a[aria-current="page"]'), strip = document.getElementById("groups");
    if (cur && strip.scrollWidth > strip.clientWidth) strip.scrollLeft = cur.offsetLeft - (strip.clientWidth - cur.offsetWidth) / 2;
    measureMast();
  }
  // Anchored scrolling (knowledge entries) has to clear the sticky masthead, whose height depends on wrapping.
  const measureMast = () => document.documentElement.style.setProperty("--mast-h", document.querySelector(".mast").offsetHeight + "px");
  // On a phone the masthead takes a quarter of the screen: fold the title row away while reading.
  let folded = false;
  window.addEventListener("scroll", () => {
    const f = window.scrollY > 120;
    if (f !== folded) { folded = f; document.body.classList.toggle("scrolled", f); measureMast(); }
  }, { passive: true });
  window.addEventListener("resize", measureMast);
  // Unmount: destroy every chart of the view being left, so nothing of it can draw into the next one.
  function unmount() {
    hideDrawer();
    [...liveCharts].forEach((dispose) => dispose());
    liveCharts.clear();
    charts.clear();
  }
  let routeSeq = 0;
  async function route() {
    const seq = ++routeSeq;
    const { name, p } = parseHash();
    drawNav(name);
    if (name !== current) {
      unmount();
      current = null;
      let nodes;
      try {
        nodes = (await views[name]()).filter(Boolean);
      } catch (e) {
        nodes = [h("div", { class: "empty" }, "這個分頁的資料載入失敗：" + e.message)];
      }
      // A newer navigation started while this view was loading: drop this result, or two views
      // would end up on the page at once.
      if (seq !== routeSeq) { nodes.forEach((n) => n.querySelectorAll && n.querySelectorAll(".stack").forEach((x) => x.destroy && x.destroy())); return; }
      app.replaceChildren(...nodes);
      current = name;
      window.scrollTo(0, 0);
      const tab = document.querySelector(`#tabs a[href="#${name}"]`);
      document.title = (tab ? tab.textContent + "｜" : "") + "週三選股雷達";
    }
    if (seq !== routeSeq) return;
    const sym = p.get("s");
    if (!sym) hideDrawer(); else if (sym !== drawerSym) showDrawer(sym);
    const target = p.get("k") && document.getElementById("kb-" + p.get("k"));
    if (target) {
      document.querySelectorAll(".kb.hit").forEach((n) => n.classList.remove("hit"));
      target.classList.add("hit");
      requestAnimationFrame(() => target.scrollIntoView({ block: "start" }));
    }
  }

  // A stalled or failed load must end in something the reader can act on, never an endless spinner.
  const timeout = (ms) => new Promise((_, rej) => setTimeout(() => rej(new Error(`超過 ${ms / 1000} 秒沒有回應`)), ms));
  function loadFailed(e) {
    app.replaceChildren(h("div", { class: "empty stack", style: "align-items:center" },
      h("div", {}, "資料載入失敗：" + e.message),
      h("div", { class: "small" }, "可能是網路不穩，或本週資料正在更新。"),
      h("button", { class: "close", type: "button", onclick: () => { cache.clear(); app.replaceChildren(h("div", { class: "empty" }, "重新載入中…")); boot(); } }, "重新載入")));
  }
  let booted = false;
  async function boot() {
    try {
      [S, U] = await Promise.race([Promise.all([load("summary"), load("universe")]), timeout(15000)]);
    } catch (e) {
      loadFailed(e);
      return;
    }
    [E, FUNDS, AI, LEAD, MK] = await Promise.all([load("etf").catch(() => []), load("funds").catch(() => []),
      load("ai").catch(() => null), load("leading").catch(() => ({ cards: [], series: {} })), load("market").catch(() => null)]);
    paintWatch();
    FUNDS.forEach((r) => bySymbol.set(r.symbol, r));
    U.forEach((r) => bySymbol.set(r.symbol, r));
    E.forEach((r) => bySymbol.set(r.symbol, r));
    [...S.picks, ...S.bullish, ...S.bearish].forEach((r) => bySymbol.set(r.symbol, r));
    // site-wide search: any stock, ETF or fund by name or code opens its details ("/" jumps here) (ia-6)
    const gs = searchBox((r) => openDrawer(r.symbol), { placeholder: "搜尋個股、ETF、基金（按 /）", label: "全站搜尋" });
    document.getElementById("gsearch").replaceChildren(gs);
    document.addEventListener("keydown", (e) => {
      if (e.key === "/" && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) { e.preventDefault(); gs.input.focus(); }
    });
    document.getElementById("stamp").replaceChildren(
      h("span", {}, "資料日 ", h("b", { class: "num" }, S.data_date)),
      h("span", {}, "更新於 ", h("b", { class: "num" }, S.generated_at.slice(0, 16).replace("T", " "))),
      h("span", {}, "下次更新 ", h("b", { class: "num" }, S.next_update + "（" + "日一二三四五六"[new Date(S.next_update + "T00:00:00").getDay()] + "）")),
      (() => {
        const bad = S.sources.filter((x) => !x.ok);
        const fixed = Object.keys((S.quality || {}).cleaned || {}).length;
        return h("a", { class: "health" + (bad.length ? " warn" : ""), href: "#method", title: bad.length ? "未取得：" + bad.map((x) => x.name).join("、") : "本次更新所有資料來源都成功取得" },
          (bad.length ? `資料來源 ${S.sources.length - bad.length}/${S.sources.length}，${bad.length} 項沿用舊資料` : `資料來源 ${S.sources.length} 項正常`) +
          (S.sources.some((x) => x.fb) ? `（${S.sources.filter((x) => x.fb).length} 項改用備援）` : "") +
          (fixed ? `・${fixed} 檔價格已清理異常並還原除權息` : ""));
      })());
    if (!booted) window.addEventListener("hashchange", route);
    booted = true;
    current = null;
    route();
    // after the first screen: fetch the chart library in the background, and keep a copy for offline use
    setTimeout(() => chartLib().catch(() => {}), 1200);
    if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
      navigator.serviceWorker.register("sw.js").catch(() => {});
    }
    const offline = () => {
      const st = document.getElementById("stamp"), old = st.querySelector(".offline");
      if (old) old.remove();
      if (!navigator.onLine) st.prepend(h("span", { class: "state stale offline" }, `離線：顯示 ${S.data_date} 的資料`));
    };
    window.addEventListener("online", offline); window.addEventListener("offline", offline); offline();
  }

  // Up/down colours: Taiwan convention (red up) by default, switchable to the US one (green up).
  const root = document.documentElement, toggle = document.getElementById("updown");
  const paintToggle = () => {
    const us = root.dataset.updown === "us";
    toggle.textContent = us ? "綠漲紅跌" : "紅漲綠跌";
    toggle.setAttribute("aria-pressed", String(us));
    document.getElementById("legend").replaceChildren("顏色目前為",
      h("span", { class: "up" }, us ? "綠＝上漲／買超" : "紅＝上漲／買超"), "、", h("span", { class: "down" }, us ? "紅＝下跌／賣超" : "綠＝下跌／賣超"),
      "，可在頁首切換。");
  };
  try { if (localStorage.getItem("updown") === "us") root.dataset.updown = "us"; } catch (e) { /* storage unavailable */ }
  toggle.addEventListener("click", () => {
    if (root.dataset.updown === "us") delete root.dataset.updown; else root.dataset.updown = "us";
    try { localStorage.setItem("updown", root.dataset.updown || "tw"); } catch (e) { /* storage unavailable */ }
    paintToggle();
    retheme();
  });
  paintToggle();
  drawNav(location.hash.slice(1).split("?")[0]);

  const retheme = () => charts.forEach((fn) => fn());
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", retheme);
  new MutationObserver(retheme).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  boot();
})();
