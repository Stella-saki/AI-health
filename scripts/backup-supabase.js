/* P0 · Supabase 数据备份脚本
 * 通过 REST 导出全部业务表到 backups/<时间戳>/ 目录（JSON）
 * 用法：node scripts/backup-supabase.js
 * 可用环境变量 SUPABASE_URL / SUPABASE_KEY 覆盖 deploy-config.js 中的配置
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const cfgText = fs.readFileSync(path.join(ROOT, 'deploy-config.js'), 'utf8');
const url = process.env.SUPABASE_URL || (cfgText.match(/url:\s*'([^']+)'/) || [])[1];
const key = process.env.SUPABASE_KEY || (cfgText.match(/key:\s*'([^']+)'/) || [])[1];
if(!url || !key){ console.error('未找到 Supabase 配置'); process.exit(1); }

const TABLES = ['elders','alerts','daily_records','care_tasks','volunteers',
  'work_orders','medications','emergency_events','care_staff','orgs','profiles'];

const stamp = new Date().toISOString().replace(/[-:]/g,'').replace('T','_').slice(0,15);
const outDir = path.join(ROOT, 'backups', stamp);
fs.mkdirSync(outDir, { recursive: true });

(async () => {
  const manifest = { url, stamp, tables: {} };
  for(const t of TABLES){
    try{
      const r = await fetch(`${url}/rest/v1/${t}?select=*`, {
        headers: { apikey: key, Authorization: 'Bearer ' + key }
      });
      if(!r.ok){
        manifest.tables[t] = { error: `HTTP ${r.status}` };
        console.log(`  跳过 ${t}（HTTP ${r.status}，可能尚未建表）`);
        continue;
      }
      const rows = await r.json();
      fs.writeFileSync(path.join(outDir, t + '.json'), JSON.stringify(rows, null, 2));
      manifest.tables[t] = { rows: rows.length };
      console.log(`  ✓ ${t}: ${rows.length} 行`);
    }catch(e){
      manifest.tables[t] = { error: e.message };
      console.log(`  ✗ ${t}: ${e.message}`);
    }
  }
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  console.log(`\n备份完成: ${outDir}`);
})();
