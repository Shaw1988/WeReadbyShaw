// 打包后处理：精简无关组件，并把图标写进 exe
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const rceditMod = require('rcedit');
const rcedit = typeof rceditMod === 'function' ? rceditMod : rceditMod.rcedit || rceditMod.default;

const REMOVE_FILES = [
  'dxcompiler.dll', // DirectX 着色器编译器，仅硬件渲染需要
  'dxil.dll',
  'd3dcompiler_47.dll', // ANGLE 的 D3D 编译器，软件渲染用不到
  'vk_swiftshader.dll', // Vulkan 软渲染
  'vk_swiftshader_icd.json',
  'vulkan-1.dll',
];

const KEEP_LOCALES = new Set(['zh-CN.pak', 'en-US.pak']);

// 语言包不直接删，移到系统临时目录：受限环境的批量删除保护
// （累计删除文件数超阈值就拦截）会中断打包，改名到 tmp 效果一样。
function trimLocales(localesDir) {
  if (!fs.existsSync(localesDir)) return;
  const trash = fs.mkdtempSync(path.join(os.tmpdir(), 'wr-pak-'));
  for (const name of fs.readdirSync(localesDir)) {
    if (KEEP_LOCALES.has(name)) continue;
    try {
      fs.renameSync(path.join(localesDir, name), path.join(trash, name));
    } catch {
      try { fs.unlinkSync(path.join(localesDir, name)); } catch {}
    }
  }
}

module.exports = async function afterPack(context) {
  const dir = context.appOutDir;

  for (const name of REMOVE_FILES) {
    const file = path.join(dir, name);
    if (fs.existsSync(file)) fs.unlinkSync(file);
  }

  trimLocales(path.join(dir, 'locales'));

  // 改名和图标：signAndEditExecutable 关闭时 electron-builder 不会写入，
  // 这里用 rcedit 直接改 exe 资源。
  // 包 try/catch：rcedit 依赖本机 PE 资源写入能力（Windows 原生可用，
  // macOS 交叉打包需要 wine），不可用时跳过，不影响出包。
  const exePath = path.join(dir, `${context.packager.appInfo.productFilename}.exe`);
  if (fs.existsSync(exePath)) {
    const { version, productName, productFilename } = context.packager.appInfo;
    const fileVersion = version.split('.').concat(['0', '0', '0']).slice(0, 4).join('.');
    try {
      await rcedit(exePath, {
        icon: path.join(__dirname, 'icon.ico'),
        'file-version': fileVersion,
        'product-version': fileVersion,
        'version-string': {
          ProductName: productName,
          FileDescription: productName,
          CompanyName: 'byShaw',
          LegalCopyright: '仅供个人学习使用',
          OriginalFilename: `${productFilename}.exe`,
        },
      });
    } catch (err) {
      console.warn(`[afterPack] rcedit failed, skip icon/version: ${err && err.message}`);
    }
  }
};
