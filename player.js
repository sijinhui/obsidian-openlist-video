const { Plugin, MarkdownRenderChild, Platform, setIcon, Notice, SuggestModal } = require('obsidian');
let SERVER = '';
const FOLDER = '00.视频收藏/';
let KEY = 'openlist-links-unconfigured';
const linkKey = (origin) => 'openlist-links-' + idFor(origin);
const validId = (value) => /^[0-9a-f]{16}$/.test(value);

// Leave the formula in place so Bases can update or recycle the original value.
const bylineFields = [
  `.bases-cards-item:has([data-property="formula.视频"] .internal-link[data-href^="${FOLDER}"]) ` +
    '[data-property="formula.作者日期"] .bases-cards-line',
  `.ol-pilot .card[data-path^="${FOLDER}"] .card-subtitle .property-value-wrapper`,
].join(',');
function renderCardBylines(root, lines) {
  const keep = new Set();
  for (const field of root.querySelectorAll(bylineFields)) {
    const match = field.textContent.match(/^(.*?)\s*·\s*(\d{4}-\d{2}-\d{2})\s*$/u);
    if (!match) continue;
    keep.add(field);
    let line = lines.get(field);
    if (!line) {
      const doc = field.ownerDocument;
      line = doc.createElement('div');
      line.className = 'ol-card-byline';
      line.append(doc.createElement('span'), doc.createElement('time'));
      lines.set(field, line);
    }
    if (line.nextElementSibling !== field) field.before(line);
    const [author, date] = line.children;
    const name = match[1].trim();
    if (author.textContent !== name) author.textContent = author.title = name;
    if (date.textContent !== match[2]) date.textContent = date.dateTime = match[2];
  }
  for (const [field, line] of lines) {
    if (keep.has(field)) continue;
    line.remove();
    lines.delete(field);
  }
}

// NFO imports join names with "、". The author property can also be a YAML list.
function videoAuthors(value) {
  const names = (Array.isArray(value) ? value : [value])
    .filter((v) => typeof v === 'string' || typeof v === 'number')
    .flatMap((v) => String(v).split('、'))
    .map((name) => name.trim()).filter(Boolean);
  return [...new Set(names)];
}

function* libraryVideos(app, currentId) {
  for (const file of app.vault.getMarkdownFiles()) {
    if (!file.path.startsWith(FOLDER)) continue;
    const m = app.metadataCache.getFileCache(file)?.frontmatter;
    if (!validId(m?.openlist_id) || m.openlist_id === currentId) continue;
    yield { file, title: String(m.title || file.basename), meta: m };
  }
}

function videosByAuthor(app, author, currentId) {
  const videos = [];
  for (const video of libraryVideos(app, currentId)) {
    if (videoAuthors(video.meta.author).includes(author)) videos.push(video);
  }
  return videos.sort((a, b) =>
    String(b.meta.published || '').localeCompare(String(a.meta.published || '')) ||
    a.title.localeCompare(b.title, 'zh-CN', { numeric: true })
  );
}

class AuthorVideos extends SuggestModal {
  constructor(app, author, videos, other = false) {
    super(app);
    this.videos = videos;
    this.limit = videos.length;
    this.setPlaceholder(`${author} 的${other ? '其他' : ''}视频（${videos.length}）· 搜索标题`);
    this.emptyStateText = '没有匹配的视频';
  }
  getSuggestions(query) {
    const search = query.trim().toLowerCase();
    return search ? this.videos.filter((v) => v.title.toLowerCase().includes(search)) : this.videos;
  }
  renderSuggestion({ title, meta }, el) {
    el.createDiv({ text: title });
    const details = [meta.published, meta.duration, meta.platform, meta.观看状态].filter(Boolean);
    if (details.length) el.createDiv({ cls: 'suggestion-note', text: details.join(' · ') });
  }
  async onChooseSuggestion({ file }, ev) {
    try {
      await this.app.workspace.getLeaf(ev.metaKey || ev.ctrlKey ? 'tab' : false).openFile(file);
    } catch {
      new Notice('无法打开视频笔记，请检查文件是否仍在收藏中。');
    }
  }
}

