// 注入脚本：阅读页界面精简 + 读书笔记抽屉（数据来自官方划线书签接口）
(() => {
  if (window.__wrNotesReady) return;
  window.__wrNotesReady = true;
  if (!document.body) return;

  const root = document.documentElement;
  const api = window.wrNotes || null;

  // ---------------- 小工具 ----------------
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  const readerEl = () => document.querySelector('.readerChapterContent');
  const isReading = () =>
    !!readerEl() && /^\/web\/reader\//.test(location.pathname);

  // 网页标题只用于书名。不同书籍的标题段数不一致，第二段可能是作者而不是章节。
  function parseBookTitle() {
    const parts = String(document.title || '').split(' - ');
    if (parts.length && parts[parts.length - 1].trim() === '微信读书') parts.pop();
    return (parts[0] || '').trim();
  }

  // 当前正文里渲染出的章节标题，作为官方章节接口尚未返回时的兜底。
  function currentChapterTitle() {
    const el = document.querySelector(
      '.readerChapterContent .chapterTitle, .readerChapterContent [class*="chapterTitle"]'
    );
    return el && el.textContent ? el.textContent.trim() : '';
  }

  // 阅读页 URL：/web/reader/{bookId}k{chapterUid}；这个 id 只用来做本地存储键
  function urlBookId() {
    const m = location.pathname.match(/^\/web\/reader\/([^/?#]+)/);
    if (!m) return '';
    return m[1].split('k')[0];
  }

  // 接口里的数字 bookId（如 23659632）
  let numericBookId = '';
  const chapterMap = {}; // chapterUid -> { title, idx }

  function numBookIdFromUrl(u) {
    const m = String(u || '').match(/bookId=(\d+)/);
    return m ? m[1] : '';
  }

  function b64ToText(b64) {
    try {
      const bin = atob(String(b64));
      const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
      return new TextDecoder('utf-8').decode(bytes);
    } catch {
      return '';
    }
  }

  function maybeDecodeMarkText(s) {
    const t = String(s || '');
    if (!t) return '';
    if (/^[A-Za-z0-9+/=]+$/.test(t) && t.length % 4 === 0) {
      const d = b64ToText(t);
      if (d && !/[\uFFFD]/.test(d)) return d;
    }
    return t;
  }

  function rangeStart(r) {
    const n = parseInt(String(r || '').split('-')[0], 10);
    return Number.isFinite(n) ? n : 0;
  }

  // ---------------- 存储 ----------------
  const store = api
    ? {
        load: (id) => api.load(id),
        save: (id, data) => api.save(id, data),
        exportMd: (p) => api.exportMd(p),
      }
    : {
        load: async (id) => {
          try {
            return (
              JSON.parse(localStorage.getItem('wr_notes_' + id) || 'null') || {
                bookId: id,
                bookTitle: '',
                notes: [],
              }
            );
          } catch {
            return { bookId: id, bookTitle: '', notes: [] };
          }
        },
        save: async (id, data) => {
          try {
            localStorage.setItem('wr_notes_' + id, JSON.stringify(data));
          } catch {}
        },
        exportMd: null,
      };

  const state = {
    key: '', // 本地存储键（URL 里的 id）
    bookTitle: '',
    notes: [],
    loaded: false,
    importedKey: '',
    deletedIds: new Set(), // 本地删除的划线笔记，防止下次启动又被导入
  };

  let saveTimer = null;
  function persist(immediate = false) {
    if (!state.key || !state.loaded) return Promise.resolve();
    clearTimeout(saveTimer);
    const snapshot = {
      bookTitle: state.bookTitle,
      notes: state.notes.map((n) => ({ ...n })),
      deletedIds: Array.from(state.deletedIds),
    };
    // 删除、关闭窗口等关键节点立即保存，普通输入仍做 250ms 防抖。
    if (immediate) return Promise.resolve(store.save(state.key, snapshot));
    saveTimer = setTimeout(() => store.save(state.key, snapshot), 250);
    return Promise.resolve();
  }

  async function loadBook(key) {
    state.key = key;
    state.loaded = false;
    state.notes = [];
    state.importedKey = '';
    state.importAt = 0;
    state.importFail = false;
    state.deletedIds = new Set();
    state.bookTitle = parseBookTitle();
    renderList();

    try {
      const data = await store.load(key);
      if (state.key !== key) return;
      state.notes = Array.isArray(data.notes) ? data.notes : [];
      state.deletedIds = new Set(Array.isArray(data.deletedIds) ? data.deletedIds : []);
      if (data.bookTitle) state.bookTitle = data.bookTitle;
    } catch {
      state.notes = [];
    }
    state.loaded = true;
    renderList();
  }

  // 排序：章节先后 → 章节内位置 → 划线先后（导出文件用）
  function sortedByChapter() {
    return state.notes.slice().sort((a, b) => {
      const ca = Number(a.chapterIdx);
      const cb = Number(b.chapterIdx);
      const va = Number.isFinite(ca) ? ca : 9999;
      const vb = Number.isFinite(cb) ? cb : 9999;
      if (va !== vb) return va - vb;
      const ra = rangeStart(a.range);
      const rb = rangeStart(b.range);
      if (ra !== rb) return ra - rb;
      return (a.createdAt || 0) - (b.createdAt || 0);
    });
  }

  // 排序：划线时间倒序（最新在上，抽屉显示用）
  function sortedByTime() {
    return state.notes.slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }

  // ---------------- 抽屉 DOM ----------------
  const drawer = el('div');
  drawer.id = 'wr-drawer';

  const handle = el('div', 'wr-handle');
  handle.title = '读书笔记';
  handle.appendChild(el('span', 'wr-tri'));

  const panel = el('div', 'wr-panel');

  const head = el('div', 'wr-head');
  head.appendChild(el('div', 'wr-title', '读书笔记'));
  const bookLabel = el('div', 'wr-book', '');
  head.appendChild(bookLabel);
  const themeBtn = el('button', 'wr-theme-btn', '纸质');
  themeBtn.type = 'button';
  themeBtn.title = '切换抽屉主题';
  head.appendChild(themeBtn);

  const list = el('div', 'wr-list');

  const foot = el('div', 'wr-foot');
  const exportBtn = el('button', 'wr-export', '导出 Markdown');
  exportBtn.type = 'button';
  const tip = el('span', 'wr-tip', '');
  foot.appendChild(exportBtn);
  foot.appendChild(tip);

  panel.appendChild(head);
  panel.appendChild(list);
  panel.appendChild(foot);

  // 拖动左边缘调宽
  const resizer = el('div', 'wr-resizer');
  panel.appendChild(resizer);

  drawer.appendChild(panel);
  drawer.appendChild(handle);
  document.body.appendChild(drawer);

  // 微信读书在 document 上监听 selectstart / copy 并 preventDefault
  // （还会往剪贴板写自己的标识），用来禁止选中、复制书页正文。
  // 这条拦截会连带把抽屉里的书摘一起禁掉。
  // 在 window 的捕获阶段先截住（window 比 document 更早拿到事件）：
  // 目标在抽屉内就停止传播，页面那边的拦截器收不到事件，
  // 浏览器对抽屉内文字的默认选择与复制行为就能正常进行。
  for (const type of ['selectstart', 'copy', 'cut']) {
    window.addEventListener(
      type,
      (e) => {
        if (drawer.contains(e.target)) e.stopPropagation();
      },
      true
    );
  }

  // ---------------- 抽屉主题（纸质 / 护眼；夜间自动暗色） ----------------
  let theme = 'paper';
  try {
    theme = localStorage.getItem('wr_theme') === 'eye' ? 'eye' : 'paper';
  } catch {}

  function applyTheme() {
    drawer.classList.toggle('wr-theme-eye', theme === 'eye');
    if (!root.classList.contains('wr-day')) {
      themeBtn.textContent = '暗色 · 夜间';
      themeBtn.title = '夜间模式自动使用暗色（点击可切换白天主题）';
    } else {
      themeBtn.textContent = theme === 'eye' ? '护眼' : '纸质';
      themeBtn.title = '点击切换：纸质 / 护眼';
    }
  }

  themeBtn.addEventListener('click', () => {
    theme = theme === 'paper' ? 'eye' : 'paper';
    try {
      localStorage.setItem('wr_theme', theme);
    } catch {}
    applyTheme();
    // 主题联动整页配色：阅读中立即刷新正文背景/字色，不等 2 秒轮询
    if (root.classList.contains('wr-reading')) syncPageBg();
  });

  let resizing = false;

  resizer.addEventListener('mousedown', (e) => {
    resizing = true;
    e.preventDefault();
    document.body.style.userSelect = 'none';
  });

  window.addEventListener('mousemove', (e) => {
    if (!resizing) return;
    const w = Math.max(240, Math.min(640, window.innerWidth - e.clientX));
    drawer.style.setProperty('--wr-drawer-w', Math.round(w) + 'px');
  });

  window.addEventListener('mouseup', () => {
    if (!resizing) return;
    resizing = false;
    document.body.style.userSelect = '';
  });

  // ---------------- 开合控制 ----------------
  let hoverCloseTimer = null;
  let autoCloseTimer = null;

  const isOpen = () => drawer.classList.contains('wr-open');

  function openDrawer(auto) {
    drawer.classList.add('wr-open');
    clearTimeout(hoverCloseTimer);
    if (auto) scheduleAutoClose(8000);
    else clearTimeout(autoCloseTimer);
  }

  function closeDrawer() {
    drawer.classList.remove('wr-open');
    clearTimeout(autoCloseTimer);
  }

  // 抽屉里存在非空选区时，说明用户正在选中书摘准备复制，
  // 此时不能被自动收起逻辑打断（选到面板外会触发 mouseleave）。
  function hasDrawerSelection() {
    const sel = document.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return false;
    const node = sel.getRangeAt(0).commonAncestorContainer;
    const elNode = node && node.nodeType === 1 ? node : node && node.parentElement;
    return !!elNode && drawer.contains(elNode);
  }

  // 自动打开后，若一段时间没有操作就合上；鼠标停在抽屉里则顺延
  function scheduleAutoClose(ms) {
    clearTimeout(autoCloseTimer);
    autoCloseTimer = setTimeout(() => {
      // 输入框获得焦点时不关闭（防止拼音输入法候选词窗口覆盖导致 :hover 失效）
      if (panel.contains(document.activeElement)) {
        scheduleAutoClose(3000);
        return;
      }
      if (hasDrawerSelection()) {
        scheduleAutoClose(3000);
        return;
      }
      if (drawer.matches(':hover')) {
        scheduleAutoClose(3000);
        return;
      }
      closeDrawer();
    }, ms);
  }

  function poke() {
    if (autoCloseTimer) scheduleAutoClose(8000);
  }

  drawer.addEventListener('mouseenter', () => {
    clearTimeout(hoverCloseTimer);
    if (!isOpen()) openDrawer(false);
  });

  drawer.addEventListener('mouseleave', () => {
    clearTimeout(hoverCloseTimer);
    // 输入框获得焦点时不关闭
    if (panel.contains(document.activeElement)) return;
    // 正在选中书摘时不关闭，否则拖到面板外选区就被打断
    if (hasDrawerSelection()) return;
    hoverCloseTimer = setTimeout(closeDrawer, 450);
  });

  // 点击阅读页或其他任何地方时收起抽屉（写完感想最自然的关闭方式）
  document.addEventListener(
    'mousedown',
    (e) => {
      if (!isOpen()) return;
      if (drawer.contains(e.target)) return;
      const active = document.activeElement;
      // 先让输入框失焦，结束输入法候选状态，再收起
      if (active && panel.contains(active) && typeof active.blur === 'function') active.blur();
      closeDrawer();
    },
    true
  );

  handle.addEventListener('click', () => {
    if (isOpen()) closeDrawer();
    else openDrawer(false);
  });

  panel.addEventListener('input', poke);
  panel.addEventListener('keydown', poke);
  panel.addEventListener('scroll', poke, true);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isOpen()) closeDrawer();
  });
  window.addEventListener('beforeunload', () => persist(true));

  // ---------------- 列表渲染 ----------------
  function autoGrow(ta) {
    ta.style.height = 'auto';
    ta.style.height = Math.min(Math.max(36, ta.scrollHeight), 216) + 'px';
  }

  // 记录 renderList 前是否有 textarea 在输入，重建后把焦点恢复回去。
  // 反复划线/删除会导致 confirm() 阻塞 + renderList 全重建，原节点销毁后焦点丢失。
  let focusIdBeforeRender = null;
  let focusSelection = null;
  function saveFocus() {
    const active = document.activeElement;
    if (active && active.classList && active.classList.contains('wr-note-thought') && panel.contains(active)) {
      const box = active.closest('.wr-note');
      focusIdBeforeRender = box ? box.dataset.id : null;
      focusSelection = [active.selectionStart, active.selectionEnd];
    } else {
      focusIdBeforeRender = null;
      focusSelection = null;
    }
  }
  function restoreFocus() {
    if (!focusIdBeforeRender) return;
    setTimeout(() => {
      const box = list.querySelector(`.wr-note[data-id="${focusIdBeforeRender}"]`);
      if (!box) return;
      const ta = box.querySelector('.wr-note-thought');
      if (!ta) return;
      ta.focus();
      if (focusSelection && Number.isFinite(focusSelection[0])) {
        try { ta.setSelectionRange(focusSelection[0], focusSelection[1]); } catch {}
      }
      // 让 auto-close 计时器顺延
      poke();
    }, 10);
  }

  function buildNote(note) {
    const box = el('div', 'wr-note');
    box.dataset.id = note.id;

    const text = el('div', 'wr-note-text', note.text || '');
    if (note.chapter) {
      text.appendChild(el('span', 'wr-note-ch', '（' + note.chapter + '）'));
    }

    const del = el('button', 'wr-note-delete', '×');
    del.type = 'button';
    del.title = '删除这条本地笔记（不会取消书中的划线）';
    del.setAttribute('aria-label', '删除这条读书笔记');
    del.addEventListener('click', async () => {
      if (!window.confirm('删除这条摘抄和感想吗？\n只会删除本地笔记，不会取消书中的划线。')) return;
      const index = state.notes.indexOf(note);
      if (index < 0) return;
      state.notes.splice(index, 1);
      state.deletedIds.add(String(note.id));
      if (note.bookmarkKey) state.deletedIds.add(String(note.bookmarkKey));
      await persist(true);
      renderList();
      poke();
    });
    text.appendChild(del);

    const thought = document.createElement('textarea');
    thought.className = 'wr-note-thought';
    thought.rows = 1;
    thought.placeholder = '点击输入想法…';
    thought.value = note.thought || '';
    thought.addEventListener('input', () => {
      note.thought = thought.value;
      autoGrow(thought);
      poke();
      persist();
    });
    // 强制 focus：反复 renderList 后 Chrome 可能让 textarea 可见但不可聚焦。
    // click 时重新 focus 并把光标放回末尾。
    thought.addEventListener('mousedown', (e) => {
      // 不阻止默认，让浏览器先完成 textarea 的原生选择
      setTimeout(() => {
        if (document.activeElement !== thought) {
          thought.focus();
          const pos = thought.value.length;
          try { thought.setSelectionRange(pos, pos); } catch {}
        }
      }, 0);
    });
    thought.addEventListener('click', () => {
      thought.focus();
      const pos = thought.value.length;
      try { thought.setSelectionRange(pos, pos); } catch {}
    });

    box.appendChild(text);
    box.appendChild(thought);
    setTimeout(() => autoGrow(thought), 0);
    return box;
  }

  function renderList() {
    const title = state.bookTitle || '';
    bookLabel.textContent = title;
    bookLabel.title = title;

    saveFocus();

    list.innerHTML = '';
    const notes = sortedByTime();
    if (!notes.length) {
      list.appendChild(
        el('div', 'wr-empty', '在书里划一条线，摘抄会自动出现在这里。')
      );
      restoreFocus();
      return;
    }
    for (const note of notes) list.appendChild(buildNote(note));

    restoreFocus();
  }

  // ---------------- 笔记入库 ----------------
  function upsertNote(note, autoOpen) {
    if (!note || !note.id || !note.text) return;
    const text = String(note.text).replace(/\u200b/g, '').trim();
    if (!text) return;

    if (!state.loaded) {
      pending.push({ ...note, text });
      return;
    }

    // 用户再次创建同一条划线时，视为重新收藏，解除本地删除标记
    if (autoOpen) {
      state.deletedIds.delete(note.id);
      if (note.bookmarkKey) state.deletedIds.delete(note.bookmarkKey);
    }

    const exist = state.notes.find(
      (n) => n.id === note.id || (note.bookmarkKey && n.bookmarkKey === note.bookmarkKey)
    );
    if (exist) {
      exist.text = text;
      if (note.chapter) exist.chapter = note.chapter;
      if (Number.isFinite(Number(note.chapterIdx))) exist.chapterIdx = Number(note.chapterIdx);
      if (note.range) exist.range = note.range;
    } else {
      state.notes.push({
        id: note.id,
        bookmarkKey: note.bookmarkKey || note.id,
        text,
        chapter: note.chapter || '',
        chapterIdx: Number.isFinite(Number(note.chapterIdx)) ? Number(note.chapterIdx) : 9999,
        range: note.range || '',
        style: note.style,
        colorStyle: note.colorStyle,
        thought: '',
        createdAt: note.createdAt || Date.now(),
      });
    }

    persist();
    renderList();
    if (autoOpen) {
      setTimeout(() => {
        list.scrollTop = list.scrollHeight;
      }, 30);
      openDrawer(true);
    }
  }

  const pending = [];

  // 从官方保存划线的请求里取文字（markText 为 base64）
  function captureFromBookmark(d) {
    if (!d || !d.markText) return;
    const bid = d.bookId || numericBookId;
    const id = [bid, d.chapterUid, d.range].join('_');
    const cached = chapterMap[d.chapterUid];
    if (d.chapterUid != null && !cached) importBookmarks();
    upsertNote(
      {
        id,
        bookmarkKey: id,
        text: maybeDecodeMarkText(d.markText),
        chapter: (cached && cached.title) || currentChapterTitle() || '',
        chapterIdx: Number.isFinite(Number(d.chapterIdx))
          ? Number(d.chapterIdx)
          : cached
            ? cached.idx
            : 9999,
        range: d.range || '',
        style: d.style,
        colorStyle: d.colorStyle,
        createdAt: Date.now(),
      },
      true
    );
  }

  // ---------------- 拦截网络：抓数字 bookId + 划线保存 ----------------
  function onRequest(url, body) {
    if (!url) return;
    const nid = numBookIdFromUrl(url);
    if (nid) numericBookId = nid;

    if (/\/web\/book\/addBookmark/.test(url) && body) {
      try {
        const d = JSON.parse(String(body));
        if (d && d.markText) setTimeout(() => captureFromBookmark(d), 0);
      } catch {}
    }
  }

  (function hookNetwork() {
    try {
      const of = window.fetch;
      if (typeof of === 'function' && !of.__wrWrapped) {
        const wrapped = function (input, init) {
          try {
            const u = String(typeof input === 'string' ? input : (input && input.url) || '');
            onRequest(u, init && init.body);
          } catch {}
          return of.apply(this, arguments);
        };
        wrapped.__wrWrapped = true;
        window.fetch = wrapped;
      }
    } catch {}

    try {
      const proto = XMLHttpRequest.prototype;
      if (!proto.__wrWrapped) {
        const oxo = proto.open;
        const oxs = proto.send;
        proto.open = function (method, url) {
          this.__wrUrl = String(url || '');
          return oxo.apply(this, arguments);
        };
        proto.send = function (body) {
          try {
            onRequest(this.__wrUrl, body);
          } catch {}
          return oxs.apply(this, arguments);
        };
        proto.__wrWrapped = true;
      }
    } catch {}
  })();

  // ---------------- 导入全书已有划线 ----------------
  async function importBookmarks() {
    if (!numericBookId) {
      // 兜底：从已发生的网络请求记录里找数字 bookId
      try {
        for (const e of performance.getEntriesByType('resource')) {
          const n = numBookIdFromUrl(e.name);
          if (n) {
            numericBookId = n;
            break;
          }
        }
      } catch {}
    }
    if (!numericBookId || !state.loaded) return;
    if (state.importedKey === state.key) return;
    // 失败后节流重试；未登录时会持续重试，登录后自动补齐
    const wait = state.importFail ? 30000 : 8000;
    if (state.importAt && Date.now() - state.importAt < wait) return;
    state.importAt = Date.now();

    try {
      const res = await fetch(
        '/web/book/bookmarklist?bookId=' + numericBookId + '&syncKey=0',
        { credentials: 'include' }
      );
      const data = await res.json();
      if (!data) {
        state.importFail = true;
        return;
      }
      // 未登录 / 会话失效时服务端返回 errCode，先不标记导入，等登录后再试
      if (data.errCode) {
        state.importFail = true;
        return;
      }
      state.importFail = false;

      (data.chapters || []).forEach((c) => {
        chapterMap[c.chapterUid] = { title: c.title, idx: c.chapterIdx };
      });

      const items = data.updated || [];
      for (const b of items) {
        if (!b || !b.markText) continue;
        if (b.type != null && Number(b.type) !== 1) continue; // 只要划线类
        const bookmarkKey = [b.bookId || numericBookId, b.chapterUid, b.range].join('_');
        const id = b.bookmarkId || bookmarkKey;
        if (state.deletedIds.has(id) || state.deletedIds.has(bookmarkKey)) continue;

        const officialChapter = b.chapterName || (chapterMap[b.chapterUid] || {}).title || '';
        const officialIdx = Number.isFinite(Number(b.chapterIdx))
          ? Number(b.chapterIdx)
          : (chapterMap[b.chapterUid] || {}).idx || 9999;
        const exist = state.notes.find(
          (n) => n.id === id || n.id === bookmarkKey || n.bookmarkKey === bookmarkKey
        );
        if (exist) {
          // 新划线可能先于章节目录到达；导入时用官方章节信息补全或纠正旧数据。
          exist.bookmarkKey = bookmarkKey;
          if (officialChapter) exist.chapter = officialChapter;
          exist.chapterIdx = officialIdx;
          if (b.range) exist.range = b.range;
          continue;
        }

        state.notes.push({
          id,
          bookmarkKey,
          text: String(b.markText).replace(/\u200b/g, '').trim(),
          chapter: officialChapter,
          chapterIdx: officialIdx,
          range: b.range || '',
          style: b.style,
          colorStyle: b.colorStyle,
          thought: '',
          createdAt: (b.createTime || 0) * 1000 || Date.now(),
        });
      }

      // 补录加载期间暂存的划线
      while (pending.length) {
        const p = pending.shift();
        if (!state.notes.some((n) => n.id === p.id)) {
          state.notes.push({ ...p, thought: '' });
        }
      }

      state.importedKey = state.key;
      persist();
      renderList();
    } catch {
      state.importFail = true;
    }
  }

  // ---------------- 导出 Markdown ----------------
  function buildMarkdown() {
    const notes = sortedByChapter();
    const lines = [];
    lines.push('# ' + (state.bookTitle || '读书笔记') + ' 读书笔记');
    lines.push('');

    if (!notes.length) lines.push('（暂无摘抄）');

    for (const n of notes) {
      lines.push('> ' + String(n.text || '').replace(/\n/g, ' '));
      if (n.chapter) {
        lines.push('>');
        lines.push('> —— ' + n.chapter);
      }
      lines.push('');
      if (n.thought && n.thought.trim()) {
        lines.push(n.thought.trim());
        lines.push('');
      }
      lines.push('---');
      lines.push('');
    }
    return lines.join('\n');
  }

  exportBtn.addEventListener('click', async () => {
    poke();
    const content = buildMarkdown();

    if (store.exportMd) {
      tip.textContent = '正在导出…';
      const res = await store.exportMd({
        bookTitle: state.bookTitle || '读书笔记',
        content,
      });
      if (res && res.ok) tip.textContent = '已保存：' + res.filePath;
      else if (res && res.canceled) tip.textContent = '';
      else tip.textContent = '导出失败';
    } else {
      const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = (state.bookTitle || '读书笔记') + '-读书笔记.md';
      a.click();
      URL.revokeObjectURL(a.href);
      tip.textContent = '已下载';
    }

    setTimeout(() => {
      if (tip.textContent.startsWith('已保存')) tip.textContent = '';
    }, 5000);
  });

  // 避免重复写入相同的内联样式触发 MutationObserver，形成无意义的样式重算。
  function setInlineImportant(el, name, value) {
    if (
      el.style.getPropertyValue(name) === value &&
      el.style.getPropertyPriority(name) === 'important'
    ) return;
    el.style.setProperty(name, value, 'important');
  }

  // ---------------- 功能按钮列贴左边缘 ----------------
  // 用 offsetLeft 换算基准位置，避免测量时触发动画
  function ctrlTargetX() {
    const c = document.querySelector('.readerControls');
    if (!c) return null;
    const op = c.offsetParent || c.parentElement;
    if (!op) return null;
    const r = op.getBoundingClientRect();
    const x0 = r.left + (op.clientLeft || 0) + c.offsetLeft;
    return 14 - x0;
  }

  function positionControls() {
    const c = document.querySelector('.readerControls');
    if (!c) return;
    const target = ctrlTargetX();
    if (target == null) return;
    const shown = root.classList.contains('wr-show-left');
    const t = Math.round(shown ? target : target - 150);
    setInlineImportant(c, 'transform', 'translate(' + t + 'px, -50%)');
    setInlineImportant(c, 'right', 'auto');
  }

  // ---------------- 顶栏 / 左边缘 hover ----------------
  let topHideTimer = null;
  let leftHideTimer = null;

  document.addEventListener(
    'mousemove',
    (e) => {
      const x = e.clientX;
      const y = e.clientY;

      if (!isReading()) return;

      const bar = document.querySelector('.readerTopBar');
      if (bar) {
        const rb = bar.getBoundingClientRect();
        const overBar =
          rb.height > 0 &&
          y >= rb.top - 2 &&
          y <= rb.bottom + 2 &&
          x >= rb.left &&
          x <= rb.right;
        if (y <= 16 || overBar) {
          clearTimeout(topHideTimer);
          root.classList.add('wr-show-top');
        } else if (y > rb.bottom + 24) {
          clearTimeout(topHideTimer);
          topHideTimer = setTimeout(
            () => root.classList.remove('wr-show-top'),
            300
          );
        }
      }

      const ctrl = document.querySelector('.readerControls');
      if (ctrl) {
        const rc = ctrl.getBoundingClientRect();
        const overCtrl =
          x >= rc.left - 8 &&
          x <= rc.right + 8 &&
          y >= rc.top - 8 &&
          y <= rc.bottom + 8;
        if (x <= 8 || overCtrl) {
          clearTimeout(leftHideTimer);
          root.classList.add('wr-show-left');
          positionControls();
        } else if (x > 110) {
          clearTimeout(leftHideTimer);
          leftHideTimer = setTimeout(() => {
            root.classList.remove('wr-show-left');
            positionControls();
          }, 300);
        }
      }
    },
    { passive: true }
  );

  // ---------------- 背景统一 + 双栏撑满 ----------------
  // 这些外层容器在 weread 里带异色底框/内联背景，统一改成正文纸张色。
  // 正文容器与 body 的原生背景不长期覆盖：日间护眼色由 applyEyeTone 临时管理，
  // 切到夜间会立即撤销。
  const FRAME_BG_SELECTORS = [
    'html',
    '#app',
    '.app',
    '.routerView',
    '#routerView',
    '[class*="horizontalReader_app_content"]',
    '[class*="horizontalReader"]',
    '.various_font_provider_wrapper',
    '.readerChapterContent_container',
    '.wr_canvasContainer',
  ];
  let lastPageBg = '';
  let bgObserver = null;
  let observedTargets = [];

  // 正文横向+纵向撑满，防止 weread 因宽度变化退回单栏（内联 !important 击败一切覆盖）
  function assertFillLayout() {
    const rcc = document.querySelector('.readerChapterContent');
    if (rcc) {
      setInlineImportant(rcc, 'width', '100%');
      setInlineImportant(rcc, 'max-width', 'none');
      setInlineImportant(rcc, 'margin', '0');
      setInlineImportant(rcc, 'height', '100vh');
    }
    const rtc = document.querySelector('.renderTargetContainer');
    if (rtc) {
      setInlineImportant(rtc, 'width', '100%');
      setInlineImportant(rtc, 'left', '0');
      setInlineImportant(rtc, 'height', '100vh');
    }
    // 功能按钮列的横纵向位置统一由 positionControls 计算，避免多处覆盖 transform
    positionControls();
    // 顶栏同理
    const tb = document.querySelector('.readerTopBar');
    if (tb) {
      const show = root.classList.contains('wr-show-top');
      setInlineImportant(tb, 'transform', show ? 'translate(-50%, 0)' : 'translate(-50%, -108%)');
    }
  }

  function setFrameBg(color) {
    for (const sel of FRAME_BG_SELECTORS) {
      const list = document.querySelectorAll(sel);
      list.forEach((e) => {
        if (e.style.backgroundColor !== color) e.style.backgroundColor = color;
      });
    }
  }

  function clearFrameBg() {
    for (const sel of FRAME_BG_SELECTORS) {
      document
        .querySelectorAll(sel)
        .forEach((e) => e.style.removeProperty('background-color'));
    }
  }

  // 日间模式整页配色，随抽屉主题联动：
  //   纸质 → 米白纸底 + 深褐字（参考 Mac 版截图）
  //   护眼 → 纸张绿底，正文保持原生深色
  // 用内联样式而不是全局 !important 规则，切到夜间（正文字变浅）时能立刻撤掉，
  // 不会像旧版那样压住微信读书原生的深色背景。
  const EYE_PAGE_BG = '#cce8cf';
  const PAPER_PAGE_BG = '#f7f1e3';
  const PAPER_TEXT = '#4a4038'; // 深褐
  const PAPER_TITLE = '#8b7a64'; // 章节标题：比正文浅一档的棕褐
  let pageToneOn = false;

  function isDayPaper() {
    const cc = document.querySelector('.readerChapterContent');
    if (!cc) return false;
    const m = getComputedStyle(cc).color.match(/\d+(\.\d+)?/g);
    if (!m || m.length < 3) return false;
    const [r, g, b] = m.slice(0, 3).map(Number);
    return 0.299 * r + 0.587 * g + 0.114 * b < 128;
  }

  // 章节标题自带蓝色主题色，纸质主题下一并压成棕褐。
  // 标题在正文容器内外都可能出现，全文档查，排除抽屉自己的元素。
  function chapterTitleEls() {
    return Array.from(document.querySelectorAll('.chapterTitle, [class*="chapterTitle"]')).filter(
      (el) => !el.closest('#wr-drawer')
    );
  }

  // 双页 canvas 渲染的标题颜色来自 preRenderContainer 里的 <style>
  // （.firstTitle/.secondTitle/.thirdTitle 写死 #255173 蓝色，canvas 画页时采样它）。
  // 纸质主题下替换成棕褐；护眼/夜间恢复原蓝。改完派发 resize 让 canvas 重绘。
  function patchPreRenderTitle(day) {
    const paper = day && theme === 'paper';
    let changed = false;
    document.querySelectorAll('.preRenderContainer style').forEach((s) => {
      const t = s.textContent || '';
      if (paper && /#255173/i.test(t)) {
        s.textContent = t.replace(/#255173/gi, PAPER_TITLE);
        changed = true;
      } else if (!paper && t.toLowerCase().includes(PAPER_TITLE)) {
        s.textContent = t.replace(new RegExp(PAPER_TITLE, 'gi'), '#255173');
        changed = true;
      }
    });
    if (changed) window.dispatchEvent(new Event('resize'));
  }

  function applyPageTone(on) {
    const cc = document.querySelector('.readerChapterContent');
    const titles = chapterTitleEls();
    if (on) {
      const paper = theme === 'paper';
      const bg = paper ? PAPER_PAGE_BG : EYE_PAGE_BG;
      if (cc) {
        setInlineImportant(cc, 'background-color', bg);
        // 纸质主题：正文容器文字统一深褐（子元素无独立色的会跟着继承）
        if (paper) setInlineImportant(cc, 'color', PAPER_TEXT);
        else cc.style.removeProperty('color');
      }
      for (const el of titles) {
        if (paper) setInlineImportant(el, 'color', PAPER_TITLE);
        else el.style.removeProperty('color');
      }
      setInlineImportant(document.body, 'background-color', bg);
      pageToneOn = true;
    } else if (pageToneOn) {
      if (cc) {
        cc.style.removeProperty('background-color');
        cc.style.removeProperty('color');
      }
      for (const el of titles) el.style.removeProperty('color');
      document.body.style.removeProperty('background-color');
      pageToneOn = false;
    }
  }

  function syncPageBg() {
    // 从 chapterContent 采样背景色（weread 实际设置背景的元素，随主题切换）。
    // renderTargetContainer 通常是透明的，不能作为采样源。
    const cc = document.querySelector('.readerChapterContent');
    if (!cc) return false;

    // 日间：正文和整页按当前抽屉主题铺色；夜间：撤销覆盖，恢复原生深色。
    // wr-day 同时驱动抽屉主题，统一在这里维护，避免两个定时器互相抢状态。
    const day = isDayPaper();
    root.classList.toggle('wr-day', day);
    applyPageTone(day);
    patchPreRenderTitle(day);

    const bg = getComputedStyle(cc).backgroundColor;
    if (!bg || bg === 'rgba(0, 0, 0, 0)') return false;

    // 统一外层容器为正文色。body 和 chapterContent 的背景色由 weread 自己管理，
    // 我们只覆盖 weread 不管的外层容器（#app、routerView、horizontalReader 等）。
    if (bg !== lastPageBg) {
      lastPageBg = bg;
      root.style.setProperty('--wr-page-bg', bg);
    }
    setFrameBg(bg);
    return true;
  }

  function clearPageBg() {
    lastPageBg = '';
    root.style.removeProperty('--wr-page-bg');
    applyPageTone(false);
    clearFrameBg();
  }

  // 只监听主题与布局真正会改写的几个元素；旧版监听整棵 DOM 树，划线、输入、
  // 按钮 hover 都会触发整页样式重算，白白消耗 CPU。
  function ensureBgObserver() {
    const targets = [
      document.body,
      document.querySelector('.readerChapterContent'),
      document.querySelector('.renderTargetContainer'),
      document.querySelector('.readerControls'),
      document.querySelector('.readerTopBar'),
    ].filter(Boolean);

    if (
      bgObserver &&
      targets.length === observedTargets.length &&
      targets.every((el, i) => el === observedTargets[i])
    ) return;

    if (bgObserver) bgObserver.disconnect();
    observedTargets = targets;
    bgObserver = new MutationObserver(() => {
      if (!root.classList.contains('wr-reading')) return;
      assertFillLayout();
      syncPageBg();
      updateSplitLine();
    });
    for (const el of targets) {
      bgObserver.observe(el, { attributes: true, attributeFilter: ['style', 'class'] });
    }
  }

  // ---------------- 双栏书脊中缝 ----------------
  // 双栏阅读时在两页中间画一道书脊阴影，模拟纸质书翻开时的中缝。
  // 渐变参数参考自公开的翻书效果实现（Novule hardcover flipbook 的 hc-spine，
  // linear-gradient(90deg, 暗 -> 亮 -> 暗)，叠加页面内缘的柔和暗晕），
  // 阴影只在浅色（day）时显示：深色背景上深咖阴影不可见，是刻意为之。
  const spine = el('div');
  spine.id = 'wr-spine';
  document.body.appendChild(spine);

  // 判断是否真的在双栏：canvas 双栏渲染下左右两页各是 .renderTargetPageInfo
  // （每页宽约为容器一半）。注意不能匹配 [class*="renderTarget"]——
  // 那会命中翻页按钮条 renderTarget_pager（宽度接近整行），导致误判单栏。
  function isDoubleColumn() {
    const pages = document.querySelectorAll('.renderTargetPageInfo');
    if (pages.length < 2) return false;
    const first = pages[0];
    const r = first.getBoundingClientRect();
    if (!r.width) return false;
    // 单栏时 pageInfo 占满整行；双栏时约为 40%~50%
    return r.width < window.innerWidth * 0.62;
  }

  // 书脊阴影的样式由 notes.css 承担；这里只负责定位到两页交界的 x 坐标并显示/隐藏。
  // 双栏两页 .renderTargetPageInfo 左右并排：取左页右缘与右页左缘的中点，
  // 比取容器几何中心更稳（右侧打开笔记抽屉时容器中心会偏移）。
  function updateSplitLine() {
    if (!root.classList.contains('wr-reading')) {
      spine.style.display = 'none';
      return;
    }
    if (!isDoubleColumn() || !root.classList.contains('wr-day')) {
      spine.style.display = 'none';
      return;
    }
    const pages = document.querySelectorAll('.renderTargetPageInfo');
    const left = pages[0].getBoundingClientRect();
    const right = pages[1].getBoundingClientRect();
    const cx = Math.round((left.right + right.left) / 2);
    spine.style.display = 'block';
    spine.style.left = cx - 24 + 'px'; // 元素总宽 48px，居中于中缝
  }

  // ---------------- 状态同步 ----------------
  function sync() {
    const reading = isReading();
    root.classList.toggle('wr-reading', reading);

    if (!reading) {
      root.classList.remove('wr-show-top', 'wr-show-left', 'wr-day');
      if (bgObserver) {
        bgObserver.disconnect();
        bgObserver = null;
        observedTargets = [];
      }
      clearPageBg();
      closeDrawer();
      // 离开阅读页时撤掉内联位移，避免影响书架页
      const c = document.querySelector('.readerControls');
      if (c) {
        c.style.removeProperty('transform');
        c.style.removeProperty('right');
      }
    }

    // 单页应用切换路由时 React 可能清掉挂载点，补挂回去
    if (!document.body.contains(drawer)) document.body.appendChild(drawer);
    if (!document.body.contains(spine)) document.body.appendChild(spine);

    applyTheme();

    if (!reading) return;

    positionControls();

    // 正文横向撑满保持双栏；用正文纸张色铺满窗口，去掉四周异色底框
    assertFillLayout();
    syncPageBg();
    updateSplitLine();
    ensureBgObserver();

    const key = urlBookId();
    if (key && key !== state.key) loadBook(key);

    if (state.loaded) {
      const t = parseBookTitle();
      if (t && t !== state.bookTitle) {
        state.bookTitle = t;
        renderList();
        persist();
      }
      importBookmarks();
    }
  }

  sync();
  setInterval(sync, 2000);

  // 窗口尺寸变化时立即重算布局与背景，不等 2 秒轮询；
  // 否则拖窗口时书脊位置/纸张底色会停留在旧位置，看起来像「裂开」。
  let resizeRaf = 0;
  window.addEventListener('resize', () => {
    if (resizeRaf) cancelAnimationFrame(resizeRaf);
    resizeRaf = requestAnimationFrame(() => {
      resizeRaf = 0;
      if (!root.classList.contains('wr-reading')) return;
      assertFillLayout();
      syncPageBg();
      updateSplitLine();
    });
  }, { passive: true });
})();
