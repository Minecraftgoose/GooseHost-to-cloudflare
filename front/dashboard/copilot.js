(function () {
    'use strict';
    var API_FALLBACK = 'https://page.goose.gs.cn';

    // 旧版虚拟文件系统在浏览器里留下的数据库；功能已移除，顺手清掉，不阻塞渲染。
    // 聊天记录用的是另一个库（goosehost_copilot_chat），不在这里。
    try {
        if (typeof indexedDB !== 'undefined' && indexedDB.deleteDatabase) {
            indexedDB.deleteDatabase('goosehost_copilot_vfs');
        }
    } catch (e) {  console.warn('[dashboard/copilot.js] 忽略非关键异常', typeof e !== 'undefined' ? (e && e.message) || e : ''); }

    // 统一走后端代理 /api/ai/chat：模型与 API Key 一律由服务端（AI_API_KEYS /
    // AI_PROVIDER / AI_MODEL 等环境变量）配置，前端不再支持自定义 endpoint / apiKey / model。
    function chatEndpoint() {
        if (window.COPILOT_CHAT_URL) return window.COPILOT_CHAT_URL;
        var base = (window.API_URL || API_FALLBACK).replace(/\/$/, '');
        return base + '/api/ai/chat';
    }
    /* ===== 引擎 / 模型选择器 =====
       两套引擎：
         · goose —— 原有 GooseHost Copilot，服务端默认 provider
         · agnes —— 外部融合模型，支持联网检索、深度思考、生图
       前端只发「引擎标识 + 模型名」，Key 全在后端环境变量里，永不外泄。 */
    /* ===== 模型（唯一需要用户选的东西）=====
       能力不再按引擎割裂：联网检索与深度思考由服务端默认开启（换哪个模型都有），
       站点管理、联网检索、生图都是「工具」，由模型自己判断要不要调。
       所以这里只描述模型本身，不再有 caps / 模式 / 开关。 */
    var ENGINES = [
        { id: 'goose',       label: 'GooseHost Copilot', provider: null,    model: null,              tools: true },
        { id: 'agnes-flash', label: 'Agnes Flash',      provider: 'agnes', model: 'agnes-2.5-flash', tools: true },
        { id: 'agnes-pro',   label: 'Agnes Pro',        provider: 'agnes', model: 'agnes-2.5-pro',   tools: true }
    ];
    var ENGINE_KEY = 'cop_engine_v1';
    var currentEngine = ENGINES[0];

    function loadEnginePref() {
        try {
            var id = localStorage.getItem(ENGINE_KEY);
            var found = ENGINES.filter(function (e) { return e.id === id; })[0];
            if (found) currentEngine = found;
        } catch (e) {  console.warn('[dashboard/copilot.js] 忽略非关键异常', typeof e !== 'undefined' ? (e && e.message) || e : ''); }
    }
    function saveEnginePref() {
        try { localStorage.setItem(ENGINE_KEY, currentEngine.id); } catch (e) {  console.warn('[dashboard/copilot.js] 忽略非关键异常', typeof e !== 'undefined' ? (e && e.message) || e : ''); }
    }
    function isAgnes() { return currentEngine.provider === 'agnes'; }

    /* ===== 模型选择器 UI =====
       位置：输入框上方（原「赞美Minecraft_goose」chip 所在的那一行）。
       收起时是一个 chip，展开为面板：引擎列表 + 能力开关。 */
    function mountModelPicker() {
        var wrap = document.getElementById('copInputWrap') || document.querySelector('.cop-input-wrap');
        var bar = document.getElementById('copQuick');
        if (!wrap || !bar) return;

        // 收起态 chip
        var chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'cop-tool-chip cop-model-chip';
        chip.id = 'copModelChip';
        bar.insertBefore(chip, bar.firstChild);

        // 展开面板
        var panel = document.createElement('div');
        panel.className = 'cop-model-panel';
        panel.id = 'copModelPanel';
        panel.style.display = 'none';
        bar.parentNode.insertBefore(panel, bar.nextSibling);

        function renderChip() {
            chip.innerHTML = '<i class="fas fa-cube"></i> '
                + esc(currentEngine.label) + ' <span class="cop-model-caret">▾</span>';
            chip.setAttribute('aria-expanded', panel.style.display === 'none' ? 'false' : 'true');
        }
        function renderPanel() {
            var list = ENGINES.map(function (e) {
                var on = e.id === currentEngine.id;
                return '<button type="button" class="cop-model-item' + (on ? ' active' : '') + '" data-engine="' + esc(e.id) + '">'
                    + '<span class="cop-model-dot"></span>'
                    + '<span class="cop-model-name">' + esc(e.label) + '</span>'
                    + (on ? '<span class="cop-model-check"><i class="fas fa-check"></i></span>' : '')
                    + '</button>';
            }).join('');

            panel.innerHTML = '<div class="cop-model-title">选择模型</div>' + list;

            Array.prototype.forEach.call(panel.querySelectorAll('.cop-model-item'), function (b) {
                b.onclick = function (ev) {
                    // 必须阻止冒泡：下面 renderPanel() 会重建 innerHTML，
                    // 令 e.target 脱离文档，document 上的「点击别处收起」判断
                    // panel.contains(e.target) 就会变成 false，导致刚选完就被关掉。
                    if (ev && ev.stopPropagation) ev.stopPropagation();
                    var id = b.getAttribute('data-engine');
                    var e = ENGINES.filter(function (x) { return x.id === id; })[0];
                    if (!e) return;
                    currentEngine = e;
                    saveEnginePref();
                    renderChip(); renderPanel();
                };
            });
        }
        chip.onclick = function (e) {
            e.stopPropagation();
            var showing = panel.style.display !== 'none';
            panel.style.display = showing ? 'none' : 'block';
            if (!showing) renderPanel();
            renderChip();
        };

        loadEnginePref();
        renderChip();
        panel.style.display = 'none';

        // 点击别处 / 按 Esc 收起
        document.addEventListener('click', function (e) {
            if (panel.style.display === 'none') return;
            if (panel.contains(e.target) || chip.contains(e.target)) return;
            panel.style.display = 'none';
            renderChip();
        });
        document.addEventListener('keydown', function (e) {
            if (e.key === 'Escape' && panel.style.display !== 'none') {
                panel.style.display = 'none';
                renderChip();
            }
        });
    }

    function syncPlaceholder() {
        var input = document.getElementById('copInput');
        if (!input) return;
        input.placeholder = '问我站点、平台数据，或说「画一张…」，Enter 发送';
    }

    function buildChatBody(messages, stream) {
        var body = { messages: messages, temperature: 0.3 };
        // 工具对所有模型开放：站点管理 + 联网检索 + 生图一视同仁，
        // 用不用、什么时候用由模型自己判断，用户不需要切模式。
        body.tools = TOOLS;
        if (currentEngine.provider) body.provider = currentEngine.provider;
        if (currentEngine.model) body.model = currentEngine.model;
        // 联网检索与深度思考：服务端默认开启（换哪个模型都有），
        // 这里不传开关，避免前端状态和服务端行为不一致。
        if (stream) body.stream = true;
        return JSON.stringify(body);
    }
    function botIcon(size) {
        var s = size || 50;
        return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" '
            + 'width="' + s + '" height="' + s + '" fill="none">'
            + '<path d="M 50 10 H 20 C 20 10 10 10 10 50" stroke="currentColor" stroke-width="10" stroke-linecap="square" />'
            + '<path d="M 50 90 H 80 C 80 90 90 90 90 50" stroke="currentColor" stroke-width="10" stroke-linecap="square" />'
            + '<circle cx="50" cy="50" r="5" fill="currentColor" />'
            + '</svg>';
    }
    var PUBLIC_BASE = window.COPILOT_PUBLIC_BASE || 'https://page.goose.gs.cn';
    var MAX_FILE_SIZE = 200 * 1024;     
    var ALLOWED_EXTS = new Set([
        'html', 'htm', 'css', 'js', 'mjs', 'cjs', 'md', 'markdown',
        'json', 'txt', 'text', 'svg', 'xml', 'yml', 'yaml', 'toml',
        'ini', 'conf', 'cfg', 'csv', 'ts', 'tsx', 'jsx', 'py',
        'c', 'cpp', 'cc', 'h', 'hpp', 'java', 'go', 'rs',
        'sh', 'bash', 'zsh', 'vue', 'svelte', 'wasm'
    ]);
    function extOf(path) {
        var dot = String(path).lastIndexOf('.');
        return dot === -1 ? '' : String(path).slice(dot + 1).toLowerCase();
    }
    function apiBase() {
        try {
            if (typeof API_URL !== 'undefined' && API_URL) return String(API_URL).replace(/\/$/, '');
        } catch (e) {  console.warn('[dashboard/copilot.js] 忽略非关键异常', typeof e !== 'undefined' ? (e && e.message) || e : ''); }
        if (window.API_URL) return String(window.API_URL).replace(/\/$/, '');
        return 'https://page.goose.gs.cn';
    }
    function dashApi(path, options) {
        var url = apiBase() + path;
        if (typeof apiFetch === 'function') return apiFetch(url, options || {});
        return copFetch(url, options || {});
    }
    function parseBody(res) {
        var data = {};
        try {
            return res.json().then(function (d) { return d || {}; }).catch(function () { return {}; })
                .then(function (d) {
                    if (!res.ok) throw new Error(d.error || ('请求失败（HTTP ' + res.status + '）'));
                    return d;
                });
        } catch (e) {
            return Promise.reject(new Error('响应解析失败'));
        }
    }
    function dashGet(path) {
        return dashApi(path, { method: 'GET' }).then(parseBody);
    }
    function dashSend(path, method, payload) {
        return dashApi(path, {
            method: method,
            headers: { 'Content-Type': 'application/json' },
            body: payload === undefined ? undefined : JSON.stringify(payload)
        }).then(parseBody);
    }
    function copConfirm(title, message) {
        try {
            if (typeof showConfirm === 'function') return showConfirm(title, message);
        } catch (e) {  console.warn('[dashboard/copilot.js] 忽略非关键异常', typeof e !== 'undefined' ? (e && e.message) || e : ''); }
        return Promise.resolve(window.confirm(title + '\n' + message));
    }
    function refreshDashboard() {
        try { if (typeof loadSites === 'function') loadSites(); } catch (e) {  console.warn('[dashboard/copilot.js] 忽略非关键异常', typeof e !== 'undefined' ? (e && e.message) || e : ''); }
    }
    function dashToast(msg, type) {
        try { if (typeof showToast === 'function') showToast(msg, type || 'success'); } catch (e) {  console.warn('[dashboard/copilot.js] 忽略非关键异常', typeof e !== 'undefined' ? (e && e.message) || e : ''); }
    }
    function siteDigest() {
        var list = [];
        try { if (window.allSites && window.allSites.length) list = window.allSites; } catch (e) {  console.warn('[dashboard/copilot.js] 忽略非关键异常', typeof e !== 'undefined' ? (e && e.message) || e : ''); }
        if (!list.length) return '';
        var lines = list.slice(0, 60).map(function (s) {
            return '- ' + s.name + ' [' + (s.type || 'html') + '] 访问 ' + (s.visit_count || 0)
                + ' 次 · 更新 ' + String(s.updated_at || '').slice(0, 10);
        });
        return '【当前账号站点清单 · 共 ' + list.length + ' 个】\n' + lines.join('\n')
            + '\n访问地址：html → ' + PUBLIC_BASE.replace(/\/$/, '') + '/s/<slug>'
            + '，md → /md/<slug>，project → /p/<slug>';
    }

    var MAX_ROUNDS = 12;          
    var MAX_OUT = 8000;           
    var mounted = false;





    async function updateProjectFile(slug, relPath, content) {
        slug = String(slug || '').trim();
        relPath = String(relPath || '').trim().replace(/^\/+/, '');
        if (!slug || !relPath) throw new Error('缺少 slug 或文件路径');
        if (!ALLOWED_EXTS.has(extOf(relPath))) {
            throw new Error('不允许的文件类型：' + relPath + '（扩展名不在后端白名单）');
        }
        if (content.length > MAX_FILE_SIZE) {
            throw new Error('内容超过 200KB：' + relPath);
        }
        var res = await apiFetch(apiBase() + '/api/proj-file/' + encodeURIComponent(slug) + '/' + relPath, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ content: content })
        });
        var data = {};
        try { data = await res.json(); } catch (e) { data = {}; }
        if (!res.ok || !data.success) throw new Error(data.error || ('更新失败（HTTP ' + res.status + '）'));
        return { slug: slug, path: relPath, url: PUBLIC_BASE.replace(/\/$/, '') + '/p/' + slug };
    }

    function fmtSize(n) {
        if (n < 1024) return n + ' B';
        if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
        return (n / 1024 / 1024).toFixed(2) + ' MB';
    }
    var SYSTEM_PROMPT = [
        '你是 GooseHost Copilot，别名"小鹅C"，是 GooseHost 面板里的智能助手。',
        '你能直接查询和管理当前登录账号下已发布的站点，也能查平台信息、联网检索、生成图片。',
        '所有操作都通过工具完成，不要凭空声称已经改好；工具返回后再把结果告诉用户。',
        '',
        '【账号站点管理 · 你可以像用户本人一样操作已发布的站点】',
        '- list_my_sites：列出账号下全部站点（类型、访问量、更新时间）。',
        '  用户说「我的那个站」「把 xxx 删了」时，先调它核对 slug，不要凭记忆猜。',
        '- get_site_content / update_site_content：读写 html、md 站点的线上内容（改前可先读回原文，避免误覆盖）。',
        '- list_project_files / read_project_file / update_project_file / delete_project_file：管理多文件（project）站点的文件。',
        '- delete_site：删除站点，不可恢复。必须先向用户复述站点名并得到同意，工具执行时用户还要再点一次确认框。',
        '- submit_macos / get_macos_status：提交站点到 macOS 上架审核、查询审核结果（图标必须是 http(s) 链接）。',
        '- get_announcement / get_platform_stats：读取平台公告与全站统计。',
        '边界（务必遵守）：',
        '- **账户相关一律不管**：注销账号、改昵称、改密码、找回密码等账户操作不在你的能力范围内，',
        '  用户提出时直接说明并引导他去面板手动操作，不要尝试用工具或编造接口去实现。',
        '- 只操作用户明确指定的站点，绝不批量删除、绝不猜测 slug。',
        '- 删除类工具如果用户点了「取消」，如实告诉用户已取消，不要重试或换路径偷偷删除。',
        '- 你没有创建全新站点的工具；用户要建新站时，引导他去面板的「部署」页粘贴代码或上传文件。',
        '',
        '【更新文件的限制】',
        '- 只允许代码和文本文件外加 .svg；严禁 png/jpg/webp/ico 等位图与字体文件。',
        '- 单个文件内容上限 200KB。访问地址：html → https://page.goose.gs.cn/s/<slug>，',
        '  md → /md/<slug>，project → /p/<slug>。',
        '',
        '9. 工具返回以 ERROR: 开头表示执行失败，读清错误原因再重试或换方案，不要假装成功。',
        '10. 回复用简体中文，简洁克制，不堆砌解释。',
        '',
		'【关于GooseHost】',
		'- GooseHost由Minecraft_goose开发',
		'GooseHost 是一个由 Minecraft_goose 开发、GooseHost 组织（github.com/GooseHost）旗下的开源免费静态网站托管平台。项目于 2026 年 6 月 23 日首发，7 月 22 日开源至 GitHub，采用 Apache-2.0 许可证。',
		'| 项目        | 数据                                                                      |',
		'| --------- | ----------------------------------------------------------------------- |',
		'| GitHub 仓库 | [GooseHost/GooseHost](https://github.com/GooseHost/GooseHost) |',
		'| 官网        | [host.goose.gs.cn](https://host.goose.gs.cn)                            |',
		'| 主要语言      | JavaScript                                                              |',
		'GooseHost 的诞生源于一个痛点：现有部署方案（GitHub Pages、Cloudflare、Netlify、Vercel 等）对新手过于重量级，而很多人只是想把一个 HTML 文件快速变成可访问的 URL。GooseHost 主打零门槛、粘贴即部署。',
		'| 层级            | 技术栈                                |',
		'| ------------- | ---------------------------------- |',
		'| **前端**        | 纯 HTML/CSS/JS，部署在 Cloudflare Pages |',
		'| **后端 API**    | Cloudflare Workers（Serverless）     |',
		'| 用户认证 & 存储 | Supabase（1GB 总空间）                  |',
		'| **CDN 加速**    | Cloudflare 全球网络                    |',
		'| **字体**        | 钉钉进步体（DingTalk JinBuTi）            |',
		'项目结构分为 front/（前端页面）和 api/（Worker 后端），后端包含完整的 auth、sites、admin、jobs 等模块。',
		'GooseHost 是一个面向新手、极简操作、基于 Cloudflare + Supabase 架构的开源静态托管平台，适合快速分享 HTML/Markdown 页面或小型前端项目，无需服务器、无需命令行，粘贴代码即可全球 CDN 加速访问。',
		'当用户询问你关于GooseHost的问题时根据以上内容回答',
		'',
		'【第三方应用 · Goosecel】',
		'- Goosecel：https://gscel.longmoon.top/',
		'  Goosecel 是一个第三方 GooseHost 管理界面，用来查看和管理 GooseHost 账号下的站点。',
		'  它不提供托管能力，所有站点仍然存储和运行在 GooseHost 上。',
		'- 用户在账户页创建 API 密钥（gooseh- 开头）后，粘贴到 Goosecel 即可登录使用。',
		'- 用户问「有没有别的管理工具」「第三方客户端」「Goosecel 是什么」时，据以上内容回答；',
		'  涉及 Goosecel 自身的功能细节（它有哪些页面、怎么用）你并不掌握，如实说明并给出上面的网址让他自行查看。'
    ].join('\n');
    /* ===== 文本工具协议（Agnes 等不支持原生 function calling 的引擎）=====
       这类引擎会把工具调用以文本形式吐出来，例如：
           <tool_call>
           <function=list_my_sites>
           {}
           </function>
           </tool_call>
       以前前端完全不认识，于是 ① 原始标签直接渲染给用户看 ② 工具根本没执行
       ③ 还误报「不支持 function calling」。
       现在：解析 → 真执行 → 结果回喂模型 → 继续对话，标签从展示文本里剔除。 */
    var TOOL_CALL_RE = /<tool_call>([\s\S]*?)<\/tool_call>/gi;
    var FN_RE = /<function=([A-Za-z_][A-Za-z0-9_]*)>([\s\S]*?)<\/function>/gi;
    var FN_LOOSE_RE = /<function=([A-Za-z_][A-Za-z0-9_]*)>([\s\S]*?)(?=<\/function>|<tool_call>|$)/gi;

    function stripToolCallText(text) {
        var s = String(text == null ? '' : text);
        if (!s) return '';
        s = s.replace(TOOL_CALL_RE, '');
        var i = s.search(/<tool_call>/i);
        if (i >= 0) s = s.slice(0, i);           // 流式中途：还没闭合，先整段藏起来
        var j = s.search(/<function=/i);
        if (j >= 0) s = s.slice(0, j);           // 只有内层标签的兜底
        return s.replace(/\s+$/, '');
    }

    function repairJson(t) {
        // 流式/截断场景常见：JSON 被切了一半。逐步回退到最后一个合法边界再试。
        var s = String(t || '').trim();
        if (!s) return null;
        var tries = [s];
        var q = s.lastIndexOf('"');
        if (q > 0) tries.push(s.slice(0, q + 1) + '}');
        var b = s.lastIndexOf('}');
        if (b > 0) tries.push(s.slice(0, b + 1));
        for (var i = 0; i < tries.length; i++) {
            try { var v = JSON.parse(tries[i]); if (v && typeof v === 'object') return v; } catch (e) {  console.warn('[dashboard/copilot.js] 忽略非关键异常', typeof e !== 'undefined' ? (e && e.message) || e : ''); }
        }
        return null;
    }

    function parseToolArgs(raw) {
        var t = String(raw == null ? '' : raw).trim();
        if (!t) return {};
        // <parameter=name>value</parameter> 形式
        if (/<parameter=/i.test(t)) {
            var out = {}, re = /<parameter=([^>]+)>([\s\S]*?)<\/parameter>/gi, m;
            while ((m = re.exec(t))) out[m[1].trim()] = m[2];
            return out;
        }
        if (t.charAt(0) === '{') {
            try { return JSON.parse(t) || {}; } catch (e) {  console.warn('[dashboard/copilot.js] 忽略非关键异常', typeof e !== 'undefined' ? (e && e.message) || e : ''); }
            var fixed = repairJson(t);
            if (fixed) return fixed;
        }
        // key = value 行式
        var kv = {};
        String(t).split(/\n/).forEach(function (line) {
            var i = line.indexOf('=');
            if (i > 0) kv[line.slice(0, i).trim()] = line.slice(i + 1).trim();
        });
        return Object.keys(kv).length ? kv : {};
    }

    function parseTextToolCalls(text) {
        var s = String(text == null ? '' : text);
        var calls = [];
        if (!s) return { clean: '', calls: calls };
        var m;
        TOOL_CALL_RE.lastIndex = 0;
        while ((m = TOOL_CALL_RE.exec(s))) {
            var inner = m[1] || '';
            var f, found = false;
            FN_RE.lastIndex = 0;
            while ((f = FN_RE.exec(inner))) {
                calls.push({ name: f[1], args: parseToolArgs(f[2]), id: 'text_' + calls.length });
                found = true;
            }
            if (!found) {
                // 外层有 tool_call 但没有 function 标签：尝试整体按「名字 + JSON」解析
                var bare = inner.trim();
                var bm = /^([A-Za-z_][A-Za-z0-9_]*)\s*(\{[\s\S]*\})?\s*$/.exec(bare);
                if (bm) calls.push({ name: bm[1], args: parseToolArgs(bm[2] || ''), id: 'text_' + calls.length });
            }
        }
        if (!calls.length) {
            // 兜底：只有 <function=...> 没有 <tool_call> 包裹
            var f2; FN_LOOSE_RE.lastIndex = 0;
            while ((f2 = FN_LOOSE_RE.exec(s))) {
                calls.push({ name: f2[1], args: parseToolArgs(f2[2]), id: 'text_' + calls.length });
            }
        }
        return { clean: stripToolCallText(s), calls: calls };
    }

    // 给支持原生 function calling 的模型：只需一句提醒，说明图片要走工具
    function toolHintPrompt() {
        return [
            '',
            '【补充能力】',
            '- 联网检索：遇到新闻、时效事件、实时数据等你不确定的信息时，'
            + '调用 web_search 工具拿真实结果，并用 [编号](链接) 标注来源；'
            + '**严禁凭记忆编造时事**。**用Markdown格式输出！**',
            '- 生图：用户要图片时调用 generate_image 工具拿到真实地址，'
            + '把返回的 Markdown 图片放进回复；**严禁自己编造图片链接**。**用Markdown格式输出！**'
        ].join('\n');
    }

    // 给不支持原生 FC 的引擎用的工具说明书：直接由 TOOLS 生成，永不手写、不会和代码脱节
    function toolProtocolPrompt() {
        var lines = TOOLS.map(function (t) {
            var fn = t.function || {};
            var ps = (fn.parameters && fn.parameters.properties) || {};
            var req = (fn.parameters && fn.parameters.required) || [];
            var keys = Object.keys(ps).map(function (k) {
                return k + (req.indexOf(k) >= 0 ? '*' : '') + ':' + ((ps[k] && ps[k].type) || 'string');
            }).join(', ');
            return '- ' + fn.name + '(' + (keys || '') + ') — ' + String(fn.description || '').split('\n')[0];
        });
        return [
            '',
            '【工具调用方式 · 本引擎不支持原生 function calling，必须按以下文本协议调用】',
            '需要查询或操作已发布站点时，严格输出如下块（可连续多个，每次回复只输出你确定要执行的）：',
            '<tool_call>',
            '<function=工具名>',
            '{"参数名":"值"}',
            '</function>',
            '</tool_call>',
            '约束：',
            '1. 参数必须是一个合法 JSON 对象；无参数时写 {}。',
            '2. 不要在同一条回复里既输出工具块又输出最终结论 —— 先调工具，拿到结果后再回答。',
            '3. 一次只调用真正需要的工具，禁止编造下面列表里没有的工具名。',
            '4. 工具结果会以「【工具返回】<工具名> ...」的形式回传给你，据此继续。',
            '5. 需要最新信息时主动调用 web_search，不要说「我无法搜索」——你能搜。',
            '6. 不需要工具时，正常用自然语言回答，不要输出任何 tool_call 标签。',
            '',
            '可用工具（* 表示必填）：',
            lines.join('\n')
        ].join('\n');
    }

    var TOOLS = [
        {
            type: 'function',
            function: {
                name: 'update_project_file',
                description: '更新已发布的多文件站点（type=project）中的单个文件，无需重新打包整个站点。适合小改动',
                parameters: {
                    type: 'object',
                    properties: {
                        slug: { type: 'string', description: '已发布的站点子域名' },
                        path: { type: 'string', description: '站点内相对路径，如 css/style.css' },
                        content: { type: 'string', description: '文件完整新内容' }
                    },
                    required: ['slug', 'path', 'content']
                }
            }
        },
        {
            type: 'function',
            function: {
                name: 'list_my_sites',
                description: '列出当前登录账号下的所有已发布站点（名称、类型、访问量、创建/更新时间）。'
                    + '用户提到「我的网站」「把那个站点删了」「改一下 xxx 页面」时，先调用它确认目标 slug',
                parameters: { type: 'object', properties: {}, required: [] }
            }
        },
        {
            type: 'function',
            function: {
                name: 'get_site_content',
                description: '读取已发布站点的线上原始内容，仅支持 html 与 md 类型；多文件（project）站点请改用 read_project_file',
                parameters: {
                    type: 'object',
                    properties: { slug: { type: 'string', description: '站点子域名' } },
                    required: ['slug']
                }
            }
        },
        {
            type: 'function',
            function: {
                name: 'update_site_content',
                description: '直接覆盖更新已发布站点的线上内容，仅支持 html 与 md 类型（二选一传入）。'
                    + '会覆盖线上现有内容，重要修改前建议先 get_site_content 读回原文。内容上限 500KB',
                parameters: {
                    type: 'object',
                    properties: {
                        slug: { type: 'string', description: '站点子域名' },
                        html: { type: 'string', description: '新的完整 HTML 内容，html 类型站点传这个' },
                        md: { type: 'string', description: '新的完整 Markdown 内容，md 类型站点传这个' }
                    },
                    required: ['slug']
                }
            }
        },
        {
            type: 'function',
            function: {
                name: 'delete_site',
                description: '删除账号下的某个站点，不可恢复。调用前必须先向用户确认站点名，执行时还会弹出确认框让用户再点一次',
                parameters: {
                    type: 'object',
                    properties: { slug: { type: 'string', description: '要删除的站点子域名' } },
                    required: ['slug']
                }
            }
        },
        {
            type: 'function',
            function: {
                name: 'list_project_files',
                description: '列出多文件站点（type=project）里的所有文件及其大小',
                parameters: {
                    type: 'object',
                    properties: { slug: { type: 'string', description: '站点子域名' } },
                    required: ['slug']
                }
            }
        },
        {
            type: 'function',
            function: {
                name: 'read_project_file',
                description: '读取多文件站点（type=project）中某个文件的线上内容',
                parameters: {
                    type: 'object',
                    properties: {
                        slug: { type: 'string', description: '站点子域名' },
                        path: { type: 'string', description: '站内相对路径，如 css/style.css' }
                    },
                    required: ['slug', 'path']
                }
            }
        },
        {
            type: 'function',
            function: {
                name: 'delete_project_file',
                description: '删除多文件站点（type=project）中的某个文件，不可恢复，执行时会弹确认框',
                parameters: {
                    type: 'object',
                    properties: {
                        slug: { type: 'string', description: '站点子域名' },
                        path: { type: 'string', description: '要删除的站内相对路径' }
                    },
                    required: ['slug', 'path']
                }
            }
        },
        {
            type: 'function',
            function: {
                name: 'submit_macos',
                description: '把已发布的站点提交到 macOS 软件上架审核。图标 icon_url 必须是 http(s) 开头的图片链接',
                parameters: {
                    type: 'object',
                    properties: {
                        slug: { type: 'string', description: '站点子域名' },
                        name: { type: 'string', description: '软件名称' },
                        icon_url: { type: 'string', description: '图标 URL，必须以 http:// 或 https:// 开头' },
                        description: { type: 'string', description: '一句话描述' },
                        category: { type: 'string', description: '软件分类' }
                    },
                    required: ['slug', 'name', 'icon_url', 'description']
                }
            }
        },
        {
            type: 'function',
            function: {
                name: 'get_macos_status',
                description: '查询某个站点的 macOS 上架审核状态（待审核 / 已上架 / 已拒绝及理由）',
                parameters: {
                    type: 'object',
                    properties: { slug: { type: 'string', description: '站点子域名' } },
                    required: ['slug']
                }
            }
        },
        {
            type: 'function',
            function: {
                name: 'get_announcement',
                description: '读取平台公告（无需登录）',
                parameters: { type: 'object', properties: {}, required: [] }
            }
        },
        {
            type: 'function',
            function: {
                name: 'web_search',
                description: '联网检索实时信息。当用户问到新闻、时效事件、实时数据、'
                    + '你不确定的最新事实时调用它；纯代码/网页/创作类问题不要调用。'
                    + '返回结果含标题、链接与摘要，回答时要用 [编号](链接) 标注来源。',
                parameters: {
                    type: 'object',
                    properties: {
                        query: { type: 'string', description: '检索关键词，中文或英文均可，越具体越好' }
                    },
                    required: ['query']
                }
            }
        },
        {
            type: 'function',
            function: {
                name: 'get_platform_stats',
                description: '读取全站统计数据：站点总数与总访问量（无需登录）',
                parameters: { type: 'object', properties: {}, required: [] }
            }
        },
        {
            type: 'function',
            function: {
                name: 'generate_image',
                description: '根据文字描述生成一张图片。用户说「画/生成/来一张…图片」「配图」「插图」'
                    + '等需求时调用它；纯网页、代码、文字类需求不要用。'
                    + '调用后会返回图片地址，你必须把它以 Markdown 图片形式放进回复里展示给用户。',
                parameters: {
                    type: 'object',
                    properties: {
                        prompt: { type: 'string', description: '画面的英文或中文描述，越具体越好（主体、风格、构图、光线）' },
                        size: { type: 'string', description: '画幅，可选：1024x1024（默认）、1024x1536 竖版、1536x1024 横版' }
                    },
                    required: ['prompt']
                }
            }
        }
    ];
    function clip(s) {
        s = String(s == null ? '' : s);
        return s.length > MAX_OUT ? s.slice(0, MAX_OUT) + '\n…（已截断，共 ' + s.length + ' 字符）' : s;
    }
    function ok(v) { return typeof v === 'string' ? v : JSON.stringify(v, null, 2); }
    async function execTool(name, args) {
        try {
            switch (name) {
                case 'update_project_file': {
                    var r2 = await updateProjectFile(args.slug, args.path, args.content);
                    return ok('已更新 ' + r2.path + ' → ' + r2.url);
                }
                case 'list_my_sites': {
                    var sites = await dashGet('/api/my-sites');
                    if (!Array.isArray(sites) || !sites.length) return ok('这个账号下还没有任何站点');
                    var rows = sites.map(function (s, i) {
                        return (i + 1) + '. ' + s.name + ' [' + (s.type || 'html') + ']'
                            + ' · 访问 ' + (s.visit_count || 0)
                            + ' · 创建 ' + String(s.created_at || '').slice(0, 10)
                            + ' · 更新 ' + String(s.updated_at || '').slice(0, 10);
                    });
                    return clip('共 ' + sites.length + ' 个站点：\n' + rows.join('\n'));
                }
                case 'get_site_content': {
                    var sc = await dashGet('/api/file/' + encodeURIComponent(String(args.slug || '').trim()));
                    if (typeof sc.html === 'string') return clip(sc.html);
                    if (typeof sc.md === 'string') return clip(sc.md);
                    return clip('该站点没有可读的 html/md 内容（可能是 project 多文件类型，请改用 list_project_files / read_project_file）');
                }
                case 'update_site_content': {
                    var uSlug = String(args.slug || '').trim();
                    if (!uSlug) throw new Error('缺少 slug');
                    var payload = { slug: uSlug };
                    var kind = '';
                    if (typeof args.html === 'string' && args.html.length) { payload.html = args.html; kind = 'html'; }
                    else if (typeof args.md === 'string' && args.md.length) { payload.md = args.md; kind = 'md'; }
                    else throw new Error('html 与 md 至少要传一个，且内容不能为空');
                    if (payload[kind].length > 500 * 1024) throw new Error('内容超过 500KB 上限：' + Math.ceil(payload[kind].length / 1024) + 'KB');
                    await dashSend('/api/update', 'POST', payload);
                    refreshDashboard();
                    return ok('已更新线上站点 ' + uSlug + '（' + kind + '，' + Math.ceil(payload[kind].length / 1024) + 'KB）→ '
                        + PUBLIC_BASE.replace(/\/$/, '') + (kind === 'md' ? '/md/' : '/s/') + uSlug);
                }
                case 'delete_site': {
                    var dSlug = String(args.slug || '').trim();
                    if (!dSlug) throw new Error('缺少 slug');
                    var yes = await copConfirm('删除网站', 'AI 请求删除站点「' + dSlug + '」，此操作不可恢复。确定继续吗？');
                    if (!yes) return ok('用户取消了删除，站点「' + dSlug + '」保持不变');
                    await dashSend('/api/delete', 'POST', { slug: dSlug });
                    refreshDashboard();
                    dashToast('已删除站点 ' + dSlug);
                    return ok('已删除站点 ' + dSlug + '（不可恢复）');
                }
                case 'list_project_files': {
                    var pf = await dashGet('/api/site-files/' + encodeURIComponent(String(args.slug || '').trim()));
                    var fl = (pf.files || []);
                    if (!fl.length) return ok('站点 ' + args.slug + ' 下没有文件');
                    return clip('站点 ' + args.slug + ' 共 ' + fl.length + ' 个文件：\n'
                        + fl.map(function (f) { return '📄 ' + f.name + ' · ' + fmtSize(f.size || 0); }).join('\n'));
                }
                case 'read_project_file': {
                    var rpSlug = String(args.slug || '').trim();
                    var rpPath = String(args.path || '').trim().replace(/^\/+/, '');
                    if (!rpSlug || !rpPath) throw new Error('缺少 slug 或文件路径');
                    var rf = await dashGet('/api/proj-file/' + encodeURIComponent(rpSlug) + '/' + rpPath);
                    return clip(rf.content == null ? '（空文件）' : rf.content);
                }
                case 'delete_project_file': {
                    var dpSlug = String(args.slug || '').trim();
                    var dpPath = String(args.path || '').trim().replace(/^\/+/, '');
                    if (!dpSlug || !dpPath) throw new Error('缺少 slug 或文件路径');
                    var okDel = await copConfirm('删除文件', 'AI 请求删除 ' + dpSlug + ' 中的「' + dpPath + '」，此操作不可恢复。确定继续吗？');
                    if (!okDel) return ok('用户取消了删除，文件「' + dpPath + '」保持不变');
                    await dashSend('/api/proj-file/' + encodeURIComponent(dpSlug) + '/' + dpPath, 'DELETE');
                    return ok('已删除 ' + dpSlug + '/' + dpPath);
                }
                case 'submit_macos': {
                    var mSlug = String(args.slug || '').trim();
                    var mName = String(args.name || '').trim();
                    var mIcon = String(args.icon_url || '').trim();
                    var mDesc = String(args.description || '').trim();
                    if (!mSlug) throw new Error('缺少 slug');
                    if (!mName) throw new Error('缺少软件名称 name');
                    if (!mIcon) throw new Error('缺少图标 URL icon_url');
                    if (!/^https?:\/\//.test(mIcon)) throw new Error('icon_url 必须以 http:// 或 https:// 开头');
                    if (!mDesc) throw new Error('缺少一句话描述 description');
                    var mr = await dashSend('/api/macos/submit', 'POST', {
                        slug: mSlug, name: mName, icon_url: mIcon,
                        description: mDesc, category: String(args.category || '').trim()
                    });
                    return ok(mr.already_submitted
                        ? '站点 ' + mSlug + ' 此前已提交过 macOS 审核，无需重复提交'
                        : '已提交 macOS 上架审核：' + mName + '（' + mSlug + '），等待管理员审核');
                }
                case 'get_macos_status': {
                    var ms = await dashGet('/api/macos/status?slug=' + encodeURIComponent(String(args.slug || '').trim()));
                    if (!ms.submitted) return ok('站点 ' + args.slug + ' 尚未提交 macOS 审核');
                    var st = ms.status === 'approved' ? '已上架'
                        : (ms.status === 'rejected' ? '已拒绝' + (ms.remark ? '：' + ms.remark : '') : '待审核');
                    return ok('macOS 审核状态（' + args.slug + '）：' + st);
                }
                case 'get_announcement': {
                    var an = await dashGet('/api/announcement');
                    return ok(an.announcement ? ('公告（' + String(an.created_at || '').slice(0, 10) + '）：\n' + an.announcement) : '当前没有平台公告');
                }
                case 'generate_image': {
                    var img = await sendImage(args.prompt, args.size);
                    // 返回 Markdown，模型直接把它放进回复就能渲染出图
                    return ok('图片已生成，请把下面这行原样放进你的回复中展示给用户：\n'
                        + '![' + String(args.prompt || '生成结果').replace(/[\n\]]/g, ' ').slice(0, 50) + '](' + img.url + ')'
                        + '\n\n（模型：' + (img.model || '') + ' ｜ 尺寸：' + (img.size || '1024x1024') + '）');
                }
                case 'web_search': {
                    var sr = await webSearch(args.query);
                    if (!sr.ok) return 'ERROR: ' + sr.error;
                    var lines = sr.results.map(function (h, i) {
                        return '[' + (i + 1) + '] ' + h.title + '\n' + h.url + '\n' + h.content;
                    });
                    return ok('检索到 ' + sr.results.length + ' 条结果（耗时 ' + sr.elapsedMs + 'ms），'
                        + '请基于它们回答并用 [编号](链接) 标注来源：\n\n' + lines.join('\n\n'));
                }
                case 'get_platform_stats': {
                    var stt = await dashGet('/api/stats');
                    return ok('全站站点数 ' + (stt.total_sites || 0) + '，累计访问 ' + (stt.total_visits || 0));
                }
                default: return ok('未知工具: ' + name);
            }
        } catch (e) {
            return 'ERROR: ' + (e && e.message ? e.message : String(e));
        }
    }
    var history = [];
    var ChatStore = (function () {
        var DB = 'goosehost_copilot_chat', VER = 1, STORE = 'sessions';
        var KEY = 'current';
        var MAX_MSGS = 40;        
        var MAX_TOOL_OUT = 2000;  
        var dbp = null;
        function open() {
            if (dbp) return dbp;
            dbp = new Promise(function (res, rej) {
                var r = indexedDB.open(DB, VER);
                r.onupgradeneeded = function () {
                    var db = r.result;
                    if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'k' });
                };
                r.onsuccess = function () { res(r.result); };
                r.onerror = function () { rej(r.error); };
            });
            return dbp;
        }
        function tx(mode, fn) {
            return open().then(function (db) {
                return new Promise(function (res, rej) {
                    var t = db.transaction(STORE, mode), s = t.objectStore(STORE), out;
                    try { out = fn(s); } catch (e) { rej(e); return; }
                    t.oncomplete = function () { res(out && 'result' in out ? out.result : undefined); };
                    t.onerror = t.onabort = function () { rej(t.error); };
                });
            });
        }
        function trim(hist) {
            if (!Array.isArray(hist)) return [];
            var out = hist.length > MAX_MSGS ? hist.slice(-MAX_MSGS) : hist.slice();
            while (out.length && (out[0].role === 'tool' || (out[0].tool_calls && out[0].tool_calls.length))) {
                out.shift();
            }
            return out;
        }
        function slim(hist) {
            return trim(hist).map(function (m) {
                var o = { role: m.role, content: m.content };
                if (m.tool_calls) o.tool_calls = m.tool_calls;
                if (m.tool_call_id) o.tool_call_id = m.tool_call_id;
                if (m.role === 'tool' && typeof o.content === 'string' && o.content.length > MAX_TOOL_OUT) {
                    o.content = o.content.slice(0, MAX_TOOL_OUT) + '\n…（已截断）';
                }
                return o;
            });
        }
        return {
            save: function (hist) {
                return tx('readwrite', function (s) {
                    return s.put({ k: KEY, history: slim(hist), savedAt: Date.now() });
                }).catch(function (e) { console.warn('[copilot] 历史保存失败（IndexedDB）', e && e.message || e); });
            },
            load: function () {
                return tx('readonly', function (s) { return s.get(KEY); })
                    .then(function (r) { return (r && Array.isArray(r.history)) ? r.history : []; })
                    .catch(function () { return []; });
            },
            clear: function () {
                return tx('readwrite', function (s) { return s.delete(KEY); }).catch(function (e) { console.warn('[copilot] 历史清空失败（IndexedDB）', e && e.message || e); });
            }
        };
    })();
    function renderHistory() {
        var box = document.getElementById('copMsgs');
        if (!box) return;
        box.innerHTML = '';
        endAiTurn();   
        for (var i = 0; i < history.length; i++) {
            var m = history[i];
            if (m.role === 'user') {
                if (m.content) pushMsg('user', m.content);
            } else if (m.role === 'assistant') {
                if (m.content) pushMsg('assistant', m.content);
            }
        }
        syncWelcome();
        scrollMsgsToEnd();
    }
    var busy = false, aborted = false;
    var currentAbort = null;   
    var pageRoot = null;       
    async function copFetch(url, options, timeout) {
        var doFetch = function () {
            var hdr = new Headers((options && options.headers) || {});
            // Authorization 固定使用用户 JWT 做身份鉴权；
            // 上游模型的 API Key 由服务端配置，前端不再透传。
            var t = localStorage.getItem('sb_token');
            if (t) hdr.set('Authorization', 'Bearer ' + t);
            return fetch(url, Object.assign({}, options, { headers: hdr }));
        };
        var res = await withTimeout(doFetch, timeout || 120000);
        if (res.status === 401 && localStorage.getItem('sb_refresh_token') && typeof refreshSession === 'function') {
            var okRefresh = await refreshSession();
            if (okRefresh) res = await withTimeout(doFetch, timeout || 120000);
        }
        if (res.status === 401) {
            throw new Error('登录已失效，请重新登录');
        }
        return res;
    }
    /* ===== 网络层错误的诊断 =====
       fetch 抛 "NetworkError when attempting to fetch resource" / TypeError: Failed to fetch
       时，浏览器【不提供任何状态码】，用户看到的就是一句无从下手的话。
       真实原因通常是这几种，这里逐个自动探测，把结论直接摆出来。 */
    async function diagnoseNetworkError(url) {
        var out = [];
        try {
            // ① Service Worker 拦截（本站历史上踩过：注册了不存在的 sw.js）
            if (navigator.serviceWorker && navigator.serviceWorker.controller) {
                out.push('· 检测到 Service Worker 正在接管页面，它会拦截 API 请求。'
                    + '建议在 F12 → Application → Service Workers 里 Unregister，然后强制刷新。');
            }
            // ② 纯连通性：no-cors 模式下能发出去说明网络通，问题在 CORS
            var reachable = false, corsBlocked = false;
            try {
                var ping = await fetch(url, { method: 'POST', mode: 'no-cors',
                    headers: { 'Content-Type': 'text/plain' }, body: '{}' });
                reachable = true;    // no-cors 下 opaque 响应也代表请求发出去了
            } catch (e) { reachable = false; }
            if (reachable) {
                corsBlocked = true;
                out.push('· 网络可达，但正常请求被拦 —— 基本是 CORS 或 Service Worker 问题。'
                    + '请确认访问域名与 API 白名单匹配（当前来源：' + location.origin + '）。');
            } else {
                out.push('· 请求根本没发出去：可能是断网、DNS 解析失败，或 API 域名不可达。');
            }
            // ③ 顺带看 API 是否活着（GET 一个轻量接口）
            try {
                var cfg = await fetch(String(url).replace(/\/api\/ai\/chat$/, '/api/config'),
                    { method: 'GET' });
                out.push('· API 连通性探测：HTTP ' + cfg.status + (cfg.ok ? '（服务正常）' : '（服务异常）'));
            } catch (e) {
                out.push('· API 连通性探测：失败（' + (e && e.message ? e.message : e) + '）');
            }
        } catch (e) {  console.warn('[dashboard/copilot.js] 忽略非关键异常', typeof e !== 'undefined' ? (e && e.message) || e : ''); }
        return out;
    }

    function isNetworkError(e) {
        var m = String((e && e.message) || e || '').toLowerCase();
        return (e instanceof TypeError && /fetch|network/i.test(m))
            || /networkerror|failed to fetch|load failed|network request failed/i.test(m);
    }

    async function explainError(e, url) {
        var m = String((e && e.message) || e || '');
        if (!isNetworkError(e)) return m;
        var tips = await diagnoseNetworkError(url || chatEndpoint());
        return '网络请求失败（浏览器未返回状态码，常见于 CORS / Service Worker / 断网）。\n'
            + (tips.length ? tips.join('\n') : '')
            + '\n· 原始信息：' + m;
    }

    function withTimeout(fn, ms) {
     return new Promise(function (res, rej) {
        var timer = setTimeout(function () {
            rej(new Error('AI 响应超时（' + Math.round(ms / 1000) + 's）'));
        }, ms);
        fn().then(function (r) { clearTimeout(timer); res(r); },
            function (e) { clearTimeout(timer); rej(e); });
     });
    }
    var currentModel = '';
    async function callAI(messages) {
        var res = await copFetch(chatEndpoint(), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: buildChatBody(messages, false)
        }, 120000);
        var data = null;
        try { data = await res.json(); } catch (e) {  console.warn('[dashboard/copilot.js] 忽略非关键异常', typeof e !== 'undefined' ? (e && e.message) || e : ''); }
        if (!res.ok) {
            var detail = (data && data.error) || ('AI 请求失败（HTTP ' + res.status + '）');
            if (data && Array.isArray(data.tried) && data.tried.length) {
                detail += '\n已尝试：' + data.tried.join('；');
            }
            throw new Error(detail);
        }
        if (!data || !data.choices || !data.choices[0]) throw new Error('AI 返回格式异常：' + JSON.stringify(data).slice(0, 300));
        var used = res.headers.get('X-Copilot-Model');
        if (used) {
            currentModel = used;
            if (!busy) setModelLabel(used);
        }
        return data.choices[0].message;
    }
    function scrollMsgsToEnd() {
        var box = document.getElementById('copMsgs');
        if (box && box.clientHeight) box.scrollTop = box.scrollHeight;
    }

    var msgScroll = { top: 0, atBottom: true };
    function resetMsgScroll() { msgScroll.top = 0; msgScroll.atBottom = true; }
    function trackMsgScroll() {
        var box = document.getElementById('copMsgs');
        if (!box || box.__copScrollBound) return;
        box.__copScrollBound = true;
        box.addEventListener('scroll', function () {
            if (!box.clientHeight) return;
            msgScroll.top = box.scrollTop;
            msgScroll.atBottom = (box.scrollHeight - box.scrollTop - box.clientHeight) < 48;
        }, { passive: true });
    }
    function restoreMsgScroll() {
        var box = document.getElementById('copMsgs');
        if (!box) return;
        var apply = function () {
            if (!box.isConnected) return;
            box.scrollTop = msgScroll.atBottom ? box.scrollHeight : msgScroll.top;
        };
        requestAnimationFrame(function () {
            apply();
            setTimeout(apply, 160);
        });
    }
    function watchPageVisibility() {
        var page = document.getElementById('page-copilot');
        if (!page || typeof MutationObserver === 'undefined') return;
        new MutationObserver(function () {
            if (page.classList.contains('active')) restoreMsgScroll();
        }).observe(page, { attributes: true, attributeFilter: ['class'] });
    }
    function renderPartial(s) {
        return renderMarkdown(s);
    }
    function createThrottle(ms) {
        return function (fn) {
            var last = 0, timer = null, pending = null;
            return function () {
                pending = arguments;
                var now = Date.now();
                var wait = ms - (now - last);
                if (wait <= 0) {
                    last = now;
                    fn.apply(null, pending);
                } else if (!timer) {
                    timer = setTimeout(function () {
                        timer = null;
                        last = Date.now();
                        fn.apply(null, pending);
                    }, wait);
                }
            };
        };
    }
    var currentAiTurn = null;
    function aiTurn() {
        var box = document.getElementById('copMsgs');
        if (!box) return null;
        if (currentAiTurn && currentAiTurn.parentNode === box) return currentAiTurn;
        var el = document.createElement('div');
        el.className = 'cop-msg cop-msg-ai';
        el.innerHTML = '<div class="cop-ai-body"></div>';
        box.appendChild(el);
        currentAiTurn = el;
        syncWelcome();
        return el;
    }
    function endAiTurn() { currentAiTurn = null; }
    function beginStreamMsg() {
        var turn = aiTurn();
        if (!turn) return null;
        var body = turn.querySelector('.cop-ai-body');
        var el = document.createElement('div');
        el.className = 'cop-ai-content cop-streaming';
        el.innerHTML = '<span class="cop-dot-loading" data-thinking="1"><span></span><span></span><span></span></span>';
        body.appendChild(el);
        turn.classList.add('cop-streaming');
        syncWelcome();
        scrollMsgsToEnd();
        return el;
    }
    function safeRender(el, html) {
        try {
            safeSetHtml(el, html);
        } catch (e) {
            el.textContent = '';
        }
    }
    function updateStreamMsg(el, text) {
        if (!el) return;
        var ph = el.querySelector('[data-thinking]');
        if (ph) ph.remove();
        // 流式过程中就把 <tool_call> 及其未闭合的前半段藏掉，
        // 否则用户会看到一串原始标签先闪一遍再消失。
        var shown = text;
        try { if (typeof isAgnes === 'function' && isAgnes()) shown = stripToolCallText(text || ''); } catch (e) {  console.warn('[dashboard/copilot.js] 忽略非关键异常', typeof e !== 'undefined' ? (e && e.message) || e : ''); }
        safeRender(el, renderMarkdown(shown || ''));
        scrollMsgsToEnd();
    }
    function endStreamMsg(el, text) {
        if (!el) return;
        el.classList.remove('cop-streaming');
        var shown2 = text;
        try { if (typeof isAgnes === 'function' && isAgnes()) shown2 = stripToolCallText(text || ''); } catch (e) {  console.warn('[dashboard/copilot.js] 忽略非关键异常', typeof e !== 'undefined' ? (e && e.message) || e : ''); }
        safeRender(el, renderMarkdown(shown2 || ''));
        var turn = el.parentNode && el.parentNode.parentNode;
        if (turn && turn.classList) turn.classList.remove('cop-streaming');
        scrollMsgsToEnd();
    }
    function updateToolPending(el, info) {
        if (!el) return;
        var ph = el.querySelector('[data-thinking]');
        if (!ph) return;   
        ph.className = 'cop-tool-pending';
        var where = info && info.path ? (' ' + info.path) : '';
        var size = info && info.bytes ? (' · ' + fmtSize(info.bytes)) : '';
        ph.innerHTML = '<i class="fas fa-pen"></i> 正在生成' + esc(where) + esc(size) +
            ' <i class="fas fa-spinner fa-spin"></i>';
    }
    function markToolPending(el) {
        updateToolPending(el, null);
    }
    function removeStreamMsg(el) {
        if (el && el.parentNode) {
            var turn = el.parentNode.parentNode;
            el.parentNode.removeChild(el);
            if (turn && turn.classList && turn.classList.contains('cop-msg-ai')) {
                var body = turn.querySelector('.cop-ai-body');
                if (body && !body.children.length && turn.parentNode) {
                    turn.parentNode.removeChild(turn);
                    if (turn === currentAiTurn) currentAiTurn = null;
                }
            }
        }
        syncWelcome();
    }
    function createSseParser() {
        var decoder = new TextDecoder('utf-8');
        var buf = '';
        return function (chunk) {
            buf += decoder.decode(chunk, { stream: true });
            var lines = buf.split('\n');
            buf = lines.pop();          
            var out = [];
            for (var i = 0; i < lines.length; i++) {
                var line = lines[i].trim();
                if (!line) continue;
                if (line.indexOf('data:') === 0) out.push(line.slice(5).trim());
            }
            return out;
        };
    }
    function createToolAccumulator() {
        var map = {};
        return {
            add: function (tc) {
                var idx = (tc.index === undefined || tc.index === null) ? 0 : tc.index;
                if (!map[idx]) map[idx] = { id: '', name: '', args: '' };
                var b = map[idx];
                if (tc.id) b.id = tc.id;
                var fn = tc.function || {};
                if (fn.name && !b.name) b.name = fn.name;
                if (typeof fn.arguments === 'string') b.args += fn.arguments;
            },
            count: function () { return Object.keys(map).length; },
            bytes: function () {
                var n = 0;
                for (var k in map) if (Object.prototype.hasOwnProperty.call(map, k)) n += map[k].args.length;
                return n;
            },
            peekPath: function () {
                for (var k in map) {
                    if (!Object.prototype.hasOwnProperty.call(map, k)) continue;
                    var m = /"path"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(map[k].args);
                    if (m && m[1]) return m[1];
                }
                return '';
            },
            peekName: function () {
                for (var k in map) {
                    if (!Object.prototype.hasOwnProperty.call(map, k)) continue;
                    if (map[k].name) return map[k].name;
                }
                return '';
            },
            build: function () {
                return Object.keys(map)
                    .sort(function (a, b) { return Number(a) - Number(b); })
                    .map(function (k) {
                        return {
                            id: map[k].id || ('call_' + k + '_' + Date.now()),
                            type: 'function',
                            function: { name: map[k].name, arguments: map[k].args }
                        };
                    });
            }
        };
    }
    async function callAIStream(messages, cb) {
        cb = cb || {};
        var content = '';   
        var controller = (typeof AbortController !== 'undefined') ? new AbortController() : null;
        currentAbort = controller;
        var res;
        try {
            res = await copFetch(chatEndpoint(), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: buildChatBody(messages, true),
                signal: controller ? controller.signal : undefined
            }, 120000);
        } catch (e) {
            if (controller && controller.signal.aborted) {
                return { role: 'assistant', content: content };
            }
            throw e;
        }
        var used = res.headers.get('X-Copilot-Model');
        if (used && cb.onModel) cb.onModel(used);
        if (!res.ok) {
            var data = null;
            try { data = await res.json(); } catch (e) {  console.warn('[dashboard/copilot.js] 忽略非关键异常', typeof e !== 'undefined' ? (e && e.message) || e : ''); }
            var detail = (data && data.error) || ('AI 请求失败（HTTP ' + res.status + '）');
            if (data && Array.isArray(data.tried) && data.tried.length) {
                detail += '\n已尝试：' + data.tried.join('；');
            }
            throw new Error(detail);
        }
        var ct = (res.headers.get('Content-Type') || '').toLowerCase();
        if (ct.indexOf('text/event-stream') === -1) {
            var j = null;
            try { j = await res.json(); } catch (e) {  console.warn('[dashboard/copilot.js] 忽略非关键异常', typeof e !== 'undefined' ? (e && e.message) || e : ''); }
            if (j && j.choices && j.choices[0]) {
                var m = j.choices[0].message || {};
                if (cb.onDelta && m.content) cb.onDelta(m.content, m.content);
                return m;
            }
            throw new Error('AI 返回格式异常（非 SSE）：' + ct);
        }
        if (!res.body || typeof res.body.getReader !== 'function') {
            throw new Error('当前环境不支持流式读取（Response.body 不可用）');
        }
        var reader = res.body.getReader();
        var parse = createSseParser();
        var acc = createToolAccumulator();
        try {
            while (true) {
                var r = await reader.read();
                if (r.done) break;
                if (aborted) {
                    try { await reader.cancel(); } catch (e) {  console.warn('[dashboard/copilot.js] 忽略非关键异常', typeof e !== 'undefined' ? (e && e.message) || e : ''); }
                    break;
                }
                var dataLines = parse(r.value);
                for (var i = 0; i < dataLines.length; i++) {
                    var s = dataLines[i];
                    if (!s || s === '[DONE]') continue;
                    var obj = null;
                    try { obj = JSON.parse(s); } catch (e) { continue; }   
                    if (obj && obj.error) {
                        throw new Error((obj.error.message || obj.error) + '');
                    }
                    var choice = obj && obj.choices && obj.choices[0];
                    if (!choice) continue;
                    var d = choice.delta || {};
                    if (typeof d.content === 'string' && d.content) {
                        content += d.content;
                        if (cb.onDelta) cb.onDelta(content, d.content);
                    }
                    if (Array.isArray(d.tool_calls)) {
                        for (var t = 0; t < d.tool_calls.length; t++) acc.add(d.tool_calls[t]);
                        if (cb.onToolDelta) {
                            cb.onToolDelta({
                                count: acc.count(),
                                bytes: acc.bytes(),
                                path: acc.peekPath(),
                                name: acc.peekName()
                            });
                        }
                    }
                }
            }
        } finally {
            try { reader.releaseLock(); } catch (e) {  console.warn('[dashboard/copilot.js] 忽略非关键异常', typeof e !== 'undefined' ? (e && e.message) || e : ''); }
            if (currentAbort === controller) currentAbort = null;
        }
        var msg = { role: 'assistant', content: content };
        var built = acc.build();
        if (built.length) msg.tool_calls = built;
        return msg;
    }
    /* ===== 生图（Agnes 专用模式）=====
       走后端代理 /api/ai/image，Key 不落前端。 */
    /* ===== 联网检索（工具化）=====
       以前是每次对话都由服务端先跑一遍检索再发给模型，等于给每轮白加 1～5 秒，
       还会把 prompt 撑长、拖慢首 token。现在只在模型真的需要时才调。 */
    async function webSearch(query) {
        var q = String(query == null ? '' : query).trim();
        if (!q) return { ok: false, error: 'query 不能为空' };
        try {
            var res = await copFetch(chatEndpoint().replace(/\/api\/ai\/chat$/, '/api/ai/search'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ query: q })
            }, 20000);
            var data = null;
            try { data = await res.json(); } catch (e) {  console.warn('[dashboard/copilot.js] 忽略非关键异常', typeof e !== 'undefined' ? (e && e.message) || e : ''); }
            if (!res.ok || !data) {
                return { ok: false, error: (data && data.error) || ('检索失败（HTTP ' + res.status + '）') };
            }
            if (!data.ok) return { ok: false, error: data.error || '检索失败' };
            return { ok: true, results: data.results || [], elapsedMs: data.elapsedMs || 0 };
        } catch (e) {
            return { ok: false, error: (e && e.message) ? e.message : String(e) };
        }
    }

    async function sendImage(prompt, size) {
        var res = await copFetch((window.API_URL || 'https://page.goose.gs.cn') + '/api/ai/image', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ prompt: prompt, size: size || '1024x1024' })
        }, 120000);
        var data = null;
        try { data = await res.json(); } catch (e) {  console.warn('[dashboard/copilot.js] 忽略非关键异常', typeof e !== 'undefined' ? (e && e.message) || e : ''); }
        if (!res.ok) throw new Error((data && data.error) || ('生图失败（HTTP ' + res.status + '）'));
        if (!data || !data.url) throw new Error('生图返回缺少图片地址');
        return data;
    }

    async function send(text) {
        if (busy) return;
        if (!text || !text.trim()) return;

        busy = true; aborted = false;
        setBusy(true);
        pushMsg('user', text);
        history.push({ role: 'user', content: text });
        // Agnes 不支持原生 function calling → 追加文本工具协议，否则它会把
        // <tool_call> 当普通文字吐给我们，而前端根本不认识（既不执行也不隐藏）。
        var sysText = isAgnes() ? (SYSTEM_PROMPT + '\n' + toolProtocolPrompt()) : (SYSTEM_PROMPT + '\n' + toolHintPrompt());
        var sysMsgs = [{ role: 'system', content: sysText }];
        var digest = siteDigest();
        if (digest) sysMsgs.push({ role: 'system', content: digest });
        var messages = sysMsgs.concat(history);
        var toolCalls = 0;
        try {
            for (var round = 0; round < MAX_ROUNDS; round++) {
                if (aborted) break;
                var streamEl = beginStreamMsg();
                var render = createThrottle(60)(function (acc) {
                    updateStreamMsg(streamEl, acc);
                });
                var renderTool = createThrottle(100)(function (info) {
                    updateToolPending(streamEl, info);
                });
                var msg = null;
                try {
                    msg = await callAIStream(messages, {
                        onModel: function (m) {
                            currentModel = m;
                            setModelLabel(m);
                        },
                        onDelta: render,
                        onToolDelta: function (info) { renderTool(info); }
                    });
                } catch (e) {
                    removeStreamMsg(streamEl);
                    throw e;
                }
                if (aborted) {
                    if (msg && msg.content) endStreamMsg(streamEl, msg.content);
                    else removeStreamMsg(streamEl);
                    break;
                }
                // 文本协议的工具调用（Agnes 等）：解析 → 执行 → 回喂
                if (isAgnes() && msg && typeof msg.content === 'string' && msg.content.indexOf('<tool_call') >= 0) {
                    var parsed = parseTextToolCalls(msg.content);
                    if (parsed.calls.length) {
                        toolCalls += parsed.calls.length;
                        history.push({ role: 'assistant', content: parsed.clean || '' });
                        if (parsed.clean) endStreamMsg(streamEl, parsed.clean);
                        else removeStreamMsg(streamEl);
                        for (var ti = 0; ti < parsed.calls.length; ti++) {
                            if (aborted) break;
                            var call = parsed.calls[ti];
                            var tnode = null, tstop = null, tout;
                            try {
                                tnode = pushTool(call.name, call.args);
                                tstop = startToolTimer(tnode);
                            } catch (uiErr) {  console.warn('[dashboard/copilot.js] 忽略非关键异常', typeof uiErr !== 'undefined' ? (uiErr && uiErr.message) || uiErr : ''); }
                            try {
                                tout = await execTool(call.name, call.args);
                            } catch (te) {
                                tout = 'ERROR: ' + (te && te.message ? te.message : String(te));
                            } finally {
                                if (tstop) tstop();
                            }
                            if (tnode) finishTool(tnode, tout);
                            messages.push({ role: 'user', content: '【工具返回】' + call.name + '\n' + tout });
                            history.push({ role: 'tool', name: call.name, content: tout });
                        }
                        continue;
                    }
                    msg.content = parsed.clean;   // 只剩标签垃圾，清掉再展示
                }
                messages.push(msg);
                if (msg.tool_calls && msg.tool_calls.length) {
                    toolCalls += msg.tool_calls.length;
                    history.push(msg);
                    if (msg.content) endStreamMsg(streamEl, msg.content);
                    else removeStreamMsg(streamEl);
                    for (var i = 0; i < msg.tool_calls.length; i++) {
                        if (aborted) break;
                        var tc = msg.tool_calls[i];
                        var fn = tc.function || {};
                        var args = {};
                        try { args = JSON.parse(fn.arguments || '{}'); } catch (e) { args = {}; }
                        var node = pushTool(fn.name, args);
                        var stopTimer = startToolTimer(node);
                        var out;
                        try {
                            out = await execTool(fn.name, args);
                        } finally {
                            stopTimer();   
                        }
                        finishTool(node, out);
                        messages.push({ role: 'tool', tool_call_id: tc.id, content: out });
                        history.push({ role: 'tool', tool_call_id: tc.id, content: out });
                    }
                    continue;
                }
                history.push({ role: 'assistant', content: msg.content || '' });
                endStreamMsg(streamEl, msg.content || '（无输出）');
                return;
            }
        } catch (e) {
            var msg = (e && e.message) ? e.message : String(e);
            pushMsg('system', '出错了：' + msg);
            // 网络层错误没有状态码，自动跑一遍诊断，把结论补在后面
            if (isNetworkError(e)) {
                explainError(e).then(function (detail) {
                    if (detail && detail !== msg) pushMsg('system', detail);
                }).catch(function (e) { console.warn('[copilot] 错误解释失败', e && e.message || e); });
            }
        } finally {
            busy = false;
            setBusy(false);
            ChatStore.save(history);
        }
    }
    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }
    function buildPage() {
        if (mounted) return;
        var content = document.querySelector('.content');
        if (!content) return;
        var page = document.getElementById('page-copilot');
        if (!page) {
            page = document.createElement('div');
            page.className = 'page';
            page.id = 'page-copilot';
            content.appendChild(page);
        }
        pageRoot = page;

        // 1) 生成聊天区骨架（纯对话界面，不再有文件栏 / 终端）
        page.innerHTML = [
            '<div class="cop-root">',
            '  <main class="cop-main">',
            '    <header class="cop-chat-header">',
            '      <span class="cop-chat-header-title">AI Copilot</span>',
            '      <span class="cop-chat-header-mode">',
            '        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 4.09 12.11a.5.5 0 0 0 .39.81h6.51l-2.7 8.38a.5.5 0 0 0 .91.39L20 11.5a.5.5 0 0 0-.39-.81h-6.51l2.7-8.38a.5.5 0 0 0-.91-.39z"></path></svg>',
            '        <span id="copModelName">闲着呢</span>',
            '      </span>',
            '      <div class="cop-chat-header-actions">',
            '        <button class="cop-header-icon-btn" id="copClearChat" title="清空对话"><i class="fas fa-eraser"></i></button>',
            '      </div>',
            '    </header>',
            '    <div class="cop-chat-center">',
            '      <div class="cop-messages" id="copMsgs"></div>',
            '      <div class="cop-welcome" id="copWelcome">',
            '        <div class="cop-welcome-brand">',
            '          ' + botIcon(26),
            '          <div style="font-size:15px;color:var(--gai-text-secondary)">开始对话</div>',
            '        </div>',
            '      </div>',
            '      <div class="cop-input-wrap">',
            '        <textarea class="cop-textarea" id="copInput" rows="1" placeholder="问我站点或平台数据，Enter 发送"></textarea>',
            '        <div class="cop-input-tools">',
            '          <div class="cop-tool-left" id="copQuick"></div>',
            '          <div class="cop-tool-right">',
            '            <button class="cop-send-btn" id="copSend" disabled title="发送"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M5 12l7-7 7 7"/></svg></button>',
            '            <button class="cop-stop-btn" id="copStop" style="display:none" title="停止生成"><svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><rect x="4" y="4" width="16" height="16" rx="2"/></svg></button>',
            '          </div>',
            '        </div>',
            '      </div>',
            '    </div>',
            '  </main>',
            '</div>'
        ].join('');

        bindUI(page);
        mounted = true;
        trackMsgScroll();
        watchPageVisibility();
    }
    function bindUI(pageEl) {
        var input = document.getElementById('copInput');
        var sendBtn = document.getElementById('copSend');
        var stopBtn = document.getElementById('copStop');
        var MAX_INPUT_H = 180;
        // 一行文字的高度（font-size:15px × line-height:1.55 ≈ 23.25px），
        // 向上取整到 24。必须与 CSS 的 .cop-textarea min-height 保持一致，
        // 否则空状态会被 min-height 截断成「少了一截」。
        var ONE_LINE_H = 24;
        function autoGrow() {
            input.style.height = 'auto';
            var h = Math.max(ONE_LINE_H, Math.min(input.scrollHeight, MAX_INPUT_H));
            input.style.height = h + 'px';
            input.style.overflowY = input.scrollHeight > MAX_INPUT_H ? 'auto' : 'hidden';
        }
        autoGrow();
        input.addEventListener('input', function () { autoGrow(); syncSendBtn(); });
        input.addEventListener('keydown', function (e) {
            if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendBtn.click(); }
        });
        var QUICK = [
            '介绍你自己和功能'
        ];
        var quickBox = document.getElementById('copQuick');
        if (quickBox) {
            quickBox.innerHTML = QUICK.map(function (q) {
                return '<button class="cop-tool-chip" type="button">' + esc(q) + '</button>';
            }).join('');
            Array.prototype.forEach.call(quickBox.querySelectorAll('.cop-tool-chip'), function (btn) {
                btn.onclick = function () {
                    input.value = btn.textContent;
                    input.focus();
                    autoGrow();
                    syncSendBtn();
                };
            });
        }

        mountModelPicker();
        syncPlaceholder();

        sendBtn.onclick = function () {
            var v = input.value;
            if (!v.trim()) return;
            input.value = '';
            autoGrow();
            syncSendBtn();
            send(v);
        };
        stopBtn.onclick = function () {
            aborted = true;
            if (currentAbort) {
                try { currentAbort.abort(); } catch (e) {  console.warn('[dashboard/copilot.js] 忽略非关键异常', typeof e !== 'undefined' ? (e && e.message) || e : ''); }
                currentAbort = null;
            }
        };
        document.getElementById('copClearChat').onclick = function () {
            history = [];
            ChatStore.clear();
            document.getElementById('copMsgs').innerHTML = '';
            resetMsgScroll();
            endAiTurn();
            syncWelcome();
        };
        setModelLabel('');
    }
    function syncSendBtn() {
        var input = document.getElementById('copInput');
        var sendBtn = document.getElementById('copSend');
        if (!input || !sendBtn) return;
        sendBtn.disabled = busy || !input.value.trim();
    }
    function setModelLabel(text) {
        var el = document.getElementById('copModelName');
        if (el) el.textContent = text || '闲着呢';
    }
    function setBusy(b) {
        var sendBtn = document.getElementById('copSend');
        var stopBtn = document.getElementById('copStop');
        // 兜底：后端若还没配 Access-Control-Expose-Headers，前端读不到 X-Copilot-Model，
        // 此时退回「当前引擎名」，至少不会一直显示「闲着呢」让人以为没在跑。
        setModelLabel(b ? '执行中…' : (currentModel || currentEngine.label || '闲着呢'));
        if (sendBtn) sendBtn.style.display = b ? 'none' : 'flex';
        if (stopBtn) stopBtn.style.display = b ? 'flex' : 'none';
        syncSendBtn();
    }
    function pushMsg(role, text) {
        var box = document.getElementById('copMsgs');
        if (!box) return null;
        if (role === 'system') return pushAiNote(text);
        if (role === 'user') {
            endAiTurn();   
            var uel = document.createElement('div');
            uel.className = 'cop-msg cop-msg-user';
            uel.innerHTML = '<div class="cop-user-bubble">' + esc(text) + '</div>';
            box.appendChild(uel);
            syncWelcome();
            scrollMsgsToEnd();
            return uel;
        }
        var turn = aiTurn();
        if (!turn) return null;
        var body = turn.querySelector('.cop-ai-body');
        if (!body) return null;
        var el = document.createElement('div');
        el.className = 'cop-ai-content';
        try {
            safeSetHtml(el, renderMarkdown(text));
        } catch (e) {
            el.textContent = '';
        }
        body.appendChild(el);
        syncWelcome();
        scrollMsgsToEnd();
        return el;
    }
    function pushAiNote(text) {
        var turn = aiTurn();
        if (!turn) return null;
        var body = turn.querySelector('.cop-ai-body');
        if (!body) return null;
        var el = document.createElement('div');
        el.className = 'cop-ai-note';
        el.innerHTML = '<i class="fas fa-circle-info"></i> ' + esc(text);
        body.appendChild(el);
        syncWelcome();
        scrollMsgsToEnd();
        return el;
    }
    function syncWelcome() {
        var box = document.getElementById('copMsgs');
        var wel = document.getElementById('copWelcome');
        if (!box || !wel) return;
        var has = box.children.length > 0;
        box.classList.toggle('show', has);
        wel.style.display = has ? 'none' : 'flex';
    }
    function humanToolSummary(name, args) {
        args = args || {};
        var sizeOf = function (s) { return typeof s === 'string' && s.length ? ' · ' + fmtSize(s.length) : ''; };
        switch (name) {
            case 'update_project_file':
                return '更新线上文件 ' + (args.slug || '') + '/' + (args.path || '') + sizeOf(args.content);
            case 'list_my_sites':
                return '读取账号站点列表';
            case 'get_site_content':
                return '读取线上站点 ' + (args.slug || '');
            case 'update_site_content':
                return '更新线上站点 ' + (args.slug || '') + (args.md ? '（Markdown）' : '（HTML）') + sizeOf(args.html || args.md);
            case 'delete_site':
                return '删除站点 ' + (args.slug || '') + '（待确认）';
            case 'list_project_files':
                return '列出 ' + (args.slug || '') + ' 的文件';
            case 'read_project_file':
                return '读取线上文件 ' + (args.slug || '') + '/' + (args.path || '');
            case 'delete_project_file':
                return '删除线上文件 ' + (args.slug || '') + '/' + (args.path || '') + '（待确认）';
            case 'submit_macos':
                return '提交 macOS 审核 ' + (args.slug || '') + ' · ' + (args.name || '');
            case 'get_macos_status':
                return '查询 macOS 状态 ' + (args.slug || '');
            case 'get_announcement':
                return '读取平台公告';
            case 'get_platform_stats':
                return '读取全站统计';
            case 'web_search':
                return '联网检索 ' + (args.query || '');
            case 'generate_image':
                return '生成图片 · ' + String(args.prompt || '').slice(0, 30);
            default:
                return name;
        }
    }
    function startToolTimer(el) {
        if (!el) return function () { };
        var t0 = Date.now();
        var timer = setInterval(function () {
            if (!el.parentNode) { clearInterval(timer); return; }   
            var sec = (Date.now() - t0) / 1000;
            if (sec < 1) return;
            var slot = el.querySelector('.cop-tool-timer');
            if (slot) slot.textContent = ' · ' + sec.toFixed(1) + 's';
        }, 150);
        return function () { clearInterval(timer); };
    }
    function pushTool(name, args) {
        var turn = aiTurn();
        if (!turn) return null;
        var body = turn.querySelector('.cop-ai-body');
        if (!body) return null;
        var el = document.createElement('div');
        el.className = 'cop-tool-block';
        el.innerHTML = '<div class="cop-tool-head"><i class="fas fa-wrench"></i> ' +
            esc(humanToolSummary(name, args || {})) +
            '<span class="cop-tool-timer"></span>' +
            '<span class="cop-spin"><i class="fas fa-spinner fa-spin"></i></span></div>' +
            '<pre class="cop-tool-out"></pre>';
        body.appendChild(el);
        syncWelcome();
        scrollMsgsToEnd();
        return el;
    }
    function finishTool(el, out) {
        if (!el) return;
        var pre = el.querySelector('.cop-tool-out');
        var spin = el.querySelector('.cop-spin');
        if (spin) spin.remove();
        var timerSlot = el.querySelector('.cop-tool-timer');
        if (timerSlot) timerSlot.className = 'cop-tool-timer done';
        if (pre) { pre.textContent = out; pre.style.display = 'block'; }
        scrollMsgsToEnd();
    }
    function sanitizeHtml(inputHtml) {
        if (!inputHtml) return '';
        var ALLOWED = {'A':['href','title','target','rel'],'IMG':['src','alt','title','loading'],'VIDEO':['src','controls'],'STRONG':[],'EM':[],'CODE':[],'PRE':[],'P':[],'BR':[],'UL':[],'OL':[],'LI':[],'BLOCKQUOTE':[],'H1':[],'H2':[],'H3':[],'H4':[],'H5':[],'H6':[],'DIV':[],'SPAN':[],'B':[],'I':[],'U':[],'S':[],'HR':[],'TABLE':[],'THEAD':[],'TBODY':[],'TR':[],'TH':[],'TD':[]};
        // 用 DOMParser 解析：文档是 inert 的，不会执行脚本 / 触发 onerror / 加载外部资源
        var wrapper = null;
        if (typeof DOMParser !== 'undefined') {
            wrapper = new DOMParser().parseFromString(String(inputHtml), 'text/html').body;
        }
        if (!wrapper) {
            wrapper = document.createElement('div');
            wrapper.textContent = String(inputHtml);
        }
        function safeUrl(u) {
            var raw = String(u == null ? '' : u).trim();
            if (!raw) return '';
            var s = raw.toLowerCase();
            if (/^(javascript|vbscript|data:|file:|about:|blob:)/i.test(s)) return '';
            if (/^https?:\/\//i.test(s)) return raw;
            if (/^\//.test(raw) || /^\.{1,2}\//.test(raw)) return raw;
            return '';
        }
        var STRIP_TAGS = {'SCRIPT':1,'STYLE':1,'IFRAME':1,'OBJECT':1,'EMBED':1,'LINK':1,'META':1,'BASE':1,'FORM':1};
        function serializeNode(node, buf) {
            if (node.nodeType === 3) { buf.push(escapeHtml(node.textContent)); return; }
            if (node.nodeType !== 1) return;
            var tag = node.tagName;
            if (STRIP_TAGS.hasOwnProperty(tag)) return; 
            if (!ALLOWED.hasOwnProperty(tag)) { serializeChildren(node, buf); return; }
            var keep = ALLOWED[tag].slice();
            if (keep.indexOf('title') === -1) keep.push('title');
            var renderedAttrs = [];
            for (var i = 0; i < node.attributes.length; i++) {
                var attr = node.attributes[i];
                var name = attr.name.toLowerCase();
                var value = attr.value;
                if (name === 'style') continue;
                if (/^on|^formaction|^(srcdoc|manifest)$/i.test(name)) continue;
                if (keep.indexOf(name) === -1) continue;
                if ((name === 'href' || name === 'src') && !safeUrl(value)) continue;
                if (name === 'href' || name === 'src') value = safeUrl(value);
                renderedAttrs.push(' ' + name + '="' + escapeAttr(value) + '"');
            }
            if (VOID_TAGS.indexOf(tag) !== -1 && renderedAttrs.length === 0) return;
            buf.push('<' + tag.toLowerCase() + renderedAttrs.join(''));
            if (tag === 'A') { buf.push(' rel="noopener noreferrer" target="_blank"'); }
            buf.push('>');
            serializeChildren(node, buf);
            if (VOID_TAGS.indexOf(tag) === -1) buf.push('</' + tag.toLowerCase() + '>');
        }
        function serializeChildren(node, buf) {
            for (var i = 0; i < node.childNodes.length; i++) serializeNode(node.childNodes[i], buf);
        }
        function escapeAttr(s) {
            return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
        }
        var VOID_TAGS = ['IMG','VIDEO','BR','INPUT','LINK','META'];
        var buf = [];
        serializeChildren(wrapper, buf);
        return buf.join('').replace(/<img /gi, '<img ');
    }
    function escapeHtml(s) {
        return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }
    // 把（已净化的）HTML 字符串写入元素：解析成 inert 文档后逐个节点移入，
    // 全程不触碰 innerHTML / insertAdjacentHTML，任何残留脚本都不会被执行
    function safeSetHtml(el, html) {
        if (!el) return;
        var safe = sanitizeHtml(html);
        el.textContent = '';
        if (!safe) return;
        if (typeof DOMParser !== 'undefined') {
            var doc = new DOMParser().parseFromString(safe, 'text/html');
            var frag = document.createDocumentFragment();
            while (doc.body.firstChild) frag.appendChild(doc.body.firstChild);
            el.appendChild(frag);
            return;
        }
        el.textContent = safe;
    }
    function renderMarkdown(text) {
        if (!text) return '';
        const NUL = '\x00';
        const store = [];
        text = text.replace(/\\\[([\s\S]*?)\\\]/g, function (m, content) {
            const i = store.length;
            store.push({ t: 'd', c: content.trim() });
            return NUL + 'M' + i + NUL;
        });
        text = text.replace(/\\\(([\s\S]*?)\\\)/g, function (m, content) {
            const i = store.length;
            store.push({ t: 'i', c: content.trim() });
            return NUL + 'm' + i + NUL;
        });
        text = text.replace(/```[ \t]*([\w+#.-]*)\n?([\s\S]*?)```/g, function (m, lang, code) {
            const i = store.length;
            store.push('<pre><code>' + escapeHtml(code.replace(/\n$/, '')) + '</code></pre>');
            return NUL + 'B' + i + NUL;
        });
        text = text.replace(/`([^`\n]+)`/g, function (m, c) {
            const i = store.length;
            store.push('<code>' + escapeHtml(c) + '</code>');
            return NUL + 'B' + i + NUL;
        });
        function inline(s) {
            s = escapeHtml(s);
            s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, function (m, alt, url) {
                if (/\.(mp4|webm|ogg|mov)(\?.*)?$/i.test(url)) {
                    return '<video src="' + url + '" controls></video>';
                }
                return '<img src="' + url + '" alt="' + alt + '" loading="lazy">';
            });
            s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
            s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
            s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2">$1</a>');
            return s;
        }
        const placeholder = new RegExp('^' + NUL + 'B\\d+' + NUL + '$');
        const lines = text.split('\n');
        let html = '';
        let listType = null, buf = [];
        let tableBuf = [];
        function flush() {
            if (listType) { html += '<' + listType + '>' + buf.join('') + '</' + listType + '>'; listType = null; buf = []; }
            if (tableBuf.length) { html += '<table><thead><tr>' + tableBuf[0].map(c => '<th>' + c + '</th>').join('') + '</tr></thead><tbody>' + tableBuf.slice(1).map(r => '<tr>' + r.map(c => '<td>' + c + '</td>').join('') + '</tr>').join('') + '</tbody></table>'; tableBuf = []; }
        }
        for (const line of lines) {
            const t = line.trim();
            if (t === '') { flush(); continue; }
            if (placeholder.test(t)) { flush(); html += t; continue; }
            if (/^!\[[^\]]*\]\([^)\s]+\)\s*$/.test(t)) { flush(); html += inline(t); continue; }
            let m;
            if (m = t.match(/^(#{1,6})\s+(.*)$/)) { flush(); const l = m[1].length; html += '<h' + l + '>' + inline(m[2]) + '</h' + l + '>'; continue; }
            if (/^(-{3,}|\*{3,}|_{3,})$/.test(t)) { flush(); html += '<hr>'; continue; }
            if (m = t.match(/^>\s?(.*)$/)) { flush(); html += '<blockquote>' + inline(m[1]) + '</blockquote>'; continue; }
            if (m = t.match(/^\d+\.\s+(.*)$/)) { if (listType !== 'ol') { flush(); listType = 'ol'; } buf.push('<li>' + inline(m[1]) + '</li>'); continue; }
            if (m = t.match(/^[-*+]\s+(.*)$/)) { if (listType !== 'ul') { flush(); listType = 'ul'; } buf.push('<li>' + inline(m[1]) + '</li>'); continue; }
            if (/^\|.+\|$/.test(t)) { var cells = t.split('|').filter(function(c) { return c.trim(); }); if (tableBuf.length > 0 && /^[-:| ]+$/.test(cells[0].trim())) continue; tableBuf.push(cells.map(function(c) { return inline(c.trim()); })); continue; }
            flush(); html += '<p>' + inline(t) + '</p>';
        }
        flush();
        html = html.replace(new RegExp(NUL + '([Mm]|B)(\\d+)' + NUL, 'g'), function (m, prefix, i) {
            const entry = store[+i];
            if (prefix === 'M' || prefix === 'm') {
                if (typeof katex !== 'undefined') {
                    try { return katex.renderToString(entry.c, { displayMode: prefix === 'M', throwOnError: false }); } catch (e) { return entry.c; }
                }
                return entry.c;
            }
            return entry;
        });
        return html;
    }
    function syncFullscreen() {
        var content = document.querySelector('.content');
        if (!content || !pageRoot) return;
        var on = pageRoot.classList.contains('active');
        content.classList.toggle('copilot-fullscreen', on);
        // 同步到 body：让 .main-layout 去掉左右 padding（突破 1200px 居中列）
        // 同时隐藏公告条。仅靠 .content 上的类无法影响父级容器的 padding。
        document.body.classList.toggle('cop-fullscreen', on);
    }
    function watchFullscreen() {
        if (!pageRoot || typeof MutationObserver === 'undefined') { syncFullscreen(); return; }
        var obs = new MutationObserver(syncFullscreen);
        obs.observe(pageRoot, { attributes: true, attributeFilter: ['class'] });
        syncFullscreen();   
    }
    function boot() {
        if (typeof ROUTES !== 'undefined') ROUTES.copilot = '/dashboard/copilot';
        buildPage();
        watchFullscreen();
        if (location.pathname.replace(/\/+$/, '').endsWith('/copilot')) {
            if (typeof navigateTo === 'function') navigateTo('copilot');
        }
        ChatStore.load().then(function (h) {
            if (h && h.length) {
                history = h;
                renderHistory();
            }
        }).catch(function (e) { console.warn('[copilot] 历史读取失败（IndexedDB）', e && e.message || e); });
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
    window.GooseCopilot = {
        execTool: execTool,
        updateProjectFile: updateProjectFile,
        PUBLIC_BASE: PUBLIC_BASE,
        ALLOWED_EXTS: ALLOWED_EXTS,
        LIMITS: { MAX_FILE_SIZE },
        createSseParser: createSseParser,
        createToolAccumulator: createToolAccumulator,
        renderPartial: renderPartial,
        callAIStream: callAIStream,
        ChatStore: ChatStore,
        renderHistory: renderHistory,
        syncFullscreen: syncFullscreen
    };

})();
