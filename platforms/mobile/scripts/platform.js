/* Generate / open a Capacitor native project without failing when it already exists. */
'use strict';
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const platform = process.argv[2];
if (platform !== 'android' && platform !== 'ios') {
  console.error('Usage: node scripts/platform.js <android|ios>');
  process.exit(1);
}
const cwd = path.resolve(__dirname, '..');
const run = (bin, args) => {
  console.log('> ' + bin + ' ' + args.join(' '));
  const r = spawnSync(bin, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) process.exit(r.status || 1);
};

run('node', ['scripts/sync.js']);
if (!fs.existsSync(path.join(cwd, platform))) {
  run('npx', ['cap', 'add', platform]);
}
run('npx', ['cap', 'sync', platform]);
console.log('[FX] ' + platform + ' project ready at ' + path.join(cwd, platform));
console.log('[FX] Open it with: npx cap open ' + platform);
