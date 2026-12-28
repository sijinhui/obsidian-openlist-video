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
const click = { preventDefault: noop, stopPropagation: noop };
const tick = () => new Promise(resolve => setImmediate(resolve));
class Observer {
  constructor(callback) { this.callback = callback; }
  observe() {} disconnect() {} unobserve() {}
}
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
  addSettingTab(tab) { this.settingsTab = tab; tab.plugin = this; }
  addCommand() { assert(!this.mobileMedia); }
  registerMarkdownCodeBlockProcessor(type, render) {
    if (type === 'openlist-authors') {
      this.renderAuthors = render;
      return;
    }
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
const storage = {
  isEncryptionAvailable: () => true,
  getSecret: key => secrets.get(key) ?? null,
  listSecrets: () => [...secrets.keys()],
  setSecret(key, value) { secrets.set(key, value); this.changed?.(); },
  deleteSecret(key) { secrets.delete(key); this.changed?.(); },
  on(event, callback) { assert.equal(event, 'changed'); this.changed = callback; },
};
const account = { origin, token: 'test-token', nfoRoot: mount, nfoDirectory: '/private/local' };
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
async function start(desktop, workspace = {}, timers = globalThis, services = {}) {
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
  const doc = { querySelectorAll: () => [] };
  const renderBylines = new Function('module','require','document','ResizeObserver','MutationObserver','IntersectionObserver','fetch',
    'setTimeout','clearTimeout', fs.readFileSync('dist/main.js','utf8') + '\nreturn renderCardBylines;')(
      module, load, doc, Observer, Observer, Observer, fetch, timers.setTimeout, timers.clearTimeout);
  verifyCardBylines(renderBylines);
  const p = new module.exports();
  p.doc = doc;
  p.manifest = manifest;
  p.app = { ...app, ...services, workspace: { ...app.workspace, containerEl: {}, ...workspace }, secretStorage: desktop ? storage : undefined };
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
  constructor(tagName, options) {
    this.tagName = tagName;
    this.options = options;
    this.dataset = {};
    this.children = [];
    this.style = { setProperty: (k, v) => this.style[k] = v, removeProperty: k => delete this.style[k] };
  }
  createEl(tag, opts) {
    const el = new Element(tag, opts);
    this.children.push(el);
    if (tag === 'video') {
      el.paused = true;
      el.play = () => { el.paused = false; el.onplay(); };
      this.video = el;
    }
    return el;
  }
  createDiv(opts) { return this.createEl('div', opts); }
  createSpan(opts) { return this.createEl('span', opts); }
  hasAttribute(key) { return this[key] != null; }
  removeAttribute(key) { delete this[key]; }
  get shell() { return this.children.find(c => c.options.cls === 'ol-player-shell'); }
  get startButton() { return this.shell.children.find(c => c.options.cls === 'ol-start'); }
  empty() { this.children = []; }
  setAttribute(key, value) { this[key] = value; } setText(t) { this.text = t; } before() {} remove() {}
}
async function verifyOfflineGallery(plugin) {
  const { art } = plugin;
  const cards = ['bases-cards-cover', 'card-cover-wrapper', 'nn-file-thumbnail'].map(name => {
    const el = new Element('DIV');
    el.isConnected = true;
    el.classList = { contains: cls => cls === name };
    el.closest = () => ({
      dataset: { path: sourcePath },
      querySelector: () => ({ dataset: { href: sourcePath } }),
    });
    return el;
  });
  plugin.doc.querySelectorAll = () => cards;
  const visible = flag => art.observer.callback(cards.map(target =>
    ({ target, isIntersecting: flag, intersectionRatio: Number(flag) })));
  const data = new Map();
  data.put = (value, key) => data.set(key, value);
  let reads = 0;
  art.cache.run = async (mode, run) => {
    if (mode === 'readonly') reads++;
    return run(data);
  };
  let downloads = 0;
  art.fetchCover = async () => { downloads++; return new Blob(['jpeg']); };
  plugin.app.vault = { ...app.vault, getMarkdownFiles: () => [note] };
  plugin.decorate();
  visible(true);
  await tick();
  assert(cards.every(el => !el.dataset.olArt));
  visible(false);
  visible(true);
  await tick();
  assert.equal(downloads, 0);
  assert.equal(requests, 0);
  await art.cacheMissing();
  assert(cards.every(el => el.dataset.olArt === 'local'));
  const before = reads;
  await art.cacheMissing();
  assert.equal(reads, before);
  assert.equal(downloads, 1);
  visible(true);
  await tick();
  const urls = cards.map(el => el.style['--ol-loaded-image']);
  assert.equal(new Set(urls).size, 1);
  assert.match(urls[0], /blob:/);
  assert(!JSON.stringify([...data]).includes(signs[id]));
  meta.openlist_stamp = 'changed';
  plugin.decorate();
  visible(true);
  await tick();
  assert(cards.every(el => !el.dataset.olArt));
  assert.equal(downloads, 1);
  assert.equal(requests, 0);
  delete meta.openlist_stamp;
  await art.cache.clear();
  assert.equal(data.size, 0);
  assert(!await art.cache.has(meta));
  art.destroy();
}
async function verifyPlaybackCovers(desktop) {
  const timers = new Map();
  const plugin = await start(desktop, {}, {
    setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
  });
  const { art, settingsTab } = plugin;
  const fire = () => {
    assert.deepEqual([...timers.values()], [5000]);
    const [fn] = timers.keys();
    timers.delete(fn);
    fn();
  };
  const files = [note, ...[1, 2, 3].map(n => ({
    path: '00.视频收藏/' + n + '.md',
    meta: { openlist_id: String(n).padStart(16, '0'), source: origin + '/media/演示/' + n + '.mp4' },
  }))];
  files[3].meta.source = origin + '/media/其他/3.mp4';
  plugin.settings.root = '/media/演示';
  plugin.app.vault = { ...app.vault, getMarkdownFiles: () => files };
  plugin.app.metadataCache = { getFileCache: file => ({ frontmatter: file.meta || meta }) };
  const cached = new Set([meta]), attempts = [];
  art.cache.has = async m => cached.has(m);
  art.cache.write = async m => cached.add(m);
  let release;
  art.fetchCover = async m => {
    attempts.push(m);
    if (attempts.length === 1) {
      await new Promise(resolve => { release = resolve; });
      throw Error('missing poster');
    }
    return new Blob(['jpeg']);
  };
  const el = new Element();
  plugin.render(id, el, { sourcePath, addChild: noop });
  const video = el.shell.video;
  await el.startButton.onclick(click);
  assert.equal(timers.size, 0); // play alone can still fail.
  video.onplaying();
  art.scheduleCaching(); // Another video starts before the timer fires.
  assert.equal(attempts.length, 0);
  fire();
  await tick();
  assert.deepEqual(attempts, [files[1].meta]);
  settingsTab.hide();
  assert(!art.caching.controller.signal.aborted);
  art.scheduleCaching();
  assert.equal(timers.size, 0);
  release();
  await tick();
  assert.deepEqual(attempts, [files[1].meta, files[2].meta]);
  assert(cached.has(files[2].meta));
  assert(!art.caching);
  video.onplaying(); // Buffering ends during the same playback.
  assert.equal(timers.size, 0);
  art.scheduleCaching();
  fire();
  await tick();
  assert.deepEqual(attempts.slice(2), [files[1].meta]); // Retry only the failure.

  art.scheduleCaching();
  const manual = art.cacheMissing();
  assert.equal(timers.size, 0);
  settingsTab.hide();
  assert.match(await manual, /已停止/);
  plugin.settings.autoCacheCovers = false;
  art.scheduleCaching();
  assert.equal(timers.size, 0);
  cached.delete(meta);
  assert.match(await art.cacheMissing(), /已补齐 1 张/);
  plugin.settings.autoCacheCovers = true;
  art.scheduleCaching();
  art.destroy();
  assert.equal(timers.size, 0);
}
async function verifyMissingSign() {
  const plugin = await start(false);
  delete plugin.mobileMedia.shared.signs[id];
  const el = new Element();
  meta.progress = 8;
  plugin.render(id, el, { sourcePath, addChild: noop });
  delete meta.progress;
  const video = Object.assign(el.shell.video, {
    isConnected: true, clientWidth: 320, clientHeight: 180, closest: () => ({}),
  });
  const playback = plugin.playback;
  playback.workspace.activeLeaf = {
    view: { file: note, getViewType: () => 'markdown', containerEl: { contains: () => true } },
  };
  plugin.settings.autoplay = true;
  playback.schedule();
  await playback.start(); // Hover or embed, even when autoplay is on.
  assert(!video.src);
  assert.equal(requests, 0);
  video.closest = () => null;
  plugin.settings.autoplay = false;
  playback.schedule();
  await playback.start();
  await tick();
  assert(!video.src);
  assert.equal(requests, 0);
  const resume = el.children.find(c => c.options.cls === 'ol-actions').children.find(c =>
    c.options.cls.includes('ol-resume'));
  await resume.onclick(click);
  assert.equal(requests, 2);
  assert.equal(new URL(video.src).searchParams.get('sign'), 'renewed');
  assert.equal(video.currentTime, 8);
  assert(!video.paused);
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
  let video, playButton;
  const render = () => {
    const file = view.file, child = new Component(), el = new Element();
    const connect = plugin.makeDetails(child, el, file, file.meta, file.meta.openlist_id);
    if (plugin.mobileMedia) plugin.mobileMedia.shared.signs[file.meta.openlist_id] = 'mock';
    else plugin.art.credentials()[file.meta.openlist_id] = 'mock';
    plugin.mountVideo(child, el, file, file.meta, connect);
    playButton = el.startButton;
    video = Object.assign(el.shell.video, {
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
  assert(!video.src);
  await playButton.onclick(click);
  assert(video.src);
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
  plugin.art.destroy();
}
async function verifyGallerySearch(desktop) {
  const events = {};
  const plugin = await start(desktop, { on(name, callback) { events[name] = callback; } });
  const workspace = plugin.app.workspace;
  plugin.doc.querySelector = () => null;
  plugin.doc.body = {};
  const home = '00.视频收藏/00.视频收藏.base';
  const link = { textContent: '‹ 视频收藏', dataset: { href: home }, closest: noop };
  const follow = options => plugin.doc.onclick({
    ...click, button: 0, target: { closest: () => link }, ...options,
  });
  function tab(path) {
    let changed;
    const leaf = {
      on(name, fn) {
        assert.equal(name, 'history-change');
        changed = fn;
        return fn;
      },
      offref(fn) { assert.equal(fn, changed); changed = null; },
      history: { backHistory: [], back() { show(this.backHistory.pop().eState.views); } },
    };
    function show(views = {}) {
      const controller = {
        viewEstates: {}, query: null,
        getSearchQuery() { return this.query; },
        updateSearchQuery(q) { this.query = q; },
        searchMenu: {
          register(fn) { this.unload = fn; },
          open() { this.value = controller.query; },
        },
      };
      workspace.activeLeaf = leaf;
      leaf.view = { getViewType: () => 'bases', file: { path }, controller };
      events['file-open']();
      events['active-leaf-change']();
      // The host applies ephemeral state after file-open, before history-change.
      controller.viewEstates = views;
      changed?.();
      return controller;
    }
    function openNote(query) {
      const c = leaf.view.controller;
      c.query = query;
      c.searchMenu.unload?.();
      c.query = null;
      leaf.view = { getViewType: () => 'markdown', getMode: () => 'preview', file: note, containerEl: { contains: () => true } };
      leaf.history.backHistory.push({ state: { state: { file: path } }, eState: { views: c.viewEstates } });
    }
    return { leaf, show, openNote };
  }
  const a = tab(home), b = tab(home);
  a.show();
  a.openNote('夏天');
  b.show();
  b.openNote('  北京 旅行 ');
  follow({ metaKey: true });
  assert.equal(b.leaf.view.file, note);
  follow();
  assert.equal(b.leaf.view.controller.searchMenu.value, '  北京 旅行 ');
  a.leaf.history.back();
  assert.equal(a.leaf.view.controller.searchMenu.value, '夏天');
  a.openNote('');
  follow();
  assert.equal(a.leaf.view.file, note);
  a.leaf.history.back();
  assert.equal(a.leaf.view.controller.query, null);
  a.openNote('秋天');
  assert.equal(a.show().query, null, 'Freshly opening a Base must not reuse a previous search');
  const platform = tab('00.视频收藏/抖音/抖音.base');
  platform.show();
  platform.openNote('秋天');
  follow();
  assert.equal(platform.leaf.view.controller.query, '秋天');
  const other = tab('其他/其他.base');
  other.show();
  other.openNote('其他');
  follow();
  assert.equal(other.leaf.view.file, note);

  const first = { path: '00.视频收藏/其他/开头.md' };
  const last = { path: '00.视频收藏/其他/结尾.md' };
  const files = [first, note, last];
  plugin.app.vault = { ...app.vault, getFileByPath: path => files.find(file => file.path === path) };
  const group = (...list) => ({ entries: list.map(file => ({ file })) });
  const list = tab('01.视频视图/我的收藏.base');
  const base = list.show();
  base.view = {
    data: { groupedData: [group(first, note), group(first), group({ path: '00.视频收藏/删除.md' }, last)] },
    isGroupCollapsed: g => g.entries.length === 1,
    virtualItems: [{ cardData: { path: first.path } }],
  };
  list.openNote('示例');
  const { leaf } = list;
  let saves = 0;
  const video = {
    paused: false, isConnected: true, clientWidth: 300, clientHeight: 200, closest: () => null,
    pause() { this.paused = true; },
  };
  plugin.playback.players.set(video, { file: note, child: {
    async saveBeforeUnload() { await tick(); saves++; return true; },
  } });
  const opened = [];
  leaf.setViewState = async ({ type, state, popstate }) => {
    assert.equal(type, 'markdown');
    assert.equal(state.mode, 'preview');
    assert.equal(popstate, true);
    assert.equal(saves, 1, 'Wait for progress to be saved before leaving the note');
    assert(video.paused);
    leaf.view.file = plugin.app.vault.getFileByPath(state.file);
    opened.push(leaf.view.file);
  };
  const key = (key, options = {}) => plugin.doc.onkeydown({
    ...click, key, target: plugin.doc.body, ...options,
  });
  for (const options of [{ isComposing: true }, { metaKey: true }, { shiftKey: true }, { repeat: true },
    { target: { isContentEditable: true } }, { target: { closest: () => ({}) } }]) await key('ArrowDown', options);
  assert.equal(saves, 0);
  await Promise.all([key('ArrowDown'), key('ArrowDown')]);
  await key('ArrowDown');
  await key('ArrowUp');
  await key('ArrowUp');
  await key('ArrowUp');
  assert.deepEqual(opened, [last, note, first]);
  assert.equal(leaf.history.backHistory.length, 1);
  plugin.settings.autoplayNext = true;
  const live = plugin.playback.players.get(video);
  Object.assign(live, { file: first, meta });
  await plugin.playback.playNext(video, Promise.resolve(true));
  assert.equal(leaf.view.file, note);
  clearTimeout(plugin.playback.timer);
  follow();
  assert.equal(leaf.view.controller.searchMenu.value, '示例');
  const unsorted = list.show();
  unsorted.view = { data: { groupedData: [group(note, last, first)] },
    sortState: { isShuffled: true, order: [first, note, last] } };
  list.openNote('');
  await key('ArrowUp');
  assert.equal(leaf.view.file, first);
  follow();
  assert.equal(leaf.view.controller.query, null);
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
async function verifyFollowing(desktop) {
  const path = '01.视频视图/我的作者.md';
  const first = { ...note, meta: { ...meta, title: '旧作', author: ' 小王、老李、小王', favorite: true, published: '2025-02-01' } };
  const notes = [first, { path: '00.视频收藏/其他.md', meta: { ...meta, author: '小王子' } }];
  const events = {};
  const on = (type, fn) => (events[type] ??= []).push(fn);
  const changed = file => events.changed.forEach(fn => fn(file));
  let page, directory, readOnly = false;
  const services = {
    vault: {
      adapter, on, getMarkdownFiles: () => notes,
      getFileByPath: p => p === path ? page : null,
      getAbstractFileByPath: p => p === '01.视频视图' ? directory : null,
      createFolder: async p => { assert.equal(p, '01.视频视图'); directory = true; },
      create: async (p, text) => {
        assert(directory && !page);
        assert.equal(p, path);
        assert(text.includes('```openlist-authors'));
        page = { path, meta: { openlist_following: JSON.parse(text.match(/openlist_following: (.*)/)[1]) } };
      },
    },
    metadataCache: { on, getFileCache: file => ({ frontmatter: file.meta }) },
    fileManager: { processFrontMatter: async (file, apply) => {
      assert.equal(file, page);
      if (readOnly) throw Error('read-only');
      apply(file.meta);
    } },
  };
  const plugin = await start(desktop, {}, globalThis, services);
  const player = () => {
    const el = new Element();
    plugin.makeDetails(new Component(), el, first, first.meta, id);
    return el.children[0].children.filter(c => c.options.cls === 'ol-author-group').map(c => c.children[1]);
  };
  const [wang, li] = player(), [another] = player();
  assert.equal(wang['aria-pressed'], 'false');
  await Promise.all([wang.onclick(click), li.onclick(click)]);
  assert.deepEqual(page.meta.openlist_following, ['小王', '老李']);
  assert.equal(another['aria-pressed'], 'true');
  const el = new Element();
  plugin.renderAuthors('', el, { addChild: noop, sourcePath: path });
  const rows = () => el.children[0].children.slice(1);
  assert.equal(rows().length, 2);
  const latest = { path: '00.视频收藏/新作.md', meta: { ...meta, openlist_id: '3333333333333333',
    title: '新作', author: ['小王', '小张'], published: '2026-01-01' } };
  notes.push(latest);
  changed(latest);
  await new Promise(resolve => setTimeout(resolve, 300));
  const [open, star] = rows()[0].children;
  assert.equal(open.children[0].options.text, '小王');
  assert.equal(open.children[1].options.text, '2 个视频 · 2026-01-01');
  open.onclick(click);
  assert.deepEqual(picker.getSuggestions('').map(v => v.title), ['新作', '旧作']);
  await star.onclick(click);
  assert.deepEqual(page.meta.openlist_following, ['老李']);
  assert.equal(wang['aria-pressed'], 'false');
  assert.equal(another['aria-pressed'], 'false');
  assert.equal(first.meta.favorite, true);
  readOnly = true;
  await li.onclick(click);
  assert.match(notice, /关注名单保存失败/);
  assert.equal(li['aria-pressed'], 'true');
  readOnly = false;
  page.meta.openlist_following = [];
  changed(page);
  assert.equal(li['aria-pressed'], 'false');
  assert.equal(rows().length, 0);
  page.meta = { title: '同名的私人笔记' };
  await wang.onclick(click);
  assert.deepEqual(page.meta, { title: '同名的私人笔记' });
  assert.equal(wang['aria-pressed'], 'false');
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
  const buttons = el.children[0].children.filter(child => child.options.cls === 'ol-author-group')
    .map(group => group.children[0]);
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
  const binding = JSON.parse(secrets.get('openlist-api-session'));
  assert.deepEqual(binding, { origin, tokenId: 'openlist-token', nfoRoot: mount, nfoDirectory: account.nfoDirectory });
  assert.equal(secrets.get(binding.tokenId), account.token);
  await pc.sharing.publish();
  const path = manifest.dir + '/openlist-credentials.json';
  const raw = files.get(path);
  assert(!raw.includes(account.nfoDirectory));
  assert.deepEqual(JSON.parse(raw).signs, signs);
  const phone = await start(false);
  assert.equal(phone.mobileMedia.shared.token, account.token);
  storage.setSecret(binding.tokenId, 'rotated');
  await pc.sharing.pending;
  await phone.doc.onvisibilitychange();
  assert.equal(phone.mobileMedia.shared.token, 'rotated');
  assert.deepEqual(phone.mobileMedia.shared.signs, signs);
  storage.setSecret(binding.tokenId, account.token);
  await pc.sharing.pending;
  await phone.doc.onvisibilitychange();
  assert.equal(phone.mobileMedia.shared.token, account.token);
  assert.equal((await phone.mobileMedia.resolve('/media/演示/视频.mp4', id)).poster.sign, 'poster');
  await assert.rejects(phone.sharing.publish());
  const el = new Element();
  phone.render(id, el, { sourcePath, addChild: noop });
  await tick();
  assert(!el.shell.video.src);
  await el.startButton.onclick(click);
  const url = new URL(el.shell.video.src);
  assert.equal(url.searchParams.get('sign'), signs[id]);
  assert.equal(decodeURIComponent(url.pathname), '/d/media/演示/视频.mp4');
  assert(!url.href.includes(account.token));
  verifyGalleryButtons(pc);
  await verifyGallerySearch(true);
  await verifyGallerySearch(false);
  console.log('Passed: gallery search history, note return link, tab isolation, fresh opens and cleared queries.');
  console.log('Passed: filtered arrow navigation, progress, editing guards, list autoplay, shuffle and one-step return.');
  verifyPlatformRows(pc);
  verifyPlatformRows(phone);
  await verifyOfflineGallery(await start(true));
  await verifyOfflineGallery(await start(false));
  await verifyPlaybackCovers(true);
  await verifyPlaybackCovers(false);
  console.log('Passed: delayed playback cover caching, single job, scope, retry, manual controls and cleanup.');
  console.log('Passed: gallery, Dynamic Views and sidebar use local covers only, including misses and stale entries.');
  console.log('Passed: platform row navigation, native controls, modifiers and folders without gallery links.');
  await verifyAuthorNavigation(pc);
  await verifyAuthorNavigation(phone);
  await verifyFollowing(true);
  await verifyFollowing(false);
  console.log('Passed: independent author follows, offline list, sync updates, write errors and conflicts on desktop and mobile.');
  await verifyAutoplayNext(await start(true));
  await verifyAutoplayNext(await start(false));
  console.log('Passed: opt-in autoplay next, pause, embeds, tab changes, progress, ordering and end of folder on desktop and mobile.');
  assert.equal(requests, 0);
  console.log('Passed: Notebook Navigator author selection, joined credits, sidebar reveal and offline fallback on desktop and mobile.');
  const bad = new Element();
  meta.source = 'https://other.example.com/media/test.mp4';
  phone.render(id, bad, { sourcePath, addChild: noop });
  await bad.startButton.onclick(click);
  assert(!bad.shell.video.src);
  assert.equal(bad.startButton.text, '重试');
  meta.source = source;
  await verifyMissingSign();
  console.log('Passed: no lookup in previews or manual mode until resume, then only the requested video.');
  const fresh = await phone.mobileMedia.resolve('/media/演示/视频.mp4', id, true);
  assert.equal(fresh.sign, 'renewed');
  assert.equal(requests, 4);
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
