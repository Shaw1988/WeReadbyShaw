// 主进程：创建窗口、加载网页版、注入样式与脚本、注册快捷键
const { app, BrowserWindow, Menu, shell, ipcMain, dialog } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

// 这台机器上 Chromium 的 GPU 沙箱会导致进程直接崩溃（0xC0000005），
// 关闭 GPU 沙箱即可正常启动；渲染进程的沙箱不受影响。
app.commandLine.appendSwitch('disable-gpu-sandbox');

// 开发期开放调试端口，便于检查页面结构；打包后不开启
if (!app.isPackaged) {
  app.commandLine.appendSwitch('remote-debugging-port', '9222');
}

// 这台机器的显卡驱动与 Chromium 不兼容，硬件加速会导致滚动卡顿、闪退。
// 改用 CPU 软件渲染：阅读页面对性能要求不高，反而更稳定流畅。
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-features', 'Vulkan');
// 网页缓存限制为 64MB，避免长期使用后数据目录无限膨胀。
app.commandLine.appendSwitch('disk-cache-size', String(64 * 1024 * 1024));

// 数据目录：打包后在 exe 同级目录建 data 文件夹，登录态与缓存都放里面；
// 开发时仍然放项目内的 .userdata。
// 若 exe 所在目录不可写（例如放在 Program Files 或只读盘），回退到系统用户目录，
// 保证别人拿到这个单文件也能直接打开使用。
const EXE_DIR = process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(process.execPath);

function resolveDataDir() {
  if (process.env.WR_DATA_DIR) return process.env.WR_DATA_DIR;
  if (!app.isPackaged) return path.join(__dirname, '..', '.userdata');

  const portableDir = path.join(EXE_DIR, 'data');
  try {
    fs.mkdirSync(portableDir, { recursive: true });
    fs.accessSync(portableDir, fs.constants.W_OK);

    // 写一个探针文件，确认真的可写（部分网络盘 mkdir 会成功但写入失败）
    const probe = path.join(portableDir, '.write-test');
    fs.writeFileSync(probe, '1');
    fs.unlinkSync(probe);

    return portableDir;
  } catch {
    return app.getPath('userData');
  }
}

const DATA_DIR = resolveDataDir();

try {
  fs.mkdirSync(DATA_DIR, { recursive: true });
} catch {}

app.setPath('userData', DATA_DIR);

// ---------------- 读书笔记存储 ----------------
// 每本书一个 JSON，放在 data/notes 下；随程序目录走，便携/安装都能跟着迁移。
const NOTES_DIR = path.join(DATA_DIR, 'notes');

function safeBookId(id) {
  return String(id || '').replace(/[^\w-]/g, '').slice(0, 64) || 'unknown';
}

function notesFile(bookId) {
  return path.join(NOTES_DIR, safeBookId(bookId) + '.json');
}

function readNotes(bookId) {
  try {
    const raw = fs.readFileSync(notesFile(bookId), 'utf8');
    const d = JSON.parse(raw);
    return {
      bookId: safeBookId(bookId),
      bookTitle: String(d.bookTitle || ''),
      notes: Array.isArray(d.notes) ? d.notes : [],
      deletedIds: Array.isArray(d.deletedIds) ? d.deletedIds.map(String) : [],
    };
  } catch {
    return { bookId: safeBookId(bookId), bookTitle: '', notes: [] };
  }
}

function writeNotes(bookId, data) {
  fs.mkdirSync(NOTES_DIR, { recursive: true });
  const out = {
    bookId: safeBookId(bookId),
    bookTitle: String((data && data.bookTitle) || ''),
    notes: Array.isArray(data && data.notes) ? data.notes : [],
    deletedIds: Array.isArray(data && data.deletedIds) ? data.deletedIds.map(String) : [],
  };
  fs.writeFileSync(notesFile(bookId), JSON.stringify(out, null, 2), 'utf8');
  return true;
}

ipcMain.handle('wr-notes-load', (event, bookId) => readNotes(bookId));

ipcMain.handle('wr-notes-save', (event, bookId, data) => {
  try {
    return writeNotes(bookId, data || {});
  } catch {
    return false;
  }
});

