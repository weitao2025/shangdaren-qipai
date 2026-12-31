/**
 * 工程完整性静态检查（不需要微信开发者工具）
 * 运行：node tests/test-project-integrity.js
 *
 * 检查项：
 *  1. app.json 声明的每个页面都有 .js / .json / .wxml / .wxss 四件套；
 *  2. 所有 JSON 配置可解析；
 *  3. WXML 里 bindtap / bindtouchstart 绑定的事件处理函数在对应页面 JS 中真实存在；
 *  4. WXML 的 <view> / <text> / <canvas> 标签成对闭合；
 *  5. JS 中 require 的相对路径都存在；
 *  6. 全项目未使用联网 / 登录 / 支付 / 云开发 / 上报类 wx API（对应「纯离线、无充值」承诺）；
 *  7. 主包体积远小于 2MB（E-01 上限）。
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
let passed = 0;
let failed = 0;

function check(name, fn) {
  try {
    const detail = fn();
    passed++;
    console.log('  ✓ ' + name + (detail ? '（' + detail + '）' : ''));
  } catch (err) {
    failed++;
    console.log('  ✗ ' + name);
    console.log('    ' + (err && err.message ? err.message : err));
    process.exitCode = 1;
  }
}

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function listFiles(dir, exts, out) {
  out = out || [];
  fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).forEach(function (entry) {
    if (entry.name === 'node_modules' || entry.name === '.git') return;
    const rel = dir ? dir + '/' + entry.name : entry.name;
    if (entry.isDirectory()) listFiles(rel, exts, out);
    else if (exts.some(function (ext) { return entry.name.endsWith(ext); })) out.push(rel);
  });
  return out;
}

const appJson = JSON.parse(read('app.json'));
const allFiles = listFiles('', ['.js', '.json', '.wxml', '.wxss']);
const codeFiles = allFiles.filter(function (f) { return f.indexOf('tests/') !== 0; });

console.log('\n[1] 页面与配置');

check('app.json 每个页面四件套齐全', function () {
  appJson.pages.forEach(function (p) {
    ['.js', '.json', '.wxml', '.wxss'].forEach(function (ext) {
      const file = p + ext;
      if (!fs.existsSync(path.join(ROOT, file))) throw new Error('缺少文件 ' + file);
    });
  });
  return appJson.pages.length + ' 个页面';
});

check('所有 JSON 文件可解析', function () {
  const jsonFiles = allFiles.filter(function (f) { return f.endsWith('.json'); });
  jsonFiles.forEach(function (f) {
    JSON.parse(read(f));
  });
  return jsonFiles.length + ' 个文件';
});

check('project.config.json 已忽略 tests 目录，避免测试代码打入产物', function () {
  const cfg = JSON.parse(read('project.config.json'));
  const ignores = (cfg.packOptions && cfg.packOptions.ignore) || [];
  const hasTests = ignores.some(function (it) { return it.value === 'tests'; });
  if (!hasTests) throw new Error('packOptions.ignore 未忽略 tests');
  return 'projectname=' + cfg.projectname;
});

console.log('\n[2] WXML 绑定与结构');

check('WXML 中绑定的事件处理函数在页面 JS 中均已定义', function () {
  const wxmls = allFiles.filter(function (f) { return f.endsWith('.wxml'); });
  let bindCount = 0;
  wxmls.forEach(function (wxml) {
    const js = read(wxml.replace(/\.wxml$/, '.js'));
    const content = read(wxml);
    const re = /\b(?:bind|catch)(?:tap|touchstart|touchmove|touchend|input|change|confirm|longpress)\s*=\s*"([A-Za-z_$][\w$]*)"/g;
    let m;
    while ((m = re.exec(content)) !== null) {
      const handler = m[1];
      bindCount++;
      const defRe = new RegExp('(^|[\\s,])' + handler + '\\s*(\\(|:\\s*function)', 'm');
      if (!defRe.test(js)) throw new Error(wxml + ' 绑定的 ' + handler + ' 在 JS 中未定义');
    }
  });
  return bindCount + ' 处绑定';
});

check('WXML 标签成对闭合（view / text / canvas）', function () {
  const wxmls = allFiles.filter(function (f) { return f.endsWith('.wxml'); });
  wxmls.forEach(function (wxml) {
    const content = read(wxml);
    ['view', 'text', 'canvas'].forEach(function (tag) {
      const open = (content.match(new RegExp('<' + tag + '[\\s>]', 'g')) || []).length;
      const selfClose = (content.match(new RegExp('<' + tag + '[^>]*/>', 'g')) || []).length;
      const close = (content.match(new RegExp('</' + tag + '>', 'g')) || []).length;
      if (open - selfClose !== close) {
        throw new Error(wxml + ' 中 <' + tag + '> 开标签 ' + (open - selfClose) + ' 个，闭标签 ' + close + ' 个');
      }
    });
  });
  return wxmls.length + ' 个文件';
});

