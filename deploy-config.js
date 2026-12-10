/* 暖阳伴 · 服务地址自动配置
 * 本地/局域网：自动指向当前主机的 3100/3200/3000
 * 公网/App：自动指向 Render 公网服务
 * 各页面仍可在 ⚙ 中手动覆盖（localStorage 优先）
 */
(function(){
  var host = location.hostname || 'localhost';
  var ua = navigator.userAgent || '';
  var isApp = !!window.Capacitor || /;\s*wv\)|\bCapacitor\b/i.test(ua);
  var isLan = /^192\.168\./.test(host) || /^10\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host);
  var isLocal = host === 'localhost' || host === '127.0.0.1' || isLan;
  // Supabase 云端数据库（跨端数据同步 + Realtime 推送）
  var supabase = {
    url: 'https://ktfszowtrlgpkcsufdir.supabase.co',
    key: 'sb_publishable_yEoFStELPzDkTid5ihEBMA_umPCRyG9'
  };
  var cloud = {
    edge: 'https://nuanyangban-edge.onrender.com',
    care: 'https://nuanyangban-care.onrender.com',
    push: 'https://nuanyangban-push.onrender.com',
    web: 'https://nuanyangban-web.onrender.com'
  };
  // 通义千问大模型（老人端 AI 陪伴"小暖"）
  var llm = {
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-turbo',
    apiKey: 'sk-ws-H.XLEYRYI.Sa44.MEYCIQCWmLQoCopXCsPvgEIhwUovQCw_ddInVmIILpP-13TaxAIhAPi-txW_E8sgy2gzDnxCIBXJDZLKBhn44W1-GGveAil-',
    keyVersion: 2
  };
  window.NYB_CONFIG = (isApp || !isLocal)
    ? { mode:'cloud', edge:cloud.edge, care:cloud.care, push:cloud.push, web:cloud.web, supabase:supabase, llm:llm }
    : { mode:'local', edge:'http://' + host + ':3100', care:'http://' + host + ':3200', push:'http://' + host + ':3000', web:(host === 'localhost' ? 'http://localhost:8123' : 'http://' + host + ':8123'), supabase:supabase, llm:llm };
})();
