// Ghost Vault Launcher - main process
// Accounts, the store, reports and admin actions live on the shared Ghost Vault server (Supabase).
// Downloaded game files and the "installed" list live on each computer.
const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const { spawn, execFile } = require('child_process');
const run = (cmd, args) => new Promise((res, rej) => execFile(cmd, args, (err, out, errOut) => (err ? rej(new Error(errOut || err.message)) : res(out))));
const { pathToFileURL } = require('url');
const { createClient } = require('@supabase/supabase-js');
const AdmZip = require('adm-zip');

// ---------- server ----------
// The publishable key is meant to ship inside apps; database rules on the server decide what each account can do.
const SERVER_URL = 'https://czrwxikcltmgltfsjtfv.supabase.co';
const SERVER_KEY = 'sb_publishable_qy8LoDaDaT9oamakdNBWog_Qak7hZXm';
const emailFor = u => `${String(u).toLowerCase()}@player.ghostvault.app`;
const PART_SIZE = 45 * 1024 * 1024; // game archives are uploaded in parts under the 50 MB per-file limit

// ---------- local storage ----------
const DATA = (!app.isPackaged && process.env.GV_DATA) || path.join(app.getPath('userData'), 'GhostVault');
const INSTALLS = path.join(DATA, 'installs');
const TMP = path.join(DATA, 'tmp');
const F = { library: path.join(DATA, 'library.json'), auth: path.join(DATA, 'auth.json') };
for (const d of [DATA, INSTALLS, TMP]) fs.mkdirSync(d, { recursive: true });
const readJSON = (f, fallback) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fallback; } };
const writeJSON = (f, v) => fs.writeFileSync(f, JSON.stringify(v, null, 2));

// sign-in is saved to disk only when "Remember me" is ticked
let remember = true;
const memStore = {};
const authStorage = {
  getItem: k => (k in memStore ? memStore[k] : (readJSON(F.auth, {})[k] ?? null)),
  setItem: (k, v) => { memStore[k] = v; const all = readJSON(F.auth, {}); if (remember) all[k] = v; else delete all[k]; writeJSON(F.auth, all); },
  removeItem: k => { delete memStore[k]; const all = readJSON(F.auth, {}); delete all[k]; writeJSON(F.auth, all); },
};
const sb = createClient(SERVER_URL, SERVER_KEY, { auth: { storage: authStorage, persistSession: true, autoRefreshToken: true, detectSessionInUrl: false } });

const LAUNCHABLE = ['.exe', '.html', '.htm', '.bat', '.cmd', '.lnk', '.url', '.jar', '.swf', '.py', '.appref-ms', '.app', '.command', '.sh'];
const IS_MAC = process.platform === 'darwin';
const PLAT = IS_MAC ? 'mac' : 'win'; // this computer's build of each game
const PLAT_NAME = { win: 'Windows', mac: 'Mac' };
let win;
let profile = null; // the signed-in account's profile row

// ---------- helpers ----------
const must = ({ data, error }) => { if (error) throw new Error(friendly(error.message)); return data; };
function friendly(msg = '') {
  if (/fetch failed|network|ENOTFOUND|ECONN/i.test(msg)) return "Can't reach the Ghost Vault server. Check your internet connection.";
  if (/Invalid login credentials/i.test(msg)) return 'Wrong username or password';
  if (/banned/i.test(msg)) return 'This account has been banned';
  if (/JWT|session/i.test(msg)) return 'Your session expired. Sign in again.';
  return msg;
}
async function callFn(name, body) {
  const { data, error } = await sb.functions.invoke(name, { body });
  if (error) {
    let msg = error.message;
    try { const j = await error.context.json(); if (j?.error) msg = j.error; } catch {}
    throw new Error(friendly(msg));
  }
  return data;
}
function publicUser(p) { return p && { id: p.id, username: p.username, admin: p.role !== 'player', owner: p.role === 'owner', banned: p.banned, banReason: p.ban_reason, created: Date.parse(p.created_at), lastLogin: p.last_login ? Date.parse(p.last_login) : null }; }
async function loadProfile() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) { profile = null; return null; }
  const { data, error } = await sb.from('profiles').select('*').eq('id', session.user.id).maybeSingle();
  if (error) throw new Error(friendly(error.message));
  if (!data || data.banned) { await sb.auth.signOut(); profile = null; if (data?.banned) throw new Error('This account has been banned' + (data.ban_reason ? ': ' + data.ban_reason : '')); return null; }
  profile = data; return data;
}
async function requireUser() { const p = profile || await loadProfile(); if (!p) throw new Error('Not signed in'); return p; }
async function requireAdmin() { const p = await requireUser(); if (p.role === 'player') throw new Error('Admins only'); return p; }
const myLib = () => readJSON(F.library, {})[profile?.id] || {};
function saveLib(fn) { const all = readJSON(F.library, {}); all[profile.id] = all[profile.id] || {}; fn(all[profile.id]); writeJSON(F.library, all); }

