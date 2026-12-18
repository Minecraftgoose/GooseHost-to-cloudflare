// ===== 统一路由表：接口唯一登记处 =====
// 一条记录同时决定：匹配、handler、限流档位、管理员角色、API Key 作用域、熔断豁免。

import { jsonResp } from './utils/response.js';
import { getAdminRole, getUserId } from './utils/jwt.js';
import { bindRequestUid } from './utils/request-context.js';

import { handleRegister } from './auth/register.js';
import { handleLogin } from './auth/login.js';
import { handleRefresh } from './auth/refresh.js';
import { handleGetMe, handleUpdateMe } from './auth/me.js';
import { handleForgotPassword } from './auth/forgot-password.js';
import { handleResetPassword } from './auth/reset-password.js';
import { handleDeleteAccount } from './auth/delete-account.js';
import { handleListTokens, handleCreateToken, handleRevokeToken } from './auth/tokens.js';

import { handleCreate } from './sites/create.js';
import { handleUpdate } from './sites/update.js';
import { handleDelete } from './sites/delete.js';
import { handleMySites } from './sites/my-sites.js';
import { handleGetFile } from './sites/file.js';
import { handleSiteFiles } from './sites/files.js';
import { handleGetProjectFile, handlePutProjectFile, handleDeleteProjectFile } from './sites/project-file.js';
import { handleServeSite, notFound } from './sites/serve.js';
import { handleServeProject } from './sites/project.js';

import { handleAdminStats } from './admin/stats.js';
import { handleAdminUsers, handleAdminUserDetail } from './admin/users.js';
import { handleAdminSites } from './admin/sites.js';
import { handleAdminSiteDetail, handleAdminSiteUpdate } from './admin/site-detail.js';
import { handleAdminDeleteUser, handleAdminDeleteSite } from './admin/delete-user.js';
import { handleAdminBanUser, handleAdminBatchUsers, handleAdminBatchSites } from './admin/batch.js';
import { handleAdminCleanupOrphans } from './admin/cleanup-orphans.js';
import { handleAdminBlockRules } from './admin/block-rules.js';
import { handleGetAnnouncement, handleAdminGetAnnouncement, handleAdminAnnouncement } from './admin/announcement.js';
import { handlePublicStats } from './admin/public-stats.js';
import {
  handleAdminPlayPosts, handleAdminPlayComments, handleAdminPlayPostDetail,
  handleAdminDeletePlayPost, handleAdminDeletePlayComment, handleAdminPlayStats,
} from './admin/play.js';

import { handleAiChat } from './ai/chat.js';
import { handleAiImage } from './ai/image.js';
import { handleAiSearch } from './ai/search.js';

import {
  handlePlayListPosts, handlePlayPostDetail, handlePlayCreatePost, handlePlayDeletePost,
  handlePlayMySites, handlePlayListComments, handlePlayCreateComment, handlePlayDeleteComment,
  handlePlayGetProfile, handlePlayProfilePosts, handlePlayFollowList, handlePlayFollow,
  handlePlayUnfollow, handlePlayLike, handlePlayUnlike, handlePlayFeed,
} from './play/index.js';

import {
  handleCoinSkus, handleCoinAccount, handleCoinCreateOptions, handleCoinCheckin,
  handleCoinQuota, handleCoinPurchase,
  handleAdminCoins, handleAdminCoinAdjust, handleAdminCoinConfig,
} from './coins.js';
import {
  handleFramesPublic, handleFramesMine, handleFramePurchase, handleFrameEquip,
  handleAdminFrames, handleAdminFrameOwners, handleAdminFrameSave, handleAdminFrameDelete,
} from './frames.js';
import { handleMacosSubmit, handleMacosStatus } from './macos.js';

/** 路由字段：m=method, p=路径模板, h=handler, a=参数提取, rate=限流档位, role=管理员角色, key=允许 API Key */
function R(m, p, h, o = {}) {
  const segs = p.split('/').filter(Boolean);
  return { m, p, h, segs, a: o.a || (() => []), rate: o.rate || null, role: o.role || null, key: !!o.key };
}

