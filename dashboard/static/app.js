/* 数仓透镜 · 纯原生 JavaScript 交互层（无第三方依赖，无网络请求） */
(function () {
  "use strict";

  const $ = (selector, scope = document) => scope.querySelector(selector);
  const $$ = (selector, scope = document) => Array.from(scope.querySelectorAll(selector));
  const SVG_NS = "http://www.w3.org/2000/svg";
  const root = $("#viewRoot");
  const tooltip = $("#vizTooltip");

  const VIEWS = {
    overview: { title: "经营总览", kicker: "全局经营快照" },
    trend: { title: "销售趋势", kicker: "三十日趋势 · 可调观察窗口" },
    category: { title: "品类结构", kicker: "六品类贡献 · 下钻区域" },
    region: { title: "区域矩阵", kicker: "七地区 × 六品类 · 交叉联动" },
    mix: { title: "渠道与支付", kicker: "成交触点 · 支付偏好" },
    records: { title: "明细探索", kicker: "七主题 · 94 行 ADS 原表" },
  };
  const THEME_LABEL = {
    overview: "总体", daily: "日趋势", category: "品类", region: "地区",
    channel: "渠道", payment: "支付", category_region: "品类×地区",
  };
  const THEME_ORDER = ["overview", "daily", "category", "region", "channel", "payment", "category_region"];
  const NUMERIC_FIELDS = new Set(["orders", "qty", "gross", "discount", "sales", "aov"]);
  const AMOUNT_FIELDS = new Set(["gross", "discount", "sales", "aov"]);
  const CATEGORY_COLORS = {
    "数码家电": "#e28a2b", "服饰鞋包": "#137e77", "美妆个护": "#36a497",
    "家居日用": "#76bcb0", "食品生鲜": "#a7d2c8", "图书文娱": "#cae3da",
  };
  const METRICS = {
    sales: { label: "实付金额", short: "实付", color: "#0e7169", kind: "money", unit: "万元" },
    gross: { label: "折前金额", short: "折前", color: "#466db5", kind: "money", unit: "万元" },
    discount: { label: "优惠金额", short: "优惠", color: "#d48622", kind: "money", unit: "万元" },
    aov: { label: "客单价", short: "客单", color: "#bd6927", kind: "money", unit: "元" },
    qty: { label: "销售件数", short: "件数", color: "#278e75", kind: "int", unit: "件" },
    orders: { label: "订单数", short: "订单", color: "#4b67ad", kind: "int", unit: "笔" },
  };
  const MIX_META = {
    channel: { label: "渠道", title: "渠道结构", sub: "订单从哪里成交", icon: "channel", tone: "teal",
      colors: ["#0e7169", "#2b9b8f", "#65b9ae", "#a5d5cc"] },
    payment: { label: "支付方式", title: "支付方式结构", sub: "订单如何完成付款", icon: "payment", tone: "amber",
      colors: ["#e28a2b", "#199486", "#4a76c7", "#9680cf"] },
  };

  const state = {
    data: null,
    view: "overview",
    trendMetric: "sales",
    trendPreset: 30,
    trendRange: null,
    selectedCategory: null,
    selectedRegion: "华东",
    mix: { channel: null, payment: null },
    records: { theme: "all", search: "", sortKey: "sales", sortDir: "desc" },
  };
  let toastTimer = null;
  let requestSerial = 0;

  /* ───────────── formatting ───────────── */
  const nf0 = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0 });
  const nf2 = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmtInt = (value) => nf0.format(Number(value));
  const fmtMoney = (value) => nf2.format(Number(value));
  const fmtPct = (value) => `${Number(value).toFixed(2)}%`;
  const fmtWan = (value, digits = 2) => (Number(value) / 10000).toLocaleString("zh-CN", {
    minimumFractionDigits: digits, maximumFractionDigits: digits,
  });
  const fmtCompactWan = (value) => Number(value) >= 1e8
    ? `${(Number(value) / 1e8).toFixed(2)} 亿`
    : `${fmtWan(value)} 万`;
  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[ch]));
  const attr = esc;
  const moneyHtml = (value) => {
    const [whole, fraction] = fmtMoney(value).split(".");
    return `<span class="currency">¥</span>${whole}<span class="decimal">.${fraction}</span>`;
  };
  const shortDate = (period) => String(period).slice(5);
  const clockTime = (iso) => {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "刚刚";
    return new Intl.DateTimeFormat("zh-CN", {
      month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
    }).format(date);
  };
  const shareOf = (part, total) => total ? Number(part) / Number(total) * 100 : 0;
  const sumBy = (rows, key) => rows.reduce((total, row) => total + Number(row[key]), 0);

  function toast(message) {
    const node = $("#toast");
    node.textContent = message;
    node.classList.add("show");
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => node.classList.remove("show"), 2300);
  }

  /* ───────────── data access ───────────── */
  function categories(data = state.data) {
    return [...data.rows.category].sort((a, b) => b.sales - a.sales);
  }
  function regions(data = state.data) {
    return [...data.rows.region].sort((a, b) => b.sales - a.sales);
  }
  function activeCategory(data = state.data) {
    const cats = categories(data);
    return cats.find((row) => row.dim1 === state.selectedCategory) || cats[0];
  }
  function activeRegion(data = state.data) {
    const items = regions(data);
    return items.find((row) => row.dim1 === state.selectedRegion) || items[0];
  }
  function mixRows(kind, data = state.data) {
    return [...data.rows[kind]].sort((a, b) => b.sales - a.sales);
  }
  function activeMixRow(kind, data = state.data) {
    const items = mixRows(kind, data);
    return items.find((row) => row.dim1 === state.mix[kind]) || items[0];
  }

  /* ───────────── chart primitives ───────────── */
  function rememberTooltip(markup) {
    return attr(markup);
  }
  function smoothPath(points) {
    if (points.length === 0) return "";
    if (points.length === 1) return `M ${points[0][0]} ${points[0][1]}`;
    let path = `M ${points[0][0]} ${points[0][1]}`;
    for (let i = 0; i < points.length - 1; i += 1) {
      const prev = points[Math.max(0, i - 1)];
      const here = points[i];
      const next = points[i + 1];
      const after = points[Math.min(points.length - 1, i + 2)];
      const c1x = here[0] + (next[0] - prev[0]) / 6;
      const c1y = here[1] + (next[1] - prev[1]) / 6;
      const c2x = next[0] - (after[0] - here[0]) / 6;
      const c2y = next[1] - (after[1] - here[1]) / 6;
      path += ` C ${c1x.toFixed(2)} ${c1y.toFixed(2)}, ${c2x.toFixed(2)} ${c2y.toFixed(2)}, ${next[0].toFixed(2)} ${next[1].toFixed(2)}`;
    }
    return path;
  }
  function axisValue(value, metricKey) {
    if (["sales", "gross", "discount"].includes(metricKey)) {
      return `${(value / 10000).toLocaleString("zh-CN", { maximumFractionDigits: value >= 1000000 ? 0 : 1 })} 万`;
    }
    if (metricKey === "qty") {
      return value >= 10000 ? `${(value / 10000).toFixed(1)} 万` : fmtInt(value);
    }
    return fmtInt(value);
  }
  function metricValue(metricKey, value) {
    const metric = METRICS[metricKey];
    if (metric.kind === "money") return `¥${fmtMoney(value)}`;
    return `${fmtInt(value)} ${metricKey === "qty" ? "件" : "笔"}`;
  }

  function trendChart(rows, metricKey, height = 326) {
    const W = 920, H = height, left = 69, right = 26, top = 22, bottom = 38;
    const plotW = W - left - right, plotH = H - top - bottom;
    const metric = METRICS[metricKey];
    const values = rows.map((row) => Number(row[metricKey]));
    const rawMin = Math.min(...values), rawMax = Math.max(...values);
    const spread = rawMax - rawMin || Math.abs(rawMax) * 0.25 || 1;
    const low = Math.max(0, rawMin - spread * 0.16);
    const high = rawMax + spread * 0.16;
    const xAt = (index) => rows.length === 1 ? left + plotW / 2 : left + (plotW * index) / (rows.length - 1);
    const yAt = (value) => top + ((high - value) / (high - low || 1)) * plotH;
    const points = rows.map((row, index) => [xAt(index), yAt(Number(row[metricKey]))]);
    const linePath = smoothPath(points);
    const areaPath = rows.length > 1 ? `${linePath} L ${points[points.length - 1][0]} ${top + plotH} L ${points[0][0]} ${top + plotH} Z` : "";
    const yTicks = Array.from({ length: 5 }, (_, index) => low + ((high - low) * index) / 4);
    const labelStep = rows.length <= 7 ? 1 : Math.max(1, Math.ceil(rows.length / 7));
    const xIndexes = rows.map((_, index) => index).filter((index) => index % labelStep === 0);
    if (!xIndexes.includes(rows.length - 1)) xIndexes.push(rows.length - 1);
    const maxIndex = values.indexOf(rawMax), minIndex = values.indexOf(rawMin);
    const peak = (`<div class="tip-title">${rows[maxIndex].period} · 区间峰值</div>` +
      `<div class="tip-row hot"><span>${metric.label}</span><b>${metricValue(metricKey, rawMax)}</b></div>` +
      `<div class="tip-row"><span>当日订单</span><b>${fmtInt(rows[maxIndex].orders)} 笔</b></div>` +
      `<div class="tip-row"><span>当日客单价</span><b>¥${fmtMoney(rows[maxIndex].aov)}</b></div>`);

    return `<div class="chart-box" role="img" aria-label="${attr(metric.label)}每日趋势折线图">
      <svg viewBox="0 0 ${W} ${H}" xmlns="${SVG_NS}">
        <defs>
          <linearGradient id="trendAreaGradient" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="${metric.color}" stop-opacity=".22"/>
            <stop offset="100%" stop-color="${metric.color}" stop-opacity=".015"/>
          </linearGradient>
        </defs>
        ${yTicks.map((tick) => `<line x1="${left}" y1="${yAt(tick).toFixed(2)}" x2="${W - right}" y2="${yAt(tick).toFixed(2)}" stroke="${tick === low ? "#d5e0d8" : "#e7eee8"}" stroke-width="1" ${tick === low ? "" : 'stroke-dasharray="3 5"'}></line>
        <text x="${left - 12}" y="${(yAt(tick) + 4).toFixed(2)}" text-anchor="end" font-family="inherit" font-size="11.5" fill="#7a938d">${axisValue(tick, metricKey)}</text>`).join("")}
        ${areaPath ? `<path d="${areaPath}" fill="url(#trendAreaGradient)"></path>` : ""}
        ${rows.length > 1 ? `<path d="${linePath}" fill="none" stroke="${metric.color}" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"></path>` : ""}
        ${points.map(([x, y], index) => `<circle cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="3.2" fill="#fff" stroke="${metric.color}" stroke-width="1.8"></circle>`).join("")}
        <circle cx="${points[maxIndex][0].toFixed(2)}" cy="${points[maxIndex][1].toFixed(2)}" r="5.3" fill="#e28a2b" stroke="#fff" stroke-width="2" data-tip="${rememberTooltip(peak)}"></circle>
        ${minIndex !== maxIndex ? `<circle cx="${points[minIndex][0].toFixed(2)}" cy="${points[minIndex][1].toFixed(2)}" r="3.8" fill="#2c8e82" stroke="#fff" stroke-width="1.5"></circle>` : ""}
        ${rows.map((row, index) => {
          const [x, y] = points[index];
          const tip = `<div class="tip-title">${row.period}</div>
            <div class="tip-row hot"><span>${metric.label}</span><b>${metricValue(metricKey, row[metricKey])}</b></div>
            <div class="tip-row"><span>订单 / 件数</span><b>${fmtInt(row.orders)} 笔 / ${fmtInt(row.qty)} 件</b></div>
            <div class="tip-row"><span>折前 / 优惠</span><b>¥${fmtMoney(row.gross)} / ¥${fmtMoney(row.discount)}</b></div>
            <div class="tip-row"><span>实付金额 / 客单价</span><b>¥${fmtMoney(row.sales)} / ¥${fmtMoney(row.aov)}</b></div>`;
          return `<circle cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="14" fill="transparent" tabindex="0" role="img" aria-label="${row.period} ${attr(metric.label)} ${attr(metricValue(metricKey, row[metricKey]))}" data-tip="${rememberTooltip(tip)}"></circle>`;
        }).join("")}
        ${xIndexes.map((index) => `<text x="${xAt(index).toFixed(2)}" y="${H - 11}" text-anchor="middle" font-family="inherit" font-size="11" fill="#81968f">${shortDate(rows[index].period)}</text>`).join("")}
      </svg>
    </div>`;
  }

  function donutHtml(items, color, activeKey, totalSales, actionAttrs) {
    const circumference = 2 * Math.PI * 72;
    let offset = 0;
    const active = items.find((item) => item.key === activeKey);
    const segments = items.map((item, index) => {
      const length = circumference * (item.share / 100);
      const dash = `${Math.max(length - 1.3, 0.1).toFixed(2)} ${(circumference - Math.max(length - 1.3, 0.1)).toFixed(2)}`;
      const seg = `<circle class="donut-seg${item.key === activeKey ? " active" : ""}" cx="100" cy="100" r="72" stroke="${color(item, index)}" stroke-dasharray="${dash}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 100 100)" ${actionAttrs(item)} data-tip="${attr(`<div class="tip-title">${esc(item.name)}</div><div class="tip-row hot"><span>实付金额</span><b>¥${fmtMoney(item.sales)}</b></div><div class="tip-row"><span>实付占比</span><b>${item.share.toFixed(2)}%</b></div><div class="tip-row"><span>订单数</span><b>${fmtInt(item.orders)} 笔</b></div>`)}"></circle>`;
      offset += circumference * (item.share / 100);
      return seg;
    }).join("");
    return `<div class="donut-wrap">
      <svg class="donut-svg" viewBox="0 0 200 200" role="img" aria-label="实付金额结构环形图">
        <circle class="donut-track" cx="100" cy="100" r="72"></circle>${segments}
      </svg>
      <div class="donut-center">${active
        ? `<strong>${active.share.toFixed(2)}%</strong><span>${esc(active.name)}<br>实付贡献</span>`
        : `<strong>100%</strong><span>六品类合计<br>${fmtWan(totalSales)} 万元</span>`}</div>
    </div>`;
  }

  /* ───────────── overview ───────────── */
  function renderOverview(data) {
    const o = data.overall;
    const cats = categories(data).map((row) => ({
      key: row.dim1, name: row.dim1, sales: row.sales, orders: row.orders, share: shareOf(row.sales, o.sales),
    }));
    const focus = cats.find((item) => item.key === state.selectedCategory);
    const chans = mixRows("channel", data);
    const regs = regions(data);
    const dailies = data.rows.daily;
    const peak = dailies.reduce((best, row) => row.sales > best.sales ? row : best);
    const trough = dailies.reduce((worst, row) => row.sales < worst.sales ? row : worst);
    const top2Share = shareOf(cats[0].sales + cats[1].sales, o.sales);
    const discountRate = shareOf(o.discount, o.gross);
    return `<section class="view" aria-label="经营总览">
      <div class="kpi-grid">
        <article class="kpi-card primary">
          <div class="kpi-top"><span class="kpi-label">全周期实付总额</span><span class="kpi-icon"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M8 8.5l4 3 4-3M12 11.5V17m-3-2.5h6"/></svg></span></div>
          <div class="kpi-value">${moneyHtml(o.sales)}</div>
          <div class="kpi-foot">客单价 <b>¥${fmtMoney(o.aov)}</b><span class="sep">·</span>订单 <b>${fmtInt(o.orders)}</b> 笔<span class="sep">·</span>件数 <b>${fmtInt(o.qty)}</b> 件</div>
        </article>
        <article class="kpi-card">
          <div class="kpi-top"><span class="kpi-label">折前销售总额</span><span class="kpi-icon blue"><svg viewBox="0 0 24 24"><path d="M4 6h16v12H4zM4 10h16M8 15h3"/></svg></span></div>
          <div class="kpi-value">${moneyHtml(o.gross)}</div>
          <div class="kpi-foot">优惠额 <b>¥${fmtMoney(o.discount)}</b></div>
        </article>
        <article class="kpi-card">
          <div class="kpi-top"><span class="kpi-label">成交订单总量</span><span class="kpi-icon"><svg viewBox="0 0 24 24"><path d="M6 3h12v18l-3-2-3 2-3-2-3 2V3Z"/><path d="M9 8h6M9 12h6"/></svg></span></div>
          <div class="kpi-value">${fmtInt(o.orders)}<span style="font-size:.52em;font-weight:650;margin-left:5px;opacity:.65">笔</span></div>
          <div class="kpi-foot">件数 <b>${fmtInt(o.qty)}</b> 件<span class="sep">·</span>单均 ${(o.qty / o.orders).toFixed(2)} 件</div>
        </article>
        <article class="kpi-card">
          <div class="kpi-top"><span class="kpi-label">综合优惠率</span><span class="kpi-icon orange"><svg viewBox="0 0 24 24"><path d="M5 6h14v12H5z"/><path d="M8 15l8-6M8.5 9.5h.01M15.5 14.5h.01"/></svg></span></div>
          <div class="kpi-value">${discountRate.toFixed(2)}<span style="font-size:.55em;font-weight:700;margin-left:2px;opacity:.62">%</span></div>
          <div class="kpi-foot">优惠率 <b>${fmtPct(discountRate)}</b><span class="sep">·</span>实付率 <b>${fmtPct(shareOf(o.sales, o.gross))}</b></div>
        </article>
      </div>

      <div class="overview-grid">
        <article class="panel chart-panel">
          <div class="panel-head">
            <div><h2 class="panel-title">日销售走势</h2><p class="panel-sub"><span id="overviewMetricText">${METRICS[state.trendMetric].label}</span> · ${shortDate(data.meta.period.start)} 至 ${shortDate(data.meta.period.end)} · 30 个日分区</p></div>
            <div class="segmented" aria-label="切换趋势指标">
              ${Object.entries(METRICS).map(([key, metric]) => `<button type="button" class="seg-btn${key === state.trendMetric ? " active" : ""}" data-metric="${key}" aria-pressed="${key === state.trendMetric}">${metric.short}</button>`).join("")}
            </div>
          </div>
          ${trendChart(dailies, state.trendMetric, 470)}
          <div class="chart-note"><span><i class="dot-mark orange"></i>峰值 ${shortDate(peak.period)} · ¥${fmtWan(peak.sales)} 万</span><span><i class="dot-mark teal"></i>谷值 ${shortDate(trough.period)} · ¥${fmtWan(trough.sales)} 万</span><span>悬停 / 键盘聚焦数据点查看当日完整口径</span></div>
        </article>

        <article class="panel donut-panel">
          <div class="panel-head"><div><h3 class="panel-title">品类贡献结构</h3><p class="panel-sub">点击色块或品类名，聚焦单一品类</p></div></div>
          <div class="donut-layout">
            ${donutHtml(cats, (item) => CATEGORY_COLORS[item.key] || "#168d82", state.selectedCategory, o.sales, (item) => `data-action="overview-category" data-key="${attr(item.key)}"`)}
            <div class="donut-legend" aria-label="品类图例">
              ${cats.map((item) => `<button type="button" class="legend-btn${item.key === state.selectedCategory ? " active" : ""}" data-action="overview-category" data-key="${attr(item.key)}"><i class="legend-dot" style="background:${CATEGORY_COLORS[item.key]}"></i><span class="legend-name">${esc(item.name)}</span><span class="legend-value">${fmtWan(item.sales)}万</span><span class="legend-share">${item.share.toFixed(2)}%</span></button>`).join("")}
            </div>
          </div>
          <button type="button" class="link-btn" data-action="goto-category">查看品类画像 <span aria-hidden="true">→</span></button>
        </article>
      </div>

      <div class="insight-grid" aria-label="经营洞察">
        <article class="insight-card"><span class="insight-icon amber"><svg viewBox="0 0 24 24"><path d="M4 19V5m0 14h16"/><path d="M8 15v-3m4 3V8m4 7V6"/></svg></span><div class="insight-body"><div class="insight-label">品类集中度</div><div class="insight-title">${esc(cats[0].name)}贡献 ${fmtPct(cats[0].share)} 实付</div><p class="insight-desc">前两大品类合计占 ${fmtPct(top2Share)}；点击环形图可切换观察对象。</p></div></article>
        <article class="insight-card"><span class="insight-icon teal"><svg viewBox="0 0 24 24"><path d="M4 19V5m0 14h16"/><path d="m7 15 4-5 3 3 5-7"/></svg></span><div class="insight-body"><div class="insight-label">日趋势节奏</div><div class="insight-title">${shortDate(peak.period)} 达峰，${shortDate(trough.period)} 触底</div><p class="insight-desc">峰值日实付 ¥${fmtWan(peak.sales)} 万，谷值日 ¥${fmtWan(trough.sales)} 万，30 天日均 ¥${fmtWan(o.sales / dailies.length)} 万。</p></div></article>
        <article class="insight-card"><span class="insight-icon blue"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 3v9l7 4"/></svg></span><div class="insight-body"><div class="insight-label">触点与地域</div><div class="insight-title">${esc(chans[0].dim1)} 与 ${esc(regs[0].dim1)} 领跑</div><p class="insight-desc">${esc(chans[0].dim1)}贡献 ${fmtPct(shareOf(chans[0].sales, o.sales))} 实付；${esc(regs[0].dim1)}区域占 ${fmtPct(shareOf(regs[0].sales, o.sales))}。</p></div></article>
      </div>
    </section>`;
  }

  /* ───────────── trend ───────────── */
  function currentTrendRange(data = state.data) {
    const all = data.rows.daily;
    if (Array.isArray(state.trendRange) && state.trendRange.length === 2) return state.trendRange;
    const days = Math.min(state.trendPreset || 30, all.length);
    return [all[all.length - days].period, all[all.length - 1].period];
  }
  function selectedTrendRows() {
    const [start, end] = currentTrendRange();
    return state.data.rows.daily.filter((row) => row.period >= start && row.period <= end);
  }
  function renderTrend(data) {
    const rows = selectedTrendRows();
    const [start, end] = currentTrendRange();
    const metricKey = state.trendMetric;
    const metric = METRICS[metricKey];
    const totalSales = sumBy(rows, "sales"), totalOrders = sumBy(rows, "orders");
    const totalQty = sumBy(rows, "qty"), totalGross = sumBy(rows, "gross"), totalDiscount = sumBy(rows, "discount");
    const avgSales = totalSales / rows.length;
    const peak = rows.reduce((best, row) => row.sales > best.sales ? row : best);
    const trough = rows.reduce((worst, row) => row.sales < worst.sales ? row : worst);
    const sortedByPeriod = [...rows].sort((a, b) => b.period.localeCompare(a.period));
    const dates = data.rows.daily;
    return `<section class="view" aria-label="销售趋势">
      <div class="filter-strip">
        <div class="filter-block"><span class="filter-caption">观察窗口</span><div class="range-pills" role="group" aria-label="快捷日期范围">
          ${[[7, "近 7 日"], [14, "近 14 日"], [30, "全周期 30 日"]].map(([days, label]) => `<button type="button" class="range-btn${state.trendPreset === days ? " active" : ""}" data-days="${days}">${label}</button>`).join("")}
        </div></div>
        <div class="filter-block"><span class="filter-caption">自定义</span><label class="date-field"><span>起</span><input type="date" id="trendStart" value="${start}" min="${dates[0].period}" max="${dates[dates.length - 1].period}" aria-label="起始日期"></label><span style="color:#9bada7">至</span><label class="date-field"><span>止</span><input type="date" id="trendEnd" value="${end}" min="${dates[0].period}" max="${dates[dates.length - 1].period}" aria-label="结束日期"></label></div>
        <div class="filter-block" style="margin-left:auto"><span class="filter-caption">当前指标</span><div class="segmented" aria-label="趋势指标">
          ${Object.entries(METRICS).map(([key, item]) => `<button type="button" class="seg-btn${key === metricKey ? " active" : ""}" data-metric="${key}" aria-pressed="${key === metricKey}">${item.label}</button>`).join("")}
        </div></div>
      </div>

      <article class="panel trend-panel">
        <div class="panel-head">
          <div><h2 class="panel-title">${metric.label} · 日度变化</h2><p class="panel-sub">${start} 至 ${end} · 共 ${rows.length} 个日分区${["sales", "gross", "discount"].includes(metricKey) ? " · 图表纵轴单位：万元" : ""}</p></div>
          <div class="trend-summary-label">区间端点 <b>${shortDate(peak.period)} / ${shortDate(trough.period)}</b><br>峰值 / 谷值</div>
        </div>
        ${trendChart(rows, metricKey)}
        <div class="chart-note"><span><i class="dot-mark orange"></i>峰值 ${shortDate(peak.period)}：${metricValue(metricKey, peak[metricKey])}</span><span><i class="dot-mark teal"></i>谷值 ${shortDate(trough.period)}：${metricValue(metricKey, trough[metricKey])}</span><span>悬停 / 聚焦圆点，查看该日完整数据</span></div>
      </article>

      <div class="trend-stats">
        <article class="stat-card"><div class="stat-label"><i class="stat-dot"></i>区间实付总额</div><div class="stat-value">¥${fmtWan(totalSales)}<span style="font-size:.57em;margin-left:3px;opacity:.7">万</span></div><div class="stat-sub">区间订单 ${fmtInt(totalOrders)} 笔</div></article>
        <article class="stat-card"><div class="stat-label"><i class="stat-dot"></i>日均实付金额</div><div class="stat-value">¥${fmtWan(avgSales)}<span style="font-size:.57em;margin-left:3px;opacity:.7">万</span></div><div class="stat-sub">实付总额 ÷ ${rows.length} 天</div></article>
        <article class="stat-card"><div class="stat-label"><i class="stat-dot orange"></i>区间客单价</div><div class="stat-value">¥${fmtMoney(totalSales / totalOrders)}</div><div class="stat-sub">实付总额 ÷ 订单总数</div></article>
        <article class="stat-card"><div class="stat-label"><i class="stat-dot orange"></i>销售件数 / 优惠率</div><div class="stat-value">${fmtInt(totalQty)}<span style="font-size:.53em;margin-left:4px;opacity:.7">件</span></div><div class="stat-sub">优惠 ¥${fmtMoney(totalDiscount)} · 优惠率 ${fmtPct(shareOf(totalDiscount, totalGross))}</div></article>
      </div>

      <article class="panel table-panel">
        <div class="table-toolbar"><div><h3 class="panel-title" style="font-size:15px">区间日表</h3></div><span class="table-badge">已按日期倒序 · ${rows.length} / 30 天</span></div>
        <div class="table-scroll">
          <table class="data-table" aria-label="按日期销售统计">
            <thead><tr><th>日期</th><th>订单数</th><th>销售件数</th><th>折前金额（元）</th><th>优惠金额（元）</th><th>实付金额（元）</th><th>客单价（元）</th></tr></thead>
            <tbody>${sortedByPeriod.map((row) => `<tr><td class="date-cell">${row.period}</td><td>${fmtInt(row.orders)}</td><td>${fmtInt(row.qty)}</td><td>${fmtMoney(row.gross)}</td><td>${fmtMoney(row.discount)}</td><td class="strong">${fmtMoney(row.sales)}</td><td>${fmtMoney(row.aov)}</td></tr>`).join("")}</tbody>
          </table>
        </div>
      </article>
    </section>`;
  }

  /* ───────────── category ───────────── */
  function renderCategory(data) {
    const cats = categories(data);
    const selected = activeCategory(data);
    const share = shareOf(selected.sales, data.overall.sales);
    const matrix = data.rows.category_region.filter((row) => row.dim1 === selected.dim1).sort((a, b) => b.sales - a.sales);
    const topRegionSales = matrix[0] ? matrix[0].sales : 1;
    return `<section class="view" aria-label="品类结构">
      <div class="view-intro"><div><h2>六品类的贡献梯队与区域落点</h2><p>左侧按 2026 年 12 月实付金额降序排列；点击品类切换右侧画像，点击区域可进入品类 × 地区矩阵。</p></div><span class="period-chip">实付金额口径 · 30 天汇总</span></div>
      <div class="split-layout">
        <article class="panel bars-panel">
          <div class="panel-head"><div><h3 class="panel-title">品类销售排行</h3><p class="panel-sub">实付金额（万元） · 六品类合计 ${fmtMoney(data.overall.sales)} 元</p></div></div>
          <div class="hbar-list" role="group" aria-label="品类排行">
            ${cats.map((row) => `<button type="button" class="hbar-row${row.dim1 === selected.dim1 ? " active" : ""}" data-action="category" data-key="${attr(row.dim1)}" aria-pressed="${row.dim1 === selected.dim1}"><span class="hbar-label">${esc(row.dim1)}</span><span class="hbar-track"><span class="hbar-fill" style="width:${Math.max(1.3, shareOf(row.sales, cats[0].sales)).toFixed(2)}%;animation-delay:${cats.indexOf(row) * 35}ms"></span></span><span class="hbar-value">${fmtWan(row.sales)} 万</span></button>`).join("")}
          </div>
          <p class="detail-note">读数：排行按实付金额而非订单数；笔形长度以第一名为基准。同一份 ADS 汇总在所有主题间可回加至总体。</p>
        </article>

        <article class="panel detail-panel" aria-live="polite">
          <p class="kicker">品类画像 / CATEGORY FOCUS</p>
          <div class="detail-top"><div><h2 class="detail-name">${esc(selected.dim1)}</h2><div class="detail-value">${moneyHtml(selected.sales)}</div><div class="detail-caption">全周期实付金额 · 占六品类总额</div></div><span class="share-pill${selected.dim1 === cats[0].dim1 ? " amber" : ""}">${share.toFixed(2)}% 贡献</span></div>
          <div class="mini-kpis">
            <div class="mini-kpi"><div class="mini-label">成交订单</div><div class="mini-value">${fmtInt(selected.orders)} 笔</div></div>
            <div class="mini-kpi"><div class="mini-label">销售件数</div><div class="mini-value">${fmtInt(selected.qty)} 件</div></div>
            <div class="mini-kpi"><div class="mini-label">客单价</div><div class="mini-value">¥${fmtMoney(selected.aov)}</div></div>
            <div class="mini-kpi"><div class="mini-label">单均件数</div><div class="mini-value">${(selected.qty / selected.orders).toFixed(2)} 件</div></div>
          </div>
          <div class="subsection-title"><span>七大区实付贡献</span><span>点击查看联动热力矩阵 →</span></div>
          <div class="mini-region-list">
            ${matrix.map((row) => `<button type="button" class="mini-region-btn" data-action="goto-region" data-key="${attr(row.dim2)}" aria-label="查看${attr(selected.dim1)}在${attr(row.dim2)}的区域矩阵"><span class="mini-region-name">${esc(row.dim2)}</span><span class="mini-region-track"><span class="mini-region-fill" style="width:${Math.max(2, shareOf(row.sales, topRegionSales)).toFixed(2)}%"></span></span><span class="mini-region-value">¥${fmtWan(row.sales)} 万 · ${shareOf(row.sales, selected.sales).toFixed(1)}%</span></button>`).join("")}
          </div>
          <p class="detail-note">金额恒等式：折前 ¥${fmtMoney(selected.gross)} − 优惠 ¥${fmtMoney(selected.discount)} = 实付 ¥${fmtMoney(selected.sales)}；优惠率 ${fmtPct(shareOf(selected.discount, selected.gross))}。</p>
        </article>
      </div>
    </section>`;
  }

  /* ───────────── region heat map ───────────── */
  function heatColor(ratio) {
    const t = Math.max(0, Math.min(1, ratio));
    const eased = Math.sqrt(t);
    const lightness = 96 - eased * 52;
    return { background: `hsl(167 43% ${lightness.toFixed(1)}%)`, color: eased >= 0.52 ? "#f4fffb" : "#174f48" };
  }
  function renderRegion(data) {
    const regs = regions(data), cats = categories(data);
    const selected = activeRegion(data), selectedCat = activeCategory(data);
    const matrix = new Map(data.rows.category_region.map((row) => [`${row.dim1}||${row.dim2}`, row]));
    const allCells = data.rows.category_region;
    const min = Math.min(...allCells.map((row) => row.sales));
    const max = Math.max(...allCells.map((row) => row.sales));
    const profileRows = data.rows.category_region.filter((row) => row.dim2 === selected.dim1).sort((a, b) => b.sales - a.sales);
    const rank = regs.findIndex((row) => row.dim1 === selected.dim1) + 1;
    const profileShare = shareOf(selected.sales, data.overall.sales);
    const cellsHtml = cats.map((category) => {
      const labelActive = category.dim1 === selectedCat.dim1;
      return `<button type="button" class="heat-row-label${labelActive ? " active" : ""}" data-action="heat-category" data-key="${attr(category.dim1)}" aria-pressed="${labelActive}">${esc(category.dim1)}</button>` + regs.map((region) => {
        const row = matrix.get(`${category.dim1}||${region.dim1}`);
        const color = heatColor((row.sales - min) / (max - min || 1));
        const active = labelActive && region.dim1 === selected.dim1;
        const tip = `<div class="tip-title">${esc(category.dim1)} × ${esc(region.dim1)}</div><div class="tip-row hot"><span>实付金额</span><b>¥${fmtMoney(row.sales)}</b></div><div class="tip-row"><span>订单 / 件数</span><b>${fmtInt(row.orders)} 笔 / ${fmtInt(row.qty)} 件</b></div><div class="tip-row"><span>客单价 / 优惠率</span><b>¥${fmtMoney(row.aov)} / ${fmtPct(shareOf(row.discount, row.gross))}</b></div>`;
        return `<button type="button" class="heat-cell${active ? " active" : ""}" style="background:${color.background};color:${color.color}" data-action="heat-cell" data-cat="${attr(category.dim1)}" data-region="${attr(region.dim1)}" aria-label="${attr(category.dim1)}在${attr(region.dim1)}实付${fmtWan(row.sales)}万元，占比${shareOf(row.sales, category.sales).toFixed(1)}%" aria-pressed="${active}" data-tip="${rememberTooltip(tip)}">${fmtWan(row.sales, 1)}</button>`;
      }).join("");
    }).join("");
    return `<section class="view" aria-label="区域矩阵">
      <div class="view-intro"><div><h2>品类 × 地区：一张图定位增长落点</h2><p>42 个交叉单元全部来自 ADS 明细汇总；点击色块同时锁定品类与地区，观察右侧画像与下方结构贡献。</p></div>
        <div class="pill-row" role="group" aria-label="选择地区">
          ${regs.map((row) => `<button type="button" class="pill-btn${row.dim1 === selected.dim1 ? " active" : ""}" data-action="region" data-key="${attr(row.dim1)}" aria-pressed="${row.dim1 === selected.dim1}">${esc(row.dim1)}</button>`).join("")}
        </div>
      </div>
      <div class="region-grid">
        <article class="panel heatmap-panel">
          <div class="panel-head"><div><h3 class="panel-title">品类 × 地区实付热力图</h3><p class="panel-sub">单元格数值：实付金额（万元） · 颜色按全表销售强度归一化</p></div><span class="table-badge">${fmtInt(allCells.length)} 个交叉单元</span></div>
          <div class="heat-grid-wrap"><div class="heat-grid" style="grid-template-columns:88px repeat(7,minmax(82px,1fr))">
            <span class="heat-corner">品类＼地区</span>
            ${regs.map((row) => `<button type="button" class="heat-col-title${row.dim1 === selected.dim1 ? " active" : ""}" data-action="region" data-key="${attr(row.dim1)}" aria-pressed="${row.dim1 === selected.dim1}">${esc(row.dim1)}</button>`).join("")}
            ${cellsHtml}
          </div></div>
          <div class="heat-legend"><span>低</span><i class="heat-gradient" aria-hidden="true"></i><span>高</span><span style="margin-left:auto">深色高值 · 浅色低值 · 橙色描边为当前焦点</span></div>
          <p class="heat-footnote">读法：每行六个单元可回加为该品类全国实付，每列七个单元可回加为该地区实付；两条边际均与对应维度表逐项相等。</p>
        </article>

        <aside class="panel region-profile" aria-live="polite">
          <div class="profile-kicker">● 区域画像 / REGION PROFILE</div>
          <div class="profile-title">${esc(selected.dim1)}<span class="profile-rank">实付规模 第 ${rank} 位</span></div>
          <div class="profile-value">${moneyHtml(selected.sales)}</div>
          <div class="profile-sub">七大区实付合计 · 占全国大盘 ${profileShare.toFixed(2)}%</div>
          <div class="mini-kpis">
            <div class="mini-kpi"><div class="mini-label">成交订单</div><div class="mini-value">${fmtInt(selected.orders)} 笔</div></div>
            <div class="mini-kpi"><div class="mini-label">销售件数</div><div class="mini-value">${fmtInt(selected.qty)} 件</div></div>
            <div class="mini-kpi"><div class="mini-label">客单价</div><div class="mini-value">¥${fmtMoney(selected.aov)}</div></div>
            <div class="mini-kpi"><div class="mini-label">优惠率</div><div class="mini-value">${fmtPct(shareOf(selected.discount, selected.gross))}</div></div>
          </div>
          <div class="subsection-title"><span>${esc(selectedCat.dim1)}在该地区的品类贡献</span><span>全国矩阵联动</span></div>
          <div class="cat-contrib-list">
            ${profileRows.map((row) => `<button type="button" class="cat-contrib-row${row.dim1 === selectedCat.dim1 ? " active" : ""}" data-action="region-category" data-key="${attr(row.dim1)}" aria-pressed="${row.dim1 === selectedCat.dim1}"><span class="cat-contrib-name">${esc(row.dim1)}</span><span class="cat-contrib-track"><span class="cat-contrib-fill" style="width:${Math.max(1.5, shareOf(row.sales, profileRows[0].sales)).toFixed(2)}%"></span></span><span class="cat-contrib-value">¥${fmtWan(row.sales)} 万</span></button>`).join("")}
          </div>
          <div class="profile-actions"><span class="profile-hint">当前焦点：${esc(selectedCat.dim1)} × ${esc(selected.dim1)}</span><button type="button" class="link-btn" style="margin-top:0" data-action="from-region-category">查看该品类全国画像 →</button></div>
        </aside>
      </div>
    </section>`;
  }
  function activeCatMatrix(data, category) {
    return data.rows.category_region.filter((row) => row.dim1 === category).sort((a, b) => b.sales - a.sales);
  }

  /* ───────────── channel & payment ───────────── */
  const MIX_ICONS = {
    channel: '<svg viewBox="0 0 24 24"><circle cx="12" cy="5" r="2.4"/><circle cx="5" cy="19" r="2.4"/><circle cx="19" cy="19" r="2.4"/><path d="M12 7.4v4m0 0L6.6 16.9m5.4-5.5 5.4 5.5"/></svg>',
    payment: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M3 10h18M7 15h4"/></svg>',
  };
  function mixItems(kind, data) {
    const totalSales = data.overall.sales;
    return mixRows(kind, data).map((row, index) => ({
      key: row.dim1, name: row.dim1, sales: row.sales, orders: row.orders, qty: row.qty,
      share: shareOf(row.sales, totalSales), color: MIX_META[kind].colors[index],
    }));
  }
  function renderMix(data) {
    const blocks = ["channel", "payment"].map((kind) => {
      const meta = MIX_META[kind];
      const items = mixItems(kind, data);
      const selected = activeMixRow(kind, data);
      const selectedShare = shareOf(selected.sales, data.overall.sales);
      const offerRate = shareOf(selected.discount, selected.gross);
      const colorFor = (item) => item.color;
      const actionAttrs = (item) => `data-action="mix" data-kind="${kind}" data-key="${attr(item.key)}"`;
      return `<article class="panel mix-panel">
        <div class="mix-head"><span class="mix-badge ${meta.tone}">${MIX_ICONS[meta.icon]}</span><div><h3 class="panel-title">${meta.title}</h3><p class="panel-sub">${meta.sub} · 点击环形图或右侧图例聚焦</p></div></div>
        <div class="mix-body">
          ${donutHtml(items, colorFor, selected.dim1, data.overall.sales, actionAttrs)}
          <div class="donut-legend" aria-label="${meta.label}图例">
            ${items.map((item) => `<button type="button" class="legend-btn${item.key === selected.dim1 ? " active" : ""}" data-action="mix" data-kind="${kind}" data-key="${attr(item.key)}"><i class="legend-dot" style="background:${item.color}"></i><span class="legend-name">${esc(item.name)}</span><span class="legend-value">${fmtWan(item.sales)}万</span><span class="legend-share">${item.share.toFixed(2)}%</span></button>`).join("")}
          </div>
        </div>
        <div class="mix-detail" aria-live="polite">
          <div class="mini-kpi"><div class="mini-label">${esc(selected.dim1)} · 实付</div><div class="mini-value">¥${fmtWan(selected.sales)}万</div></div>
          <div class="mini-kpi"><div class="mini-label">贡献占比</div><div class="mini-value">${selectedShare.toFixed(2)}%</div></div>
          <div class="mini-kpi"><div class="mini-label">订单 / 件数</div><div class="mini-value">${fmtInt(selected.orders)} 笔 / ${fmtInt(selected.qty)} 件</div></div>
          <div class="mini-kpi"><div class="mini-label">客单价 / 优惠率</div><div class="mini-value">¥${fmtMoney(selected.aov)} / ${offerRate.toFixed(2)}%</div></div>
        </div>
        <div class="mix-foot"><span class="pulse-dot" style="width:6px;height:6px"></span><span>当前聚焦 <b>${esc(selected.dim1)}</b> · 区间实付 <b>¥${fmtMoney(selected.sales)}</b> · 折前减优惠可回算</span></div>
      </article>`;
    }).join("");
    const channels = mixItems("channel", data), payments = mixItems("payment", data);
    const maxAovChannel = [...data.rows.channel].sort((a, b) => b.aov - a.aov)[0];
    const maxOrderSharePayment = payments[0];
    return `<section class="view" aria-label="渠道与支付">
      <div class="view-intro"><div><h2>从触点结构到付款偏好</h2><p>渠道与支付各有 4 个互斥维度值，分别汇总均等于总体 60,000 笔、实付 ¥114,743,848.17；两维度不是同一笔订单的联合分布。</p></div><span class="period-chip">实付金额份额口径 · 2026-12</span></div>
      <div class="mix-grid">${blocks}</div>
      <div class="mix-compare-note"><b>结构解读：</b>渠道侧，${esc(channels[0].name)}以 ${channels[0].share.toFixed(2)}% 贡献居首，${esc(maxAovChannel.dim1)}客单价最高（¥${fmtMoney(maxAovChannel.aov)}）；支付侧，${esc(maxOrderSharePayment.name)}贡献 ${fmtPct(maxOrderSharePayment.share)} 实付，四大支付方式合计等于大盘。<br><b>口径提示：</b>此页可比较各触点规模、订单与客单价，不把“渠道 × 支付”相加成总体，避免重复计数；该联合关系不在当前 ADS 七主题内。</div>
    </section>`;
  }

  /* ───────────── records ───────────── */
  function filteredRecords() {
    const spec = state.records;
    const needle = spec.search.trim().toLowerCase();
    const filtered = state.data.rows ? THEME_ORDER.flatMap((key) => state.data.rows[key]).filter((row) => {
      if (spec.theme !== "all" && row.metric_type !== spec.theme) return false;
      if (!needle) return true;
      return [THEME_LABEL[row.metric_type], row.metric_type, row.dim1, row.dim2, shortDate(row.period), row.period,
        fmtMoney(row.gross), fmtMoney(row.sales), String(row.orders), String(row.qty)].some((value) => String(value).toLowerCase().includes(needle));
    }) : [];
    const direction = spec.sortDir === "asc" ? 1 : -1;
    return filtered.sort((a, b) => {
      let compare;
      if (NUMERIC_FIELDS.has(spec.sortKey)) compare = a[spec.sortKey] - b[spec.sortKey];
      else if (spec.sortKey === "theme") compare = THEME_ORDER.indexOf(a.metric_type) - THEME_ORDER.indexOf(b.metric_type);
      else compare = String(a[spec.sortKey]).localeCompare(String(b[spec.sortKey]), "zh-CN", { numeric: true });
      if (compare !== 0) return compare * direction;
      return (THEME_ORDER.indexOf(a.metric_type) - THEME_ORDER.indexOf(b.metric_type)) || a.dim1.localeCompare(b.dim1, "zh-CN") || a.dim2.localeCompare(b.dim2, "zh-CN") || a.period.localeCompare(b.period);
    });
  }
  function recordRowHtml(row) {
    const dim1 = row.dim1 === "ALL" ? "全量" : row.dim1;
    const dim2 = row.dim2 === "ALL" ? "全量" : row.dim2;
    return `<tr><td><span class="theme-badge theme-${attr(row.metric_type)}">${esc(THEME_LABEL[row.metric_type])}</span></td><td class="cell-dim">${esc(dim1)}</td><td class="cell-dim">${esc(dim2)}</td><td class="cell-period">${row.period === "ALL" ? "全周期" : row.period}</td><td>${fmtInt(row.orders)}</td><td>${fmtInt(row.qty)}</td><td>${fmtMoney(row.gross)}</td><td>${fmtMoney(row.discount)}</td><td class="strong">${fmtMoney(row.sales)}</td><td>${fmtMoney(row.aov)}</td></tr>`;
  }
  const RECORD_COLUMNS = [
    ["theme", "主题"], ["dim1", "维度一"], ["dim2", "维度二"], ["period", "统计期间"],
    ["orders", "订单数"], ["qty", "销售件数"], ["gross", "折前金额（元）"], ["discount", "优惠金额（元）"],
    ["sales", "实付金额（元）"], ["aov", "客单价（元）"],
  ];
  function renderRecords(data) {
    return `<section class="view" aria-label="明细探索">
      <div class="view-intro"><div><h2>ADS 明细探索：94 行都可查、可筛选、可导出</h2><p>覆盖总体、30 天、六品类、七地区、四渠道、四支付与 42 个品类 × 地区交叉单元；表格读取真实导出，搜索和排序仅在浏览器内进行。</p></div></div>
      <article class="panel records-panel">
        <div class="table-controls">
          <div class="control-group"><label class="control-caption" for="recordTheme">主题</label><select class="select-input" id="recordTheme">
            <option value="all">全部主题（94 行）</option>
            ${data.meta.themes.map((theme) => `<option value="${theme.key}"${state.records.theme === theme.key ? " selected" : ""}>${esc(theme.label)}（${theme.count} 行）</option>`).join("")}
          </select></div>
          <div class="control-group"><div class="search-box"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 4.4 4.4"/></svg><input class="text-input" id="recordSearch" type="search" placeholder="搜索品类、地区、金额…" value="${attr(state.records.search)}" aria-label="搜索明细" autocomplete="off"></div>
            <button type="button" class="btn" data-action="reset-records" title="清空主题与搜索条件">重置</button>
            <button type="button" class="btn btn-primary" data-action="export-records" title="导出当前筛选与排序后的全部行"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m0 0-4-4m4 4 4-4M4 17v3h16v-3"/></svg>导出当前明细 CSV</button>
          </div>
        </div>
        <div class="records-info" id="recordsInfo" aria-live="polite"></div>
        <div class="table-scroll">
          <table class="data-table records-table" aria-label="ADS 全部主题明细">
            <thead><tr>${RECORD_COLUMNS.map(([key, label]) => {
              const active = state.records.sortKey === key;
              const arrow = active ? (state.records.sortDir === "asc" ? "↑" : "↓") : "↕";
              return `<th><button type="button" class="sort-btn${active ? " active" : ""}" data-sort="${key}" title="点击按${label}排序" aria-label="按${label}排序">${label}<span class="sort-arrow" aria-hidden="true">${arrow}</span></button></th>`;
            }).join("")}</tr></thead>
            <tbody id="recordsBody"></tbody>
          </table>
        </div>
      </article>
    </section>`;
  }
  function updateRecordsResults() {
    const rows = filteredRecords();
    const total = state.data.meta.total_rows;
    const body = $("#recordsBody"), info = $("#recordsInfo");
    if (!body || !info) return;
    body.innerHTML = rows.length ? rows.map(recordRowHtml).join("") : `<tr><td colspan="10" class="empty-row">没有同时满足当前主题与搜索词的明细；可点击“重置”恢复全部 94 行。</td></tr>`;
    info.innerHTML = `显示 <b>${rows.length}</b> / ${total} 行${state.records.theme === "all" ? " · 全部 7 个主题" : ` · 主题：${esc(THEME_LABEL[state.records.theme])}`}${state.records.search.trim() ? ` · 搜索“${esc(state.records.search.trim())}”` : ""} <span style="margin-left:auto;color:#93a59f">数值列右对齐，金额单位：元</span>`;
    $$("[data-sort]", root).forEach((button) => {
      const active = button.dataset.sort === state.records.sortKey;
      button.classList.toggle("active", active);
      const arrow = $(".sort-arrow", button);
      if (arrow) arrow.textContent = active ? (state.records.sortDir === "asc" ? "↑" : "↓") : "↕";
    });
  }
  function exportRecordsCsv() {
    const rows = filteredRecords();
    const labels = RECORD_COLUMNS.map(([, label]) => label.replace("（元）", "(元)"));
    const quote = (value) => `"${String(value).replace(/"/g, '""')}"`;
    const lines = [labels.map(quote).join(",")];
    rows.forEach((row) => {
      lines.push(RECORD_COLUMNS.map(([key]) => {
        if (key === "theme") return quote(THEME_LABEL[row.metric_type]);
        if (key === "period") return quote(row.period === "ALL" ? "全周期" : row.period);
        if (!NUMERIC_FIELDS.has(key)) return quote(row[key] === "ALL" ? "全量" : row[key]);
        return quote(AMOUNT_FIELDS.has(key) ? Number(row[key]).toFixed(2) : row[key]);
      }).join(","));
    });
    const blob = new Blob([`\uFEFF${lines.join("\r\n")}\r\n`], { type: "text/csv;charset=utf-8" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `ADS明细_${rows.length}行.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    toast(`已导出当前 ${rows.length} 行明细（UTF-8 CSV）`);
  }

  /* ───────────── render & chrome ───────────── */
  const RENDERERS = { overview: renderOverview, trend: renderTrend, category: renderCategory, region: renderRegion, mix: renderMix, records: renderRecords };

  function updateChrome() {
    const data = state.data, meta = data.meta, rec = meta.reconciliation;
    const view = VIEWS[state.view];
    $("#pageTitle").textContent = view.title;
    $("#periodChip").textContent = `${meta.period.start} 至 ${meta.period.end} · ${meta.period.days} 天`;
    $("#sideRows").textContent = fmtInt(meta.total_rows);
    $("#reconBadgeText").textContent = rec.passed ? `ADS 对账 ${rec.checks_passed}/${rec.checks_total} 通过` : `口径校验 ${rec.checks_passed}/${rec.checks_total}`;
    $("#reconBadge").style.borderColor = rec.passed ? "" : "#efb6a5";
    $("#footSource").textContent = `数据来源：${meta.source}`;
    $("#lastUpdated").textContent = `源快照 ${meta.revision} · 读取于 ${clockTime(meta.generated_at)}`;
    $("#reconLead").innerHTML = `本次读取 <b>${meta.source_files.length}</b> 个导出文件、<b>${meta.total_rows}</b> 行，由 Python <b>Decimal</b> 定点复算 <b>${rec.checks_passed}/${rec.checks_total}</b> 项校验。当前快照摘要 <b>${esc(meta.revision)}</b>，周期 ${meta.period.start} 至 ${meta.period.end}。`;
    $("#reconChecks").innerHTML = rec.checks.map((check) => `<div class="check-item"><span class="check-mark${check.passed ? "" : " bad"}">${check.passed ? "✓" : "!"}</span><div><div class="check-name">${esc(check.name)}</div><div class="check-detail">${esc(check.detail)}</div></div></div>`).join("");
    $$(".nav-item").forEach((button) => {
      const active = button.dataset.view === state.view;
      button.classList.toggle("active", active);
      if (active) button.setAttribute("aria-current", "page"); else button.removeAttribute("aria-current");
    });
    document.title = `${view.title} · 数仓透镜`;
    window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}#${state.view}`);
  }
  function render() {
    if (!state.data) return;
    const renderer = RENDERERS[state.view] || renderOverview;
    root.innerHTML = renderer(state.data);
    root.hidden = false;
    updateChrome();
    if (state.view === "records") updateRecordsResults();
    window.scrollTo({ top: 0, behavior: "instant" });
  }
  function setView(view, options = {}) {
    if (!VIEWS[view]) return;
    state.view = view;
    if (view === "overview" && !options.keepCategory) state.selectedCategory = null;
    if (view === "category" && !state.selectedCategory) state.selectedCategory = categories()[0].dim1;
    if (view === "region" && !state.selectedCategory) state.selectedCategory = categories()[0].dim1;
    if (view === "mix") {
      for (const kind of ["channel", "payment"]) {
        if (!state.mix[kind]) state.mix[kind] = mixRows(kind)[0].dim1;
      }
    }
    render();
    if (options.scroll !== false) window.scrollTo({ top: 0, behavior: "instant" });
  }

  async function loadData(announce = false) {
    const serial = ++requestSerial;
    const refresh = $("#refreshBtn");
    refresh.classList.add("spinning");
    refresh.disabled = true;
    try {
      const response = await fetch("/api/dashboard", { cache: "no-store" });
      let payload;
      try { payload = await response.json(); } catch (_) { throw new Error(`服务返回了无法解析的内容（HTTP ${response.status}）`); }
      if (!response.ok) throw new Error(payload.message || payload.error || `HTTP ${response.status}`);
      if (serial !== requestSerial) return;
      const firstLoad = !state.data;
      state.data = payload;
      for (const kind of ["channel", "payment"]) {
        if (!state.mix[kind]) state.mix[kind] = mixRows(kind, payload)[0].dim1;
      }
      $("#loading").hidden = true;
      $("#errorPanel").hidden = true;
      render();
      if (!firstLoad) toast(announce ? "已重新读取 ADS 导出，复算口径通过" : "数据已刷新");
    } catch (error) {
      if (serial !== requestSerial) return;
      if (state.data) {
        toast(`刷新失败，保留上次快照：${error.message}`);
      } else {
        $("#loading").hidden = true;
        $("#errorPanel").hidden = false;
        $("#viewRoot").hidden = true;
        $("#errorText").textContent = `原因：${error.message}。请确认已在 PyCharm 启动“答辩06｜交互式数据驾驶舱”，或检查 output/export 下的 ADS 导出是否完整。`;
      }
    } finally {
      if (serial === requestSerial) {
        refresh.classList.remove("spinning");
        refresh.disabled = false;
      }
    }
  }

  /* ───────────── events ───────────── */
  root.addEventListener("click", (event) => {
    const metricButton = event.target.closest("[data-metric]");
    if (metricButton) {
      if (!METRICS[metricButton.dataset.metric]) return;
      state.trendMetric = metricButton.dataset.metric;
      render();
      return;
    }
    const presetButton = event.target.closest("[data-days]");
    if (presetButton) {
      state.trendPreset = Number(presetButton.dataset.days) || 30;
      state.trendRange = null;
      render();
      return;
    }
    const sortButton = event.target.closest("[data-sort]");
    if (sortButton) {
      const key = sortButton.dataset.sort;
      if (state.records.sortKey === key) state.records.sortDir = state.records.sortDir === "desc" ? "asc" : "desc";
      else { state.records.sortKey = key; state.records.sortDir = NUMERIC_FIELDS.has(key) ? "desc" : "asc"; }
      updateRecordsResults();
      return;
    }
    const actionNode = event.target.closest("[data-action]");
    if (!actionNode) return;
    const action = actionNode.dataset.action;
    const key = actionNode.dataset.key;
    if (action === "overview-category") {
      state.selectedCategory = state.selectedCategory === key ? null : key;
      render();
    } else if (action === "goto-category") {
      if (!state.selectedCategory) state.selectedCategory = categories()[0].dim1;
      setView("category", { keepCategory: true });
    } else if (action === "category") {
      state.selectedCategory = key;
      render();
    } else if (action === "goto-region") {
      state.selectedRegion = key;
      if (!state.selectedCategory) state.selectedCategory = categories()[0].dim1;
      setView("region", { keepCategory: true });
    } else if (action === "region") {
      state.selectedRegion = key;
      render();
    } else if (action === "heat-category" || action === "region-category") {
      state.selectedCategory = key;
      render();
    } else if (action === "heat-cell") {
      state.selectedCategory = actionNode.dataset.cat;
      state.selectedRegion = actionNode.dataset.region;
      render();
    } else if (action === "from-region-category") {
      setView("category", { keepCategory: true });
    } else if (action === "mix") {
      const kind = actionNode.dataset.kind;
      if (state.mix[kind]) { state.mix[kind] = key; render(); }
    } else if (action === "reset-records") {
      state.records = { theme: "all", search: "", sortKey: "sales", sortDir: "desc" };
      render();
      toast("已恢复全部主题、默认按实付金额降序");
    } else if (action === "export-records") {
      exportRecordsCsv();
    }
  });
  root.addEventListener("input", (event) => {
    if (event.target.id === "recordSearch") {
      state.records.search = event.target.value;
      updateRecordsResults();
    }
  });
  root.addEventListener("change", (event) => {
    if (event.target.id === "recordTheme") {
      state.records.theme = event.target.value;
      updateRecordsResults();
    } else if (event.target.id === "trendStart" || event.target.id === "trendEnd") {
      const all = state.data.rows.daily;
      const first = all[0].period, last = all[all.length - 1].period;
      let start = $("#trendStart").value || first;
      let end = $("#trendEnd").value || last;
      if (start > end) {
        if (event.target.id === "trendStart") end = start; else start = end;
      }
      state.trendRange = [start, end];
      state.trendPreset = null;
      render();
    }
  });
  $$(".nav-item").forEach((button) => button.addEventListener("click", () => setView(button.dataset.view)));
  $("#refreshBtn").addEventListener("click", () => loadData(true));
  $("#retryBtn").addEventListener("click", () => { $("#errorPanel").hidden = true; $("#loading").hidden = false; loadData(); });
  $("#fullBtn").addEventListener("click", async () => {
    try {
      if (!document.fullscreenElement) { await document.documentElement.requestFullscreen(); toast("已进入全屏演示，按 Esc 退出"); }
      else await document.exitFullscreen();
    } catch (_) { toast("当前浏览器未允许全屏，可按 F11"); }
  });
  $("#reconBadge").addEventListener("click", () => {
    if (!state.data) return;
    const dialog = $("#reconDialog");
    if (typeof dialog.showModal === "function") dialog.showModal(); else dialog.setAttribute("open", "");
  });
  for (const id of ["#closeRecon", "#closeReconBottom"]) $(id).addEventListener("click", () => $("#reconDialog").close());
  $("#reconDialog").addEventListener("click", (event) => {
    if (event.target !== event.currentTarget) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const inside = event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom;
    if (!inside) event.currentTarget.close();
  });

  document.addEventListener("pointermove", (event) => {
    const target = event.target.closest ? event.target.closest("[data-tip]") : null;
    if (!target) { tooltip.classList.remove("show"); return; }
    tooltip.innerHTML = target.dataset.tip;
    tooltip.classList.add("show");
    const gap = 15, rect = tooltip.getBoundingClientRect();
    let left = event.clientX + gap, top = event.clientY + gap;
    if (left + rect.width > window.innerWidth - 8) left = event.clientX - rect.width - gap;
    if (top + rect.height > window.innerHeight - 8) top = event.clientY - rect.height - gap;
    tooltip.style.transform = `translate(${Math.max(8, left)}px, ${Math.max(8, top)}px)`;
  }, { passive: true });
  document.addEventListener("pointerleave", () => tooltip.classList.remove("show"));
  document.addEventListener("scroll", () => tooltip.classList.remove("show"), true);
  document.addEventListener("focusin", (event) => {
    const target = event.target.closest ? event.target.closest("[data-tip]") : null;
    if (!target) return;
    tooltip.innerHTML = target.dataset.tip;
    tooltip.classList.add("show");
    const rect = target.getBoundingClientRect();
    tooltip.style.transform = `translate(${Math.min(window.innerWidth - 290, Math.max(8, rect.left))}px, ${Math.max(8, rect.top - 125)}px)`;
  });
  document.addEventListener("focusout", () => tooltip.classList.remove("show"));
  document.addEventListener("keydown", (event) => { if (event.key === "Escape") tooltip.classList.remove("show"); });

  /* ───────────── boot ───────────── */
  const requestedView = (new URLSearchParams(window.location.search).get("view") || window.location.hash.replace(/^#/, "")).toLowerCase();
  if (VIEWS[requestedView]) state.view = requestedView;
  loadData(false);
}());