function decorate(g) {
  const rec = myLib()[g.id];
  const build = g[PLAT];
  return {
    id: g.id, title: g.title, description: g.description, hidden: g.hidden, version: g.version,
    platform: PLAT, available: !!build, platforms: { win: !!g.win, mac: !!g.mac },
    builds: { win: g.win && { entry: g.win.entry, size: g.win.size, version: g.win.version }, mac: g.mac && { entry: g.mac.entry, size: g.mac.size, version: g.mac.version } },
    entry: (build || g.win || g.mac)?.entry, size: (build || g.win || g.mac)?.size || 0,
    addedBy: g.added_by_name, addedAt: Date.parse(g.created_at), updatedAt: Date.parse(g.updated_at),
    coverUrl: g.cover_path ? sb.storage.from('covers').getPublicUrl(g.cover_path).data.publicUrl : null,
    installed: !!rec, installedAt: rec?.installedAt, lastPlayed: rec?.lastPlayed, updateAvailable: !!rec && !!build && (rec.version || 1) < build.version,
  };
}

async function walk(dir) {
  const out = [];
  for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...await walk(p)); else out.push(p);
  }
  return out;
}
async function sizeOf(p) { const st = await fsp.stat(p); if (!st.isDirectory()) return st.size; let t = 0; for (const f of await walk(p)) t += (await fsp.stat(f)).size; return t; }

