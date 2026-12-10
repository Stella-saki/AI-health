/* 暖阳伴 · 多版本 APK 构建脚本
 * 用法：node scripts/build-app.js user    → 暖阳伴·用户版
 *       node scripts/build-app.js staff   → 暖阳伴·员工版
 */
const fs = require('fs');
const p = require('path');
const { execSync } = require('child_process');

const type = process.argv[2];
if(!['user','staff'].includes(type)){
  console.error('用法: node scripts/build-app.js <user|staff>');
  process.exit(1);
}

const ROOT = p.resolve(__dirname, '..');
process.chdir(ROOT);

const dist = 'dist';
console.log(`[1/5] 清理 dist 并复制 ${type} 版资源…`);
fs.rmSync(dist, {recursive:true, force:true});
fs.mkdirSync(dist, {recursive:true});

// 公共文件（所有版本都需要）
const common = ['deploy-config.js','db.js','supabase-init.js','safetyRules.js','echarts.min.js'];
common.forEach(f => fs.copyFileSync(f, p.join(dist, f)));

// 版本专属页面
const pages = {
  user:  ['index.html','elder.html','family.html'],
  staff: ['index.html','pda.html','care-pda.html']
};
pages[type].forEach(f => fs.copyFileSync(f, p.join(dist, f)));

// 注入 APP_TYPE（index.html 据此分流入口）
fs.writeFileSync(p.join(dist, 'app-type.js'), `window.APP_TYPE='${type}';\n`);

// 切换 Capacitor 配置（appId / appName）
console.log('[2/5] 切换 Capacitor 配置…');
const cfgPath = 'capacitor.config.json';
const origCfg = fs.readFileSync(cfgPath, 'utf8');
const cfg = JSON.parse(origCfg);
if(type === 'user'){
  cfg.appId = 'com.nuanyangban.user';
  cfg.appName = '暖阳伴·用户版';
} else {
  cfg.appId = 'com.nuanyangban.staff';
  cfg.appName = '暖阳伴·员工版';
}
fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n');

try {
  console.log('[3/5] Capacitor Sync…');
  execSync('npx cap sync android', {stdio:'inherit', env: process.env});

  console.log('[4/5] Gradle 打包…');
  execSync('.\\gradlew.bat assembleDebug --console=plain', {
    stdio:'inherit',
    cwd: p.join(ROOT, 'android'),
    env: Object.assign({}, process.env, { JAVA_HOME: 'D:\\Android Studio\\jbr' })
  });

  console.log('[5/5] 输出 APK…');
  const apkSrc = p.join(ROOT, 'android','app','build','outputs','apk','debug','app-debug.apk');
  const apkDir = p.join(ROOT, 'apk');
  fs.mkdirSync(apkDir, {recursive:true});
  const apkDst = p.join(apkDir, `nuanyangban-${type}-debug.apk`);
  fs.copyFileSync(apkSrc, apkDst);
  const stat = fs.statSync(apkDst);
  console.log(`\n✓ ${type} 版打包成功: ${apkDst} (${(stat.size/1024/1024).toFixed(1)}MB)`);
} finally {
  // 恢复原始 Capacitor 配置
  fs.writeFileSync(cfgPath, origCfg);
  console.log('已恢复原始 capacitor.config.json');
}
