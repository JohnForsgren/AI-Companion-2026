'use strict';
// Every temp directory a test creates with fs.mkdtempSync is removed when the test process exits,
// so repeated `npm test` runs don't fill the disk (each test file runs in its own process).
const fs = require('fs');

const created = [];
const original = fs.mkdtempSync;
fs.mkdtempSync = function mkdtempSyncTracked(...args) {
  const dir = original.apply(fs, args);
  created.push(dir);
  return dir;
};
process.on('exit', () => {
  for (const dir of created) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});