// zip a game (file, folder, .app or .dmg) and upload it in parts under `prefix`; returns the build record
async function uploadGame(prefix, version, source, entry, onPct) {
  const st = await fsp.stat(source);
  let buf, size;
  if (isZip(source)) { // a zipped build is uploaded as it is and unpacked on the player's computer
    buf = await fsp.readFile(source);
    size = zipInfo(source).size;
  } else {
    const zip = new AdmZip();
    if (st.isDirectory() && path.basename(source) === entry) zip.addLocalFolder(source, entry); // single .app bundle
    else if (st.isDirectory()) zip.addLocalFolder(source);
    else zip.addLocalFile(source);
    onPct(0.02);
    buf = await zip.toBufferPromise();
  }
  const parts = Math.max(1, Math.ceil(buf.length / PART_SIZE));
  for (let i = 0; i < parts; i++) {
    const chunk = buf.subarray(i * PART_SIZE, Math.min(buf.length, (i + 1) * PART_SIZE));
    must(await sb.storage.from('game-files').upload(`${prefix}/part-${String(i).padStart(3, '0')}`, chunk, { contentType: 'application/octet-stream', upsert: true }));
    onPct(0.05 + 0.95 * (i + 1) / parts);
  }
  return { entry, prefix, version, parts, zipSize: buf.length, size: size ?? await sizeOf(source) };
}
const isZip = f => /\.zip$/i.test(f) && fs.statSync(f).isFile();
// list what is inside a .zip build: launchable files (and .app bundles), file count, unpacked size
function zipInfo(file) {
  const entries = new AdmZip(file).getEntries().filter(e => !e.isDirectory && !/(^|\/)__MACOSX\//.test(e.entryName));
  const names = entries.map(e => e.entryName);
  const candidates = names.filter(f => [...LAUNCHABLE, '.dmg'].includes(path.extname(f).toLowerCase()) && !/\.app\//i.test(f));
  candidates.push(...new Set(names.map(f => (f.match(/^(.*?\.app)\//i) || [])[1]).filter(Boolean)));
  candidates.sort((a, b) => (a.split('/').length - b.split('/').length) || (path.extname(a) === '.exe' ? -1 : 1));
  return { candidates, fileCount: entries.length, size: entries.reduce((t, e) => t + e.header.size, 0) };
}
async function removeBuildFiles(b) {
  if (!b) return;
  const paths = Array.from({ length: b.parts }, (_, i) => `${b.prefix}/part-${String(i).padStart(3, '0')}`);
  if (paths.length) await sb.storage.from('game-files').remove(paths);
}
const normEntry = (source, entry) => (entry || path.basename(source)).split(path.sep).join('/');
async function uploadCover(id, file) {
  const p = `${id}/${Date.now()}${path.extname(file).toLowerCase()}`;
  const ext = path.extname(file).toLowerCase().slice(1);
  must(await sb.storage.from('covers').upload(p, await fsp.readFile(file), { contentType: `image/${ext === 'jpg' ? 'jpeg' : ext}`, upsert: true }));
  return p;
}

// ---------- window ----------
function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 800, minWidth: 980, minHeight: 640,
    backgroundColor: '#101014', show: false,
    ...(IS_MAC ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 14 } } : { frame: false }),
    icon: path.join(__dirname, 'build', 'icon.png'),
    title: 'Ghost Vault Launcher',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false },
  });
  win.loadFile(path.join(__dirname, 'src', 'index.html'));
  win.once('ready-to-show', () => win.show());
  // dev helper: GV_SHOT=out.png saves a screenshot after load, then quits
  if (!app.isPackaged && process.env.GV_SHOT) win.webContents.once('did-finish-load', () => setTimeout(async () => {
    if (process.env.GV_JS) await win.webContents.executeJavaScript(process.env.GV_JS).catch(e => console.error(e));
    setTimeout(async () => { fs.writeFileSync(process.env.GV_SHOT, (await win.capturePage()).toPNG()); app.quit(); }, Number(process.env.GV_WAIT || 1500));
  }, 800));
}
app.whenReady().then(() => { createWindow(); setupUpdates(); });

// ---------- launcher auto-updates (from the GitHub repo's Releases page) ----------
// Windows: downloads in the background, then asks to restart. Mac (unsigned): tells the player, downloads the new .dmg and opens it.
const RELEASES = 'https://github.com/Hiajs/Ghost-Vault-Laucher/releases';
let pendingUpdate = null;
function setupUpdates() {
  if (!app.isPackaged) return;
  const { autoUpdater } = require('electron-updater');
  autoUpdater.autoDownload = !IS_MAC;
  autoUpdater.autoInstallOnAppQuit = !IS_MAC;
  autoUpdater.on('update-available', info => {
    pendingUpdate = { version: info.version, ready: false };
    if (IS_MAC) win?.webContents.send('update:state', pendingUpdate);
  });
  autoUpdater.on('download-progress', p => { if (!IS_MAC) win?.webContents.send('update:progress', { pct: p.percent / 100 }); });
  autoUpdater.on('update-downloaded', info => { pendingUpdate = { version: info.version, ready: true }; win?.webContents.send('update:state', pendingUpdate); });
  autoUpdater.on('error', err => console.error('update check failed:', err?.message));
  const check = () => autoUpdater.checkForUpdates().catch(() => {});
  setTimeout(check, 5000);
  setInterval(check, 30 * 60 * 1000);
  ipcMain.handle('update:install', () => { if (!IS_MAC && pendingUpdate?.ready) setImmediate(() => autoUpdater.quitAndInstall(true, true)); return true; });
}
ipcMain.handle('update:state', () => ({ version: app.getVersion(), pending: pendingUpdate }));
// Mac: download the new .dmg into Downloads and open it, so the player only has to drag it into Applications
ipcMain.handle('update:macDownload', async () => {
  try {
    if (!pendingUpdate) throw new Error('No update found');
    const name = `GhostVaultLauncher-${pendingUpdate.version}.dmg`;
    const res = await fetch(`${RELEASES}/download/v${pendingUpdate.version}/${name}`);
    if (!res.ok) throw new Error('Download failed (' + res.status + ')');
    const total = Number(res.headers.get('content-length')) || 0;
    const file = path.join(app.getPath('downloads'), name);
    const out = fs.createWriteStream(file);
    const reader = res.body.getReader(); let got = 0, last = 0;
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      got += value.length;
      if (!out.write(Buffer.from(value))) await new Promise(r => out.once('drain', r));
      if (total && Date.now() - last > 150) { last = Date.now(); win?.webContents.send('update:progress', { pct: got / total }); }
    }
    await new Promise((r, j) => out.end(e => (e ? j(e) : r())));
    await shell.openPath(file);
    return { ok: true };
  } catch (e) { shell.openExternal(`${RELEASES}/latest`); return { ok: false, error: friendly(e.message) }; }
});
app.on('window-all-closed', () => app.quit());

