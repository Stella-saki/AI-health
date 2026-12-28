const http = require('http');
const fs = require('fs');
const path = require('path');

const publicFiles = new Set([
  'index.html', 'elder.html', 'family.html', 'admin.html', 'staff.html',
  'pda.html', 'nurse.html', 'care-pda.html', 'handover.html', 'consumables.html',
  'safetyRules.js', 'echarts.min.js', 'deploy-config.js', 'db.js', 'business.js','ui.css','ui.js',
  'supabase-init.js', 'institution-monitor.js', 'app-type.js',
  'vendor/supabase-js.min.js',
]);
const mime = { '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8' };
const port = Number(process.env.STATIC_PORT || 8123);

const server = http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    return res.end();
  }
  let name;
  try {
    const pathname = decodeURIComponent(req.url.split('?')[0]);
    name = pathname === '/' ? 'index.html' : pathname.slice(1);
  } catch {
    res.writeHead(400);
    return res.end('Malformed URL');
  }
  if (!publicFiles.has(name)) {
    res.writeHead(404);
    return res.end('Not found');
  }
  fs.readFile(path.join(__dirname, name), (err, contents) => {
    if (err) {
      res.writeHead(err.code === 'ENOENT' ? 404 : 500);
      return res.end();
    }
    res.writeHead(200, {
      'Content-Type': mime[path.extname(name)],
      'Content-Length': contents.length,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-cache',
    });
    res.end(req.method === 'HEAD' ? undefined : contents);
  });
});

server.on('error', err => {
  console.error('[static] 启动失败（端口 %s）：%s', port, err.message);
  process.exitCode = 1;
});
server.listen(port, () => console.log('[static] http://localhost:' + port));
