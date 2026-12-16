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
  const renderBylines = new Function('module','require','document','ResizeObserver','MutationObserver','IntersectionObserver','fetch',
    fs.readFileSync('dist/main.js','utf8') + '\nreturn renderCardBylines;')(module, load, {}, Observer, Observer, Observer, fetch);
  verifyCardBylines(renderBylines);
  const p = new module.exports();
  p.manifest = manifest;
  p.app = { ...app, workspace: { ...app.workspace, containerEl: {} }, secretStorage: desktop ? storage : undefined };
  p.loadData = async () => ({ ...config });
  await p.onload();
  return p;
}
function verifyCardBylines(render) {
  const lines = new Map();
  const field = {
    textContent: '作者 · 合作频道  ·  2026-03-09',
    ownerDocument: { createElement: () => ({
      append(...children) { this.children = children; },
      remove() { this.nextElementSibling = null; },
    }) },
    before(line) { line.nextElementSibling = this; },
  };
  const root = { querySelectorAll: () => [field] };
  render(root, lines);
  const line = lines.get(field);
  const [author, date] = line.children;
  assert.equal(author.textContent, '作者 · 合作频道');
  assert.equal(date.dateTime, '2026-03-09');
  field.textContent = '新作者 · 2025-12-31';
  render(root, lines);
  assert.equal(lines.get(field), line);
  assert.equal(author.title, '新作者');
  assert.equal(date.textContent, '2025-12-31');
  field.textContent = '自定义副标题';
  render(root, lines);
  assert.equal(lines.size, 0);
  assert.equal(line.nextElementSibling, null);
  assert.equal(field.textContent, '自定义副标题');
}
class Element {
  constructor(tagName, options) { this.tagName = tagName; this.options = options; this.dataset = {}; this.children = []; }
  createEl(tag, opts) {
    const el = new Element(tag, opts);
    this.children.push(el);
    if (tag === 'video') {
      el.paused = true;
      this.video = el;
    }
    return el;
  }
  createDiv(opts) { return this.createEl('div', opts); }
  createSpan(opts) { return this.createEl('span', opts); }
  setAttribute() {} setText(t) { this.text = t; } before() {} remove() {}
}
async function verifyAutoplayNext(plugin) {
  const parent = { children: [] };
  const makeFile = (n, time) => {
    const name = `第${n}集.md`;
    const file = {
      parent, name, extension: 'md', path: '00.视频收藏/演示/' + name,
      meta: { openlist_id: String(n).padStart(16, '0'), source: `${origin}/media/${n}.mp4`, 入库时间: time },
    };
    parent.children.push(file);
    return file;
  };
  const last = makeFile(10, 100), first = makeFile(1, 200), next = makeFile(2, 100);
  next.meta.progress = 12;
  makeFile(3, 190).meta = { 入库时间: 190 };
  makeFile(4, 180).meta.source = 'https://other.example.com/media/4.mp4';
  makeFile(5, 170).meta.openlist_id = first.meta.openlist_id;
  const opened = [], played = [];
  const view = { file: first, getViewType: () => 'markdown', containerEl: { contains: v => v === video } };
  const playback = plugin.playback;
  const leaf = { view, openFile: async file => {
    assert.equal(view.file.meta.观看状态, '已看完');
    assert.equal(view.file.meta.progress, 0);
    opened.push(file.name);
    view.file = file;
    playback.schedule();
  } };
  playback.workspace = { activeLeaf: leaf };
  plugin.app.metadataCache = { getFileCache: file => ({ frontmatter: file.meta }) };
  plugin.app.fileManager = { processFrontMatter: async (file, change) => change(file.meta) };
  let video;
  const render = () => {
    const file = view.file, child = new Component(), el = new Element();
    const connect = plugin.makeDetails(child, el, file, file.meta, file.meta.openlist_id);
    plugin.mountVideo(child, el, file, file.meta, connect, file.meta.source);
    video = Object.assign(el.video, {
      paused: true, isConnected: true, clientWidth: 320, clientHeight: 180, closest: () => null,
      pause() { this.paused = true; this.onpause(); },
      play() {
        played.push(file.name);
        this.paused = this.ended = false;
        this.onplay();
        this.onplaying();
      },
      finish() { this.ended = true; this.pause(); return this.onended(); },
    });
  };
  render();
  await playback.start();
  assert.equal(played.length, 0);
  video.play();
  await video.finish();
  assert.deepEqual(opened, []); // Off by default, even for existing settings.
  plugin.settings.autoplayNext = true;
  video.play();
  video.currentTime = 3;
  video.pause();
  assert.equal(first.meta.progress, 3);
  video.play();
  video.closest = () => ({});
  await video.finish();
  video.closest = () => null;
  video.play();
  const saving = video.finish();
  playback.workspace.activeLeaf = null;
  playback.schedule();
  playback.workspace.activeLeaf = leaf;
  playback.schedule();
  await saving;
  video.play();
  const disabled = video.finish();
  plugin.settings.autoplayNext = false;
  await disabled;
  assert.deepEqual(opened, []);
  plugin.settings.autoplayNext = true;
  video.play();
  await video.finish();
  assert.deepEqual(opened, [next.name]);
  render(); // Player arrives after openFile resolves, with normal autoplay off.
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(video.currentTime, 12);
  assert.equal(played.at(-1), next.name);
  plugin.settings.autoplay = true;
  await video.finish();
  render();
  await playback.start();
  await playback.start();
  assert.deepEqual(played.slice(-2), [next.name, last.name]);
  await video.finish();
  assert.deepEqual(opened, [next.name, last.name]);
}
function verifyGalleryButtons(plugin) {
  const header = new Element('header');
  header.isConnected = true;
  const view = { containerEl: { querySelector: () => header } };
  plugin.app.workspace.getLeavesOfType = () => [{ view }];
  const buttons = new Set();
  header.createEl = () => {
    const button = new Element('button');
    button.isConnected = true;
    button.remove = () => buttons.delete(button);
    buttons.add(button);
    return button;
  };
  const check = (path, expected) => {
    view.file = { path };
    plugin.sync.attach();
    assert.equal(buttons.size, expected, path);
  };
  check('00.视频收藏/00.视频收藏.base', 1);
  check('00.视频收藏/视图/观看记录.base', 1);
  check('01.视频视图备份/观看记录.base', 0);
  for (const name of ['最近添加', '我的收藏', '稍后观看', '观看记录']) {
    const path = '01.视频视图/' + name + '.base';
    assert.match(fs.readFileSync('templates/' + path, 'utf8'), /file\.inFolder\("00\.视频收藏"\)/);
    check(path, 1);
  }
  check('其他/观看记录.base', 0);
}
function verifyPlatformRows(plugin) {
  const css = fs.readFileSync('dist/styles.css', 'utf8');
  for (const [folder, icon] of [
    ['哔哩哔哩视频', 'bilibili'], ['抖音', 'douyin'], ['小红书', 'xiaohongshu'],
  ]) {
    const rule = css.split(`.nn-folder[data-path="00.视频收藏/${folder}"] .nn-navitem-icon > svg {`)[1]?.split('}')[0];
    const data = fs.readFileSync(`icons/platforms/${icon}.svg`).toString('base64');
    assert(rule?.includes('data:image/svg+xml;base64,' + data), 'Missing bundled icon for ' + folder);
  }
  const path = '00.视频收藏/演示';
  const opened = [];
  const link = { click: () => opened.push('open') };
  const row = { dataset: { path }, querySelector: () => link };
  const click = (part, options = {}) => {
    opened.length = 0;
    const matches = selector => selector.split(',').includes('.nn-navitem-' + part);
    const target = { matches, closest: selector => selector.startsWith('.nn-folder') ? row : matches(selector) };
    plugin.app.workspace.containerEl.onclick({
      button: 0, target, stopPropagation: () => opened.push('stop'), ...options,
    });
    return opened;
  };
  plugin.app.vault = { ...app.vault, getFileByPath: file => file === row.dataset.path + '/演示.base' };
  for (const part of ['icon', 'count', 'content', 'spacer']) {
    assert.deepEqual(click(part), ['stop', 'open']);
  }
  for (const part of ['name', 'chevron', 'inline-rename']) assert.deepEqual(click(part), []);
  for (const option of [{ button: 1 }, { metaKey: true }, { shiftKey: true }, { defaultPrevented: true }]) {
    assert.deepEqual(click('icon', option), []);
  }
  row.dataset.path = '00.视频收藏/子目录/演示';
  assert.deepEqual(click('icon'), []);
  row.dataset.path = '00.视频收藏/视图';
  assert.deepEqual(click('icon'), []);
  row.dataset.path = path;
  row.querySelector = () => null;
  assert.deepEqual(click('icon'), []);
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
  verifyGalleryButtons(pc);
  verifyPlatformRows(pc);
  verifyPlatformRows(phone);
  console.log('Passed: platform row navigation, native controls, modifiers and folders without gallery links.');
  await verifyAuthorNavigation(pc);
  await verifyAuthorNavigation(phone);
  await verifyAutoplayNext(await start(true));
  await verifyAutoplayNext(await start(false));
  console.log('Passed: opt-in autoplay next, pause, embeds, tab changes, progress, ordering and end of folder on desktop and mobile.');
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