const handle = (ch, fn) => ipcMain.handle(ch, async (e, ...a) => {
  try { return { ok: true, data: await fn(...a) }; } catch (err) { return { ok: false, error: friendly(err.message) }; }
});
ipcMain.on('win:min', () => win.minimize());
ipcMain.on('win:max', () => (win.isMaximized() ? win.unmaximize() : win.maximize()));
ipcMain.on('win:close', () => win.close());

// ---------- auth ----------
handle('auth:status', async () => {
  let user = null, hasUsers = true;
  try { user = publicUser(await loadProfile()); } catch {}
  try { const { data } = await sb.rpc('has_accounts'); hasUsers = !!data; } catch {}
  return { user, hasUsers };
});
handle('auth:register', async ({ username, password, remember: r }) => {
  remember = !!r;
  await callFn('signup', { username, password });
  must(await sb.auth.signInWithPassword({ email: emailFor(String(username).trim()), password }));
  await sb.rpc('touch_login');
  return publicUser(await loadProfile());
});
handle('auth:login', async ({ username, password, remember: r }) => {
  remember = !!r;
  must(await sb.auth.signInWithPassword({ email: emailFor(String(username || '').trim()), password: String(password || '') }));
  const p = await loadProfile();
  if (!p) throw new Error('Wrong username or password');
  await sb.rpc('touch_login');
  return publicUser(p);
});
handle('auth:logout', async () => { await sb.auth.signOut(); profile = null; return true; });

// ---------- store ----------
handle('games:list', async () => {
  await requireUser();
  await loadProfile(); // picks up role changes / bans made by admins
  if (!profile) throw new Error('This account has been banned');
  const rows = must(await sb.from('games').select('*').eq('ready', true).order('featured_at', { ascending: false, nullsFirst: false }).order('created_at', { ascending: false }));
  return rows.map(decorate);
});
handle('me', async () => publicUser(await requireUser()));

