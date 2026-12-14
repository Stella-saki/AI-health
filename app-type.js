/* 本地预览默认展示三端总入口；
 * 打包时由 scripts/build-app.js 覆盖为 window.APP_TYPE='companion' 或 'volunteer'。
 * 也可用 index.html?app=companion|community|volunteer 直接预览某一端。 */
window.APP_TYPE = window.APP_TYPE || null;
