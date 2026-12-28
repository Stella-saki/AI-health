/* ============================================================
 * 暖阳伴 · Supabase 客户端初始化
 * 顺序：在所有业务脚本之前引入（<script src>）
 * 依赖：window.NYB_CONFIG.supabase 必须先由 deploy-config.js 写入
 * 加载顺序：本地 vendor/supabase-js.min.js → jsDelivr → unpkg
 *   （国内直连 jsDelivr 经常 8~15 秒，页面会来不及等待；本地文件优先）
 * 降级：如果所有地址都失败或凭据缺失，window.SUPABASE = undefined
 * ============================================================ */
(function(){
  'use strict';

  // 读取配置（deploy-config.js 已注入 window.NYB_CONFIG）
  var cfg = (window.NYB_CONFIG && window.NYB_CONFIG.supabase) || {};
  var url = cfg.url || '';
  var key = cfg.key || '';

  window.SUPABASE = window.SUPABASE || null;
  window.SUPABASE_READY = false;
  window.SUPABASE_LOAD_ERROR = '';

  // 供页面/数据层 await 的“就绪”信号；无论成功失败都会 resolve(false/true)
  var _resolveReady;
  window.SUPABASE_READY_PROMISE = new Promise(function(resolve){ _resolveReady = resolve; });
  function markReady(ok){
    window.SUPABASE_READY = !!ok;
    try{ _resolveReady(!!ok); }catch(e){}
  }

  if(!url || !key){
    window.SUPABASE_LOAD_ERROR = '缺少 Supabase URL 或 Anon Key';
    console.warn('[SUPABASE] ' + window.SUPABASE_LOAD_ERROR + '，云端功能已禁用');
    markReady(false);
    return;
  }

  if(window.__SUPABASE_INIT_STARTED){
    return;
  }
  window.__SUPABASE_INIT_STARTED = true;

  // 当前脚本所在目录，保证 index.html / staff.html / 子目录都能找到同一个 vendor
  var scriptEl = document.currentScript;
  var baseHref = (scriptEl && scriptEl.src) || (location.href.split('#')[0].split('?')[0]);
  var V = '20261223a';

  function localUrl(){
    try{ return new URL('vendor/supabase-js.min.js?v=' + V, baseHref).href; }
    catch(e){ return 'vendor/supabase-js.min.js?v=' + V; }
  }
  var CDN_URLS = [
    'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.121.0/dist/umd/supabase.min.js',
    'https://unpkg.com/@supabase/supabase-js@2.121.0/dist/umd/supabase.min.js'
  ];

  function createClient(){
    if(!window.supabase){
      window.SUPABASE_LOAD_ERROR = 'supabase-js 未加载成功';
      console.error('[SUPABASE] ' + window.SUPABASE_LOAD_ERROR);
      markReady(false);
      return;
    }
    try{
      const publicPage=/\/(elder|family|staff)\.html$/i.test(location.pathname);
      window.SUPABASE = window.supabase.createClient(url, key, {
        auth: {
          persistSession: !publicPage,       // 员工会话保存在浏览器，刷新后自动恢复
          autoRefreshToken: !publicPage,     // access token 到期前自动刷新
          detectSessionInUrl: !publicPage
        },
        realtime: { params: { eventsPerSecond: 2 } }  // 限流防抖，弱网下防超时
      });
      window.SUPABASE_LOAD_ERROR = '';
      console.log('[SUPABASE] 客户端已就绪 →', url.replace(/^https?:\/\//, ''));
      markReady(true);
    }catch(e){
      window.SUPABASE_LOAD_ERROR = e.message || String(e);
      console.error('[SUPABASE] 初始化失败：', window.SUPABASE_LOAD_ERROR);
      window.SUPABASE = null;
      markReady(false);
    }
  }

  function tryUrls(urls, index, onAllFailed){
    if(window.supabase){ createClient(); return; }
    if(index >= urls.length){ onAllFailed(); return; }
    var s = document.createElement('script');
    s.src = urls[index];
    s.async = true;
    var settled = false;
    var timer = setTimeout(function(){
      if(settled) return;
      settled = true;
      console.warn('[SUPABASE] 加载超时，尝试下一个地址：', urls[index]);
      try{ s.onload = s.onerror = null; s.remove(); }catch(e){}
      tryUrls(urls, index + 1, onAllFailed);
    }, index === 0 ? 8000 : 15000);
    s.onload = function(){
      if(settled) return;
      settled = true; clearTimeout(timer);
      if(window.supabase){ createClient(); }
      else { tryUrls(urls, index + 1, onAllFailed); }
    };
    s.onerror = function(){
      if(settled) return;
      settled = true; clearTimeout(timer);
      console.warn('[SUPABASE] 加载失败：', urls[index]);
      tryUrls(urls, index + 1, onAllFailed);
    };
    document.head.appendChild(s);
  }

  if(window.supabase){
    createClient();
  }else{
    tryUrls([localUrl()].concat(CDN_URLS), 0, function(){
      window.SUPABASE_LOAD_ERROR = '本地与 CDN 的 supabase-js 均加载失败（请检查网络或 vendor/supabase-js.min.js）';
      console.error('[SUPABASE] ' + window.SUPABASE_LOAD_ERROR);
      window.SUPABASE = null;
      markReady(false);
    });
  }
})();