// ---------- admin: games ----------
handle('admin:pick', async (kind, plat) => {
  await requireAdmin();
  const fileFilters = plat === 'mac' ? [{ name: 'Mac game (.dmg, .app, .zip)', extensions: ['dmg', 'app', 'zip', 'html', 'htm', 'command', 'sh', 'jar'] }, { name: 'All files', extensions: ['*'] }]
    : plat === 'win' ? [{ name: 'Windows game (.exe, .zip)', extensions: ['exe', 'zip', 'html', 'htm', 'bat', 'cmd', 'jar', 'url', 'lnk'] }, { name: 'All files', extensions: ['*'] }] : undefined;
  const opts = kind === 'folder' ? { title: `Choose the ${PLAT_NAME[plat] || ''} game folder`.replace('  ', ' '), properties: ['openDirectory'] }
    : kind === 'cover' ? { title: 'Choose a cover image', properties: ['openFile'], filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }] }
    : { title: `Choose the ${PLAT_NAME[plat] || ''} game file`.replace('  ', ' '), properties: ['openFile'], filters: fileFilters };
  const r = await dialog.showOpenDialog(win, opts);
  if (r.canceled || !r.filePaths[0]) return null;
  const p = r.filePaths[0];
  if (kind === 'cover') return { path: p, url: pathToFileURL(p).href };
  if (kind === 'folder' && /\.app$/i.test(p)) return { path: p, kind, name: path.basename(p, '.app'), candidates: [path.basename(p)], fileCount: (await walk(p)).length, size: await sizeOf(p) };
  if (kind === 'folder') {
    const files = (await walk(p)).map(f => path.relative(p, f));
    const candidates = files.filter(f => [...LAUNCHABLE, '.dmg'].includes(path.extname(f).toLowerCase()) && !/\.app[\\/]/i.test(f));
    candidates.push(...new Set(files.map(f => (f.match(/^(.*?\.app)[\\/]/i) || [])[1]).filter(Boolean)));
    candidates.sort((a, b) => (a.split(/[\\/]/).length - b.split(/[\\/]/).length) || (path.extname(a) === '.exe' ? -1 : 1));
    return { path: p, kind, name: path.basename(p), candidates, fileCount: files.length, size: await sizeOf(p) };
  }
  if (isZip(p)) { const z = zipInfo(p); return { path: p, kind, zip: true, name: path.basename(p, '.zip').replace(/[-_. ]*(windows|win|mac|macos|osx|x64|x86|arm64|universal|\d+(\.\d+)+)\b/gi, ''), ...z }; }
  return { path: p, kind, name: path.basename(p, path.extname(p)), candidates: [path.basename(p)], fileCount: /\.app$/i.test(p) ? (await walk(p)).length : 1, size: await sizeOf(p) };
});