function videoPath(meta) {
  if (!SERVER) throw Error('请在「设置 → OpenList 视频卡片」中配置服务地址和令牌。');
  const source = new URL(meta.source);
  const path = validatePath(decodeURIComponent(source.pathname));
  if (
    source.origin !== SERVER || source.username || source.password || source.search || source.hash ||
    !path.startsWith(defaultRoot + '/') || !matchVideo(path)
  ) throw Error('视频地址与本机设置不符，请检查服务地址和挂载路径。');
  return path;
}

// Match the default gallery's newest-first order within the note's folder.
function nextVideoNote(app, file, meta) {
  if (!file.parent || !file.path.startsWith(FOLDER)) return;
  const names = new Intl.Collator('zh-CN', { numeric: true });
  const compare = (a, b) => b.time - a.time || names.compare(a.file.name, b.file.name) ||
    a.file.path.localeCompare(b.file.path);
  const current = { file, time: Number(meta.入库时间) || 0 };
  let next;
  for (const sibling of file.parent.children) {
    if (sibling === file || sibling.extension !== 'md') continue;
    const info = app.metadataCache.getFileCache(sibling)?.frontmatter;
    if (!validId(info?.openlist_id) || info.openlist_id === meta.openlist_id) continue;
    const candidate = { file: sibling, time: Number(info.入库时间) || 0 };
    if (compare(candidate, current) <= 0 || (next && compare(candidate, next) >= 0)) continue;
    try {
      videoPath(info);
      next = candidate;
    } catch {
      // Ignore notes that cannot be played with this OpenList connection.
    }
  }
  return next?.file;
}

class Player extends MarkdownRenderChild {
  onunload() {
    const video = this.containerEl.querySelector('video');
    if (video) {
      this.saveBeforeUnload?.();
      video.pause();
      video.removeAttribute('src');
      video.load();
    }
  }
}

