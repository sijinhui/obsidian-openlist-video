// Keep private thumbnails outside the vault and shared credentials.
class CoverCache {
  constructor(vault) {
    this.vault = vault;
    // Avoid reading every JPEG again when the next video starts.
    this.versions = new Map();
  }
  open() {
    if (!this.db) this.db = new Promise((resolve, reject) => {
      const scope = this.vault.adapter.getBasePath?.() || this.vault.getName();
      const request = indexedDB.open('openlist-covers-' + scope, 1);
      request.onupgradeneeded = () => request.result.createObjectStore('covers');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result);
    });
    return this.db;
  }
  async run(mode, operation) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('covers', mode);
      const result = operation(tx.objectStore('covers'));
      tx.oncomplete = () => resolve(result.result);
      tx.onabort = () => reject(tx.error);
    });
  }
  async lookup(m) {
    const item = await this.run('readonly', store => store.get(m.openlist_id));
    if (item && item.source === m.source && item.stamp === m.openlist_stamp) {
      this.versions.set(m.openlist_id, { source: item.source, stamp: item.stamp });
      return item;
    }
    this.versions.delete(m.openlist_id);
  }
  async has(m) {
    const known = this.versions.get(m.openlist_id);
    if (known && known.source === m.source && known.stamp === m.openlist_stamp) return true;
    return !!(await this.lookup(m));
  }
  async read(m) {
    const item = await this.lookup(m);
    if (item) return new Blob([item.bytes], { type: 'image/jpeg' });
  }
  async write(m, blob) {
    const item = { source: m.source, stamp: m.openlist_stamp, bytes: await blob.arrayBuffer() };
    await this.run('readwrite', store => store.put(item, m.openlist_id));
    this.versions.set(m.openlist_id, { source: item.source, stamp: item.stamp });
  }
  async clear() {
    await this.run('readwrite', store => store.clear());
    this.versions.clear();
  }
  close() {
    this.versions.clear();
    this.db?.then(db => db.close(), () => {});
    this.db = null;
  }
}

function addCoverSettings(tab, el) {
  const { plugin } = tab;
  const { art } = plugin;
  new Setting(el).setName('播放时自动补齐本机封面')
    .setDesc('视频开始播放 5 秒后，在后台逐个补齐当前扫描目录内缺失的封面。可能唤醒其他硬盘。')
    .addToggle(toggle => toggle.setValue(plugin.settings.autoCacheCovers !== false).onChange(async value => {
      plugin.settings.autoCacheCovers = value;
      if (!value && (!art.caching || art.caching.automatic)) art.stopCaching();
      await plugin.saveData(plugin.settings);
    }));
  const help = '列表和侧栏只读本机缩略图。补齐时会访问 NAS，按当前扫描目录处理已有视频笔记。缩略图保存在此设备，不随仓库同步。';
  const setting = new Setting(el).setName('本机封面').setDesc(help);
  let run, clear;
  setting.addButton(button => {
    run = button;
    button.onClick(async () => {
      if (art.caching) {
        art.stopCaching();
        return;
      }
      try {
        const result = await art.cacheMissing();
        if (result) new Notice(result);
      } catch {
        new Notice('未能补齐封面，请检查本机存储空间、连接设置和扫描目录。');
      }
    });
  });
  setting.addButton(button => {
    clear = button.setButtonText('清除本机封面').onClick(async () => {
      if (art.caching) return;
      art.stopCaching();
      try {
        await art.cache.clear();
        art.refresh();
        new Notice('已清除此仓库在本机缓存的封面。');
      } catch {
        new Notice('清除本机封面失败。');
      }
    });
  });
  art.onCacheChange = job => {
    setting.setDesc(job?.progress || help);
    run.setButtonText(job ? (job.automatic ? '停止后台补齐' : '停止') : '补齐本机封面');
    clear.setDisabled(!!job);
  };
  art.onCacheChange(art.caching);
}
