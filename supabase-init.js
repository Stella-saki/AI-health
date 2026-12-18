/* ============================================================
 * 暖阳伴 · Supabase 客户端初始化
 * 顺序：在所有业务脚本之前引入（<script src>）
 * 依赖：window.NYB_CONFIG.supabase 必须先由 deploy-config.js 写入
 * 降级：如果 CDN 加载失败或凭据缺失，window.SUPABASE = undefined
 * ============================================================ */
(function(){
  'use strict';

  // 读取配置（deploy-config.js 已注入 window.NYB_CONFIG）
  var cfg = (window.NYB_CONFIG && window.NYB_CONFIG.supabase) || {};
  var url = cfg.url || '';
  var key = cfg.key || '';

  if(!url || !key){
    console.warn('[SUPABASE] 缺少 URL 或 Anon Key，云端功能已禁用');
    window.SUPABASE = null;
    window.SUPABASE_READY = false;
    return;
  }

  // 动态加载 supabase-js v2（ES Module UMD 构建 → 暴露全局 window.supabase）
  function loadSupabase(cb){
    if(window.supabase){ cb(); return; }
    var s = document.createElement('script');
    // 跟随 v2 最新版：v2.45.4 不支持 sb_publishable_ 新格式 Key 的 Realtime 鉴权
    s.src = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.min.js';
    s.onload = cb;
    s.onerror = function(){ console.error('[SUPABASE] CDN 加载失败'); window.SUPABASE = null; window.SUPABASE_READY = false; };
    document.head.appendChild(s);
  }

  loadSupabase(function(){
    try{
      window.SUPABASE = window.supabase.createClient(url, key, {
        auth: {
          persistSession: true,       // 员工会话保存在浏览器，刷新后自动恢复
          autoRefreshToken: true,     // access token 到期前自动刷新
          detectSessionInUrl: true
        },
        realtime: { params: { eventsPerSecond: 2 } }  // 限流防抖，弱网下防超时
      });
      window.SUPABASE_READY = true;
      console.log('[SUPABASE] 客户端已就绪 →', url.replace(/^https?:\/\//, ''));
    }catch(e){
      console.error('[SUPABASE] 初始化失败：', e.message);
      window.SUPABASE = null;
      window.SUPABASE_READY = false;
    }
  });
})();
