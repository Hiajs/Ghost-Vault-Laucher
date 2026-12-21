const { contextBridge, ipcRenderer } = require('electron');

const call = async (ch, ...a) => {
  const r = await ipcRenderer.invoke(ch, ...a);
  if (!r.ok) throw new Error(r.error);
  return r.data;
};
const on = (ch, fn) => ipcRenderer.on(ch, (_e, d) => fn(d));

contextBridge.exposeInMainWorld('gv', {
  platform: process.platform,
  updates: {
    state: () => ipcRenderer.invoke('update:state'),
    install: () => ipcRenderer.invoke('update:install'),
    macDownload: () => ipcRenderer.invoke('update:macDownload'),
    onState: fn => on('update:state', fn),
    onProgress: fn => on('update:progress', fn),
  },
  win: { min: () => ipcRenderer.send('win:min'), max: () => ipcRenderer.send('win:max'), close: () => ipcRenderer.send('win:close'), onState: fn => on('win:state', fn) },
  auth: {
    status: () => call('auth:status'),
    register: p => call('auth:register', p),
    login: p => call('auth:login', p),
    logout: () => call('auth:logout'),
  },
  games: {
    list: () => call('games:list'),
    download: id => call('game:download', id),
    uninstall: id => call('game:uninstall', id),
    play: id => call('game:play', id),
    showFolder: id => call('game:showFolder', id),
  },
  admin: {
    pick: (kind, plat) => call('admin:pick', kind, plat),
    import: p => call('admin:import', p),
    update: p => call('admin:update', p),
    remove: id => call('admin:remove', id),
    users: () => call('admin:users'),
    setAdmin: p => call('admin:setAdmin', p),
    openData: () => call('admin:openData'),
    ban: p => call('admin:ban', p),
    resetPassword: p => call('admin:resetPassword', p),
    renameUser: p => call('admin:renameUser', p),
    deleteUser: u => call('admin:deleteUser', u),
    setHidden: p => call('admin:setHidden', p),
    setFeatured: p => call('admin:setFeatured', p),
    setCover: p => call('admin:setCover', p),
    replaceFiles: p => call('admin:replaceFiles', p),
    removeBuild: p => call('admin:removeBuild', p),
    stats: () => call('admin:stats'),
  },
  reports: {
    create: p => call('reports:create', p),
    mine: () => call('reports:mine'),
    markRead: id => call('reports:markRead', id),
    reply: p => call('reports:reply', p),
    list: () => call('reports:list'),
    setStatus: p => call('reports:setStatus', p),
    remove: id => call('reports:delete', id),
  },
  onDownload: fn => on('download:progress', fn),
  onImport: fn => on('import:progress', fn),
  onToast: fn => on('toast', fn),
});
