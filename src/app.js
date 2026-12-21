// Ghost Vault Launcher - renderer
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtBytes = b => { if (!b) return '0 B'; const u = ['B', 'KB', 'MB', 'GB', 'TB']; const i = Math.min(Math.floor(Math.log(b) / Math.log(1024)), 4); return (b / 1024 ** i).toFixed(i ? 1 : 0) + ' ' + u[i]; };
const fmtDate = t => t ? new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '—';
const ago = t => { if (!t) return 'Never played'; const s = (Date.now() - t) / 1000; if (s < 60) return 'Played just now'; if (s < 3600) return `Played ${Math.floor(s / 60)} min ago`; if (s < 86400) return `Played ${Math.floor(s / 3600)} hr ago`; return `Played ${Math.floor(s / 86400)} days ago`; };

const state = { tickets: [], inbox: [], inboxSel: null, adminTab: 'inbox', ticketType: 'feedback', openTicket: null, user: null, games: [], view: 'market', downloads: {}, query: '', libQuery: '', sort: 'new', libSort: 'recent', pick: null, cover: null, feat: 0 };
let featTimer = null;
if (gv.platform === 'darwin') document.body.classList.add('mac');

// cover image, or a plain gray placeholder with the title
function art(g, cls = 'art') {
  const inner = g.coverUrl
    ? `<div class="cover-img" style="background-image:url('${encodeURI(g.coverUrl)}')"></div>`
    : `<div class="ph"><span class="logo"></span><span>${esc(g.title)}</span></div>`;
  return `<div class="${cls}">${inner}</div>`;
}
const thumb = g => art(g, 'thumb');
const fill = el => { if (el) { el.style.position = 'absolute'; el.style.inset = '0'; } };

// toasts
function toast(text, type = '') {
  const t = document.createElement('div'); t.className = 'toast ' + type; t.textContent = text;
  $('#toasts').append(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 200); }, 3000);
}
gv.onToast(({ type, text }) => toast(text, type));

// window + user menu
$$('[data-win]').forEach(b => b.onclick = () => gv.win[b.dataset.win]());
$('#acct-btn').onclick = e => { e.stopPropagation(); $('#acct-menu').classList.toggle('hidden'); };
document.addEventListener('click', () => $('#acct-menu').classList.add('hidden'));

// ---------- auth ----------
let authMode = 'login';
function setAuthMode(m) {
  authMode = m;
  $('#auth').classList.toggle('register', m === 'register');
  $('#auth-title').textContent = m === 'login' ? 'Sign in' : 'Create account';
  $('#auth-submit').textContent = m === 'login' ? 'Sign in' : 'Create account';
  $('#auth-switch').innerHTML = m === 'login' ? `Don't have an account? <a data-mode="register">Sign up</a>` : `Already have an account? <a data-mode="login">Sign in</a>`;
  $('#auth-error').textContent = '';
}
$('#auth-switch').onclick = e => { const a = e.target.closest('[data-mode]'); if (a) setAuthMode(a.dataset.mode); };
$('#auth-form').onsubmit = async e => {
  e.preventDefault();
  const username = $('#a-user').value, password = $('#a-pass').value, remember = $('#a-remember').checked;
  $('#auth-error').textContent = '';
  if (authMode === 'register' && password !== $('#a-pass2').value) { $('#auth-error').textContent = "Passwords don't match"; return; }
  $('#auth-submit').disabled = true;
  try {
    const user = authMode === 'login' ? await gv.auth.login({ username, password, remember }) : await gv.auth.register({ username, password, remember });
    if (authMode === 'register' && user.admin) toast('Owner account created. You have admin access.', 'success');
    await enter(user);
  } catch (err) { $('#auth-error').textContent = err.message; }
  $('#auth-submit').disabled = false;
};
$('#logout').onclick = async () => { await gv.auth.logout(); state.user = null; showAuth(await gv.auth.status()); };

function showAuth(s) {
  $('#app').classList.add('hidden'); closeModal();
  $('#auth').classList.remove('hidden');
  $('#first-note').classList.toggle('hidden', s.hasUsers);
  setAuthMode(s.hasUsers ? 'login' : 'register');
  $('#a-pass').value = ''; $('#a-pass2').value = '';
  setTimeout(() => $('#a-user').focus(), 50);
}
async function enter(user) {
  state.user = user;
  document.body.classList.toggle('is-admin', user.admin);
  $('#me-name').textContent = user.username;
  $('#me-role').textContent = user.owner ? 'Owner' : user.admin ? 'Admin' : 'Player';
  $('#me-avatar').textContent = user.username[0].toUpperCase();
  $('#auth').classList.add('hidden'); $('#app').classList.remove('hidden');
  await refresh();
  go(state.view === 'admin' && !user.admin ? 'market' : state.view);
}

