const { app, BrowserWindow, ipcMain, Notification } = require('electron');
const path = require('path');

let mainWindow = null;

const runtimeConfig = {
  coreEngineUrl: process.env.CORE_ENGINE_URL || 'http://localhost:3000',
  actorId: process.env.DUKAANMITRA_ACTOR_ID || 'founder_super_admin',
  actorRole: process.env.DUKAANMITRA_ACTOR_ROLE || 'super_admin',
  storeId: process.env.DUKAANMITRA_STORE_ID || '',
};

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 900,
    minHeight: 600,
    title: 'DukaanMitra OS — Operator Approval Console',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

ipcMain.handle('desktop:get-config', () => runtimeConfig);

ipcMain.handle('desktop:update-config', (_event, patch) => {
  Object.assign(runtimeConfig, patch || {});
  return runtimeConfig;
});

ipcMain.handle('desktop:notify-approval', (_event, payload) => {
  if (!Notification.isSupported()) return { shown: false };
  const notif = new Notification({
    title: payload?.title || 'DukaanMitra Approval Required',
    body: payload?.body || 'A new pending approval requires your review.',
  });
  notif.on('click', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
      mainWindow.webContents.send('desktop:focus-approval', { proposalId: payload?.proposalId });
    }
  });
  notif.show();
  return { shown: true };
});

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
