/* 暖阳 · 多版本 APK 构建脚本
 * 用法：node scripts/build-app.js user       → 暖阳伴（老人 + 子女，橙色「暖」图标）
 *       node scripts/build-app.js volunteer  → 暖阳志愿者（staff.html，绿色「志」图标）
 *       node scripts/build-app.js admin      → 暖阳员工端（admin/nurse，蓝色「管」图标）
 */
const fs = require('fs');
const p = require('path');
const { execSync } = require('child_process');

let type = process.argv[2];
if(type === 'staff') type = 'volunteer';
if(!['user','volunteer','admin'].includes(type)){
  console.error('用法: node scripts/build-app.js <user|volunteer|admin>');
  process.exit(1);
}

const ROOT = p.resolve(__dirname, '..');
process.chdir(ROOT);

const dist = 'dist';
console.log(`[1/5] 清理 dist 并复制 ${type} 版资源…`);
fs.rmSync(dist, {recursive:true, force:true});
fs.mkdirSync(dist, {recursive:true});

// 公共文件（所有版本都需要）
const common = ['deploy-config.js','db.js','business.js','ui.css','ui.js','supabase-init.js','institution-monitor.js','safetyRules.js','echarts.min.js'];
common.forEach(f => { if(fs.existsSync(f)) fs.copyFileSync(f, p.join(dist, f)); });
// 本地 Supabase SDK（避免 App / 离线时等 CDN）
if(fs.existsSync('vendor')) fs.cpSync('vendor', p.join(dist, 'vendor'), { recursive: true });

// 版本专属页面：暖阳伴 = 老人端 + 子女端；暖阳志愿者 = 任务台；员工端 = 机构后台
const pages = {
  user:      ['index.html','elder.html','family.html'],
  volunteer: ['index.html','staff.html'],
  admin:     ['index.html','admin.html','nurse.html']
};
pages[type].forEach(f => fs.copyFileSync(f, p.join(dist, f)));

// 注入 APP_TYPE（index.html 据此分流入口）
const appType = type === 'user' ? 'companion' : (type === 'volunteer' ? 'volunteer' : 'community');
fs.writeFileSync(p.join(dist, 'app-type.js'), `window.APP_TYPE='${appType}';\n`);

// 切换 Capacitor 配置（appId / appName）
console.log('[2/5] 切换 Capacitor 配置…');
const APP_META = {
  user:      { appId:'com.nuanyangban.user',  appName:'暖阳伴',      icon:'user' },
  volunteer: { appId:'com.nuanyangban.staff', appName:'暖阳志愿者',  icon:'volunteer' },
  admin:     { appId:'com.nuanyangban.admin', appName:'暖阳员工端',  icon:'admin' }
};
const appMeta = APP_META[type];

