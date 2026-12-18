// ===== GooseHost API 主入口：统一闸门链 + 声明式路由 =====

import { getCorsHeaders } from './utils/cors.js';
import { jsonResp } from './utils/response.js';
import { bindRequestContext } from './utils/request-context.js';
import { evaluateBlock, getClientIp } from './utils/block-rules.js';
import { recordBlockHit } from './utils/block-audit.js';
import { shouldBlockDuringLockdown } from './utils/emergency.js';
import { isPublicSiteRead, shieldPublicSite } from './utils/site-shield.js';
import { enforceApiKeyScope } from './utils/apikey-scope.js';
import { requireRateLimit } from './utils/guard.js';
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

    if (method === 'OPTIONS') return new Response('', { status: 200, headers: corsHeaders });

    // 顺序固定：CORS → IP 硬封 → 公开站点防护 → 熔断 → 作用域 → 角色 → 限流 → 业务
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

    if (isPublicSiteRead(method, pathParts)) {
      const shield = await shieldPublicSite(request, env, url, pathParts);
      if (shield) return shield;
    }

    if (shouldBlockDuringLockdown(env, method, url.pathname)) {
      return jsonResp({ error: '服务维护中，写入功能暂时关闭', maintenance: true }, 503, corsHeaders);
    }

    const blocked = enforceApiKeyScope(request, env, corsHeaders, method, pathParts);
    if (blocked) return blocked;

    const route = matchRoute(method, pathParts);
    if (!route) {
      if (pathParts[0] === 'api') {
        return new Response('Not Found', {
          status: 404, headers: { ...corsHeaders, 'Content-Type': 'text/plain' },
        });
      }
      return notFound('页面不存在');
    }

    const denied = await checkRole(request, env, route, method, corsHeaders);
    if (denied) return denied;

    if (route.rate) {
      for (const action of Array.isArray(route.rate) ? route.rate : [route.rate]) {
        const limited = await requireRateLimit(request, env, action, null, corsHeaders);
        if (limited) return limited;
      }
    }

    return await route.h(request, env, corsHeaders, ...route.a(pathParts));
  }),
};
