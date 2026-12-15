const { Plugin, MarkdownRenderChild, Platform, setIcon, Notice } = require('obsidian');
let SERVER = '';
const FOLDER = '00.视频收藏/';
let KEY = 'openlist-links-unconfigured';
const linkKey = (origin) => 'openlist-links-' + idFor(origin);
const validId = (value) => /^[0-9a-f]{16}$/.test(value);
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
    if (SERVER) KEY = linkKey(SERVER);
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
      let source, signature;
      try {
        source = new URL(meta.source);
        if (
          source.origin !== SERVER || source.username || source.password || source.search || source.hash ||
          !decodeURIComponent(source.pathname).startsWith(defaultRoot + '/') || !matchVideo(source.pathname)
        ) throw Error();
        signature = JSON.parse(this.app.secretStorage.getSecret(KEY) || '{}')[id];
      } catch {
        return el.createDiv().setText('无法读取本机授权，请使用下方的 OpenList 链接。');
      }
      if (!signature) {
        return el.createDiv().setText('此设备尚未配置播放签名，请通过下方链接登录 OpenList 观看。');
      }
      const video = el.createEl('video', {
        cls: 'ol-pilot-player',
        attr: { controls: '', playsinline: '', preload: 'none', 'aria-label': meta.title || '播放视频' },
      });
      video.setAttribute('referrerpolicy', 'no-referrer');
      this.art.watch(video, meta);
      child.register(() => this.art.drop(video));
      child.registerDomEvent(video, 'loadedmetadata', () => el.querySelector('.ol-pilot-error')?.remove());
      child.registerDomEvent(video, 'error', () => {
        if (video.hasAttribute('src') && !el.querySelector('.ol-pilot-error')) {
          el.createDiv({
            cls: 'ol-pilot-error',
            text: '视频加载失败，请检查内网连接或从下方打开 OpenList。',
          });
        }
      });
      const link = new URL('/d' + source.pathname, SERVER);
      link.searchParams.set('sign', signature);
      link.searchParams.set('client', 'obsidian');
      connect(video);
      video.src = link.href;
      this.playback.track(child, video, file, meta);
    });
    let timer;
    const refresh = () => {
      clearTimeout(timer);
      timer = setTimeout(() => this.decorate(), 160);
    };
    this.register(() => clearTimeout(timer));
    this.app.workspace.onLayoutReady(refresh);
    const tiles = '.ol-pilot .card[data-path],.nn-file[data-path],.card-cover-wrapper,.nn-file-thumbnail';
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
      attributeFilter: ['data-path'],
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
    const badge = (icon, text, style = '') => {
      if (!text) return;
      const x = bar.createSpan({ cls: 'ol-chip ' + style });
      if (icon) setIcon(x.createSpan(), icon);
      x.createSpan({ text: String(text) });
    };
    badge('tv-minimal-play', meta.platform, 'ol-platform');
    badge('user-round', meta.author, 'ol-author');
    badge('calendar', meta.published);
    badge('timer', meta.duration);
    badge(meta.画幅 === '竖屏' ? 'smartphone' : 'monitor', meta.画幅);
    badge(null, meta.resolution);
    badge(null, meta.codec);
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