// ---------- navigation ----------
function go(view) {
  if (view === 'admin' && !state.user?.admin) view = 'market';
  state.view = view; closeModal();
  $$('.side-nav button').forEach(b => b.classList.toggle('active', b.dataset.view === view));
  moveInk();
  $$('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + view));
  render();
}
$$('.side-nav button').forEach(b => b.onclick = () => go(b.dataset.view));
// sliding highlight behind the active sidebar item
const ink = document.createElement('span'); ink.className = 'side-ink'; $('.side-nav').prepend(ink);
function moveInk() { const b = $('.side-nav button.active'); if (b && b.offsetParent) { ink.style.opacity = 1; ink.style.transform = `translateY(${b.offsetTop}px)`; } }
window.addEventListener('resize', moveInk);
$('#side-dl').onclick = () => go('downloads');

async function refresh() {
  try { state.games = await gv.games.list(); }
  catch (e) { if (/banned/i.test(e.message)) { toast(e.message, 'error'); return showAuth(await gv.auth.status()); } toast(e.message, 'error'); }
  try {
    state.tickets = await gv.reports.mine();
    if (state.user?.admin) state.inbox = await gv.reports.list();
  } catch {}
  render();
  notifyUpdates();
}
// tell the player once when a game they have installed gets a new version
const toldUpdate = new Set();
function notifyUpdates() {
  for (const g of state.games) {
    const key = g.id + ':' + g.builds?.[g.platform]?.version;
    if (g.updateAvailable && !toldUpdate.has(key) && !state.downloads[g.id]?.pct) { toldUpdate.add(key); toast(`${g.title} has an update. Click Update in your Library to get the latest version.`, 'success'); }
  }
}
// check the store for new games and game updates every minute
setInterval(async () => {
  if (!state.user || $('#app').classList.contains('hidden') || Object.values(state.downloads).some(d => !d.finished)) return;
  try { state.games = await gv.games.list(); render(); notifyUpdates(); } catch {}
}, 60000);
// pick up new replies / reports every few seconds
setInterval(async () => { if (state.user && !$('#app').classList.contains('hidden')) {
  try {
    const before = JSON.stringify([state.tickets, state.inbox]);
    state.tickets = await gv.reports.mine(); if (state.user.admin) state.inbox = await gv.reports.list();
    if (JSON.stringify([state.tickets, state.inbox]) !== before) { renderBadges(); if (state.view === 'support') renderSupport(); if (state.view === 'admin' && state.adminTab === 'inbox' && !document.activeElement?.closest('.reply-box')) renderInbox(); }
  } catch {}
} }, 8000);
function render() {
  $('#dl-count').textContent = Object.values(state.downloads).filter(d => !d.finished).length || '';
  renderSideDl(); renderBadges();
  if (state.view === 'support') renderSupport();
  if (state.view === 'market') { renderFeature(); renderGrid(); }
  if (state.view === 'library') renderLibrary();
  if (state.view === 'downloads') renderDownloads();
  if (state.view === 'admin') renderAdmin();
}

// ---------- store ----------
$('#search').oninput = e => { state.query = e.target.value.toLowerCase().trim(); renderFeature(); renderGrid(); };
$$('#sort-chips button').forEach(b => b.onclick = () => { state.sort = b.dataset.sort; $$('#sort-chips button').forEach(x => x.classList.toggle('on', x === b)); renderGrid(); });

function renderFeature() {
  clearInterval(featTimer);
  const feats = state.query ? [] : state.games.slice(0, 6);
  if (!feats.length) { $('#feature').innerHTML = ''; $('#feature').style.display = 'none'; return; }
  $('#feature').style.display = '';
  state.feat = Math.min(state.feat, feats.length - 1);
  const g = feats[state.feat];
  $('#feature').className = 'feature' + (feats.length < 2 ? ' single' : '');
  $('#feature').innerHTML = `
    <div class="f-main" data-open="${g.id}">
      ${art(g)}
      <div class="f-body">
        <span class="eyebrow">${state.feat === 0 ? 'Now available' : 'Featured'}</span>
        <h2>${esc(g.title)}</h2>
        ${g.description ? `<p>${esc(g.description)}</p>` : ''}
        <span class="price">${g.installed ? 'In Library' : 'Free'}</span>
        <div class="btns">${g.installed ? `<button class="btn white" data-play="${g.id}">Launch</button>` : g.available ? `<button class="btn white" data-download="${g.id}">Get</button>` : `<button class="btn" disabled>Not on ${OS[g.platform]}</button>`}</div>
      </div>
    </div>
    ${feats.length > 1 ? `<div class="f-list">${feats.map((f, i) => `<div class="f-item ${i === state.feat ? 'on' : ''}" data-feat="${i}"><span class="fill"></span>${thumb(f)}<b>${esc(f.title)}</b></div>`).join('')}</div>` : ''}`;
  fill($('#feature .f-main .art'));
  if (feats.length > 1) featTimer = setInterval(() => {
    if (state.view === 'market' && $('#modal').classList.contains('hidden')) { state.feat = (state.feat + 1) % feats.length; renderFeature(); }
  }, 8000);
}
function priceLine(g) {
  const d = state.downloads[g.id];
  if (d && !d.finished) return `<div class="price">Downloading · ${Math.round(d.pct * 100)}%</div>`;
  return g.installed ? '<div class="price owned">In Library</div>' : g.available ? '<div class="price">Free</div>' : `<div class="price na">${OS[g.platform === 'win' ? 'mac' : 'win']} only</div>`;
}
function renderGrid() {
  let list = state.games.filter(g => !state.query || g.title.toLowerCase().includes(state.query) || (g.description || '').toLowerCase().includes(state.query));
  if (state.sort === 'az') list = [...list].sort((a, b) => a.title.localeCompare(b.title));
  $('#grid-title').textContent = state.query ? `Results for "${state.query}"` : 'All Games';
  $('#grid-count').textContent = list.length ? String(list.length) : '';
  if (!state.games.length) {
    $('#grid-title').textContent = 'All Games';
    $('#market-grid').innerHTML = `<div class="empty"><b>No games in the store yet</b>${state.user?.admin ? 'Add a game from the Admin page and it will show up here.<br><button class="btn" data-go="admin">Go to Admin</button>' : 'Games will appear here once they are published.'}</div>`;
    return;
  }
  $('#market-grid').innerHTML = list.length ? list.map(g => {
    const d = state.downloads[g.id];
    return `<div class="card" data-open="${g.id}">
      <div class="cover">${art(g)}${d && !d.finished ? `<div class="bar progress"><i data-prog="${g.id}" style="width:${d.pct * 100}%"></i></div>` : ''}</div>
      <span class="kind">Base Game</span><h4>${esc(g.title)}</h4>${priceLine(g)}
    </div>`;
  }).join('') : `<div class="empty"><b>No results</b>Try a different search.</div>`;
  $$('#market-grid .cover > .art').forEach(fill);
}

// ---------- library (Epic-style grid) ----------
$('#lib-search').oninput = e => { state.libQuery = e.target.value.toLowerCase().trim(); renderLibrary(); };
$$('#lib-sort button').forEach(b => b.onclick = () => { state.libSort = b.dataset.ls; $$('#lib-sort button').forEach(x => x.classList.toggle('on', x === b)); renderLibrary(); });
function renderLibrary() {
  let owned = state.games.filter(g => g.installed);
  owned = state.libSort === 'az' ? owned.sort((a, b) => a.title.localeCompare(b.title)) : owned.sort((a, b) => (b.lastPlayed || b.installedAt || 0) - (a.lastPlayed || a.installedAt || 0));
  $('#lib-count').textContent = `${owned.length} ${owned.length === 1 ? 'game' : 'games'} installed`;
  const shown = owned.filter(g => !state.libQuery || g.title.toLowerCase().includes(state.libQuery));
  $('#lib-grid').innerHTML = !owned.length
    ? `<div class="empty"><b>Your library is empty</b>Games you download from the store show up here.<br><button class="btn" data-go="market">Browse the store</button></div>`
    : shown.length ? shown.map(g => `
      <div class="card" data-play="${g.id}" title="Launch ${esc(g.title)}">
        <div class="cover">${art(g)}<div class="menu-hint"><button class="btn white sm" data-play="${g.id}">Launch</button></div></div>
        <h4 style="margin-top:12px">${esc(g.title)}</h4>
        <div class="price owned" style="display:flex;justify-content:space-between;align-items:center">${g.updateAvailable ? `<button class="btn primary sm" data-download="${g.id}">Update</button>` : ago(g.lastPlayed)}
          <span class="lib-actions"><button class="icon-btn" title="Show files" data-folder="${g.id}"><svg viewBox="0 0 24 24"><path d="M3 6h6l2 2h10v11H3z"/></svg></button><button class="icon-btn" title="Uninstall" data-uninstall="${g.id}"><svg viewBox="0 0 24 24"><path d="M4 7h16M6 7l1 13h10l1-13M9 7V4h6v3"/></svg></button></span>
        </div>
      </div>`).join('') : `<div class="empty"><b>No results</b>Nothing in your library matches.</div>`;
  $$('#lib-grid .cover > .art').forEach(fill);
}

// ---------- downloads ----------
gv.onDownload(d => {
  state.downloads[d.id] = { ...state.downloads[d.id], pct: d.pct, bytes: d.done, total: d.total, speed: d.speed, finished: false };
  const s = state.downloads[d.id];
  $$(`[data-prog="${d.id}"]`).forEach(el => el.style.width = d.pct * 100 + '%');
  $$(`[data-prog-text="${d.id}"]`).forEach(el => el.textContent = `${fmtBytes(s.bytes)} of ${fmtBytes(s.total)} · ${fmtBytes(s.speed)}/s`);
  $$(`[data-prog-pct="${d.id}"]`).forEach(el => el.textContent = Math.round(d.pct * 100) + '%');
  renderSideDl();
});
function renderSideDl() {
  const act = Object.values(state.downloads).filter(d => !d.finished);
  $('#side-dl').classList.toggle('hidden', !act.length);
  if (!act.length) return;
  const d = act[act.length - 1];
  $('#sd-title').textContent = d.title; $('#sd-pct').textContent = Math.round(d.pct * 100) + '%';
  $('#sd-bar').style.width = d.pct * 100 + '%';
}
function renderDownloads() {
  const ids = Object.keys(state.downloads).reverse();
  $('#dl-list').innerHTML = ids.length ? `<div class="dl-head"><span>Game</span><span>Status</span></div>` + ids.map(id => {
    const d = state.downloads[id], g = state.games.find(x => x.id === id) || { title: d.title };
    return `<div class="dl-item ${d.finished ? 'done' : ''}">
      ${thumb(g)}
      <div class="info">
        <div class="row"><b>${esc(g.title)}</b><span data-prog-pct="${id}">${d.finished ? 'Installed' : Math.round(d.pct * 100) + '%'}</span></div>
        <div class="progress"><i data-prog="${id}" style="width:${d.pct * 100}%"></i></div>
        <div class="row" style="margin:10px 0 0"><span data-prog-text="${id}">${d.finished ? fmtBytes(d.total) : 'Starting…'}</span></div>
      </div>
      ${d.finished ? `<button class="btn white sm" data-play="${id}">Launch</button>` : ''}
    </div>`;
  }).join('') : `<div class="empty"><b>No downloads</b>Downloads you start from the store show up here.</div>`;
}

async function download(id) {
  const g = state.games.find(x => x.id === id);
  if (state.downloads[id] && !state.downloads[id].finished) return;
  state.downloads[id] = { id, pct: 0, bytes: 0, total: g.size, speed: 0, title: g.title, finished: false };
  render(); if (openId() === id) openGame(id);
  try {
    await gv.games.download(id);
    state.downloads[id] = { ...state.downloads[id], pct: 1, finished: true };
    toast(`${g.title} is installed`, 'success');
  } catch (e) { delete state.downloads[id]; toast(e.message, 'error'); }
  await refresh();
  if (openId() === id) openGame(id);
}
async function play(id) {
  const g = state.games.find(x => x.id === id);
  try { await gv.games.play(id); toast(`Launching ${g.title}`); refresh(); } catch (e) { toast(e.message, 'error'); }
}
async function uninstall(id) {
  const g = state.games.find(x => x.id === id);
  if (!confirm(`Uninstall ${g.title}?`)) return;
  await gv.games.uninstall(id); delete state.downloads[id];
  toast(`${g.title} uninstalled`); closeModal(); refresh();
}

// ---------- game page ----------
const openId = () => $('#modal').classList.contains('hidden') ? null : $('#modal').dataset.id;
function openGame(id) {
  const g = state.games.find(x => x.id === id); if (!g) return;
  const d = state.downloads[id];
  const downloading = d && !d.finished;
  $('#modal').dataset.id = id;
  $('#modal-card').innerHTML = `
    <div class="gp-top"><button class="back" data-close><svg viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"/></svg>Store</button></div>
    <h1>${esc(g.title)}</h1>
    <div class="gp-grid">
      <div>
        ${g.coverUrl ? `<div class="gp-hero">${art(g)}</div>` : ''}
        <div class="gp-desc">${esc(g.description || 'No description.')}</div>
      </div>
      <div class="buy">
        <div class="cover">${art(g)}</div>
        <span class="tag">Base Game</span>
        <div class="pr">${g.installed ? 'In Library' : 'Free'}</div>
        ${g.installed ? `${g.updateAvailable && !downloading ? `<button class="btn primary" data-download="${id}">Update to v${g.version}</button>` : ''}${downloading ? `<div class="dl"><div class="row"><span data-prog-text="${id}">Updating…</span><span data-prog-pct="${id}">${Math.round(d.pct * 100)}%</span></div><div class="progress"><i data-prog="${id}" style="width:${d.pct * 100}%"></i></div></div>` : ''}<button class="btn ${g.updateAvailable ? '' : 'primary'}" data-play="${id}">Launch</button><button class="btn" data-uninstall="${id}">Uninstall</button>`
          : downloading ? `<div class="dl"><div class="row"><span data-prog-text="${id}">Starting…</span><span data-prog-pct="${id}">${Math.round(d.pct * 100)}%</span></div><div class="progress"><i data-prog="${id}" style="width:${d.pct * 100}%"></i></div></div>`
          : g.available ? `<button class="btn primary" data-download="${id}">Download</button>`
          : `<button class="btn" disabled>Not available on ${OS[g.platform]}</button><p class="na-note">This game is ${OS[g.platform === 'win' ? 'mac' : 'win']} only for now.</p>`}
        <div class="facts"><div><span>Publisher</span><b>${esc(g.addedBy)}</b></div><div><span>Release date</span><b>${fmtDate(g.addedAt)}</b></div><div><span>Size</span><b>${g.available ? fmtBytes(g.size) : '—'}</b></div><div><span>Platform</span><b class="plats">${['win', 'mac'].filter(k => g.platforms[k]).map(k => OS_ICON[k] + OS[k]).join(' ')}</b></div></div>
        <button class="report-link" data-report-game="${id}">Report a problem with this game</button>
      </div>
    </div>`;
  $$('#modal-card .gp-hero > .art, #modal-card .buy .cover > .art').forEach(fill);
  $('#modal').classList.remove('hidden'); $('#modal').scrollTop = 0;
}
function closeModal() { $('#modal').classList.add('hidden'); }
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeModal(); });

