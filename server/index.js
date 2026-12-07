/* 养老院健康陪伴系统 —— Socket.IO 跨设备推送服务
 *
 * 本地启动：cd server && npm install && npm start   （默认 http://localhost:3000）
 * 公网部署：仓库根目录已含 render.yaml，可在 Render 一键部署，得到 https://xxx.onrender.com
 * 各端在页面「设置 → 跨设备推送服务器」填入该地址即可实时互推。
 */
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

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
