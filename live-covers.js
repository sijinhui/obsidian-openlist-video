function mediaURL(path, sign, thumb = false) {
  if (
    typeof sign !== 'string' || !sign || !path.startsWith(defaultRoot + '/') ||
    path.split('/').some((x) => x === '..' || x === '.') || /[\x00-\x1f\\]/.test(path)
  ) throw Error('Invalid media');
  const u = new URL('/d' + urlPath(path).slice(SERVER.length), SERVER);
  if (thumb) u.searchParams.set('type', 'thumb');
  u.searchParams.set('sign', sign);
  u.searchParams.set('client', 'obsidian-cards');
  return u.href;
}
async function thumbnail(image, width, height) {
  const canvas = document.createElement('canvas');
  const ratio = Math.min(1, 480 / width, 640 / height);
  canvas.width = Math.max(1, Math.round(width * ratio));
  canvas.height = Math.max(1, Math.round(height * ratio));
  canvas.getContext('2d', { alpha: false }).drawImage(image, 0, 0, canvas.width, canvas.height);
  const out = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', .82));
  if (!out) throw Error('decode');
  return out;
}
async function nativeFrame(url, signal) {
  const v = document.createElement('video');
  v.crossOrigin = 'anonymous';
  v.preload = 'metadata';
  v.muted = true;
  v.playsInline = true;
  try {
    await new Promise((resolve, reject) => {
      const quit = () => reject(Error('cancelled'));
      signal.addEventListener('abort', quit, { once: true });
      v.onerror = () => reject(Error('codec'));
      v.onloadedmetadata = () => {
        if (!Number.isFinite(v.duration) || !v.videoWidth) return reject(Error('metadata'));
        v.currentTime = Math.min(2.5, v.duration * .20);
      };
      v.onseeked = () => resolve();
      v.src = url;
    });
    if (signal.aborted) throw Error('cancelled');
    return thumbnail(v, v.videoWidth, v.videoHeight);
  } finally {
    v.onloadedmetadata = v.onerror = v.onseeked = null;
    v.removeAttribute('src');
    v.load();
  }
}
async function remoteImage(url, signal) {
  const response = await fetch(url, {
    signal,
    cache: 'no-store',
    redirect: 'error',
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
  });
  if (
    !response.ok || !/^image\/(jpeg|png|webp)\b/i.test(response.headers.get('Content-Type') || '') ||
    Number(response.headers.get('Content-Length')) > 33554432
  ) {
    await response.body?.cancel();
    throw Error('invalid image');
  }
  const blob = await response.blob();
  const bitmap = await createImageBitmap(blob);
  try {
    return await thumbnail(bitmap, bitmap.width, bitmap.height);
  } finally {
    bitmap.close();
  }
}
class LiveArtwork {
  constructor(plugin) {
    this.plugin = plugin;
    this.nodes = new Map();
    this.entries = new Map();
    this.cache = new CoverCache(plugin.app.vault);
    this.observer = new IntersectionObserver((changes) => {
      for (const change of changes) {
        const row = this.nodes.get(change.target);
        if (!row) continue;
        if (change.isIntersecting && change.intersectionRatio > 0) this.enter(row);
        else this.leave(row);
      }
    });
    this.keys = null;
  }
  credentials() {
    if (this.keys === null) {
      try {
        this.keys = JSON.parse(this.plugin.app.secretStorage.getSecret(KEY) || '{}');
      } catch {
        this.keys = {};
      }
    }
    return this.keys;
  }
  paint(row, entry) {
    if (!entry.url || row.entry !== entry) return;
    const el = row.el;
    if (el.tagName === 'VIDEO') el.poster = entry.url;
    else el.style.setProperty('--ol-loaded-image', `url("${entry.url}")`);
    el.dataset.olArt = 'local';
  }
  clear(el) {
    if (el.tagName === 'VIDEO') el.removeAttribute('poster');
    else el.style.removeProperty('--ol-loaded-image');
    delete el.dataset.olArt;
  }
  showCover(entry, blob) {
    if (!blob || !entry?.users.size || entry.url) return;
    entry.url = URL.createObjectURL(blob);
    for (const user of entry.users) this.paint(user, entry);
  }
  enter(row) {
    if (row.entry || !row.el.isConnected) return;
    let entry = this.entries.get(row.key);
    if (!entry) {
      entry = { users: new Set() };
      this.entries.set(row.key, entry);
      // Visibility changes may only read local data, even on a cache miss.
      this.cache.read(row.m).then(blob => this.showCover(entry, blob))
        .catch(() => {}); // Storage unavailable: keep the original placeholder.
    }
    row.entry = entry;
    entry.users.add(row);
    this.paint(row, entry);
  }
  leave(row) {
    const e = row.entry;
    if (!e) return;
    this.clear(row.el);
    row.entry = null;
    e.users.delete(row);
    if (!e.users.size) {
      if (e.url) URL.revokeObjectURL(e.url);
      this.entries.delete(row.key);
    }
  }
  coverKey(m) {
    return JSON.stringify([m?.openlist_id, m?.source, m?.openlist_stamp]);
  }
  watch(el, m) {
    const id = m?.openlist_id, old = this.nodes.get(el);
    const key = this.coverKey(m);
    if (old?.key === key) return;
    if (old) this.drop(el);
    if (!validId(id)) return;
    this.nodes.set(el, { el, key, m });
    this.observer.observe(el);
  }
  drop(el) {
    const row = this.nodes.get(el);
    if (!row) return;
    this.observer.unobserve(el);
    this.leave(row);
    this.nodes.delete(el);
    el.style.removeProperty('--ol-progress');
    delete el.dataset.olDuration;
  }
  scheduleCaching() {
    if (this.closed || this.plugin.settings.autoCacheCovers === false || this.caching || this.cacheTimer != null) return;
    this.cacheTimer = setTimeout(() => {
      this.cacheTimer = null;
      if (this.plugin.settings.autoCacheCovers !== false) {
        this.cacheMissing(true).catch(() => {}); // Retry on the next playback without interrupting this one.
      }
    }, 5000);
  }
  stopCaching() {
    clearTimeout(this.cacheTimer);
    this.cacheTimer = null;
    this.caching?.controller.abort();
  }
  async cacheMissing(automatic = false) {
    if (this.closed || this.caching) return;
    // A manual run takes precedence over a pending playback timer.
    clearTimeout(this.cacheTimer);
    this.cacheTimer = null;
    const { app, sync } = this.plugin;
    const root = sync.root;
    const notes = [];
    for (const file of app.vault.getMarkdownFiles()) {
      if (!file.path.startsWith(FOLDER)) continue;
      const m = app.metadataCache.getFileCache(file)?.frontmatter;
      if (!validId(m?.openlist_id)) continue;
      try {
        if (under(videoPath(m), root)) notes.push(m);
      } catch {
        // Skip invalid mappings and notes from other servers.
      }
    }
    const job = this.caching = { automatic, controller: new AbortController() };
    const { signal } = job.controller;
    let added = 0, failed = 0;
    try {
      for (const [i, m] of notes.entries()) {
        if (signal.aborted) break;
        job.progress = `正在检查封面 ${i + 1} / ${notes.length}，已补齐 ${added} 张`;
        this.onCacheChange?.(job);
        if (await this.cache.has(m) || signal.aborted) continue;
        const blob = await this.fetchCover(m, signal).catch(() => null);
        if (signal.aborted) break;
        if (!blob) {
          failed++;
          continue;
        }
        await this.cache.write(m, blob);
        added++;
        this.showCover(this.entries.get(this.coverKey(m)), blob);
      }
      return `${signal.aborted ? '已停止。' : ''}已补齐 ${added} 张本机封面，${failed} 张获取失败。`;
    } finally {
      this.caching = null;
      this.onCacheChange?.(null);
    }
  }
  async fetchCover(m, signal) {
    const id = m.openlist_id, path = videoPath(m);
    const mobile = this.plugin.mobileMedia;
    const { sign, poster } = mobile
      ? await mobile.resolve(path, id)
      : { sign: this.credentials()[id], poster: this.credentials()['poster-' + id] };
    if (!sign || signal.aborted) return;
    const sources = [];
    if (
      poster && poster.path?.replace(/\/[^/]+$/, '') === path.replace(/\/[^/]+$/, '') &&
      /\.(jpe?g|webp|png)$/i.test(poster.path)
    ) sources.push(s => remoteImage(mediaURL(poster.path, poster.sign), s));
    if (!mobile) sources.push(s => nativeFrame(mediaURL(path, sign), s));
    sources.push(s => remoteImage(mediaURL(path, sign, true), s));
    for (const fetcher of sources) {
      if (signal.aborted) return;
      const attempt = new AbortController(), cancel = () => attempt.abort();
      signal.addEventListener('abort', cancel, { once: true });
      const timeout = setTimeout(cancel, 12000);
      try {
        return await fetcher(attempt.signal);
      } catch {
        // Try the next source only during a cache operation.
      } finally {
        clearTimeout(timeout);
        signal.removeEventListener('abort', cancel);
      }
    }
  }
  reconcile() {
    const keep = new Set();
    const covers = [
      '.ol-pilot .card[data-path] .card-cover-wrapper',
      '.bases-cards-item .bases-cards-cover',
      notebookNavigator.coverSelector,
    ].join(',');
    for (const el of document.querySelectorAll(covers)) {
      const native = el.classList.contains('bases-cards-cover');
      const filePath = native
        ? el.closest('.bases-cards-item').querySelector('[data-property="formula.视频"] .internal-link')?.dataset.href
        : el.closest('[data-path]')?.dataset.path;
      if (!filePath?.startsWith(FOLDER)) continue;
      const f = this.plugin.app.vault.getAbstractFileByPath(filePath);
      if (!f) continue;
      const m = this.plugin.app.metadataCache.getFileCache(f)?.frontmatter;
      if (!validId(m?.openlist_id)) continue;
      this.watch(el, m);
      keep.add(el);
      if (!native && !el.classList.contains('card-cover-wrapper')) continue;
      const duration = /^\d+:\d\d$/.test(m.duration) ? m.duration : '';
      const [min, sec] = duration.split(':').map(Number);
      const progress = m.watched
        ? 100
        : Math.min(100, Math.max(0, 100 * Number(m.progress || 0) / (min * 60 + sec || 1)));
      el.dataset.olDuration = duration;
      el.style.setProperty('--ol-progress', `${progress}%`);
    }
    for (const el of this.nodes.keys()) if (el.tagName !== 'VIDEO' && !keep.has(el)) this.drop(el);
  }
  refresh() {
    this.keys = null;
    const current = [...this.nodes.values()];
    for (const row of current) {
      this.drop(row.el);
      if (row.el.tagName === 'VIDEO') this.watch(row.el, row.m);
    }
    this.reconcile();
  }
  destroy() {
    this.closed = true;
    this.onCacheChange = null;
    this.stopCaching();
    this.cache.close();
    this.observer.disconnect();
    for (const el of this.nodes.keys()) this.drop(el);
    this.keys = null;
  }
}