// click delegation
document.addEventListener('click', e => {
  const t = e.target.closest('[data-report-game],[data-ticket],[data-inbox],[data-at],[data-type],[data-act],[data-play],[data-download],[data-uninstall],[data-folder],[data-open],[data-go],[data-close],[data-remove],[data-edit],[data-admin-toggle],[data-feat]');
  if (!t) return;
  const ds = t.dataset;
  if (ds.reportGame) { state.ticketType = 'report'; go('support'); $('#t-game').value = ds.reportGame; $('#t-subject').focus(); }
  else if (ds.ticket) { state.openTicket = state.openTicket === ds.ticket ? null : ds.ticket; if (state.openTicket) gv.reports.markRead(ds.ticket).then(refresh); renderSupport(); }
  else if (ds.inbox) { state.inboxSel = ds.inbox; gv.reports.markRead(ds.inbox).then(refresh); renderInbox(); }
  else if (ds.at) { state.adminTab = ds.at; renderAdmin(); }
  else if (ds.type) { state.ticketType = ds.type; renderSupport(); }
  else if (ds.act) adminAction(ds.act, ds.arg, ds.plat);
  else if (ds.play) play(ds.play);
  else if (ds.download) download(ds.download);
  else if (ds.uninstall) uninstall(ds.uninstall);
  else if (ds.folder) gv.games.showFolder(ds.folder);
  else if (ds.go) go(ds.go);
  else if ('close' in ds) closeModal();
  else if (ds.edit) editGame(ds.edit);
  else if (ds.feat) { state.feat = +ds.feat; renderFeature(); }
  else if (ds.open) openGame(ds.open);
  e.stopPropagation();
}, true);