/* 替换三端图标（颜色 + 文字区分，桌面上一眼可辨） */
function applyIcons(variant){
  const src = p.join(ROOT, 'assets', 'icons', variant);
  const resDir = p.join(ROOT, 'android', 'app', 'src', 'main', 'res');
  if(!fs.existsSync(src)){ console.warn('  ! 图标目录不存在，跳过:', src); return null; }
  const mipmaps = ['mipmap-mdpi','mipmap-hdpi','mipmap-xhdpi','mipmap-xxhdpi','mipmap-xxxhdpi'];
  mipmaps.forEach(folder => {
    const from = p.join(src, folder), to = p.join(resDir, folder);
    if(!fs.existsSync(from) || !fs.existsSync(to)) return;
    ['ic_launcher.png','ic_launcher_round.png','ic_launcher_foreground.png'].forEach(f => {
      const fp = p.join(from, f);
      if(fs.existsSync(fp)){
        const target = p.join(to,f);
        if(fs.existsSync(target)) savedIcons.set(target,fs.readFileSync(target));
        fs.copyFileSync(fp,target);
      }
    });
  });
  // 自适应图标背景色
  const colorFile = p.join(src, 'colors_snippet.txt');
  const bgFile = p.join(resDir, 'values', 'ic_launcher_background.xml');
  if(fs.existsSync(colorFile) && fs.existsSync(bgFile)){
    const color = fs.readFileSync(colorFile, 'utf8').trim();
    const orig = fs.readFileSync(bgFile, 'utf8');
    fs.writeFileSync(bgFile, orig.replace(/#[0-9A-Fa-f]{6}/, color));
    console.log('  ✓ 图标已切换:', variant, color);
    return { bgFile, orig };
  }
  return null;
}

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

let iconRestore = null;
const savedIcons = new Map();
try {
  console.log('[3/5] Capacitor Sync…');
  execSync('npx cap sync android', {stdio:'inherit', env: process.env});

  // 三端图标区分（sync 不会覆盖 mipmap，但放在 sync 后最保险）
  iconRestore = applyIcons(appMeta.icon);

  // Capacitor 9 默认 compileSdk 37 + AndroidX 太新（core 1.19.1 要 37）
  // 降级：compileSdk 34 + 配套 AndroidX 版本（AGP 8.7.3 + Java 17 兼容）
  const varsPath = p.join(ROOT, 'android', 'variables.gradle');
  let varsContent = fs.readFileSync(varsPath, 'utf8');
  varsContent = varsContent.replace(/compileSdkVersion\s*=\s*\d+/, 'compileSdkVersion = 35');
  varsContent = varsContent.replace(/targetSdkVersion\s*=\s*\d+/, 'targetSdkVersion = 35');
  varsContent = varsContent.replace(/androidxActivityVersion\s*=\s*'[^']+'/,     "androidxActivityVersion = '1.9.3'");
  varsContent = varsContent.replace(/androidxCoreVersion\s*=\s*'[^']+'/,        "androidxCoreVersion = '1.15.0'");
  varsContent = varsContent.replace(/androidxAppCompatVersion\s*=\s*'[^']+'/,    "androidxAppCompatVersion = '1.7.0'");
  varsContent = varsContent.replace(/androidxCoordinatorLayoutVersion\s*=\s*'[^']+'/, "androidxCoordinatorLayoutVersion = '1.2.0'");
  varsContent = varsContent.replace(/androidxFragmentVersion\s*=\s*'[^']+'/,     "androidxFragmentVersion = '1.8.2'");
  varsContent = varsContent.replace(/coreSplashScreenVersion\s*=\s*'[^']+'/,     "coreSplashScreenVersion = '1.0.1'");
  fs.writeFileSync(varsPath, varsContent);

  // Capacitor 9 强制 sourceCompatibility Java 21 → 改成 Java 17（两个文件都要改）
  const capBuildPath = p.join(ROOT, 'android', 'app', 'capacitor.build.gradle');
  let capBuild = fs.readFileSync(capBuildPath, 'utf8');
  capBuild = capBuild.replace(/VERSION_21/g, 'VERSION_17');
  fs.writeFileSync(capBuildPath, capBuild);

  // 关键！capacitor-cordova-android-plugins/build.gradle 也强制 Java 21
  const cordovaPluginsPath = p.join(ROOT, 'android', 'capacitor-cordova-android-plugins', 'build.gradle');
  if(fs.existsSync(cordovaPluginsPath)){
    let cb = fs.readFileSync(cordovaPluginsPath, 'utf8');
    cb = cb.replace(/VERSION_21/g, 'VERSION_17');
    fs.writeFileSync(cordovaPluginsPath, cb);
  }

  // 终极修复：@capacitor/android npm 包自身 build.gradle 硬编码 VERSION_21
  // node_modules 不会被 sync 覆盖，只在 npm install 时刷新
  const capCapGradle = p.join(ROOT, 'node_modules', '@capacitor', 'android', 'capacitor', 'build.gradle');
  const capCordovaGradle = p.join(ROOT, 'node_modules', '@capacitor', 'android', 'capacitor-cordova', 'build.gradle');
  [capCapGradle, capCordovaGradle].forEach(g => {
    if(fs.existsSync(g)){
      let c = fs.readFileSync(g, 'utf8');
      if(c.includes('\uFEFF')) c = c.slice(3); // strip UTF-8 BOM
      if(c.includes('VERSION_21')){
        c = c.replace(/VERSION_21/g, 'VERSION_17');
        fs.writeFileSync(g, c);
        console.log('  ✓ patched', p.relative(ROOT, g));
      }
    }
  });

  // sync 会覆盖 app/build.gradle → 重新加 packagingOptions + resolutionStrategy
  const appGradlePath = p.join(ROOT, 'android', 'app', 'build.gradle');
  let appGradle = fs.readFileSync(appGradlePath, 'utf8');
  if(!appGradle.includes('packagingOptions')){
    appGradle = appGradle.replace(/buildTypes \{[\s\S]*?\n    \}/, `buildTypes {
        release {
            minifyEnabled true
            proguardFiles getDefaultProguardFile('proguard-android-optimize.txt'), 'proguard-rules.pro'
        }
    }
    packagingOptions { pickFirst '**/kotlin/**'; pickFirst 'META-INF/*.kotlin_module'; exclude 'META-INF/DEPENDENCIES' }`);
  }
  if(!appGradle.includes('resolutionStrategy')){
    appGradle = appGradle.replace(/dependencies \{/, `dependencies {
    configurations.all { resolutionStrategy { force 'org.jetbrains.kotlin:kotlin-stdlib:1.8.22'; force 'org.jetbrains.kotlin:kotlin-stdlib-jdk7:1.8.22'; force 'org.jetbrains.kotlin:kotlin-stdlib-jdk8:1.8.22'; } }`);
  }
  fs.writeFileSync(appGradlePath, appGradle);

  // 停止旧 Gradle daemon，防止缓存错
  try { execSync('.\\gradlew.bat --stop', { stdio:'ignore', cwd: p.join(ROOT,'android') }); } catch(e){}

  fs.writeFileSync(gradlePath, origGradle.replace(/applicationId "[^"]*"/, `applicationId "${appMeta.appId}"`));
  fs.writeFileSync(stringsPath, origStrings.replace(/<string name="app_name">[^<]*<\/string>/, `<string name="app_name">${appMeta.appName}</string>`));

  console.log('[4/5] Gradle 打包…');
  execSync('.\\gradlew.bat assembleDebug --console=plain', {
    stdio:'inherit',
    cwd: p.join(ROOT, 'android'),
    // 必须用 Java 17（系统默认），不能用 Android Studio 自带的 JBR（可能是 Java 25 太新）
    env: Object.assign({}, process.env, { JAVA_HOME: 'D:\\develop' })
  });

  console.log('[5/5] 输出 APK…');
  const apkSrc = p.join(ROOT, 'android','app','build','outputs','apk','debug','app-debug.apk');
  const apkDir = p.join(ROOT, 'apk');
  fs.mkdirSync(apkDir, {recursive:true});
  const apkDst = p.join(apkDir, `nuanyangban-${type}${process.env.NYB_V20 ? "-v20" : ""}-debug.apk`);
  fs.copyFileSync(apkSrc, apkDst);
  const stat = fs.statSync(apkDst);
  console.log(`\n✓ ${type} 版打包成功: ${apkDst} (${(stat.size/1024/1024).toFixed(1)}MB)`);
} finally {
  // 恢复原始配置与 Android 工程文件
  fs.writeFileSync(cfgPath, origCfg);
  fs.writeFileSync(gradlePath, origGradle);
  fs.writeFileSync(stringsPath, origStrings);
  for(const [file,data] of savedIcons) fs.writeFileSync(file,data);
  if(iconRestore) fs.writeFileSync(iconRestore.bgFile, iconRestore.orig);
  console.log('已恢复 capacitor.config.json / build.gradle / strings.xml / 图标背景色');
}
