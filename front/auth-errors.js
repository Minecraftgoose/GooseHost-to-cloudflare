/* ===== 登录 / 注册 / 找回密码：失败原因统一解析 =====
 *
 * 背景：后端不同入口的错误字段并不统一——
 *   /api/register      → { error: '中文原因' } 或 { error: 'User already registered' }
 *   /auth/login        → 透传 GoTrue：{ error: 'invalid_grant', error_description: 'Invalid login credentials' }
 *   /api/forgot-password → { error: '中文原因' }
 *   限流 / 熔断 / 网关  → { error, retryAfter, maintenance } 或直接 502 HTML
 *
 * 这个模块只做三件事，不改后端：
 *   1. 安全读响应（HTML / 空体 / 非法 JSON 都不会抛 SyntaxError）
 *   2. 从所有可能的字段里挑出「能翻译成人话」的那条，英文技术码翻成可行动的中文
 *   3. 实在没有可用信息时，按 HTTP 状态码给出具体兜底，而不是「注册/登录失败」
 *
 * 全局脚本（非 module）：登录页、注册页都直接 <script> 引用。
 * 只返回纯文本，调用方一律用 textContent 展示。
 */
(function (global) {
    'use strict';

    // 重复注册一律走中性口径：不确认邮箱是否注册过，保留防邮箱枚举保护。
    // 与后端 api/utils/signup-guard.js 的 DUPLICATE_EMAIL_MESSAGE 保持一致。
    var DUPLICATE_HINT =
        '若该邮箱已注册，请直接登录或使用「忘记密码」重置；若尚未注册，请查收验证邮件';

    // 英文 / 技术码 → 可行动的中文。顺序即优先级：具体规则放前面。
    var PHRASES = [
        [/maintenance|维护中|写入功能暂时关闭|service maintenance/i, '服务维护中，写入功能暂时关闭，请稍后再试'],
        [/invalid login credentials|invalid_grant|wrong password|incorrect password|invalid password|bad credentials/i, '邮箱或密码错误，请检查后重试'],
        [/email not confirmed|email_not_confirmed|email address not confirmed|confirm your email|please verify your email/i, '邮箱尚未验证，请先查收验证邮件完成验证'],
        [/user already registered|already registered|already exists|user_exists|email already in use|duplicate key|duplicate.*email/i, DUPLICATE_HINT],
        [/user not found|user_not_found/i, '账号不存在或已被注销'],
        [/user is banned|has been banned|user_banned|account.*disabled/i, '该账号已被停用，如有疑问请联系 support@mail.goose.gs.cn'],
        [/password is known to be weak|password.*easy to guess|pwned/i, '该密码太常见，请换一个更难猜的'],
        [/password.*too short/i, '密码长度不符合要求，请检查后重试'],
        [/weak password|weak_password|password is too weak|password.*not strong enough/i, '密码强度不足，请换一个更复杂的密码'],
        [/unable to validate email|invalid email|email.*invalid format|email address is invalid|email_address_invalid|invalid format/i, '邮箱格式不正确，请检查后重试'],
        [/signup.*disabled|signups not allowed|signup is closed|registration.*disabled/i, '注册目前未开放，请稍后再试'],
        [/email rate limit|email_rate_limit_exceeded|too many emails/i, '邮件发送过于频繁，请稍后再试'],
        [/too many requests|rate limit|rate_limit|over_request_rate_limit|request.*frequently|try again later/i, '操作过于频繁，请稍后再试'],
        [/for security purposes, you can only request this after/i, '操作过于频繁，请稍后再试'],
        [/invalid refresh token|refresh_token_not_found|refresh.*expired/i, '登录状态已失效，请重新登录'],
        [/token.*expired|jwt expired|token has expired|otp_expired/i, '验证链接或登录状态已过期，请重新操作'],
        [/email link is invalid|link.*expired|invalid token|token.*invalid/i, '链接已失效或过期，请重新申请'],
        [/no captcha_token found|missing captcha|captcha.*token.*not found/i, '请先完成人机验证'],
        [/already-seen-response|timeout-or-duplicate|expired-input-response|invalid-input-response|chalexpired/i, '人机验证已过期，请重新完成验证'],
        [/sitekey-secret-mismatch|invalid-input-secret|missing-input-secret/i, '人机验证密钥不匹配，请联系管理员检查 hCaptcha 配置'],
        [/captcha verification process failed|captcha_failed/i, '人机验证未能完成校验，请重新验证；若持续失败请联系管理员检查密钥'],
        [/captcha protection: request disallowed|captcha|turnstile|security verification|人机验证/i, '人机验证未通过，请重新完成验证'],
        [/weak_password|password.*too weak|password.*not strong enough/i, '密码强度不足，请换一个更复杂的密码'],
        [/email domain|blocked domain|disposable email|临时邮箱|邮箱域名|不支持该邮箱/i, '该邮箱域名不被支持，请更换邮箱后重试'],
        [/域名无效|domain.*invalid|mx.*not found/i, '邮箱域名无效，请检查拼写'],
        [/database error|internal server error|server error|unexpected error|something went wrong|服务端内部错误|服务器错误/i, '服务端暂时不可用，请稍后再试'],
        [/service unavailable|bad gateway|gateway timeout|temporarily unavailable/i, '服务端暂时不可用，请稍后再试'],
        [/invalid json|malformed json|提交内容格式/i, '提交内容格式有误，请刷新页面后重试'],
        [/failed to fetch|fetch failed|networkerror|network error|load failed|网络连接失败/i, '网络连接失败，请检查网络或代理后重试'],
        [/timeout|timed out|aborterror|请求超时/i, '请求超时，请检查网络后重试'],
        [/access denied|forbidden|permission denied|访问被拒绝/i, '访问被拒绝，如被误拦请联系 support@mail.goose.gs.cn'],
        [/missing.*password|password.*required|email.*required|参数.*缺失/i, '请填写完整的邮箱和密码'],
        [/unexpected token|json.*parse|syntaxerror|服务端返回异常/i, '服务端返回异常，请稍后再试']
    ];

    /** 清洗成可展示的单行文本，控制字符不进 UI，长度封顶防撑破布局。 */
    function clean(s) {
        if (typeof s !== 'string') return '';
        return s.replace(/[\u0000-\u001f\u007f]/g, ' ')
                .replace(/\s+/g, ' ')
                .trim()
                .slice(0, 200);
    }

    // 只有少数含糊的中文值得改写；其余一律原样保留。
    // 后端已经写清楚「暂不支持该邮箱域名」「域名无效，请检查拼写」这类具体原因时，
    // 再统一替换成「邮箱不被支持」反而是把原因改笼统了，违背显示原因的初衷。
    var CN_TWEAKS = [
        [/^服务维护中|维护中，写入功能暂时关闭/, '服务维护中，写入功能暂时关闭，请稍后再试'],
        [/^服务器错误$|^服务端内部错误$|^服务端开小差.*$/, '服务端暂时不可用，请稍后再试'],
        [/^发送失败.*$/, '邮件发送失败，请稍后再试，或联系 support@mail.goose.gs.cn'],
        [/^重置失败，请重试$/, '服务端暂时不可用，请稍后再试'],
        [/^访问被拒绝$/, '访问被拒绝，如被误拦请联系 support@mail.goose.gs.cn'],
        [/^注册失败$|^登录失败$|^操作失败$/, '']      // 空串 → 交给状态码给更具体的话
    ];

    /** 后台密码策略会把长度和所需字符集拼成一句英文，逐条翻成具体要求。 */
    function passwordRule(raw) {
        var out = [];
        var m = /Password should be at least\s+(\d+)\s+characters/i.exec(raw);
        if (m) out.push('至少 ' + m[1] + ' 位');
        if (/Password should contain at least one character of each/i.test(raw)) {
            var groups = [];
            if (/abcdefghijklmnopqrstuvwxyz/.test(raw)) groups.push('小写字母');
            if (/ABCDEFGHIJKLMNOPQRSTUVWXYZ/.test(raw)) groups.push('大写字母');
            if (/0123456789/.test(raw)) groups.push('数字');
            if (/[!@#$%^&*()]/.test(raw)) groups.push('特殊符号');
            var list = groups.length > 1
                ? groups.slice(0, -1).join('、') + '和' + groups[groups.length - 1]
                : groups[0];
            out.push(groups.length ? '同时含' + list : '包含要求的字符类型');
        }
        return out.length ? '密码需' + out.join('，且') : '';
    }

    /** 把一条原始错误翻成可展示的中文；翻不出来返回空串交给状态码兜底。 */
    function translate(raw) {
        var s = clean(raw);
        if (!s) return '';
        var pw = passwordRule(s);
        if (pw) return pw;
        if (/[\u4e00-\u9fa5]/.test(s)) {
            for (var j = 0; j < CN_TWEAKS.length; j++) {
                if (CN_TWEAKS[j][0].test(s)) return CN_TWEAKS[j][1];
            }
            return s;   // 中文业务原因原样展示
        }
        for (var i = 0; i < PHRASES.length; i++) {
            if (PHRASES[i][0].test(s)) return PHRASES[i][1];
        }
        // 纯技术码 / 没命中的英文句子：不展示给用户，避免 invalid_grant、Unexpected token 这类鬼话
        return '';
    }

    /** 收集响应体里所有可能的错误字段，按可信度排序。 */
    function candidates(data) {
        var out = [];
        if (!data || typeof data !== 'object') return out;
        var push = function (v) { if (v != null && v !== '') out.push(v); };
        push(data.error_description);
        push(data.message);
        push(data.msg);
        push(data.error_message);
        push(data.reason);
        if (typeof data.error === 'string') push(data.error);
        else if (data.error && typeof data.error === 'object') {
            push(data.error.message);
            push(data.error.description);
            push(data.error.msg);
            push(data.error.code);
        }
        if (Array.isArray(data.errors)) data.errors.forEach(function (e) {
            push(e && (e.message || e.msg || (typeof e === 'string' ? e : null)));
        });
        push(data.hint);
        // 新版 GoTrue 把真因放 error_code（captcha_failed / weak_password / email_address_invalid…）
        push(data.error_code);
        return out;
    }

    /** 按状态码给具体兜底。action: login | register | forgot */
    function statusFallback(status, action, data) {
        var a = action || 'login';
        if (data && data.maintenance) return '服务维护中，写入功能暂时关闭，请稍后再试';
        if (status === 429) {
            var sec = Number(data && data.retryAfter);
            if (Number.isFinite(sec) && sec > 0) {
                return sec >= 60
                    ? '操作过于频繁，请约 ' + Math.ceil(sec / 60) + ' 分钟后重试'
                    : '操作过于频繁，请 ' + Math.ceil(sec) + ' 秒后重试';
            }
            return '操作过于频繁，请稍后再试';
        }
        if (status === 401) {
            if (a === 'reset') return '重置链接已失效或过期，请重新申请';
            return a === 'login' ? '邮箱或密码错误，请检查后重试' : '登录凭证无效，请重新登录';
        }
        if (status === 403) return '访问被拒绝，如被误拦请联系 support@mail.goose.gs.cn';
        if (status === 404) return '接口不存在，请刷新页面后重试';
        if (status === 409) return DUPLICATE_HINT;
        if (status === 413) return '提交内容过大，请缩减后重试';
        if (status === 400 || status === 422) {
            return a === 'register' ? '注册信息不符合要求，请检查后重试'
                 : a === 'forgot' ? '请求未通过校验，请重新完成人机验证后重试'
                 : a === 'reset' ? '重置信息不符合要求，请检查后重试'
                 : '提交信息不符合要求，请检查后重试';
        }
        if (status >= 500) return '服务端暂时不可用（HTTP ' + status + '），请稍后再试';
        if (!status) return '未收到服务端响应，请检查网络后重试';
        return '请求失败（HTTP ' + status + '），请稍后再试';
    }

    /**
     * 失败时的最终展示文案。
     * @param {Response} res
     * @param {object} data  readResponse() 的结果
     * @param {string} action login | register | forgot
     */
    function message(res, data, action) {
        var list = candidates(data);
        for (var i = 0; i < list.length; i++) {
            var t = translate(list[i]);
            if (t) {
                // 后端中文文案已经带等待时间就原样用；只有通用「频繁」才补秒数
                var sec = Number(data && data.retryAfter);
                if (res && res.status === 429 && Number.isFinite(sec) && sec > 0
                    && /频繁|稍后/.test(t) && !/\d+\s*(秒|分钟)/.test(t)) {
                    t += sec >= 60
                        ? '（约 ' + Math.ceil(sec / 60) + ' 分钟）'
                        : '（' + Math.ceil(sec) + ' 秒）';
                }
                return t;
            }
        }
        return statusFallback(res ? res.status : 0, action, data);
    }

    /** 安全读响应：HTML 错误页 / 空体 / 非法 JSON 一律返回 {}，绝不抛。 */
    async function readResponse(res) {
        var raw = '';
        try { raw = await res.text(); } catch { raw = ''; }
        var data = null;
        if (raw) {
            try { data = JSON.parse(raw); } catch { data = null; }
        }
        return {
            data: data && typeof data === 'object' && !Array.isArray(data) ? data : {},
            raw: raw || ''
        };
    }

    /** 带超时的 fetch，避免请求挂住时按钮永远转圈、永远没有「原因」。 */
    async function fetchWithTimeout(url, opts, ms, fetchImpl) {
        var fn = fetchImpl || global.fetch;
        var timeoutMs = Number(ms) > 0 ? Number(ms) : 20000;
        var ctrl = new AbortController();
        var timer = setTimeout(function () { ctrl.abort(); }, timeoutMs);
        try {
            return await fn(url, Object.assign({}, opts, { signal: ctrl.signal }));
        } catch (err) {
            if (err && err.name === 'AbortError') {
                var e = new Error('请求超时');
                e.isTimeout = true;
                throw e;
            }
            throw err;
        } finally {
            clearTimeout(timer);
        }
    }

    /** fetch 抛异常时的可行动文案，不把 Failed to fetch / SyntaxError 摆给用户。 */
    function describeNetworkError(err) {
        if (err && err.isTimeout) return '请求超时（20 秒内未响应），请检查网络后重试';
        var s = clean(err && err.message);
        if (s && /[\u4e00-\u9fa5]/.test(s)) return s;   // 我们自己抛的业务文案
        var t = translate(s);
        if (t) return t;
        return '网络连接失败，未能连上服务器，请检查网络或代理后重试';
    }

    global.GHAuthErrors = {
        readResponse: readResponse,
        fetchWithTimeout: fetchWithTimeout,
        message: message,
        describeNetworkError: describeNetworkError,
        translate: translate
    };
})(window);
