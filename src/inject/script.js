// 注入到网页里的脚本：阅读计时挂件 + 启动路由与首页精简
(() => {
  // 单页应用会重复执行，已存在就直接返回
  if (document.getElementById('wr-clock')) return;
  if (!document.body) return;

  const SEC_KEY = 'wr_clock_sec';
  const todayStr = () => new Date().toLocaleDateString('sv'); // YYYY-MM-DD

  // ---------------- 挂件 ----------------
  // 右下角两行：第一行「今天已阅读」，第二行「X分钟」。
  // 只做阅读时长统计，无悬浮提示、无点击交互。
  const clock = document.createElement('div');
  clock.id = 'wr-clock';
  const label = document.createElement('span');
  const minutes = document.createElement('span');
  minutes.className = 'wr-clock-min';
  clock.appendChild(label);
  clock.appendChild(minutes);
  document.body.appendChild(clock);

  // ---------------- 今日阅读时长 ----------------
  function loadSeconds() {
    try {
      const d = JSON.parse(localStorage.getItem(SEC_KEY) || '{}');
      if (d.date === todayStr()) return Number(d.sec) || 0;
    } catch {}
    return 0;
  }
  function saveSeconds() {
    try {
      localStorage.setItem(SEC_KEY, JSON.stringify({ date: todayStr(), sec: seconds }));
    } catch {}
  }
  let seconds = loadSeconds();

  // ---------------- 是否正在阅读 ----------------
  // 有章节正文容器就认为在阅读页（比只判断 URL 更可靠）
  const isReading = () =>
    !!document.querySelector('.readerChapterContent') || /\/reader/.test(location.href);

  // Chromium 在窗口最小化或隐藏时会把页面标为 hidden，直接据此暂停计时。
  let counting = false;

  function tick() {
    counting = isReading() && document.visibilityState === 'visible';
    if (counting) {
      seconds += 1;
      if (seconds % 10 === 0) saveSeconds();
    }
    render();
  }

  // 今天已阅读：不满 1 小时只显示分钟，超过则显示 X小时Y分钟
  function todayMinutesText() {
    const totalMin = Math.floor(seconds / 60);
    if (totalMin < 60) return `${totalMin}分钟`;
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    return m > 0 ? `${h}小时${m}分钟` : `${h}小时`;
  }

  function render() {
    label.textContent = '今天已阅读';
    minutes.textContent = todayMinutesText();
    clock.classList.toggle('wr-paused', !counting);
  }

  // ---------------- 启动路由与首页精简 ----------------

  const HOME_TITLE_TEXTS = ['猜你喜欢', '榜单', '分类', '推荐', '排行榜', '热门推荐'];

  // 微信读书主页里的推荐、榜单、分类卡片，全部隐藏
  const HOME_BLOCK_SELECTORS = [
    '.wr_suggestion_card_wrapper',
    '.wr_index_page_rank_list_card',
    '.wr_index_page_category_list_content_card',
  ];

  function hideHomeExtras() {
    // 阅读页不处理
    if (document.querySelector('.readerChapterContent')) return;

    const mark = (el) => {
      if (!el || el.dataset.wrHidden === '1') return;
      el.dataset.wrHidden = '1';
      el.style.setProperty('display', 'none', 'important');
    };

    for (const sel of HOME_BLOCK_SELECTORS) {
      document.querySelectorAll(sel).forEach((el) => {
        mark(el);

        // 顺带把包裹它的栏目区块一起收起来，避免留下空标题
        let parent = el.parentElement;
        for (let i = 0; i < 2 && parent; i++) {
          if (/section|module|block/i.test(String(parent.className || ''))) {
            mark(parent);
            break;
          }
          parent = parent.parentElement;
        }
      });
    }

    // 卡片隐藏后，栏目标题（猜你喜欢 / 榜单 / 分类）和旁边的按钮也要一起收掉
    for (const el of document.querySelectorAll('div, span, h1, h2, h3, p, a')) {
      if (el.children.length) continue;
      const text = (el.textContent || '').trim();
      if (!HOME_TITLE_TEXTS.includes(text)) continue;

      mark(el);
      mark(el.parentElement);
    }
  }

  // 在书架页找「继续阅读」入口，取层级最深（文字最贴合）的那个
  function findContinueButton() {
    const hits = [];
    for (const el of document.querySelectorAll('button, a, div, span')) {
      const text = (el.textContent || '').trim();
      if (text === '继续阅读' || text === '上次读到') hits.push(el);
    }
    hits.sort(
      (a, b) => a.getElementsByTagName('*').length - b.getElementsByTagName('*').length
    );
    return hits[0] || null;
  }

  const LAST_READER_KEY = 'wr-last-reader-url';

  // 记下当前阅读页地址，下次启动直接回到这里
  function rememberReader() {
    if (!location.pathname.startsWith('/web/reader/')) return;
    try {
      localStorage.setItem(LAST_READER_KEY, location.href);
    } catch {}
  }

  // 首次启动时自动进入上次在读的书；一次会话只尝试一次
  function tryAutoOpenBook() {
    if (sessionStorage.getItem('wr-boot') === '1') return;

    // 已经在阅读页，就是上次的位置
    if (location.pathname.startsWith('/web/reader/')) {
      sessionStorage.setItem('wr-boot', '1');
      return;
    }

    if (!location.pathname.includes('/shelf')) return;

    let last = '';
    try {
      last = localStorage.getItem(LAST_READER_KEY) || '';
    } catch {}

    if (last.includes('/web/reader/')) {
      sessionStorage.setItem('wr-boot', '1');
      // 去掉 hash：URL 里带旧位置的话，前端会优先按 hash 定位，
      // 把云端最新进度（其他设备读到的位置）覆盖掉，导致桌面端不同步。
      location.href = last.split('#')[0];
      return;
    }

    // 没有历史地址时，退回书架上的「继续阅读」入口
    const btn = findContinueButton();
    if (!btn) return;

    sessionStorage.setItem('wr-boot', '1');
    btn.click();
  }

  // 页面切换路由时 React 可能把挂件清掉，这里补挂回去。
  // 日间 / 夜间判断统一由 notes.js 的背景同步逻辑负责。
  function ensureClock() {
    if (!document.body.contains(clock)) document.body.appendChild(clock);
  }

  // 未登录时，页面主体是空的；自动点开登录按钮，直接弹出扫码框
  function tryAutoLogin() {
    if (sessionStorage.getItem('wr-login') === '1') return;
    if (document.querySelector('.login_dialog_container')) return;

    const btn = document.querySelector('button.navBar_link_Login');
    if (!btn) return; // 已登录时这个按钮不存在

    sessionStorage.setItem('wr-login', '1');
    btn.click();
  }

  ensureClock();
  hideHomeExtras();
  rememberReader();
  tryAutoOpenBook();
  tryAutoLogin();
  setInterval(() => {
    ensureClock();
    hideHomeExtras();
    rememberReader();
    tryAutoOpenBook();
    tryAutoLogin();
  }, 2000);
  setInterval(tick, 1000);
  render();

  // 关闭或刷新前保存一次
  window.addEventListener('beforeunload', saveSeconds);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') saveSeconds();
  });

})();