// ---------- dialog (prompt / confirm) ----------
function ask({ title, text = '', input = null, inputType = 'text', ok = 'OK', danger = false, value = '' }) {
  return new Promise(res => {
    $('#dialog-box').innerHTML = `<h3>${esc(title)}</h3>${text ? `<p>${esc(text)}</p>` : ''}
      ${input != null ? `<div class="field"><input id="dlg-in" type="${inputType}" placeholder="${esc(input)}" value="${esc(value)}"/></div>` : ''}
      <div class="row-end"><button class="btn" id="dlg-no">Cancel</button><button class="btn ${danger ? 'danger' : 'primary'}" id="dlg-ok">${esc(ok)}</button></div>`;
    $('#dialog').classList.remove('hidden');
    const done = v => { $('#dialog').classList.add('hidden'); res(v); };
    $('#dlg-no').onclick = () => done(null);
    $('#dlg-ok').onclick = () => done(input != null ? $('#dlg-in').value : true);
    const inp = $('#dlg-in'); if (inp) { inp.focus(); inp.select(); inp.onkeydown = e => { if (e.key === 'Enter') done(inp.value); }; }
  });
}

// ---------- badges ----------
function renderBadges() {
  const unreadMine = state.tickets.filter(t => t.unreadForUser).length;
  $('#support-count').textContent = unreadMine || '';
  const open = state.inbox.filter(r => r.status === 'open').length;
  $('#admin-count').textContent = state.user?.admin && open ? open : '';
  const ic = $('#inbox-count'); if (ic) ic.textContent = open || '';
}

