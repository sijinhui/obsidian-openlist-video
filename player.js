const { Plugin, MarkdownRenderChild, Platform, setIcon, Notice, SuggestModal } = require('obsidian');
let SERVER = '';
const FOLDER = '00.视频收藏/';
let KEY = 'openlist-links-unconfigured';
const linkKey = (origin) => 'openlist-links-' + idFor(origin);
const validId = (value) => /^[0-9a-f]{16}$/.test(value);

// NFO imports join names with "、". The author property can also be a YAML list.
function videoAuthors(value) {
  const names = (Array.isArray(value) ? value : [value])
    .filter((v) => typeof v === 'string' || typeof v === 'number')
    .flatMap((v) => String(v).split('、'))
    .map((name) => name.trim()).filter(Boolean);
  return [...new Set(names)];
}

async function revealAuthor(app, author, value) {
  const navigator = app.plugins?.getPlugin?.('notebook-navigator')?.api;
  if (!navigator?.propertyNodes?.buildValue || !navigator.navigation?.navigateToProperty) return false;
  try {
    const [leaf] = app.workspace.getLeavesOfType('notebook-navigator');
    if (leaf && (leaf.getRoot().collapsed || !leaf.view.containerEl.offsetWidth)) {
      await app.workspace.revealLeaf(leaf);
    }
    await navigator.whenReady?.();
    const select = (name) => navigator.navigation.navigateToProperty(
      navigator.propertyNodes.buildValue('author', name),
    );
    if (await select(author)) return true;
    // Navigator can index a joined NFO credit as one property value.
    if (typeof value === 'string' && value.includes('、')) return await select(value.trim());
  } catch {
    // The optional navigator may have been disabled while opening its pane.
  }
  return false;
}

function otherVideosByAuthor(app, author, currentId) {
  const videos = [];
  for (const file of app.vault.getMarkdownFiles()) {
    if (!file.path.startsWith(FOLDER)) continue;
    const m = app.metadataCache.getFileCache(file)?.frontmatter;
    if (!validId(m?.openlist_id) || m.openlist_id === currentId) continue;
    if (!videoAuthors(m.author).includes(author)) continue;
    const title = String(m.title || file.basename);
    videos.push({ file, title, meta: m });
  }
  return videos.sort((a, b) =>
    String(b.meta.published || '').localeCompare(String(a.meta.published || '')) ||
    a.title.localeCompare(b.title, 'zh-CN', { numeric: true })
  );
}