check('WXML 中 wx:for 均带 wx:key', function () {
  const wxmls = allFiles.filter(function (f) { return f.endsWith('.wxml'); });
  wxmls.forEach(function (wxml) {
    const content = read(wxml);
    const re = /<[a-z-]+[^>]*wx:for=[^>]*>/g;
    const loops = content.match(re) || [];
    loops.forEach(function (tag) {
      if (tag.indexOf('wx:key') < 0) throw new Error(wxml + ' 有 wx:for 缺少 wx:key：' + tag.slice(0, 60));
    });
  });
  return '全部通过';
});

console.log('\n[3] JS 依赖与离线合规');

check('JS 中 require 的相对路径均存在', function () {
  const jsFiles = codeFiles.filter(function (f) { return f.indexOf('tests/') !== 0; });
  let count = 0;
  jsFiles.forEach(function (f) {
    const content = read(f);
    const re = /require\(\s*'([^']+)'\s*\)/g;
    let m;
    while ((m = re.exec(content)) !== null) {
      const spec = m[1];
      if (spec[0] !== '.') continue;
      count++;
      let target = path.normalize(path.join(ROOT, path.dirname(f), spec));
      if (!/\.js$/.test(target)) target += '.js';
      if (!fs.existsSync(target)) throw new Error(f + ' 引用的 ' + spec + ' 不存在');
    }
  });
  return count + ' 处引用';
});

check('未使用联网 / 登录 / 支付 / 云开发 / 上报类 wx API（纯离线无充值承诺）', function () {
  const forbidden = [
    'wx.request', 'wx.uploadFile', 'wx.downloadFile', 'wx.connectSocket', 'wx.createUDPSocket',
    'wx.login', 'wx.checkSession', 'wx.requestPayment', 'wx.requestVirtualPayment',
    'wx.cloud', 'wx.getUserProfile', 'wx.getUserInfo', 'wx.getPhoneNumber', 'open-type="getPhoneNumber"',
    'wx.getLocation', 'wx.startLocationUpdate', 'wx.getClipboardData', 'wx.reportAnalytics', 'wx.reportEvent',
    'wx.createRewardedVideoAd', 'wx.createInterstitialAd',
    'https://', 'http://'
  ];
  const jsFiles = codeFiles.filter(function (f) { return f.endsWith('.js'); });
  const hits = [];
  jsFiles.forEach(function (f) {
    const content = read(f);
    forbidden.forEach(function (api) {
      if (content.indexOf(api) >= 0) hits.push(f + ' → ' + api);
    });
  });
  // 样式与模板里也不应出现外部资源地址
  codeFiles.filter(function (f) { return f.endsWith('.wxml') || f.endsWith('.wxss'); }).forEach(function (f) {
    const content = read(f);
    if (/https?:\/\//.test(content)) hits.push(f + ' → 外部链接');
  });
  if (hits.length > 0) throw new Error('出现禁用项：' + hits.join('；'));
  return '共扫描 ' + codeFiles.length + ' 个文件';
});

check('未出现充值 / 提现 / 赌博类功能词', function () {
  const risky = ['requestPayment', 'rewardedVideoAd', 'withdraw', '赌注', '充值入口', '提现入口', '下注', '押注'];
  const scanFiles = codeFiles.filter(function (f) {
    return f.endsWith('.js') || f.endsWith('.wxml') || f.endsWith('.wxss');
  });
  const hits = [];
  scanFiles.forEach(function (f) {
    const content = read(f);
    risky.forEach(function (word) {
      const re = new RegExp(word, 'i');
      if (re.test(content)) hits.push(f + ' → ' + word);
    });
  });
  if (hits.length > 0) throw new Error('出现风险词：' + hits.join('；'));
  return '通过';
});

console.log('\n[4] 体积');

check('主包源码体积远小于 2MB（E-01）', function () {
  let bytes = 0;
  codeFiles.forEach(function (f) {
    bytes += fs.statSync(path.join(ROOT, f)).size;
  });
  const kb = bytes / 1024;
  if (kb > 2048) throw new Error('主包体积 ' + kb.toFixed(1) + 'KB 超过 2MB');
  return kb.toFixed(1) + ' KB / ' + codeFiles.length + ' 个文件，占比 ' + (kb / 2048 * 100).toFixed(1) + '%';
});

console.log('\n静态检查：通过 ' + passed + ' 项' + (failed ? '，失败 ' + failed + ' 项' : ''));
if (failed) process.exitCode = 1;
