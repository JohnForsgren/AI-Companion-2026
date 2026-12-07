'use strict';
// Tiny in-process keyed mutex: calls with the same key run one after another.
// Prevents lost updates when two messages edit the same document at the same time
// (read → LLM → write sequences must not interleave).
function createLocks() {
  const tails = new Map();
  return async function withLock(key, fn) {
    const prev = tails.get(key) || Promise.resolve();
    let release;
    const mine = new Promise((r) => { release = r; });
    const tail = prev.then(() => mine);
    tails.set(key, tail);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (tails.get(key) === tail) tails.delete(key);
    }
  };
}
module.exports = { createLocks };
