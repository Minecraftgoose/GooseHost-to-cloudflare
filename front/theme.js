/* ===== GooseHost 全站主题切换 =====
 * 三态循环：浅色 → 深色 → 跟随系统
 * - 偏好写入 localStorage（键 gh-theme），跨页面共享
 * - 跟随系统时用 matchMedia 实时响应，系统切换立即生效
 * - 按钮为固定悬浮按钮（右上角），不侵入各页面现有布局
 */
(function () {
  'use strict';

  var STORAGE_KEY = 'gh-theme';
  var MODES = ['light', 'dark', 'system'];
  var LABEL = { light: '浅色', dark: '深色', system: '跟随系统' };
  var ICON = { light: 'fa-sun', dark: 'fa-moon', system: 'fa-circle-half-stroke' };

  var mql = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

  function readMode() {
    try {
      var v = localStorage.getItem(STORAGE_KEY);
      if (MODES.indexOf(v) !== -1) return v;
    } catch (e) { console.warn('[theme.js] 忽略非关键异常', typeof e !== 'undefined' ? (e && e.message) || e : ''); }
    return 'system';
  }

  function saveMode(m) {
    try { localStorage.setItem(STORAGE_KEY, m); } catch (e) { console.warn('[theme.js] 忽略非关键异常', typeof e !== 'undefined' ? (e && e.message) || e : ''); }
  }

  function systemIsDark() {
    return mql ? mql.matches : false;
  }

  function resolve(mode) {
    if (mode === 'system') return systemIsDark() ? 'dark' : 'light';
    return mode;
  }

  function apply() {
    var mode = readMode();
    var theme = resolve(mode);
    var root = document.documentElement;
    root.setAttribute('data-theme', theme);
    root.setAttribute('data-theme-mode', mode);
    root.style.colorScheme = theme;
    syncButton(mode, theme);
  }

  function syncButton(mode, theme) {
    var btn = document.getElementById('ghThemeToggle');
    if (!btn) return;
    var icon = btn.querySelector('i');
    if (icon) {
      icon.className = 'fas ' + ICON[mode];
    }
    var tip = mode === 'system' ? LABEL[mode] + '（当前' + LABEL[theme] + '）' : LABEL[mode];
    btn.setAttribute('title', '主题：' + tip + ' · 点击切换');
    btn.setAttribute('aria-label', '切换主题，当前' + tip);
    var dot = btn.querySelector('.gh-theme-dot');
    if (dot) dot.textContent = '';
  }

  function buildButton() {
    if (document.getElementById('ghThemeToggle')) return;
    var btn = document.createElement('button');
    btn.id = 'ghThemeToggle';
    btn.className = 'gh-theme-toggle';
    btn.type = 'button';
    btn.innerHTML = '<i class="fas fa-circle-half-stroke"></i><span class="gh-theme-dot"></span>';
    btn.addEventListener('click', function () {
      var cur = readMode();
      var next = MODES[(MODES.indexOf(cur) + 1) % MODES.length];
      saveMode(next);
      apply();
    });
    document.body.appendChild(btn);
  }

  var COLLISION_GAP = 12;

  /**
   * 右下角可能还有别的悬浮件（发布球、第三方客服挂件等），叠在一起会互相挡住。
   *
   * 旧实现有两个坑：
   *   1) 把 .bg-layer / .pg-modal 这类 position:fixed; inset:0 的全屏层也当成
   *      「挂件」，于是 clash 恒为 true；
   *   2) 命中后一律把按钮写死成 bottom:70px，而广场的第二个发布球正好在
   *      72~120px —— 本来不撞，反倒被自己挪过去压在别人身上。
   *
   * 现在改成：先排除全屏层、遮罩、pointer-events:none 的装饰层，只收集
   * 右下角这一列真正可交互的 fixed 元素；再从各页面 CSS 给出的设计位置出发，
   * 迭代把自己抬到所有相交挂件中最靠上那个的上方，留 12px 间距。
   * 各页面已经为按钮留好了位置（广场 18px、dashboard 手机 92px），
   * 正常情况下一次都不用挪。
   */
  function avoidCollision() {
    var btn = document.getElementById('ghThemeToggle');
    if (!btn) return;
    // 先清掉上次写的内联值，读回当前页面 CSS 的设计位置
    btn.style.bottom = '';
    var base = parseFloat(getComputedStyle(btn).bottom) || 18;
    var h = btn.offsetHeight || 38;
    var w = btn.offsetWidth || 38;
    var left = btn.getBoundingClientRect().left;
    var widgets = [];

    Array.prototype.forEach.call(document.querySelectorAll('body *'), function (el) {
      if (el === btn || btn.contains(el)) return;
      var cs = getComputedStyle(el);
      if (cs.position !== 'fixed' || cs.display === 'none' ||
          cs.visibility === 'hidden' || +cs.opacity === 0) return;
      var r = el.getBoundingClientRect();
      if (r.width < 8 || r.height < 8) return;
      // 全屏背景 / 弹窗遮罩不算悬浮挂件
      if (r.width >= innerWidth * 0.9 && r.height >= innerHeight * 0.9) return;
      // 纯装饰、不可点击的层（点阵背景、toast 等）也不算
      if (cs.pointerEvents === 'none') return;
      // 只关心右下角这一列
      if (r.right < left - 40 || r.top > innerHeight) return;
      widgets.push(r);
    });

    var bottom = base;
    for (var pass = 0; pass < 8; pass++) {
      var top = innerHeight - bottom - h;
      var box = { left: left, right: left + w, top: top, bottom: top + h };
      var hitTop = Infinity;
      widgets.forEach(function (r) {
        if (r.right < box.left || r.left > box.right ||
            r.bottom < box.top || r.top > box.bottom) return;
        if (r.top < hitTop) hitTop = r.top;
      });
      if (hitTop === Infinity) break;
      // 抬到相交挂件中最靠上那个的上方
      bottom = innerHeight - hitTop + COLLISION_GAP;
    }
    bottom = Math.min(bottom, innerHeight - h - 8);
    btn.style.bottom = bottom > base + 1 ? bottom + 'px' : '';
  }

  var resizeTimer = null;

  function init() {
    apply();
    buildButton();
    apply();
    // 外部悬浮件 / 发布球可能晚于本脚本出现，延后再判几次
    setTimeout(avoidCollision, 300);
    setTimeout(avoidCollision, 800);
    setTimeout(avoidCollision, 2500);
    // 横竖屏切换、窗口缩放后重新量测
    window.addEventListener('resize', function () {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(avoidCollision, 150);
    });

    if (mql) {
      var onChange = function () { if (readMode() === 'system') apply(); };
      if (mql.addEventListener) mql.addEventListener('change', onChange);
      else if (mql.addListener) mql.addListener(onChange);
    }

    // 多标签页同步
    window.addEventListener('storage', function (e) {
      if (e.key === STORAGE_KEY) apply();
    });
  }

  // 尽早应用，避免闪烁（DOM 未就绪时只设置属性，按钮稍后构建）
  apply();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
