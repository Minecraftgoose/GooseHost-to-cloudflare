// ===== API Key 作用域：统一读路由表登记 =====

import { isApiKeyRequest } from './jwt.js';
import { jsonResp } from './response.js';
import { scopeAllows } from '../routes.js';

/** 未显式登记 key:true 的新接口默认拒绝 */
export function enforceApiKeyScope(request, env, corsHeaders, method, pathParts) {
  if (!isApiKeyRequest(request)) return null;
  if (scopeAllows(method, pathParts)) return null;

  console.warn('[apikey] blocked out-of-scope request', { method, path: '/' + pathParts.join('/') });
  return jsonResp({
    error: '该接口不支持 API 密钥，请使用登录会话',
    hint: 'API 密钥仅用于站点管理与文件操作；AI Copilot、广场互动、账号设置需登录后操作',
  }, 403, corsHeaders);
}
