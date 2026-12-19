// ===== GooseHost API 主入口：统一闸门链 + 声明式路由 =====

import { getCorsHeaders } from './utils/cors.js';
import { jsonResp, makeResponse } from './utils/response.js';
import { bindRequestContext, bindRequestUid } from './utils/request-context.js';
import { evaluateBlock, getClientIp } from './utils/block-rules.js';
import { recordBlockHit } from './utils/block-audit.js';
import { shouldBlockDuringLockdown } from './utils/emergency.js';
import { isPublicSiteRead, shieldPublicSite } from './utils/site-shield.js';
import { enforceApiKeyScope } from './utils/apikey-scope.js';
import { requireRateLimit, resolveSessionUid } from './utils/guard.js';
import { matchRoute, checkRole, notFound } from './routes.js';

function makeHandler(inner) {
  return async (request, env, ctx) => {
    bindRequestContext(request, ctx);
    try {
      return await inner(request, env, ctx);
    } catch (e) {
      console.error('[api] unhandled exception', {
        message: e && e.message, stack: e && e.stack,
      });
      const reqId = (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : 'n/a';
      return jsonResp({ error: '服务端内部错误', requestId: reqId }, 500, getCorsHeaders(request, env));
    }
  };
}

export default {
  fetch: makeHandler(async (request, env) => {
    const url = new URL(request.url);
    const method = request.method;
    const pathParts = url.pathname.split('/').filter(Boolean);
    const corsHeaders = getCorsHeaders(request, env);

    if (method === 'OPTIONS') return makeResponse('', { contentType: 'text/plain; charset=utf-8', cache: null, corsHeaders });

    // 顺序固定：CORS → IP 硬封 → 路由匹配 → 公开站点防护 → 熔断 → 作用域 → 限流 → 身份 → 角色 → 业务
    // 身份解析按需触发且放在限流之后：无效凭证洪水不会绕过配额去打 Supabase Auth。
    // 站点路由的 rate 声明由 shield 执行（它会按压力分换严格档），此处不重复计数。
    let verdict;
    try {
      verdict = await evaluateBlock(request, env, url.pathname, pathParts);
    } catch (err) {
      console.error('[api] 访问控制规则不可用', err?.message || err);
      return jsonResp({ error: '访问控制规则暂不可用，请稍后重试' }, 503, corsHeaders);
    }
    if (verdict) {
      await recordBlockHit(request, env, {
        rule: verdict.rule, kind: verdict.kind,
        actorRaw: getClientIp(request), path: url.pathname,
      });
      if (verdict.mode === 'block') return jsonResp({ error: '访问被拒绝' }, 403, corsHeaders);
      console.info('[block] observe 命中:', { ruleId: verdict.rule.id, value: verdict.rule.value });
    }

    // 先匹配路由：未登记路径直接 404，不再被 403 泄露「路由是否存在」。
    const route = matchRoute(method, pathParts);
    if (!route) {
      if (pathParts[0] === 'api') {
        return makeResponse('Not Found', { status: 404, contentType: 'text/plain; charset=utf-8', corsHeaders });
      }
      return notFound('页面不存在');
    }

    if (isPublicSiteRead(method, pathParts)) {
      const shield = await shieldPublicSite(request, env, url, pathParts, corsHeaders, route);
      if (shield) return shield;
    }

    if (shouldBlockDuringLockdown(env, method, url.pathname)) {
      return jsonResp({ error: '服务维护中，写入功能暂时关闭', maintenance: true }, 503, corsHeaders);
    }

    const blocked = enforceApiKeyScope(request, corsHeaders, method, pathParts, route);
    if (blocked) return blocked;

    if (route.rate && !isPublicSiteRead(method, pathParts)) {
      for (const action of Array.isArray(route.rate) ? route.rate : [route.rate]) {
        const limited = await requireRateLimit(request, env, action, null, corsHeaders);
        if (limited) return limited;
      }
    }

    // 身份只在这里解析一次，结果写入请求上下文；handler 一律读上下文，不再各自解 JWT。
    // 只有声明了 session / key / role 的路由才解析凭证：公开路由不带 Bearer 时零成本，
    // 带了无效 Bearer 也不会绕过限流去打 Supabase Auth。
    const uid = (route.session || route.key || route.role)
      ? await resolveSessionUid(request, env) : null;
    if (uid) bindRequestUid(request, uid);
    if (route.session === true && !uid) {
      return jsonResp({ error: route.authMsg || 'Unauthorized' }, 401, corsHeaders);
    }

    const denied = await checkRole(request, env, route, method, corsHeaders);
    if (denied) return denied;

    return await route.h(request, env, corsHeaders, ...route.a(pathParts));
  }),
};
