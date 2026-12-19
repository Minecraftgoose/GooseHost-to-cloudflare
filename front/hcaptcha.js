/* ===== 人机验证组件 =====
 * 显式渲染 hCaptcha，多个表单可各自挂一个，互不抢 token。
 * 每次提交后都要重置：token 只能用一次，过期或重试再用会被服务端拒掉。
 */
(function (global) {
    'use strict';

    var SRC = 'https://js.hcaptcha.com/1/api.js?render=explicit&onload=__ghHcaptchaOnload';
    var TIMEOUT_MS = 12000;
    var entries = {};
    var apiPromise = null;

    function theme() {
        return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
    }

    function loadApi() {
        if (apiPromise) return apiPromise;
        apiPromise = new Promise(function (resolve, reject) {
            var started = Date.now();
            var settled = false;
            function finish(err) {
                if (settled) return;
                settled = true;
                clearInterval(timer);
                if (err) reject(err); else resolve(global.hcaptcha);
            }
            global.__ghHcaptchaOnload = function () { finish(); };
            var timer = setInterval(function () {
                if (global.hcaptcha && typeof global.hcaptcha.render === 'function') finish();
                else if (Date.now() - started > TIMEOUT_MS) finish(new Error('hcaptcha load timeout'));
            }, 100);
            var s = document.createElement('script');
            s.src = SRC;
            s.async = true;
            s.defer = true;
            s.onerror = function () { finish(new Error('hcaptcha script blocked')); };
            document.head.appendChild(s);
        });
        return apiPromise;
    }

    function render(e) {
        e.token = '';
        e.widgetId = global.hcaptcha.render(e.el, {
            sitekey: e.sitekey,
            theme: e.theme,
            size: e.size || 'normal',
            callback: function (t) { e.token = t || ''; notify(e, !!e.token); },
            'expired-callback': function () { e.token = ''; notify(e, false); },
            'chalexpired-callback': function () { e.token = ''; notify(e, false); },
            'error-callback': function () { e.token = ''; notify(e, false); }
        });
    }

    function notify(e, ok) {
        if (typeof e.onChange === 'function') {
            try { e.onChange(ok); } catch (err) { console.warn('[hcaptcha.js] 回调异常不影响验证本身', err && err.message ? err.message : ''); }
        }
    }

    function mount(key, el, opts) {
        opts = opts || {};
        if (!el || !opts.sitekey) return Promise.reject(new Error('missing sitekey'));
        var e = entries[key] = {
            el: el, sitekey: String(opts.sitekey), theme: theme(), size: opts.size,
            onChange: opts.onChange, widgetId: null, token: ''
        };
        return loadApi().then(function () { render(e); return true; });
    }

    function token(key) {
        var e = entries[key];
        return e ? e.token || '' : '';
    }

    function reset(key) {
        var e = entries[key];
        if (!e) return;
        e.token = '';
        if (e.widgetId != null && global.hcaptcha && typeof global.hcaptcha.reset === 'function') {
            try { global.hcaptcha.reset(e.widgetId); } catch (err) { console.warn('[hcaptcha.js] 重置失败时下次提交会给出新提示', err && err.message ? err.message : ''); }
        }
        notify(e, false);
    }

    function execute(key) {
        var e = entries[key];
        if (!e || e.widgetId == null || !global.hcaptcha || !global.hcaptcha.execute) return;
        try { global.hcaptcha.execute(e.widgetId); } catch (err) { console.warn('[hcaptcha.js] 已显示提示，用户可手动点', err && err.message ? err.message : ''); }
    }

    // 主题三态会改 html[data-theme]；hCaptcha 的主题在渲染时定死，只能重建。
    if (global.MutationObserver) {
        var mo = new MutationObserver(function () {
            var t = theme();
            Object.keys(entries).forEach(function (k) {
                var e = entries[k];
                if (e.theme === t || !global.hcaptcha) return;
                e.theme = t;
                e.el.innerHTML = '';
                e.widgetId = null;
                render(e);
            });
        });
        mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    }

    global.GHCaptcha = { mount: mount, token: token, reset: reset, execute: execute, ready: loadApi };
})(window);