// A note may have two rendered players (Live Preview and Reading view).
// Start only once per activation, even when an edit rebuilds the code block.
class NotePlayback {
  constructor(plugin) {
    this.plugin = plugin;
    this.workspace = plugin.app.workspace;
    this.players = new Map();
    this.resize = new ResizeObserver(() => this.schedule());
    const changed = () => this.schedule();
    for (const event of ['active-leaf-change', 'file-open', 'layout-change']) {
      plugin.registerEvent(this.workspace.on(event, changed));
    }
    // A hot reload is not a request to play the note already on screen.
    if (this.workspace.layoutReady) {
      this.leaf = this.workspace.activeLeaf;
      this.file = this.leaf?.view.file;
      this.started = true;
    }
    plugin.register(() => {
      this.closed = true;
      clearTimeout(this.timer);
      this.resize.disconnect();
      for (const video of this.players.keys()) video.pause();
      this.players.clear();
    });
  }
  track(child, video, file, meta, prepare) {
    this.players.set(video, { file, meta, prepare, child });
    this.resize.observe(video);
    child.register(() => {
      this.resize.unobserve(video);
      this.players.delete(video);
    });
    child.registerDomEvent(video, 'play', () => {
      this.finishing = null;
      for (const other of this.players.keys()) if (other !== video && !other.paused) other.pause();
      if (this.isCurrent(video)) this.started = true;
    });
    this.schedule();
  }
  isCurrent(video) {
    const view = this.workspace.activeLeaf?.view;
    return !this.closed && view?.getViewType() === 'markdown' &&
      this.players.get(video)?.file === view.file && view.containerEl.contains(video) &&
      video.isConnected && video.clientWidth > 0 && video.clientHeight > 0 &&
      !video.closest('.markdown-embed,.internal-embed,.popover,.hover-popover');
  }
  async saveCurrent() {
    this.finishing = null;
    for (const [video, { child }] of this.players) {
      if (!this.isCurrent(video) || video.paused) continue;
      const saved = child.saveBeforeUnload?.();
      video.pause();
      if (await saved === false) return false;
    }
    return true;
  }
  async playNext(video, saved) {
    if (this.plugin.settings.autoplayNext !== true || !this.isCurrent(video)) return;
    const leaf = this.workspace.activeLeaf;
    const { file, meta } = this.players.get(video);
    // Saving progress can rebuild the player. Track the active note across that render.
    this.finishing = video;
    const ok = await saved;
    if (this.finishing !== video) return;
    this.finishing = null;
    if (!ok || this.closed || this.plugin.settings.autoplayNext !== true ||
      this.workspace.activeLeaf !== leaf || leaf.view.file !== file) return;
    const app = this.plugin.app;
    const current = app.metadataCache.getFileCache(file)?.frontmatter;
    if (current?.openlist_id !== meta.openlist_id) return;
    const gallery = this.plugin.gallery.current(leaf);
    if (gallery) return this.plugin.gallery.move(leaf, gallery, 1, true);
    const next = nextVideoNote(app, file, current);
    if (!next) return;
    try {
      await leaf.openFile(next);
      if (this.workspace.activeLeaf === leaf && leaf.view.file === next) this.schedule(true);
    } catch {
      new Notice('无法打开下一篇视频笔记，请检查文件是否仍在收藏中。');
    }
  }
  canStart() {
    return !this.closed && !this.started && (this.plugin.settings.autoplay !== false ||
      (this.continuing && this.plugin.settings.autoplayNext === true));
  }
  schedule(continuing = false) {
    if (this.closed) return;
    const leaf = this.workspace.activeLeaf;
    const file = leaf?.view.file;
    if (this.leaf !== leaf || this.file !== file) {
      this.leaf = leaf;
      this.file = file;
      this.started = false;
      this.finishing = null;
      this.continuing = false;
      for (const video of this.players.keys()) if (!video.paused) video.pause();
    }
    if (continuing) this.continuing = true;
    clearTimeout(this.timer);
    if (!this.canStart()) return;
    this.timer = setTimeout(() => this.start(), 120);
  }
  async start() {
    if (!this.canStart()) return;
    const video = [...this.players.keys()].find((v) => this.isCurrent(v));
    if (!video) return;
    this.started = true;
    if (!video.paused || video.ended || video.error) return;
    const { file, meta, prepare } = this.players.get(video);
    if (!await prepare(true) || !this.isCurrent(video)) return;
    const current = this.plugin.app.metadataCache.getFileCache(file)?.frontmatter ?? meta;
    const progress = Number(current.progress);
    try {
      if (!current.watched && Number.isFinite(progress) && progress > 0) video.currentTime = progress;
      await video.play();
    } catch (err) {
      if (err.name !== 'NotAllowedError' || !this.isCurrent(video)) return;
      // Some WebViews require a gesture for sound. Keep the native unmute control.
      video.muted = true;
      try {
        await video.play();
      } catch {
        if (this.isCurrent(video)) video.muted = false;
      }
    }
  }
}