export const ROUTES = [
  // ---- 公开 ----
  R('POST', '/api/register', handleRegister, { rate: ['reg_ip', 'create'] }),
  R('POST', '/auth/signup', handleRegister, { rate: ['reg_ip', 'create'] }),
  R('POST', '/auth/login', handleLogin, { rate: 'login' }),
  R('POST', '/auth/refresh', handleRefresh, { rate: 'normal' }),
  R('POST', '/api/forgot-password', handleForgotPassword, { rate: 'forgot_ip' }),
  R('POST', '/api/reset-password', handleResetPassword, { rate: 'reset' }),
  R('GET', '/api/config', (request, env, corsHeaders) =>
    jsonResp({ apiUrl: new URL(request.url).origin, hcaptchaSiteKey: String(env.HCAPTCHA_SITE_KEY || '').trim() }, 200, corsHeaders)),
  R('GET', '/api/announcement', handleGetAnnouncement),
  R('GET', '/api/stats', handlePublicStats),
  R('GET', '/api/coins/skus', handleCoinSkus),
  R('GET', '/api/frames', handleFramesPublic),

  // ---- 会话接口 ----
  R('GET', '/api/me', handleGetMe, { key: true }),
  R('PUT', '/api/me', handleUpdateMe, { rate: 'me_update' }),
  R('GET', '/api/coins', handleCoinAccount),
  R('GET', '/api/coins/create-options', handleCoinCreateOptions),
  R('POST', '/api/coins/checkin', handleCoinCheckin, { rate: 'coin_checkin' }),
  R('GET', '/api/coins/quota/:slug', handleCoinQuota, { a: p => [p[3]] }),
  R('POST', '/api/coins/purchase', handleCoinPurchase, { rate: 'coin_purchase' }),
  R('GET', '/api/frames/mine', handleFramesMine),
  R('POST', '/api/frames/purchase', handleFramePurchase, { rate: 'coin_purchase' }),
  R('POST', '/api/frames/equip', handleFrameEquip, { rate: 'me_update' }),
  R('GET', '/api/tokens', handleListTokens),
  R('POST', '/api/tokens', handleCreateToken, { rate: 'token_manage' }),
  R('DELETE', '/api/tokens/:id', handleRevokeToken, { rate: 'token_manage', a: p => [p[2]] }),
  R('POST', '/api/macos/submit', handleMacosSubmit, { rate: 'normal' }),
  R('GET', '/api/macos/status', handleMacosStatus, { key: true }),
  R('POST', '/api/delete-account', handleDeleteAccount, { rate: 'delete_acct' }),

  // ---- AI ----
  R('POST', '/api/ai/chat', handleAiChat, { rate: 'ai_chat' }),
  R('POST', '/api/ai/search', handleAiSearch, { rate: 'ai_search' }),
  R('POST', '/api/ai/image', handleAiImage, { rate: 'ai_image' }),

  // ---- 站点管理（CLI 核心用途，允许 API Key）----
  R('POST', '/api/create', handleCreate, { rate: 'create', key: true }),
  R('POST', '/api/update', handleUpdate, { key: true, rate: 'update' }),
  R('POST', '/api/delete', handleDelete, { key: true, rate: 'normal' }),
  R('GET', '/api/my-sites', handleMySites, { key: true, rate: 'normal' }),
  R('GET', '/api/file/:slug', handleGetFile, { key: true, rate: 'rapid', a: p => [p[2]] }),
  R('GET', '/api/file/:prefix/:slug', handleGetFile, { key: true, rate: 'rapid', a: p => [p[3]] }),
  R('GET', '/api/site-files/:slug', handleSiteFiles, { key: true, a: p => [p[2]] }),
  R('GET', '/api/proj-file/:slug/:path*', handleGetProjectFile, { key: true, a: p => [p[2], p.slice(3).join('/')] }),
  R('PUT', '/api/proj-file/:slug/:path*', handlePutProjectFile, { rate: 'proj_write', key: true, a: p => [p[2], p.slice(3).join('/')] }),
  R('DELETE', '/api/proj-file/:slug/:path*', handleDeleteProjectFile, { rate: 'proj_write', key: true, a: p => [p[2], p.slice(3).join('/')] }),

  // ---- 管理员 ----
  R('GET', '/api/admin/coins', handleAdminCoins, { role: 'admin', rate: 'admin_read' }),
  R('POST', '/api/admin/coins/adjust', handleAdminCoinAdjust, { rate: 'admin_write', role: 'write' }),
  R('POST', '/api/admin/coins/config', handleAdminCoinConfig, { rate: 'admin_write', role: 'write' }),
  R('GET', '/api/admin/frames', handleAdminFrames, { role: 'admin', rate: 'admin_read' }),
  R('GET', '/api/admin/frames/owners', handleAdminFrameOwners, { role: 'admin', rate: 'admin_read' }),
  R('POST', '/api/admin/frames', handleAdminFrameSave, { rate: 'admin_write', role: 'write' }),
  R('POST', '/api/admin/frames/delete', handleAdminFrameDelete, { rate: 'admin_write', role: 'write' }),
  R('GET', '/api/admin/stats', handleAdminStats, { role: 'admin', rate: 'admin_read' }),
  R('GET', '/api/admin/users', handleAdminUsers, { role: 'admin', rate: 'admin_read' }),
  R('GET', '/api/admin/users/:uid', handleAdminUserDetail, { role: 'admin', rate: 'admin_read', a: p => [p[3]] }),
  R('GET', '/api/admin/sites', handleAdminSites, { role: 'admin', rate: 'normal' }),
  R('GET', '/api/admin/site/:slug', handleAdminSiteDetail, { role: 'admin', rate: 'admin_read', a: p => [p[3]] }),
  R('POST', '/api/admin/site/:slug', handleAdminSiteUpdate, { rate: 'admin_write', role: 'write', a: p => [p[3]] }),
  R('POST', '/api/admin/delete-site', handleAdminDeleteSite, { rate: 'admin_write', role: 'write' }),
  R('POST', '/api/admin/delete-user', handleAdminDeleteUser, { rate: 'admin_write', role: 'write' }),
  R('POST', '/api/admin/ban-user', handleAdminBanUser, { role: 'write', rate: 'admin_write' }),
  R('POST', '/api/admin/batch-users', handleAdminBatchUsers, { role: 'write', rate: 'admin_write' }),
  R('POST', '/api/admin/batch-sites', handleAdminBatchSites, { role: 'write', rate: 'admin_write' }),
  R('POST', '/api/admin/cleanup-orphans', handleAdminCleanupOrphans, { rate: 'admin_write', role: 'write' }),
  R('*', '/api/admin/block-rules', handleAdminBlockRules, { role: m => m === 'GET' ? 'admin' : 'write', rate: 'admin_write', a: () => [''] }),
  R('*', '/api/admin/block-rules/:sub', handleAdminBlockRules, { role: m => m === 'GET' ? 'admin' : 'write', rate: 'admin_write', a: p => [p[3]] }),
  R('DELETE', '/api/admin/user/:uid', handleAdminDeleteUser, { rate: 'admin_write', role: 'write', a: p => [p[3]] }),
  R('GET', '/api/admin/announcement', handleAdminGetAnnouncement, { role: 'admin', rate: 'admin_read' }),
  R('POST', '/api/admin/announcement', handleAdminAnnouncement, { rate: 'admin_write', role: 'write' }),
  R('GET', '/api/admin/play/stats', handleAdminPlayStats, { role: 'admin', rate: 'normal' }),
  R('GET', '/api/admin/play/posts', handleAdminPlayPosts, { role: 'admin', rate: 'normal' }),
  R('GET', '/api/admin/play/comments', handleAdminPlayComments, { role: 'admin', rate: 'normal' }),
  R('GET', '/api/admin/play/post/:id', handleAdminPlayPostDetail, { role: 'admin', rate: 'normal', a: p => [p[4]] }),
  R('DELETE', '/api/admin/play/post/:id', handleAdminDeletePlayPost, { role: 'write', rate: 'admin_write', a: p => [p[4]] }),
  R('DELETE', '/api/admin/play/comment/:id', handleAdminDeletePlayComment, { role: 'write', rate: 'admin_write', a: p => [p[4]] }),

  // ---- 广场 ----
  R('GET', '/api/play/posts', handlePlayListPosts, { key: true }),
  R('POST', '/api/play/posts', handlePlayCreatePost, { rate: 'play_write' }),
  R('GET', '/api/play/my-sites', handlePlayMySites, { key: true }),
  R('GET', '/api/play/feed', handlePlayFeed, { key: true }),
  R('POST', '/api/play/follow', handlePlayFollow, { rate: 'play_write' }),
  R('DELETE', '/api/play/follow/:uid', handlePlayUnfollow, { rate: 'play_write', a: p => [p[3]] }),
  R('DELETE', '/api/play/comments/:id', handlePlayDeleteComment, { rate: 'play_write', a: p => [p[3]] }),
  R('GET', '/api/play/posts/:id/comments', handlePlayListComments, { key: true, a: p => [p[3]] }),
  R('POST', '/api/play/posts/:id/comments', handlePlayCreateComment, { rate: 'play_comment', a: p => [p[3]] }),
  R('POST', '/api/play/posts/:id/like', handlePlayLike, { rate: 'play_write', a: p => [p[3]] }),
  R('DELETE', '/api/play/posts/:id/like', handlePlayUnlike, { rate: 'play_write', a: p => [p[3]] }),
  R('GET', '/api/play/posts/:id', handlePlayPostDetail, { a: p => [p[3]] }),
  R('DELETE', '/api/play/posts/:id', handlePlayDeletePost, { rate: 'play_write', a: p => [p[3]] }),
  R('GET', '/api/play/profile/:id', handlePlayGetProfile, { key: true, a: p => [p[3]] }),
  R('GET', '/api/play/profile/:id/posts', handlePlayProfilePosts, { key: true, a: p => [p[3]] }),
  R('GET', '/api/play/profile/:id/following', handlePlayFollowList, { a: p => [p[3], 'following'] }),
  R('GET', '/api/play/profile/:id/followers', handlePlayFollowList, { a: p => [p[3], 'followers'] }),

  // ---- 公开站点访问 ----
  R('GET', '/s/:slug', handleServeSite, { a: p => [p[1]] }),
  R('GET', '/md/:slug', handleServeSite, { a: p => [p[1]] }),
  R('GET', '/p/:slug', handleServeProject, { a: p => [p[1], ''] }),
  R('HEAD', '/p/:slug', handleServeProject, { a: p => [p[1], ''] }),
  R('GET', '/p/:slug/:path*', handleServeProject, { a: p => [p[1], p.slice(2).join('/')] }),
  R('HEAD', '/p/:slug/:path*', handleServeProject, { a: p => [p[1], p.slice(2).join('/')] }),
];

