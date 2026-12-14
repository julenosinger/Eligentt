'use strict';
const fs = require('node:fs');
const path = require('node:path');
const transform = require('./loader-transform.cjs');

function files(dir) {
  const result = [];
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    if (item.isDirectory()) {
      for (const child of files(path.join(dir, item.name))) result.push(item.name + '/' + child);
    } else if (item.isFile()) result.push(item.name);
    else throw new Error('Unexpected link or special file: ' + item.name);
  }
  return result.sort();
}

function verify(root, group = 'shared') {
  const src = path.join(root, group);
  const dst = path.join(root, 'public', group);
  const expected = new Set(files(src));
  const actual = new Set(files(dst));
  if (!actual.size || !expected.size) throw new Error('Empty deployment or source: ' + group);
  if (group === 'shared' && !expected.has('moduleLoader.js')) throw new Error('Missing source loader');
  const errors = [];
  for (const file of new Set([...expected, ...actual])) {
    if (!expected.has(file)) errors.push('Orphan: ' + file);
    else if (!actual.has(file)) errors.push('Missing: ' + file);
    else {
      let bytes = fs.readFileSync(path.join(src, file));
      if (group === 'shared' && file === 'moduleLoader.js') bytes = Buffer.from(transform(bytes.toString()));
      if (!bytes.equals(fs.readFileSync(path.join(dst, file)))) errors.push('Drift: ' + file);
    }
  }
  if (errors.length) throw new Error(group + '\n' + errors.join('\n'));
  return actual.size;
}

module.exports = { files, verify };
if (require.main === module) {
  for (const group of ['shared', 'config', 'remediation']) {
    console.log(group, verify(path.resolve(__dirname, '..'), group), 'verified');
  }
}