module.exports = class OpenListPilot extends Plugin {
  async onload() {
    this.settings = (await this.loadData()) || {};
    SERVER = this.settings.server ? serverOrigin(this.settings.server) : '';
    defaultRoot = mountRoot(this.settings.mount || '/media');
    secretStore = this.app.secretStorage;
    try {
      migrateSession();
    } catch {
      new Notice('钥匙串迁移未完成。请检查本机安全存储，旧版连接仍可读取。');
    }
    this.sharing = new VaultCredentials(this);
    if (Platform.isDesktopApp) {
      if (SERVER) KEY = linkKey(SERVER);
      this.sharing.enabled = await this.sharing.adapter.exists(this.sharing.path).catch(() => false);
      this.sharing.watch(this);
    } else {
      this.mobileMedia = new MobileMedia(this);
      await this.mobileMedia.refresh();
      this.registerDomEvent(document, 'visibilitychange', async () => {
        if (document.hidden) return;
        await this.mobileMedia.refresh();
        this.art.refresh();
      });
      this.register(() => {
        this.mobileMedia.reset();
        temporarySession = undefined;
      });
    }
    this.playback = new NotePlayback(this);
    this.sync = new VideoSync(this);
    this.sync.init();
    this.following = new AuthorFollowing(this);
    notebookNavigator.register(this);
    this.gallery = registerGalleryNavigation(this);
    this.art = new LiveArtwork(this);
    this.register(() => this.art.destroy());
    this.registerMarkdownCodeBlockProcessor('openlist-video', (code, el, ctx) => {
      const id = code.trim();
      const file = this.app.vault.getAbstractFileByPath(ctx.sourcePath);
      const meta = file && this.app.metadataCache.getFileCache(file)?.frontmatter;
      if (!validId(id) || !ctx.sourcePath.startsWith(FOLDER) || meta?.openlist_id !== id) {
        return el.setText('这条视频的索引与笔记不符。');
      }
      const child = new Player(el);
      ctx.addChild(child);
      const connect = this.makeDetails(child, el, file, meta, id);
      this.mountVideo(child, el, file, meta, connect);
    });
    this.observeCards();
  }
  mountVideo(child, el, file, meta, connect) {
    const shell = el.createDiv({ cls: 'ol-player-shell' });
    const video = shell.createEl('video', {
      cls: 'ol-pilot-player',
      attr: { playsinline: '', preload: 'none', 'aria-label': meta.title || '播放视频' },
    });
    video.setAttribute('referrerpolicy', 'no-referrer');
    this.art.watch(video, meta);
    let closed = false, retry = false;
    child.register(() => {
      closed = true;
      this.art.drop(video);
    });
    const play = shell.createEl('button', { cls: 'ol-start', text: '播放视频' });
    const status = el.createDiv({ cls: 'ol-media-status' });
    // Never attach a remote source just because a preview or hidden tab rendered.
    const prepare = async (automatic = false) => {
      if (closed || play.disabled || this.playback.closed) return false;
      if (video.hasAttribute('src')) return true;
      play.disabled = true;
      play.setText('正在获取播放签名…');
      status.setText('');
      try {
        if (retry) await this.mobileMedia?.refresh();
        const path = videoPath(meta), id = meta.openlist_id;
        const sign = this.mobileMedia
          ? (await this.mobileMedia.resolve(path, id)).sign
          : this.art.credentials()[id];
        if (!sign) throw Error('此设备尚未配置播放签名，请在电脑上执行增量同步。');
        if (closed || this.playback.closed) return false;
        if (automatic && !this.playback.isCurrent(video)) {
          play.setText('播放视频');
          return false;
        }
        const url = new URL(mediaURL(path, sign));
        url.searchParams.set('client', 'obsidian');
        video.src = url.href;
        video.controls = true;
        play.remove();
        status.remove();
        return true;
      } catch (e) {
        if (closed) return false;
        retry = true;
        status.setText(/^[\u4e00-\u9fff]/.test(e.message) ? e.message : '无法获取播放签名，请检查网络和授权。');
        play.setText('重试');
        return false;
      } finally {
        play.disabled = false;
      }
    };
    child.registerDomEvent(play, 'click', async ev => {
      ev.preventDefault();
      ev.stopPropagation();
      if (!await prepare()) return;
      try {
        await video.play();
      } catch {
        // The native controls remain available if the WebView needs another tap.
      }
    });
    child.registerDomEvent(video, 'loadedmetadata', () => el.querySelector('.ol-pilot-error')?.remove());
    let renewed = false;
    child.registerDomEvent(video, 'error', async () => {
      if (this.mobileMedia && !renewed && video.hasAttribute('src')) {
        renewed = true;
        try {
          const path = videoPath(meta);
          const { sign } = await this.mobileMedia.resolve(path, meta.openlist_id, true);
          if (!video.hasAttribute('src')) return;
          if (sign !== new URL(video.src).searchParams.get('sign')) {
            video.src = mediaURL(path, sign);
            return;
          }
        } catch {
          // Keep the original OpenList link accessible if renewal also failed.
        }
      }
      if (video.hasAttribute('src') && !el.querySelector('.ol-pilot-error')) {
        el.createDiv({
          cls: 'ol-pilot-error',
          text: '视频加载失败，请检查内网连接或从下方打开 OpenList。',
        });
      }
    });
    connect(video, shell, prepare);
    this.playback.track(child, video, file, meta, prepare);
  }
  observeCards() {
    const root = this.app.workspace.containerEl;
    const lines = new Map();
    this.register(() => {
      for (const line of lines.values()) line.remove();
      lines.clear();
    });
    // Format visible cards before paint, without waiting for cover loading to settle.
    this.app.workspace.onLayoutReady(() => renderCardBylines(root, lines));
    let timer;
    const refresh = () => {
      clearTimeout(timer);
      timer = setTimeout(() => this.decorate(), 160);
    };
    this.register(() => clearTimeout(timer));
    this.app.workspace.onLayoutReady(refresh);
    const tiles = [
      '.ol-pilot .card[data-path],.card-cover-wrapper',
      '.bases-cards-item,.bases-cards-cover,.bases-cards-item .internal-link[data-href]',
      notebookNavigator.tileSelector,
    ].join(',');
    const rerender = new MutationObserver((records) => {
      const changed = records.some((r) =>
        r.type === 'attributes'
          ? r.target.matches(tiles)
          : [...r.addedNodes, ...r.removedNodes].some((e) =>
            e.nodeType === 1 && (e.matches(tiles) || e.querySelector(tiles))
          )
      );
      if (changed || records.some(r => r.target.closest?.(
        '[data-property="formula.作者日期"] .bases-cards-line, .card-subtitle .property-value-wrapper',
      ))) renderCardBylines(root, lines);
      if (changed) refresh();
    });
    rerender.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-path', 'data-href'],
    });
    this.register(() => rerender.disconnect());
    this.registerEvent(this.app.metadataCache.on('resolved', refresh));
    this.registerEvent(this.app.metadataCache.on('changed', (f) => {
      if (f.path.startsWith(FOLDER)) refresh();
    }));
    this.registerEvent(this.app.vault.on('rename', refresh));
  }
  makeDetails(child, el, file, meta, id) {
    const bar = el.createDiv({ cls: 'ol-info' });
    const badge = (icon, text, style = '', tag = 'span', parent = bar) => {
      if (!text) return;
      const x = parent.createEl(tag, { cls: 'ol-chip ' + style });
      if (icon) setIcon(x.createSpan(), icon);
      x.createSpan({ text: String(text) });
      return x;
    };
    badge('tv-minimal-play', meta.platform, 'ol-platform');
    for (const author of videoAuthors(meta.author)) {
      const group = bar.createSpan({ cls: 'ol-author-group' });
      const button = badge('user-round', author, 'ol-author', 'button', group);
      this.following.addStar(group, author, child);
      button.setAttribute('aria-label', `查看「${author}」的视频`);
      setIcon(button.createSpan(), 'chevron-right');
      child.registerDomEvent(button, 'click', async (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (await notebookNavigator.revealAuthor(this.app, author, meta.author)) return;
        const videos = videosByAuthor(this.app, author, id);
        if (videos.length) new AuthorVideos(this.app, author, videos, true).open();
        else new Notice(`收藏中暂无「${author}」的其他视频。`);
      });
    }
    badge('calendar', meta.published);
    badge('timer', meta.duration);
    badge(meta.画幅 === '竖屏' ? 'smartphone' : 'monitor', meta.画幅);
    badge(null, meta.resolution);
    badge(null, meta.codec);
    if (typeof meta.description === 'string' && meta.description.trim()) {
      el.createDiv({ cls: 'ol-description', text: meta.description });
    }
    const controls = el.createDiv({ cls: 'ol-actions' });
    const state = { ...meta };
    const save = async (changes) => {
      Object.assign(state, changes);
      try {
        await this.app.fileManager.processFrontMatter(file, (front) => {
          if (front.openlist_id !== id) throw Error('Video has changed');
          Object.assign(front, changes);
          if ('watched' in changes || 'progress' in changes) {
            front.观看状态 = front.watched ? '已看完' : front.progress > 0 ? '观看中' : '未观看';
          }
        });
        return true;
      } catch {
        new Notice('视频状态保存失败，请检查笔记是否可写。');
        return false;
      }
    };
    const buttons = [];
    const toggle = (key, icon, label, onLabel) => {
      const b = controls.createEl('button', { cls: 'ol-action' });
      setIcon(b.createSpan(), icon);
      const caption = b.createSpan();
      const paint = () => {
        b.setAttribute('aria-pressed', String(!!state[key]));
        caption.setText(state[key] ? onLabel : label);
      };
      buttons.push(paint);
      paint();
      child.registerDomEvent(b, 'click', async (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const patch = { [key]: !state[key] };
        if (key === 'watched') {
          patch.progress = 0;
          if (patch.watched) patch.last_played = new Date().toISOString();
        }
        b.disabled = true;
        await save(patch);
        paint();
        b.disabled = false;
      });
    };
    toggle('favorite', 'star', '收藏', '已收藏');
    toggle('watch_later', 'clock-3', '稍后观看', '已加入稍后');
    toggle('watched', 'circle-check', '标为看完', '已看完');
    const reveal = controls.createEl('button', {
      cls: 'ol-action ol-fields',
      attr: { 'aria-label': '显示或收起原始属性', 'aria-expanded': 'false' },
    });
    setIcon(reveal.createSpan(), 'sliders-horizontal');
    reveal.createSpan({ text: '属性' });
    child.registerDomEvent(reveal, 'click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const view = el.closest('.ol-video-detail');
      if (!view) return;
      const yes = view.classList.toggle('ol-show-fields');
      reveal.setAttribute('aria-expanded', String(yes));
      if (yes) view.querySelector('.metadata-container')?.scrollIntoView({ block: 'nearest' });
    });
    child.register(() => el.closest('.ol-video-detail')?.classList.remove('ol-show-fields'));
    return (video, shell, prepare) => {
      controls.before(shell);
      const fmt = (seconds) =>
        `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
      const resume = controls.createEl('button', { cls: 'ol-action ol-resume' });
      const showResume = () => {
        const val = Number(state.progress);
        resume.hidden = !Number.isFinite(val) || val < 1 || !!state.watched;
        resume.setText(`从 ${fmt(val || 0)} 继续`);
      };
      showResume();
      let played = false, position = 0, starting = false;
      const savePosition = (finished = false) => {
        if (!played || starting || (!finished && position < 0.5)) return;
        played = false;
        const patch = {
          last_played: new Date().toISOString(),
          watched: finished,
          progress: finished ? 0 : Math.round(position * 10) / 10,
        };
        const saved = save(patch);
        buttons.forEach((fn) => fn());
        showResume();
        return saved;
      };
      child.registerDomEvent(resume, 'click', async (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (!await prepare()) return;
        try {
          starting = true;
          video.currentTime = Number(state.progress) || 0;
          await video.play();
        } catch {
          new Notice('未能继续播放，请检查网络连接。');
        } finally {
          starting = false;
        }
      });
      child.registerDomEvent(video, 'playing', () => {
        // Buffering and seeking can fire playing again without a new playback.
        if (!played) this.art.scheduleCaching();
        played = true;
        resume.hidden = true;
      });
      child.registerDomEvent(video, 'timeupdate', () => {
        if (played && Number.isFinite(video.currentTime)) position = video.currentTime;
      });
      child.registerDomEvent(video, 'pause', () => {
        if (!video.ended && !video.seeking) {
          position = video.currentTime;
          savePosition();
        }
      });
      child.registerDomEvent(video, 'ended', () => {
        const saved = savePosition(true);
        if (saved) return this.playback.playNext(video, saved);
      });
      child.saveBeforeUnload = () => {
        if (played && Number.isFinite(video.currentTime)) position = video.currentTime;
        return savePosition(video.ended);
      };
    };
  }
  decorate() {
    this.art.reconcile();
  }
};