/** 编译路径模板：末尾 :x* 吞掉剩余段（至少一段） */
const COMPILED = ROUTES.map(r => {
  const last = r.segs[r.segs.length - 1];
  return { ...r, wild: !!(last && last.startsWith(':') && last.endsWith('*')) };
});

export function matchRoute(method, parts) {
  for (const r of COMPILED) {
    if (r.m !== '*' && r.m !== method) continue;
    if (r.wild ? parts.length < r.segs.length : parts.length !== r.segs.length) continue;
    const fixed = r.wild ? r.segs.length - 1 : r.segs.length;
    let ok = true;
    for (let i = 0; i < fixed; i++) {
      const s = r.segs[i];
      if (s.startsWith(':')) continue;
      if (s !== parts[i]) { ok = false; break; }
    }
    if (ok) return r;
  }
  return null;
}

/** API Key 作用域：只放行路由表里显式登记 key:true 的接口 */
export function scopeAllows(method, parts) {
  const r = matchRoute(method, parts);
  return !!(r && r.key);
}

/** 角色通过后把 UID 注入请求上下文；解析不到就明确 401，绝不把 null 传下去。 */
async function resolveAndBindUid(request, env, corsHeaders) {
  const uid = await getUserId(request, env);
  if (!uid) return jsonResp({ error: 'Unauthorized' }, 401, corsHeaders);
  bindRequestUid(request, uid);
  return null;
}

/** 管理员角色闸门：统一在路由分发前执行 */
export async function checkRole(request, env, route, method, corsHeaders) {
  if (!route.role) return null;
  const need = typeof route.role === 'function' ? route.role(method) : route.role;
  if (!need) return null;
  const role = await getAdminRole(request, env);
  if (need === 'admin' && role !== null) {
    return await resolveAndBindUid(request, env, corsHeaders);
  }
  if (need === 'write' && role === 'write') {
    return await resolveAndBindUid(request, env, corsHeaders);
  }
  return jsonResp({
    error: role === 'readonly' ? '只读管理员仅可查看，不能执行写操作' : 'Admin only',
  }, 403, corsHeaders);
}

export { notFound };
