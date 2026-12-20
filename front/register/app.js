        const API_URL_FALLBACK = 'https://page.goose.gs.cn';
        let API_URL = API_URL_FALLBACK;

        // 与登录页一致：实例地址可能变，硬编码会让失败永远只能报「网络错误」
        fetch(API_URL_FALLBACK + '/api/config')
            .then(r => r.json())
            .then(d => {
                if (d && d.apiUrl) { window.API_URL = d.apiUrl; API_URL = d.apiUrl; }
                setupCaptcha(d && d.hcaptchaSiteKey);
            })
            .catch(function (e) { console.warn('[register] /api/config 读取失败，验证码可能不可用', e && e.message || e); });

        const E = window.GHAuthErrors;

        var captchaSiteKey = null;
        function setupCaptcha(sitekey) {
            captchaSiteKey = String(sitekey || '');
            var box = document.getElementById('registerCaptcha');
            if (!box) return;
            if (!captchaSiteKey) { box.textContent = '人机验证未配置，请联系管理员'; return; }
            window.GHCaptcha.mount('register', box, { sitekey: captchaSiteKey }).catch(function () {
                box.textContent = '人机验证加载失败，请刷新页面重试';
            });
        }
        function passwordIssue(pw) {
            if (pw.length < 6) return '密码至少 6 位';
            var miss = [];
            if (!/[a-z]/.test(pw)) miss.push('小写字母');
            if (!/[A-Z]/.test(pw)) miss.push('大写字母');
            if (!/[0-9]/.test(pw)) miss.push('数字');
            if (!/[!@#$%^&*()_+\-=\[\]{};'"\\:<>?,.\/`~]/.test(pw)) miss.push('特殊符号');
            return miss.length ? '密码还需包含' + miss.join('、') : null;
        }

        function takeCaptcha() {
            if (captchaSiteKey === null) { showMsg('人机验证尚未就绪，请刷新页面重试'); return null; }
            if (!captchaSiteKey) { showMsg('人机验证未配置，请联系管理员'); return null; }
            var t = window.GHCaptcha.token('register');
            if (!t) { showMsg('请先完成人机验证'); window.GHCaptcha.execute('register'); return null; }
            return t;
        }
        function resetCaptcha() {
            if (captchaSiteKey) { try { window.GHCaptcha.reset('register'); } catch (e) { console.warn('[register/app.js] 忽略非关键异常', typeof e !== 'undefined' ? (e && e.message) || e : ''); } }
        }

        function activateDotBg() {
            const bgLayer = document.getElementById('bgLayer');
            if (bgLayer) bgLayer.classList.add('loaded');
        }
        activateDotBg();

        function showMsg(msg, type = 'error') {
            const el = document.getElementById('msg');
            el.textContent = msg;
            el.className = 'msg ' + type;
        }

        const BLOCKED_EMAIL_DOMAINS = [
            'text.com', 'tempmail.com', 'guerrillamail.com', 'mailinator.com',
            'throwaway.email', 'temp-mail.org', 'fakeinbox.com', 'trashmail.com',
            'mailnesia.com', 'tempr.email', 'dispostable.com', 'maildrop.cc',
            'getnada.com', 'yopmail.com', 'sharklasers.com', 'guerrillamailblock.com',
            'pokemail.net', 'spam4.me', 'grr.la', 'mailcatch.com',
            '10minutemail.com', '10minutemail.net', '20minutemail.com',
            'mailforspam.com', 'incognitomail.com', 'incognitomail.net',
            'tempail.com', 'tempmailaddress.com', 'fakemailgenerator.com',
            'emailondeck.com', 'mintemail.com', 'getairmail.com',
        ];

        function validateEmail(email) {
            if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return '邮箱格式不正确';
            const domain = email.split('@')[1].toLowerCase();
            if (BLOCKED_EMAIL_DOMAINS.some(d => domain === d || domain.endsWith('.' + d))) {
                return '暂不支持该邮箱域名，请使用真实邮箱';
            }
            return null;
        }

        async function register(e) {
            e.preventDefault();
            const nickname = document.getElementById('nickname').value.trim();
            const email = document.getElementById('email').value.trim();
            const password = document.getElementById('password').value;
            const confirmPassword = document.getElementById('confirmPassword').value;
            const btn = document.getElementById('registerBtn');

            if (!nickname) { showMsg('请填写昵称', 'error'); return; }
            if (nickname.length < 2 || nickname.length > 20) { showMsg('昵称长度需为 2-20 个字符', 'error'); return; }
            if (!/^[一-龥a-zA-Z0-9_ \-]+$/.test(nickname)) { showMsg('昵称仅支持中英文、数字、下划线、空格和连字符', 'error'); return; }
            const emailError = validateEmail(email);
            if (emailError) { showMsg(emailError, 'error'); return; }
            if (password !== confirmPassword) { showMsg('两次密码不一致', 'error'); return; }
            const pwIssue = passwordIssue(password);
            if (pwIssue) { showMsg(pwIssue, 'error'); return; }

            const captchaToken = takeCaptcha();
            if (captchaToken === null) return;

            btn.disabled = true;
            btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> 注册中...';

            function resetBtn() {
                btn.disabled = false;
                btn.innerHTML = '<i class="fas fa-user-plus"></i> 注册';
            }

            let res;
            try {
                res = await E.fetchWithTimeout(API_URL + '/api/register', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ email, password, nickname, captchaToken })
                });
            } catch (err) {
                showMsg(E.describeNetworkError(err), 'error');
                resetCaptcha();
                resetBtn();
                return;
            }
            resetCaptcha();

            // 后端返回 { error: '…' }，旧版只读 data.msg，于是所有具体原因
            // 都被吞成一句「注册失败」。这里统一从全部字段里解析并翻译。
            const { data } = await E.readResponse(res);
            if (!res.ok) {
                showMsg(E.message(res, data, 'register'), 'error');
                resetBtn();
                return;
            }

            showMsg('注册成功！请查收验证邮件', 'success');
            setTimeout(() => location.href = '../login/', 2000);
        }
