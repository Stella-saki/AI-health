/* 暖阳 · 多版本 APK 构建脚本
 * 用法：node scripts/build-app.js user       → 暖阳伴（老人 + 子女）
 *       node scripts/build-app.js volunteer  → 暖阳志愿者（staff.html）
 * 说明：暖阳社区仅电脑端使用，不打包 App
 */
const fs = require('fs');
const p = require('path');
const { execSync } = require('child_process');

let type = process.argv[2];
if(type === 'staff') type = 'volunteer';
if(!['user','volunteer'].includes(type)){
  console.error('用法: node scripts/build-app.js <user|volunteer>');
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

// 版本专属页面：暖阳伴 = 老人端 + 子女端；暖阳志愿者 = 任务台
const pages = {
  user:      ['index.html','elder.html','family.html'],
  volunteer: ['index.html','staff.html']
};
pages[type].forEach(f => fs.copyFileSync(f, p.join(dist, f)));

// 注入 APP_TYPE（index.html 据此分流入口）
const appType = type === 'user' ? 'companion' : 'volunteer';
fs.writeFileSync(p.join(dist, 'app-type.js'), `window.APP_TYPE='${appType}';\n`);

// 切换 Capacitor 配置（appId / appName）
console.log('[2/5] 切换 Capacitor 配置…');
const appMeta = type === 'user'
  ? { appId:'com.nuanyangban.user', appName:'暖阳伴' }
  : { appId:'com.nuanyangban.staff', appName:'暖阳志愿者' };
const cfgPath = 'capacitor.config.json';
const origCfg = fs.readFileSync(cfgPath, 'utf8');
const cfg = JSON.parse(origCfg);
cfg.appId = appMeta.appId;
cfg.appName = appMeta.appName;
fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n');

// Android 工程的 applicationId 决定「是不是同一个 App」，两个版本必须是不同 ID 才能同时安装
const gradlePath = p.join(ROOT, 'android', 'app', 'build.gradle');
const stringsPath = p.join(ROOT, 'android', 'app', 'src', 'main', 'res', 'values', 'strings.xml');
const origGradle = fs.readFileSync(gradlePath, 'utf8');
const origStrings = fs.readFileSync(stringsPath, 'utf8');

try {
  console.log('[3/5] Capacitor Sync…');
  execSync('npx cap sync android', {stdio:'inherit', env: process.env});

  fs.writeFileSync(gradlePath, origGradle.replace(/applicationId "[^"]*"/, `applicationId "${appMeta.appId}"`));
  fs.writeFileSync(stringsPath, origStrings.replace(/<string name="app_name">[^<]*<\/string>/, `<string name="app_name">${appMeta.appName}</string>`));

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
  // 恢复原始配置与 Android 工程文件
  fs.writeFileSync(cfgPath, origCfg);
  fs.writeFileSync(gradlePath, origGradle);
  fs.writeFileSync(stringsPath, origStrings);
  console.log('已恢复 capacitor.config.json / build.gradle / strings.xml');
}
