/* 养老院健康陪伴系统 —— 极简 Socket.IO 跨设备推送服务
 *
 * 启动：npm install express socket.io && node server.js
 * 老人端与家属端在页面"设置"里把"跨设备推送服务器"填成本服务地址即可
 *   - 同机演示：      http://localhost:3000
 *   - 两台设备演示：  http://<本机局域网IP>:3000 （如 http://192.168.1.5:3000）
 *   - 公网演示：      把本文件部署到 Render/Railway 等平台后填写公网地址
 */
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } }); // 演示环境放开跨域

const ROOM_RE = /^[\w\u4e00-\u9fa5-]{1,64}$/; // 房间号白名单

app.get('/', (req, res) => {
  res.send('<meta charset="utf-8"><h2>Socket.IO 推送服务运行中</h2><p>请在 H5 页面"设置"中把推送服务器填为本地址。房间示例：wangyeye_001</p>');
});

io.on('connection', (socket) => {
  console.log('已连接：' + socket.id);

  // 加入房间（老人端与家属端加入同一房间，如 wangyeye_001）
  socket.on('join', (room) => {
    if (typeof room === 'string' && ROOM_RE.test(room)) {
      socket.join(room);
      socket.emit('joined', room);
      console.log(socket.id + ' 加入房间 ' + room);
    }
  });

  // 紧急事件：转发给房间内其他人（不含发送者本人，避免老人端自己弹警报）
  socket.on('emergency', (room, payload) => {
    if (typeof room === 'string' && ROOM_RE.test(room) && payload && typeof payload === 'object') {
      socket.to(room).emit('emergency', payload);
      console.log('警报转发 → 房间 ' + room + ' 事件码 ' + (payload.code || '?'));
    }
  });

  // 机构端下发语音关怀：转发给房间内其他人（不含发送者本人）
  socket.on('care', (room, payload) => {
    if (typeof room === 'string' && ROOM_RE.test(room) && payload && typeof payload === 'object') {
      socket.to(room).emit('care', payload);
      console.log('关怀下发 → 房间 ' + room + '：' + (payload.text || '').slice(0, 30));
    }
  });

  // 生活服务工单：老人语音叫单 / 家属代下单 → 转发给房间内其他人（联合后台工单池、家属端）
  socket.on('order', (room, payload) => {
    if (typeof room === 'string' && ROOM_RE.test(room) && payload && typeof payload === 'object') {
      socket.to(room).emit('order', payload);
      console.log('工单流转 → 房间 ' + room + ' 工单号 ' + (payload.code || '?') + ' 类型 ' + (payload.type || '?'));
    }
  });

  // AI 每日健康简报：机构生成后同步给家属端
  socket.on('report', (room, payload) => {
    if (typeof room === 'string' && ROOM_RE.test(room) && payload && typeof payload === 'object') {
      socket.to(room).emit('report', payload);
      console.log('简报同步 → 房间 ' + room + ' 老人 ' + (payload.elderName || '?'));
    }
  });

  // 护理派单：机构老人提出需求，护士站派单后同步给家属端
  socket.on('nursing', (room, payload) => {
    if (typeof room === 'string' && ROOM_RE.test(room) && payload && typeof payload === 'object') {
      socket.to(room).emit('nursing', payload);
      console.log('护理派单 → 房间 ' + room + ' 类型 ' + (payload.type || '?'));
    }
  });

  socket.on('disconnect', () => console.log('已断开：' + socket.id));
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log('推送服务已启动：http://localhost:' + PORT));