// builds: { win: { source, entry }, mac: { source, entry } } - at least one
handle('admin:import', async ({ builds = {}, title, description, cover }) => {
  const admin = await requireAdmin();
  const plats = ['win', 'mac'].filter(k => builds[k]?.source);
  if (!plats.length) throw new Error('Add a Windows or Mac version first');
  for (const k of plats) if (!fs.existsSync(builds[k].source)) throw new Error(`The ${PLAT_NAME[k]} files could not be found`);
  if (!String(title || '').trim()) throw new Error('Give the game a title');
  const row = must(await sb.from('games').insert({ title: String(title).trim().slice(0, 60), description: String(description || '').trim().slice(0, 600), added_by: admin.id, added_by_name: admin.username }).select().single());
  const done = {};
  try {
    for (const [n, k] of plats.entries()) {
      const b = builds[k];
      done[k] = await uploadGame(`${row.id}/${k}/v1`, 1, b.source, normEntry(b.source, b.entry), pct => win.webContents.send('import:progress', { id: row.id, platform: k, pct: (n + pct) / plats.length }));
    }
    const cover_path = cover && fs.existsSync(cover) ? await uploadCover(row.id, cover) : null;
    return decorate(must(await sb.from('games').update({ ...done, cover_path, ready: true, updated_at: new Date().toISOString() }).eq('id', row.id).select().single()));
  } catch (e) {
    for (const b of Object.values(done)) await removeBuildFiles(b).catch(() => {});
    await sb.from('games').delete().eq('id', row.id);
    throw e;
  }
});
handle('admin:update', async ({ id, title, description }) => {
  await requireAdmin();
  const patch = { updated_at: new Date().toISOString() };
  if (title != null && String(title).trim()) patch.title = String(title).trim().slice(0, 60);
  if (description != null) patch.description = String(description).trim().slice(0, 600);
  return decorate(must(await sb.from('games').update(patch).eq('id', id).select().single()));
});
handle('admin:remove', async (id) => {
  await requireAdmin();
  const g = must(await sb.from('games').select('*').eq('id', id).single());
  await removeBuildFiles(g.win).catch(() => {});
  await removeBuildFiles(g.mac).catch(() => {});
  if (g.cover_path) await sb.storage.from('covers').remove([g.cover_path]).catch(() => {});
  must(await sb.from('games').delete().eq('id', id));
  return true;
});
handle('admin:setHidden', async ({ id, hidden }) => { await requireAdmin(); must(await sb.from('games').update({ hidden: !!hidden }).eq('id', id)); return true; });
handle('admin:setFeatured', async ({ id }) => { await requireAdmin(); must(await sb.from('games').update({ featured_at: new Date().toISOString() }).eq('id', id)); return true; });
handle('admin:setCover', async ({ id, cover }) => {
  await requireAdmin();
  const g = must(await sb.from('games').select('cover_path').eq('id', id).single());
  const cover_path = cover ? await uploadCover(id, cover) : null;
  must(await sb.from('games').update({ cover_path }).eq('id', id));
  if (g.cover_path) await sb.storage.from('covers').remove([g.cover_path]).catch(() => {});
  return true;
});
// add or replace one computer type's build of a game
handle('admin:replaceFiles', async ({ id, source, entry, platform }) => {
  await requireAdmin();
  if (!['win', 'mac'].includes(platform)) throw new Error('Pick Windows or Mac');
  if (!source || !fs.existsSync(source)) throw new Error('Pick the game files first');
  const g = must(await sb.from('games').select('*').eq('id', id).single());
  const v = g.version + 1;
  const b = await uploadGame(`${id}/${platform}/v${v}`, v, source, normEntry(source, entry), pct => win.webContents.send('import:progress', { id, platform, pct }));
  must(await sb.from('games').update({ version: v, [platform]: b, updated_at: new Date().toISOString() }).eq('id', id));
  await removeBuildFiles(g[platform]).catch(() => {});
  return true;
});
handle('admin:removeBuild', async ({ id, platform }) => {
  await requireAdmin();
  const g = must(await sb.from('games').select('*').eq('id', id).single());
  const other = platform === 'win' ? 'mac' : 'win';
  if (!g[platform]) return true;
  if (!g[other]) throw new Error(`That's the only version of ${g.title}. Remove the game instead.`);
  must(await sb.from('games').update({ [platform]: null, updated_at: new Date().toISOString() }).eq('id', id));
  await removeBuildFiles(g[platform]).catch(() => {});
  return true;
});
handle('admin:stats', async () => { await requireAdmin(); return must(await sb.rpc('admin_stats')); });
handle('admin:openData', async () => { await requireAdmin(); shell.openPath(DATA); return true; });

// ---------- admin: accounts ----------
async function idOf(username) {
  const p = must(await sb.from('profiles').select('id').eq('username', username).maybeSingle());
  if (!p) throw new Error('User not found'); return p.id;
}
handle('admin:users', async () => {
  await requireAdmin();
  return must(await sb.from('profiles').select('*').order('created_at')).map(publicUser);
});
handle('admin:setAdmin', async ({ username, admin }) => { await requireAdmin(); return callFn('admin-users', { action: 'setRole', userId: await idOf(username), role: admin ? 'admin' : 'player' }); });
handle('admin:ban', async ({ username, banned, reason }) => { await requireAdmin(); return callFn('admin-users', { action: 'ban', userId: await idOf(username), banned, reason }); });
handle('admin:resetPassword', async ({ username, password }) => { await requireAdmin(); return callFn('admin-users', { action: 'resetPassword', userId: await idOf(username), password }); });
handle('admin:renameUser', async ({ username, newName }) => {
  await requireAdmin();
  const r = await callFn('admin-users', { action: 'rename', userId: await idOf(username), username: newName });
  if (profile?.username === username) await loadProfile();
  return { username: r.username };
});
handle('admin:deleteUser', async (username) => { await requireAdmin(); return callFn('admin-users', { action: 'delete', userId: await idOf(username) }); });

