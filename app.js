const $ = id => document.getElementById(id);
const esc = x => String(x ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[c]));
const uid = () => {
    const c = globalThis.crypto;
    if (typeof c?.randomUUID === "function")
        return c.randomUUID();
    const b = new Uint8Array(16);
    if (typeof c?.getRandomValues === "function")
        c.getRandomValues(b);
    else
        for (let i = 0; i < b.length; i++)
            b[i] = Math.floor(Math.random() * 256);
    b[6] = (b[6] & 15) | 64;
    b[8] = (b[8] & 63) | 128;
    const h = Array.from(b, x => x.toString(16).padStart(2, "0")).join("");
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};
const cents = n => Math.sign(n) * Math.round((Math.abs(n) + Number.EPSILON * Math.max(1, Math.abs(n))) * 100);
const roundMoney = n => cents(n) / 100;
const sumMoney = values => values.reduce((s, n) => s + cents(Number(n)), 0) / 100;
const money = n => Number(n).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const num = n => Number(n).toLocaleString('en-US', { maximumFractionDigits: 6 });
const local = () => {
    let d = new Date();
    return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};
const dateKey = d => {
    let x = new Date(d);
    if (!Number.isFinite(+x))
        return '';
    return new Date(x - x.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};
let data;
let current = 'Dashboard';
let busy = false;
let ready = false;
let month = new Date();
let selectedDay = '';
let filters = {
    status: 'All statuses', side: 'Both sides', symbol: ''
};
const fresh = () => ({
    trades: [], notes: [], settings: {
        accounts: [], cashflows: [], accountTypes: {}
    }, preferences: { theme: 'dark' }
});
function error(e) {
    alert(e.message || e);
}
const storageKey = 'equantdb-community-journal-v1';
async function change(fn) {
    if (busy || !ready)
        return false;
    busy = true;
    try {
        const next = structuredClone(data);
        fn(next);
        await saveLocal(next);
        data = next;
        page(current);
        return true;
    }
    catch (e) {
        error(e);
        return false;
    }
    finally {
        busy = false;
    }
}
const currencies = new Set('USD EUR GBP JPY CHF CAD AUD NZD SGD HKD NOK SEK ZAR MXN CNH CNY TRY PLN DKK CZK HUF INR BRL KRW THB ILS AED SAR'.split(' '));
const tickerOf = s => String(s).trim().toUpperCase().split(':').pop().split('.')[0].replace(/[/_-]/g, '');
function fxPair(symbol) { const x = tickerOf(symbol); return x.length === 6 && currencies.has(x.slice(0, 3)) && currencies.has(x.slice(3)) ? [x.slice(0, 3), x.slice(3)] : null; }
// Indicative USD rates, used only when no execution-date rate is available.
const indicativeUSD = { EUR: 1.08, GBP: 1.28, JPY: 1 / 150, CHF: 1.12, CAD: 0.73, AUD: 0.66, NZD: 0.60, SGD: 0.74, HKD: 1 / 7.8, NOK: 0.094, SEK: 0.095, ZAR: 0.055, MXN: 0.055, CNH: 0.138, CNY: 0.138, TRY: 0.03, PLN: 0.25, DKK: 0.145, CZK: 0.043, HUF: 0.0027, INR: 0.012, BRL: 0.18, KRW: 0.00073, THB: 0.029, ILS: 0.27, AED: 1 / 3.6725, SAR: 1 / 3.75 };
function quoteCurrency(symbol) { const x = tickerOf(symbol); return fxPair(x)?.[1] || (/^(XAU|XAG|BTC|ETH|SOL|XRP|LTC)/.test(x) && currencies.has(x.slice(-3)) ? x.slice(-3) : /^(GER40|DE40|DAX|EU50|FRA40|FESX)/.test(x) ? 'EUR' : /^(UK100|FTSE)/.test(x) ? 'GBP' : /^(JP225|JPN225)/.test(x) ? 'JPY' : 'USD'); }
function usdRate(t, f) {
    const q = quoteCurrency(t.symbol);
    if (q === 'USD')
        return 1;
    if (fxPair(t.symbol)?.[0] === 'USD')
        return 1 / f.price;
    return Number(f.usdRate) > 0 && f.rateCurrency === q && f.rateDay === f.at.slice(0, 10) ? f.usdRate : indicativeUSD[q] || 1;
}
const rateRequests = new Map();
async function prepareRates(t) {
    const q = quoteCurrency(t.symbol);
    if (q === 'USD' || fxPair(t.symbol)?.[0] === 'USD')
        return;
    await Promise.all(t.fills.slice(1).map(async (f) => {
        const day = f.at.slice(0, 10);
        if (f.rateCurrency === q && f.rateDay === day && f.usdRate > 0)
            return;
        const key = day + q;
        if (!rateRequests.has(key))
            rateRequests.set(key, (async () => {
                try {
                    const r = await fetch(`https://api.frankfurter.dev/v1/${day}?base=${q}&symbols=USD`, { signal: AbortSignal.timeout(2500) });
                    if (!r.ok)
                        return null;
                    const j = await r.json();
                    return Number(j.rates?.USD) || null;
                }
                catch {
                    return null;
                }
            })());
        const rate = await rateRequests.get(key);
        if (rate) {
            f.usdRate = rate;
            f.rateCurrency = q;
            f.rateDay = day;
        }
        else
            rateRequests.delete(key);
    }));
}
function calc(t) {
    const q = t.fills[0].qty;
    const entry = t.fills[0].price;
    const ex = t.fills.slice(1);
    const out = ex.reduce((s, f) => s + f.qty, 0);
    const exit = out ? ex.reduce((s, f) => s + f.qty * f.price, 0) / out : null;
    const fees = t.fills.reduce((s, f) => s + Number(f.fee || 0), 0);
    const charges = Number(t.additionalCharges || 0);
    const gross = ex.reduce((s, f) => s + (f.price - entry) * f.qty * t.multiplier * (t.side === 'Buy' ? 1 : -1) * usdRate(t, f), 0);
    const open = q - out > Math.max(1e-12, q * 1e-10);
    const estimated = !(!open && t.pnlOverride != null && Number.isFinite(Number(t.pnlOverride))) && ex.some(f => quoteCurrency(t.symbol) !== 'USD' && fxPair(t.symbol)?.[0] !== 'USD' && !(Number(f.usdRate) > 0 && f.rateCurrency === quoteCurrency(t.symbol) && f.rateDay === f.at.slice(0, 10)));
    const override = !open && t.pnlOverride != null && Number.isFinite(Number(t.pnlOverride));
    const pnl = (override ? Number(t.pnlOverride) : gross - fees) - charges;
    return { q, entry, out, exit, gross, fees, estimated, pnl: roundMoney(pnl), open, remaining: Math.max(0, q - out), closed: open ? undefined : ex.at(-1)?.at };
}
function pnlFields(t = {}) { return field('Additional Charges (USD)', 'additionalCharges', 'number', t.additionalCharges ?? 0, 'min="0" step="any"') + `<details class="pnl-options"><summary>Manual P&L override (optional)</summary>${field('P&L before additional charges (USD)', 'pnlOverride', 'number', t.pnlOverride ?? '', 'step="any" placeholder="Automatic"')}<small>Leave blank for automatic calculation. Enter broker net P&L before additional charges.</small></details>`; }
function ratingField(t) { return `<fieldset class="rating-field"><legend>Trade rating</legend><div class="rating-stars">${[1, 2, 3, 4, 5].map(n => `<button type="button" aria-label="${n} stars" aria-pressed="${n === t.rating}" class="${n <= (t.rating || 0) ? 'rated' : ''}" onclick="setRating(${n})">★</button>`).join('')}<button type="button" class="rating-clear" onclick="setRating(0)">Clear</button></div><input type="hidden" name="rating" value="${Number(t.rating) || 0}"></fieldset>`; }
function setRating(n) { const el = $('modal').querySelector('[name=rating]'); el.value = n; $('modal').querySelectorAll('.rating-stars button:not(.rating-clear)').forEach((b, i) => { b.classList.toggle('rated', i < n); b.setAttribute('aria-pressed', String(i + 1 === n)); }); }
function accentColour(value) {
    return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : '#4da3ff';
}
function applyAppearance() {
    const theme = data.preferences.theme === 'light' ? 'light' : 'dark';
    document.body.classList.toggle('light', theme === 'light');
    document.documentElement.style.colorScheme = theme;
    document.documentElement.dataset.startTheme = theme;
    try {
        localStorage.setItem('equantdb-theme', theme);
    }
    catch { }
    document.body.style.setProperty('--accent', accentColour(data.preferences.accent));
}
function page(p) {
    const samePage = current === p;
    const scroll = samePage ? window.scrollY : 0;
    const tableScroll = samePage ? document.querySelector('.trade-table')?.scrollLeft || 0 : 0;
    current = p;
    if (ready) {
        try {
            sessionStorage.setItem('equantdb-community-page', p);
        }
        catch { }
    }
    document.querySelectorAll('nav button[data-page]').forEach(b => b.classList.toggle('active', b.dataset.page === p));
    if (!ready)
        return;
    applyAppearance();
    renderHeader();
    let m = $('main');
    if (p === 'Dashboard')
        dashboard(m);
    if (p === 'Trades')
        trades(m);
    if (p === 'Performance')
        performance(m);
    const table = m.querySelector('.trade-table');
    if (table)
        table.scrollLeft = tableScroll;
    window.scrollTo(0, scroll);
}
function chart(values, trades, kind) {
    const v = [0, ...values];
    let lo = 0;
    let hi = 0;
    for (const n of v) {
        lo = Math.min(lo, n);
        hi = Math.max(hi, n);
    }
    const range = hi - lo;
    const points = v.map((n, i) => [8 + i * 584 / Math.max(1, v.length - 1), range ? 176 - (n - lo) / range * 162 : 95]);
    // Horizontal control tangents keep every segment within its actual data range.
    const line = points.reduce((path, [x, y], i) => {
        if (!i)
            return `M ${x} ${y}`;
        const [px, py] = points[i - 1];
        const dx = (x - px) / 3;
        return `${path} C ${px + dx} ${py}, ${x - dx} ${y}, ${x} ${y}`;
    }, '');
    const end = points.at(-1);
    const start = points[0];
    const color = kind === 'drawdown' || v.at(-1) < 0 ? '#ff334e' : '#00d477';
    const labels = ['Starting point', ...trades.map(t => new Date(t.closed).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }))];
    const payload = esc(JSON.stringify(points.map(([x, y], i) => ({ x, y, label: labels[i], value: money(v[i]), amount: v[i] }))));
    const zero = start[1];
    // Mark the origin, exact break-even observations and interpolated zero crossings.
    const zeroMarkers = [];
    if (kind === 'cumulative') {
        points.forEach(([x, y], i) => {
            if (v[i] === 0)
                zeroMarkers.push(x);
            if (!i || v[i - 1] * v[i] >= 0)
                return;
            // The cubic uses horizontal tangents: y follows smoothstep(t).
            const target = -v[i - 1] / (v[i] - v[i - 1]);
            let a = 0, b = 1;
            for (let j = 0; j < 40; j++) {
                const t = (a + b) / 2;
                if (t * t * (3 - 2 * t) < target)
                    a = t;
                else
                    b = t;
            }
            zeroMarkers.push(points[i - 1][0] + (x - points[i - 1][0]) * (a + b) / 2);
        });
    }
    const baselineDots = zeroMarkers.map(x => `<span class="chart-point" style="left:${x / 6}%;top:${zero / 1.9}%"></span>`).join('');
    const mixed = kind !== 'drawdown';
    const defs = mixed ? `<clipPath id="plot-${kind}-positive"><rect x="0" y="0" width="600" height="${zero}"/></clipPath><clipPath id="plot-${kind}-negative"><rect x="0" y="${zero}" width="600" height="${190 - zero}"/></clipPath><linearGradient id="plot-${kind}-green" gradientUnits="userSpaceOnUse" x1="0" y1="${range ? 14 : 95}" x2="0" y2="${zero || 1}"><stop offset="0" stop-color="#00d477" stop-opacity=".22"/><stop offset=".35" stop-color="#00d477" stop-opacity=".12"/><stop offset=".7" stop-color="#00d477" stop-opacity=".035"/><stop offset="1" stop-color="#00d477" stop-opacity="0"/></linearGradient><linearGradient id="plot-${kind}-red" gradientUnits="userSpaceOnUse" x1="0" y1="${range ? 176 : 95}" x2="0" y2="${zero}"><stop offset="0" stop-color="#ff334e" stop-opacity=".22"/><stop offset=".35" stop-color="#ff334e" stop-opacity=".12"/><stop offset=".7" stop-color="#ff334e" stop-opacity=".035"/><stop offset="1" stop-color="#ff334e" stop-opacity="0"/></linearGradient>` : '';
    const mixedPlot = ['positive', 'negative'].map((side, i) => `<g clip-path="url(#plot-${kind}-${side})"><path d="${line} L ${end[0]} ${zero} L ${start[0]} ${zero} Z" fill="url(#plot-${kind}-${i ? 'red' : 'green'})"/><path d="${line}" fill="none" stroke="${i ? '#ff334e' : '#00d477'}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/></g>`).join('');
    return `<div class="performance-plot" tabindex="0" aria-label="${kind === 'drawdown' ? 'Drawdown' : 'Cumulative Performance'} chart. Use arrow keys to inspect values." data-points="${payload}" style="--plot-color:${color}"><svg viewBox="0 0 600 190" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="plot-${kind}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${color}" stop-opacity=".19"/><stop offset="100%" stop-color="${color}" stop-opacity="0"/></linearGradient>${defs}</defs>${kind === "cumulative" ? `<line x1="8" x2="592" y1="${zero}" y2="${zero}" stroke="var(--accent)" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linecap="round"/>` : ""}${v.length > 1 ? (mixed ? mixedPlot : `<path d="${line} L ${end[0]} 190 L ${start[0]} 190 Z" fill="url(#plot-${kind})"/><path d="${line}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>`) : `<path d="M8 95H592" stroke="${color}" stroke-width="2" vector-effect="non-scaling-stroke"/>`}</svg>${baselineDots}<span class="plot-cross-x" hidden></span><span class="plot-cross-y" hidden></span><span class="plot-marker" hidden></span><div class="plot-tooltip" role="status" hidden><span></span><strong></strong></div></div>`;
}
function bindPerformanceCharts(root) {
    root.querySelectorAll('.performance-plot').forEach(plot => {
        const points = JSON.parse(plot.dataset.points);
        const tip = plot.querySelector('.plot-tooltip');
        const marker = plot.querySelector('.plot-marker');
        const crossX = plot.querySelector('.plot-cross-x');
        const crossY = plot.querySelector('.plot-cross-y');
        if (!points.length)
            return;
        let index = 0;
        function show(i) {
            index = Math.max(0, Math.min(points.length - 1, i));
            const p = points[index];
            const w = plot.clientWidth;
            const h = plot.clientHeight;
            const x = p.x / 600 * w;
            const y = p.y / 190 * h;
            crossX.style.top = y + 'px';
            crossY.style.left = x + 'px';
            crossX.hidden = crossY.hidden = plot.classList.contains('distribution-plot');
            plot.style.setProperty('--hover-color', plot.classList.contains('expectancy-plot') ? 'var(--accent)' : p.amount > 0 ? 'var(--chart-positive)' : p.amount < 0 ? 'var(--chart-negative)' : 'var(--accent)');
            marker.style.left = x + 'px';
            marker.style.top = y + 'px';
            marker.hidden = plot.classList.contains('distribution-plot') || p.amount === null;
            if (p.amount === null)
                crossX.hidden = true;
            plot.querySelectorAll('.monthly-column').forEach((column, j) => column.classList.toggle('is-active', j === index));
            tip.children[0].textContent = p.label;
            tip.children[1].textContent = p.value;
            const details = tip.querySelector('.monthly-tooltip-details');
            if (details)
                details.textContent = (p.details || []).join('\n');
            tip.hidden = false;
            tip.style.left = Math.max(0, Math.min(w - tip.offsetWidth, x + 12)) + 'px';
            tip.style.top = Math.max(0, Math.min(h - tip.offsetHeight, y - tip.offsetHeight - 10)) + 'px';
        }
        function hide() { plot.querySelectorAll('.monthly-column.is-active').forEach(column => column.classList.remove('is-active')); tip.hidden = true; marker.hidden = true; crossX.hidden = crossY.hidden = true; }
        function pointer(e) {
            const r = plot.getBoundingClientRect();
            const x = (e.clientX - r.left) / r.width * 600;
            let lo = 0;
            let hi = points.length - 1;
            while (lo < hi) {
                const mid = Math.floor((lo + hi) / 2);
                if (x > (points[mid].x + points[mid + 1].x) / 2)
                    lo = mid + 1;
                else
                    hi = mid;
            }
            show(lo);
        }
        plot.addEventListener('pointermove', pointer);
        plot.addEventListener('pointerdown', pointer);
        plot.addEventListener('pointerleave', hide);
        plot.addEventListener('pointercancel', hide);
        plot.addEventListener('blur', hide);
        plot.addEventListener('focus', () => show(index));
        plot.addEventListener('keydown', e => {
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                e.preventDefault();
                show(index + (e.key === 'ArrowRight' ? 1 : -1));
            }
            else if (e.key === 'Escape')
                hide();
        });
    });
}
const defaultDashboardQuote = '';
function dashboardQuote() {
    const quote = String(data.preferences.dashboardQuote ?? defaultDashboardQuote).trim();
    return quote ? `<p class="dashboard-quote"><span class="quote-mark" aria-hidden="true">"</span><span class="quote-text">${esc(quote)}</span><span class="quote-mark" aria-hidden="true">"</span></p>` : '';
}
// Compare win rates over two equal rolling periods, as relative percentage change.
function winRateChange(trades, now = Date.now()) {
    const span = 30 * 86400000;
    const recent = [];
    const previous = [];
    for (const trade of trades) {
        const at = +new Date(trade.closed);
        if (at > now - span && at <= now)
            recent.push(trade);
        else if (at > now - 2 * span && at <= now - span)
            previous.push(trade);
    }
    if (!recent.length || !previous.length)
        return null;
    const rate = list => 100 * list.filter(t => t.pnl > 0).length / list.length;
    const baseline = rate(previous);
    return baseline > 0 ? 100 * (rate(recent) - baseline) / baseline : null;
}
function metricChange(change) {
    if (!Number.isFinite(change))
        return '';
    const rounded = Math.round(change * 10) / 10;
    const label = `${rounded > 0 ? '+' : ''}${rounded.toFixed(1)}%`;
    const description = 'Relative win rate change: last 30 days vs previous 30 days.';
    return `<span class="metric-change ${rounded > 0 ? 'up' : rounded < 0 ? 'down' : 'flat'}" title="${description}" aria-label="${description} ${label}" tabindex="0">${label}</span>`;
}
function weeklyPnlChange(trades, now = Date.now()) {
    const span = 7 * 86400000;
    const totals = [0, 0];
    const counts = [0, 0];
    for (const trade of trades) {
        const age = now - +new Date(trade.closed);
        if (!Number.isFinite(age) || age < 0 || age >= 2 * span || !Number.isFinite(trade.pnl))
            continue;
        const i = age < span ? 0 : 1;
        totals[i] += trade.pnl;
        counts[i]++;
    }
    return counts.every(Boolean) ? totals[0] - totals[1] : null;
}
function weeklyPnlBadge(change) {
    if (!Number.isFinite(change))
        return '';
    const rounded = Math.round(change * 100) / 100;
    const cls = rounded > 0 ? 'positive' : rounded < 0 ? 'negative' : '';
    const arrow = rounded > 0 ? '▲' : rounded < 0 ? '▼' : '•';
    return `<span class="weekly-pnl ${cls}" title="Net P&L in the last 7 days minus the preceding 7 days">${arrow} ${money(Math.abs(rounded))} vs prior 7d</span>`;
}
function averageBreakdown(win, loss) {
    return `<span class="average-breakdown">
        <span><b class="positive">${win === null ? '—' : '+' + money(win)}</b> avg win</span>
        <span><b class="negative">${loss === null ? '—' : money(loss)}</b> avg loss</span>
    </span>`;
}
// Trade-indexed expectancy: no empty calendar buckets or invented observations.
function expectancyChart(trades) {
    const rows = trades.map((trade, i) => {
        const recent = trades.slice(Math.max(0, i - 19), i + 1);
        return { label: new Date(trade.closed).toLocaleString('en-GB'), amount: sumMoney(recent.map(t => t.pnl)) / recent.length, pnl: trade.pnl, symbol: trade.symbol, count: recent.length };
    });
    return `<div class="eq-native-chart" data-kind="expectancy" data-series="${esc(JSON.stringify(rows))}"><canvas role="img" aria-label="Rolling 20-trade expectancy chart"></canvas></div>`;
}
function dashboard(m) {
    const now = new Date();
    const calculated = data.trades.map(t => ({ ...calc(t), symbol: t.symbol, side: t.side }));
    const c = calculated.filter(t => !t.open && Number.isFinite(t.pnl) && Number.isFinite(+new Date(t.closed)) && +new Date(t.closed) <= +now).sort((a, b) => new Date(a.closed) - new Date(b.closed));
    let w = c.filter(t => t.pnl > 0);
    let l = c.filter(t => t.pnl < 0);
    let sum = a => sumMoney(a.map(t => t.pnl));
    let net = Math.round(sum(c) * 100) / 100;
    const winChange = winRateChange(c);
    m.innerHTML = `<div class="top"><div><h1>Dashboard</h1>${dashboardQuote()}${calculated.some(t => t.estimated) ? '<p>Some P&L values use indicative currency conversion rates. Verify against broker statements.</p>' : ''}</div></div><div class="metrics">${metricCard('Net P&L', money(net), `${c.length} closed · ${calculated.filter(t => t.open).length} open`, '', net > 0 ? 'positive' : net < 0 ? 'negative' : '', null, weeklyPnlBadge(weeklyPnlChange(c)))}${metricCard('Win Rate', c.length ? (100 * w.length / c.length).toFixed(1) + '%' : '—', `${w.length}W · ${c.length - w.length - l.length}BE · ${l.length}L`, ring(w.length, l.length, c.length - w.length - l.length), '', winChange)}${metricCard('Profit Factor', l.length ? (sum(w) / -sum(l)).toFixed(2) : w.length ? '∞' : '—', 'Profit ÷ loss', profitFactorIcon(c), '')}${metricCard('Average Win / Loss', w.length && l.length ? (sum(w) / w.length / (-sum(l) / l.length)).toFixed(2) + '×' : '—', `${w.length ? money(sum(w) / w.length) : '—'} / ${l.length ? money(sum(l) / l.length) : '—'}`, comparison(w.length ? sum(w) / w.length : 0, l.length ? -sum(l) / l.length : 0), '', null, '', averageBreakdown(w.length ? sum(w) / w.length : null, l.length ? sum(l) / l.length : null))}</div>${renderCalendar(c)}${tradingHeatmap(c)}`;
}
let heatmapYear = null;
function tradingHeatmap(trades) {
    const today = new Date(), currentYear = today.getFullYear();
    const year = heatmapYear ?? currentYear;
    const start = new Date(year, 0, 1, 12), end = new Date(year, 11, 31, 12);
    const todayKey = dateKey(today), daily = new Map();
    for (const t of trades) {
        const key = dateKey(t.closed);
        if (!key.startsWith(year + '-'))
            continue;
        const a = daily.get(key) || [];
        a.push(t);
        daily.set(key, a);
    }
    const days = new Map([...daily].map(([k, a]) => [k, { count: a.length, pnl: sumMoney(a.map(t => t.pnl)) }]));
    const values = [...days.values()], peak = Math.max(0, ...values.map(d => Math.abs(d.pnl)));
    const first = new Date(start);
    first.setDate(first.getDate() - first.getDay());
    const weeks = [], months = [];
    let cursor = new Date(first), previousMonth = -1;
    while (cursor <= end) {
        const cells = [];
        const week = weeks.length;
        for (let i = 0; i < 7; i++) {
            const key = dateKey(cursor), valid = cursor.getFullYear() === year;
            if (valid && cursor.getMonth() !== previousMonth) {
                previousMonth = cursor.getMonth();
                months.push(`<span style="grid-column:${week + 1}">${cursor.toLocaleDateString('en-GB', { month: 'short' })}</span>`);
            }
            const d = days.get(key), future = key > todayKey;
            const level = d && d.pnl && peak ? Math.max(1, Math.ceil(4 * Math.abs(d.pnl) / peak)) : 0;
            const tone = !d ? 'none' : d.pnl > 0 ? 'win' : d.pnl < 0 ? 'loss' : 'flat';
            const label = `${cursor.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}: ${d ? money(d.pnl) + ' · ' + d.count + ' closed trade' + (d.count === 1 ? '' : 's') : 'No closed trades'}`;
            cells.push(!valid ? '<span class="heat-blank"></span>' : `<button type="button" class="heat-cell heat-${tone} heat-level-${level}" ${future ? 'disabled' : ''} title="${esc(label)}" aria-label="${esc(label)}" onclick="selectDay('${key}')"></button>`);
            cursor.setDate(cursor.getDate() + 1);
        }
        weeks.push(`<div class="heat-week">${cells.join('')}</div>`);
    }
    const years = [...new Set([currentYear, year, ...trades.map(t => new Date(t.closed).getFullYear())])].sort((a, b) => b - a);
    const net = sumMoney(values.map(d => d.pnl));
    return `<section class="panel heatmap-panel"><div class="heat-heading"><h2>Trading Activity</h2><select aria-label="Trading activity year" onchange="heatmapYear=Number(this.value);page(current)">${years.map(y => `<option ${y === year ? 'selected' : ''}>${y}</option>`).join('')}</select></div><div class="heat-summary"><span><strong>${days.size}</strong> trading days</span><span><strong>${values.filter(d => d.pnl > 0).length}</strong> profitable days</span><span><strong>${values.reduce((s, d) => s + d.count, 0)}</strong> closed trades</span><span>Net P&amp;L <strong class="${net > 0 ? 'positive' : net < 0 ? 'negative' : ''}">${money(net)}</strong></span></div><div class="heat-scroll"><div class="heat-layout" style="--weeks:${weeks.length}"><div></div><div class="heat-months">${months.join('')}</div><div class="heat-weekdays">${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d, i) => `<span>${i % 2 ? d : ''}</span>`).join('')}</div><div class="heat-weeks">${weeks.join('')}</div></div></div><div class="heat-footer"><small>Daily net P&amp;L · Select a day to view trades</small><div class="heat-legend"><small>Loss</small>${[4, 3, 2, 1].map(i => `<i class="heat-loss heat-level-${i}"></i>`).join('')}<i class="heat-none"></i>${[1, 2, 3, 4].map(i => `<i class="heat-win heat-level-${i}"></i>`).join('')}<small>Profit</small><i class="heat-flat"></i><small>Breakeven</small></div></div></section>`;
}
function closedResults() {
    return data.trades.map(t => ({ ...calc(t), symbol: t.symbol, account: t.account, side: t.side, strategy: t.strategy || 'Unspecified' })).filter(t => !t.open && Number.isFinite(t.pnl) && Number.isFinite(+new Date(t.closed)) && +new Date(t.closed) <= Date.now()).sort((a, b) => new Date(a.closed) - new Date(b.closed));
}
function recentTrades() {
    const items = [...data.trades].sort((a, b) => new Date(b.fills[0].at) - new Date(a.fills[0].at)).slice(0, 5);
    return items.length ? `<div class="scroll"><table><thead><tr><th>Trade</th><th>Opened</th><th>Side</th><th>P&L</th></tr></thead><tbody>${items.map(t => { const c = calc(t); return `<tr><td>${tableSymbol(t.symbol)}</td><td>${esc(new Date(t.fills[0].at).toLocaleDateString('en-GB'))}</td><td>${t.side === 'Buy' ? 'Long' : 'Short'}</td><td>${c.open ? 'Open' : money(c.pnl)}</td></tr>`; }).join('')}</tbody></table></div><button onclick="page('Trades')">View trades</button>` : '<p>No trades yet.</p>';
}
// Weekly realised P&L, starting at zero and using only dates in the displayed month.
function weeklyCalendarSparkline(cells, week, net, count) {
    if (!count)
        return '';
    const today = dateKey(new Date());
    const days = cells.filter(d => d && d.key <= today);
    let running = 0;
    const values = [0, ...days.map(d => (running = sumMoney([running, d.pnl])))];
    const low = Math.min(...values), high = Math.max(...values);
    const points = values.map((v, i) => [2 + 110 * i / Math.max(1, values.length - 1), high === low ? 15 : 3 + 24 * (high - v) / (high - low)]);
    const path = points.reduce((d, p, i) => {
        if (!i)
            return `M ${p[0]} ${p[1]}`;
        const prev = points[i - 1], mid = (prev[0] + p[0]) / 2;
        return `${d} C ${mid} ${prev[1]} ${mid} ${p[1]} ${p[0]} ${p[1]}`;
    }, '');
    const color = net > 0 ? '#00d477' : net < 0 ? '#ff334e' : 'var(--muted)';
    const id = `week-pnl-fill-${week}`;
    const last = points[points.length - 1];
    const label = `Week ${week + 1} cumulative daily net P&L: ${money(net)}`;
    return `<svg class="week-sparkline" viewBox="0 0 114 32" role="img" aria-label="${esc(label)}"><title>${esc(label)}</title><defs><linearGradient id="${id}" x1="0%" y1="0%" x2="0%" y2="100%"><stop offset="0%" stop-color="${color}" stop-opacity=".25"/><stop offset="100%" stop-color="${color}" stop-opacity="0"/></linearGradient></defs><path d="${path} L ${last[0]} 32 L 2 32 Z" fill="url(#${id})"/><path d="${path}" fill="none" stroke="${color}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}
// Calendar: realised results by closing date, with opening-day activity.
function renderCalendar(closedTrades) {
    const year = month.getFullYear();
    const monthIndex = month.getMonth();
    const days = new Date(year, monthIndex + 1, 0).getDate();
    const offset = new Date(year, monthIndex, 1).getDay();
    const months = Array.from({ length: 12 }, (_, i) => new Date(2000, i, 1).toLocaleDateString('en-US', { month: 'long' }));
    const results = Array.from({ length: days }, (_, i) => {
        const key = dateKey(new Date(year, monthIndex, i + 1));
        const closed = closedTrades.filter(t => dateKey(t.closed) === key);
        const count = data.trades.filter(t => dateKey(t.fills[0].at) === key || (!calc(t).open && dateKey(calc(t).closed) === key)).length;
        return {
            key, day: i + 1, count, closed: closed.length, pnl: sumMoney(closed.map(t => t.pnl)), wins: closed.filter(t => t.pnl > 0).length
        };
    });
    const active = results.filter(d => d.closed);
    const net = sumMoney(active.map(d => d.pnl));
    const best = active.reduce((a, b) => !a || b.pnl > a.pnl ? b : a, null);
    const worst = active.reduce((a, b) => !a || b.pnl < a.pnl ? b : a, null);
    const total = active.reduce((sum, d) => sum + d.closed, 0);
    const green = active.filter(d => d.pnl > 0).length;
    const years = Array.from({ length: 201 }, (_, i) => year - 100 + i);
    const tone = n => n > 0 ? 'positive' : n < 0 ? 'negative' : '';
    const amount = n => (n > 0 ? '+' : '') + n.toFixed(2);
    const summary = d => d ? `${months[monthIndex].slice(0, 3)} ${d.day} <span class="${tone(d.pnl)}">${amount(d.pnl)}</span>` : '—';
    return `
        <section class="panel calendar-panel" aria-label="Trading calendar">
            <div class="calendar-body">
                <div class="calendar-toolbar">
                    <div class="calendar-selectors">
                        <select aria-label="Month" onchange="setCalendarMonth(this.value)">
                            ${months.map((name, i) => `<option value="${i}" ${i === monthIndex ? 'selected' : ''}>${name}</option>`).join('')}
                        </select>
                        <select aria-label="Year" onchange="setCalendarYear(this.value)">
                            ${years.map(y => `<option ${y === year ? 'selected' : ''}>${y}</option>`).join('')}
                        </select>
                    </div>
                </div>
                <div class="calendar calendar-grid">
                    ${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Week P&L'].map(d => `<small class="calendar-weekday">${d}</small>`).join('')}
                    ${Array.from({ length: Math.ceil((offset + days) / 7) }, (_, week) => {
        const cells = Array.from({ length: 7 }, (_, weekday) => results[week * 7 + weekday - offset]);
        const weekNet = sumMoney(cells.map(d => d?.pnl || 0));
        const weekCount = cells.reduce((sum, d) => sum + (d?.closed || 0), 0);
        return cells.map(d => d ? `
                            <button class="day ${d.pnl > 0 ? 'day-win' : d.pnl < 0 ? 'day-loss' : ''}" onclick="selectDay('${d.key}')" aria-label="View trades for ${d.key}">
                                <span class="calendar-date">${d.day}</span>
                                ${d.closed ? `<b class="${tone(d.pnl)}">${amount(d.pnl)}</b>` : ''}
                                ${d.count ? `<small>${d.count}t${d.closed ? ' · ' + Math.round(100 * d.wins / d.closed) + '%' : ' · open'}</small>` : ''}
                            </button>` : '<div aria-hidden="true"></div>').join('') + `
                            <div class="week-total"><div class="week-total-info"><small>Week ${week + 1}</small><b class="${tone(weekNet)}">${weekCount ? amount(weekNet) : '—'}</b><small>${weekCount} closed</small></div>${weeklyCalendarSparkline(cells, week, weekNet, weekCount)}</div>`;
    }).join('')}
                </div>
            </div>
            <footer class="calendar-summary">
                <div><small>Month net P&amp;L</small><strong class="${tone(net)}">${amount(net)}</strong></div>
                <div><small>Best day</small><strong>${summary(best)}</strong></div>
                <div><small>Worst day</small><strong>${summary(worst)}</strong></div>
                <div><small>Activity</small><strong>${total} trade${total === 1 ? '' : 's'} · ${green}/${active.length} green</strong></div>
            </footer>
        </section>`;
}
function setCalendarMonth(value) {
    month = new Date(month.getFullYear(), Number(value), 1);
    page(current);
}
function setCalendarYear(value) {
    month = new Date(Number(value), month.getMonth(), 1);
    page(current);
}
function moveMonth(n) {
    month = new Date(month.getFullYear(), month.getMonth() + n, 1);
    page(current);
}
function metricCard(label, value, sub, visual = '', cls = '', change = null, extra = '', visualDetail = '') {
    return `<div class="panel metric${visualDetail ? ' metric-average' : ''}">
        <small>${label}</small>
        <div class="metric-body">
            <div>
                <div class="metric-value${extra ? ' metric-value-weekly' : ''}">
                    <strong class="${cls}">${value}</strong>
                    ${metricChange(change)}
                    ${extra}
                </div>
                <small class="metric-sub">${sub}</small>
            </div>
            ${visualDetail ? `<div class="metric-average-visual">${visual}${visualDetail}</div>` : visual}
        </div>
    </div>`;
}
// Profit factor pie: share of total winning and losing P&L.
function profitFactorIcon(trades) {
    const profit = trades.reduce((n, t) => n + Math.max(0, t.pnl), 0);
    const loss = trades.reduce((n, t) => n + Math.max(0, -t.pnl), 0);
    const total = profit + loss;
    const share = total ? 100 * profit / total : 0;
    return `<span class="metric-ring profit-factor-pie" style="--win:${share}%;--loss:${total ? 100 : 0}%" role="img" aria-label="${total ? `Profit ${share.toFixed(1)}%, loss ${(100 - share).toFixed(1)}%` : 'No profit or loss'}" title="${total ? `Profit ${share.toFixed(1)}% · Loss ${(100 - share).toFixed(1)}%` : 'No profit or loss'}"></span>`;
}
function ring(win, loss, flat = 0) {
    let total = win + loss + flat;
    return `<span class="metric-ring" style="--win:${total ? 100 * win / total : 0}%;--loss:${total ? 100 * (win + loss) / total : 0}%" aria-label="Green ${total ? Math.round(100 * win / total) : 0} percent, red ${total ? Math.round(100 * loss / total) : 0} percent"></span>`;
}
function comparison(w, l) {
    let total = w + l;
    return `<span class="metric-bar" aria-label="Average win versus loss"><i style="flex:${total ? w / total : 1};${w ? '' : 'opacity:.25'}"></i><i style="flex:${total ? l / total : 1};${l ? '' : 'opacity:.25'}"></i></span>`;
}
function selectDay(k) {
    selectedDay = k;
    filters = {
        status: 'All statuses', side: 'Both sides', symbol: ''
    };
    page('Trades');
}
function clearDay() {
    selectedDay = '';
    page('Trades');
}
function trades(m) {
    m.innerHTML = `<div class="top"><div><h1>Trades</h1><p><span id="tradecount"></span></p></div><button class="primary" onclick="addTrade()">+ Add trade</button></div>${selectedDay ? `<div class="date-filter">Trading day: ${esc(selectedDay)} <button onclick="clearDay()">Clear date ×</button></div>` : ''}<div class="report-toolbar trades-toolbar"><div class="trade-extremes" id="trade-extremes"></div><div class="report-fields"><label>Status<select id="filter" onchange="rows()"><option>All statuses</option><option>Open</option><option>Win</option><option>Loss</option><option>Breakeven</option></select></label><label>Side<select id="sidefilter" onchange="rows()"><option>Both sides</option><option>Long</option><option>Short</option></select></label><label>Symbol<input id="symbolfilter" placeholder="Filter symbol" oninput="rows()"></label></div></div><div class="panel scroll trade-table"><table><thead><tr>${['Trade', 'Opened', 'Side', 'Status', 'Quantity', 'Entry', 'Exit', 'Duration', 'Commission', 'P&L'].map(x => `<th>${x}</th>`).join('')}</tr></thead><tbody id="rows"></tbody></table></div>`;
    $('filter').value = filters.status;
    $('sidefilter').value = filters.side;
    $('symbolfilter').value = filters.symbol;
    rows();
}
function rows() {
    filters = {
        status: $('filter').value, side: $('sidefilter').value, symbol: $('symbolfilter').value
    };
    let shown = 0;
    let best = null;
    let worst = null;
    let list = data.trades.slice().sort((a, b) => new Date(b.fills[0].at) - new Date(a.fills[0].at));
    $('rows').innerHTML = list.map(t => {
        let c = calc(t);
        let s = c.open ? 'Open' : c.pnl > 0 ? 'Win' : c.pnl < 0 ? 'Loss' : 'Breakeven';
        let side = t.side === 'Buy' ? 'Long' : 'Short';
        if (selectedDay && dateKey(t.fills[0].at) !== selectedDay && (c.open || dateKey(c.closed) !== selectedDay))
            return '';
        if (($('filter').value !== 'All statuses' && $('filter').value !== s) || ($('sidefilter').value !== 'Both sides' && $('sidefilter').value !== side) || !t.symbol.toLowerCase().includes($('symbolfilter').value.toLowerCase()))
            return '';
        shown++;
        if (!c.open && c.pnl > 0 && (!best || c.pnl > best.pnl)) {
            best = { symbol: t.symbol, pnl: c.pnl };
        }
        if (!c.open && c.pnl < 0 && (!worst || c.pnl < worst.pnl)) {
            worst = { symbol: t.symbol, pnl: c.pnl };
        }
        return `<tr class="clickable-trade" tabindex="0" aria-label="Open ${esc(t.symbol)} trade details" onclick="tradeDetail('${t.id}')" onkeydown="if(event.target===this && (event.key==='Enter'||event.key===' ')){event.preventDefault();tradeDetail('${t.id}')}"><td><span class="trade-link">${pairLogo(t.symbol)}<span class="trade-symbol-info"><span class="trade-symbol-name">${esc(t.symbol)}</span><span class="trade-account-meta">${tradeAccountTypeLabel(t.account)}${t.sample === true ? ' <small class="sample-tag">Sample</small>' : ''}</span></span></span></td><td>${new Date(t.fills[0].at).toLocaleString('en-US', { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }).replace(',', '&nbsp;&nbsp;')}</td><td><span class="tag ${side === 'Long' ? 'long' : 'negative'}">${side.toUpperCase()}</span></td><td><span class="tag ${s === 'Win' ? 'positive' : s === 'Loss' ? 'negative' : ''}">${s.toUpperCase()}</span> ${c.open ? `<button onclick="event.stopPropagation();closeTrade('${t.id}')">Close</button>` : ''}</td><td>${num(c.q)}</td><td>${num(c.entry)}</td><td>${c.exit === null ? '—' : num(c.exit)}</td><td class="trade-duration">${tradeDuration(t, c)}</td><td class="trade-commission">${money(c.fees)}</td><td class="${c.pnl >= 0 ? 'positive' : 'negative'}">${c.open && !c.out ? '—' : money(c.pnl)}</td></tr>`;
    }).join('') || '<tr><td colspan="10">No trades found.</td></tr>';
    $('trade-extremes').innerHTML = [
        ['Best Trade', best, 'positive'],
        ['Worst Trade', worst, 'negative']
    ].map(([label, trade, colour]) => `
        <div class="trade-extreme">
            <span>${label}</span>
            <strong class="${trade ? colour : ''}">${trade ? money(trade.pnl) : '—'}</strong>
            ${trade ? `<small>${esc(trade.symbol)}</small>` : ''}
        </div>`).join('');
    $('tradecount').textContent = `${shown} trade${shown === 1 ? '' : 's'} in this range.`;
}
let modalBack = null;
let modalScroll = 0;
let modalContext = '';
function dismissModal() {
    if (busy)
        return;
    if (modalBack) {
        const back = modalBack;
        modalBack = null;
        back();
    }
    else
        $('modal').close();
}
$('modal').addEventListener('cancel', e => { e.preventDefault(); dismissModal(); });
function modal(title, body, handler, back = null) {
    let d = $('modal');
    const previousScroll = d.open && modalContext === title ? d.scrollTop : 0;
    if (d.open && modalContext === 'Settings' && title !== 'Settings')
        modalScroll = d.scrollTop;
    modalBack = back || (d.open && modalContext === 'Settings' && title !== 'Settings' ? () => settings(activeSettingsTab) : null);
    modalContext = title;
    d.classList.toggle('settings-modal', title === 'Settings');
    d.innerHTML = `<div class="top"><h2>${title.replace(/\b[a-z][a-z]+\b/g, (word, offset) => offset && /^(a|an|the|and|or|of|to|in|for|with|by|on)$/.test(word) ? word : word[0].toUpperCase() + word.slice(1))}</h2><button onclick="dismissModal()">×</button></div>${body}`;
    if (!d.open)
        d.showModal();
    d.scrollTop = title === 'Settings' ? (previousScroll || modalScroll) : previousScroll;
    let f = d.querySelector('form');
    if (f && handler)
        f.onsubmit = async (e) => {
            e.preventDefault();
            let b = f.querySelector('[type=submit]');
            if (b)
                b.disabled = true;
            try {
                await handler(Object.fromEntries(new FormData(f)));
            }
            catch (e) {
                error(e);
            }
            finally {
                if (b)
                    b.disabled = false;
            }
        };
}
const field = (label, name, type = 'text', value = '', extra = '') => `<label>${label}<input name="${name}" type="${type}" value="${esc(value)}" ${extra}></label>`;
const actions = label => `<div class="actions"><button type="button" onclick="dismissModal()">Cancel</button><button type="submit" class="primary">${label}</button></div>`;
const fillFields = (qty = '') => field('Quantity (lots)', 'qty', 'number', qty, 'required min="0.00000001" step="any"') + field('Price', 'price', 'number', '', 'required min="0.00000001" step="any"') + field('Fee (USD)', 'fee', 'number', 0, 'required min="0" step="any"') + field('Executed at', 'at', 'datetime-local', local(), 'required');
const fill = f => ({
    qty: +f.qty, price: +f.price, fee: +f.fee, at: new Date(f.at).toISOString()
});
// Standard lot sizes; existing trades retain their original contract size.
function contractSize(symbol) {
    const ticker = tickerOf(symbol);
    if (fxPair(ticker))
        return 100000;
    if (ticker.startsWith('XAU'))
        return 100;
    if (ticker.startsWith('XAG'))
        return 5000;
    const root = ticker.replace(/(?:[FGHJKMNQUVXZ]\d{1,4}|\d!)$/, '');
    return ({ ES: 50, MES: 5, NQ: 20, MNQ: 2, YM: 5, MYM: 0.5, RTY: 50, M2K: 5, GC: 100, MGC: 10, SI: 5000, SIL: 1000, CL: 1000, MCL: 100, NG: 10000, HG: 25000, ZB: 1000, ZN: 1000, ZT: 2000 })[root] || 1;
}
function addTrade() {
    if (!data.settings.accounts.length) {
        settings('Trading Accounts');
        return;
    }
    modal('Add trade', `<p>Log a fill into your journal — the round trip is derived for you.</p><form><label>Account<select name="account">${data.settings.accounts.map(a => `<option>${esc(a)}</option>`).join('')}</select></label>${field('Symbol', 'symbol', 'text', '', 'required placeholder="XAUUSD"')}<label>Side<select name="side"><option>Buy</option><option>Sell</option></select></label>${fillFields()}${field('Take profit (TP)', 'tp', 'number', '', 'min="0.00000001" step="any"')}${field('Stop loss (SL)', 'sl', 'number', '', 'min="0.00000001" step="any"')}${field('Initial risk in USD (optional)', 'risk', 'number', '', 'min="0" step="any"')}${field('Additional Charges (USD)', 'additionalCharges', 'number', 0, 'min="0" step="any"')}${field('Strategy / setup (optional)', 'strategy', 'text', '', 'maxlength="120" placeholder="e.g. Breakout and retest"')}${actions('Add trade')}</form>`, async (f) => {
        if (!f.symbol.trim())
            throw Error('Enter a symbol.');
        if (await change(d => d.trades.push({
            id: uid(), account: f.account, symbol: f.symbol.trim().toUpperCase(), side: f.side, multiplier: contractSize(f.symbol), risk: +f.risk, tp: f.tp ? +f.tp : null, sl: f.sl ? +f.sl : null, additionalCharges: +f.additionalCharges || 0, strategy: f.strategy.trim(), fills: [fill(f)]
        })))
            $('modal').close();
    });
}
function closeTrade(id) {
    let t = data.trades.find(t => t.id === id);
    let c = calc(t);
    modal('Close trade', `<p>Record the exit for your open ${esc(t.symbol)} ${t.side === 'Buy' ? 'long' : 'short'}. The trade closes once the full size is out.</p><p>Symbol: ${esc(t.symbol)} · Side: ${t.side === 'Buy' ? 'Sell' : 'Buy'} · ${num(c.remaining)} still open</p><form>${fillFields(Number(c.remaining.toFixed(8)))}${pnlFields(t)}${actions('Record exit')}</form>`, async (f) => {
        let x = fill(f);
        if (x.qty > c.remaining + 1e-9 || new Date(x.at) < new Date(t.fills.at(-1).at))
            throw Error('Check exit quantity and execution time.');
        const updated = { ...t, fills: [...t.fills.map(f => ({ ...f })), x], additionalCharges: +f.additionalCharges || 0, pnlOverride: f.pnlOverride === '' ? null : +f.pnlOverride };
        await prepareRates(updated);
        if (await change(d => Object.assign(d.trades.find(t => t.id === id), updated)))
            $('modal').close();
    });
}
let activeSettingsTab = 'Trading Accounts';
function settings(tab = 'Trading Accounts') {
    if (!$('modal').open || tab !== activeSettingsTab)
        modalScroll = 0;
    activeSettingsTab = tab;
    let tabs = ['Trading Accounts', 'Local Profile', 'Appearance', 'Data & Backups'];
    let body = '';
    if (tab === tabs[0])
        body = `<p>Manage balances, deposits and withdrawals. Balances exclude unrealised P&L.</p>${data.settings.accounts.map((a, i) => accountCard(a, i)).join('')}<form>${field('Account name or number', 'account', 'text', '', 'required')}${accountTypeField()}${actions('Add account')}</form>`;
    if (tab === tabs[1])
        body = profilePanel();
    if (tab === tabs[2])
        body = `<form><label>Theme<select name="theme"><option value="dark">Dark</option><option value="light" ${data.preferences.theme === 'light' ? 'selected' : ''}>Light</option></select></label><label>Accent colour<input id="accent-picker" name="accent" type="color" value="${accentColour(data.preferences.accent)}"></label><div class="accent-presets" aria-label="Accent colour presets">${['#4da3ff', '#8b5cf6', '#ec4899', '#f59e0b', '#14b8a6', '#6366f1', '#ef4444'].map(colour => `<button type="button" class="accent-swatch" style="--swatch:${colour}" aria-label="Choose ${colour}" title="${colour}" onclick="$('accent-picker').value='${colour}'"></button>`).join('')}<button type="button" onclick="$('accent-picker').value='#4da3ff'">Reset</button></div><small>Accent colours do not change profit and loss colours.</small><label>Dashboard Quote<textarea name="dashboardQuote" rows="3" maxlength="300" placeholder="Enter your custom quote">${esc(data.preferences.dashboardQuote ?? defaultDashboardQuote)}</textarea></label><small>Leave blank to hide the quote.</small>${actions('Apply')}</form>`;
    if (tab === tabs[3])
        body = `<p>Journal data is saved in this browser. Export backups regularly.</p>
    <section class="export-section">
        <h3>Export Data</h3>
        <p>Download a complete backup or spreadsheet-ready records.</p>
        <div class="export-actions">
            <button type="button" class="primary" onclick="backup()">Export JSON backup</button>
            <button type="button" onclick="exportCSV('trades')">Trades CSV</button>
            <button type="button" onclick="exportCSV('transactions')">Transactions CSV</button>
            <button type="button" onclick="exportCSV('fills')">Executions CSV</button>
        </div>
        <small>CSV includes text notes, not screenshot images. Use JSON to restore the full journal.</small>
    </section>
    <section class="export-section">
        <h3>Restore &amp; Reload</h3>
        <div class="export-actions"><button type="button" onclick="$('import').click()">Import JSON backup</button><button type="button" onclick="$('sheet-import').click()">Import CSV / Excel / TradingView</button><button type="button" onclick="reload()">Reload journal</button></div>
    </section>${samplePanel()}${accountActions()}<input hidden id="import" type="file" accept=".json" onchange="restore(this)"><input hidden id="sheet-import" type="file" accept=".csv,.tsv,.txt,.xlsx,.xls,.ods" onchange="openSheetImport(this)">`;
    modal('Settings', `<div class="tabs settings-tabs">${tabs.map(t => `<button onclick="settings('${t}')" class="${t === tab ? 'primary' : ''}">${t}</button>`).join('')}</div>${body}<p class="risk-disclaimer">For informational purposes only. Not financial advice. Trading involves risk, and past performance does not guarantee future results.</p>`, async (f) => {
        if (tab === tabs[0]) {
            if (await change(d => {
                let a = f.account.trim();
                if (!a || d.settings.accounts.includes(a))
                    throw Error('Enter a unique account.');
                d.settings.accounts.push(a);
                setAccountType(d, a, f.accountType);
            }))
                settings(tab);
        }
        if (tab === tabs[1] && await change(d => d.preferences.username = f.username.trim()))
            settings(tab);
        if (tab === tabs[2] && await change(d => {
            d.preferences.theme = f.theme;
            d.preferences.accent = accentColour(f.accent);
            d.preferences.dashboardQuote = String(f.dashboardQuote ?? defaultDashboardQuote).trim().slice(0, 300);
        })) {
            document.body.classList.toggle('light', f.theme === 'light');
            settings(tab);
        }
    });
}
const accountTypes = ['Live', 'Demo', 'Prop Firm'];
function accountTypeField(selected = '') {
    return `<label>Account Type<select name="accountType" required>
        <option value="" disabled ${selected ? '' : 'selected'}>Select account type</option>
        ${accountTypes.map(type => `<option value="${type}" ${selected === type ? 'selected' : ''}>${type}</option>`).join('')}
    </select></label>`;
}
function setAccountType(d, account, type) {
    if (!accountTypes.includes(type))
        throw Error('Select a valid account type.');
    d.settings.accountTypes = { ...d.settings.accountTypes, [account]: type };
}
function tradeAccountTypeLabel(account) {
    const type = data.settings.accountTypes?.[account];
    return `<small class="sample-tag trade-account-type">${esc(accountTypes.includes(type) ? type : "Unspecified")}</small>`;
}
function accountTypeLabel(account) {
    const type = data.settings.accountTypes?.[account];
    return accountTypes.includes(type) ? `<span class="account-type-tag">${type}</span>` : '';
}
function changeAccountType(i) {
    const account = data.settings.accounts[i];
    modal('Change Account Type', `<p>${esc(account)}</p><form>${accountTypeField(data.settings.accountTypes?.[account])}${actions('Save changes')}</form>`, async (f) => {
        if (await change(d => setAccountType(d, account, f.accountType)))
            settings('Trading Accounts');
    });
}
function accountCard(a, i) {
    let flows = (data.settings.cashflows || []).filter(f => f.account === a);
    let deposits = sumMoney(flows.filter(f => f.type === 'Deposit').map(f => f.amount));
    let withdrawals = sumMoney(flows.filter(f => f.type === 'Withdrawal').map(f => f.amount));
    let pnl = sumMoney(data.trades.filter(t => t.account === a).map(t => calc(t).pnl));
    return `<section class="account-card"><div class="top"><div><div class="account-name-row"><small>${esc(a)}</small>${accountTypeLabel(a)}${data.settings.sampleAccount === a ? '<small class="sample-tag">Sample</small>' : ''}</div><h2>${money(deposits - withdrawals + pnl)}</h2></div><div class="account-card-actions"><button type="button" class="transaction-button" onclick="changeAccountType(${i})">Change Type</button><button type="button" class="transaction-button" onclick="cashflow(${i})"><span aria-hidden="true">+</span> Transaction</button><button type="button" class="transaction-button delete-trading-account" onclick="deleteTradingAccount(${i})">Delete Account</button></div></div><div class="account-stats"><span>Deposits <b>${money(deposits)}</b></span><span>Withdrawals <b>${money(withdrawals)}</b></span><span>Trading P&L <b>${money(pnl)}</b></span></div>${flows.slice().reverse().map(f => `<div class="cash-row"><span>${esc(f.type)}${f.sample ? ' · Sample' : ''} · ${esc(f.date)}</span><span>${money(f.amount)} <button type="button" onclick="editFlow(${data.settings.cashflows.indexOf(f)})">Edit</button> <button type="button" aria-label="Delete transaction" onclick="removeFlowAt(${data.settings.cashflows.indexOf(f)})">×</button></span></div>`).join('')}</section>`;
}
async function deleteTradingAccount(i) {
    if (busy || !ready)
        return;
    const account = data.settings.accounts[i];
    if (account === undefined)
        return;
    const trades = data.trades.filter(t => t.account === account).length;
    const transactions = (data.settings.cashflows || []).filter(f => f.account === account).length;
    if (!confirm(`Permanently delete trading account "${account}"?\n\nThis removes ${trades} trade(s), including their notes and screenshots, and ${transactions} transaction(s). Other accounts and your eQuantDB profile will not be affected.\n\nThis cannot be undone.`))
        return;
    if (await change(d => {
        d.settings.accounts = d.settings.accounts.filter(a => a !== account);
        d.trades = d.trades.filter(t => t.account !== account);
        d.settings.cashflows = (d.settings.cashflows || []).filter(f => f.account !== account);
        if (d.settings.accountTypes)
            delete d.settings.accountTypes[account];
        if (d.settings.sampleAccount === account)
            delete d.settings.sampleAccount;
    }))
        settings('Trading Accounts');
}
function cashflow(i) {
    transactionForm(data.settings.accounts[i]);
}
function editFlow(index) {
    const flow = data.settings.cashflows[index];
    if (flow)
        transactionForm(flow.account, flow, index);
}
function transactionForm(account, flow = null, index = -1) {
    if (!data.settings.accounts.includes(account))
        return;
    modal(flow ? 'Edit transaction' : 'Account transaction', `<p>${esc(account)}</p><form><label>Type<select name="type"><option ${flow?.type === 'Deposit' ? 'selected' : ''}>Deposit</option><option ${flow?.type === 'Withdrawal' ? 'selected' : ''}>Withdrawal</option></select></label>${field('Amount (USD)', 'amount', 'number', flow?.amount ?? '', 'required min="0.01" step="0.01"')}${field('Date', 'date', 'date', flow?.date ?? dateKey(new Date()), 'required')}${actions(flow ? 'Save changes' : 'Save transaction')}</form>`, async (f) => {
        const amount = Number(f.amount);
        if (!Number.isFinite(amount) || amount <= 0 || !['Deposit', 'Withdrawal'].includes(f.type) || !/^\d{4}-\d{2}-\d{2}$/.test(f.date))
            throw Error('Enter a valid transaction.');
        if (await change(d => {
            const values = { type: f.type, amount, date: f.date };
            if (flow) {
                const target = d.settings.cashflows[index];
                if (!target || target.id !== flow.id || target.account !== account)
                    throw Error('Transaction changed. Reopen it and try again.');
                Object.assign(target, values);
            }
            else
                (d.settings.cashflows ??= []).push({ id: uid(), account, ...values });
        }))
            settings('Trading Accounts');
    }, () => settings('Trading Accounts'));
}
async function removeFlowAt(index) {
    if (confirm('Delete this transaction?') && await change(d => d.settings.cashflows.splice(index, 1)))
        settings('Trading Accounts');
}
async function toggleTheme() {
    if (await change(d => d.preferences.theme = d.preferences.theme === 'light' ? 'dark' : 'light'))
        document.body.classList.toggle('light', data.preferences.theme === 'light');
}
// Elapsed time from entry to final exit (or now for an open trade).
function tradeDuration(t, c = calc(t)) {
    const minutes = Math.max(0, Math.floor((new Date(c.open ? Date.now() : c.closed) - new Date(t.fills[0].at)) / 60000));
    if (!Number.isFinite(minutes))
        return '—';
    const days = Math.floor(minutes / 1440);
    const hours = Math.floor(minutes % 1440 / 60);
    return [days ? `${days}d` : '', hours ? `${hours}h` : '', `${minutes % 60}m`].filter(Boolean).join(' ');
}
function tradeDetail(id) {
    let t = data.trades.find(t => t.id === id);
    let c = calc(t);
    modal(esc(t.symbol) + ' · Trade details', `<div class="account-stats"><span>Side <b>${t.side === 'Buy' ? 'Long' : 'Short'}</b></span><span>Entry <b>${num(c.entry)}</b></span><span>Exit <b>${c.exit == null ? '—' : num(c.exit)}</b></span><span>Duration <b>${tradeDuration(t, c)}</b></span><span>P&L <b>${money(c.pnl)}</b></span><span>TP <b>${t.tp == null ? '—' : num(t.tp)}</b></span><span>SL <b>${t.sl == null ? '—' : num(t.sl)}</b></span></div><div class="detail-actions"><button onclick="editTrade('${id}')">Edit trade</button><button class="negative" onclick="deleteTrade('${id}')">Delete trade</button></div><form>${field('Strategy / setup (optional)', 'strategy', 'text', t.strategy || '', 'maxlength="120" placeholder="e.g. Breakout and retest"')}<label>Trade notes<textarea name="notes" placeholder="Reasoning, execution and lessons learned…">${esc(t.notes || '')}</textarea></label><label>Screenshots<input id="shots" type="file" accept="image/png,image/jpeg,image/webp" multiple></label><small>PNG, JPEG or WebP. Images are compressed before browser storage.</small><div class="shots">${(t.screenshots || []).map((x, i) => /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(x) ? `<figure><img src="${x}" alt="Trade screenshot ${i + 1}" onclick="previewShot('${id}',${i})"><button type="button" onclick="removeShot('${id}',${i})">Remove</button></figure>` : '').join('')}</div>${actions('Save trade details')}</form>`, async (f) => {
        let images = await Promise.all([...$('shots').files].map(readShot));
        if (await change(d => {
            let x = d.trades.find(t => t.id === id);
            x.strategy = f.strategy.trim();
            x.notes = f.notes;
            x.screenshots = [...(x.screenshots || []), ...images];
        }))
            tradeDetail(id);
    });
}
async function readShot(file) {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type))
        throw Error('Unsupported image format.');
    let bitmap = await createImageBitmap(file);
    let scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    let canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    return canvas.toDataURL('image/webp', .85);
}
async function removeShot(id, i) {
    if (confirm('Remove screenshot?') && await change(d => d.trades.find(t => t.id === id).screenshots.splice(i, 1)))
        tradeDetail(id);
}
function previewShot(id, i) {
    let t = data.trades.find(t => t.id === id);
    modal('Screenshot', `<img class="full-shot" src="${t.screenshots[i]}" alt="Trade screenshot"><button onclick="tradeDetail('${id}')">Back to trade</button>`, null, () => tradeDetail(id));
}
function backup() {
    let a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    a.download = 'journal-backup.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
async function restore(el) {
    try {
        let p = JSON.parse(await el.files[0].text());
        if (!Array.isArray(p.trades) || !Array.isArray(p.notes) || !Array.isArray(p.settings?.accounts) || !p.preferences || p.trades.some(t => !Array.isArray(t.fills) || !/^[-a-f0-9]+$/i.test(t.id) || !t.fills.length || !Number.isFinite(t.multiplier) || t.fills.some(f => !Number.isFinite(f.qty) || !Number.isFinite(f.price) || !Number.isFinite(f.fee))) || p.notes.some(n => !/^[-a-f0-9]+$/i.test(n.id)))
            throw Error('Invalid or incompatible backup.');
        if (confirm('Replace current journal with this backup?') && await change(d => {
            Object.keys(d).forEach(k => delete d[k]);
            Object.assign(d, p);
        }))
            settings('Data & Backups');
    }
    catch (e) {
        error(e);
    }
    finally {
        el.value = '';
    }
}
async function reload() {
    if (busy)
        return;
    try {
        busy = true;
        await loadLocal();
        settings('Data & Backups');
    }
    catch (e) {
        error(e);
    }
    finally {
        busy = false;
    }
}
function editTrade(id) {
    let t = data.trades.find(x => x.id === id);
    let accounts = [...new Set([...data.settings.accounts, t.account])];
    let dt = x => {
        let d = new Date(x);
        return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    };
    modal('Edit trade', `<form><label>Account<select name="account">${accounts.map(a => `<option ${a === t.account ? 'selected' : ''}>${esc(a)}</option>`).join('')}</select></label>${field('Symbol', 'symbol', 'text', t.symbol, 'required')}<label>Side<select name="side"><option ${t.side === 'Buy' ? 'selected' : ''}>Buy</option><option ${t.side === 'Sell' ? 'selected' : ''}>Sell</option></select></label>${field('Take profit (TP)', 'tp', 'number', t.tp ?? '', 'min="0.00000001" step="any"')}${field('Stop loss (SL)', 'sl', 'number', t.sl ?? '', 'min="0.00000001" step="any"')}${field('Initial risk (USD)', 'risk', 'number', t.risk || '', 'min="0" step="any"')}${t.fills.map((f, i) => `<fieldset><legend>${i ? 'Exit ' + i : 'Entry'}</legend><div class="edit-grid">${field('Quantity (lots)', 'q' + i, 'number', f.qty, 'required min="0.00000001" step="any"')}${field('Price', 'p' + i, 'number', f.price, 'required min="0.00000001" step="any"')}${field('Fee', 'f' + i, 'number', f.fee, 'required min="0" step="any"')}${field('Executed at', 'a' + i, 'datetime-local', dt(f.at), 'required')}</div></fieldset>`).join('')}${field('Strategy / setup (optional)', 'strategy', 'text', t.strategy || '', 'maxlength="120" placeholder="e.g. Breakout and retest"')}${pnlFields(t)}${ratingField(t)}<details class="pnl-options"><summary>Behavioural assessment (optional)</summary>${field('Timing (%)', 'behaviourTiming', 'number', t.behaviour?.timing ?? '', 'min="0" max="100" step="1"')}${field('Psychology (%)', 'behaviourPsychology', 'number', t.behaviour?.psychology ?? '', 'min="0" max="100" step="1"')}</details><details class="pnl-options"><summary>Instrument settings (optional)</summary>${field('Contract size', 'multiplier', 'number', t.multiplier, 'min="0.00000001" step="any" required')}</details>${actions('Save changes')}</form>`, async (f) => {
        let fills = t.fills.map((_, i) => ({
            ...t.fills[i], qty: +f['q' + i], price: +f['p' + i], fee: +f['f' + i], at: new Date(f['a' + i]).toISOString()
        }));
        if (!f.symbol.trim() || fills.slice(1).reduce((a, x) => a + x.qty, 0) > fills[0].qty + 1e-9 || fills.some((x, i) => i && x.at < fills[i - 1].at))
            throw Error('Check symbol, exit quantities and execution order.');
        const updated = {
            account: f.account, symbol: f.symbol.trim().toUpperCase(), side: f.side, multiplier: f.symbol.trim().toUpperCase() === t.symbol || +f.multiplier !== t.multiplier ? +f.multiplier : contractSize(f.symbol), risk: +f.risk, tp: f.tp ? +f.tp : null, sl: f.sl ? +f.sl : null, fills, additionalCharges: +f.additionalCharges || 0, pnlOverride: f.pnlOverride === '' ? null : +f.pnlOverride, strategy: f.strategy.trim(), rating: +f.rating || 0, behaviour: { timing: f.behaviourTiming === '' ? null : Number(f.behaviourTiming), psychology: f.behaviourPsychology === '' ? null : Number(f.behaviourPsychology) }
        };
        await prepareRates(updated);
        if (await change(d => Object.assign(d.trades.find(x => x.id === id), updated)))
            tradeDetail(id);
    }, () => tradeDetail(id));
}
async function deleteTrade(id) {
    if (confirm('Permanently delete this trade and its notes and screenshots?') && await change(d => d.trades = d.trades.filter(t => t.id !== id)))
        $('modal').close();
}
// TradingView CDN logo identifiers; unknown instruments retain a neutral ticker badge.
function pairLogo(symbol) {
    const ticker = String(symbol).toUpperCase().split(':').pop().replace(/\.(I|M|PRO|RAW|P)$/i, '');
    const countries = {
        USD: 'US', EUR: 'EU', GBP: 'GB', JPY: 'JP', AUD: 'AU', NZD: 'NZ', CAD: 'CA', CHF: 'CH', SGD: 'SG', HKD: 'HK', CNY: 'CN', CNH: 'CN', ZAR: 'ZA', MXN: 'MX', NOK: 'NO', SEK: 'SE', TRY: 'TR', INR: 'IN', BRL: 'BR', PLN: 'PL', DKK: 'DK', KRW: 'KR', THB: 'TH', ILS: 'IL', AED: 'AE', SAR: 'SA', CZK: 'CZ', HUF: 'HU'
    };
    const names = {
        AAPL: 'apple', MSFT: 'microsoft', NVDA: 'nvidia', TSLA: 'tesla', AMZN: 'amazon', GOOG: 'alphabet', GOOGL: 'alphabet', META: 'meta-platforms', JPM: 'jpmorgan-chase', V: 'visa', MA: 'mastercard', WMT: 'walmart', AMD: 'advanced-micro-devices', NFLX: 'netflix', INTC: 'intel', COIN: 'coinbase', DIS: 'walt-disney', UBER: 'uber', ORCL: 'oracle', SPY: 'spdr', QQQ: 'invesco', VOO: 'vanguard', VTI: 'vanguard', IWM: 'ishares', DIA: 'spdr', GLD: 'spdr', SLV: 'ishares', SPX: 'indices/s-and-p-500', SP500: 'indices/s-and-p-500', US500: 'indices/s-and-p-500', ES: 'indices/s-and-p-500', MES: 'indices/s-and-p-500', NDX: 'indices/nasdaq-100', NAS100: 'indices/nasdaq-100', US100: 'indices/nasdaq-100', NQ: 'indices/nasdaq-100', MNQ: 'indices/nasdaq-100', DJI: 'indices/dow-30', US30: 'indices/dow-30', YM: 'indices/dow-30', MYM: 'indices/dow-30', DXY: 'country/US', XAU: 'metal/gold', GC: 'metal/gold', MGC: 'metal/gold', XAG: 'metal/silver', SI: 'metal/silver', CL: 'commodity/crude-oil', USOIL: 'commodity/crude-oil', UKOIL: 'commodity/brent-oil', NG: 'commodity/natural-gas'
    };
    const crypto = ['BTC', 'ETH', 'SOL', 'XRP', 'BNB', 'ADA', 'DOGE', 'DOT', 'LINK', 'AVAX', 'LTC', 'BCH', 'TRX', 'XLM', 'UNI', 'ATOM', 'ETC', 'XMR', 'USDT', 'USDC', 'TON', 'SUI', 'SHIB'];
    const underlying = ticker.match(/^([A-Z]+)\s*\d{6}[CP]\d+$/)?.[1] || ticker.replace(/(?:[FGHJKMNQUVXZ]\d{1,4}|\d!)$/, '');
    const first = ticker.slice(0, 3);
    const second = ticker.slice(3, 6);
    const coin = crypto.find(c => ticker === c || ['USD', 'USDT', 'USDC', 'EUR', 'BTC', 'JPY'].some(q => ticker === c + q));
    let paths = [];
    if (ticker.length === 6 && countries[first] && countries[second])
        paths = [first, second].map(c => 'country/' + countries[c]);
    else if (coin)
        paths = ['crypto/XTVC' + coin];
    else if (names[ticker] || names[underlying])
        paths = [names[ticker] || names[underlying]];
    else if (/^XA[UG][A-Z]{3}$/.test(ticker))
        paths = [names[first]];
    else if (/^(US|EU|GB|JP|CA|AU|NZ|CN|DE|FR)(GDP|CPI|INTR|UR|IR|PMI|10Y|02Y)/.test(ticker))
        paths = ['country/' + ticker.slice(0, 2)];
    else if (ticker === 'UNRATE' || ticker === 'FEDFUNDS')
        paths = ['country/US'];
    return `<span class="pair-logos ${paths.length === 2 ? 'dual-logo' : ''}"><span class="pair-fallback">${esc(ticker.slice(0, 2))}</span>${paths.filter(Boolean).map((p, i) => `<img class="pair-img pair-img-${i}" src="https://s3-symbol-logo.tradingview.com/${p}.svg" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="this.remove()">`).join('')}</span>`;
}
function tableSymbol(symbol) {
    return `<span class="table-symbol">${pairLogo(symbol)}<span>${esc(String(symbol))}</span></span>`;
}
// CSV exports: raw numeric values, quoted text and Excel-compatible UTF-8.
function csvCell(value) {
    if (value == null)
        return '""';
    let text = String(value);
    // Prevent spreadsheet formula injection from user-entered text.
    if (typeof value === 'string' && /^[\s]*[=+@-]|^[\t\r\n]/.test(text)) {
        text = "'" + text;
    }
    return '"' + text.replace(/"/g, '""') + '"';
}
function exportCSV(kind) {
    let headers;
    let rows;
    if (kind === 'trades') {
        headers = ['Trade ID', 'Account', 'Symbol', 'Side', 'Status', 'Opened (UTC)', 'Closed (UTC)', 'Duration', 'Lots', 'Remaining lots', 'Entry', 'Average exit', 'TP', 'SL', 'Fees', 'Additional Charges', 'Contract size', 'Calculated P&L', 'Initial risk', 'R', 'Strategy / setup', 'Notes', 'Screenshot count', 'Sample'];
        rows = data.trades.map(t => {
            const c = calc(t);
            return [t.id, t.account, t.symbol, t.side === 'Buy' ? 'Long' : 'Short', c.open ? 'Open' : c.pnl > 0 ? 'Win' : c.pnl < 0 ? 'Loss' : 'Breakeven', t.fills[0].at, c.open ? null : c.closed, tradeDuration(t, c), c.q, c.remaining, c.entry, c.exit, t.tp, t.sl, t.fills.reduce((sum, f) => sum + f.fee, 0), t.additionalCharges || 0, t.multiplier, c.pnl, t.risk, !c.open && t.risk > 0 ? c.pnl / t.risk : null, t.strategy || '', t.notes, (t.screenshots || []).length, t.sample === true];
        });
    }
    else if (kind === 'transactions') {
        headers = ['Transaction ID', 'Account', 'Type', 'Date', 'Amount (USD)'];
        rows = (data.settings.cashflows || []).map(f => [f.id, f.account, f.type, f.date, f.amount]);
    }
    else if (kind === 'fills') {
        headers = ['Trade ID', 'Account', 'Symbol', 'Execution', 'Side', 'Lots', 'Price', 'Fee', 'Executed (UTC)'];
        rows = data.trades.flatMap(t => t.fills.map((f, i) => [t.id, t.account, t.symbol, i ? 'Exit' : 'Entry', i ? (t.side === 'Buy' ? 'Sell' : 'Buy') : t.side, f.qty, f.price, f.fee, f.at]));
    }
    else {
        return;
    }
    const csv = [headers, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `journal-${kind}-${dateKey(new Date())}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}
// Sample records are explicitly marked; real records are never removed by this tool.
function samplePanel() {
    const count = data.trades.filter(t => t.sample === true).length;
    const hasSamples = count || (data.settings.cashflows || []).some(f => f.sample === true) || data.settings.sampleAccount;
    return `<section class="export-section">
        <h3>Sample Data</h3>
        <p>Generate fictional trades from January 1 through today to explore journal analytics. Sample trades and simulated deposits count towards balances and dashboard totals until removed.</p>
        <small>${count} sample trades currently saved.</small>
        <label>Number of trades<input id="sample-count" type="number" min="1" max="500" step="1" value="50"></label>
        <div class="export-actions">
            <button type="button" class="primary" onclick="addSamples()">Generate sample data</button>
            <button type="button" class="negative" onclick="removeSamples()" ${hasSamples ? '' : 'disabled'}>Remove sample data</button>
        </div>
        <small>Add up to 500 per batch, as often as needed, within your browser storage limit.</small>
    </section>`;
}
async function addSamples() {
    const count = Number($('sample-count').value);
    if (!Number.isInteger(count) || count < 1 || count > 500) {
        return error('Enter a whole number between 1 and 500.');
    }
    const now = new Date();
    const yearStart = new Date(now.getFullYear(), 0, 1);
    const span = now.getTime() - yearStart.getTime();
    const instruments = [['EURUSD', 1.08, .0001], ['GBPUSD', 1.27, .0001], ['AUDUSD', .65, .0001], ['NZDUSD', .59, .0001], ['XAUUSD', 2650, .1]];
    if (await change(d => {
        // Keep generated records separate from real accounts.
        let account = d.settings.sampleAccount;
        if (!account || !d.settings.accounts.includes(account) || d.trades.some(t => t.account === account && t.sample !== true) || (d.settings.cashflows || []).some(f => f.account === account && f.sample !== true)) {
            account = 'Sample Trading Account';
            let suffix = 2;
            while (d.settings.accounts.includes(account))
                account = 'Sample Trading Account ' + suffix++;
            d.settings.accounts.push(account);
            d.settings.sampleAccount = account;
        }
        setAccountType(d, account, 'Demo');
        (d.settings.cashflows ??= []).push({
            id: uid(), sample: true, account, type: 'Deposit', amount: count * 100, date: dateKey(yearStart)
        });
        const random = (min, max) => min + Math.random() * (max - min);
        const pick = values => values[Math.floor(Math.random() * values.length)];
        // Uneven activity and changing performance regimes create realistic streaks.
        const clusters = Array.from({ length: Math.max(2, Math.ceil(count / 8)) }, () => Math.random());
        const dates = Array.from({ length: count }, () => Math.random() < .65
            ? Math.max(0, Math.min(1, pick(clusters) + random(-.035, .035))) : Math.random()).sort((a, b) => a - b);
        let winChance = random(.30, .70), regimeLeft = 0;
        for (let i = 0; i < count; i++) {
            if (regimeLeft-- <= 0) {
                winChance = random(.18, .82);
                regimeLeft = Math.floor(random(3, 15));
            }
            const [symbol, base, pip] = pick(instruments);
            const side = Math.random() < .5 ? 'Buy' : 'Sell';
            const direction = side === 'Buy' ? 1 : -1;
            const qty = pick([.01, .01, .02, .03, .05, .08, .1, .15, .2]);
            const price = n => Number(n.toFixed(5));
            const entry = price(base + random(-250, 250) * pip);
            const distance = pip * random(5, 100);
            const reward = random(.7, 4);
            const sl = price(entry - direction * distance);
            const tp = price(entry + direction * distance * reward);
            const end = new Date(yearStart.getTime() + span * dates[i]);
            const duration = pick([random(2, 30), random(30, 240), random(240, 1440), random(1440, 4320)]);
            const start = new Date(Math.max(yearStart.getTime(), end.getTime() - duration * 60000));
            const fee = Number((qty * random(0, 5)).toFixed(2));
            const fills = [{ qty, price: entry, fee, at: start.toISOString() }];
            const recent = now.getTime() - end.getTime() < 3 * 86400000;
            if (!(recent && Math.random() < .25)) {
                const roll = Math.random();
                const r = roll < .08 ? 0 : roll < .08 + winChance * .92
                    ? (Math.random() < .35 ? reward : random(.05, reward))
                    : (Math.random() < .55 ? -1 : random(-1, -.03));
                fills.push({ qty, price: price(entry + direction * distance * r), fee, at: end.toISOString() });
            }
            d.trades.push({
                id: uid(), sample: true, account, symbol, side, multiplier: contractSize(symbol), risk: Math.abs(entry - sl) * qty * contractSize(symbol), tp, sl, fills, rating: 1 + Math.floor(Math.random() * 5), behaviour: { timing: 45 + Math.floor(Math.random() * 56), psychology: 40 + Math.floor(Math.random() * 61) }, notes: 'Fictional sample trade for testing journal features.', screenshots: []
            });
        }
    })) {
        month = new Date();
        selectedDay = '';
        page(current);
        settings('Data & Backups');
    }
}
async function removeSamples() {
    if (!confirm('Remove all generated sample trades and deposits? Your real trades and transactions will be kept.'))
        return;
    if (await change(d => {
        d.trades = d.trades.filter(t => t.sample !== true);
        d.settings.cashflows = (d.settings.cashflows || []).filter(f => f.sample !== true);
        const account = d.settings.sampleAccount;
        if (account && !d.trades.some(t => t.account === account) && !(d.settings.cashflows || []).some(f => f.account === account)) {
            d.settings.accounts = d.settings.accounts.filter(a => a !== account);
            if (d.settings.accountTypes)
                delete d.settings.accountTypes[account];
        }
        delete d.settings.sampleAccount;
    }))
        settings('Data & Backups');
}
function detailedResults() {
    return data.trades.map(t => ({ ...t, ...calc(t), opened: t.fills[0].at })).filter(t => !t.open && Number.isFinite(t.pnl) && Number.isFinite(+new Date(t.closed)) && +new Date(t.closed) <= Date.now() && (!reportSymbol || t.symbol === reportSymbol) && (!reportStrategies.length || reportStrategies.includes(t.strategy || 'Unspecified')) && (!reportSide || t.side === reportSide) && (!reportAccount || t.account === reportAccount) && (!reportOutcome || (t.pnl > 0 ? 'Win' : t.pnl < 0 ? 'Loss' : 'Breakeven') === reportOutcome) && (!reportRating || Number(t.rating || 0) >= Number(reportRating)) && (!reportFrom || dateKey(t.closed) >= reportFrom) && (!reportTo || dateKey(t.closed) <= reportTo)).sort((a, b) => new Date(a.closed) - new Date(b.closed));
}
const statSum = (a, key = 'pnl') => key === 'pnl' ? sumMoney(a.map(t => t.pnl)) : roundMoney(a.reduce((sum, t) => sum + (Number(t[key]) || 0), 0));
const statMean = a => a.length ? a.reduce((s, n) => s + n, 0) / a.length : null;
const statMoney = n => n == null ? '—' : money(n);
const statRatio = n => n == null ? '—' : Number.isFinite(n) ? n.toFixed(2) : '∞';
const statDuration = a => { const n = statMean(a.map(t => (new Date(t.closed) - new Date(t.opened)) / 60000).filter(n => Number.isFinite(n) && n >= 0)); return n == null ? '—' : `${Math.floor(Math.round(n) / 1440)}d ${Math.floor(Math.round(n) % 1440 / 60)}h ${Math.round(n) % 60}m`; };
function dailyStats(c) { const g = new Map(); for (const t of c) {
    const k = dateKey(t.closed);
    const a = g.get(k) || [];
    a.push(t);
    g.set(k, a);
} return [...g].map(([day, a]) => ({ closed: day + 'T12:00:00', pnl: statSum(a), gross: statSum(a, 'gross') })); }
function statsGrid(title, items) { return `<section class="panel eq-stat-panel"><h2>${title}</h2><div class="eq-stat-grid">${items.map(([label, value, note]) => `<div class="eq-stat-cell"${note ? ` title="${esc(note)}"` : ''}><span>${esc(label)}</span><strong>${esc(value)}</strong></div>`).join('')}</div></section>`; }
function reportOptions(values, selected, all) { return `<option value="">${all}</option>${values.map(v => `<option value="${esc(v)}" ${v === selected ? 'selected' : ''}>${esc(v)}</option>`).join('')}`; }
// Standard Lucide calendar, list-filter and trash-2 icon geometry (ISC).
function reportIcon(kind) { const paths = { date: '<path d="M8 2v4M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/>', filter: '<path d="M4 7h16M7 12h10M10 17h4"/>', clear: '<path d="M3 6h18M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2M10 11v6M14 11v6"/>', chevron: '<path d="m6 9 6 6 6-6"/>' }; return `<svg class="report-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[kind]}</svg>`; }
function statsFilters() { const symbols = [...new Set(data.trades.map(t => t.symbol))].sort(); const fmt = v => v ? new Date(v + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : ''; const dates = reportFrom || reportTo ? `${fmt(reportFrom) || 'Any start'} – ${fmt(reportTo) || 'Today'}` : 'All time'; const advanced = [reportAccount, reportOutcome, reportRating].filter(Boolean).length; return `<div class="report-toolbar"><div class="report-fields"><label>Symbol<select onchange="reportSymbol=this.value;page(current)">${reportOptions(symbols, reportSymbol, 'All symbols')}</select></label><label>Strategy / setup<button type="button" onclick="reportStrategyDialog()">${reportStrategies.length ? reportStrategies.length + ' selected' : 'All strategies'} ${reportIcon('chevron')}</button></label><label>Side<select onchange="reportSide=this.value;page(current)"><option value="">Both sides</option><option value="Buy" ${reportSide === 'Buy' ? 'selected' : ''}>Long</option><option value="Sell" ${reportSide === 'Sell' ? 'selected' : ''}>Short</option></select></label></div><div class="report-actions"><button onclick="reportDateDialog()">${reportIcon('date')}${dates}</button><button onclick="reportAdvancedDialog()">${reportIcon('filter')}Advanced${advanced ? ' (' + advanced + ')' : ''}</button><button onclick="clearReportFilters()">${reportIcon('clear')}Clear</button></div></div>`; }
function clearReportFilters() { reportSymbol = reportSide = reportFrom = reportTo = reportAccount = reportOutcome = reportRating = ''; reportStrategies = []; page(current); }
function reportStrategyDialog() { const values = [...new Set(data.trades.map(t => t.strategy || 'Unspecified'))].sort(); modal('Strategy / setup', `<form><div class="report-checks">${values.map(v => `<label><input type="checkbox" name="strategy" value="${esc(v)}" ${reportStrategies.includes(v) ? 'checked' : ''}>${esc(v)}</label>`).join('') || '<p>No strategies recorded.</p>'}</div><small>No selection includes all strategies.</small>${actions('Apply')}</form>`, () => { reportStrategies = [...$('modal').querySelectorAll('[name=strategy]:checked')].map(x => x.value); dismissModal(); page(current); }); }
function reportDateDialog() { modal('Date range', `<form>${field('From', 'from', 'date', reportFrom)}${field('To', 'to', 'date', reportTo)}<div class="report-actions"><button type="button" onclick="this.form.elements.from.value=dateKey(new Date(Date.now()-29*86400000));this.form.elements.to.value=dateKey(new Date())">Last 30 days</button><button type="button" onclick="this.form.elements.from.value=this.form.elements.to.value=''">All time</button></div>${actions('Apply')}</form>`, f => { if (f.from && f.to && f.from > f.to)
    throw new Error('Start date must be before end date.'); reportFrom = f.from; reportTo = f.to; dismissModal(); page(current); }); }
function reportAdvancedDialog() { modal('Advanced filters', `<form><label>Account<select name="account">${reportOptions([...new Set(data.trades.map(t => t.account))].sort(), reportAccount, 'All accounts')}</select></label><label>Outcome<select name="outcome">${reportOptions(['Win', 'Loss', 'Breakeven'], reportOutcome, 'All outcomes')}</select></label><label>Minimum trade rating<select name="rating">${reportOptions(['1', '2', '3', '4', '5'], reportRating, 'Any rating')}</select></label>${actions('Apply')}</form>`, f => { reportAccount = f.account; reportOutcome = f.outcome; reportRating = f.rating; dismissModal(); page(current); }); }
function reportStats(c) {
    const w = c.filter(t => t.pnl > 0), l = c.filter(t => t.pnl < 0), d = dailyStats(c), n = c.length, aw = statMean(w.map(t => t.pnl)), al = statMean(l.map(t => t.pnl)), p = n ? w.length / n : null, decisive = w.length + l.length, kp = decisive ? w.length / decisive : null;
    return statsGrid('Stats', [
        ['Total gain / loss', statMoney(statSum(c))], ['Average daily gain / loss', statMoney(statMean(d.map(t => t.pnl))), 'Per active closing day'], ['Largest gain', statMoney(w.length ? Math.max(...w.map(t => t.pnl)) : null)], ['Average hold time (winning trades)', statDuration(w)], ['Average hold time (losing trades)', statDuration(l)], ['Average hold time (all trades)', statDuration(c)], ['Average winning trade', statMoney(aw)], ['Average losing trade', statMoney(al)], ['Kelly percentage', aw && al && p != null ? ((kp - (1 - kp) / (aw / -al)) * 100).toFixed(2) + '%' : '—', 'Historical estimate excluding breakeven trades, not a recommended position size'], ['Profit factor', statRatio(l.length ? statSum(w) / -statSum(l) : w.length ? Infinity : null)], ['Number of winning trades', w.length], ['Number of losing trades', l.length], ['Average trade gain / loss', statMoney(statMean(c.map(t => t.pnl)))], ['Number of scratch trades', n - w.length - l.length], ['Largest loss', statMoney(l.length ? Math.min(...l.map(t => t.pnl)) : null)], ['Win rate', p == null ? '—' : (100 * p).toFixed(1) + '%'], ['Total closed trades', n], ['Recorded commissions', statMoney(statSum(c, 'fees'))], ['Payoff ratio', statRatio(aw && al ? aw / -al : null)], ['Profitable days', d.filter(t => t.pnl > 0).length], ['Losing days', d.filter(t => t.pnl < 0).length]
    ]);
}
/* Edge Score v2 attribution and MIT licence
MIT License

Copyright (c) 2026 LuxAlgo Global, LLC

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
function edgeScore(c) {
    const clamp = v => Math.min(Math.max(v, 0), 1);
    const wins = c.filter(t => t.pnl > 0), losses = c.filter(t => t.pnl < 0);
    const gp = statSum(wins), gl = -statSum(losses), net = statSum(c);
    const accounts = new Set(c.map(t => t.account));
    const start = reportFrom || (c.length ? dateKey(c[0].closed) : '');
    const initial = (data.settings.cashflows || []).filter(f => accounts.has(f.account) && dateKey(f.date) <= start).reduce((a, f) => a + (f.type === 'Deposit' ? 1 : -1) * Number(f.amount), 0) + closedResults().filter(t => accounts.has(t.account) && dateKey(t.closed) < start).reduce((a, t) => a + t.pnl, 0);
    let peak = 0, running = 0, dd = 0, pct = null;
    for (const t of c) {
        running += t.pnl;
        peak = Math.max(peak, running);
        const drop = peak - running;
        if (drop > dd) {
            dd = drop;
            pct = initial + peak > 0 ? drop / (initial + peak) : null;
        }
    }
    const profits = dailyStats(c).map(t => t.pnl).filter(v => v > 0), total = profits.reduce((a, b) => a + b, 0);
    const concentration = total > 0 ? Math.max(...profits) / total : null;
    const values = [clamp((c.length ? wins.length / c.length : 0) / .6) * 100, clamp((gl > 0 ? gp / gl : gp > 0 ? 3 : 0) / 3) * 100, clamp((wins.length && losses.length ? (gp / wins.length) / (gl / losses.length) : 0) / 2.5) * 100, pct === null ? 50 : (1 - clamp(pct / .25)) * 100, dd > 0 ? clamp(net / dd / 3) * 100 : net > 0 ? 100 : 0, concentration === null ? 0 : concentration <= .15 ? 100 : (1 - clamp((concentration - .15) / .85)) * 100];
    const weights = [15, 25, 20, 15, 10, 15];
    return { values, score: c.length >= 5 ? Math.round(values.reduce((a, v, i) => a + v * weights[i], 0)) / 100 : null };
}
function edgeCard(c) { const e = edgeScore(c); return `<section class="panel edge-card"><div class="edge-heading"><h2>Edge Score</h2><strong title="${e.score === null ? 'Requires at least five closed trades' : 'Edge Score v2'}">${e.score === null ? '—' : e.score.toFixed(2)} <small>/ 100</small></strong></div><div class="eq-native-chart edge-radar" data-kind="edge" data-series="${esc(JSON.stringify(e.values))}"><canvas role="img" aria-label="Edge Score radar chart"></canvas></div></section>`; }
function analyticsContent(c) { const d = dailyStats(c), risk = c.filter(t => Number(t.risk) > 0), r = statMean(risk.map(t => t.pnl / t.risk)); let total = 0, peak = 0; const cum = [], dd = []; for (const t of c) {
    total = sumMoney([total, t.pnl]);
    peak = Math.max(peak, total);
    cum.push(total);
    dd.push(total - peak);
} const groups = new Map(); for (const t of c) {
    const k = t.strategy || 'Unspecified';
    const a = groups.get(k) || [];
    a.push(t);
    groups.set(k, a);
} return `${statsGrid('Execution & risk statistics', [['Closed gross P&L (calculated)', statMoney(statSum(c, 'gross'))], ['Average net return (R)', r == null ? '—' : r.toFixed(2) + 'R'], ['Total net return (R)', risk.length ? (risk.reduce((s, t) => s + t.pnl / t.risk, 0)).toFixed(2) + 'R' : '—'], ['Trades with recorded risk', `${risk.length} / ${c.length}`], ['Maximum realised drawdown', statMoney(Math.min(0, ...dd))], ['Additional charges', statMoney(statSum(c, 'additionalCharges'))]])}<p class="eq-stat-note">${c.some(t => t.estimated) ? 'Some net results use indicative FX conversion rates. ' : ''}Gross P&L is calculated from recorded fills and may differ from broker overrides; net P&L includes recorded costs and manual overrides. R metrics include only trades with recorded initial risk. MAE, MFE and best exit require historical market prices, which are not stored in this journal.</p><div class="eq-analysis-charts">${[['Gross daily P&L', d.map(t => t.gross), d, 'grossdaily'], ['Net daily P&L', d.map(t => t.pnl), d, 'netdaily'], ['Cumulative Performance', cum, c, 'cumulative'], ['Realised drawdown', dd, c, 'drawdown'], ['Trading Expectancy', [], c, 'expectancy']].map(([title, v, t, k]) => `<section class="panel"><h2>${title}</h2>${t.length ? (k === 'expectancy' ? expectancyChart(t) : analysisChart(v, t, k)) : '<div class="eq-chart-empty">No closed trades in this period.</div>'}</section>`).join('')}${edgeCard(c)}</div><section class="panel eq-stat-panel"><h2>Strategy performance</h2><div class="scroll"><table><thead><tr><th>Strategy</th><th>Trades</th><th>Win rate</th><th>Net P&L</th><th>Average trade</th></tr></thead><tbody>${[...groups].map(([k, a]) => `<tr><td>${esc(k)}</td><td>${a.length}</td><td>${(100 * a.filter(t => t.pnl > 0).length / a.length).toFixed(1)}%</td><td>${money(statSum(a))}</td><td>${money(statSum(a) / a.length)}</td></tr>`).join('') || '<tr><td colspan="5">No closed trades.</td></tr>'}</tbody></table></div></section>`; }
let reportGroup = 'symbol', reportFrom = '', reportTo = '';
let reportSymbol = '', reportStrategies = [], reportSide = '', reportAccount = '', reportOutcome = '', reportRating = '';
function reportRows() {
    const groups = new Map();
    for (const t of detailedResults()) {
        const day = dateKey(t.closed);
        if ((reportFrom && day < reportFrom) || (reportTo && day > reportTo))
            continue;
        const key = reportGroup === 'month' ? day.slice(0, 7) : reportGroup === 'weekday' ? new Date(t.closed).toLocaleDateString('en-GB', { weekday: 'long' }) : t[reportGroup] || 'Unspecified';
        if (!groups.has(key))
            groups.set(key, []);
        groups.get(key).push(t);
    }
    return [...groups].map(([key, g]) => { const w = g.filter(t => t.pnl > 0), l = g.filter(t => t.pnl < 0), net = sumMoney(g.map(t => t.pnl)); return [key, g.length, w.length, l.length, (100 * w.length / g.length).toFixed(1), net, (net / g.length).toFixed(2), l.length ? (sumMoney(w.map(t => t.pnl)) / -sumMoney(l.map(t => t.pnl))).toFixed(2) : w.length ? '∞' : '—']; });
}
function performance(m) {
    const rows = reportRows();
    m.innerHTML = `<div class="top"><h1>Performance</h1><button onclick="downloadReport()">Export CSV</button></div>${statsFilters()}${reportStats(detailedResults())}${analyticsContent(detailedResults())}<section class="panel eq-extra"><h2>Performance breakdown</h2><div class="eq-controls"><label class="group-by-control"><span>Group by</span><select onchange="reportGroup=this.value;page('Performance')">${[['symbol', 'Symbol'], ['strategy', 'Strategy'], ['account', 'Account'], ['side', 'Side'], ['month', 'Month'], ['weekday', 'Weekday']].map(([v, n]) => `<option value="${v}" ${v === reportGroup ? 'selected' : ''}>${n}</option>`).join('')}</select></label></div><p>Realised results by closing date, including recorded commissions.</p><div class="scroll"><table><thead><tr>${['Group', 'Trades', 'Wins', 'Losses', 'Win rate', 'Net P&L', 'Expectancy', 'Profit factor'].map(x => `<th>${x}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map((v, i) => `<td>${i === 0 && reportGroup === 'symbol' ? tableSymbol(v) : i === 5 || i === 6 ? money(Number(v)) : esc(String(v)) + (i === 4 ? '%' : '')}</td>`).join('')}</tr>`).join('') || '<tr><td colspan="8">No closed trades in this period.</td></tr>'}</tbody></table></div></section>`;
    mountAnalyticsCharts(m);
}
function downloadReport() { const safe = v => { let s = String(v); if (typeof v === 'string' && /^[=+\-@]/.test(s) && !Number.isFinite(Number(s)))
    s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; }; const csv = [['Group', 'Trades', 'Wins', 'Losses', 'Win rate (%)', 'Net P&L', 'Expectancy', 'Profit factor'], ...reportRows()].map(r => r.map(safe).join(',')).join('\r\n'); const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); const a = document.createElement('a'); a.href = url; a.download = 'eQuantDB-report.csv'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
// Chart.js owns layout, scaling, rendering and tooltip hit testing.
function analysisChart(values, trades, kind) {
    const daily = kind.endsWith('daily');
    const rows = trades.map((t, i) => ({ label: daily ? dateKey(t.closed) : new Date(t.closed).toLocaleString('en-GB'), amount: values[i] }));
    if (!daily)
        rows.unshift({ label: 'Period start', amount: 0 });
    return `<div class="eq-native-chart" data-kind="${kind}" data-series="${esc(JSON.stringify(rows))}"><canvas role="img" aria-label="${kind} chart"></canvas></div>`;
}
// Draw only the crosshair overlay; Chart.js calculates all data coordinates.
const performanceCrosshair = {
    id: 'performanceCrosshair',
    afterDatasetsDraw(chart) {
        const active = chart.getActiveElements();
        if (!active.length)
            return;
        const { ctx, chartArea: a, scales } = chart;
        const hit = active[0], element = hit.element;
        const value = chart.getDatasetMeta(hit.datasetIndex).controller.getParsed(hit.index).y;
        const x = element.x, y = scales.y.getPixelForValue(value);
        if (!Number.isFinite(x) || !Number.isFinite(y) || x < a.left || x > a.right || y < a.top || y > a.bottom)
            return;
        const css = getComputedStyle(chart.canvas);
        const muted = css.getPropertyValue('--muted').trim() || '#888';
        const panel = css.getPropertyValue('--panel').trim() || '#222';
        const dataset = chart.data.datasets[hit.datasetIndex];
        const colour = Array.isArray(dataset.backgroundColor) ? dataset.backgroundColor[hit.index] : dataset.borderColor;
        ctx.save();
        ctx.beginPath();
        ctx.rect(a.left, a.top, a.width, a.height);
        ctx.clip();
        ctx.strokeStyle = muted;
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(x, a.top);
        ctx.lineTo(x, a.bottom);
        ctx.moveTo(a.left, y);
        ctx.lineTo(a.right, y);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.arc(x, y, 4, 0, Math.PI * 2);
        ctx.fillStyle = colour;
        ctx.fill();
        ctx.strokeStyle = panel;
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.restore();
    }
};
function mountAnalyticsCharts(root) {
    for (const el of root.querySelectorAll('.eq-native-chart')) {
        if (!window.Chart) {
            el.textContent = 'Chart library unavailable. Check your internet connection.';
            continue;
        }
        const rows = JSON.parse(el.dataset.series), kind = el.dataset.kind, daily = kind.endsWith('daily');
        const css = getComputedStyle(el), muted = css.getPropertyValue('--muted').trim(), accent = css.getPropertyValue('--accent').trim() || '#5795ff';
        const font = { family: css.fontFamily, size: 11, weight: '400' };
        if (kind === 'edge') {
            const labels = ['Win rate', 'Profit factor', 'Avg win/loss', 'Drawdown', 'Recovery', 'Consistency'];
            const chart = new Chart(el.querySelector('canvas'), { type: 'radar', data: { labels: labels.map((v, i) => [v, String(Math.round(rows[i]))]), datasets: [{ data: rows, borderColor: accent, backgroundColor: accent.startsWith('#') && accent.length === 7 ? accent + '30' : 'rgba(128,128,128,.18)', fill: true, pointBackgroundColor: accent, pointRadius: 3, borderWidth: 1.5 }] }, options: { responsive: true, maintainAspectRatio: false, animation: false, layout: { padding: 12 }, plugins: { legend: { display: false }, tooltip: { enabled: false } }, scales: { r: { min: 0, max: 100, ticks: { display: false, stepSize: 25 }, grid: { color: 'rgba(128,128,128,.22)' }, angleLines: { color: 'rgba(128,128,128,.22)' }, pointLabels: { color: muted, font, padding: 10 } } } } });
            const observer = new MutationObserver(() => { if (!el.isConnected) {
                chart.destroy();
                observer.disconnect();
            } });
            observer.observe(root, { childList: true });
            continue;
        }
        const expectancy = kind === 'expectancy';
        const chart = new Chart(el.querySelector('canvas'), { type: daily ? 'bar' : 'line', plugins: [performanceCrosshair], data: { labels: rows.map(r => r.label), datasets: [{ data: rows.map(r => r.amount), borderColor: kind === 'drawdown' ? '#ff334e' : accent, backgroundColor: daily ? rows.map(r => r.amount < 0 ? '#ff334e' : '#00b879') : accent, borderWidth: daily ? 0 : 1.5, pointRadius: daily ? 0 : rows.length < 45 ? 2 : 0, pointHoverRadius: 4, pointHitRadius: 8, tension: 0, maxBarThickness: 24, label: expectancy ? 'Rolling 20-trade expectancy' : undefined, order: 0 }, ...(expectancy ? [{ type: 'bar', label: 'Trade P&L', data: rows.map(r => r.pnl), backgroundColor: rows.map(r => r.pnl < 0 ? 'rgba(255,51,78,.28)' : 'rgba(0,184,121,.28)'), maxBarThickness: 14, order: 1 }] : [])] }, options: { responsive: true, maintainAspectRatio: false, animation: false, layout: { padding: { top: 8, right: 10, bottom: 4, left: 4 } }, interaction: { mode: 'index', intersect: false }, plugins: { legend: { display: false }, tooltip: { titleFont: font, bodyFont: font, callbacks: { label: c => expectancy ? `${c.dataset.label}: ${money(c.parsed.y)}` : money(c.parsed.y), afterBody: items => expectancy && items.length ? [`${rows[items[0].dataIndex].symbol || ""} · Rolling sample: ${rows[items[0].dataIndex].count} trades`] : [] } } }, scales: { x: { offset: true, grid: { display: true, offset: false, color: 'rgba(128,128,128,.15)', tickLength: 4 }, ticks: { font, color: muted, maxTicksLimit: 7, maxRotation: 0, autoSkip: true, padding: 3, callback: function (v) { const label = this.getLabelForValue(v); return label === 'Period start' ? 'Start' : daily ? label.slice(5) : label.split(',')[0]; } } }, y: { beginAtZero: true, grace: '8%', grid: { color: ctx => ctx.tick.value === 0 ? muted : 'rgba(128,128,128,.12)', tickLength: 3 }, ticks: { font, color: muted, maxTicksLimit: 7, padding: 4, callback: v => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 2 }).format(v) } } } } });
        const observer = new MutationObserver(() => { if (!el.isConnected) {
            chart.destroy();
            observer.disconnect();
        } });
        observer.observe(root, { childList: true });
    }
}
