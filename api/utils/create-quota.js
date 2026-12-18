// ===== 创建时扩容 =====
// 扣币与额度写入仍由数据库函数完成。

import { isApiKeyRequest } from './jwt.js';
import { jsonResp } from './response.js';
import { callCoinRpc, loadPricing } from '../coins.js';
import { QUOTA_COLUMNS, quotaFor, pricingFrom, previewQuota } from './site-quota.js';

const KB = 1024;

export function parseCreateCoins(body) {
    const raw = body?.buyCoins ?? body?.coins ?? 0;
    if (raw === '' || raw == null) return 0;
    const n = Number(raw);
    if (!Number.isSafeInteger(n) || n < 0 || n > 1000000) return -1;
    return n;
}

function quotaWithKb(quota, totalKb) {
    return { ...quota, totalKb, totalBytes: totalKb * KB };
}

export async function planCreateQuota({ request, supabase, corsHeaders, existing, siteType, buyCoins, siteName }) {
    if (buyCoins < 0) {
        return { err: jsonResp({ error: '扩容鹅币数无效' }, 400, corsHeaders) };
    }
    if (buyCoins > 0 && isApiKeyRequest(request)) {
        return { err: jsonResp({ error: '创建时扩容需使用登录会话，API Key 请先购买额度' }, 403, corsHeaders) };
    }
    const pricing = buyCoins > 0 ? await loadPricing(supabase) : pricingFrom({});
    const baseQuota = quotaFor({ type: siteType });
    const current = quotaFor(existing || { type: siteType });
    const preview = previewQuota(baseQuota, buyCoins, pricing);
    const targetKb = Math.min(baseQuota.capKb, Math.max(current.totalKb, preview.totalKb));
    const desired = quotaWithKb(current, targetKb);
    const needCoins = Math.max(0, Math.ceil((targetKb - current.totalKb) / pricing.kbPerCoin));
    return { pricing, current, baseQuota, desired, preview, needCoins, siteName, siteType };
}

export async function applyCreateQuota({ env, supabase, corsHeaders, plan, userId, siteName }) {
    if (plan.needCoins <= 0) {
        return { ok: true, quota: plan.current, purchase: null, keepSite: false };
    }

    let result;
    try {
        result = await callCoinRpc(env, 'coin_purchase', {
            p_uid: userId,
            p_site: siteName,
            p_add_mb: plan.needCoins
        });
    } catch (e) {
        console.error('[create-quota] 扩容 RPC 失败:', e?.message || e);
        return { ok: false, err: jsonResp({ error: '鹅币服务暂不可用，请稍后重试' }, 502, corsHeaders), keepSite: true };
    }

    if (result?.error) {
        return {
            ok: false,
            err: jsonResp({ error: result.error, need: result.need, price: result.price, balance: result.balance }, 400, corsHeaders),
            keepSite: false
        };
    }

    const { data: site } = await supabase
        .from('gh_site').select(QUOTA_COLUMNS).eq('name', siteName).maybeSingle();
    if (!site) {
        return { ok: false, err: jsonResp({ error: '站点额度写入后未找到站点' }, 500, corsHeaders), keepSite: true };
    }

    const actual = quotaFor(site);
    if (actual.totalKb < plan.desired.totalKb) {
        return {
            ok: false,
            err: jsonResp({ error: '已购额度仍不足，请重试同名提交或增加鹅币数' }, 400, corsHeaders),
            quota: actual,
            purchase: result,
            keepSite: true
        };
    }

    return { ok: true, quota: actual, purchase: result, keepSite: true };
}
