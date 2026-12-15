const fs = require('node:fs'), assert = require('node:assert/strict');
const manifest = JSON.parse(fs.readFileSync('manifest.json'));
assert.equal(manifest.isDesktopOnly, false);
manifest.dir = '.obsidian/plugins/' + manifest.id;
const origin = 'https://media.example.com', mount = '/media', id = '8d5f1db2ebae5201';
const config = { server: origin, mount, root: mount, autoplay: false };
const sourcePath = '00.视频收藏/演示/视频.md';
const source = origin + '/media/演示/视频.mp4';
const files = new Map(), secrets = new Map();
const adapter = {
  exists: async p => files.has(p),
  read: async p => files.get(p),
  write: async (p, data) => files.set(p, data),
  remove: async p => files.delete(p),
};
const noop = () => {};
class Observer { observe() {} disconnect() {} unobserve() {} }
class Component {
  register() {}
  registerDomEvent(el, event, handler) { el['on' + event] = handler; }
  registerEvent() {}
}
let picker, notice;
class SuggestModal {
  constructor(app) { this.app = app; }
  setPlaceholder(text) { this.placeholder = text; }
  open() { picker = this; }
}
class Plugin extends Component {
  addSettingTab() {}
  addCommand() { assert(!this.mobileMedia); }
  registerMarkdownCodeBlockProcessor(type, render) {
    assert.equal(type, 'openlist-video');
    this.render = render;
  }
}
const note = { path: sourcePath }, meta = { openlist_id: id, source, description: '测试简介' };
const app = {
  vault: { adapter, on: noop, getAbstractFileByPath: () => note },
  workspace: { on: noop, onLayoutReady: noop },
  metadataCache: { on: noop, getFileCache: () => ({ frontmatter: meta }) },
};
const storage = { isEncryptionAvailable: () => true, getSecret: key => secrets.get(key) };
const account = { origin, token: 'test-token', nfoDirectory: '/private/local' };
const signs = { [id]: 'sample-signature', ['poster-' + id]: {path: '/media/演示/视频.jpg', sign: 'poster'} };
secrets.set('openlist-api-session', JSON.stringify(account));
secrets.set('openlist-links-' + require('node:crypto').createHash('sha256').update(origin).digest('hex').slice(0,16), JSON.stringify(signs));
let requests = 0;
const fetch = async (url, opts) => {
  requests++;
  assert.equal(new URL(url).origin, origin);
  assert.equal(opts.headers.Authorization, account.token);
  const data = url.endsWith('/me') ? { id: 3, base_path: '/' } :
    { total: 1, content: [{ name: '视频.mp4', is_dir: false, sign: 'renewed' }] };
  return { ok: true, json: async () => ({ code: 200, data }) };
};
async function start(desktop) {
  const module = {};
  const obsidian = {
    Platform: { isDesktopApp: desktop }, Plugin, MarkdownRenderChild: Component, Modal: Component,
    PluginSettingTab: Component, SuggestModal, Notice: class { constructor(text) { notice = text; } }, setIcon: noop,
  };
  const load = name => {
    if (name === 'obsidian') return obsidian;
    assert(desktop, 'Node module requested on mobile: ' + name);
    return require(name);
  };
  new Function('module','require','document','ResizeObserver','MutationObserver','IntersectionObserver','fetch',
    fs.readFileSync('dist/main.js','utf8'))(module, load, {}, Observer, Observer, Observer, fetch);
  const p = new module.exports();
  p.manifest = manifest;
  p.app = { ...app, secretStorage: desktop ? storage : undefined };
  p.loadData = async () => ({ ...config });
  await p.onload();
  return p;
}
class Element {
  constructor(tagName, options) { this.tagName = tagName; this.options = options; this.dataset = {}; this.children = []; }
  createEl(tag, opts) {
    const el = new Element(tag, opts);
    this.children.push(el);
    if (tag === 'video') this.video = el;
    return el;
  }
  createDiv(opts) { return this.createEl('div', opts); }
  createSpan(opts) { return this.createEl('span', opts); }
  setAttribute() {} setText(t) { this.text = t; } before() {} remove() {}
}
async function verifyAuthorNavigation(plugin) {
  const current = { ...meta, author: ' 小王、老李、 小王 ' };
  const other = { openlist_id: '1111111111111111', author: ['小王', '小张'], title: '第一集', published: '2025-01-01' };
  const latest = { openlist_id: '2222222222222222', author: '小张、小王', published: '2026-01-01', duration: '2:30' };
  const notes = [
    { ...note, meta: current },
    { path: '00.视频收藏/第一集.md', meta: other },
    { path: '00.视频收藏/另一个目录/Part 2.md', basename: 'Part 2', meta: latest },
    { path: '00.视频收藏/相似昵称.md', meta: { ...other, author: '小王子' } },
    { path: '00.视频收藏/普通笔记.md', meta: { author: '小王' } },
    { path: '00.视频收藏备份/其他.md', meta: other },
  ];
  const opened = [];
  const instance = Object.create(plugin);
  instance.app = {
    vault: { getMarkdownFiles: () => notes },
    metadataCache: { getFileCache: file => ({ frontmatter: file.meta }) },
    workspace: { getLeaf: target => ({ openFile: file => opened.push([target, file.path]) }) },
  };
  const el = new Element();
  instance.makeDetails(new Component(), el, notes[0], current, id);
  const buttons = el.children[0].children.filter(child => child.tagName === 'button');
  assert.deepEqual(buttons.map(b => b.children[1].options.text), ['小王', '老李']);
  const event = { preventDefault: noop, stopPropagation: noop };
  await buttons[0].onclick(event);
  const results = picker.getSuggestions('');
  assert.deepEqual(results.map(v => v.title), ['Part 2', '第一集']);
  assert.deepEqual(picker.getSuggestions(' PART '), [results[0]]);
  assert.deepEqual(picker.getSuggestions('不存在'), []);
  const row = new Element();
  picker.renderSuggestion(results[0], row);
  assert.deepEqual(row.children.map(c => c.options.text), ['Part 2', '2026-01-01 · 2:30']);
  await picker.onChooseSuggestion(results[0], event);
  await picker.onChooseSuggestion(results[1], { metaKey: true });
  assert.deepEqual(opened, [[false, notes[2].path], ['tab', notes[1].path]]);
  picker = notice = undefined;
  await buttons[1].onclick(event);
  assert(!picker);
  assert.match(notice, /暂无「老李」的其他视频/);
  latest.author = '老李';
  await buttons[1].onclick(event);
  assert.deepEqual(picker.getSuggestions('').map(v => v.title), ['Part 2']);

  picker = notice = undefined;
  const sidebar = { collapsed: true };
  const leaf = { getRoot: () => sidebar, view: { containerEl: { offsetWidth: 300 } } };
  const calls = [];
  instance.app.workspace.getLeavesOfType = type => type === 'notebook-navigator' ? [leaf] : [];
  instance.app.workspace.revealLeaf = async target => {
    calls.push(target);
    sidebar.collapsed = false;
  };
  const api = {
    whenReady: async () => calls.push('ready'),
    propertyNodes: { buildValue: (key, value) => `${key}/${value}` },
    navigation: { navigateToProperty: async node => {
      calls.push(node);
      return node !== 'author/老李';
    } },
  };
  instance.app.plugins = { getPlugin: id => id === 'notebook-navigator' ? { api } : null };
  await buttons[0].onclick(event);
  assert.deepEqual(calls, [leaf, 'ready', 'author/小王']);
  assert(!picker && !notice);
  await buttons[1].onclick(event);
  assert.deepEqual(calls.slice(-2), ['author/老李', 'author/小王、老李、 小王']);
  assert(!picker && !notice);
  api.navigation.navigateToProperty = async () => false;
  await buttons[0].onclick(event);
  assert.deepEqual(picker.getSuggestions('').map(v => v.title), ['第一集']);
  picker = undefined;
  api.navigation.navigateToProperty = async () => { throw Error('unloaded'); };
  await buttons[1].onclick(event);
  assert.deepEqual(picker.getSuggestions('').map(v => v.title), ['Part 2']);
}
(async () => {
  const pc = await start(true);
  assert.equal(files.size, 0);
  await pc.sharing.publish();
  const path = manifest.dir + '/openlist-credentials.json';
  const raw = files.get(path);
  assert(!raw.includes(account.nfoDirectory));
  assert.deepEqual(JSON.parse(raw).signs, signs);
  const phone = await start(false);
  assert.equal(phone.mobileMedia.shared.token, account.token);
  assert.equal((await phone.mobileMedia.resolve('/media/演示/视频.mp4', id)).poster.sign, 'poster');
  await assert.rejects(phone.sharing.publish());
  const el = new Element();
  phone.render(id, el, { sourcePath, addChild: noop });
  await new Promise(resolve => setImmediate(resolve));
  const url = new URL(el.video.src);
  assert.equal(url.searchParams.get('sign'), signs[id]);
  assert.equal(decodeURIComponent(url.pathname), '/d/media/演示/视频.mp4');
  assert(!url.href.includes(account.token));
  await verifyAuthorNavigation(pc);
  await verifyAuthorNavigation(phone);
  assert.equal(requests, 0);
  console.log('Passed: Notebook Navigator author selection, joined credits, sidebar reveal and offline fallback on desktop and mobile.');
  const bad = new Element();
  meta.source = 'https://other.example.com/media/test.mp4';
  phone.render(id, bad, { sourcePath, addChild: noop });
  await new Promise(resolve => setImmediate(resolve));
  assert(!bad.video);
  meta.source = source;
  const fresh = await phone.mobileMedia.resolve('/media/演示/视频.mp4', id, true);
  assert.equal(fresh.sign, 'renewed');
  assert.equal(requests, 2);
  files.set(path, raw.replace(origin, 'https://other.example.com'));
  await phone.mobileMedia.refresh();
  assert.equal(phone.mobileMedia.shared, null);
  await assert.rejects(phone.mobileMedia.resolve('/media/演示/视频.mp4', id));
  files.set(path, raw);
  const flat = await start(false);
  assert.equal(flat.mobileMedia.shared.token, account.token);
  await pc.sharing.disable();
  await flat.mobileMedia.refresh();
  assert.equal(flat.mobileMedia.shared, null);
  console.log('Passed: mobile startup without Node or local secrets, shared vault, signed video and poster, renewal, origin check, disable sharing.');
})();