// 导出 Markdown：弹系统保存框，默认存到「文档」目录
ipcMain.handle('wr-notes-export', async (event, payload) => {
  const bookTitle = String((payload && payload.bookTitle) || '读书笔记');
  const content = String((payload && payload.content) || '');
  const owner = BrowserWindow.fromWebContents(event.sender) || win;

  const safeName = bookTitle.replace(/[\\/:*?"<>|]/g, '_').slice(0, 80) || '读书笔记';
  const defaultPath = path.join(app.getPath('documents'), safeName + '-读书笔记.md');

  try {
    const res = await dialog.showSaveDialog(owner, {
      title: '导出读书笔记',
      defaultPath,
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    fs.writeFileSync(res.filePath, content, 'utf8');
    return { ok: true, filePath: res.filePath };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

// 启动直接进书架；已登录且有在读的书时，由注入脚本自动打开上次阅读
const START_URL = 'https://weread.qq.com/web/shelf';

// 部分网站会屏蔽带 Electron 标识的 UA，这里伪装成普通 Chrome。
// 如果以后遇到“浏览器版本不受支持”之类的提示，改这里的版本号即可。
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

let win = null;

function readInject(file) {
  return fs.readFileSync(path.join(__dirname, 'inject', file), 'utf8');
}

// 把 style.css、notes.css 和 script.js、notes.js 注入当前页面
function inject() {
  if (!win || win.isDestroyed()) return;

  const css = readInject('style.css') + '\n' + readInject('notes.css');
  const js = readInject('script.js') + '\n;\n' + readInject('notes.js');

  win.webContents
    .executeJavaScript(
      `(() => {
        let el = document.getElementById('wr-style');
        if (!el) {
          el = document.createElement('style');
          el.id = 'wr-style';
          document.head.appendChild(el);
        }
        el.textContent = ${JSON.stringify(css)};
      })()`
    )
    .catch(() => {});

  win.webContents.executeJavaScript(js).catch(() => {});
}

// ---------------- 固定窗口尺寸 ----------------
// 按用户 125% 缩放屏实测确定的固定尺寸（内容区 1080x753，外框 1094x791）：
// 宽度 >= 1060 保证微信读书双栏；高度收在工作区内，不压任务栏。
// 窗口不可调整大小（resizable: false），拖拽/最大化/全屏都被禁用，
// 避免破坏双栏比例与布局。
const LOCKED_CONTENT_W = 1080;
const LOCKED_CONTENT_H = 753;
// Windows 高 DPI（125%/150%）下 Electron 报告的 workArea 比实际可视区略大
// （实测 1536x816 的报告值 vs 物理可用 991px≈793 DIP），贴底会压到任务栏。
// 留 24 DIP 安全余量，保证翻页按钮条完整可见。
const WORK_AREA_SAFETY = 24;

// 屏幕太小（其他机器）时按工作区收缩固定尺寸，本机即原尺寸。
function lockedContentSize() {
  try {
    const { workArea } = require('electron').screen.getPrimaryDisplay();
    const w = Math.max(500, Math.min(LOCKED_CONTENT_W, workArea.width));
    const h = Math.max(400, Math.min(LOCKED_CONTENT_H, workArea.height - WORK_AREA_SAFETY - 40));
    return { w, h };
  } catch {
    return { w: LOCKED_CONTENT_W, h: LOCKED_CONTENT_H };
  }
}

function createWindow() {
  const { w, h } = lockedContentSize();
  win = new BrowserWindow({
    width: w,
    height: h,
    useContentSize: true, // 关键：width/height 按内容区算，标题栏不占额度
    title: 'WeReadbyShaw',
    frame: true,
    resizable: false, // 固定窗口大小，不允许调整
    maximizable: false,
    fullscreenable: false,
    backgroundColor: '#ffffff',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  // 兜底：无论尺寸如何，把窗口整体收进工作区，绝不压任务栏
  win.once('ready-to-show', () => {
    try {
      const { workArea } = require('electron').screen.getPrimaryDisplay();
      const b = win.getBounds();
      const waBottom = workArea.y + workArea.height - WORK_AREA_SAFETY;
      if (b.y + b.height > waBottom) {
        win.setBounds({ x: b.x, y: Math.max(workArea.y, waBottom - b.height), width: b.width, height: b.height });
      }
    } catch {}
  });

  win.webContents.setUserAgent(UA);
  win.loadURL(START_URL);

  // 单页应用切换路由不会触发 did-finish-load，所以两个事件都要挂。
  win.webContents.on('did-finish-load', () => {
    inject();
  });
  win.webContents.on('did-navigate-in-page', () => {
    inject();
  });

  // 站外链接交给系统浏览器，避免应用被跳走
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\/([a-z0-9-]+\.)*(weread\.qq\.com|qq\.com|weixin\.qq\.com)/i.test(url)) {
      return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true } };
    }
    shell.openExternal(url);
    return { action: 'deny' };
  });

  win.on('closed', () => {
    win = null;
  });
}

function togglePill() {
  if (!win) return;
  win.webContents
    .executeJavaScript(
      `(() => {
        const p = document.getElementById('wr-clock');
        if (p) p.style.display = p.style.display === 'none' ? 'block' : 'none';
      })()`
    )
    .catch(() => {});
}

// 菜单栏默认隐藏，但快捷键依然生效
function buildMenu() {
  const template = [
    {
      label: '视图',
      submenu: [
        { label: '显示 / 隐藏 计时挂件', accelerator: 'Control+Shift+T', click: togglePill },
        { type: 'separator' },
        { label: '重新加载', accelerator: 'Control+R', role: 'reload' },
        {
          label: '开发者工具',
          accelerator: 'F12',
          click: () => {
            if (win) win.webContents.toggleDevTools();
          },
        },
        { type: 'separator' },
        { label: '退出', accelerator: 'Control+Q', role: 'quit' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// 单实例锁：已经有实例在运行时，第二次启动不再开新窗口，
// 而是把已有窗口恢复并聚焦到前台。
// 锁基于 userData 目录，所以便携版多次启动也能正确识别。
const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    if (!win.isVisible()) win.show();
    win.focus();
  });

  app.whenReady().then(() => {
    buildMenu();
    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// 崩溃日志：写入项目根目录 crash.log，方便定位闪退原因
function logCrash(message) {
  try {
    fs.appendFileSync(
      path.join(__dirname, '..', 'crash.log'),
      `${new Date().toISOString()} ${message}\n`
    );
  } catch {}
}

app.on('render-process-gone', (event, webContents, details) => {
  logCrash(`render-process-gone ${JSON.stringify(details)}`);
});

app.on('child-process-gone', (event, details) => {
  logCrash(`child-process-gone ${JSON.stringify(details)}`);
});
