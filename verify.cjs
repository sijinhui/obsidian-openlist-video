const assert = require('node:assert/strict'), fs = require('node:fs');
const classes = {
  Modal: class {},
  PluginSettingTab: class {},
  parseYaml: JSON.parse,
  stringifyYaml: JSON.stringify,
};
const core = ['planner.js', 'openlist.js', 'sync.js'].map((p) => fs.readFileSync(p, 'utf8')).join('\n');
const {
  planSync,
  makeMeta,
  newNote,
  revisedNote,
  VideoSync,
  normalRoot,
  catalog,
  idFor,
  serverOrigin,
  mountRoot,
  artwork,
  readLocalNfo,
} = new Function(
  'require',
  'SERVER',
  'FOLDER',
  'KEY',
  'validId',
  core +
    '\nreturn {planSync,makeMeta,newNote,revisedNote,VideoSync,normalRoot,catalog,idFor,serverOrigin,mountRoot,artwork,readLocalNfo};',
)(
  (n) => n === 'obsidian' ? classes : require(n),
  'https://media.example.com',
  '00.视频收藏/',
  'fake',
  (id) => /^[a-f\d]{16}$/.test(id),
);
const root = '/media',
  item = {
    path: root + '/A/影片 #1.mp4',
    stamp: 'stamp',
    identity: '9:8',
    size: 50,
    mtime: 54,
    sign: 'mock',
  };
const n = { ...item, managed: true, id: idFor(item.path) };
const plan = (items, notes = [n], skips = [], base = root) =>
  planSync({ root: base, items, notes, skips, idFor, hasPoster: () => true, signs: { [n.id]: item.sign } });
assert.equal(plan([item], []).add.length, 1);
let p = plan([item]);
assert.equal(p.add.length + p.remove.length + p.renew.length + p.update.length, 0);
assert.equal(plan([]).remove.length, 1);
assert.equal(plan([], [{ ...n, managed: false }]).remove.length, 0);
assert.equal(plan([], [n], [{ path: '/media/A' }]).remove.length, 0);
const blocked = plan([], [n], [{ path: '/media/A', reason: 'denied' }]);
assert.equal(blocked.denied[0].notes.length, 1);
assert.equal(plan([], [n], [{ path: '/media/A', reason: 'excluded' }]).denied.length, 0);
assert.equal(
  plan([], [{ ...n, managed: false }], [{ path: '/media/A', reason: 'denied' }]).denied.length,
  0,
);
assert.equal(plan([], [n], [{ path: '/media/AB' }]).remove.length, 1);
assert.equal(plan([], [n], [], root + '/B').remove.length, 0);
assert.equal(plan([{ ...item, sign: 'new' }]).renew.length, 1);
assert.equal(plan([{ ...item, stamp: '2' }]).update.length, 1);
const moved = { ...item, path: root + '/A/新名字.mp4' };
const changes = plan([moved]);
assert.equal(changes.update[0].id, n.id);
assert.equal(changes.remove.length, 0);
assert.equal(changes.add.length, 0);
assert.throws(() => plan([item, item]));
assert.throws(() => normalRoot('/media/../x'));
const meta = makeMeta({ id: n.id, it: item }, {
  stream: { width: 300, height: 640, codec_name: 'hevc' },
  seconds: 50,
  title: '标题',
  date: '2025-12-15',
});
const note = newNote({ ...meta });
let text = note.replace('"favorite":false', '"favorite":true') + '手写笔记。';
let update = revisedNote(text, changes.update[0], { stream: {}, seconds: 0 });
assert(
  update.includes('手写笔记。') && update.includes('"favorite":true') &&
    update.includes(encodeURIComponent('新名字')) && !update.includes('mock'),
);
console.log(
  'Passed: add, unchanged, remove, protect unmanaged, permission skip, scope, signature renewal, update, move, invalid input, handwritten text.',
);

assert.equal(serverOrigin('https://media.example.com/'), 'https://media.example.com');
assert.throws(() => serverOrigin('https://name@media.example.com'));
assert.throws(() => serverOrigin('https://media.example.com/dir'));
assert.equal(normalRoot('/Movies/Series', mountRoot('/Movies/')), '/Movies/Series');
assert.throws(() => normalRoot('/Movies2', mountRoot('/Movies')));

const legacy = { ...n, stamp: '2:3:50:54:0:0', poster: false };
assert.equal(plan([item], [legacy]).update.length, 0);
assert.equal(plan([{ ...item, size: 55 }], [legacy]).update.length, 1);

const video = { name: '例子.mp4' }, generic = { name: 'movie.nfo', sign: 'secret', size: 20 };
const nfo = { ...generic, name: '例子.NFO', mtime: 10 };
assert.equal(artwork([video, generic])(video.name).nfo, generic);
assert.equal(artwork([video, generic, nfo])(video.name).nfo, nfo);
assert.equal(artwork([video, generic, { name: '其他.mp4' }])(video.name).nfo, undefined);
assert.equal(artwork([video, { ...nfo, size: 1048577 }])(video.name).nfo, undefined);
const existing = { ...legacy, stamp: '2:3:50:54:20:10' };
const it = { ...item, nfo };
assert.equal(plan([it], [existing]).update[0].nfoOnly, true);
assert.equal(plan([it], [legacy]).update[0].nfoOnly, true);
assert.equal(plan([{ ...it, size: 55 }], [legacy]).update[0].nfoOnly, undefined);
assert.equal(plan([it], [{ ...existing, nfoSynced: true }]).update.length, 0);
const data = makeMeta({ it, id: n.id }, { nfoRead: true, author: '作者名', description: '简介\n链接文字' });
assert.equal(data.author, '作者名');
assert.equal(data.description, '简介\n链接文字');
assert(!newNote(data).includes('secret'));

(async () => {
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'openlist-nfo-'));
  try {
    fs.mkdirSync(path.join(dir, 'media'));
    fs.writeFileSync(path.join(dir, 'other.nfo'), 'test');
    if (process.platform !== 'win32') {
      fs.symlinkSync('../other.nfo', path.join(dir, 'media/link.nfo'));
      const link = { path: '/media/link.nfo', size: 4 };
      assert.equal(await readLocalNfo(link, root, path.join(dir, 'media')), null);
    }
    const file = { path: '/media/other.nfo', size: 5 };
    assert.equal(await readLocalNfo(file, root, dir), null);
    assert.equal(await readLocalNfo(file, '/other', dir), null);
    await assert.rejects(readLocalNfo({ ...file, path: '/media/../other.nfo' }, root, dir));
    console.log('Passed: NFO matching, older notes, metadata, local directory limits.');
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
})();
