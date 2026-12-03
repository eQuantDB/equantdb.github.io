/* Spreadsheet imports: one round trip per row, with explicit column mapping. */
const importFields = {
    symbol: ['symbol', 'ticker', 'instrument', 'pair', 'market'],
    side: ['side', 'type', 'direction', 'action'],
    qty: ['lots', 'quantity', 'qty', 'volume', 'size', 'contracts'],
    entry: ['entry', 'entry price', 'open price', 'opening price', 'price'],
    exit: ['average exit', 'exit price', 'close price', 'closing price', 'exit'],
    opened: ['opened utc', 'open time', 'entry time', 'opened', 'open date', 'entry date', 'time'],
    closed: ['closed utc', 'close time', 'exit time', 'closed', 'close date', 'exit date'],
    charges: ['additional charges', 'charges'],
    fees: ['fees', 'commission', 'fee', 'commissions'],
    tp: ['tp', 'take profit', 't p'], sl: ['sl', 'stop loss', 's l'],
    risk: ['initial risk', 'risk'], strategy: ['strategy setup', 'strategy', 'setup', 'trade setup'], notes: ['notes', 'comment', 'description'],
    multiplier: ['contract multiplier', 'multiplier', 'contract size'],
    profit: ['net profit', 'calculated p l', 'profit', 'p l', 'realized p l', 'realised p l']
};
let sheetRows = [];
let sheetHeaders = [];
let importCandidates = [];
const normalizeHeader = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
async function openSheetImport(el) {
    try {
        const file = el.files[0];
        if (!file)
            return;
        if (!window.XLSX)
            throw Error('Spreadsheet reader unavailable. Check your internet connection.');
        if (file.size > 15 * 1024 * 1024)
            throw Error('Choose a file smaller than 15 MB.');
        const book = XLSX.read(await file.arrayBuffer(), {
            type: 'array', cellDates: true, raw: true
        });
        sheetRows = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], {
            header: 1, defval: '', blankrows: false
        });
        if (sheetRows.length < 2)
            throw Error('No records found in the first worksheet.');
        sheetHeaders = sheetRows.shift().map(String);
        if (sheetRows.length > 10000)
            throw Error('Split the file into batches of 10,000 rows or fewer.');
        const mapping = Object.entries(importFields).map(([key, aliases]) => {
            const match = sheetHeaders.findIndex(h => aliases.includes(normalizeHeader(h)));
            return `<label>${esc(key)}<select name="${key}"><option value="">Not mapped</option>${sheetHeaders.map((h, i) => `<option value="${i}" ${i === match ? 'selected' : ''}>${esc(h || 'Column ' + (i + 1))}</option>`).join('')}</select></label>`;
        }).join('');
        modal('Import spreadsheet', `<p>${esc(file.name)} · ${sheetRows.length} rows · first worksheet</p><p>Map one trade per row. Order-only and chart-price exports are not complete trade records.</p><form><label>Destination account<input name="account" required value="${esc(data.settings.accounts[0] || 'Imported trades')}"></label><label>Quantity units<select name="units"><option value="lots">Lots / existing journal quantities</option><option value="units">Individual units / shares / contracts</option></select></label><div class="edit-grid">${mapping}</div><small>Dates without a timezone use your browser's local time. Fees must be USD. Profit is checked against calculated P&L when supplied.</small>${actions('Preview import')}</form>`, previewSheetImport);
    }
    catch (e) {
        error(e);
    }
    finally {
        el.value = '';
    }
}
function importDate(v) {
    if (v instanceof Date)
        return v.toISOString();
    if (typeof v === 'number') {
        const d = XLSX.SSF.parse_date_code(v);
        if (d)
            return new Date(d.y, d.m - 1, d.d, d.H, d.M, d.S).toISOString();
    }
    const s = String(v).trim().replace(/^(\d{4})\.(\d{2})\.(\d{2})/, '$1-$2-$3');
    if (!s || !Number.isFinite(Date.parse(s)))
        throw Error('Invalid date');
    return new Date(s).toISOString();
}
function importNumber(v, fallback = null) {
    if (v === '' || v == null)
        return fallback;
    const n = Number(String(v).trim().replace(/[$,]/g, ''));
    if (!Number.isFinite(n))
        throw Error('Invalid number');
    return n;
}
function tradeFingerprint(t) {
    return JSON.stringify([t.account, t.symbol, t.side, t.fills[0].at, t.fills[0].qty, t.fills[0].price, calc(t).closed || '', calc(t).exit]);
}
async function previewSheetImport(f) {
    if (!['symbol', 'side', 'qty', 'entry', 'opened'].every(k => f[k] !== ''))
        throw Error('Map symbol, side, quantity, entry and opening time.');
    const account = f.account.trim();
    if (!account)
        throw Error('Enter an account name.');
    const seen = new Set(data.trades.map(tradeFingerprint));
    let skipped = 0;
    let duplicates = 0;
    let mismatches = 0;
    let issues = [];
    importCandidates = [];
    sheetRows.forEach((row, i) => {
        try {
            const get = k => f[k] === '' || f[k] == null ? '' : row[Number(f[k])];
            const symbol = String(get('symbol') ?? '').trim().toUpperCase();
            const sideText = String(get('side')).trim().toLowerCase();
            const side = /^(buy|long)$/.test(sideText) ? 'Buy' : /^(sell|short)$/.test(sideText) ? 'Sell' : null;
            const qty = importNumber(get('qty'));
            const entry = importNumber(get('entry'));
            const exit = importNumber(get('exit'));
            const multiplier = importNumber(get('multiplier'), f.units === 'units' ? 1 : contractSize(symbol));
            const fee = Math.abs(importNumber(get('fees'), 0));
            if (!symbol || !side || !(qty > 0) || !(entry > 0) || !(multiplier > 0))
                throw Error('Invalid symbol, side, quantity or price');
            const opened = importDate(get('opened'));
            const t = {
                id: uid(), account, symbol, side, multiplier, additionalCharges: Math.abs(importNumber(get('charges'), 0)), risk: importNumber(get('risk'), 0), tp: importNumber(get('tp')), sl: importNumber(get('sl')), strategy: String(get('strategy') ?? '').trim().slice(0, 120), notes: String(get('notes') ?? ''), fills: [{
                        qty, price: entry, fee, at: opened
                    }]
            };
            if (exit !== null || get('closed')) {
                if (!(exit > 0) || !get('closed'))
                    throw Error('Closed trade needs exit price and time');
                const at = importDate(get('closed'));
                if (at < opened)
                    throw Error('Exit before entry');
                t.fills.push({
                    qty, price: exit, fee: 0, at
                });
            }
            const reported = importNumber(get('profit'));
            if (reported !== null && t.fills.length > 1)
                t.importReported = reported;
            const fingerprint = tradeFingerprint(t);
            if (seen.has(fingerprint)) {
                duplicates++;
                return;
            }
            seen.add(fingerprint);
            importCandidates.push(t);
        }
        catch (e) {
            skipped++;
            if (issues.length < 8)
                issues.push(`Row ${i + 2}: ${e.message}`);
        }
    });
    for (let start = 0; start < importCandidates.length; start += 50)
        await Promise.all(importCandidates.slice(start, start + 50).map(prepareRates));
    for (const t of importCandidates) {
        if (t.importReported != null && Math.abs(t.importReported - calc(t).pnl) > 0.02)
            mismatches++;
        delete t.importReported;
    }
    modal('Preview import', `<p>${importCandidates.length} ready · ${duplicates} duplicates · ${skipped} invalid · ${mismatches} reported P&L differences</p><p>P&L is calculated automatically. Broker amounts can be entered as an override when editing a trade.</p>${issues.map(x => `<p>${esc(x)}</p>`).join('')}<div class="scroll"><table><thead><tr><th>Symbol</th><th>Side</th><th>Quantity</th><th>P&L</th></tr></thead><tbody>${importCandidates.slice(0, 20).map(t => `<tr><td>${tableSymbol(t.symbol)}</td><td>${t.side}</td><td>${num(t.fills[0].qty)}</td><td>${money(calc(t).pnl)}</td></tr>`).join('')}</tbody></table></div><form>${actions('Import ' + importCandidates.length + ' trades')}</form>`, async () => {
        if (!importCandidates.length)
            throw Error('No valid trades to import.');
        if (await change(d => {
            const existing = new Set(d.trades.map(tradeFingerprint));
            for (const t of importCandidates) {
                const k = tradeFingerprint(t);
                if (existing.has(k))
                    continue;
                existing.add(k);
                if (!d.settings.accounts.includes(t.account))
                    d.settings.accounts.push(t.account);
                d.trades.push(t);
            }
        })) {
            importCandidates = [];
            sheetRows = [];
            settings('Data & Backups');
        }
    });
}
