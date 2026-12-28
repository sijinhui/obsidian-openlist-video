const authorsFolder = '01.视频视图';
const authorsPath = authorsFolder + '/我的作者.md';

// Keep one shared list in the vault. A follow never changes any video note.
class AuthorFollowing {
  constructor(plugin) {
    this.app = plugin.app;
    this.names = new Set();
    this.listeners = new Set();
    this.pending = Promise.resolve();
    const { vault, metadataCache } = this.app;
    const reload = () => {
      const file = vault.getFileByPath(authorsPath);
      const names = file && metadataCache.getFileCache(file)?.frontmatter?.openlist_following;
      this.update(Array.isArray(names) ? names.filter(name => typeof name === 'string' && name.trim()) : []);
    };
    plugin.registerEvent(metadataCache.on('changed', file => {
      if (file.path === authorsPath) reload();
    }));
    plugin.registerEvent(vault.on('delete', file => {
      if (file.path === authorsPath) this.update([]);
    }));
    plugin.registerEvent(vault.on('rename', (file, oldPath) => {
      if (file.path === authorsPath || oldPath === authorsPath) reload();
    }));
    this.app.workspace.onLayoutReady(reload);
    plugin.registerMarkdownCodeBlockProcessor('openlist-authors', (_, el, ctx) => {
      const child = new MarkdownRenderChild(el);
      ctx.addChild(child);
      this.renderPage(child, el);
    });
  }

  update(names) {
    const next = new Set(names);
    if (this.names.size === next.size && [...next].every(name => this.names.has(name))) return;
    this.names = next;
    for (const paint of this.listeners) paint();
  }

  watch(child, paint) {
    this.listeners.add(paint);
    child.register(() => this.listeners.delete(paint));
    paint();
  }

  async save(author, follow) {
    const { vault, fileManager } = this.app;
    const file = vault.getFileByPath(authorsPath);
    if (!file) {
      if (!follow) return this.update([]);
      if (!vault.getAbstractFileByPath(authorsFolder)) await vault.createFolder(authorsFolder);
      const text = authorPageTemplate.replace('openlist_following: []',
        () => 'openlist_following: ' + JSON.stringify([author]));
      await vault.create(authorsPath, text);
      this.update([author]);
      return;
    }
    // Read the latest list inside the atomic edit, including changes from another device.
    let next;
    await fileManager.processFrontMatter(file, front => {
      const names = front.openlist_following;
      if (!Array.isArray(names) || names.some(name => typeof name !== 'string')) {
        throw Error('invalid author list');
      }
      const set = new Set(names);
      if (follow) set.add(author);
      else set.delete(author);
      next = [...set];
      front.openlist_following = next;
    });
    this.update(next);
  }

  addStar(parent, author, child) {
    const button = parent.createEl('button', { cls: 'ol-follow', attr: { type: 'button' } });
    setIcon(button, 'star');
    button.onclick = async ev => {
      ev.preventDefault();
      ev.stopPropagation();
      if (button.disabled) return;
      button.disabled = true;
      const follow = !this.names.has(author);
      // Serialize clicks across authors, including simultaneous first follows.
      this.pending = this.pending.then(() => this.save(author, follow)).catch(() => {
        new Notice(`关注名单保存失败，请检查「${authorsPath}」是否可写，且包含 openlist_following 列表。`);
      });
      await this.pending;
      button.disabled = false;
    };
    const paint = () => {
      const active = this.names.has(author);
      button.setAttribute('aria-pressed', String(active));
      button.title = `${active ? '取消关注' : '关注'}作者「${author}」`;
      button.setAttribute('aria-label', button.title);
    };
    if (child) this.watch(child, paint);
    else paint(); // The list repaints the entire row on changes.
  }

  renderPage(child, el) {
    const { vault, metadataCache } = this.app;
    const list = el.createDiv({ cls: 'ol-follow-list' });
    const render = () => {
      list.empty();
      if (!this.names.size) {
        list.createDiv({ cls: 'ol-follow-note', text: '还没有关注作者。打开一篇视频笔记，点作者名旁的星标即可关注。' });
        return;
      }
      // One pass for all authors, only while this page is mounted.
      const stats = new Map([...this.names].map(name => [name, { name, count: 0, latest: '' }]));
      for (const { meta } of libraryVideos(this.app)) {
        for (const name of videoAuthors(meta.author)) {
          const stat = stats.get(name);
          if (!stat) continue;
          stat.count++;
          const published = String(meta.published || '');
          if (published > stat.latest) stat.latest = published;
        }
      }
      const authors = [...stats.values()].sort((a, b) =>
        b.latest.localeCompare(a.latest) || a.name.localeCompare(b.name, 'zh-CN', { numeric: true }));
      list.createDiv({ cls: 'ol-follow-note', text: `已关注 ${authors.length} 位作者 · 按最新作品排序` });
      for (const { name, count, latest } of authors) {
        const row = list.createDiv({ cls: 'ol-follow-row' });
        const open = row.createEl('button', { cls: 'ol-follow-open', attr: { type: 'button' } });
        open.createSpan({ cls: 'ol-follow-name', text: name });
        open.createSpan({ cls: 'ol-follow-note', text: [`${count} 个视频`, latest].filter(Boolean).join(' · ') });
        open.onclick = ev => {
          ev.preventDefault();
          ev.stopPropagation();
          const videos = videosByAuthor(this.app, name);
          if (videos.length) new AuthorVideos(this.app, name, videos).open();
          else new Notice(`暂未收录「${name}」的视频。`);
        };
        this.addStar(row, name);
      }
    };
    let timer;
    const refresh = (file, oldPath) => {
      if (!file.path.startsWith(FOLDER) && !oldPath?.startsWith(FOLDER)) return;
      clearTimeout(timer);
      timer = setTimeout(render, 250);
    };
    child.registerEvent(metadataCache.on('changed', file => refresh(file)));
    child.registerEvent(vault.on('delete', file => refresh(file)));
    child.registerEvent(vault.on('rename', refresh));
    child.register(() => clearTimeout(timer));
    this.watch(child, render);
  }
}