// ---------- feedback / reports (player side) ----------
function fmtTime(t) { return new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); }
function threadHtml(r) {
  return `<div class="msg"><div class="meta"><b>${esc(r.from)}</b><span>${fmtTime(r.createdAt)}</span></div>${esc(r.message)}</div>` +
    r.replies.map(x => `<div class="msg ${x.staff ? 'staff' : ''}"><div class="meta"><b>${esc(x.from)}${x.staff ? ' · Admin' : ''}</b><span>${fmtTime(x.at)}</span></div>${esc(x.text)}</div>`).join('');
}
function renderSupport() {
  $$('#t-type button').forEach(b => b.classList.toggle('on', b.dataset.type === state.ticketType));
  const cur = $('#t-game').value;
  $('#t-game').innerHTML = `<option value="">None</option>` + state.games.map(g => `<option value="${g.id}">${esc(g.title)}</option>`).join('');
  $('#t-game').value = cur;
  $('#my-tickets').innerHTML = state.tickets.length ? state.tickets.map(r => `
    <div class="ticket">
      <div class="ticket-head" data-ticket="${r.id}">
        <span class="dot ${r.unreadForUser ? '' : 'off'}"></span>
        <div class="info"><b>${esc(r.subject)}</b><small>${r.gameTitle ? esc(r.gameTitle) + ' · ' : ''}${r.replies.length} repl${r.replies.length === 1 ? 'y' : 'ies'} · ${fmtTime(r.updatedAt)}</small></div>
        <span class="pill ${r.type}">${r.type === 'report' ? 'Report' : 'Feedback'}</span>
        <span class="pill ${r.status}">${r.status === 'resolved' ? 'Resolved' : 'Open'}</span>
      </div>
      ${state.openTicket === r.id ? `<div class="thread">${threadHtml(r)}
        <div class="reply-box"><textarea rows="2" id="my-reply" placeholder="Add a reply"></textarea><button class="btn" data-act="myReply" data-arg="${r.id}">Send</button></div></div>` : ''}
    </div>`).join('') : '<p class="muted-p">You haven\'t sent anything yet.</p>';
}
$('#t-send').onclick = async () => {
  try {
    await gv.reports.create({ type: state.ticketType, gameId: $('#t-game').value || null, subject: $('#t-subject').value, message: $('#t-message').value });
    $('#t-subject').value = ''; $('#t-message').value = '';
    toast(state.ticketType === 'report' ? 'Report sent to the admins' : 'Feedback sent to the admins', 'success');
    await refresh();
  } catch (e) { toast(e.message, 'error'); }
};

