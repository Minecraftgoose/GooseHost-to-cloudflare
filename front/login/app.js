        const API_URL_FALLBACK = 'https://page.goose.gs.cn';
        let API_URL = API_URL_FALLBACK;

        fetch(API_URL_FALLBACK + '/api/config')
            .then(r => r.json())
            .then(d => {
                if (d && d.apiUrl) { 
                    window.API_URL = d.apiUrl;
                    API_URL = d.apiUrl; 
                }
                setupCaptcha(d && d.hcaptchaSiteKey);
            })
            .catch(function (e) { console.warn('[login] /api/config 读取失败，验证码可能不可用', e && e.message || e); });

        function activateDotBg() {
            const bgLayer = document.getElementById('bgLayer');
            if (bgLayer) bgLayer.classList.add('loaded');
        }
        activateDotBg();

        // 已有会话时直接进面板，replace 不留下本页历史记录。
        (function () {
            if (location.hash.indexOf('access_token=') >= 0) return;
            if (!localStorage.getItem('sb_token')) return;
            location.replace('/dashboard');
        })();

        (function() {
            var hash = window.location.hash;
            if (hash) {
                var params = new URLSearchParams(hash.slice(1));
                var token = params.get('access_token');
                var refresh = params.get('refresh_token');
                var type = params.get('type');
                if (token && type === 'signup') {
                    history.replaceState(null, '', window.location.pathname);
                    showMsg('邮箱已验证成功！', 'success');
                    localStorage.setItem('sb_token', token);
                    if (refresh) localStorage.setItem('sb_refresh_token', refresh);
                    fetch((window.API_URL || API_URL) + '/api/me', {
                        headers: { 'Authorization': 'Bearer ' + token }
                    })
                    .then(function (r) { return r.json(); })
                    .then(function (d) {
                        if (d && d.email) {
                            localStorage.setItem('sb_user', JSON.stringify({
                                email: d.email,
                                raw_user_meta_data: { nickname: d.nickname || '' }
                            }));
                        }
                    })
                    .catch(function (e) { console.warn('[login] 登录态预检失败', e && e.message || e); })
                    .finally(function () {
                        setTimeout(function() { location.href = '/dashboard'; }, 1500);
                    });
                }
            }
        })();

        function showMsg(msg, type) {
            const el = document.getElementById('msg');
            el.textContent = msg;
            el.className = 'msg ' + type;
        }

        const E = window.GHAuthErrors;

        var captchaSiteKey = null;
        function setupCaptcha(sitekey) {
            captchaSiteKey = String(sitekey || '');
            var C = window.GHCaptcha;
            [['login', 'loginCaptcha'], ['forgot', 'forgotCaptcha']].forEach(function (p) {
                var box = document.getElementById(p[1]);
                if (!box) return;
                if (!captchaSiteKey) { box.textContent = '人机验证未配置，请联系管理员'; return; }
                C.mount(p[0], box, { sitekey: captchaSiteKey }).catch(function () {
                    box.textContent = '人机验证加载失败，请刷新页面重试';
                });
            });
        }
        function takeCaptcha(key, show) {
            if (captchaSiteKey === null) { show('人机验证尚未就绪，请刷新页面重试', 'error'); return null; }
            if (!captchaSiteKey) { show('人机验证未配置，请联系管理员', 'error'); return null; }
            var t = window.GHCaptcha.token(key);
            if (!t) {
                show('请先完成人机验证', 'error');
                window.GHCaptcha.execute(key);
                return null;
            }
            return t;
        }
        function resetCaptcha(key) {
            if (captchaSiteKey) { try { window.GHCaptcha.reset(key); } catch (e) { console.warn('[login/app.js] 忽略非关键异常', typeof e !== 'undefined' ? (e && e.message) || e : ''); } }
        }


        function resetLoginBtn() {
            const btn = document.getElementById('loginBtn');
            btn.disabled = false;
            btn.innerHTML = '<i class="fas fa-sign-in-alt"></i> 登录';
        }

        async function login() {
            const email = document.getElementById('email').value.trim();
            const password = document.getElementById('password').value;
            const btn = document.getElementById('loginBtn');

            if (!email || !password) {
                showMsg('请填写邮箱和密码', 'error');
                return;
            }

            const captchaToken = takeCaptcha('login', showMsg);
            if (captchaToken === null) return;

            btn.disabled = true;
            btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> 登录中...';

            let res;
            try {
                res = await E.fetchWithTimeout(API_URL + '/auth/login', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ email, password, captchaToken })
                });
            } catch (err) {
                showMsg(E.describeNetworkError(err), 'error');
                resetCaptcha('login');
                resetLoginBtn();
                return;
            }
            resetCaptcha('login');

            // 502 网关会返回 HTML 错误页，readResponse 内部吞掉解析异常，
            // 不会再让 "Unexpected token '<'" 这种技术错误出现在用户界面上。
            const { data } = await E.readResponse(res);

            if (!res.ok) {
                showMsg(E.message(res, data, 'login'), 'error');
                resetLoginBtn();
                return;
            }
            if (!data.access_token) {
                showMsg('登录响应缺少访问令牌，请刷新页面重试', 'error');
                resetLoginBtn();
                return;
            }

            localStorage.setItem('sb_token', data.access_token);
            localStorage.setItem('sb_user', JSON.stringify(data.user || { email }));
            if (data.refresh_token) localStorage.setItem('sb_refresh_token', data.refresh_token);

            showMsg('登录成功！', 'success');
            setTimeout(() => location.href = '/dashboard', 600);
        }

        document.addEventListener('keypress', (e) => {
            if (e.key === 'Enter') login();
        });

        function showForgot() {
            document.getElementById('forgotModal').style.display = 'flex';
            document.getElementById('forgotEmail').focus();
        }
        function hideForgot() {
            document.getElementById('forgotModal').style.display = 'none';
            document.getElementById('forgotMsg').className = 'msg';
        }
        function showForgotMsg(msg, type) {
            const el = document.getElementById('forgotMsg');
            el.textContent = msg;
            el.className = 'msg ' + type;
        }
        async function submitForgot() {
            const email = document.getElementById('forgotEmail').value.trim();
            const btn = document.getElementById('forgotBtn');
            if (!email) { showForgotMsg('请输入邮箱', 'error'); return; }
            const captchaToken = takeCaptcha('forgot', showForgotMsg);
            if (captchaToken === null) return;

            btn.disabled = true;
            btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> 发送中...';

            let res;
            try {
                res = await E.fetchWithTimeout(API_URL + '/api/forgot-password', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ email, captchaToken })
                });
            } catch (err) {
                showForgotMsg(E.describeNetworkError(err), 'error');
                resetCaptcha('forgot');
                btn.disabled = false;
                btn.innerHTML = '<i class="fas fa-paper-plane"></i> 发送重置邮件';
                return;
            }

            resetCaptcha('forgot');
            const { data } = await E.readResponse(res);
            if (!res.ok) {
                showForgotMsg(E.message(res, data, 'forgot'), 'error');
                btn.disabled = false;
                btn.innerHTML = '<i class="fas fa-paper-plane"></i> 发送重置邮件';
                return;
            }
            showForgotMsg(data.message || '重置邮件已发送，请查收', 'success');
            btn.innerHTML = '<i class="fas fa-check"></i> 已发送';
            setTimeout(hideForgot, 2600);
        }

        /* ===== 安全通告走马灯（与 dashboard 同款：超宽才滚动、hover 暂停） ===== */
        (function initAnnouncementMarquee() {
            try {
                var scrollEl = document.getElementById('announcementScroll');
                var trackEl = document.getElementById('announcementTrack');
                var textEl = document.getElementById('announcementText');
                if (!scrollEl || !trackEl || !textEl) return;
                // 减少动效偏好 / 无 hover 的触屏设备不滚动、不复制文本：
                // 滚动中的链接很难点，触屏没有 hover 暂停，降级为可手动横向滑动
                var mm = window.matchMedia;
                var reduce = mm && mm('(prefers-reduced-motion: reduce)').matches;
                var noHover = mm && mm('(hover: none)').matches;
                if (reduce || noHover) return;
                if (textEl.scrollWidth > scrollEl.clientWidth + 4) {
                    var clone = textEl.cloneNode(true);
                    clone.removeAttribute('id');
                    trackEl.appendChild(clone);
                    scrollEl.classList.add('has-marquee');
                    trackEl.classList.add('scrolling');
                    var duration = Math.max(8, Math.round(textEl.scrollWidth / 40));
                    trackEl.style.setProperty('--ann-duration', duration + 's');
                }
            } catch (e) { console.warn('[login/app.js] 忽略非关键异常', typeof e !== 'undefined' ? (e && e.message) || e : ''); }
        })();