class AuthorVideos extends SuggestModal {
  constructor(app, author, videos) {
    super(app);
    this.videos = videos;
    this.limit = videos.length;
    this.setPlaceholder(`${author} 的其他视频（${videos.length}）· 搜索标题`);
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
  track(child, video, file, meta) {
    this.players.set(video, { file, meta });
    this.resize.observe(video);
    child.register(() => {
      this.resize.unobserve(video);
      this.players.delete(video);
    });
    child.registerDomEvent(video, 'play', () => {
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
  schedule() {
    if (this.closed) return;
    const leaf = this.workspace.activeLeaf;
    const file = leaf?.view.file;
    if (this.leaf !== leaf || this.file !== file) {
      this.leaf = leaf;
      this.file = file;
      this.started = false;
      for (const video of this.players.keys()) if (!video.paused) video.pause();
    }
    clearTimeout(this.timer);
    if (this.started || this.plugin.settings.autoplay === false) return;
    this.timer = setTimeout(() => this.start(), 120);
  }
  async start() {
    if (this.closed || this.started || this.plugin.settings.autoplay === false) return;
    const video = [...this.players.keys()].find((v) => this.isCurrent(v));
    if (!video) return;
    this.started = true;
    if (!video.paused || video.ended || video.error) return;
    const { file, meta } = this.players.get(video);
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
    this.sharing = new VaultCredentials(this);
    if (Platform.isDesktopApp) {
      if (SERVER) KEY = linkKey(SERVER);
      this.sharing.enabled = await this.sharing.adapter.exists(this.sharing.path).catch(() => false);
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
      let closed = false;
      child.register(() => { closed = true; });
      const status = el.createDiv({ cls: 'ol-media-status' });
      const load = async (retry = false) => {
        status.setText('正在获取播放签名…');
        let url;
        try {
          if (retry) await this.mobileMedia?.refresh();
          const path = videoPath(meta);
          const sign = this.mobileMedia
            ? (await this.mobileMedia.resolve(path, id)).sign
            : this.art.credentials()[id];
          if (!sign) throw Error('此设备尚未配置播放签名，请在电脑上执行增量同步。');
          url = new URL(mediaURL(path, sign));
          url.searchParams.set('client', 'obsidian');
        } catch (e) {
          if (closed) return;
          status.setText(/^[\u4e00-\u9fff]/.test(e.message) ? e.message : '无法获取播放签名，请检查网络和授权。');
          status.createEl('button', { text: '重试' }).onclick = () => load(true);
          return;
        }
        if (closed) return;
        status.remove();
        this.mountVideo(child, el, file, meta, connect, url.href);
      };
      load();
    });
    this.observeCards();
  }
  mountVideo(child, el, file, meta, connect, url) {
    const video = el.createEl('video', {
      cls: 'ol-pilot-player',
      attr: { controls: '', playsinline: '', preload: 'none', 'aria-label': meta.title || '播放视频' },
    });
    video.setAttribute('referrerpolicy', 'no-referrer');
    this.art.watch(video, meta);
    child.register(() => this.art.drop(video));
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
    connect(video);
    video.src = url;
    this.playback.track(child, video, file, meta);
  }
  observeCards() {
    let timer;
    const refresh = () => {
      clearTimeout(timer);
      timer = setTimeout(() => this.decorate(), 160);
    };
    this.register(() => clearTimeout(timer));
    this.app.workspace.onLayoutReady(refresh);
    const tiles = '.ol-pilot .card[data-path],.nn-file[data-path],.card-cover-wrapper,.nn-file-thumbnail,' +
      '.bases-cards-item,.bases-cards-cover,.bases-cards-item .internal-link[data-href]';
    const rerender = new MutationObserver((records) => {
      if (
        records.some((r) =>
          r.type === 'attributes'
            ? r.target.matches(tiles)
            : [...r.addedNodes, ...r.removedNodes].some((e) =>
              e.nodeType === 1 && (e.matches(tiles) || e.querySelector(tiles))
            )
        )
      ) refresh();
    });
    rerender.observe(this.app.workspace.containerEl, {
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
    const badge = (icon, text, style = '', tag = 'span') => {
      if (!text) return;
      const x = bar.createEl(tag, { cls: 'ol-chip ' + style });
      if (icon) setIcon(x.createSpan(), icon);
      x.createSpan({ text: String(text) });
      return x;
    };
    badge('tv-minimal-play', meta.platform, 'ol-platform');
    for (const author of videoAuthors(meta.author)) {
      const button = badge('user-round', author, 'ol-author', 'button');
      button.setAttribute('aria-label', `查看「${author}」的视频`);
      setIcon(button.createSpan(), 'chevron-right');
      child.registerDomEvent(button, 'click', async (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (await revealAuthor(this.app, author, meta.author)) return;
        const videos = otherVideosByAuthor(this.app, author, id);
        if (videos.length) new AuthorVideos(this.app, author, videos).open();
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
      } catch {
        new Notice('视频状态保存失败，请检查笔记是否可写。');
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
    return (video) => {
      controls.before(video);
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
        save(patch);
        buttons.forEach((fn) => fn());
        showResume();
      };
      child.registerDomEvent(resume, 'click', async (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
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
      child.registerDomEvent(video, 'ended', () => savePosition(true));
      child.saveBeforeUnload = () => {
        if (played && Number.isFinite(video.currentTime)) position = video.currentTime;
        savePosition(video.ended);
      };
    };
  }
  decorate() {
    this.art.reconcile();
  }
};
