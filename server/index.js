/* 养老院健康陪伴系统 —— Socket.IO 跨设备推送服务
 *
 * 本地启动：cd server && npm install && npm start   （默认 http://localhost:3000）
 * 公网部署：仓库根目录已含 render.yaml，可在 Render 一键部署，得到 https://xxx.onrender.com
 * 各端在页面「设置 → 跨设备推送服务器」填入该地址即可实时互推。
 */
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

// 本地开发：自动读取根目录 .env（已在 .gitignore 中，密钥不会入库；Render 用平台环境变量）
try{
  const fs = require('fs');
  const envFile = require('path').join(__dirname, '..', '.env');
  if(fs.existsSync(envFile)){
    fs.readFileSync(envFile, 'utf8').split(/\r?\n/).forEach(line => {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if(m && !process.env[m[1]]) process.env[m[1]] = m[2];
    });
  }
}catch(e){}

const app = express();
app.set('trust proxy', 1);
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } }); // 演示环境放开跨域

const ROOM_RE = /^[\w\u4e00-\u9fa5-]{1,64}$/; // 房间号白名单
// 需要转发的事件：紧急/SOS、关怀、工单、简报、护理派单、员工任务、体检安排
const EVENTS = ['emergency', 'care', 'order', 'report', 'nursing', 'task', 'checkup'];

app.get('/', (req, res) => {
  res.send('<meta charset="utf-8"><h2>暖阳伴 · Socket.IO 推送服务运行中</h2><p>在 H5 页面「设置」中把推送服务器填为本地址即可。</p>');
});
app.get('/healthz', (req, res) => res.json({ ok: true, ts: Date.now() }));

/* ===== P2 · DeepSeek 代理：API Key 只存服务端环境变量，绝不下发前端 ===== */
app.use(express.json({ limit: '256kb' }));
app.use('/api', (req, res, next) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.set('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  if(req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

const LLM_BASE = process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/v1';
const llmHits = new Map();          // IP → 时间戳数组（简单限流，P4 鉴权后可按用户限流）
const LLM_RATE_LIMIT = 30;          // 每 IP 每分钟 30 次
function llmRateOk(ip){
  const now = Date.now();
  const arr = (llmHits.get(ip) || []).filter(t => now - t < 60000);
  if(arr.length >= LLM_RATE_LIMIT){ llmHits.set(ip, arr); return false; }
  arr.push(now); llmHits.set(ip, arr); return true;
}

app.get('/api/llm/health', (req, res) => {
  res.json({ ok: true, keyConfigured: !!process.env.DEEPSEEK_API_KEY });
});

app.post('/api/llm/chat', async (req, res) => {
  const key = process.env.DEEPSEEK_API_KEY;
  if(!key) return res.status(503).json({ error: { message: 'DEEPSEEK_API_KEY 未配置，请在服务端设置环境变量' } });
  if(!llmRateOk(req.ip)) return res.status(429).json({ error: { message: '请求过于频繁，请稍后再试' } });
  const body = req.body || {};
  if(!Array.isArray(body.messages) || !body.messages.length){
    return res.status(400).json({ error: { message: 'messages 不能为空' } });
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);
  try{
    const upstream = await fetch(LLM_BASE + '/chat/completions', {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify({
        model: body.model || 'deepseek-chat',
        messages: body.messages,
        temperature: body.temperature,
        max_tokens: body.max_tokens,
        stream: false
      })
    });
    const text = await upstream.text();
    res.status(upstream.status).type('application/json').send(text);
  }catch(e){
    res.status(502).json({ error: { message: '上游模型服务不可用: ' + (e && e.message) } });
  }finally{
    clearTimeout(timer);
  }
});

io.on('connection', (socket) => {
  console.log('已连接：' + socket.id);

  // 加入房间（各端加入同一房间，如 wangyeye_001）
  socket.on('join', (room) => {
    if (typeof room === 'string' && ROOM_RE.test(room)) {
      socket.join(room);
      socket.emit('joined', room);
      console.log(socket.id + ' 加入房间 ' + room);
    }
  });

  // 统一转发：把事件发给房间内其他人（不含发送者本人，避免自己弹自己的通知）
  EVENTS.forEach((name) => {
    socket.on(name, (room, payload) => {
      if (typeof room === 'string' && ROOM_RE.test(room) && payload && typeof payload === 'object') {
        socket.to(room).emit(name, payload);
        console.log('转发 ' + name + ' → 房间 ' + room);
      }
    });
  });

  socket.on('disconnect', () => console.log('已断开：' + socket.id));
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log('推送服务已启动，端口 ' + PORT));