// ---------- reports & feedback ----------
const ticket = r => ({
  id: r.id, type: r.type, subject: r.subject, message: r.message, gameId: r.game_id, gameTitle: r.game_title, from: r.username,
  createdAt: Date.parse(r.created_at), updatedAt: Date.parse(r.updated_at), status: r.status, unreadForAdmin: r.unread_admin, unreadForUser: r.unread_user,
  replies: (r.report_replies || []).sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)).map(x => ({ from: x.username, staff: x.staff, text: x.body, at: Date.parse(x.created_at) })),
});
handle('reports:create', async ({ type, subject, message, gameId }) => {
  await requireUser();
  if (!String(subject || '').trim()) throw new Error('Add a subject');
  if (!String(message || '').trim()) throw new Error('Write a message');
  return must(await sb.rpc('create_report', { p_type: type, p_subject: String(subject).slice(0, 120), p_message: String(message).slice(0, 3000), p_game: gameId || null }));
});
handle('reports:mine', async () => { const p = await requireUser(); return must(await sb.from('reports').select('*, report_replies(*)').eq('user_id', p.id).order('updated_at', { ascending: false })).map(ticket); });
handle('reports:list', async () => { await requireAdmin(); return must(await sb.from('reports').select('*, report_replies(*)').order('updated_at', { ascending: false })).map(ticket); });
handle('reports:reply', async ({ id, text }) => { await requireUser(); if (!String(text || '').trim()) throw new Error('Write a reply'); must(await sb.rpc('reply_report', { p_id: id, p_body: String(text).slice(0, 3000) })); return true; });
handle('reports:markRead', async (id) => { await requireUser(); must(await sb.rpc('mark_report_read', { p_id: id })); return true; });
handle('reports:setStatus', async ({ id, status }) => { await requireAdmin(); must(await sb.rpc('set_report_status', { p_id: id, p_status: status })); return true; });
handle('reports:delete', async (id) => { await requireAdmin(); must(await sb.rpc('delete_report', { p_id: id })); return true; });

