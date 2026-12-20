        const API_URL_FALLBACK = 'https://page.goose.gs.cn';
        let API_URL = API_URL_FALLBACK;

        fetch(API_URL_FALLBACK + '/api/config')
            .then(r => r.json())
            .then(d => { if (d && d.apiUrl) API_URL = d.apiUrl; })
            .catch(function (e) { console.warn('[reset] /api/config 读取失败，使用默认 API 地址', e && e.message || e); });

        function getToken() {
            const params = new URLSearchParams(location.hash.slice(1));
            return params.get('access_token');
        }
        function showMsg(msg, type) {
            const el = document.getElementById('msg');
            el.textContent = msg;
            el.className = 'msg ' + type;
        }

        window.addEventListener('load', () => {
            if (!getToken()) {
                showMsg('重置链接无效或已过期，请重新申请', 'error');
                document.getElementById('submitBtn').disabled = true;
            }
        });

        const E = window.GHAuthErrors;

        function passwordIssue(pw) {
            if (pw.length < 6) return '密码至少 6 位';
            var miss = [];
            if (!/[a-z]/.test(pw)) miss.push('小写字母');
            if (!/[A-Z]/.test(pw)) miss.push('大写字母');
            if (!/[0-9]/.test(pw)) miss.push('数字');
            if (!/[!@#$%^&*()_+\-=\[\]{};'"\\:<>?,.\/`~]/.test(pw)) miss.push('特殊符号');
            return miss.length ? '密码还需包含' + miss.join('、') : null;
        }

        async function submitReset() {
            const token = getToken();
            const password = document.getElementById('password').value;
            const confirm = document.getElementById('confirm').value;
            const btn = document.getElementById('submitBtn');

            if (!token) { showMsg('重置链接无效，请重新申请', 'error'); return; }
            const pwIssue = passwordIssue(password);
            if (pwIssue) { showMsg(pwIssue, 'error'); return; }
            if (password !== confirm) { showMsg('两次密码不一致', 'error'); return; }

            btn.disabled = true;
            btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> 提交中...';

            let res;
            try {
                res = await E.fetchWithTimeout(API_URL + '/api/reset-password', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ token, password })
                });
            } catch (err) {
                showMsg(E.describeNetworkError(err), 'error');
                btn.disabled = false;
                btn.innerHTML = '<i class="fas fa-check"></i> 重置密码';
                return;
            }

            const { data } = await E.readResponse(res);
            if (!res.ok) {
                showMsg(E.message(res, data, 'reset'), 'error');
                btn.disabled = false;
                btn.innerHTML = '<i class="fas fa-check"></i> 重置密码';
                return;
            }
            document.getElementById('formBox').style.display = 'none';
            document.getElementById('doneBox').style.display = 'block';
            setTimeout(() => location.href = '../login/', 2200);
        }
