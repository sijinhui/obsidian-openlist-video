const fs = require('node:fs'), assert = require('node:assert/strict');
const classes = {
  Modal: class {},
  PluginSettingTab: class {},
  parseYaml: JSON.parse,
  stringifyYaml: JSON.stringify,
};
const core = ['planner.js', 'openlist.js', 'sync.js'].map((p) => fs.readFileSync(p, 'utf8')).join('\n');
const rows = [{
  path: '/media/测试目录/作者/test.mp4',
  identity: '1:2',
  size: 102,
  mtime: 5000,
  stamp: 'test1',
  sign: 'example',
}];
let skips = [], fail = false, reappear = false, detail = {}, lastProbe;
const fake = async (req) => {
  if (fail) throw Error('network failed');
  const res = { rows: [], mount: 'test', skips };
  if (req.action === 'scan') return { ...res, rows: [...rows], count: rows.length, dirs: 1 };
  if (req.action === 'review') {
    return {
      ...res,
      rows: req.paths.map((path) => ({
        type: 'review',
        path,
        state: reappear ? 'present' : skips[0]?.reason === 'denied' ? 'denied' : 'missing',
        blocked: skips[0]?.path,
      })),
    };
  }
  if (req.action === 'probe') {
    lastProbe = req.files;
    return {
      ...res,
      rows: req.files.map((f) => ({
        ...f,
        stream: { width: 1280, height: 720 },
        title: '测试影片',
        seconds: 10,
        ...detail,
      })),
    };
  }
  throw Error('unsupported');
};
const { VideoSync } = new Function(
  'require',
  'SERVER',
  'FOLDER',
  'KEY',
  'validId',
  'fake',
  core + '\ncatalog=fake;return {VideoSync}',
)(
  (n) =>
    n === 'obsidian' ? classes : n === 'fs' ? { unlinkSync: () => {}, existsSync: () => true } : require(n),
  'http://test',
  '00.视频收藏/',
  'test',
  (id) => /^[a-f0-9]{16}$/.test(id),
  fake,
);
const docs = [], trash = [], open = [];
let storage = '{}';
const vault = {
  getMarkdownFiles: () => docs,
  getAbstractFileByPath: (p) => docs.find((d) => d.path === p),
  adapter: { exists: async () => false },
  createFolder: async () => {},
  create: async (path, text) => docs.push({ path, text, stat: { mtime: 0 } }),
  read: async (f) => f.text,
  process: async (f, fn) => {
    f.text = fn(f.text);
    f.stat.mtime++;
  },
  trash: async (f, system) => {
    assert.equal(system, false);
    trash.push(f);
    docs.splice(docs.indexOf(f), 1);
  },
};
const app = {
  vault,
  secretStorage: {
    isEncryptionAvailable: () => true,
    getSecret: () => storage,
    setSecret: (_, s) => storage = s,
  },
  workspace: { getLeavesOfType: () => open },
  metadataCache: { getFileCache: (f) => ({ frontmatter: JSON.parse(f.text.split('\n')[1]) }) },
};
const sync = new VideoSync({ app, settings: { root: '/media' }, decorate: () => {}, covers: new Map() });
const signal = new AbortController().signal;
const preview = () => sync.preview(signal, () => {});
const apply = (p) => sync.apply(p, signal, () => {});
(async () => {
  let p = await preview();
  assert.equal(docs.length, 0);
  assert.equal(p.add.length, 1);
  await apply(p);
  assert.equal(docs.length, 1);
  assert.equal((await preview()).update.length, 0);
  docs[0].text += '保留此笔记';
  const metadata = () => app.metadataCache.getFileCache(docs[0]).frontmatter;
  assert(!Object.hasOwn(metadata(), 'tags'));
  docs[0].text = docs[0].text.replace(/^---\n.+\n/, () =>
    '---\n' + JSON.stringify({ ...metadata(), tags: ['自定义'] }) + '\n');
  const originalBody = docs[0].text.split('\n---\n')[1];
  // Simulate an older note whose existing stamp already includes its sidecar.
  rows[0].nfo = { path: '/media/测试目录/作者/test.nfo', sign: 'private-sign' };
  detail = { nfoRead: true, author: '原作者', description: '第一行\n\n第二行 #标签' };
  p = await preview();
  assert.equal(p.update[0].nfoOnly, true);
  assert.equal((await apply(p)).nfoRead, 1);
  assert.equal(lastProbe[0].nfoOnly, true);
  assert.deepEqual(metadata().tags, ['自定义']);
  assert.equal(metadata().author, detail.author);
  assert.equal(metadata().description, detail.description);
  assert.equal(metadata().duration, '0:10');
  assert(!docs[0].text.includes('private-sign'));
  assert.equal((await preview()).update.length, 0);
  rows[0].stamp = JSON.stringify(['video', null, ['test.nfo', 'changed']]);
  detail = {};
  assert.equal((await apply(await preview())).nfoFailed, 1);
  assert.equal(metadata().description, '第一行\n\n第二行 #标签');
  assert.equal(metadata().author, '原作者');
  p = await preview();
  assert.equal(p.update[0].nfoOnly, true);
  detail = { nfoRead: true, nfoLocal: true, author: '新昵称', description: '更新的简介' };
  assert.equal((await apply(p)).nfoLocal, 1);
  assert.equal(metadata().author, '新昵称');
  assert.equal(metadata().description, '更新的简介');
  rows[0].stamp = JSON.stringify(['video', null, ['test.nfo', 'changed again']]);
  p = await preview();
  assert.equal(p.update[0].nfoOnly, true);
  docs[0].text = docs[0].text.replace('新昵称', '手写作者').replace('更新的简介', '手写简介');
  detail = { nfoRead: true, author: '另一个昵称', description: '另一个简介' };
  await apply(p);
  assert.equal(metadata().author, '手写作者');
  assert.equal(metadata().description, '手写简介');
  assert.equal(docs[0].text.split('\n---\n')[1], originalBody);
  assert.equal((await preview()).update.length, 0);
  delete rows[0].nfo;
  detail = {};
  rows[0].path = '/media/测试目录/作者/renamed.mp4';
  rows[0].stamp = 'test2';
  await apply(await preview());
  assert.equal(docs.length, 1);
  assert.equal(metadata().author, '手写作者');
  assert.equal(metadata().description, '手写简介');
  assert.deepEqual(metadata().tags, ['自定义']);
  assert(docs[0].text.includes('保留此笔记'));
  rows.length = 0;
  skips = [{ path: '/media/测试目录', reason: 'denied' }];
  assert.equal((await preview()).remove.length, 0);
  const denied = await preview();
  assert.equal(denied.denied[0].notes.length, 1);
  const selection = new Set([skips[0].path]);
  const clear = () => sync.apply(denied, signal, () => {}, Infinity, selection);
  await apply(denied);
  assert.equal(trash.length, 0);
  await sync.apply(denied, signal, () => {}, 50, selection);
  assert.equal(trash.length, 0);
  reappear = true;
  assert.equal((await clear()).retained, 1);
  reappear = false;
  assert.equal((await clear()).removed, 1);
  assert.equal(trash.length, 1);
  assert(trash[0].text.includes('保留此笔记'));
  docs.push(trash.pop());
  skips = [];
  fail = true;
  await assert.rejects(preview());
  fail = false;
  assert.equal(trash.length, 0);
  p = await preview();
  reappear = true;
  assert.equal((await apply(p)).retained, 1);
  assert.equal((await preview()).protectedNotes.length, 1);
  assert.equal(trash.length, 0);
  reappear = false;
  docs[0].stat.mtime++;
  await apply(p);
  assert.equal(docs.length, 1);
  open.push({ view: { file: docs[0] } });
  await apply(await preview());
  assert.equal(docs.length, 1);
  open.length = 0;
  await apply(await preview());
  assert.equal(docs.length, 0);
  assert.equal(trash.length, 1);
  assert(trash[0].text.includes('保留此笔记'));
  console.log(
    'In-memory integration passed: import, NFO backfill, retry, local fallback, manual edits, no-op, move, access errors, recoverable trash.',
  );
})();
