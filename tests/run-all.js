/**
 * 一键跑全部测试：node tests/run-all.js
 */

const path = require('path');
const { execFileSync } = require('child_process');

const files = [
  'test-zhipai.js',
  'test-gomoku.js',
  'test-page-zhipai.js',
  'test-page-gomoku.js',
  'test-project-integrity.js'
];
let failed = false;

files.forEach(function (file) {
  console.log('\n==================== ' + file + ' ====================');
  try {
    const out = execFileSync(process.execPath, [path.join(__dirname, file)], {
      encoding: 'utf8',
      stdio: 'pipe'
    });
    process.stdout.write(out);
  } catch (err) {
    failed = true;
    if (err.stdout) process.stdout.write(err.stdout);
    if (err.stderr) process.stderr.write(err.stderr);
    console.error('!! ' + file + ' 存在失败项');
  }
});

process.exit(failed ? 1 : 0);
