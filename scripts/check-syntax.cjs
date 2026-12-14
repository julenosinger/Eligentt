'use strict';
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const files = execFileSync('git', ['ls-files','-z','shared','tests','functions','scripts','workers','config','remediation','vendor'], {encoding:'utf8'})
  .split('\0').filter(file => /\.[cm]?js$/.test(file));
for (const file of files) {
  execFileSync(process.execPath,['--check',file],{stdio:'inherit'});
  // Fail on private key material, without echoing matches or source lines.
  if (file.startsWith('shared/') && /-----BEGIN (?:RSA |EC )?PRIVATE KEY-----|privateKey\s*[:=]\s*["'](?:0x)?[\da-f]{64}["']/i.test(fs.readFileSync(file,'utf8'))) {
    throw new Error('Possible embedded private key in ' + file);
  }
}
console.log('Syntax verified:',files.length);