// ---------- admin ----------
const OS = { win: 'Windows', mac: 'Mac' };
const OS_ICON = {
  win: '<svg viewBox="0 0 24 24" class="os"><path d="M3 5.5l7.5-1v7H3zM11.5 4.3L21 3v8.5h-9.5zM3 12.5h7.5v7L3 18.5zM11.5 12.5H21V21l-9.5-1.3z" fill="currentColor" stroke="none"/></svg>',
  mac: '<svg viewBox="0 0 24 24" class="os"><path d="M16.4 12.6c0-2.4 2-3.5 2-3.6-1.1-1.6-2.8-1.8-3.4-1.8-1.4-.1-2.8.9-3.5.9s-1.8-.8-3-.8c-1.6 0-3 .9-3.8 2.3-1.6 2.8-.4 6.9 1.2 9.1.8 1.1 1.7 2.3 2.8 2.3 1.1 0 1.6-.7 2.9-.7s1.7.7 2.9.7c1.2 0 2-1.1 2.7-2.2.9-1.3 1.2-2.5 1.2-2.6 0 0-2.3-.9-2.3-3.6zM14.2 5.6c.6-.8 1-1.8.9-2.8-.9 0-2 .6-2.6 1.4-.6.7-1.1 1.7-.9 2.7 1 .1 2-.5 2.6-1.3z" fill="currentColor" stroke="none"/></svg>',
};
const SLOT_HINT = { win: '.exe, a .zip of the game, or the game folder', mac: '.dmg, .app, a .zip of the game, or the game folder' };
state.builds = { win: null, mac: null };
function renderSlot(k) {
  const b = state.builds[k];
  $('#slot-' + k).classList.toggle('filled', !!b);
  $('#slot-' + k).innerHTML = `<div class="slot-head">${OS_ICON[k]}<b>${OS[k]} version</b><small>${b ? fmtBytes(b.size) : 'Optional'}</small></div>` + (b
    ? `<div class="slot-path" title="${esc(b.path)}">${esc(b.path)}</div>
       <div class="field"><label>Launch file</label><select data-slot-entry="${k}">${b.candidates.map(c => `<option ${c === b.entry ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></div>
       <div class="slot-btns"><button class="btn sm" data-slot-pick="${k}:file">Change</button><button class="btn sm" data-slot-clear="${k}">Remove</button></div>`
    : `<p class="slot-hint">${SLOT_HINT[k]}</p><div class="slot-btns"><button class="btn sm" data-slot-pick="${k}:file">Choose file</button><button class="btn sm" data-slot-pick="${k}:folder">Choose folder</button></div>`);
}
function resetImport() {
  state.builds = { win: null, mac: null }; state.cover = null;
  renderSlot('win'); renderSlot('mac');
  $('#import-progress').classList.add('hidden');
  $('#import-progress i').style.width = '0'; $('#i-title').value = ''; $('#i-desc').value = '';
  updateCoverPreview();
}
// choose files for one computer type; used by the import form and by "update files" on existing games
async function pickBuild(k, kind) {
  const p = await gv.admin.pick(kind, k); if (!p) return null;
  if (!p.candidates.length) { toast('No launchable file found in that folder (.exe, .dmg, .app, .html …)', 'error'); return null; }
  const pref = k === 'mac' ? /\.(dmg|app)$/i : /\.exe$/i;
  p.entry = p.candidates.find(c => pref.test(c) && !/unins|crash|setup/i.test(c)) || p.candidates[0];
  return p;
}
document.addEventListener('click', async e => {
  const t = e.target.closest('[data-slot-pick],[data-slot-clear]'); if (!t) return;
  if (t.dataset.slotClear) { state.builds[t.dataset.slotClear] = null; renderSlot(t.dataset.slotClear); return; }
  const [k, kind] = t.dataset.slotPick.split(':');
  try {
    const p = await pickBuild(k, kind); if (!p) return;
    state.builds[k] = p; renderSlot(k);
    if (!$('#i-title').value) { $('#i-title').value = p.name.replace(/[_-]+/g, ' '); updateCoverPreview(); }
  } catch (err) { toast(err.message, 'error'); }
});
document.addEventListener('change', e => { const k = e.target.dataset?.slotEntry; if (k && state.builds[k]) state.builds[k].entry = e.target.value; });
function updateCoverPreview() {
  const title = $('#i-title').value || 'Untitled';
  $('#cover-prev').innerHTML = state.cover ? '' : `<div class="ph"><span class="logo"></span><span>${esc(title)}</span></div>`;
  $('#cover-prev').style.backgroundImage = state.cover ? `url('${encodeURI(state.cover.url)}')` : '';
}
$('#i-title').oninput = updateCoverPreview;
$('#pick-cover').onclick = async () => { const c = await gv.admin.pick('cover'); if (c) { state.cover = c; updateCoverPreview(); } };
$('#import-cancel').onclick = resetImport;
gv.onImport(({ pct }) => { $('#import-progress i').style.width = pct * 100 + '%'; });
$('#import-go').onclick = async () => {
  if (!state.builds.win && !state.builds.mac) return toast('Add a Windows or Mac version first', 'error');
  const btn = $('#import-go'); btn.disabled = true; btn.textContent = 'Publishing…';
  $('#import-progress').classList.remove('hidden');
  try {
    const builds = {}; for (const k of ['win', 'mac']) if (state.builds[k]) builds[k] = { source: state.builds[k].path, entry: state.builds[k].entry };
    const g = await gv.admin.import({ builds, title: $('#i-title').value, description: $('#i-desc').value, cover: state.cover?.path });
    toast(`${g.title} added to the store (${Object.keys(builds).map(k => OS[k]).join(' + ')})`, 'success'); resetImport(); await refresh();
  } catch (e) { toast(e.message, 'error'); }
  btn.disabled = false; btn.textContent = 'Publish to Store';
};
$('#open-data').onclick = () => gv.admin.openData();
$('#f-status').onchange = () => renderInbox();
$('#f-type').onchange = () => renderInbox();

function editGame(id) {
  const g = state.games.find(x => x.id === id);
  $('#modal').dataset.id = '';
  $('#modal-card').innerHTML = `
    <div class="gp-top"><button class="back" data-close><svg viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"/></svg>Admin</button></div>
    <h1>Edit ${esc(g.title)}</h1>
    <div style="max-width:620px">
      <div class="field"><label>Title</label><input id="e-title" value="${esc(g.title)}" maxlength="60"/></div>
      <div class="field"><label>Description</label><textarea id="e-desc" rows="7" maxlength="600">${esc(g.description)}</textarea></div>
      <div class="row-end" style="justify-content:flex-start"><button class="btn primary" id="e-save">Save</button><button class="btn" data-close>Cancel</button></div>
    </div>`;
  $('#modal').classList.remove('hidden');
  $('#e-save').onclick = async () => {
    try { await gv.admin.update({ id, title: $('#e-title').value, description: $('#e-desc').value }); toast('Saved', 'success'); closeModal(); refresh(); } catch (e) { toast(e.message, 'error'); }
  };
}

async function adminAction(act, arg, plat) {
  const g = state.games.find(x => x.id === arg);
  try {
    switch (act) {
      // games
      case 'hide': await gv.admin.setHidden({ id: arg, hidden: !g.hidden }); toast(g.hidden ? `${g.title} is visible in the store` : `${g.title} is hidden from players`); break;
      case 'feature': await gv.admin.setFeatured({ id: arg }); toast(`${g.title} is now the featured game`); break;
      case 'cover': { const c = await gv.admin.pick('cover'); if (!c) return; await gv.admin.setCover({ id: arg, cover: c.path }); toast('Cover updated', 'success'); break; }
      case 'clearCover': await gv.admin.setCover({ id: arg, cover: null }); toast('Cover removed'); break;
      case 'files': {
        const k = plat, has = g.platforms[k];
        if (!await ask({ title: `${has ? 'Update' : 'Add'} the ${OS[k]} version of ${g.title}`, text: has ? `${OS[k]} players who installed it will see an Update button.` : `${OS[k]} players will be able to download it.`, ok: k === 'win' ? 'Choose .exe or folder' : 'Choose .dmg, .app or folder' })) return;
        const p = await pickBuild(k, 'file') ; if (!p) return;
        $('#import-progress').classList.remove('hidden'); toast(`Uploading ${OS[k]} files…`);
        await gv.admin.replaceFiles({ id: arg, source: p.path, entry: p.entry, platform: k });
        $('#import-progress').classList.add('hidden');
        toast(`${g.title}: ${OS[k]} version ${has ? 'updated' : 'added'} (launches ${p.entry})`, 'success'); break;
      }
      case 'filesFolder': {
        const k = plat; const p = await pickBuild(k, 'folder'); if (!p) return;
        toast(`Uploading ${OS[k]} files…`);
        await gv.admin.replaceFiles({ id: arg, source: p.path, entry: p.entry, platform: k });
        toast(`${g.title}: ${OS[k]} version saved (launches ${p.entry})`, 'success'); break;
      }
      case 'removeBuild':
        if (!await ask({ title: `Remove the ${OS[plat]} version of ${g.title}?`, text: `${OS[plat]} players won't be able to download it anymore. Anyone who already installed it keeps their copy.`, ok: 'Remove', danger: true })) return;
        await gv.admin.removeBuild({ id: arg, platform: plat }); toast(`${OS[plat]} version removed`); break;
      case 'removeGame':
        if (!await ask({ title: `Remove ${g.title}?`, text: 'It disappears from the store. Players who installed it keep their copy until they uninstall.', ok: 'Remove', danger: true })) return;
        await gv.admin.remove(arg); toast(`${g.title} removed`); break;
      // accounts
      case 'makeAdmin': case 'unAdmin': await gv.admin.setAdmin({ username: arg, admin: act === 'makeAdmin' }); toast(act === 'makeAdmin' ? `${arg} is now an admin` : `${arg} is no longer an admin`, 'success'); break;
      case 'ban': { const reason = await ask({ title: `Ban ${arg}?`, text: 'They will be signed out and can\'t sign in again until unbanned.', input: 'Reason (optional)', ok: 'Ban', danger: true }); if (reason == null) return; await gv.admin.ban({ username: arg, banned: true, reason }); toast(`${arg} banned`); break; }
      case 'unban': await gv.admin.ban({ username: arg, banned: false }); toast(`${arg} unbanned`, 'success'); break;
      case 'resetPw': { const pw = await ask({ title: `New password for ${arg}`, input: 'At least 6 characters', inputType: 'password', ok: 'Set password' }); if (pw == null) return; await gv.admin.resetPassword({ username: arg, password: pw }); toast('Password changed', 'success'); break; }
      case 'rename': { const n = await ask({ title: `Rename ${arg}`, input: 'New username', value: arg, ok: 'Rename' }); if (n == null || n === arg) return; const u = await gv.admin.renameUser({ username: arg, newName: n }); if (state.user.username === arg) { state.user.username = u.username; $('#me-name').textContent = u.username; $('#me-avatar').textContent = u.username[0].toUpperCase(); } toast(`Renamed to ${u.username}`, 'success'); break; }
      case 'deleteUser':
        if (!await ask({ title: `Delete ${arg}?`, text: 'Their account and installed games are removed. This can\'t be undone.', ok: 'Delete account', danger: true })) return;
        await gv.admin.deleteUser(arg); toast(`${arg} deleted`); break;
      // inbox
      case 'resolve': case 'reopen': await gv.reports.setStatus({ id: arg, status: act === 'resolve' ? 'resolved' : 'open' }); toast(act === 'resolve' ? 'Marked resolved' : 'Reopened'); break;
      case 'deleteTicket':
        if (!await ask({ title: 'Delete this message?', text: 'It is removed for you and the sender.', ok: 'Delete', danger: true })) return;
        await gv.reports.remove(arg); state.inboxSel = null; toast('Deleted'); break;
      case 'reply': { const t = $('#admin-reply').value; await gv.reports.reply({ id: arg, text: t }); toast('Reply sent', 'success'); break; }
      case 'myReply': { const t = $('#my-reply').value; await gv.reports.reply({ id: arg, text: t }); toast('Reply sent', 'success'); break; }
      case 'banSender': return adminAction('ban', arg);
      case 'openGame': return openGame(arg);
    }
    await refresh();
  } catch (e) { toast(e.message, 'error'); }
}