// ---------- download / library / play ----------
const downloading = new Set();
// Mac: a .dmg is opened and the .app inside is copied into the install folder; files zipped on Windows lose their
// "can run" flag, so it is put back on the app's program files and on scripts
async function prepareMacInstall(dest, entry) {
  if (/\.dmg$/i.test(entry)) {
    const dmg = path.join(dest, ...entry.split('/'));
    const mnt = path.join(TMP, 'mnt-' + Date.now());
    await fsp.mkdir(mnt, { recursive: true });
    await run('hdiutil', ['attach', dmg, '-nobrowse', '-readonly', '-noautoopen', '-mountpoint', mnt]);
    try {
      const app = (await fsp.readdir(mnt)).find(n => /\.app$/i.test(n));
      if (!app) throw new Error('No app was found inside the .dmg');
      await run('ditto', [path.join(mnt, app), path.join(dest, app)]);
      entry = app;
    } finally {
      await run('hdiutil', ['detach', mnt, '-force']).catch(() => {});
      await fsp.rm(mnt, { recursive: true, force: true }).catch(() => {});
    }
    await fsp.rm(dmg, { force: true });
  }
  for (const f of await walk(dest)) if (/\.app\/Contents\/MacOS\//.test(f) || /\.(sh|command)$/i.test(f)) await fsp.chmod(f, 0o755).catch(() => {});
  await run('xattr', ['-dr', 'com.apple.quarantine', dest]).catch(() => {});
  return entry;
}
handle('game:download', async (id) => {
  const u = await requireUser();
  const g = must(await sb.from('games').select('*').eq('id', id).maybeSingle());
  if (!g || !g.ready) throw new Error('Game not found');
  const build = g[PLAT];
  if (!build) throw new Error(`${g.title} isn't available on ${PLAT_NAME[PLAT]} yet`);
  if (downloading.has(id)) throw new Error('Already downloading');
  downloading.add(id);
  const zipPath = path.join(TMP, `${id}-${Date.now()}.zip`);
  try {
    const out = fs.createWriteStream(zipPath);
    const total = build.zipSize || 1; let done = 0, last = 0; const start = Date.now();
    const send = () => { const now = Date.now(); if (now - last > 80) { last = now; win.webContents.send('download:progress', { id, done: Math.min(done, total), total, pct: Math.min(0.97 * done / total, 0.97), speed: done / Math.max((now - start) / 1000, 0.001) }); } };
    for (let i = 0; i < build.parts; i++) {
      const { signedUrl } = must(await sb.storage.from('game-files').createSignedUrl(`${build.prefix}/part-${String(i).padStart(3, '0')}`, 600));
      const res = await fetch(signedUrl);
      if (!res.ok) throw new Error('Download failed (' + res.status + ')');
      const reader = res.body.getReader();
      for (;;) {
        const { done: end, value } = await reader.read();
        if (end) break;
        done += value.length;
        if (!out.write(Buffer.from(value))) await new Promise(r => out.once('drain', r));
        send();
      }
    }
    await new Promise((res, rej) => out.end(err => (err ? rej(err) : res())));
    const dest = path.join(INSTALLS, u.id, id);
    await fsp.rm(dest, { recursive: true, force: true });
    await fsp.mkdir(dest, { recursive: true });
    new AdmZip(zipPath).extractAllTo(dest, true, true);
    let entry = build.entry;
    if (IS_MAC) entry = await prepareMacInstall(dest, entry);
    win.webContents.send('download:progress', { id, done: total, total, pct: 1, speed: 0 });
    saveLib(l => { l[id] = { installedAt: Date.now(), path: dest, entry, version: build.version, lastPlayed: l[id]?.lastPlayed }; });
    await sb.from('installs').upsert({ user_id: u.id, game_id: id, installed_at: new Date().toISOString() });
    return decorate(g);
  } finally {
    downloading.delete(id);
    await fsp.rm(zipPath, { force: true }).catch(() => {});
  }
});
handle('game:uninstall', async (id) => {
  const u = await requireUser();
  saveLib(l => { delete l[id]; });
  await fsp.rm(path.join(INSTALLS, u.id, id), { recursive: true, force: true });
  await sb.from('installs').delete().eq('user_id', u.id).eq('game_id', id);
  return true;
});
handle('game:play', async (id) => {
  await requireUser();
  const rec = myLib()[id];
  if (!rec) throw new Error('Download the game first');
  const exe = path.join(rec.path, ...(rec.entry || '').split('/'));
  if (!rec.entry || !fs.existsSync(exe)) throw new Error('Game files are missing - try reinstalling');
  const ext = path.extname(exe).toLowerCase();
  if (IS_MAC && ext === '.app') spawn('open', [exe], { detached: true, stdio: 'ignore' }).unref();
  else if (IS_MAC && (ext === '.sh' || ext === '.command')) { try { await fsp.chmod(exe, 0o755); } catch {} spawn('open', ['-a', 'Terminal', exe], { detached: true, stdio: 'ignore' }).unref(); }
  else if (!IS_MAC && ext === '.exe') {
    const child = spawn(exe, [], { cwd: path.dirname(exe), detached: true, stdio: 'ignore' });
    child.on('error', err => win.webContents.send('toast', { type: 'error', text: 'Could not start: ' + err.message }));
    child.unref();
  } else { const err = await shell.openPath(exe); if (err) throw new Error(err); }
  saveLib(l => { if (l[id]) l[id].lastPlayed = Date.now(); });
  return true;
});
handle('game:showFolder', async (id) => { await requireUser(); const rec = myLib()[id]; if (rec) shell.openPath(rec.path); return true; });
