const assert = require('node:assert/strict'), fs = require('node:fs');
const source = ['planner.js', 'openlist.js', 'settings.js', 'sync.js', 'cover-cache.js'].map(f => fs.readFileSync(f, 'utf8')).join('\n');
const origin = 'https://media.example.com', root = '/media', auth = 'openlist-api-session';
const legacy = { origin, token: 'legacy-token', nfoRoot: root, nfoDirectory: '/private/nfo' };
const values = new Map([[auth, JSON.stringify(legacy)], ['openlist-token', 'unrelated']]);
const store = {
  isEncryptionAvailable: () => true,
  listSecrets: () => [...values.keys()],
  getSecret: key => values.get(key) ?? null,
  setSecret(key, value) { values.set(key, value); this.changed?.(); },
  deleteSecret(key) { values.delete(key); this.changed?.(); },
  on(event, callback) { assert.equal(event, 'changed'); this.changed = callback; },
};
const fields = new Map(), buttons = new Map();
class Control {
  constructor() { this.inputEl = {}; }
  setPlaceholder() { return this; }
  setButtonText(label) { buttons.set(label, this); return this; }
  setValue(value) { this.value = value; return this; }
  getValue() { return this.value; }
  setCta() { return this; }
  setDisabled() {}
  onClick(fn) { this.click = fn; return this; }
  onChange(fn) { this.change = fn; return this; }
}
class SecretComponent extends Control {}
class Setting {
  setName(label) { this.label = label; return this; }
  setDesc() { return this; }
  addComponent(fn) { fields.set(this.label, fn({})); return this; }
  addText(fn) { const field = new Control(); fields.set(this.label, field); fn(field); return this; }
  addButton(fn) { fn(new Control()); return this; }
  addToggle(fn) { return this.addText(fn); }
}
const obsidian = { Setting, SecretComponent, Modal: class {}, PluginSettingTab: class {} };
let notice, shared, writes = 0, saved, requests = 0;
const plugin = {
  app: { vault: { adapter: {
    exists: async () => !!shared,
    write: async (_, value) => { shared = value; writes++; },
    remove: async () => { shared = null; },
  } } },
  manifest: { dir: '.obsidian/plugins/openlist-pilot' }, settings: {}, sync: { root },
  saveData: async data => { saved = data; }, registerEvent() {},
  art: { refresh() {}, stopCaching() { this.caching?.controller.abort(); } },
};
const platform = { isDesktopApp: true };
const api = new Function('require', 'SERVER', 'KEY', 'linkKey', 'Platform', 'Notice', 'store', 'test', source +
  '\nsecretStore=store; authenticate=test; return {migrateSession, storedSession, VaultCredentials, addConnectionSettings, addCoverSettings};')(
  name => name === 'obsidian' ? obsidian : require(name), origin, 'links', () => 'links', platform,
  class { constructor(message) { notice = message; } }, store,
  async (server, scope, token) => {
    requests++;
    if (token === 'rejected') throw Error('认证失败。');
    return { origin: server, token };
  });
