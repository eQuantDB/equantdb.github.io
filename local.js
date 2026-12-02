// IndexedDB keeps the journal on this browser, including screenshots.
let localDB;
function openLocalDB() {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(storageKey, 1);
        request.onupgradeneeded = () => request.result.createObjectStore('journal');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
        request.onblocked = () => reject(Error('Close other journal tabs and try again.'));
    });
}
async function saveLocal(next) {
    return new Promise((resolve, reject) => {
        const tx = localDB.transaction('journal', 'readwrite');
        tx.objectStore('journal').put(next, 'data');
        tx.oncomplete = resolve;
        tx.onabort = tx.onerror = () => reject(tx.error || Error('Unable to save journal.'));
    });
}
async function loadLocal() {
    localDB ??= await openLocalDB();
    const saved = await new Promise((resolve, reject) => {
        const request = localDB.transaction('journal').objectStore('journal').get('data');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
    const p = saved ?? fresh();
    if (!Array.isArray(p.trades) || !Array.isArray(p.settings?.accounts)) throw Error('Invalid local journal.');
    p.preferences ??= {theme: 'dark'};
    p.notes ??= [];
    p.settings.cashflows ??= [];
    data = p;
    ready = true;
    $('app').hidden = false;
    page(current);
}
function profilePanel() {
    return `<div class="profile-rows"><div class="profile-row"><div><small>Profile picture</small><strong>Custom avatar</strong></div><div><button onclick="chooseAvatar()">Upload picture</button> <button onclick="removeAvatar()">Remove</button></div></div></div><form>${field('Display name', 'username', 'text', data.preferences.username || '', 'maxlength="100"')}${actions('Save changes')}</form>`;
}
function accountActions() {
    return `<section class="export-section"><h3>Local Data</h3><div class="export-actions"><button class="negative" onclick="eraseJournal()">Erase Journal</button></div></section>`;
}
async function eraseJournal() {
    if (prompt('This permanently erases your trades, screenshots, accounts and transactions. Type ERASE to continue.') !== 'ERASE')
        return;
    if (await change(d => {
        Object.keys(d).forEach(k => delete d[k]);
        Object.assign(d, fresh());
    })) {
        document.body.classList.remove('light');
        settings('Data & Backups');
    }
}
function renderHeader() {
    if (!ready || !data)
        return;
    const hidden = String(data.preferences.balanceHidden === true) === 'true';
    const cash = (data.settings.cashflows || []).reduce((sum, f) => sum + (f.type === 'Deposit' ? 1 : -1) * Number(f.amount), 0);
    const pnl = data.trades.map(calc).reduce((sum, t) => sum + t.pnl, 0);
    for (const [id, value] of [['header-total', cash + pnl], ['header-cash', cash], ['header-pnl', pnl]]) {
        $(id).textContent = hidden ? '••••••' : money(value);
        $(id).title = hidden ? '' : money(value);
    }
    fitHeaderAmounts();
    const eye = $('privacy-eye');
    eye.innerHTML = `<svg viewBox="0 0 24 24"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>${hidden ? '<path d="M3 3l18 18"/>' : ''}</svg>`;
    eye.title = hidden ? 'Show balance' : 'Hide balance';
    eye.setAttribute('aria-label', eye.title);
    eye.setAttribute('aria-pressed', String(hidden));
    const avatar = $('header-avatar');
    const name = data.preferences.username || 'Local User';
    avatar.textContent = name.trim().split(/\s+/).slice(0, 2).map(x => Array.from(x)[0]).join('').toUpperCase();
    avatar.title = name;
    const src = data.preferences.avatar;
    if (typeof src === 'string' && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(src)) {
        const img = document.createElement('img');
        img.src = src;
        img.alt = '';
        avatar.replaceChildren(img);
    }
}
async function toggleBalance() {
    await change(d => d.preferences.balanceHidden = !d.preferences.balanceHidden);
}
function chooseAvatar() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/png,image/jpeg,image/webp';
    input.onchange = async () => {
        const file = input.files[0];
        if (!file)
            return;
        if (file.size > 10000000)
            return alert('Choose an image smaller than 10 MB.');
        try {
            const bitmap = await createImageBitmap(file);
            const canvas = document.createElement('canvas');
            canvas.width = canvas.height = 256;
            const side = Math.min(bitmap.width, bitmap.height);
            canvas.getContext('2d').drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, 256, 256);
            bitmap.close();
            if (await change(d => d.preferences.avatar = canvas.toDataURL('image/jpeg', .85)))
                settings('Local Profile');
        }
        catch (e) {
            error(e);
        }
    };
    input.click();
}
async function removeAvatar() {
    if (await change(d => delete d.preferences.avatar))
        settings('Local Profile');
}
function fitHeaderAmounts() {
    for (const id of ['header-total', 'header-cash', 'header-pnl']) {
        const el = $(id);
        if (!el)
            continue;
        el.style.fontSize = '';
        if (!matchMedia('(max-width: 1100px)').matches)
            continue;
        const width = el.parentElement.clientWidth;
        if (!width)
            continue;
        let size = parseFloat(getComputedStyle(el).fontSize);
        while (el.scrollWidth > width && size > 6) {
            size -= .5;
            el.style.fontSize = size + 'px';
        }
    }
}
window.addEventListener('resize', fitHeaderAmounts);

(async function initLocal() {
    try {
        try { const p = sessionStorage.getItem('equantdb-community-page'); if (['Dashboard','Trades'].includes(p)) current = p; } catch {}
        await loadLocal();
    } catch (e) {
        const msg = document.createElement('p');
        msg.textContent = 'Unable to open local journal: ' + e.message;
        document.body.appendChild(msg);
    } finally { $('journal-loader').hidden = true; }
})();
