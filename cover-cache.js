// Only an explicit "补齐本机封面" writes images. Use device storage outside the
// vault so a private thumbnail never gets bundled with a note or shared sign.
class CoverCache {
  constructor(vault) {
    this.vault = vault;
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
  async read(m) {
    const item = await this.run('readonly', store => store.get(m.openlist_id));
    if (item && item.source === m.source && item.stamp === m.openlist_stamp) {
      return new Blob([item.bytes], { type: 'image/jpeg' });
    }
  }
  async write(m, blob) {
    const item = { source: m.source, stamp: m.openlist_stamp, bytes: await blob.arrayBuffer() };
    await this.run('readwrite', store => store.put(item, m.openlist_id));
  }
  clear() {
    return this.run('readwrite', store => store.clear());
  }
  close() {
    this.db?.then(db => db.close(), () => {});
    this.db = null;
  }
}

function addCoverSettings(tab, el) {
  const { art } = tab.plugin;
  const help = '列表和侧栏只读本机缩略图。补齐时会访问 NAS，按当前扫描目录处理已有视频笔记。缩略图保存在此设备，不随仓库同步。';
  const setting = new Setting(el).setName('本机封面').setDesc(help);
  let clear;
  setting.addButton(button => button.setButtonText('补齐本机封面').onClick(async () => {
    if (art.caching) {
      art.caching.abort();
      return;
    }
    button.setButtonText('停止');
    clear.setDisabled(true);
    try {
      const result = await art.cacheMissing(text => setting.setDesc(text));
      new Notice(result);
    } catch {
      new Notice('未能补齐封面，请检查本机存储空间、连接设置和扫描目录。');
    } finally {
      setting.setDesc(help);
      button.setButtonText('补齐本机封面');
      clear.setDisabled(false);
    }
  }));
  setting.addButton(button => {
    clear = button.setButtonText('清除本机封面').onClick(async () => {
      if (art.caching) return;
      try {
        await art.cache.clear();
        art.refresh();
        new Notice('已清除此仓库在本机缓存的封面。');
      } catch {
        new Notice('清除本机封面失败。');
      }
    });
  });
}