function renderInbox() {
  const fs = $('#f-status').value, ft = $('#f-type').value;
  const list = state.inbox.filter(r => (fs === 'all' || r.status === fs) && (ft === 'all' || r.type === ft));
  $('#inbox-items').innerHTML = list.length ? list.map(r => `
    <div class="inbox-item ${r.id === state.inboxSel ? 'on' : ''}" data-inbox="${r.id}">
      <span class="dot ${r.unreadForAdmin ? '' : 'off'}" style="margin-top:6px"></span>
      <div class="info"><b>${esc(r.subject)}</b><small>${esc(r.from)} · ${fmtTime(r.updatedAt)}</small></div>
      <span class="pill ${r.type}" style="align-self:flex-start">${r.type === 'report' ? 'Report' : 'Feedback'}</span>
    </div>`).join('') : '<p class="muted-p">Nothing here.</p>';
  const r = state.inbox.find(x => x.id === state.inboxSel);
  if (!r) { $('#inbox-detail').innerHTML = '<div class="inbox-empty">Select a message</div>'; return; }
  const sender = r.from;
  $('#inbox-detail').innerHTML = `
    <h2>${esc(r.subject)}</h2>
    <div class="d-meta"><span class="pill ${r.type}">${r.type === 'report' ? 'Report' : 'Feedback'}</span><span class="pill ${r.status}">${r.status === 'resolved' ? 'Resolved' : 'Open'}</span>
      <span>from <b style="color:#fff">${esc(sender)}</b></span>${r.gameTitle ? `<span>· about <a style="color:#fff;cursor:pointer;text-decoration:underline" data-act="openGame" data-arg="${r.gameId}">${esc(r.gameTitle)}</a></span>` : ''}</div>
    <div class="d-actions">
      ${r.status === 'open' ? `<button class="btn sm" data-act="resolve" data-arg="${r.id}">Mark resolved</button>` : `<button class="btn sm" data-act="reopen" data-arg="${r.id}">Reopen</button>`}
      <button class="btn sm danger" data-act="deleteTicket" data-arg="${r.id}">Delete</button>
      ${sender !== state.user.username ? `<button class="btn sm danger" data-act="banSender" data-arg="${esc(sender)}">Ban ${esc(sender)}</button>` : ''}
    </div>
    ${threadHtml(r)}
    <div class="reply-box"><textarea rows="3" id="admin-reply" placeholder="Reply to ${esc(sender)}"></textarea><button class="btn primary" data-act="reply" data-arg="${r.id}">Reply</button></div>`;
}

