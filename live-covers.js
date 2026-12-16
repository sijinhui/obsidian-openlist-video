// Private artwork never enters the vault, persistent browser storage, or plugin files.
// Use the same in-memory object URL for all visible representations of one item.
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
    const canvas = document.createElement('canvas');
    const ratio = Math.min(1, 800 / v.videoWidth, 1080 / v.videoHeight);
    canvas.width = Math.max(1, Math.round(v.videoWidth * ratio));
    canvas.height = Math.max(1, Math.round(v.videoHeight * ratio));
    canvas.getContext('2d', { alpha: false }).drawImage(v, 0, 0, canvas.width, canvas.height);
    const out = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', .89));
    if (!out) throw Error('decode');
    return out;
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
  bitmap.close();
  return blob;
}
class LiveArtwork {
  constructor(plugin) {
    this.plugin = plugin;
    this.nodes = new Map();
    this.entries = new Map();
    this.pending = [];
    this.running = 0;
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
    el.dataset.olArt = entry.kind;
  }
  clear(el) {
    if (el.tagName === 'VIDEO') el.removeAttribute('poster');
    else el.style.removeProperty('--ol-loaded-image');
    delete el.dataset.olArt;
  }
  enter(row) {
    if (row.entry || !row.el.isConnected) return;
    let entry = this.entries.get(row.id);
    if (!entry) {
      entry = { id: row.id, m: row.m, users: new Set(), abort: new AbortController() };
      this.entries.set(row.id, entry);
      this.pending.push(entry);
    }
    row.entry = entry;
    entry.users.add(row);
    this.paint(row, entry);
    this.drain();
  }
  leave(row) {
    const e = row.entry;
    if (!e) return;
    this.clear(row.el);
    row.entry = null;
    e.users.delete(row);
    if (!e.users.size) {
      e.abort.abort();
      if (e.url) URL.revokeObjectURL(e.url);
      this.entries.delete(e.id);
    }
  }
  watch(el, m) {
    const id = m?.openlist_id, old = this.nodes.get(el);
    if (old?.id === id && old?.m.source === m.source && old?.m.openlist_stamp === m.openlist_stamp) return;
    if (old) this.drop(el);
    if (!validId(id)) return;
    this.nodes.set(el, { el, id, m });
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
  drain() {
    while (this.running < 2 && this.pending.length) {
      const e = this.pending.shift();
      if (e.abort.signal.aborted) continue;
      this.running++;
      this.load(e).catch(() => {}).finally(() => {
        this.running--;
        this.drain();
      });
    }
  }
  async load(entry) {
    const { id, m, abort } = entry, path = videoPath(m);
    const mobile = this.plugin.mobileMedia;
    const { sign, poster } = mobile
      ? await mobile.resolve(path, id)
      : { sign: this.credentials()[id], poster: this.credentials()['poster-' + id] };
    if (!sign || abort.signal.aborted) return;
    const sources = [];
    if (
      poster && poster.path?.replace(/\/[^/]+$/, '') === path.replace(/\/[^/]+$/, '') &&
      /\.(jpe?g|webp|png)$/i.test(poster.path)
    ) sources.push(['poster', (signal) => remoteImage(mediaURL(poster.path, poster.sign), signal)]);
    const frame = ['frame', (signal) => nativeFrame(mediaURL(path, sign), signal)];
    const thumb = ['thumb', (signal) => remoteImage(mediaURL(path, sign, true), signal)];
    // On phones avoid opening multiple video streams for gallery thumbnails.
    if (mobile) sources.push(thumb);
    else sources.push(frame, thumb);
    for (const [kind, fetcher] of sources) {
      if (abort.signal.aborted) return;
      const attempt = new AbortController(), cancel = () => attempt.abort();
      abort.signal.addEventListener('abort', cancel, { once: true });
      const timeout = setTimeout(cancel, 12000);
      try {
        const blob = await fetcher(attempt.signal);
        if (abort.signal.aborted) return;
        entry.url = URL.createObjectURL(blob);
        entry.kind = kind;
        for (const row of entry.users) this.paint(row, entry);
        return;
      } catch {
      } finally {
        clearTimeout(timeout);
        abort.signal.removeEventListener('abort', cancel);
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
    this.observer.disconnect();
    for (const el of this.nodes.keys()) this.drop(el);
    this.keys = null;
    this.pending = [];
  }
}
