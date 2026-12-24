/* 暖阳伴 · 服务地址自动配置 V19
 * 数据面：三端全部直连 Supabase 公网（任何网络都可用，无需同一 WiFi / 隧道）
 * 辅助面：Socket.IO 推送、护理 PDA、耗材等仍走局域网服务，可在 ⚙ 中手动覆盖
 *
 * 手动覆盖（localStorage）：
 *   nyb_server_host = 电脑局域网 IP（如 192.168.1.5），覆盖自动探测的主机名
 */
(function(){
  var host = location.hostname || 'localhost';
  var ua = navigator.userAgent || '';
  var isApp = !!window.Capacitor || /;\s*wv\)|\bCapacitor\b/i.test(ua);
  var isLan = /^192\.168\./.test(host) || /^10\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host);
  var isLocal = host === 'localhost' || host === '127.0.0.1' || isLan;

  /* 手动覆盖：用户可在设置里填电脑局域网 IP */
  var overrideHost = '';
  try{ overrideHost = String(localStorage.getItem('nyb_server_host') || '').trim(); }catch(e){}
  var auxHost = overrideHost || host;

  // Supabase 云端数据库（跨端数据同步 + Realtime 推送）——公网，永久可用
  var supabase = {
    url: 'https://ktfszowtrlgpkcsufdir.supabase.co',
    key: 'sb_publishable_yEoFStELPzDkTid5ihEBMA_umPCRyG9'
  };
  // 辅助服务：局域网自建（Socket.IO 推送 / 护理 PDA / 耗材 / 员工管理）
  var aux = {
    edge: 'http://' + auxHost + ':3100',
    care: 'http://' + auxHost + ':3200',
    push: 'http://' + auxHost + ':3000',
    web:  'http://' + auxHost + ':8123'
  };
  // LLM 统一走服务端代理，前端不持有任何模型供应商 Key
  var llm = {
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    apiKey: '',
    keyVersion: 5,
    // 公网代理（Supabase Edge Function）——App 在任何网络下都能用小暖
    proxy: 'https://ktfszowtrlgpkcsufdir.supabase.co/functions/v1/llm-chat'
  };

  /* mode 语义修正（V19）：
   *   data  —— 永远 supabase（公网直连）
   *   aux   —— 只有在本机/局域网访问网页时才有意义；APP 内不依赖它
   */
  window.NYB_CONFIG = {
    mode: isApp ? 'app' : (isLocal ? 'local' : 'remote'),
    dataSource: 'supabase',
    supabase: supabase,
    llm: llm,
    llmProxy: llm.proxy,
    // 兼容旧字段名
    edge: aux.edge, care: aux.care, push: aux.push, web: aux.web,
    aux: aux,
    auxAvailable: !isApp,
    serverHost: auxHost
  };
})();
