// 预加载脚本：在页面加载前运行，是“网页 ↔ 主进程”的桥。
const { contextBridge, ipcRenderer } = require('electron');

// 读书笔记：读取 / 保存 / 导出 Markdown
contextBridge.exposeInMainWorld('wrNotes', {
  load: (bookId) => ipcRenderer.invoke('wr-notes-load', bookId),
  save: (bookId, data) => ipcRenderer.invoke('wr-notes-save', bookId, data),
  exportMd: (payload) => ipcRenderer.invoke('wr-notes-export', payload),
});
