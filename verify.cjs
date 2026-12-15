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
} = new Function(
  'require',
  'SERVER',
  'FOLDER',
  'KEY',
  'validId',
  core +
    '\nreturn {planSync,makeMeta,newNote,revisedNote,VideoSync,normalRoot,catalog,idFor,serverOrigin,mountRoot};',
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
let update = revisedNote(text, n, makeMeta(changes.update[0], { stream: {}, seconds: 0 }));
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
