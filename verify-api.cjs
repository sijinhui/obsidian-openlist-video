const fs = require('node:fs'), assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const src = ['planner.js', 'openlist.js', 'sync.js'].map((p) => fs.readFileSync(p, 'utf8')).join('\n');
const origin = 'https://media.example.com', token = randomUUID();
const root = '/media', requests = [];
let expired = false;
const movie = {
  name: '演示 #01.mp4',
  size: 99999,
  modified: '2025-02-01T00:00:00Z',
  is_dir: false,
  sign: randomUUID(),
};
const cover = { ...movie, name: '演示 #01-poster.jpg', sign: randomUUID() };
const forbidden = { name: 'blocked', is_dir: true };
async function fake(url, opts) {
  const u = new URL(url);
  assert.equal(u.origin, origin);
  assert.equal(opts.redirect, 'error');
  assert.equal(opts.credentials, 'omit');
  assert.equal(opts.cache, 'no-store');
  assert.equal(opts.headers.Authorization, token);
  assert(!url.includes(token));
  assert(!opts.body?.includes(token));
  requests.push(u.pathname);
  const body = JSON.parse(opts.body || 'null');
  const result = (data, code = 200, message = '') => ({
    ok: true,
    json: async () => ({ code, data, message }),
  });
  if (expired) return result(null, 401, 'expired ' + token);
  if (u.pathname === '/api/me') return result({ id: 4, role: 0, base_path: '/media' });
  if (u.pathname === '/api/fs/get') return result(null, 500, 'object not found');
  assert.equal(u.pathname, '/api/fs/list');
  if (body.path === '/blocked') return result(null, 500, 'permission denied');
  assert.equal(body.path, '/');
  return result({ total: 3, content: body.page === 1 ? [movie, forbidden] : [cover] });
}
const classes = { PluginSettingTab: class {}, Modal: class {} };
const { storedSession, authenticate, clientFor, listCatalog, reviewCatalog, listAll, makeMeta } =
  new Function(
    'require',
    'SERVER',
    'fetch',
    src + '\nreturn {storedSession,authenticate,clientFor,listCatalog,reviewCatalog,listAll,makeMeta}',
  )(
    (name) => name === 'obsidian' ? classes : require(name),
    origin,
    fake,
  );
(async () => {
  const s = new AbortController().signal;
  await assert.rejects(authenticate(origin, root, '', s));
  assert.equal(requests.length, 0);
  const session = await authenticate(origin, root, token, s);
  const store = { isEncryptionAvailable: () => true, getSecret: () => JSON.stringify(session) };
  assert.equal(storedSession('https://other.example.com', store), null);
  assert.equal(storedSession(origin, store).token, token);
  const client = await clientFor(session, root, s);
  const scan = await listCatalog(client, root);
  assert.equal(scan.count, 1);
  assert.equal(scan.rows[0].poster.sign, cover.sign);
  assert.equal(scan.skips[0].reason, 'denied');
  const m = makeMeta({ it: scan.rows[0], id: 'dummy' }, { stream: {} });
  for (const privateValue of [token, movie.sign, cover.sign]) {
    assert(!JSON.stringify(m).includes(privateValue));
  }
  const verified = await reviewCatalog(client, root, [
    root + '/gone.mp4',
    root + '/blocked/keep.mp4',
    root + '/' + movie.name,
  ]);
  assert.deepEqual(verified.rows.map((x) => x.state), ['missing', 'denied', 'present']);
  await assert.rejects(listAll({ list: async () => ({ total: 2, content: [movie] }) }, root));
  expired = true;
  await assert.rejects(listCatalog(client, root), (e) => e.kind === 'auth' && !e.message.includes(token));
  console.log(
    'Passed: Token only, origin binding, no credential in URLs or notes, pagination, poster pairing, permission handling, expiry.',
  );
})().catch((e) => {
  console.error(e.name, e.message.replaceAll(token, '[redacted]'));
  process.exitCode = 1;
});
