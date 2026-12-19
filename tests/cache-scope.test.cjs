const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const read = (path) => readFileSync(resolve(__dirname, '..', path), 'utf8');
const workerSource = read('sw.js');
const current = /^const CACHE_VERSION = '([^']+)'/m.exec(workerSource)[1];
const obsolete = ['dcas-cpg-v5.2', 'dcas-cpg-v8.3'];
const protectedNames = [
  'dcas-cpg-v1',
  'dcas-cpg-durable-v2',
  'dcas-cpg-v8.3-other-app',
  'quran-pages-madani',
  'zad-muslim-v249',
  'audio-cache-v1',
  'push-ctx-v1',
  'diwan-runtime',
  'smartcare-v4',
  'soliman-testers-pages-offline-v2',
];

function storage() {
  const names = new Set([current, ...obsolete, ...protectedNames]);
  const caches = {
    keys: async () => [...names],
    delete: async (name) => names.delete(name),
    open: async () => ({ match: async () => true }), // Content warmer hits its fake cache.
  };
  return { names, caches };
}

function worker(caches) {
  const events = {};
  vm.runInNewContext(workerSource, {
    caches,
    console: { log() {} },
    self: {
      addEventListener: (name, callback) => { events[name] = callback; },
      registration: {},
      clients: { claim: async () => {} },
    },
  }, { filename: 'sw.js' });
  return events;
}

async function extendable(callback, fields = {}) {
  const pending = [];
  callback({ ...fields, waitUntil: (promise) => pending.push(promise) });
  assert.equal(pending.length, 1, 'cleanup must run inside the event lifetime');
  await Promise.all(pending);
}

test('activation removes retired CPG shells and keeps the current shell', async () => {
  const { names, caches } = storage();
  await extendable(worker(caches).activate);
  assert.deepEqual([...names], [current, ...protectedNames]);
});

test('worker Clear Cache removes only CPG shells and acknowledges completion', async () => {
  const { names, caches } = storage();
  const replies = [];
  await extendable(worker(caches).message, {
    data: { type: 'CLEAR_CACHE' },
    source: { postMessage: (reply) => {
      assert.deepEqual([...names], protectedNames, 'do not acknowledge before cleanup');
      replies.push(reply.type);
    } },
  });
  assert.deepEqual(replies, ['CACHE_CLEARED']);
});

test('home Clear Cache preserves offline downloads and all localStorage keys', async () => {
  const { names, caches } = storage();
  const source = read('index.html').match(/document\.getElementById\('qsClearCache'\)\.addEventListener\('click', async \(\) => \{[\s\S]+?\n {4}\}\);/);
  assert.ok(source, 'home Clear Cache handler was not found');
  let onClick, reloads = 0, approved = false;
  vm.runInNewContext(source[0], {
    caches,
    confirm: () => approved,
    window: { caches, location: { reload: () => { reloads++; } } },
    localStorage: { clear: () => assert.fail('Clear Cache must never reset localStorage') },
    document: {
      getElementById: () => ({ addEventListener: (_name, fn) => { onClick = fn; } }),
    },
  }, { filename: 'index.html:qsClearCache' });
  await onClick();
  assert.deepEqual([...names], [current, ...obsolete, ...protectedNames]);
  assert.equal(reloads, 0);
  approved = true;
  await onClick();
  assert.deepEqual([...names], protectedNames);
  assert.equal(reloads, 1);
});