async function renderAdmin() {
  if (!state.user?.admin) return;
  $$('#admin-tabs button').forEach(b => b.classList.toggle('on', b.dataset.at === state.adminTab));
  $$('.atab').forEach(t => t.classList.toggle('hidden', t.id !== 'at-' + state.adminTab));
  let stats = null; try { stats = await gv.admin.stats(); } catch {}
  if (stats) $('#admin-stats').innerHTML = `
    <div class="stat-c"><small>Games</small><b>${stats.games}</b></div>
    <div class="stat-c"><small>Accounts</small><b>${stats.users}</b></div>
    <div class="stat-c"><small>Installs</small><b>${Object.values(stats.installs).reduce((a, b) => a + b, 0)}</b></div>
    <div class="stat-c"><small>Open reports</small><b>${stats.openReports}</b></div>`;
  renderBadges();
  if (state.adminTab === 'inbox') renderInbox();
  if (state.adminTab === 'games') {
    $('#admin-game-count').textContent = state.games.length;
    $('#admin-games').innerHTML = state.games.length ? state.games.map((g, i) => `
      <div class="t-row">${thumb(g)}
        <div class="info"><b>${esc(g.title)}${g.hidden ? '<span class="role hidden-tag">Hidden</span>' : ''}${i === 0 ? '<span class="role">Featured</span>' : ''}</b><small>${stats?.installs[g.id] || 0} installs${g.version > 1 ? ' · v' + g.version : ''}</small>
          <div class="plat-chips" title="">${['win', 'mac'].map(k => { const b = g.builds[k]; return `<span class="pchip ${b ? 'on' : ''}">${OS_ICON[k]}<button title="${b ? `Update the ${OS[k]} files (launches ${esc(b.entry)}, ${fmtBytes(b.size)})` : `Add a ${OS[k]} version`}" data-act="files" data-arg="${g.id}" data-plat="${k}">${b ? OS[k] : `+ ${OS[k]}`}</button>${b ? `<button class="x" title="Upload a folder instead" data-act="filesFolder" data-arg="${g.id}" data-plat="${k}"><svg viewBox="0 0 24 24"><path d="M3 7h6l2 2h10v10H3z"/></svg></button>${g.platforms[k === 'win' ? 'mac' : 'win'] ? `<button class="x" title="Remove the ${OS[k]} version" data-act="removeBuild" data-arg="${g.id}" data-plat="${k}"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>` : ''}` : ''}</span>`; }).join('')}</div></div>
        <div class="acts">
          <button class="icon-btn" title="Edit title & description" data-edit="${g.id}"><svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg></button>
          <button class="icon-btn" title="Change cover" data-act="cover" data-arg="${g.id}"><svg viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="1"/><path d="M4 16l5-5 4 4 3-3 4 4"/></svg></button>
          ${i ? `<button class="icon-btn" title="Make featured" data-act="feature" data-arg="${g.id}"><svg viewBox="0 0 24 24"><path d="M12 4l2.5 5 5.5.8-4 3.9.9 5.5L12 16.6 7.1 19.2l.9-5.5-4-3.9L9.5 9z"/></svg></button>` : ''}
          <button class="icon-btn" title="${g.hidden ? 'Show in store' : 'Hide from store'}" data-act="hide" data-arg="${g.id}"><svg viewBox="0 0 24 24">${g.hidden ? '<path d="M3 3l18 18M10.6 6.1A9 9 0 0 1 21 12a14 14 0 0 1-2.4 3.2M6.6 6.6A14 14 0 0 0 3 12s3.5 6 9 6a8.8 8.8 0 0 0 4.3-1.1"/>' : '<path d="M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6z"/><circle cx="12" cy="12" r="2.5"/>'}</svg></button>
          <button class="icon-btn" title="Remove from store" data-act="removeGame" data-arg="${g.id}"><svg viewBox="0 0 24 24"><path d="M4 7h16M6 7l1 13h10l1-13M9 7V4h6v3"/></svg></button>
        </div>
      </div>`).join('') : '<p class="muted-p">No games yet.</p>';
  }
  if (state.adminTab === 'accounts') {
    try {
      const users = await gv.admin.users();
      const meOwner = users.find(u => u.username === state.user.username)?.owner;
      $('#admin-user-count').textContent = users.length;
      $('#admin-users').innerHTML = users.map(u => {
        const self = u.username === state.user.username;
        const canTouch = !u.owner && !self && (!u.admin || meOwner);
        return `<div class="t-row">
          <div class="avatar">${esc(u.username[0].toUpperCase())}</div>
          <div class="info"><b>${esc(u.username)}${u.owner ? '<span class="role">Owner</span>' : u.admin ? '<span class="role">Admin</span>' : ''}${u.banned ? '<span class="role banned">Banned</span>' : ''}${self ? '<span class="role">You</span>' : ''}</b>
            <small>Joined ${fmtDate(u.created)} · Last sign-in ${u.lastLogin ? fmtDate(u.lastLogin) : '—'}${u.banned && u.banReason ? ' · ' + esc(u.banReason) : ''}</small></div>
          <div class="acts">
            ${meOwner && !u.owner && !u.banned ? `<button class="btn sm" data-act="${u.admin ? 'unAdmin' : 'makeAdmin'}" data-arg="${esc(u.username)}">${u.admin ? 'Remove admin' : 'Make admin'}</button>` : ''}
            ${canTouch || self ? `<button class="btn sm" data-act="rename" data-arg="${esc(u.username)}">Rename</button><button class="btn sm" data-act="resetPw" data-arg="${esc(u.username)}">Reset password</button>` : ''}
            ${canTouch ? `<button class="btn sm ${u.banned ? '' : 'danger'}" data-act="${u.banned ? 'unban' : 'ban'}" data-arg="${esc(u.username)}">${u.banned ? 'Unban' : 'Ban'}</button><button class="btn sm danger" data-act="deleteUser" data-arg="${esc(u.username)}">Delete</button>` : ''}
          </div>
        </div>`;
      }).join('');
    } catch (e) { toast(e.message, 'error'); }
  }
}

// boot
(async () => {
  const s = await gv.auth.status();
  if (s.user) enter(s.user); else showAuth(s);
})();

resetImport();

// ---------- launcher updates ----------
const IS_MAC_APP = gv.platform === 'darwin';
let upd = null, askedUpd = null;
function showUpdate(u) {
  if (!u) return;
  upd = u;
  const pill = $('#upd-pill');
  pill.classList.remove('hidden');
  $('#upd-text').textContent = IS_MAC_APP ? `Update to ${u.version}` : u.ready ? 'Restart to update' : `Downloading ${u.version}…`;
  if ((u.ready || IS_MAC_APP) && askedUpd !== u.version) { askedUpd = u.version; promptUpdate(); }
}
async function promptUpdate() {
  if (!upd) return;
  if (IS_MAC_APP) {
    if (!await ask({ title: 'Update available', text: `Ghost Vault Launcher ${upd.version} is out. Click Update to download it. When it opens, drag Ghost Vault Launcher into Applications and choose Replace.`, ok: 'Update' })) return;
    $('#upd-text').textContent = 'Downloading update…';
    const r = await gv.updates.macDownload();
    $('#upd-bar').style.width = '0';
    if (r.ok) toast('Update downloaded. Drag Ghost Vault Launcher into Applications, choose Replace, then reopen it.', 'success');
    else toast('Opened the download page in your browser: ' + r.error, 'error');
    $('#upd-text').textContent = `Update to ${upd.version}`;
    return;
  }
  if (!upd.ready) return toast(`Version ${upd.version} is still downloading…`);
  if (await ask({ title: 'Update ready', text: `Ghost Vault Launcher ${upd.version} has been downloaded. Restart now to finish updating (takes a few seconds). If you skip it, it installs next time you close the launcher.`, ok: 'Restart now' })) gv.updates.install();
}
$('#upd-pill').onclick = promptUpdate;
gv.updates.onState(showUpdate);
gv.updates.onProgress(({ pct }) => {
  $('#upd-pill').classList.remove('hidden');
  $('#upd-bar').style.width = Math.round(pct * 100) + '%';
  if (!IS_MAC_APP && upd && !upd.ready) $('#upd-text').textContent = `Downloading update ${Math.round(pct * 100)}%`;
});
gv.updates.state().then(s => { $('#app-ver').textContent = 'Version ' + s.version; if (s.pending) showUpdate(s.pending); }).catch(() => {});