const tab = { plugin, display() { fields.clear(); buttons.clear(); api.addConnectionSettings(this, {}); } };
const picker = () => fields.get('OpenList 令牌（Token）');
const save = () => buttons.get('测试连接并保存').click();
(async () => {
  for (const failKey of ['openlist-token-2', auth]) {
    const broken = { ...store, setSecret(key, value) {
      if (key !== failKey) store.setSecret(key, value);
    } };
    assert.throws(() => api.migrateSession(broken));
    assert.deepEqual(api.storedSession(origin), legacy);
    assert.equal(values.size, 2);
  }
  api.migrateSession();
  api.migrateSession();
  assert.equal(values.get('openlist-token'), 'unrelated');
  assert.equal(values.get('openlist-token-2'), legacy.token);
  assert.equal(values.size, 3);
  assert.equal(api.storedSession(origin).nfoDirectory, legacy.nfoDirectory);
  assert.equal(api.storedSession('https://other.example.com'), null);
  plugin.sharing = new api.VaultCredentials(plugin);
  plugin.sharing.watch(plugin);
  tab.display();
  assert(picker() instanceof SecretComponent);
  assert.equal(picker().value, 'openlist-token-2');
  fields.get('OpenList 地址').change('https://other.example.com');
  assert.equal(picker().value, '');
  await save();
  assert.equal(requests, 0);
  tab.display();
  picker().change(auth);
  await save();
  assert.equal(requests, 0);
  store.setSecret('new-key', 'rejected');
  picker().change('new-key');
  await save();
  assert.equal(notice, '认证失败。');
  assert.equal(api.storedSession(origin).token, legacy.token);
  store.setSecret('new-key', 'valid-token');
  plugin.art.caching = { controller: new AbortController(), automatic: true };
  api.addCoverSettings(tab, {});
  const auto = fields.get('播放时自动补齐本机封面');
  assert.equal(auto.value, true);
  await auto.change(false);
  assert(plugin.art.caching.controller.signal.aborted);
  assert.equal(saved.autoCacheCovers, false);
  plugin.art.caching = { controller: new AbortController(), automatic: false };
  const saveData = plugin.saveData;
  plugin.saveData = async () => { throw Error('disk error'); };
  await save();
  assert.equal(api.storedSession(origin).token, legacy.token);
  assert(!plugin.art.caching.controller.signal.aborted);
  plugin.saveData = saveData;
  await save();
  assert(plugin.art.caching.controller.signal.aborted);
  assert.equal(api.storedSession(origin).token, 'valid-token');
  assert.equal(api.storedSession(origin).nfoDirectory, legacy.nfoDirectory);
  assert.deepEqual(saved, { server: origin, root, mount: root, autoplay: true, autoplayNext: false, autoCacheCovers: false });
  assert.equal(shared, undefined);
  await fields.get('通过 iCloud 共享播放授权').change(true);
  assert.deepEqual(JSON.parse(shared), { origin, mount: root, token: 'valid-token', signs: {} });
  store.setSecret('another-key', 'ignored');
  await plugin.sharing.pending;
  assert.equal(writes, 1);
  store.setSecret('new-key', 'rotated');
  await plugin.sharing.disable();
  assert.equal(shared, null);
  // Change the key after the first write starts but before it completes.
  const adapter = plugin.app.vault.adapter, write = adapter.write;
  async function changeDuringPublish(change) {
    adapter.write = async (...args) => {
      adapter.write = write;
      change();
      await write(...args);
    };
    await plugin.sharing.publish();
    await plugin.sharing.pending;
  }
  await changeDuringPublish(() => store.setSecret('new-key', 'updated'));
  assert.equal(JSON.parse(shared).token, 'updated');
  await plugin.sharing.disable();
  await changeDuringPublish(() => store.deleteSecret('new-key'));
  assert.equal(shared, null);
  assert.equal(plugin.sharing.enabled, false);
  store.setSecret('new-key', 'rotated');
  await plugin.sharing.publish();
  store.deleteSecret('new-key');
  await plugin.sharing.pending;
  assert.equal(shared, null);
  assert.equal(api.storedSession(origin), null);
  store.setSecret('new-key', 'restored');
  await plugin.sharing.publish();
  plugin.art.caching = { controller: new AbortController(), automatic: true };
  await buttons.get('解除令牌绑定').click();
  assert(plugin.art.caching.controller.signal.aborted);
  assert.equal(shared, null);
  assert.equal(values.get('new-key'), 'restored');
  assert.equal(api.storedSession(origin), null);
  platform.isDesktopApp = false;
  store.isEncryptionAvailable = () => false;
  tab.display();
  assert.equal(picker().inputEl.type, 'password');
  picker().inputEl.value = 'temporary';
  await save();
  assert.equal(api.storedSession(origin).token, 'temporary');
  assert(!values.has(auth));
  await buttons.get('清除临时令牌').click();
  assert.equal(api.storedSession(origin), null);
  console.log('Passed: migration, collisions, rollback, picker, origin binding, rotation, disabling sharing, unlink and mobile fallback.');
})();
