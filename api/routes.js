// ===== 统一路由表：接口唯一登记处 =====
// 一条记录同时决定：匹配、handler、限流档位、管理员角色、API Key 作用域、熔断豁免。

import { jsonResp } from './utils/response.js';
import { adminRoleFor } from './utils/jwt.js';
import { getRequestUid } from './utils/request-context.js';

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

/** 路由字段：m=method, p=路径模板, h=handler, a=参数提取, rate=限流档位,
 *  role=管理员角色, key=允许 API Key, session=需要会话身份（true 必须 / 'optional' 可选）, authMsg=401 文案 */
function R(m, p, h, o = {}) {
  const segs = p.split('/').filter(Boolean);
  return { m, p, h, segs, a: o.a || (() => []), rate: o.rate || null, role: o.role || null, key: !!o.key,
    session: o.session || null, authMsg: o.authMsg || null };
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
  R('GET', '/api/coins/skus', handleCoinSkus, { session: true }),
  R('GET', '/api/frames', handleFramesPublic),

  // ---- 会话接口 ----
  R('GET', '/api/me', handleGetMe, { key: true }),
  R('PUT', '/api/me', handleUpdateMe, { rate: 'me_update', session: true }),
  R('GET', '/api/coins', handleCoinAccount, { session: true }),
  R('GET', '/api/coins/create-options', handleCoinCreateOptions, { session: true }),
  R('POST', '/api/coins/checkin', handleCoinCheckin, { rate: 'coin_checkin', session: true }),
  R('GET', '/api/coins/quota/:slug', handleCoinQuota, { a: p => [p[3]], session: true }),
  R('POST', '/api/coins/purchase', handleCoinPurchase, { rate: 'coin_purchase', session: true }),
  R('GET', '/api/frames/mine', handleFramesMine, { session: true }),
  R('POST', '/api/frames/purchase', handleFramePurchase, { rate: 'coin_purchase', session: true }),
  R('POST', '/api/frames/equip', handleFrameEquip, { rate: 'me_update', session: true }),
  R('GET', '/api/tokens', handleListTokens, { rate: 'normal', session: true }),
  R('POST', '/api/tokens', handleCreateToken, { session: true, rate: 'token_manage' }),
  R('DELETE', '/api/tokens/:id', handleRevokeToken, { session: true, rate: 'token_manage', a: p => [p[2]] }),
  R('POST', '/api/macos/submit', handleMacosSubmit, { session: true, rate: 'normal' }),
  R('GET', '/api/macos/status', handleMacosStatus, { rate: 'normal', session: true, key: true }),
  R('POST', '/api/delete-account', handleDeleteAccount, { session: true, rate: 'delete_acct' }),

  // ---- AI ----
  R('POST', '/api/ai/chat', handleAiChat, { session: true, rate: 'ai_chat' }),
  R('POST', '/api/ai/search', handleAiSearch, { session: true, rate: 'ai_search' }),
  R('POST', '/api/ai/image', handleAiImage, { session: true, rate: 'ai_image' }),

  // ---- 站点管理（CLI 核心用途，允许 API Key）----
  R('POST', '/api/create', handleCreate, { session: true, rate: 'create', key: true }),
  R('POST', '/api/update', handleUpdate, { session: true, key: true, rate: 'update' }),
  R('POST', '/api/delete', handleDelete, { session: true, key: true, rate: 'normal' }),
  R('GET', '/api/my-sites', handleMySites, { session: true, key: true, rate: 'normal' }),
  R('GET', '/api/file/:slug', handleGetFile, { session: true, key: true, rate: 'rapid', a: p => [p[2]] }),
  R('GET', '/api/file/:prefix/:slug', handleGetFile, { session: true, key: true, rate: 'rapid', a: p => [p[3]] }),
  R('GET', '/api/site-files/:slug', handleSiteFiles, { rate: 'normal', session: true, key: true, a: p => [p[2]] }),
  R('GET', '/api/proj-file/:slug/:path*', handleGetProjectFile, { rate: 'normal', session: true, key: true, a: p => [p[2], p.slice(3).join('/')] }),
  R('PUT', '/api/proj-file/:slug/:path*', handlePutProjectFile, { session: true, rate: 'proj_write', key: true, a: p => [p[2], p.slice(3).join('/')] }),
  R('DELETE', '/api/proj-file/:slug/:path*', handleDeleteProjectFile, { session: true, rate: 'proj_write', key: true, a: p => [p[2], p.slice(3).join('/')] }),

  // ---- 管理员 ----
  R('GET', '/api/admin/coins', handleAdminCoins, { session: true, role: 'admin', rate: 'admin_read' }),
  R('POST', '/api/admin/coins/adjust', handleAdminCoinAdjust, { session: true, rate: 'admin_write', role: 'write' }),
  R('POST', '/api/admin/coins/config', handleAdminCoinConfig, { session: true, rate: 'admin_write', role: 'write' }),
  R('GET', '/api/admin/frames', handleAdminFrames, { session: true, role: 'admin', rate: 'admin_read' }),
  R('GET', '/api/admin/frames/owners', handleAdminFrameOwners, { session: true, role: 'admin', rate: 'admin_read' }),
  R('POST', '/api/admin/frames', handleAdminFrameSave, { session: true, rate: 'admin_write', role: 'write' }),
  R('POST', '/api/admin/frames/delete', handleAdminFrameDelete, { session: true, rate: 'admin_write', role: 'write' }),
  R('GET', '/api/admin/stats', handleAdminStats, { session: true, role: 'admin', rate: 'admin_read' }),
  R('GET', '/api/admin/users', handleAdminUsers, { session: true, role: 'admin', rate: 'admin_read' }),
  R('GET', '/api/admin/users/:uid', handleAdminUserDetail, { session: true, role: 'admin', rate: 'admin_read', a: p => [p[3]] }),
  R('GET', '/api/admin/sites', handleAdminSites, { session: true, role: 'admin', rate: 'normal' }),
  R('GET', '/api/admin/site/:slug', handleAdminSiteDetail, { session: true, role: 'admin', rate: 'admin_read', a: p => [p[3]] }),
  R('POST', '/api/admin/site/:slug', handleAdminSiteUpdate, { session: true, rate: 'admin_write', role: 'write', a: p => [p[3]] }),
  R('POST', '/api/admin/delete-site', handleAdminDeleteSite, { session: true, rate: 'admin_write', role: 'write' }),
  R('POST', '/api/admin/delete-user', handleAdminDeleteUser, { session: true, rate: 'admin_write', role: 'write' }),
  R('POST', '/api/admin/ban-user', handleAdminBanUser, { session: true, role: 'write', rate: 'admin_write' }),
  R('POST', '/api/admin/batch-users', handleAdminBatchUsers, { session: true, role: 'write', rate: 'admin_write' }),
  R('POST', '/api/admin/batch-sites', handleAdminBatchSites, { session: true, role: 'write', rate: 'admin_write' }),
  R('POST', '/api/admin/cleanup-orphans', handleAdminCleanupOrphans, { session: true, rate: 'admin_write', role: 'write' }),
  R('*', '/api/admin/block-rules', handleAdminBlockRules, { session: true, role: m => m === 'GET' ? 'admin' : 'write', rate: 'admin_write', a: () => [''] }),
  R('*', '/api/admin/block-rules/:sub', handleAdminBlockRules, { session: true, role: m => m === 'GET' ? 'admin' : 'write', rate: 'admin_write', a: p => [p[3]] }),
  R('DELETE', '/api/admin/user/:uid', handleAdminDeleteUser, { session: true, rate: 'admin_write', role: 'write', a: p => [p[3]] }),
  R('GET', '/api/admin/announcement', handleAdminGetAnnouncement, { session: true, role: 'admin', rate: 'admin_read' }),
  R('POST', '/api/admin/announcement', handleAdminAnnouncement, { session: true, rate: 'admin_write', role: 'write' }),
  R('GET', '/api/admin/play/stats', handleAdminPlayStats, { session: true, role: 'admin', rate: 'normal' }),
  R('GET', '/api/admin/play/posts', handleAdminPlayPosts, { session: true, role: 'admin', rate: 'normal' }),
  R('GET', '/api/admin/play/comments', handleAdminPlayComments, { session: true, role: 'admin', rate: 'normal' }),
  R('GET', '/api/admin/play/post/:id', handleAdminPlayPostDetail, { session: true, role: 'admin', rate: 'normal', a: p => [p[4]] }),
  R('DELETE', '/api/admin/play/post/:id', handleAdminDeletePlayPost, { session: true, role: 'write', rate: 'admin_write', a: p => [p[4]] }),
  R('DELETE', '/api/admin/play/comment/:id', handleAdminDeletePlayComment, { session: true, role: 'write', rate: 'admin_write', a: p => [p[4]] }),

  // ---- 广场 ----
  R('GET', '/api/play/posts', handlePlayListPosts, { rate: 'normal', session: 'optional', key: true }),
  R('POST', '/api/play/posts', handlePlayCreatePost, { session: true, authMsg: '请先登录', rate: 'play_write' }),
  R('GET', '/api/play/my-sites', handlePlayMySites, { rate: 'normal', session: true, authMsg: '请先登录', key: true }),
  R('GET', '/api/play/feed', handlePlayFeed, { rate: 'normal', session: true, authMsg: '请先登录', key: true }),
  R('POST', '/api/play/follow', handlePlayFollow, { session: true, authMsg: '请先登录', rate: 'play_write' }),
  R('DELETE', '/api/play/follow/:uid', handlePlayUnfollow, { session: true, authMsg: '请先登录', rate: 'play_write', a: p => [p[3]] }),
  R('DELETE', '/api/play/comments/:id', handlePlayDeleteComment, { session: true, authMsg: '请先登录', rate: 'play_write', a: p => [p[3]] }),
  R('GET', '/api/play/posts/:id/comments', handlePlayListComments, { key: true, a: p => [p[3]] }),
  R('POST', '/api/play/posts/:id/comments', handlePlayCreateComment, { session: true, authMsg: '请先登录', rate: 'play_comment', a: p => [p[3]] }),
  R('POST', '/api/play/posts/:id/like', handlePlayLike, { session: true, authMsg: '请先登录', rate: 'play_write', a: p => [p[3]] }),
  R('DELETE', '/api/play/posts/:id/like', handlePlayUnlike, { session: true, authMsg: '请先登录', rate: 'play_write', a: p => [p[3]] }),
  R('GET', '/api/play/posts/:id', handlePlayPostDetail, { rate: 'normal', session: 'optional', a: p => [p[3]] }),
  R('DELETE', '/api/play/posts/:id', handlePlayDeletePost, { session: true, authMsg: '请先登录', rate: 'play_write', a: p => [p[3]] }),
  R('GET', '/api/play/profile/:id', handlePlayGetProfile, { rate: 'normal', session: 'optional', key: true, a: p => [p[3]] }),
  R('GET', '/api/play/profile/:id/posts', handlePlayProfilePosts, { rate: 'normal', session: 'optional', key: true, a: p => [p[3]] }),
  R('GET', '/api/play/profile/:id/following', handlePlayFollowList, { a: p => [p[3], 'following'] }),
  R('GET', '/api/play/profile/:id/followers', handlePlayFollowList, { a: p => [p[3], 'followers'] }),

  // ---- 公开站点访问 ----
  R('GET', '/s/:slug', handleServeSite, { rate: ['site_read', 'site_read_site'], a: p => [p[1]] }),
  R('GET', '/md/:slug', handleServeSite, { rate: ['site_read', 'site_read_site'], a: p => [p[1]] }),
  R('GET', '/p/:slug', handleServeProject, { rate: ['site_read', 'site_read_site'], a: p => [p[1], ''] }),
  R('HEAD', '/p/:slug', handleServeProject, { rate: ['site_read', 'site_read_site'], a: p => [p[1], ''] }),
  R('GET', '/p/:slug/:path*', handleServeProject, { rate: ['site_read', 'site_read_site'], a: p => [p[1], p.slice(2).join('/')] }),
  R('HEAD', '/p/:slug/:path*', handleServeProject, { rate: ['site_read', 'site_read_site'], a: p => [p[1], p.slice(2).join('/')] }),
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

export async function checkRole(request, env, route, method, corsHeaders) {
  if (!route.role) return null;
  const need = typeof route.role === 'function' ? route.role(method) : route.role;
  if (!need) return null;
  // 身份由闸门链统一解析并绑定，这里只读上下文，避免第二次凭证校验。
  const role = adminRoleFor(getRequestUid(request), env);
  if (need === 'admin' && role !== null) return null;
  if (need === 'write' && role === 'write') return null;
  return jsonResp({
    error: role === 'readonly' ? '只读管理员仅可查看，不能执行写操作' : 'Admin only',
  }, 403, corsHeaders);
}

export { notFound };
