        const API_URL_FALLBACK = 'https://page.goose.gs.cn';
        let API_URL = API_URL_FALLBACK;
        fetch(API_URL_FALLBACK + '/api/config').then(r => r.json()).then(d => {
            if (d && d.apiUrl) { window.API_URL = d.apiUrl; API_URL = d.apiUrl; }
        }).catch(function (e) { console.warn('[dashboard] /api/config 读取失败，使用默认 API 地址', e && e.message || e); });

        let token = localStorage.getItem('sb_token');
        let user = JSON.parse(localStorage.getItem('sb_user') || 'null');

        (function activateDotBg() {
            const bgLayer = document.getElementById('bgLayer');
            if (bgLayer) bgLayer.classList.add('loaded');
        })();

        if (!token || !user) {
            location.href = '/login/';
        }

        document.getElementById('account-email').textContent = user?.email || '';
        document.getElementById('pfEmail').value = user?.email || '';
        document.getElementById('meNickname').textContent =
            (user?.raw_user_meta_data && user.raw_user_meta_data.nickname) || '未设置';
        refreshProfile();

        /* 头像框款式与价格全部来自 gh_avatar_frame 表，后台改价、加款即时生效。 */
        const FRAME_PREVIEW_KEY = 'gh_frame_preview';
        let frameCatalog = [];      // 款式（商店含已购的下架款）
        let frameOwned = [];        // 已拥有 id
        let frameEquipped = null;   // 佩戴中 id
        let frameBalance = 0;       // 鹅币余额
        let lastFrameId = '';       // 商店里当前选中的款
        let frameBusy = false;

        const ROUTES = {
            overview: '/dashboard',
            deploy: '/dashboard/deploy',
            sites: '/dashboard/mysite',
            preferences: '/dashboard/settings',
            account: '/dashboard/account',
            copilot: '/dashboard/copilot',
            playground: '/dashboard/playground',
            me: '/dashboard/me',
            settingsMe: '/dashboard/settings/me',
            settingsSafe: '/dashboard/settings/safe',
            settingsKeys: '/dashboard/settings/apikeys',
            shop: '/dashboard/settings/shop',
            // 旧地址仍可访问，运行时统一规范化到商店的「明细」子路由
            coins: '/dashboard/settings/shop/ledger'
        };
        let currentPage = 'overview';

        /* 商店内层 SPA：外层 page-shop 不动，二级视图各自有 URL 与历史记录。 */
        const SHOP_CATEGORY_SUBS = ['quota', 'avatar', 'pin', 'skin'];
        const SHOP_TOOL_SUBS = ['ledger', 'checkin'];
        const SHOP_SUBS = SHOP_CATEGORY_SUBS.concat(SHOP_TOOL_SUBS);
        const SHOP_ALIASES = { buy: 'quota' };
        let currentShopSub = 'quota';

        function normalizeShopSub(sub) {
            if (!sub) return 'quota';
            if (SHOP_ALIASES[sub]) return SHOP_ALIASES[sub];
            return SHOP_SUBS.includes(sub) ? sub : 'quota';
        }

        function shopUrl(sub) {
            return '/dashboard/settings/shop/' + normalizeShopSub(sub);
        }

        /**
         * 进入部署页时，按当前选中的网站类型同步显示对应的输入区。
         * 页面初次进入 / 从别的页切回来时，HTML / Markdown / 多文件三个输入区
         * 的显示状态可能与单选框不一致（例如上次停留在 project 但面板已被重置），
         * 这里统一按 :checked 重新对齐，避免「选了 MD 却显示 HTML 输入框」。
         */
        function updateEditorVisibility() {
            // 以「高亮选中的类型卡片」为准；若没有高亮（首次进入）再看单选框。
            const sel = document.querySelector('.type-option.selected input[name="siteType"]');
            const checked = document.querySelector('.type-option input[name="siteType"]:checked');
            const input = sel || checked;
            const type = input ? input.value : 'html';

            const groups = { html: 'html-input-group', md: 'md-input-group', project: 'project-input-group' };

            Object.keys(groups).forEach(function (key) {
                const group = document.getElementById(groups[key]);
                if (group) group.style.display = (key === type) ? 'block' : 'none';
            });

            // 顺带把单选框与卡片高亮重新对齐，防止两者状态脱节
            document.querySelectorAll('.type-option').forEach(function (opt) {
                const radio = opt.querySelector('input[name="siteType"]');
                if (!radio) return;
                const on = radio.value === type;
                radio.checked = on;
                opt.classList.toggle('selected', on);
            });
            positionTypePill(false);
        }

        /* ===== 商店内层 SPA：二级 tab、滑块、历史栈 ===== */
        function positionShopPill(animate) {
            const bar = document.getElementById('shopTabbar');
            const pill = document.getElementById('shopTabPill');
            const sel = bar && bar.querySelector('.shop-tab.active');
            if (!bar || !pill) return;
            if (!sel) { bar.classList.remove('pill-ready'); return; }
            const b = bar.getBoundingClientRect();
            const t = sel.getBoundingClientRect();
            if (!t.width || !t.height) return;
            const border = parseFloat(getComputedStyle(bar).borderLeftWidth) || 0;
            if (!animate) pill.style.transition = 'none';
            pill.style.width = t.width + 'px';
            pill.style.height = t.height + 'px';
            pill.style.transform = 'translate(' + (t.left - b.left - border) + 'px, '
                + (t.top - b.top - border) + 'px)';
            bar.classList.add('pill-ready');
            if (!animate) { void pill.offsetWidth; pill.style.transition = ''; }
        }

        function setShopView(sub, animate) {
            const safe = normalizeShopSub(sub);
            const isTool = SHOP_TOOL_SUBS.includes(safe);
            currentShopSub = safe;
            document.querySelectorAll('.shop-tab').forEach(t => {
                const on = !isTool && t.getAttribute('data-shop-sub') === safe;
                t.classList.toggle('active', on);
                t.setAttribute('aria-selected', on ? 'true' : 'false');
            });
            document.querySelectorAll('.shop-view').forEach(v => {
                v.classList.toggle('active', v.getAttribute('data-shop-view') === safe);
            });
            // 工具视图（明细 / 签到）不属于任何商品分类：收起滑块、显示返回条
            const bar = document.getElementById('shopTabbar');
            const back = document.getElementById('shopBackBtn');
            if (bar) {
                bar.classList.toggle('shop-tools-mode', isTool);
                if (isTool) bar.classList.remove('pill-ready');
            }
            if (back) back.classList.toggle('active', isTool);
            document.querySelectorAll('[data-shop-tool]').forEach(b => {
                b.classList.toggle('active', b.getAttribute('data-shop-tool') === safe);
            });
            // 点击切分类时滑块滑过去；首次进入 / resize 时直接就位
            if (!isTool) requestAnimationFrame(() => positionShopPill(!!animate));
            if (safe === 'quota') loadShop();
            if (safe === 'avatar') loadFrameMine();
            if (safe === 'ledger') loadCoinLedger();
            if (safe === 'checkin') loadCoinSummary();
        }

        function shopTab(sub) {
            const safe = normalizeShopSub(sub);
            const url = shopUrl(safe);
            if (location.pathname !== url) history.pushState({ page: 'shop', sub: safe }, '', url);
            setShopView(safe, true);
        }

        /* ===== 头像框：商店用鹅币购买，个人资料设置里佩戴 =====
           款式表在 gh_avatar_frame，后台改价 / 上下架 / 加款即时生效。 */
        function frameUrl(v) {
            const s = String(v || '').trim();
            return (s.startsWith('/') && !s.startsWith('//')) ||
                /^https?:\/\/[^\s"'<>]+$/i.test(s) ? s : '';
        }
        function frameById(id) { return frameCatalog.find(f => f.id === id) || null; }
        function frameIsOwned(id) { return frameOwned.indexOf(id) >= 0; }

        async function frameApi(path, opts) {
            const o = opts || {};
            try {
                const res = await apiFetch(API_URL + path, Object.assign({}, o, {
                    headers: Object.assign({}, o.headers || {}, { Authorization: `Bearer ${token}` }),
                }));
                let data = {};
                try { data = await res.json(); } catch (e) {  console.warn('[dashboard/app.js] 忽略非关键异常', typeof e !== 'undefined' ? (e && e.message) || e : ''); }
                return { ok: res.ok, status: res.status, data };
            } catch (e) {
                // 网络层失败（DNS、边缘策略拦截、连接被重置）时 apiFetch 直接抛错。
                // 必须在这里兜住：否则 loadFrameMine 会变成未处理的 rejection，
                // 商店永远卡在「载入中…」，控制台只剩一句 Failed to load resource。
                return { ok: false, networkError: true, data: { error: '无法连接服务器' } };
            }
        }

        /** 公开款式表：不进商店也能把「我的」页和广场里的框画出来 */
        async function loadFrameCatalog() {
            try {
                const res = await fetch(API_URL + '/api/frames');
                const d = await res.json().catch(() => ({}));
                if (d && Array.isArray(d.frames)) {
                    d.frames.forEach(f => { if (!frameById(f.id)) frameCatalog.push(f); });
                }
            } catch (e) {  console.warn('[dashboard/app.js] 忽略非关键异常', typeof e !== 'undefined' ? (e && e.message) || e : ''); }
            renderEquippedFrame();
        }

        function frameAvatarInfo() {
            const inp = document.getElementById('pfAvatar');
            const nickEl = document.getElementById('meNickname');
            return {
                url: safeAvatarUrl(inp ? inp.value.trim() : ''),
                nick: ((nickEl && nickEl.textContent) || '鹅').trim().charAt(0) || '鹅'
            };
        }

        function fillFrameAvatar(el, info) {
            if (!el) return;
            el.replaceChildren();
            if (info.url) {
                const img = document.createElement('img');
                img.src = info.url;
                img.alt = '';
                img.loading = 'lazy';
                img.onerror = () => { el.textContent = info.nick; };
                el.appendChild(img);
            } else {
                el.textContent = info.nick;
            }
        }

        function updateFrameAvatar() {
            const info = frameAvatarInfo();
            fillFrameAvatar(document.getElementById('frameAvatar'), info);
            document.querySelectorAll('.gh-frame-thumb-avatar').forEach(el => fillFrameAvatar(el, info));
        }

        function applyFrameOverlay(el, f, useThumb) {
            if (!el) return;
            const u = f && (useThumb
                ? (frameUrl(f.thumb_url) || frameUrl(f.image_url))
                : frameUrl(f.image_url));
            if (u) { el.src = u; el.hidden = false; }
            else { el.removeAttribute('src'); el.hidden = true; }
        }

        /** 把当前佩戴款套到「我的」头像、编辑资料预览与佩戴选择器上 */
        function renderEquippedFrame() {
            const f = frameById(frameEquipped);
            const ratio = f ? f.inner_ratio : 1;
            const me = document.getElementById('meAvatar');
            if (me) me.style.setProperty('--frame-inner', ratio);
            applyFrameOverlay(document.getElementById('meFrameOverlay'), f, true);
            const stage = document.getElementById('pfAvatarStage');
            if (stage) stage.style.setProperty('--frame-inner', ratio);
            applyFrameOverlay(document.getElementById('pfFrameOverlay'), f, true);
            renderProfileFrames();
        }

        /** 个人资料设置：只列已拥有的款，点一下就戴 / 卸 */
        function renderProfileFrames() {
            const box = document.getElementById('pfFrames');
            if (!box) return;
            const owned = frameCatalog.filter(f => frameIsOwned(f.id));
            let html = `<button type="button" class="gh-pf-frame-item${frameEquipped ? '' : ' active'}" onclick="equipFrame('')">
                    <span class="gh-frame-thumb"><span class="gh-frame-thumb-avatar"></span></span>
                    <span>不戴框</span></button>`;
            html += owned.map(f => `
                <button type="button" class="gh-pf-frame-item${frameEquipped === f.id ? ' active' : ''}" onclick="equipFrame('${f.id}')">
                    <span class="gh-frame-thumb" style="--frame-inner:${f.inner_ratio}">
                        <span class="gh-frame-thumb-avatar"></span>
                        <img src="${escapeHtml(frameUrl(f.thumb_url))}" alt="" loading="lazy" decoding="async">
                    </span><span>${escapeHtml(f.name)}</span></button>`).join('');
            if (!owned.length) html += '<div class="gh-shop-muted">还没有兑换过头像框，去商店挑一款吧。</div>';
            box.innerHTML = html;
            const info = frameAvatarInfo();
            box.querySelectorAll('.gh-frame-thumb-avatar').forEach(el => fillFrameAvatar(el, info));
        }

        /** 商店：拉款式、已拥有、佩戴中与余额 */
        async function loadFrameMine() {
            const r = await frameApi('/api/frames/mine');
            if (!r.ok) {
                const grid = document.getElementById('frameGrid');
                const btn = document.getElementById('frameActionBtn');
                const nameEl = document.getElementById('frameCurrentName');
                const descEl = document.getElementById('frameCurrentDesc');
                if (btn) { btn.disabled = true; btn.textContent = '暂不可用'; }
                if (nameEl) nameEl.textContent = '头像框暂时连不上';
                if (descEl) descEl.textContent = r.networkError
                    ? '确认 Worker 已部署、边缘策略放行了 /api/frames/*，然后点重试。'
                    : '确认数据库初始化脚本已执行，或稍后再试。';
                if (grid) {
                    const msg = r.networkError
                        ? '连不上鹅币商店的服务器（请求没到达 Worker）。多半是 Worker 还没部署，或边缘策略没放行 /api/frames/* 与 OPTIONS 预检。'
                        : (r.data.error || '头像框载入失败');
                    grid.innerHTML = `<div class="gh-frame-error">${escapeHtml(msg)}` +
                        `<button type="button" class="gh-frame-clear" onclick="loadFrameMine()">重试</button></div>`;
                }
                return;
            }
            frameCatalog = r.data.frames || [];
            frameOwned = r.data.owned || [];
            frameEquipped = r.data.equipped || null;
            frameBalance = r.data.balance || 0;
            renderFrameGrid();
            renderEquippedFrame();
            updateFrameAvatar();
            let saved = '';
            try { saved = localStorage.getItem(FRAME_PREVIEW_KEY) || ''; } catch (e) {  console.warn('[dashboard/app.js] 忽略非关键异常', typeof e !== 'undefined' ? (e && e.message) || e : ''); }
            const visible = frameCatalog.filter(f => f.enabled !== false || frameIsOwned(f.id));
            const pick = id => visible.find(f => f.id === id) || null;
            const first = pick(saved) || pick(frameEquipped) || visible[0];
            selectFrame(first ? first.id : '');
        }

        function renderFrameGrid() {
            const grid = document.getElementById('frameGrid');
            if (!grid) return;
            // 公开款式表含已下架款（广场要给已购用户画框），商店里只放在售 + 自己买过的下架款
            const list = frameCatalog.filter(f => f.enabled !== false || frameIsOwned(f.id));
            const badge = document.getElementById('frameCountBadge');
            if (badge) badge.textContent = `${list.length} 款 · 鹅币兑换`;
            grid.innerHTML = list.map(f => {
                const owned = frameIsOwned(f.id);
                const equipped = frameEquipped === f.id;
                const price = owned
                    ? `<span class="gh-frame-owned">${equipped ? '佩戴中' : '已拥有'}</span>`
                    : `<img src="/dashboard/coin.svg" class="gh-coin-ico" alt="" aria-hidden="true"> ${f.price}`;
                return `
                <button type="button" class="gh-frame-item" role="option" aria-selected="false"
                        data-frame-id="${escapeHtml(f.id)}" onclick="selectFrame('${escapeHtml(f.id)}')">
                    <span class="gh-frame-thumb" style="--frame-inner:${f.inner_ratio}">
                        <span class="gh-frame-thumb-avatar"></span>
                        <img src="${escapeHtml(frameUrl(f.thumb_url))}" alt="" loading="lazy" decoding="async">
                    </span>
                    <span class="gh-frame-item-name">${escapeHtml(f.name)}</span>
                    <span class="gh-frame-item-price${owned ? ' gh-frame-item-price-owned' : ''}">${price}</span>
                    ${owned ? '<span class="gh-frame-owned-dot" aria-hidden="true"></span>' : ''}
                </button>`;
            }).join('');
            updateFrameAvatar();
        }

        function selectFrame(id) {
            const f = frameById(id);
            const preview = document.getElementById('framePreview');
            const overlay = document.getElementById('frameOverlay');
            const nameEl = document.getElementById('frameCurrentName');
            const descEl = document.getElementById('frameCurrentDesc');
            const tagEl = document.getElementById('frameCurrentTag');
            const clearBtn = document.getElementById('frameClearBtn');
            if (!preview || !overlay) return;

            document.querySelectorAll('.gh-frame-item').forEach(b => {
                const on = !!f && b.getAttribute('data-frame-id') === f.id;
                b.classList.toggle('active', on);
                b.setAttribute('aria-selected', on ? 'true' : 'false');
            });

            if (f) {
                preview.style.setProperty('--frame-inner', f.inner_ratio);
                const u = frameUrl(f.image_url);
                if (u) { overlay.src = u; overlay.hidden = false; }
                else { overlay.removeAttribute('src'); overlay.hidden = true; }
                nameEl.textContent = f.name;
                descEl.textContent = f.description || '';
                tagEl.textContent = f.tag || '常规';
                tagEl.classList.toggle('gh-frame-tag-season', f.tag === '节日限定');
                preview.classList.remove('no-frame');
                lastFrameId = f.id;
                clearBtn.textContent = '先不戴';
                clearBtn.onclick = () => selectFrame('');
            } else {
                overlay.removeAttribute('src');
                overlay.hidden = true;
                nameEl.textContent = '不戴框';
                descEl.textContent = '原样的头像，清清爽爽。';
                tagEl.textContent = '原始';
                tagEl.classList.remove('gh-frame-tag-season');
                preview.classList.add('no-frame');
                clearBtn.textContent = '戴回来';
                clearBtn.onclick = () => selectFrame(lastFrameId);
            }
            try { localStorage.setItem(FRAME_PREVIEW_KEY, f ? f.id : ''); } catch (e) {  console.warn('[dashboard/app.js] 忽略非关键异常', typeof e !== 'undefined' ? (e && e.message) || e : ''); }
            updateFrameAction(f);
        }

        function updateFrameAction(f) {
            const btn = document.getElementById('frameActionBtn');
            const bal = document.getElementById('frameBalanceLine');
            if (bal) bal.textContent = `当前余额 ${frameBalance} 鹅币`;
            if (!btn) return;
            btn.disabled = frameBusy || !f;
            if (!f) { btn.textContent = '选择一款头像框'; return; }
            if (frameIsOwned(f.id)) {
                btn.textContent = frameEquipped === f.id ? '卸下这款' : '佩戴这款';
            } else if (!f.enabled) {
                btn.textContent = '已下架，暂不可购买';
                btn.disabled = true;
            } else if (frameBalance < f.price) {
                btn.textContent = `还差 ${f.price - frameBalance} 鹅币`;
                btn.disabled = true;
            } else {
                btn.textContent = `花 ${f.price} 鹅币购买`;
            }
        }

        /** 商店主按钮：未拥有就买，已拥有就戴 / 卸 */
        function frameAction() {
            const f = frameById(lastFrameId);
            if (!f || frameBusy) return;
            if (frameIsOwned(f.id)) equipFrame(frameEquipped === f.id ? '' : f.id);
            else buyFrame(f.id);
        }

        async function buyFrame(id) {
            if (frameBusy) return;
            frameBusy = true;
            updateFrameAction(frameById(id));
            try {
                const r = await frameApi('/api/frames/purchase', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ frame_id: id }),
                });
                if (r.networkError) {
                    showToast('连不上服务器，请确认 Worker 已部署且 /api/frames/* 已放行', 'error');
                    return;
                }
                if (!r.ok) {
                    showToast(r.data.error || '购买失败', 'error');
                    return;
                }
                showToast(`已兑换「${r.data.name}」，去个人资料设置里佩戴吧`);
                await loadFrameMine();
                loadCoinSummary();
            } catch { showToast('网络错误，请稍后再试', 'error'); }
            finally { frameBusy = false; updateFrameAction(frameById(lastFrameId)); }
        }

        async function equipFrame(id) {
            if (frameBusy) return;
            frameBusy = true;
            updateFrameAction(frameById(lastFrameId));
            try {
                const r = await frameApi('/api/frames/equip', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ frame_id: id }),
                });
                if (r.networkError) { showToast('连不上服务器，请稍后重试', 'error'); return; }
                if (!r.ok) { showToast(r.data.error || '佩戴失败', 'error'); return; }
                frameEquipped = r.data.equipped || null;
                showToast(frameEquipped ? '已佩戴' : '已卸下');
                renderFrameGrid();
                renderEquippedFrame();
            } catch { showToast('网络错误，请稍后再试', 'error'); }
            finally { frameBusy = false; updateFrameAction(frameById(lastFrameId)); }
        }

        function navigateTo(page, sub, opts) {
            // 旧入口兼容：navigateTo('coins') 与 /dashboard/settings/coins
            if (page === 'coins') { page = 'shop'; sub = sub || 'ledger'; }
            const fromPop = !!(opts && opts.fromPop);
            currentPage = page;
            let url = ROUTES[page] || '/dashboard';
            if (page === 'shop') url = shopUrl(sub || 'quota');
            if (!fromPop && location.pathname !== url) {
                history.pushState({ page, sub: page === 'shop' ? normalizeShopSub(sub) : null }, '', url);
            }

            document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
            const target = document.getElementById(`page-${page}`) || document.getElementById('page-overview');
            target.classList.add('active');

            window.scrollTo(0, 0);
            document.documentElement.scrollTop = 0;
            document.body.scrollTop = 0;

            if (page === 'playground') loadPlayFrame();
            if (page === 'sites') loadSites();
            if (page === 'me' || page === 'settingsMe') loadMeProfile();
            if (page === 'settingsMe') loadFrameMine();
            if (page === 'settingsKeys') loadTokens();
            if (page === 'me' || page === 'shop') loadCoinSummary();
            if (page === 'deploy') { updateEditorVisibility(); loadDeployCoinOptions(); loadDeployQuotaForSlug(document.getElementById('deploy-slug').value.trim()); }

            // 内层 SPA：先让 page-shop 显示出来，量测才有尺寸
            if (page === 'shop') setShopView(sub || 'quota');

            const tabKey = updateTabbar(page);
            animatePageIn(target, tabKey);
            runPageTypewriter(page);

            if (page === 'deploy') {
                document.querySelectorAll('#page-deploy .page-header, #page-deploy .card').forEach(el => {
                    el.style.animation = 'none';
                    void el.offsetWidth; 
                    el.style.animation = '';
                });
            }
        }

        function parseRoute() {
            const raw = location.pathname.replace(/\/+$/, '');
            if (raw === '/dashboard' || raw.endsWith('/dashboard.html')) {
                return navigateTo('overview', null, { fromPop: true });
            }
            // 旧地址 /dashboard/settings/coins 一跳规范化到商店「明细」子路由，
            // 书签 / 外链不会 404，也不会在历史栈里多塞一条。
            if (raw === '/dashboard/settings/coins') {
                history.replaceState({ page: 'shop', sub: 'ledger' }, '', '/dashboard/settings/shop/ledger');
                return navigateTo('shop', 'ledger', { fromPop: true });
            }
            // 旧版「选购」地址一跳规范化到站点扩容，书签不外溢历史记录
            if (raw === '/dashboard/settings/shop/buy') {
                history.replaceState({ page: 'shop', sub: 'quota' }, '', '/dashboard/settings/shop/quota');
                return navigateTo('shop', 'quota', { fromPop: true });
            }
            const m = raw.match(/^\/dashboard\/(settings\/me|settings\/safe|settings\/apikeys|settings\/shop|settings\/coins|deploy|mysite|settings|account|preferences|overview|copilot|playground|me)(?:\/(.+))?$/);
            if (m) {
                const seg = m[1];
                const slug = m[2] ? decodeURIComponent(m[2]) : null;
                if (seg === 'mysite' && slug) {
                    showSiteDetail(slug);
                    return;
                }
                const map = { 'settings/me': 'settingsMe', 'settings/safe': 'settingsSafe', 'settings/apikeys': 'settingsKeys', 'settings/shop': 'shop', 'settings/coins': 'coins', deploy: 'deploy', mysite: 'sites', settings: 'me', preferences: 'me', account: 'me', overview: 'overview', copilot: 'copilot', playground: 'playground', me: 'me' };
                const sub = seg === 'settings/shop' ? normalizeShopSub(slug) : null;
                return navigateTo(map[seg], sub, { fromPop: true });
            }
            return navigateTo('overview', null, { fromPop: true });
        }

        window.addEventListener('popstate', parseRoute);

        (function loadAnnouncement() {
            try {
                fetch(API_URL + '/api/announcement').then(r => r.json()).then(d => {
                    if (d && d.announcement) {
                        var bar = document.getElementById('announcementBanner');
                        var textEl = document.getElementById('announcementText');
                        var scrollEl = document.getElementById('announcementScroll');
                        var trackEl = document.getElementById('announcementTrack');
                        if (!bar || !textEl || !scrollEl || !trackEl) return;
                        textEl.textContent = d.announcement;
                        bar.style.display = 'flex';
                        if (textEl.scrollWidth > scrollEl.clientWidth + 4) {
                            var clone = textEl.cloneNode(true);
                            trackEl.appendChild(clone);
                            trackEl.classList.add('scrolling');
                            var duration = Math.max(8, Math.round(textEl.scrollWidth / 40));
                            trackEl.style.setProperty('--ann-duration', duration + 's');
                        }
                    }
                }).catch(function (e) { console.warn('[dashboard] 公告动画非关键失败', e && e.message || e); });
            } catch (e) { console.warn('[dashboard/app.js] 忽略非关键异常', typeof e !== 'undefined' ? (e && e.message) || e : ''); }
        })();
        (function bindShopTabs() {
            document.querySelectorAll('.shop-tab').forEach(t => {
                t.addEventListener('click', () => shopTab(t.getAttribute('data-shop-sub')));
            });
            window.addEventListener('resize', () => positionShopPill(false));
            // page-shop 在 .active 切换时尺寸从 0 变可见，只有 RO 能可靠捕获
            const bar = document.getElementById('shopTabbar');
            if (bar && typeof ResizeObserver === 'function') {
                new ResizeObserver(() => positionShopPill(false)).observe(bar);
            }
            if (document.fonts && document.fonts.ready) {
                document.fonts.ready.then(() => positionShopPill(false)).catch(function (e) { console.warn('[dashboard] 字体就绪回调失败', e && e.message || e); });
            }
        })();

        // 等整段脚本执行完再初始化路由：避免脚本已交互态时同步调用 parseRoute，
        // 撞到下方 const/let 尚未初始化，导致整页 JS 中断、类型胶囊不初始化。
        (function initRouteWhenReady() {
            if (document.readyState === 'loading') {
                document.addEventListener('DOMContentLoaded', parseRoute, { once: true });
            } else {
                (window.queueMicrotask || function (fn) { Promise.resolve().then(fn); })(parseRoute);
            }
        })();

        // 整段脚本执行完再拉款式表，避免撞到上方 let 的暂时性死区
        loadFrameCatalog();

        /* 首页与部署共用一个 tab：概览时显示部署，其余页面显示首页 */
        const TAB_PAGES = { playground: 'playground', copilot: 'copilot', sites: 'sites', me: 'me' };
        const TAB_ORDER = ['playground', 'copilot', 'home', 'sites', 'me'];
        const REDUCE_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)');
        let lastTabKey = 'home';
        let navReady = false;

        function navigateTab(tab) {
            if (tab === 'home') return navigateTo(currentPage === 'overview' ? 'deploy' : 'overview');
            navigateTo(TAB_PAGES[tab] || 'overview');
        }

        function tabKeyFor(page) {
            if (page === 'overview' || page === 'deploy') return 'home';
            if (page === 'sites' || page === 'detail') return 'sites';
            if (['me', 'preferences', 'account', 'settingsMe', 'settingsSafe', 'settingsKeys', 'shop', 'coins'].includes(page)) return 'me';
            return page;
        }

        function positionPill(tabKey, animate) {
            const bar = document.getElementById('ghTabbar');
            const pill = document.getElementById('ghTabPill');
            const tab = bar && bar.querySelector('.gh-tab[data-tab="' + tabKey + '"]');
            if (!bar || !pill || !tab) return;
            const b = bar.getBoundingClientRect();
            const t = tab.getBoundingClientRect();
            const border = parseFloat(getComputedStyle(bar).borderLeftWidth) || 0;
            if (!animate) pill.style.transition = 'none';
            pill.style.width = t.width + 'px';
            pill.style.transform = 'translateX(' + (t.left - b.left - border) + 'px)';
            if (!animate) { void pill.offsetWidth; pill.style.transition = ''; }
        }

        /**
         * 网站类型选中态滑块：与底部 tab 的 positionPill 同一套思路，
         * 量测当前 .type-option.selected 的实际 rect，用 transform 平移 + width/height 过渡。
         * 横排三列 / 竖排三行（≤600px）都由 rect 决定，不写死任何尺寸。
         * 祖先 deploy-panel 处于 display:none 时 rect 全 0，直接跳过，
         * 等面板显示后由 ResizeObserver 重算。
         */
        function positionTypePill(animate) {
            const bar = document.getElementById('typeSelector');
            const pill = document.getElementById('typePill');
            const sel = bar && bar.querySelector('.type-option.selected');
            if (!bar || !pill || !sel) return;
            const b = bar.getBoundingClientRect();
            const t = sel.getBoundingClientRect();
            if (!t.width || !t.height) return;
            const border = parseFloat(getComputedStyle(bar).borderLeftWidth) || 0;
            if (!animate) pill.style.transition = 'none';
            pill.style.width = t.width + 'px';
            pill.style.height = t.height + 'px';
            pill.style.transform = 'translate(' + (t.left - b.left - border) + 'px, ' + (t.top - b.top - border) + 'px)';
            pill.classList.add('ready');
            bar.classList.add('pill-ready');
            if (!animate) { void pill.offsetWidth; pill.style.transition = ''; }
        }

        function animatePageIn(pageEl, tabKey) {
            if (!navReady) { navReady = true; lastTabKey = tabKey; return; }
            const dir = TAB_ORDER.indexOf(tabKey) >= TAB_ORDER.indexOf(lastTabKey) ? 1 : -1;
            lastTabKey = tabKey;
            if (REDUCE_MOTION.matches || !pageEl || !pageEl.animate) return;
            const frames = pageEl.id === 'page-playground'
                ? [{ opacity: 0 }, { opacity: 1 }]
                : [{ opacity: 0, transform: 'translate(' + (dir * 22) + 'px, 8px)' },
                   { opacity: 1, transform: 'translate(0, 0)' }];
            pageEl.animate(frames, { duration: 300, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
        }

        function updateTabbar(page) {
            const tabKey = tabKeyFor(page);
            document.querySelectorAll('.gh-tab').forEach(t => t.classList.remove('active'));
            const el = document.querySelector('.gh-tab[data-tab="' + tabKey + '"]');
            if (el) el.classList.add('active');
            positionPill(tabKey, navReady);

            const home = document.getElementById('tabHome');
            if (!home) return tabKey;
            const onOverview = page === 'overview';
            home.innerHTML = onOverview
                ? '<i class="fas fa-rocket" aria-hidden="true"></i><span class="gh-tab-label">部署</span>'
                : '<i class="fas fa-home" aria-hidden="true"></i><span class="gh-tab-label">首页</span>';
            home.title = onOverview ? '部署' : '首页';
            home.setAttribute('aria-label', home.title);
            return tabKey;
        }

        function loadPlayFrame() {
            const f = document.getElementById('playFrame');
            if (f && !f.getAttribute('src') && f.dataset.src) f.setAttribute('src', f.dataset.src);
        }

        function currentTabKey() {
            const active = document.querySelector('.gh-tab.active');
            return active ? active.dataset.tab : 'home';
        }
        window.addEventListener('resize', function () {
            positionPill(currentTabKey(), false);
            positionTypePill(false);
        });
        requestAnimationFrame(function () {
            positionPill(currentTabKey(), false);
            positionTypePill(false);
        });
        // 部署页分步面板 display:none ↔ block、窄屏断点切换、字体加载后文字变宽，
        // 都会让选项尺寸变化；观察容器实时重算，避免滑块停在旧位置。
        (function watchTypePill() {
            var bar = document.getElementById('typeSelector');
            if (!bar) return;
            if (typeof ResizeObserver !== 'undefined') {
                new ResizeObserver(function () { positionTypePill(false); }).observe(bar);
            }
            if (document.fonts && document.fonts.ready) {
                document.fonts.ready.then(function () { positionTypePill(false); }).catch(function (e) { console.warn('[dashboard] 字体就绪回调失败', e && e.message || e); });
            }
        })();

        function showToast(msg, type = 'success') {
            const t = document.getElementById('toast');
            t.textContent = msg;
            t.className = `toast ${type} show`;
            setTimeout(() => t.classList.remove('show'), 3000);
        }

        function logout() {
            localStorage.removeItem('sb_token');
            localStorage.removeItem('sb_user');
            location.href = '/login/';
        }

        /* ================= API 密钥管理 =================
           Key 形如 gooseh-<33位base58>，服务端只存 sha256 摘要，
           明文仅在创建响应里返回一次 —— 所以这里必须提醒用户立刻保存。

           注意：密钥的创建/吊销属于「账号管理」操作，必须走登录会话，
           不允许用 API Key 自己管自己（后端也会拒绝）。
           apiFetch 携带的是 sb_token，天然满足这一点。 */

        const TOKEN_MAX = 20;

        function tokenTime(iso) {
            if (!iso) return '从未使用';
            const d = new Date(iso);
            if (isNaN(d.getTime())) return '从未使用';
            const diff = Math.floor((Date.now() - d.getTime()) / 1000);
            if (diff < 60) return '刚刚';
            if (diff < 3600) return Math.floor(diff / 60) + ' 分钟前';
            if (diff < 86400) return Math.floor(diff / 3600) + ' 小时前';
            if (diff < 2592000) return Math.floor(diff / 86400) + ' 天前';
            return d.toLocaleDateString('zh-CN');
        }

        function tokenEscape(str) {
            return String(str == null ? '' : str)
                .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
        }

        async function loadTokens() {
            const box = document.getElementById('tokenList');
            if (!box) return;
            box.innerHTML = '<div style="font-size:0.8rem; color:var(--gh-fg-3); padding:0.5rem 0;">'
                + '<i class="fas fa-spinner fa-spin"></i> 载入中...</div>';
            try {
                const res = await apiFetch(API_URL + '/api/tokens');
                const data = await res.json().catch(() => ({}));
                if (!res.ok) {
                    box.innerHTML = '<div style="font-size:0.8rem; color:rgba(255,120,120,0.8); padding:0.5rem 0;">'
                        + '<i class="fas fa-triangle-exclamation"></i> ' + tokenEscape(data.error || '载入失败') + '</div>';
                    return;
                }
                const list = data.keys || [];
                const cnt = document.getElementById('tokenCount');
                if (cnt) cnt.textContent = list.length + ' / ' + TOKEN_MAX;
                const btn = document.getElementById('createTokenBtn');
                if (btn) btn.disabled = list.length >= TOKEN_MAX;

                if (!list.length) {
                    box.innerHTML = '<div style="font-size:0.8rem; color:var(--gh-fg-3); padding:0.5rem 0;">'
                        + '还没有 API 密钥。创建一个即可在 CLI 或脚本中长期调用，无需反复登录。</div>';
                    return;
                }
                box.innerHTML = list.map(k => `
                    <div class="token-item">
                        <div class="token-item-main">
                            <div class="token-item-name">
                                <i class="fas fa-key"></i>
                                ${tokenEscape(k.name || '未命名')}
                            </div>
                            <div class="token-item-meta">
                                <code>${tokenEscape(k.masked || '')}</code>
                                <span>·</span> 创建于 ${tokenTime(k.createdAt)}
                                <span>·</span> 最近使用 ${tokenTime(k.lastUsedAt)}
                            </div>
                        </div>
                        <button class="btn btn-danger btn-sm" onclick="revokeToken('${tokenEscape(k.id)}')">
                            <i class="fas fa-trash"></i> 吊销
                        </button>
                    </div>`).join('');
            } catch (e) {
                box.innerHTML = '<div style="font-size:0.8rem; color:rgba(255,120,120,0.8); padding:0.5rem 0;">'
                    + '<i class="fas fa-triangle-exclamation"></i> 网络错误</div>';
            }
        }

        function showCreateTokenModal() {
            const m = document.getElementById('tokenCreateModal');
            const inp = document.getElementById('tokenName');
            if (inp) inp.value = '';
            if (m) m.classList.add('active');
            setTimeout(() => inp && inp.focus(), 80);
        }
        function closeTokenCreateModal() {
            const m = document.getElementById('tokenCreateModal');
            if (m) m.classList.remove('active');
        }

        async function createToken() {
            const btn = document.getElementById('tokenCreateBtn');
            const nameEl = document.getElementById('tokenName');
            const name = nameEl ? nameEl.value.trim() : '';
            if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> 创建中...'; }
            try {
                const res = await apiFetch(API_URL + '/api/tokens', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ name })
                });
                const data = await res.json().catch(() => ({}));
                if (res.ok && data.key) {
                    closeTokenCreateModal();
                    showTokenPlain(data.key);
                    await loadTokens();
                } else {
                    showToast(data.error || '创建失败', 'error');
                }
            } catch (e) {
                showToast('网络错误', 'error');
            } finally {
                if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fas fa-plus"></i> 创建'; }
            }
        }

        function showTokenPlain(key) {
            const m = document.getElementById('tokenShowModal');
            const code = document.getElementById('tokenPlain');
            const echo = document.getElementById('tokenPlainEcho');
            if (code) code.textContent = key;
            if (echo) echo.textContent = key;
            if (m) m.classList.add('active');
        }
        function closeTokenShowModal() {
            const m = document.getElementById('tokenShowModal');
            if (m) m.classList.remove('active');
        }

        async function copyTokenPlain() {
            const code = document.getElementById('tokenPlain');
            const txt = code ? code.textContent : '';
            if (!txt) return;
            try {
                await navigator.clipboard.writeText(txt);
                showToast('已复制到剪贴板');
            } catch (e) {
                // 降级：老浏览器 / 非 HTTPS 环境
                try {
                    const ta = document.createElement('textarea');
                    ta.value = txt;
                    ta.style.position = 'fixed';
                    ta.style.opacity = '0';
                    document.body.appendChild(ta);
                    ta.select();
                    document.execCommand('copy');
                    document.body.removeChild(ta);
                    showToast('已复制到剪贴板');
                } catch (e2) {
                    showToast('复制失败，请手动选中', 'error');
                }
            }
        }

        async function revokeToken(id) {
            if (!confirm('吊销后使用该密钥的程序将立即失效，且无法恢复。确定吊销？')) return;
            try {
                const res = await apiFetch(API_URL + '/api/tokens/' + encodeURIComponent(id), { method: 'DELETE' });
                const data = await res.json().catch(() => ({}));
                if (res.ok) {
                    showToast('已吊销');
                    await loadTokens();
                } else {
                    showToast(data.error || '吊销失败', 'error');
                }
            } catch (e) {
                showToast('网络错误', 'error');
            }
        }

        function confirmDeleteAccount() {
            document.getElementById('deleteAccountDialog').classList.add('active');
        }
        function closeDeleteModal() {
            document.getElementById('deleteAccountDialog').classList.remove('active');
            document.getElementById('deleteMsg').className = 'msg';
        }
        async function deleteAccount() {
            const btn = document.getElementById('deleteConfirmBtn');
            btn.disabled = true;
            btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> 注销中...';
            try {
                const res = await apiFetch(API_URL + '/api/delete-account', {
                    method: 'POST',
                    headers: { 'Authorization': `Bearer ${token}` }
                });
                if (res.ok) {
                    localStorage.removeItem('sb_token');
                    localStorage.removeItem('sb_user');
                    location.href = '/login/';
                } else {
                    const data = await res.json().catch(() => ({}));
                    const el = document.getElementById('deleteMsg');
                    el.textContent = data.error || '注销失败';
                    el.className = 'msg error';
                    btn.disabled = false;
                    btn.innerHTML = '<i class="fas fa-user-slash"></i> 我确定，注销';
                }
            } catch {
                const el = document.getElementById('deleteMsg');
                el.textContent = '网络错误，请重试';
                el.className = 'msg error';
                btn.disabled = false;
                btn.innerHTML = '<i class="fas fa-user-slash"></i> 我确定，注销';
            }
        }

        function safeAvatarUrl(v) {
            if (!v) return '';
            try {
                const u = new URL(v, location.href);
                return (u.protocol === 'http:' || u.protocol === 'https:') ? u.href : '';
            } catch { return ''; }
        }

        function appendMeFrameOverlay(box) {
            const ov = document.createElement('img');
            ov.className = 'gh-me-frame';
            ov.id = 'meFrameOverlay';
            ov.alt = '';
            ov.setAttribute('aria-hidden', 'true');
            ov.hidden = true;
            box.appendChild(ov);
            const f = frameById(frameEquipped);
            box.style.setProperty('--frame-inner', f ? f.inner_ratio : 1);
            applyFrameOverlay(ov, f, true);
        }

        function renderMeAvatar(src, nick) {
            const box = document.getElementById('meAvatar');
            if (!box) return;
            const url = safeAvatarUrl(src);
            const fallback = (nick || '鹅').trim().charAt(0) || '鹅';
            box.innerHTML = '';
            if (url) {
                const img = document.createElement('img');
                img.src = url;
                img.alt = nick || '头像';
                img.className = 'gh-me-avatar-img';
                img.onerror = () => {
                    const span = document.createElement('span');
                    span.id = 'meAvatarFallback';
                    span.textContent = fallback;
                    box.replaceChildren(span);
                    appendMeFrameOverlay(box);
                };
                box.appendChild(img);
            } else {
                const span = document.createElement('span');
                span.id = 'meAvatarFallback';
                span.textContent = fallback;
                box.appendChild(span);
            }
            appendMeFrameOverlay(box);
        }

        function updateAvatarPreview() {
            const inp = document.getElementById('pfAvatar');
            const img = document.getElementById('pfAvatarPreview');
            const fb = document.getElementById('pfAvatarFallback');
            if (!inp || !img || !fb) return;
            const url = safeAvatarUrl(inp.value.trim());
            if (url) {
                img.src = url;
                img.style.display = 'block';
                fb.style.display = 'none';
            } else {
                img.removeAttribute('src');
                img.style.display = 'none';
                fb.style.display = 'flex';
            }
            if (currentShopSub === 'avatar') updateFrameAvatar();
            renderProfileFrames();
        }

        function applyProfile(data) {
            const nick = data.nickname || '未设置';
            const email = data.email || (user && user.email) || '';
            const set = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
            const val = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
            set('meNickname', nick);
            set('meBio', data.bio || '');
            set('account-email', email);
            val('pfEmail', email);
            val('pfNickname', data.nickname || '');
            val('pfAvatar', data.avatar_url || '');
            val('pfBio', data.bio || '');
            updateAvatarPreview();
            frameEquipped = data.frame_id || null;
            renderMeAvatar(data.avatar_url, nick);
            renderEquippedFrame();
        }

        async function refreshProfile() {
            try {
                const res = await apiFetch(API_URL + '/api/me', {
                    headers: { 'Authorization': `Bearer ${token}` }
                });
                if (!res.ok) return;
                const data = await res.json();
                applyProfile(data);
                if (user) {
                    user.raw_user_meta_data = user.raw_user_meta_data || {};
                    user.raw_user_meta_data.nickname = data.nickname || '';
                    localStorage.setItem('sb_user', JSON.stringify(user));
                }
            } catch (e) {   console.warn('[dashboard/app.js] 忽略非关键异常', typeof e !== 'undefined' ? (e && e.message) || e : ''); }
        }

        async function loadMeProfile() {
            try {
                const res = await apiFetch(API_URL + '/api/me', {
                    headers: { 'Authorization': `Bearer ${token}` }
                });
                if (res.ok) applyProfile(await res.json());
            } catch (e) {   console.warn('[dashboard/app.js] 忽略非关键异常', typeof e !== 'undefined' ? (e && e.message) || e : ''); }
        }

        async function saveMeProfile() {
            const nickname = (document.getElementById('pfNickname').value || '').trim();
            const avatar_url = (document.getElementById('pfAvatar').value || '').trim();
            const bio = (document.getElementById('pfBio').value || '').trim();
            if (nickname.length < 2 || nickname.length > 20) { showToast('昵称长度需为 2-20 个字符', 'error'); return; }
            if (avatar_url && !/^https?:\/\/\S+$/i.test(avatar_url)) { showToast('头像需为 http(s) 图片链接', 'error'); return; }
            const btn = document.getElementById('meSaveBtn');
            btn.disabled = true;
            try {
                const res = await apiFetch(API_URL + '/api/me', {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                    body: JSON.stringify({ nickname, avatar_url, bio })
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok) { showToast(data.error || '保存失败', 'error'); return; }
                applyProfile(data);
                if (user) {
                    user.raw_user_meta_data = user.raw_user_meta_data || {};
                    user.raw_user_meta_data.nickname = data.nickname || '';
                    localStorage.setItem('sb_user', JSON.stringify(user));
                }
                showToast('资料已保存');
            } catch { showToast('网络错误', 'error'); }
            finally { btn.disabled = false; }
        }

        (function bindAvatarPreview() {
            const a = document.getElementById('pfAvatar');
            if (a) a.addEventListener('input', updateAvatarPreview);
        })();

        async function coinApi(path, opts) {
            const res = await apiFetch(API_URL + path, opts || {});
            const data = await res.json().catch(() => ({}));
            return { ok: res.ok, status: res.status, data };
        }

        function coinNum(v) { return Number(v || 0) || 0; }

        async function loadCoinSummary() {
            const r = await coinApi('/api/coins');
            if (!r.ok) return;
            const d = r.data;
            const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
            set('meCoinBalance', coinNum(d.balance));
            set('meCoinStreak', coinNum(d.streak));
            set('shopBalance', coinNum(d.balance));
            set('deployCoinBalance', coinNum(d.balance));
            if (window.__deployCoinOptions) window.__deployCoinOptions.balance = coinNum(d.balance);
            document.querySelectorAll('[data-checkin-btn]').forEach(btn => {
                btn.disabled = !!d.checkedInToday;
                btn.textContent = d.checkedInToday ? '今日已签' : '签到';
            });
            // 商店「明细」与「签到」两个子视图共用同一份统计
            const statHtml = `<div class="gh-coin-stat"><b>${coinNum(d.balance)}</b><span>鹅币余额</span></div>`
                + `<div class="gh-coin-stat"><b>${coinNum(d.streak)}</b><span>连续签到（天）</span></div>`
                + `<div class="gh-coin-stat"><b>${d.checkedInToday ? '已签' : '未签'}</b><span>今日签到</span></div>`;
            document.querySelectorAll('.gh-coin-summary-shared').forEach(el => { el.innerHTML = statHtml; });
        }

        async function doCheckin() {
            document.querySelectorAll('[data-checkin-btn]').forEach(b => { b.disabled = true; });
            const r = await coinApi('/api/coins/checkin', { method: 'POST' });
            if (!r.ok) showToast(r.data.error || '签到失败', 'error');
            else if (r.data.already) showToast('今日已签到');
            else showToast(`签到成功，获得 ${r.data.awarded} 鹅币`);
            await loadCoinSummary();
            if (currentPage === 'shop' && currentShopSub === 'ledger') loadCoinLedger();
        }

        function shopPreview(quota, pricing, coins) {
            const room = Math.max(0, quota.capKb - quota.totalKb);
            const max = Math.max(0, Math.min(pricing.maxCoins, Math.ceil(room / pricing.kbPerCoin)));
            const eff = Math.max(0, Math.min(Number(coins) || 0, max));
            const totalKb = Math.min(quota.capKb, quota.totalKb + eff * pricing.kbPerCoin);
            return { eff, price: eff, gainKb: totalKb - quota.totalKb, totalKb, kbPerCoin: pricing.kbPerCoin };
        }

        function fmtKb(kb) {
            return kb >= 1024 ? (kb / 1024).toFixed(kb % 1024 ? 1 : 0) + 'MB' : kb + 'KB';
        }

        function deploySelectedType() {
            const el = document.querySelector('input[name="siteType"]:checked');
            return el ? el.value : 'html';
        }

        function deployBaseQuota() {
            const opt = window.__deployCoinOptions;
            if (!opt || !opt.quotas) return null;
            const base = deploySelectedType() === 'project' ? opt.quotas.project : opt.quotas.single;
            return base && Number.isFinite(Number(base.totalKb)) && Number.isFinite(Number(base.capKb)) ? base : null;
        }

        function deployCurrentQuota(baseQuota) {
            const ex = window.__deployExistingQuota;
            const project = deploySelectedType() === 'project';
            const exProject = ex && ex.type === 'project';
            return ex && exProject === project && ex.quota ? ex.quota : baseQuota;
        }

        function toggleDeployQuota() {
            const on = document.getElementById('deployBuyQuota');
            const fields = document.getElementById('deployQuotaFields');
            const input = document.getElementById('deployBuyCoins');
            const active = !!(on && on.checked);
            if (fields) fields.style.display = active ? 'block' : 'none';
            if (input) input.disabled = !active;
            renderDeployQuotaPreview();
        }

        function renderDeployQuotaPreview() {
            const box = document.getElementById('deployQuotaPreview');
            if (!box) return;
            const opt = window.__deployCoinOptions;
            const base = deployBaseQuota();
            if (!opt || !opt.pricing || !base) {
                box.textContent = '额度信息加载中…';
                return;
            }
            const current = deployCurrentQuota(base) || base;
            const on = document.getElementById('deployBuyQuota');
            const input = document.getElementById('deployBuyCoins');
            const active = !!(on && on.checked);
            const coins = active ? (Number(input && input.value) || 0) : 0;
            const p = shopPreview(base, opt.pricing, coins);
            const targetKb = Math.min(base.capKb, Math.max(current.totalKb, p.totalKb));
            const gainKb = Math.max(0, targetKb - current.totalKb);
            const price = Math.max(0, Math.ceil(gainKb / opt.pricing.kbPerCoin));
            if (input) input.max = Math.max(1, Math.min(opt.pricing.maxCoins, Math.ceil((base.capKb - current.totalKb) / opt.pricing.kbPerCoin)));
            if (!active) {
                box.innerHTML = `<div class="gh-create-quota-line"><span>当前额度</span><b>${fmtKb(current.totalKb)}</b></div>`
                    + `<div class="gh-create-quota-line"><span>额度上限</span><b>${fmtKb(base.capKb)}</b></div>`
                    + `<div class="gh-shop-muted">不花鹅币。内容最终由服务端按站点额度判定。</div>`;
                return;
            }
            box.innerHTML = `<div class="gh-create-quota-line"><span>每 1 鹅币</span><b>+${opt.pricing.kbPerCoin} KB</b></div>`
                + `<div class="gh-create-quota-line"><span>本次生效</span><b>${price} 鹅币 · +${gainKb} KB</b></div>`
                + `<div class="gh-create-quota-line"><span>花费</span><b>${price} 鹅币</b></div>`
                + `<div class="gh-create-quota-line"><span>站点总额度</span><b>${fmtKb(current.totalKb)} → ${fmtKb(targetKb)}</b></div>`
                + `<div class="gh-create-quota-line"><span>额度上限</span><b>${fmtKb(base.capKb)}</b></div>`;
        }

        async function loadDeployQuotaForSlug(slug) {
            window.__deployExistingQuota = null;
            if (!slug) { renderDeployQuotaPreview(); return; }
            try {
                const r = await coinApi('/api/coins/quota/' + encodeURIComponent(slug));
                if (r.ok) window.__deployExistingQuota = r.data;
            } catch (e) {  console.warn('[dashboard/app.js] 忽略非关键异常', typeof e !== 'undefined' ? (e && e.message) || e : ''); }
            renderDeployQuotaPreview();
        }

        async function loadDeployCoinOptions() {
            const r = await coinApi('/api/coins/create-options');
            if (!r.ok) {
                const box = document.getElementById('deployQuotaPreview');
                if (box) box.textContent = '鹅币额度信息载入失败';
                return;
            }
            window.__deployCoinOptions = r.data;
            const balance = document.getElementById('deployCoinBalance');
            if (balance) balance.textContent = coinNum(r.data.balance);
            renderDeployQuotaPreview();
        }

        function renderShopPreview() {
            const box = document.getElementById('shopPreview');
            if (!box) return;
            const q = window.__shopQuota;
            const btn = document.getElementById('shopBuyBtn');
            if (!q || !q.pricing) {
                box.innerHTML = '<div class="gh-shop-muted">先选择一个站点。</div>';
                if (btn) btn.disabled = true;
                return;
            }
            const coins = Number(document.getElementById('shopAddMb').value) || 0;
            const p = shopPreview(q.quota, q.pricing, coins);
            const cur = q.quota;
            // 后端把 site_quota 下架时，预览重算不能把「暂未上架」按钮又放开
            const shelfOff = btn && btn.dataset.shelfOff === '1';
            box.innerHTML = `
                <div class="gh-shop-line"><span>每 1 鹅币</span><b>+${p.kbPerCoin} KB</b></div>
                <div class="gh-shop-line"><span>本次生效</span><b>${p.eff} 鹅币 · +${p.gainKb} KB</b></div>
                <div class="gh-shop-line"><span>花费</span><b>${p.price} 鹅币</b></div>
                <div class="gh-shop-line"><span>站点总额度</span><b>${fmtKb(cur.totalKb)} → ${fmtKb(p.totalKb)}</b></div>
                <div class="gh-shop-line"><span>额度上限</span><b>${fmtKb(cur.capKb)}</b></div>`;
            if (btn) btn.disabled = !!shelfOff || p.eff < 1;
        }

        async function onShopSiteChange() {
            const sel = document.getElementById('shopSite');
            const tag = document.getElementById('shopQuotaTag');
            if (!sel) return;
            const slug = sel.value;
            if (!slug) {
                window.__shopQuota = null;
                if (tag) tag.textContent = '';
                renderShopPreview();
                return;
            }
            const r = await coinApi('/api/coins/quota/' + encodeURIComponent(slug));
            if (!r.ok) {
                window.__shopQuota = null;
                if (tag) tag.textContent = '额度读取失败';
                renderShopPreview();
                return;
            }
            window.__shopQuota = r.data;
            if (tag) {
                tag.textContent = `${r.data.type === 'project' ? '项目站' : '单文件站'} · 当前 ${fmtKb(r.data.quota.totalKb)} · 还能花 ${r.data.maxCoins} 币`;
            }
            const inp = document.getElementById('shopAddMb');
            if (inp) {
                inp.max = r.data.maxCoins;
                if (Number(inp.value) > r.data.maxCoins) inp.value = r.data.maxCoins;
                if (Number(inp.value) < 1) inp.value = 1;
            }
            renderShopPreview();
        }

        async function loadShopSites() {
            const sel = document.getElementById('shopSite');
            if (!sel) return;
            const r = await coinApi('/api/my-sites');
            const list = Array.isArray(r.data) ? r.data : (r.data.sites || []);
            sel.innerHTML = list.length
                ? list.map(x => `<option value="${escapeHtml(x.name)}">${escapeHtml(x.name)} (${escapeHtml(x.type)})</option>`).join('')
                : '<option value="">暂无站点</option>';
            if (!window.__shopBound) {
                sel.addEventListener('change', onShopSiteChange);
                const inp = document.getElementById('shopAddMb');
                if (inp) inp.addEventListener('input', renderShopPreview);
                window.__shopBound = true;
            }
        }

        function openSkuPanel() {
            onShopSiteChange();
        }

        // 分类已经由 tab 表达，不再渲染商品网格；仍读后端 SKU 表保留上下架开关。
        async function loadShop() {
            const r = await coinApi('/api/coins/skus');
            const skus = r.ok && Array.isArray(r.data && r.data.skus) ? r.data.skus : [];
            const quotaSku = skus.find(k => k.code === 'site_quota');
            const off = !!(quotaSku && quotaSku.enabled === false);
            const btn = document.getElementById('shopBuyBtn');
            if (btn) {
                btn.dataset.shelfOff = off ? '1' : '';
                btn.disabled = off;
                btn.textContent = off ? '暂未上架' : '确认购买';
            }
            await loadShopSites();
            if (window.__shopPreSite) {
                const sel = document.getElementById('shopSite');
                if (sel) sel.value = window.__shopPreSite;
                window.__shopPreSite = null;
            }
            onShopSiteChange();
        }

        function goShopForSite(slug) {
            window.__shopPreSite = slug;
            navigateTo('shop', 'quota');
        }

        async function doPurchase() {
            const q = window.__shopQuota;
            if (!q) { showToast('请先选择站点', 'error'); return; }
            const add = Number(document.getElementById('shopAddMb').value) || 0;
            const btn = document.getElementById('shopBuyBtn');
            if (btn) btn.disabled = true;
            const r = await coinApi('/api/coins/purchase', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ sku: 'site_quota', site: q.site, coins: add })
            });
            if (!r.ok) {
                const msg = r.data.error === '鹅币不足'
                    ? `还差 ${r.data.need} 鹅币，去签到`
                    : (r.data.error || '购买失败');
                showToast(msg, 'error');
            } else {
                showToast(`购买成功，花费 ${r.data.spent} 鹅币`);
            }
            await loadCoinSummary();
            await onShopSiteChange();   // 内部按上架状态与预览重算按钮可用性
        }

        async function loadCoinLedger() {
            const box = document.getElementById('coinLedger');
            if (!box) return;
            const r = await coinApi('/api/coins');
            if (!r.ok) {
                box.innerHTML = '<div class="gh-shop-muted">流水载入失败</div>';
                return;
            }
            const rows = r.data.ledger || [];
            if (!rows.length) {
                box.innerHTML = '<div class="gh-shop-muted">还没有鹅币记录，去「我的」签到吧。</div>';
                return;
            }
            const label = { checkin: '每日签到', purchase: '购买扩容', admin_adjust: '管理员调账' };
            box.innerHTML = rows.map(x => `
                <div class="gh-ledger-row">
                    <div>
                        <div class="gh-ledger-title">${escapeHtml(label[x.reason] || x.reason)}${x.site_name ? ' · ' + escapeHtml(x.site_name) : ''}</div>
                        <div class="gh-ledger-time">${escapeHtml(String(x.created_at || '').slice(0, 19).replace('T', ' '))}</div>
                    </div>
                    <div class="gh-ledger-delta${x.delta < 0 ? ' minus' : ''}">${x.delta > 0 ? '+' : ''}${x.delta}</div>
                </div>`).join('');
        }

        const fileInput = document.getElementById('fileInput');
        const mdFileInput = document.getElementById('mdFileInput');
        const projInput = document.getElementById('projInput');
        const projDropZone = document.getElementById('projDropZone');
        window.projFiles = [];

        /* 同一帧内的 change 与 input 只处理一次 */
        function bindFileInput(input, handler) {
            let queued = false;
            const run = () => {
                if (queued) return;
                queued = true;
                requestAnimationFrame(() => {
                    queued = false;
                    const f = input.files && input.files[0];
                    if (!f) return;
                    try { handler(f); } finally { input.value = ''; }
                });
            };
            input.addEventListener('change', run);
            input.addEventListener('input', run);
        }

        function setFileStatus(id, msg, isError) {
            const el = document.getElementById(id);
            if (!el) return;
            el.textContent = msg || '';
            el.classList.toggle('error', !!isError);
        }

        function looksLikeText(file) {
            const t = (file.type || '').toLowerCase();
            if (!t || t.startsWith('text/')) return true;
            return ['application/json', 'application/javascript', 'application/xml', 'application/xhtml+xml', 'application/octet-stream'].some(x => t.startsWith(x));
        }

        function looksLikeZip(file) {
            if (/\.zip$/i.test(file.name)) return true;
            const t = (file.type || '').toLowerCase();
            return !t || t === 'application/octet-stream' || /zip/.test(t);
        }

        function handleFile(file, target) {
            if (!file) return;
            const isMd = target === 'md';
            const nameEl = isMd ? 'mdFileName' : 'htmlFileName';
            const errName = isMd ? '请上传 Markdown 文件' : '请上传 HTML 文件';
            const extOk = isMd ? /\.(md|markdown)$/i.test(file.name) : /\.(html?|htm)$/i.test(file.name);
            if (!extOk && !looksLikeText(file)) {
                setFileStatus(nameEl, errName, true);
                showToast(errName, 'error');
                return;
            }
            if (file.size > 500 * 1024) {
                setFileStatus(nameEl, '文件较大，最终大小由服务端按站点额度判定', false);
            }
            const reader = new FileReader();
            reader.onload = (e) => {
                const content = e.target.result;
                if (typeof content === 'string' && content.indexOf('\u0000') >= 0) {
                    setFileStatus(nameEl, '文件内容不是文本，请重新选择', true);
                    showToast('文件内容不是文本', 'error');
                    return;
                }
                document.getElementById(isMd ? 'deploy-md' : 'deploy-html').value = content;
                setFileStatus(nameEl, '已选择：' + file.name);
                showToast('已载入: ' + file.name);
            };
            reader.onerror = () => {
                setFileStatus(nameEl, '读取失败，请重新选择文件', true);
                showToast('读取文件失败', 'error');
            };
            reader.onabort = reader.onerror;
            reader.readAsText(file);
        }

        function setProjFiles(fileList) {
            window.projFiles = Array.from(fileList || []).filter(f => f.size > 0);
            const label = document.getElementById('projFileName');
            if (!label) return;
            const list = window.projFiles;
            if (!list.length) {
                label.textContent = '';
                label.classList.remove('error');
                projDropZone.classList.remove('has-file');
                return;
            }
            if (!looksLikeZip(list[0])) {
                window.projFiles = [];
                label.textContent = '请选择 .zip 压缩包';
                label.classList.add('error');
                projDropZone.classList.remove('has-file');
                showToast('请选择 .zip 压缩包', 'error');
                return;
            }
            const names = list.map(f => f.webkitRelativePath || f.name);
            label.textContent = names.length > 3 ? names.slice(0, 3).join(', ') + ' 等 ' + names.length + ' 个文件' : names.join(', ');
            label.classList.remove('error');
            projDropZone.classList.add('has-file');
        }

        bindFileInput(fileInput, f => handleFile(f, 'html'));
        bindFileInput(mdFileInput, f => handleFile(f, 'md'));
        bindFileInput(projInput, f => setProjFiles([f]));

        projDropZone.addEventListener('dragover', (e) => {
            e.preventDefault();
            projDropZone.classList.add('dragover');
        });
        projDropZone.addEventListener('dragleave', () => {
            projDropZone.classList.remove('dragover');
        });
        projDropZone.addEventListener('drop', (e) => {
            e.preventDefault();
            projDropZone.classList.remove('dragover');
            const files = e.dataTransfer && e.dataTransfer.files;
            if (files && files.length) {
                setProjFiles(files);
            } else {
                showToast('拖入的文件无法读取', 'error');
            }
        });

        function blobToBase64(blob) {
            return new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(String(reader.result).split(',')[1]);
                reader.onerror = reject;
                reader.readAsDataURL(blob);
            });
        }

        document.addEventListener('dragover', (e) => {
            const t = e.target.closest ? e.target.closest('.drop-target') : null;
            if (t && t.offsetParent !== null) {
                e.preventDefault();
                t.classList.add('dragover');
            }
        });
        document.addEventListener('dragleave', (e) => {
            const t = e.target.closest ? e.target.closest('.drop-target') : null;
            if (t && !t.contains(e.relatedTarget)) t.classList.remove('dragover');
        });
        document.addEventListener('drop', (e) => {
            const t = e.target.closest ? e.target.closest('.drop-target') : null;
            if (!t) return;
            e.preventDefault();
            t.classList.remove('dragover');
            const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
            if (!file) { showToast('无法读取拖入的文件', 'error'); return; }
            if (t.querySelector('#deploy-html')) handleFile(file, 'html');
            else if (t.querySelector('#deploy-md')) handleFile(file, 'md');
            else if (t.querySelector('#editHtml')) handleEditFile(file, 'html');
            else if (t.querySelector('#editMd')) handleEditFile(file, 'md');
        });

        const editFileInput = document.getElementById('editFileInput');
        const editMdFileInput = document.getElementById('editMdFileInput');

        function handleEditFile(file, target) {
            if (!file) return;
            const isMd = target === 'md';
            const nameEl = isMd ? 'editMdFileName' : 'editHtmlFileName';
            const errName = isMd ? '请上传 Markdown 文件' : '请上传 HTML 文件';
            const extOk = isMd ? /\.(md|markdown)$/i.test(file.name) : /\.(html?|htm)$/i.test(file.name);
            if (!extOk && !looksLikeText(file)) {
                setFileStatus(nameEl, errName, true);
                showToast(errName, 'error');
                return;
            }
            if (file.size > 500 * 1024) {
                setFileStatus(nameEl, '文件较大，最终大小由服务端按站点额度判定', false);
            }
            const reader = new FileReader();
            reader.onload = (e) => {
                const content = e.target.result;
                if (typeof content === 'string' && content.indexOf('\u0000') >= 0) {
                    setFileStatus(nameEl, '文件内容不是文本，请重新选择', true);
                    showToast('文件内容不是文本', 'error');
                    return;
                }
                document.getElementById(isMd ? 'editMd' : 'editHtml').value = content;
                setFileStatus(nameEl, '已选择：' + file.name);
                showToast('已载入: ' + file.name);
            };
            reader.onerror = () => {
                setFileStatus(nameEl, '读取失败，请重新选择文件', true);
                showToast('读取文件失败', 'error');
            };
            reader.onabort = reader.onerror;
            reader.readAsText(file);
        }

        bindFileInput(editFileInput, f => handleEditFile(f, 'html'));
        bindFileInput(editMdFileInput, f => handleEditFile(f, 'md'));

        function selectSiteType(type) {
            document.querySelectorAll('.type-option').forEach(el => el.classList.remove('selected'));
            const radio = document.querySelector(`.type-option input[value="${type}"]`);
            radio.checked = true;
            radio.closest('.type-option').classList.add('selected');
            // 紧跟选中态切换：后面的输入区/额度预览若抛异常，不影响滑块动画
            positionTypePill(true);

            const htmlGroup = document.getElementById('html-input-group');
            const mdGroup = document.getElementById('md-input-group');
            const projGroup = document.getElementById('project-input-group');

            htmlGroup.style.display = 'none';
            mdGroup.style.display = 'none';
            projGroup.style.display = 'none';
            htmlGroup.classList.remove('input-group-pop');
            mdGroup.classList.remove('input-group-pop');
            projGroup.classList.remove('input-group-pop');

            let show = htmlGroup;
            if (type === 'md') show = mdGroup;
            else if (type === 'project') show = projGroup;
            show.style.display = 'block';
            void show.offsetWidth;
            show.classList.add('input-group-pop');

            const step3 = document.getElementById('ds-3');
            if (step3 && typeof deployStep !== 'undefined' && deployStep === 3) step3.classList.add('active');
            renderDeployQuotaPreview();
        }

        let deployStep = 1;

        function goDeployStep(next) {
            if (next < 1 || next > 3) return;

            if (next > deployStep && deployStep === 1) {
                const slug = document.getElementById('deploy-slug').value.trim();
                if (!slug) { showToast('请输入网站名称', 'error'); return; }
                if (!/^[\u4e00-\u9fa5a-zA-Z0-9_\-.~]{1,64}$/.test(slug)) { showToast('名称格式不正确', 'error'); return; }
                loadDeployQuotaForSlug(slug);
            }

            const cur = document.getElementById('deploy-panel-' + deployStep);
            const nxt = document.getElementById('deploy-panel-' + next);
            if (!cur || !nxt) return;

            if (cur !== nxt) {
                cur.classList.add('leaving');
                setTimeout(() => { cur.classList.remove('active', 'leaving'); }, 260);
                nxt.classList.add('active');
            }
            deployStep = next;
            updateDeployNav();
            requestAnimationFrame(function () { positionTypePill(false); });

            if (next === 3) {
                setTimeout(() => {
                    try {
                    } catch (e) { console.warn('[dashboard/app.js] 忽略非关键异常', typeof e !== 'undefined' ? (e && e.message) || e : ''); }
                }, 300);
            }
        }

        function updateDeployNav() {
            const prev = document.getElementById('deployPrevBtn');
            const actionBtn = document.getElementById('deployBtn');
            if (prev) prev.style.visibility = deployStep === 1 ? 'hidden' : 'visible';
            if (actionBtn) {
                if (deployStep === 3) {
                    actionBtn.innerHTML = '<i class="fas fa-rocket"></i> 部署网站';
                    actionBtn.setAttribute('onclick', 'createSite()');
                } else {
                    actionBtn.innerHTML = '下一步 <i class="fas fa-arrow-right"></i>';
                    actionBtn.setAttribute('onclick', 'goDeployStep(deployStep + 1)');
                }
            }
            for (let i = 1; i <= 3; i++) {
                const s = document.getElementById('ds-' + i);
                if (s) s.classList.toggle('active', i <= deployStep);
            }
        }
        updateDeployNav();

        async function submitToMacos(slug) {
            try {
                const name = document.getElementById('macosName') ? document.getElementById('macosName').value.trim() : '';
                const icon = document.getElementById('macosIcon') ? document.getElementById('macosIcon').value.trim() : '';
                const desc = document.getElementById('macosDesc') ? document.getElementById('macosDesc').value.trim() : '';
                const category = document.getElementById('macosCategory') ? document.getElementById('macosCategory').value : '';
                if (!name) { showToast('请填写 macOS 软件名称', 'error'); return; }
                if (!icon) { showToast('请填写 macOS 图标 URL', 'error'); return; }
                if (!/^https?:\/\//.test(icon)) { showToast('图标 URL 必须以 http:// 或 https:// 开头', 'error'); return; }
                if (!desc) { showToast('请填写 macOS 一句话描述', 'error'); return; }
                const res = await apiFetch(API_URL + '/api/macos/submit', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ slug, name, icon_url: icon, description: desc, category })
                });
                const data = await res.json();
                if (res.ok && (data.ok || data.already_submitted)) {
                    showToast(data.already_submitted ? '该网站已提交过 macOS 审核' : '已提交 macOS 审核');
                } else {
                    showToast(data.error || 'macOS 提交失败', 'error');
                }
            } catch (e) {
                showToast('macOS 提交失败（可在详情页重试）', 'error');
            }
        }

        async function createSite() {
            const slug = document.getElementById('deploy-slug').value.trim();
            const siteType = document.querySelector('input[name="siteType"]:checked').value;
            const btn = document.getElementById('deployBtn');
            const buyEnabled = document.getElementById('deployBuyQuota');
            const buyInput = document.getElementById('deployBuyCoins');
            let buyCoins = buyEnabled && buyEnabled.checked ? Number(buyInput && buyInput.value) : 0;
            let html, md, zipB64;

            if (buyCoins && (!Number.isInteger(buyCoins) || buyCoins < 1)) {
                showToast('扩容鹅币数须为正整数', 'error'); return;
            }

            if (siteType === 'md') {
                md = document.getElementById('deploy-md').value;
                if (!md) { showToast('请输入 Markdown 内容', 'error'); return; }
            } else if (siteType === 'project') {
                if (!window.projFiles || !window.projFiles.length) { showToast('请选择要上传的文件', 'error'); return; }
            } else {
                html = document.getElementById('deploy-html').value;
                if (!html) { showToast('请输入 HTML 代码', 'error'); return; }
            }

            if (!slug) { showToast('请输入网站名称', 'error'); return; }
            if (!/^[\u4e00-\u9fa5a-zA-Z0-9_\-.~]{1,64}$/.test(slug)) {
                showToast('名称格式不正确', 'error'); return;
            }

            if (siteType === 'project') {
                const f = window.projFiles[0];
                if (!f || !looksLikeZip(f)) { showToast('请选择 .zip 压缩包', 'error'); return; }
                try {
                    zipB64 = await blobToBase64(f);
                } catch (err) {
                    showToast('读取 zip 失败: ' + (err.message || '未知错误'), 'error'); return;
                }
            }

            try {
                const qres = await apiFetch(API_URL + '/api/coins/quota/' + encodeURIComponent(slug));
                if (qres.ok) {
                    const ok = await showConfirm('覆盖站点', `站点「${slug}」已存在，提交将覆盖原内容。继续吗？`);
                    if (!ok) return;
                }
            } catch (e) {  console.warn('[dashboard/app.js] 忽略非关键异常', typeof e !== 'undefined' ? (e && e.message) || e : ''); }

            btn.disabled = true;
            btn.innerHTML = '<span class="infinity-btn"></span> 部署中...';

            if (!document.getElementById('infinityBtnStyle')) {
                const style = document.createElement('style');
                style.id = 'infinityBtnStyle';
                style.textContent = `
                    .infinity-btn {
                        display: inline-block;
                        width: 16px;
                        height: 16px;
                        background: url("data:image/svg+xml,%3Csvg viewBox='0 0 200 100' xmlns='http://www.w3.org/2000/svg'%3E%3Cpath d='M 50,50 C 50,20 80,20 100,50 C 120,80 150,80 150,50 C 150,20 120,20 100,50 C 80,80 50,80 50,50 Z' fill='none' stroke='%23001a0d' stroke-width='8' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E") center/contain no-repeat;
                        animation: infinity-btn-draw 1s ease-in-out infinite;
                    }
                    @keyframes infinity-btn-draw {
                        0% { opacity: 1; }
                        50% { opacity: 0.5; }
                        100% { opacity: 1; }
                    }
                `;
                document.head.appendChild(style);
            }

            try {
                const body = { slug, buyCoins };
                if (siteType === 'md') {
                    body.md = md;
                } else if (siteType === 'project') {
                    body.type = 'project';
                    body.zip = zipB64;
                } else {
                    body.html = html;
                }
                const res = await apiFetch(API_URL + '/api/create', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                    body: JSON.stringify(body)
                });
                let data;
                try { data = await res.json(); } catch { data = {}; }
                if (res.ok && data.success) {
                    document.getElementById('deploy-slug').value = '';
                    if (siteType === 'md') {
                        document.getElementById('deploy-md').value = '';
                        setFileStatus('mdFileName', '');
                    } else if (siteType === 'project') {
                        window.projFiles = [];
                        projFileName.textContent = '';
                        projDropZone.classList.remove('has-file');
                        projInput.value = '';
                    } else {
                        document.getElementById('deploy-html').value = '';
                        setFileStatus('htmlFileName', '');
                    }
                    showToast(data.purchase && data.purchase.spent
                        ? `部署成功，花费 ${data.purchase.spent} 鹅币`
                        : '部署成功!');
                    if (buyEnabled) buyEnabled.checked = false;
                    if (buyInput) buyInput.value = '1';
                    window.__deployExistingQuota = null;
                    toggleDeployQuota();
                    loadDeployCoinOptions();
                    loadCoinSummary();
                    if (document.getElementById('macosSubmit') && document.getElementById('macosSubmit').checked) {
                        submitToMacos(slug);
                    }
                    navigateTo('sites');
                } else {
                    showToast(data.error || '部署失败', 'error');
                }
            } catch (e) {
                showToast(e.message === '请求超时' ? '请求超时，请重试' : '网络错误', 'error');
            } finally {
                btn.disabled = false;
                btn.innerHTML = '<i class="fas fa-rocket"></i> 部署网站';
            }
        }
        /* ===== 会话续期与鉴权请求 =====
           原本这里内联了一份 refreshSession / apiFetch，存在并发刷新踩踏：
           Supabase 的 refresh_token 是一次性的（Rotation），并发刷新会让后来的
           请求拿到 invalid_grant，旧代码随即删掉 sb_refresh_token，导致反复掉线。
           现已统一收敛到 /auth-session.js（GHAuth），具备：
             · 页面内 single-flight（并发合流，只发一次 refresh）
             · 跨标签页锁 + BroadcastChannel（多标签页排队，不互相作废）
             · 失败分类（网络/限流可重试，仅确认失效才登出）
           下面保留同名函数指向 GHAuth，确保既有的 refreshSession / apiFetch 调用无损。 */
        // 用函数声明而非 const 赋值：函数声明会提升，避免顶层代码出现 TDZ 报错
        function refreshSession(force) { return GHAuth.refreshSession(force); }
        function apiFetch(url, options) { return GHAuth.apiFetch(url, options); }
        function jwtExpiry(token) { return GHAuth.jwtExpiry(token); }


        function escapeHtml(str) {
            if (!str) return '';
            return String(str)
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/'/g, '&#x27;');
        }
        // JS 字符串 + HTML 属性双重转义：用于 onclick="fn('...')" 这类内联合法参数
        function jsStr(str) {
            return String(str == null ? '' : str)
                .replace(/\\/g, '\\\\')
                .replace(/\r/g, '')
                .replace(/\n/g, '\\n')
                .replace(/'/g, "\\'");
        }
        function attrJs(str) {
            return escapeHtml(jsStr(str));
        }

        async function loadSites() {
            window.allSites = [];
            const list = document.getElementById('siteList');
            list.innerHTML = '<svg class="infinity-svg" viewBox="0 0 200 100" xmlns="http://www.w3.org/2000/svg"><path class="infinity-path" d="M 50,50 C 50,20 80,20 100,50 C 120,80 150,80 150,50 C 150,20 120,20 100,50 C 80,80 50,80 50,50 Z" /></svg>';

            try {
                const res = await apiFetch(API_URL + '/api/my-sites', { headers: { 'Authorization': `Bearer ${token}` } });
                let sites;
                try { sites = await res.json(); } catch { sites = []; }

                sites.sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at));

                document.getElementById('stat-sites').textContent = sites.length;
                document.getElementById('stat-visits').textContent = sites.reduce((sum, s) => sum + (Number(s.visit_count) || 0), 0).toLocaleString();
                if (sites.length > 0) {
                    const latest = new Date(sites[0].updated_at);
                    document.getElementById('stat-latest').textContent = formatTime(latest);
                } else {
                    document.getElementById('stat-latest').textContent = '-';
                }

                if (sites.length === 0) {
                    list.innerHTML = '<div class="empty"><i class="fas fa-globe"></i><p>还没有网站,创建一个吧!</p></div>';
                    return;
                }

                list.innerHTML = `<div class="card"><div class="site-list">` +
                    sites.map((site, i) => {
                        const siteType = site.type === 'md' ? 'md' : (site.type === 'project' ? 'project' : 'html');
                        const visitUrl = siteType === 'md'
                            ? `${API_URL}/md/${encodeURIComponent(site.name)}`
                            : siteType === 'project'
                            ? `${API_URL}/p/${encodeURIComponent(site.name)}`
                            : `${API_URL}/s/${encodeURIComponent(site.name)}`;
                        return `
                        <div class="site-item splash-action" data-slug="${escapeHtml(site.name)}" onclick="showSiteDetail('${attrJs(site.name)}')" style="animation-delay: ${(window.__splashDone ? 0 : 2.5) + i * 0.08}s">
                            <div class="site-info">
                                <div class="site-name">${escapeHtml(site.name)}</div>
                                <div class="site-meta">
                                    <span class="type-tag ${siteType}">${siteType.toUpperCase()}</span>
                                    <span><i class="fas fa-eye"></i> ${site.visit_count || 0}</span>
                                    <span><i class="fas fa-calendar"></i> ${formatDate(site.created_at)}</span>
                                    <span><i class="fas fa-clock"></i> ${formatTime(new Date(site.updated_at))}</span>
                                </div>
                            </div>
                        </div>
                    `}).join('') + '</div></div>';

                window.allSites = sites || [];
            } catch (e) {
                window.allSites = [];
                list.innerHTML = '<div class="empty"><i class="fas fa-exclamation-triangle"></i><p>加载失败</p></div>';
            }
        }

        async function showSiteDetail(slug) {
            history.pushState({ page: 'detail', slug }, '', `/dashboard/mysite/${encodeURIComponent(slug)}`);
            document.querySelectorAll('.page').forEach(pp => pp.classList.remove('active'));
            document.getElementById('page-detail').classList.add('active');
            window.scrollTo(0, 0);
            updateTabbar('detail');
            document.getElementById('detailPageTitle').textContent = slug;
            document.getElementById('pageDetailBody').innerHTML = '<div class="loading"><svg class="infinity-svg" viewBox="0 0 200 100" xmlns="http://www.w3.org/2000/svg"><path class="infinity-path" d="M 50,50 C 50,20 80,20 100,50 C 120,80 150,80 150,50 C 150,20 120,20 100,50 C 80,80 50,80 50,50 Z" /></svg></div>';

            const token = localStorage.getItem('sb_token');
            if (!token) { showToast('请先登录', 'error'); return; }
            try {
                const res = await apiFetch(API_URL + '/api/site-files/' + encodeURIComponent(slug), {
                    headers: { 'Authorization': `Bearer ${token}` }
                });
                const data = await res.json();
                if (!res.ok) { showToast(data.error || '获取详情失败', 'error'); return; }

                const s = data.site;
                const siteType = s.type === 'md' ? 'md' : (s.type === 'project' ? 'project' : 'html');
                const visitUrl = siteType === 'md'
                    ? `${API_URL}/md/${encodeURIComponent(s.name)}`
                    : siteType === 'project'
                    ? `${API_URL}/p/${encodeURIComponent(s.name)}`
                    : `${API_URL}/s/${encodeURIComponent(s.name)}`;

                const fmtSize = (n) => n == null || n === 0
                    ? ''
                    : (n < 1024 ? n + ' B' : (n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(2) + ' MB'));

                const fileIcon = (name) => {
                    const ext = name.split('.').pop().toLowerCase();
                    if (ext === 'md' || ext === 'markdown') return 'fa-file-lines';
                    if (ext === 'svg') return 'fa-file-image';
                    if (['html', 'htm', 'css', 'js', 'mjs', 'cjs', 'json', 'ts', 'jsx', 'tsx', 'vue', 'xml'].includes(ext)) return 'fa-file-code';
                    return 'fa-file';
                };

                document.getElementById('pageDetailBody').innerHTML = `
                    <div class="detail-head">
                        <div class="detail-name">${escapeHtml(s.name)} <span class="type-tag ${siteType}">${siteType.toUpperCase()}</span></div>
                        <div class="detail-actions">
                            <a href="${visitUrl}" target="_blank" class="btn btn-primary"><i class="fas fa-external-link-alt"></i> 访问</a>
                            ${siteType !== 'project' ? `<button class="btn" onclick="editSite('${attrJs(s.name)}','${s.type}');return false;"><i class="fas fa-edit"></i> 编辑</button>` : ''}
                            <button class="btn" onclick="goShopForSite('${attrJs(s.name)}');return false;"><i class="fas fa-hard-drive"></i> 扩容</button>
                            <button class="btn btn-danger" onclick="confirmDelete('${attrJs(s.name)}');return false;"><i class="fas fa-trash"></i> 删除</button>
                        </div>
                    </div>
                    <div class="detail-meta">
                        <span><i class="fas fa-eye"></i> 访问量：${s.visit_count || 0}</span>
                        <span><i class="fas fa-calendar"></i> 创建：${formatDate(s.created_at)}</span>
                        <span><i class="fas fa-clock"></i> 更新：${formatTime(new Date(s.updated_at))}</span>
                        <span><i class="fas fa-database"></i> 额度：${data.quota ? fmtKb(data.quota.totalKb) + ' / 上限 ' + fmtKb(data.quota.capKb) : '默认'}</span>
                        <span id="macosStatusCell" style="display:none;"><i class="fab fa-apple"></i> macOS 审核：<span id="macosStatusText">查询中...</span></span>
                    </div>
                    <div class="detail-files-title">文件列表（${data.files.length}）</div>
                    <div class="detail-files">
                        ${data.files.map(f => `<div class="detail-file${siteType === 'project' ? ' proj-file-row' : ''}" data-path="${escapeHtml(f.name)}">
                            <i class="fas ${fileIcon(f.name)}"></i>
                            <span>${escapeHtml(f.name)}</span>
                            <span class="file-size">${fmtSize(f.size)}</span>
                            ${siteType === 'project' ? `<span class="drag-hint"><i class="fas fa-upload"></i> 拖放替换</span>
                            <span class="file-actions">
                                <button onclick="editProjectFile('${attrJs(s.name)}','${attrJs(f.name)}')"><i class="fas fa-edit"></i> 编辑</button>
                                <button onclick="deleteProjectFile('${attrJs(s.name)}','${attrJs(f.name)}')" class="del"><i class="fas fa-trash"></i> 删除</button>
                            </span>` : ''}
                        </div>`).join('')}
                    </div>`;
                loadMacosStatus(s.name);
            } catch (e) {
                document.getElementById('pageDetailBody').innerHTML = '<div class="empty"><i class="fas fa-exclamation-triangle"></i><p>加载失败</p></div>';
                showToast('网络错误', 'error');
            }
        }

        async function loadMacosStatus(slug) {
            const cell = document.getElementById('macosStatusCell');
            if (!cell) return;
            try {
                const res = await apiFetch(API_URL + '/api/macos/status?slug=' + encodeURIComponent(slug));
                const data = await res.json();
                if (!res.ok) return;
                if (!data.submitted) return;
                cell.style.display = '';
                const txt = document.getElementById('macosStatusText');
                if (data.status === 'approved') {
                    txt.innerHTML = '<span style="color:#02ff8e;">已上架</span>';
                } else if (data.status === 'rejected') {
                    txt.innerHTML = '<span style="color:#ff5252;">已拒绝' + (data.remark ? '：' + escapeHtml(data.remark) : '') + '</span>';
                } else {
                    txt.innerHTML = '<span style="color:#f9a825;">待审核</span>';
                }
            } catch (e) { console.warn('[dashboard/app.js] 静默', e && e.message ? e.message : ''); }
        }

        (function initProjFileDrag() {
            let curSlug = null;
            let overRow = null;

            document.addEventListener('dragover', (e) => {
                const row = e.target.closest ? e.target.closest('.proj-file-row') : null;
                const inDetail = !!document.querySelector('.detail-files');
                if (!row || !inDetail) {
                    if (overRow) { overRow.classList.remove('drag-over'); overRow = null; }
                    return;
                }
                e.preventDefault();
                if (overRow && overRow !== row) overRow.classList.remove('drag-over');
                row.classList.add('drag-over');
                overRow = row;
            });

            document.addEventListener('dragleave', (e) => {
                if (overRow && !overRow.contains(e.relatedTarget)) {
                    overRow.classList.remove('drag-over');
                    overRow = null;
                }
            });

            document.addEventListener('drop', (e) => {
                const row = e.target.closest ? e.target.closest('.proj-file-row') : null;
                if (overRow) { overRow.classList.remove('drag-over'); overRow = null; }
                if (!row) return;
                e.preventDefault();
                const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
                if (!file) { showToast('无法读取拖入的文件', 'error'); return; }
                // zip 走部署页整体重传；普通文件拖到行上 = 替换该文件
                if (/^\.zip$/i.test(file.name)) { showToast('zip 请到部署页重新上传', 'error'); return; }
                const path = row.getAttribute('data-path');
                const slugEl = document.querySelector('#page-detail .detail-name');
                const m = location.pathname.match(/\/dashboard\/mysite\/(.+)/);
                if (!m) { showToast('无法识别站点', 'error'); return; }
                curSlug = decodeURIComponent(m[1]);
                if (!path) { showToast('无法识别目标文件', 'error'); return; }
                replaceProjectFileByDrag(curSlug, path, file);
            });
        })();

        async function replaceProjectFileByDrag(slug, path, file) {
            const reader = new FileReader();
            reader.onload = async () => {
                const content = String(reader.result).split(',')[1];
                if (!content) { showToast('读取文件失败', 'error'); return; }
                const bytes = Math.ceil((content.length * 3) / 4);
                if (bytes > 200 * 1024) { showToast('文件较大，将由服务端按站点额度判定'); }
                const token = localStorage.getItem('sb_token');
                if (!token) { showToast('请先登录', 'error'); return; }
                try {
                    showToast('正在替换 ' + path + '...');
                    const res = await apiFetch(API_URL + '/api/proj-file/' + encodeURIComponent(slug) + '/' + path.split('/').map(encodeURIComponent).join('/'), {
                        method: 'PUT',
                        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                        body: JSON.stringify({ content })
                    });
                    const data = await res.json();
                    if (!res.ok) { showToast(data.error || '替换失败', 'error'); return; }
                    showToast('已替换 ' + path);
                    showSiteDetail(slug);
                } catch (e) {
                    showToast('网络错误', 'error');
                }
            };
            reader.onerror = () => showToast('读取文件失败', 'error');
            reader.readAsDataURL(file);
        }

        async function editProjectFile(slug, filePath) {
            const token = localStorage.getItem('sb_token');
            if (!token) { showToast('请先登录', 'error'); return; }
            const modal = document.getElementById('projFileModal');
            document.getElementById('projFileSlug').value = slug;
            document.getElementById('projFilePath').value = filePath;
            document.getElementById('projFileTitle').textContent = filePath;
            document.getElementById('projFileContent').value = '加载中...';
            document.getElementById('projFileSaveBtn').disabled = true;
            modal.classList.add('active');
            try {
                const res = await apiFetch(API_URL + '/api/proj-file/' + encodeURIComponent(slug) + '/' + filePath.split('/').map(encodeURIComponent).join('/'), {
                    headers: { 'Authorization': `Bearer ${token}` }
                });
                const data = await res.json();
                if (!res.ok) { closeProjFileModal(); showToast(data.error || '读取文件失败', 'error'); return; }
                document.getElementById('projFileContent').value = data.content;
                document.getElementById('projFileSaveBtn').disabled = false;
                const ta = document.getElementById('projFileContent');
                ta.focus();
            } catch (e) {
                closeProjFileModal();
                showToast('网络错误', 'error');
            }
        }

        function closeProjFileModal() {
            document.getElementById('projFileModal').classList.remove('active');
        }

        async function saveProjFile() {
            const slug = document.getElementById('projFileSlug').value;
            const filePath = document.getElementById('projFilePath').value;
            const content = document.getElementById('projFileContent').value;
            const token = localStorage.getItem('sb_token');
            if (!token) { showToast('请先登录', 'error'); return; }
            if (content.length > 200 * 1024) { showToast('文件较大，将由服务端按站点额度判定'); }
            const btn = document.getElementById('projFileSaveBtn');
            btn.disabled = true;
            btn.innerHTML = '<span class="infinity-btn"></span> 保存中...';
            try {
                const putRes = await apiFetch(API_URL + '/api/proj-file/' + encodeURIComponent(slug) + '/' + filePath.split('/').map(encodeURIComponent).join('/'), {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                    body: JSON.stringify({ content })
                });
                const putData = await putRes.json();
                if (!putRes.ok) { showToast(putData.error || '保存失败', 'error'); return; }
                closeProjFileModal();
                showToast('文件已保存');
                showSiteDetail(slug);
            } catch (e) {
                showToast('网络错误', 'error');
            } finally {
                btn.disabled = false;
                btn.innerHTML = '<i class="fas fa-save"></i> 保存文件';
            }
        }

        async function deleteProjectFile(slug, filePath) {
            const confirmed = await showConfirm('删除文件', `确定删除「${filePath}」吗?此操作不可恢复。`);
            if (!confirmed) return;
            const token = localStorage.getItem('sb_token');
            if (!token) { showToast('请先登录', 'error'); return; }
            try {
                const res = await apiFetch(API_URL + '/api/proj-file/' + encodeURIComponent(slug) + '/' + filePath.split('/').map(encodeURIComponent).join('/'), {
                    method: 'DELETE',
                    headers: { 'Authorization': `Bearer ${token}` }
                });
                const data = await res.json();
                if (!res.ok) { showToast(data.error || '删除失败', 'error'); return; }
                showToast('文件已删除');
                showSiteDetail(slug);
            } catch (e) {
                showToast('网络错误', 'error');
            }
        }

        function editSite(slug, siteType) {
            siteType = siteType || (slug.startsWith('md/') ? 'md' : 'html');
            if (siteType === 'project') {
                showToast('多文件网站暂不支持在线编辑，删除后重新上传即可', 'error');
                return;
            }
            document.getElementById('editSlug').value = slug;
            document.getElementById('editType').value = siteType;

            const badge = document.getElementById('edit-type-badge');
            badge.textContent = siteType.toUpperCase();
            badge.className = 'type-tag ' + siteType;

            if (siteType === 'md') {
                document.getElementById('html-editor-panel').style.display = 'none';
                document.getElementById('md-editor-panel').style.display = 'block';
            } else {
                document.getElementById('html-editor-panel').style.display = 'block';
                document.getElementById('md-editor-panel').style.display = 'none';
            }

            document.getElementById('editModal').classList.add('active');

            if (siteType === 'md') {
                showEditMdLoading();
                document.getElementById('editMd').value = '';
                document.getElementById('editMd').style.display = 'block';
                fetchSiteContent(slug);
            } else {
                document.getElementById('editHtml').value = '';
                document.getElementById('editHtml').style.position = 'relative';
                if (!document.getElementById('editLoading')) {
                    const loading = document.createElement('div');
                    loading.id = 'editLoading';
                    loading.innerHTML = '<svg class="infinity-svg" viewBox="0 0 200 100" xmlns="http://www.w3.org/2000/svg"><path class="infinity-path" d="M 50,50 C 50,20 80,20 100,50 C 120,80 150,80 150,50 C 150,20 120,20 100,50 C 80,80 50,80 50,50 Z" /></svg>';
                    loading.style.cssText = 'position:absolute;inset:0;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,0.5);border-radius:6px;';
                    document.getElementById('editHtml').parentElement.appendChild(loading);
                } else {
                    document.getElementById('editLoading').style.display = 'flex';
                }
                document.getElementById('editHtml').style.display = 'block';
                fetchSiteContent(slug);
            }
        }

        function showEditMdLoading() {
            const panel = document.getElementById('md-editor-panel');
            if (!panel) return;
            panel.style.position = 'relative';
            let loading = document.getElementById('edit-md-loading');
            if (!loading) {
                loading = document.createElement('div');
                loading.id = 'edit-md-loading';
                loading.innerHTML = '<svg class="infinity-svg" viewBox="0 0 200 100" xmlns="http://www.w3.org/2000/svg"><path class="infinity-path" d="M 50,50 C 50,20 80,20 100,50 C 120,80 150,80 150,50 C 150,20 120,20 100,50 C 80,80 50,80 50,50 Z" /></svg>';
                loading.style.cssText = 'position:absolute;inset:0;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,0.5);border-radius:6px;z-index:5;';
                panel.appendChild(loading);
            } else {
                loading.style.display = 'flex';
            }
        }

        function hideEditMdLoading() {
            const loading = document.getElementById('edit-md-loading');
            if (loading) loading.style.display = 'none';
        }

        async function fetchSiteContent(slug) {
            const siteType = document.getElementById('editType').value;
            try {
                const res = await apiFetch(API_URL + '/api/file/' + slug, { headers: { 'Authorization': `Bearer ${token}` } });
                const data = await res.json();

                if (siteType === 'md') {
                    const md = res.ok ? (data.md || data.html || '') : '加载失败';
                    document.getElementById('editMd').value = md;
                    hideEditMdLoading();
                } else {
                    const html = res.ok ? (data.html || '') : '加载失败';
                    document.getElementById('editHtml').value = html;
                    const editLoading = document.getElementById('editLoading');
                    if (editLoading) editLoading.style.display = 'none';
                }
            } catch {
                if (siteType === 'md') {
                    const content = '加载失败';
                    document.getElementById('editMd').value = content;
                    hideEditMdLoading();
                } else {
                    const content = '加载失败';
                    document.getElementById('editHtml').value = content;
                    const editLoading = document.getElementById('editLoading');
                    if (editLoading) editLoading.style.display = 'none';
                }
            }
        }

        function closeModal() {
            document.getElementById('editModal').classList.remove('active');
            const editMd = document.getElementById('editMd');
            if (editMd) editMd.value = '';
            hideEditMdLoading();
        }

        async function updateSite() {
            const slug = document.getElementById('editSlug').value;
            const siteType = document.getElementById('editType').value;
            let html, md;

            if (siteType === 'md') {
                md = document.getElementById('editMd').value;
            } else {
                html = document.getElementById('editHtml').value;
            }

            try {
                const body = { slug };
                if (md !== undefined) body.md = md;
                if (html !== undefined) body.html = html;
                const res = await apiFetch(API_URL + '/api/update', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                    body: JSON.stringify(body)
                });
                let data;
                try { data = await res.json(); } catch { data = {}; }
                if (res.ok && data.success) {
                    showToast('保存成功!');
                    closeModal();
                    const item = document.querySelector(`.site-item[data-slug="${slug}"]`);
                    if (item) {
                        item.style.transition = 'background 0.3s';
                        item.style.background = 'rgba(2, 255, 142, 0.15)';
                        setTimeout(() => {
                            item.style.background = '';
                        }, 600);
                    }
                } else {
                    showToast(data.error || '保存失败', 'error');
                }
            } catch (e) {
                showToast(e.message === '请求超时' ? '请求超时，请重试' : '网络错误', 'error');
            }
        }

        let _confirmResolve = null;

        function showConfirm(title, message) {
            return new Promise(resolve => {
                _confirmResolve = resolve;
                document.getElementById('confirmTitle').textContent = title;
                document.getElementById('confirmMessage').textContent = message;
                document.getElementById('confirmOverlay').classList.add('active');
            });
        }

        function closeConfirm() {
            document.getElementById('confirmOverlay').classList.remove('active');
            if (_confirmResolve) _confirmResolve(false);
            _confirmResolve = null;
        }

        function doConfirm() {
            document.getElementById('confirmOverlay').classList.remove('active');
            if (_confirmResolve) _confirmResolve(true);
            _confirmResolve = null;
        }

        async function confirmDelete(slug) {
            const confirmed = await showConfirm(
                '删除网站',
                `确定删除「${slug}」吗?此操作不可恢复。`
            );
            if (!confirmed) return;

            const item = document.querySelector(`.site-item[data-slug="${slug}"]`);
            if (item) {
                item.style.transition = 'opacity 0.3s, transform 0.3s';
                item.style.opacity = '0';
                item.style.transform = 'translateX(-20px)';
            }

            try {
                const res = await apiFetch(API_URL + '/api/delete', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                    body: JSON.stringify({ slug })
                });
                let data;
                try { data = await res.json(); } catch { data = {}; }
                if (res.ok && data.success) {
                    showToast('删除成功');
                    if (item) {
                        setTimeout(() => item.remove(), 300);
                    } else {
                        loadSites();
                    }
                    if (window.allSites) {
                        window.allSites = window.allSites.filter(s => s.name !== slug);
                        document.getElementById('stat-sites').textContent = window.allSites.length;
                        if (window.allSites.length > 0) {
                            window.allSites.sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at));
                            document.getElementById('stat-latest').textContent = formatTime(new Date(window.allSites[0].updated_at));
                        } else {
                            document.getElementById('stat-latest').textContent = '-';
                        }
                    }
                    setTimeout(() => navigateTo('sites'), 320);
                } else {
                    showToast(data.error || '删除失败', 'error');
                    if (item) {
                        item.style.opacity = '1';
                        item.style.transform = '';
                    }
                }
            } catch (e) {
                showToast(e.message === '请求超时' ? '请求超时，请重试' : '网络错误', 'error');
                if (item) {
                    item.style.opacity = '1';
                    item.style.transform = '';
                }
            }
        }

        function formatDate(d) {
            return new Date(d).toLocaleDateString('zh-CN');
        }

        function formatTime(d) {
            if (typeof d === 'string') d = new Date(d);
            const diff = new Date().getTime() - d.getTime();
            if (diff < 60000) return '刚刚';
            if (diff < 3600000) return Math.floor(diff/60000) + '分钟前';
            if (diff < 86400000) return Math.floor(diff/3600000) + '小时前';
            return d.toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });
        }

        function createRipple(event) {
            const button = event.currentTarget;
            const rect = button.getBoundingClientRect();
            const size = Math.max(rect.width, rect.height);
            const x = event.clientX - rect.left - size / 2;
            const y = event.clientY - rect.top - size / 2;

            const ripple = document.createElement('span');
            ripple.className = 'ripple';
            ripple.style.width = ripple.style.height = size + 'px';
            ripple.style.left = x + 'px';
            ripple.style.top = y + 'px';

            button.appendChild(ripple);
            ripple.addEventListener('animationend', () => ripple.remove());
        }

        // 水波纹仅保留在底部 tab 按钮上
        document.addEventListener('click', function(e) {
            const nav = e.target && e.target.closest ? e.target.closest('.gh-tab') : null;
            if (nav && !nav.classList.contains('no-ripple')) {
                createRipple({ currentTarget: nav, clientX: e.clientX, clientY: e.clientY });
            }
        });

        document.addEventListener('keydown', function(e) {
            if ((e.ctrlKey || e.metaKey) && e.key === 's') {
                e.preventDefault();
                const projFileModal = document.getElementById('projFileModal');
                if (projFileModal && projFileModal.classList.contains('active')) {
                    closeProjFileModal();
                    return;
                }
                const editModal = document.getElementById('editModal');
                if (!editModal || !editModal.classList.contains('active')) return;
                const active = document.activeElement;
                const inEdit = active && (
                    editModal.contains(active)
                );
                if (inEdit) updateSite();
            }
        });

        // ===== 打字机 =====
        function typeWriter(el, text, speed = 55) {
            return new Promise(resolve => {
                el.textContent = '';
                el.classList.add('typing');
                let i = 0;
                const timer = setInterval(() => {
                    el.textContent = text.slice(0, i + 1);
                    i++;
                    if (i >= text.length) {
                        clearInterval(timer);
                        el.classList.remove('typing');
                        resolve();
                    }
                }, speed);
            });
        }
        function getTwTargets(pageId) {
            const page = document.getElementById('page-' + pageId);
            if (!page) return [];
            return Array.from(page.querySelectorAll('.tw-target'));
        }
        function runPageTypewriter(pageId) {
            const targets = getTwTargets(pageId);
            if (!targets.length) return;
            let chain = Promise.resolve();
            targets.forEach(el => {
                const text = el.getAttribute('data-tw') || el.textContent;
                chain = chain.then(() => typeWriter(el, text, 55));
            });
        }

        setTimeout(() => {
            const splash = document.getElementById('splashScreen');
            if (splash) splash.remove();
            document.body.classList.remove('splash-active');
            window.__splashDone = true;
            runPageTypewriter('overview');
        }, 3300);

        loadSites();

