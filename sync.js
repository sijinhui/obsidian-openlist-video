const { Modal, PluginSettingTab, Setting, SecretComponent, parseYaml, stringifyYaml } = require('obsidian');
let defaultRoot = '/media';
function mountRoot(text) {
  const path = text.trim().replace(/\/+$/, '');
  if (!/^\/[^/\\\x00-\x1f]+$/.test(path) || path === '/.' || path === '/..') {
    throw Error('挂载路径需要是一级目录，例如 /media。');
  }
  return path;
}
function serverOrigin(text) {
  const url = new URL(text.trim());
  if (
    !['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' ||
    url.search || url.hash
  ) throw Error('请填写不含路径、账号或查询参数的 OpenList 地址。');
  return url.origin;
}
const matchVideo = (p) => /\.(mp4|m4v|mov|webm|mkv|avi|mpg|mpeg|ts|m2ts|wmv|flv|ogv|3gp)$/i.test(p);
const urlPath = (p) =>
  SERVER +
  p.split('/').map((s) => encodeURIComponent(s).replace(/\(/g, '%28').replace(/\)/g, '%29')).join('/');
const normalRoot = (s, base = defaultRoot) => {
  s = s.trim().replace(/\/+$/, '');
  if (
    !under(s, base) || s.split('/').some((t) => t === '.' || t === '..') ||
    /[\x00-\x1f\\]/.test(s) || s.includes('//')
  ) throw Error('扫描目录必须在当前挂载路径内。');
  return s;
};
const idFor = (p) => require('crypto').createHash('sha256').update(p).digest('hex').slice(0, 16);
function recordSignatures(signs, r) {
  signs[r.id] = r.it.sign;
  if (r.it.poster) signs['poster-' + r.id] = r.it.poster;
  else delete signs['poster-' + r.id];
}
function localNotes(app) {
  const notes = [];
  for (const f of app.vault.getMarkdownFiles()) {
    if (!f.path.startsWith(FOLDER)) continue;
    const m = app.metadataCache.getFileCache(f)?.frontmatter;
    if (!m) {
      if (!app.metadataCache.getFileCache(f)) throw Error('Obsidian 仍在索引笔记，请稍后再试。');
      continue;
    }
    const id = m.openlist_id;
    if (!validId(id)) continue;
    let path;
    try {
      let u = new URL(m.source);
      if (u.origin !== SERVER || u.search || u.hash) throw Error();
      path = decodeURIComponent(u.pathname);
    } catch {
      throw Error('有视频笔记的来源地址无效，请先检查。');
    }
    const managed = m.openlist_managed === true;
    if (!under(path, defaultRoot) || !matchVideo(path) || (!managed && idFor(path) !== id)) {
      throw Error('检测到异常的笔记映射，已停止。');
    }
    notes.push({
      file: f,
      path,
      id,
      managed,
      identity: m.openlist_identity,
      stamp: m.openlist_stamp,
      nfoSynced: /^v1:/.test(m.openlist_nfo),
      nfoPending: /^pending:/.test(m.openlist_nfo),
      size: m.openlist_size,
      mtime: m.入库时间,
      poster: m.openlist_poster,
      rev: f.stat.mtime,
      where: f.path,
    });
  }
  return notes;
}
function folderAuthor(path) {
  const parts = path.split('/').slice(0, -1);
  return parts.length > 3 ? parts.at(-1) : parts[2] || 'NAS';
}
// Store only fingerprints so edits can be detected without duplicating long descriptions.
function nfoFields(it, d, old = {}, previousPath = it.path) {
  const [, authorHash, descriptionHash] = String(old.openlist_nfo || '').split(':');
  const fields = { author: old.author || folderAuthor(it.path) };
  if (!it.nfo) return fields;
  const automatic = (value, hash) => !value || (hash && typeof value === 'string' && idFor(value) === hash);
  const useAuthor = d.author && (automatic(old.author, authorHash) ||
    (!authorHash && old.author === folderAuthor(previousPath)));
  if (useAuthor) fields.author = d.author;
  if (d.description && automatic(old.description, descriptionHash)) fields.description = d.description;
  fields.openlist_nfo = [
    d.nfoRead ? 'v1' : 'pending',
    useAuthor ? idFor(d.author) : authorHash,
    fields.description ? idFor(fields.description) : descriptionHash,
  ].join(':');
  return fields;
}
function makeMeta(row, d, old = {}) {
  const { it, id } = row, parts = it.path.split('/'), base = parts.pop().replace(/\.[^.]+$/, '');
  const fields = nfoFields(it, d, old, row.n?.path);
  if (row.nfoOnly) {
    return { ...fields, openlist_stamp: it.stamp, openlist_identity: it.identity };
  }
  const clean = (s) =>
    String(s).replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>').replace(/[\x00-\x1f]/g, ' ').trim();
  const title = clean(d.title || base.replace(/ \[[a-f\d]{20,32}\]$/i, '')) || base;
  const v = d.stream || {},
    len = Math.round(Number(d.seconds)),
    day = new Date(it.mtime * 1000 + 28800000).toISOString().slice(0, 10);
  const platform = parts[2] || 'NAS';
  return {
    title,
    platform,
    ...fields,
    published: d.date || day,
    duration: Number.isFinite(len) && len > 0
      ? Math.floor(len / 60) + ':' + String(len % 60).padStart(2, '0')
      : '未知',
    画幅: v.width && v.height ? (v.height > v.width ? '竖屏' : '横屏') : '未知',
    resolution: v.width && v.height ? `${v.width} × ${v.height}` : '',
    codec: ({ h264: 'H.264', hevc: 'H.265', av1: 'AV1' })[v.codec_name] || v.codec_name || '',
    source: urlPath(it.path),
    openlist_id: id,
    openlist_managed: true,
    openlist_identity: it.identity,
    openlist_stamp: it.stamp,
    openlist_size: it.size,
    openlist_poster: !!it.poster,
    openlist_cover_source: it.poster ? 'poster' : 'video',
    入库时间: it.mtime,
  };
}
const cleanName = (name) =>
  Array.from(name.replace(/[\x00-\x1f/\\:*?"<>|#\[\]^]/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, 58)
    .join('').replace(/^\.+|[ .]+$/g, '') || '视频';
const isoDay = () =>
  new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
function newNote(m) {
  const fields = {
    ...m,
    clipped: isoDay(),
    cover: '[[00.视频收藏/附件/视频.svg]]',
    favorite: false,
    watch_later: false,
    watched: false,
    progress: 0,
    观看状态: '未观看',
    cssclasses: ['ol-video-detail'],
  };
  return `---\n${
    stringifyYaml(fields).trimEnd()
  }\n---\n[[00.视频收藏/00.视频收藏.base|‹ 视频收藏]]\n\n\`\`\`openlist-video\n${m.openlist_id}\n\`\`\`\n\n[在 OpenList 中打开 ↗](${m.source})\n\n## 观看笔记\n\n`;
}
function readMapped(text, n) {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---(\r?\n[\s\S]*)$/);
  if (!match) throw Error('笔记缺少属性。');
  const old = parseYaml(match[1]);
  if (
    old.openlist_id !== n.id || decodeURIComponent(new URL(old.source).pathname) !== n.path ||
    !match[2].includes('```openlist-video\n' + n.id)
  ) throw Error('笔记映射已变化，请重新预览。');
  return [old, match[2]];
}
function revisedNote(text, row, detail) {
  const { n } = row;
  const [old, body] = readMapped(text, n);
  const m = makeMeta(row, detail, old);
  if (row.nfoOnly) return `---\n${stringifyYaml({ ...old, ...m }).trimEnd()}\n---${body}`;
  const updatedBody = body.replace(
    '[在 OpenList 中打开 ↗](' + old.source.replace(/\(/g, '%28').replace(/\)/g, '%29') + ')',
    '[在 OpenList 中打开 ↗](' + m.source + ')',
  );
  const merged = {
    ...old,
    ...m,
    title: old.title || m.title,
    published: old.published || m.published,
  };
  if (!m.codec && old.codec) merged.codec = old.codec;
  if (!m.resolution) {
    for (const k of ['resolution', '画幅', 'duration', 'codec']) merged[k] = old[k] || m[k];
  }
  return `---\n${stringifyYaml(merged).trimEnd()}\n---${updatedBody}`;
}
async function reviewNotes(root, mount, notes, signal) {
  if (!notes.length) return [];
  const result = await catalog({ action: 'review', root, paths: notes.map((n) => n.path) }, null, signal);
  if (
    result.mount !== mount || result.rows.length !== notes.length ||
    result.rows.some((r, i) => r.type !== 'review' || r.path !== notes[i].path)
  ) {
    throw Error('目录或清单有变化，已取消移除。');
  }
  return result.rows;
}
class VideoSync {
  constructor(plugin) {
    this.plugin = plugin;
    this.app = plugin.app;
    this.active = null;
    this.buttons = new Map();
  }
  get root() {
    return normalRoot(this.plugin.settings?.root || defaultRoot);
  }
  start() {
    if (this.active) return new Notice('已有同步窗口打开。');
    this.active = new SyncDialog(this);
    this.active.open();
  }
  attach() {
    // Only the toolbar spans both directories. Video notes stay under FOLDER.
    const headers = new Set();
    for (const { view } of this.app.workspace.getLeavesOfType('bases')) {
      const path = view.file?.path;
      if (!path?.startsWith(FOLDER) && !path?.startsWith('01.视频视图/')) continue;
      const header = view.containerEl.querySelector('.bases-header');
      if (header?.isConnected) headers.add(header);
    }
    for (const [header, btn] of this.buttons) {
      if (!headers.has(header)) {
        btn.remove();
        this.buttons.delete(header);
      }
    }
    for (const header of headers) {
      if (this.buttons.get(header)?.isConnected) continue;
      const b = header.createEl('button', {
        cls: 'ol-sync-now',
        attr: { 'aria-label': '手动增量同步 OpenList 视频' },
      });
      setIcon(b.createSpan(), 'refresh-cw');
      b.createSpan({ text: '增量同步' });
      b.onclick = () => this.start();
      this.buttons.set(header, b);
    }
  }
  init() {
    const p = this.plugin;
    p.addSettingTab(new SyncSettings(this.app, p));
    if (!Platform.isDesktopApp) return;
    p.addCommand({ id: 'manual-sync', name: '手动增量同步 OpenList 视频', callback: () => this.start() });
    let t;
    const mount = () => {
      clearTimeout(t);
      t = setTimeout(() => this.attach(), 200);
    };
    const observer = new MutationObserver((records) => {
      if (
        records.some((r) =>
          [...r.addedNodes].some((x) =>
            x.nodeType === 1 &&
            (x.matches('.bases-header,.bases-toolbar,.ol-pilot') || x.querySelector('.bases-header'))
          )
        )
      ) mount();
    });
    observer.observe(this.app.workspace.containerEl, { childList: true, subtree: true });
    p.registerEvent(this.app.workspace.on('layout-change', mount));
    p.registerEvent(this.app.workspace.on('active-leaf-change', mount));
    p.registerEvent(this.app.workspace.on('file-open', mount));
    this.app.workspace.onLayoutReady(mount);
    p.register(() => {
      observer.disconnect();
      clearTimeout(t);
      for (const b of this.buttons.values()) b.remove();
      this.active?.close();
    });
  }
  async preview(signal, notify) {
    if (!SERVER) throw Error('请先在插件设置中填写 OpenList 地址和挂载路径。');
    if (!this.app.secretStorage?.isEncryptionAvailable?.()) {
      throw Error('本机安全存储不可用，请检查 Obsidian 设置。');
    }
    const root = this.root;
    const scan = await catalog({ action: 'scan', root }, notify, signal);
    if (this.root !== root) throw Error('范围已改变，请重新扫描。');
    const signs = JSON.parse(this.app.secretStorage.getSecret(KEY) || '{}');
    const notes = localNotes(this.app);
    const plan = planSync({
      root,
      items: scan.rows,
      notes,
      skips: scan.skips,
      signs,
      idFor,
    });
    const status = await reviewNotes(root, scan.mount, plan.remove, signal);
    const protectedNotes = plan.remove.filter((n, i) => status[i].state !== 'missing');
    plan.remove = plan.remove.filter((n, i) => status[i].state === 'missing');
    return {
      ...plan,
      protectedNotes,
      root,
      mount: scan.mount,
      skips: scan.skips,
      dirs: scan.dirs,
      count: scan.count,
      created: Date.now(),
    };
  }
  async write(row, detail) {
    const { n, id } = row, vault = this.app.vault;
    if (n) {
      if (n.file.path !== n.where || !n.file.path.startsWith(FOLDER)) {
        throw Error('笔记位置已变，请重新预览。');
      }
      await vault.process(n.file, (t) => revisedNote(t, row, detail));
    } else {
      const m = makeMeta(row, detail);
      let category = cleanName(m.platform);
      if (['视图', '附件'].includes(category)) category = '视频 · ' + category;
      const directory = FOLDER + category;
      if (!vault.getAbstractFileByPath(directory)) await vault.createFolder(directory);
      const stem = directory + '/' + cleanName(m.title);
      let name = stem + '.md';
      if (vault.getAbstractFileByPath(name) || await vault.adapter.exists(name)) {
        name = stem + ' · ' + id + '.md';
      }
      if (await vault.adapter.exists(name)) throw Error('遇到同名笔记，已停止，原文件未覆盖。');
      await vault.create(name, newNote(m));
    }
  }
  async apply(...args) {
    try {
      return await this.applyChanges(...args);
    } finally {
      // A cancelled sync can still have committed earlier batches.
      if (this.plugin.sharing?.enabled) {
        try {
          await this.plugin.sharing.update();
        } catch {
          new Notice('未能更新共享授权，请检查 iCloud 目录写入权限。');
        }
      }
    }
  }
  async applyChanges(plan, signal, notify, limit = Infinity, selected = new Set()) {
    if (this.root !== plan.root || Date.now() - plan.created > 600000) {
      throw Error('预览已过期，请重新扫描。');
    }
    const { root, mount } = plan, signs = JSON.parse(this.app.secretStorage.getSecret(KEY) || '{}');
    // Unreadable sidecars must not monopolize the first 50 slots on every sync.
    const retry = (r) => r.nfoOnly && r.n.nfoPending;
    const tasks = [...plan.update.filter((r) => !retry(r)), ...plan.add, ...plan.update.filter(retry)]
      .slice(0, limit);
    let changed = 0, removed = 0, posters = 0, nfoRead = 0, nfoLocal = 0, nfoFailed = 0;
    const ensure = () => {
      if (signal.aborted) throw Error('已停止。');
      if (this.root !== root) throw Error('范围已改变，请重新预览。');
    };
    const saveKeys = () => this.app.secretStorage.setSecret(KEY, JSON.stringify(signs));
    const existing = localNotes(this.app);
    if (plan.add.some((a) => existing.some((n) => n.id === a.id || n.path === a.it.path))) {
      throw Error('已有对应笔记，请重新预览。');
    }
    for (const r of plan.renew) recordSignatures(signs, r);
    if (plan.renew.length) saveKeys();
    for (let i = 0; i < tasks.length; i += 12) {
      ensure();
      const batch = tasks.slice(i, i + 12);
      notify(`正在读取视频信息　${i} / ${tasks.length}`);
      const reply = await catalog(
        { action: 'probe', root, files: batch.map((r) => r.nfoOnly ? { ...r.it, nfoOnly: true } : r.it) },
        null,
        signal,
      );
      if (
        reply.mount !== mount || reply.rows.length !== batch.length ||
        reply.rows.some((m, j) => m.path !== batch[j].it.path || m.stamp !== batch[j].it.stamp)
      ) throw Error('视频或目录已变化，请重新扫描。');
      ensure();
      for (const r of batch) recordSignatures(signs, r);
      saveKeys();
      for (let j = 0; j < batch.length; j++) {
        ensure();
        if (!retry(batch[j]) || reply.rows[j].nfoRead) await this.write(batch[j], reply.rows[j]);
        if (batch[j].it.nfo) {
          if (reply.rows[j].nfoLocal) nfoLocal++;
          if (reply.rows[j].nfoRead) nfoRead++;
          else nfoFailed++;
        }
        if (batch[j].it.poster) posters++;
        changed++;
        notify(`正在写入视频笔记　${changed} / ${tasks.length}`);
      }
    }
    const candidates = limit === Infinity
      ? [
        ...plan.remove.map((n) => ({ n })),
        ...(plan.denied || []).filter((g) => selected.has(g.path)).flatMap((g) =>
          g.notes.map((n) => ({ n, blocked: g.path }))
        ),
      ]
      : [];
    let folders = 0;
    if (candidates.length) {
      ensure();
      notify('正在复核待移除的源文件');
      const status = await reviewNotes(root, mount, candidates.map((c) => c.n), signal);
      const parents = new Set();
      try {
        for (const [i, { n, blocked }] of candidates.entries()) {
          ensure();
          const state = status[i];
          if (blocked ? state.state !== 'denied' || state.blocked !== blocked : state.state !== 'missing') {
            continue;
          }
          const v = this.app.vault;
          const protectedNow = () =>
            n.where !== n.file.path || n.rev !== n.file.stat.mtime ||
            !n.file.path.startsWith(FOLDER) || v.getAbstractFileByPath(n.where) !== n.file ||
            this.app.workspace.getLeavesOfType('markdown').some((l) => l.view.file?.path === n.where);
          if (protectedNow()) continue;
          const content = await v.read(n.file);
          let fm;
          try {
            [fm] = readMapped(content, n);
          } catch {
            continue;
          }
          if (fm.openlist_managed !== true || fm.openlist_stamp !== n.stamp) continue;
          ensure();
          if (protectedNow()) continue;
          const parent = n.file.parent;
          await v.trash(n.file, false);
          if (
            parent && parent.path === FOLDER + cleanName(fm.platform || 'NAS') &&
            !['附件', '视图'].includes(parent.name)
          ) parents.add(parent);
          removed++;
          delete signs[n.id];
          delete signs['poster-' + n.id];
        }
        // Only prune a now-empty category touched in this batch. Check the physical
        // directory as well, since Obsidian hides dotfiles from folder.children.
        for (const folder of parents) {
          ensure();
          const vault = this.app.vault;
          if (folder.children.length || vault.getAbstractFileByPath(folder.path) !== folder) continue;
          if (!vault.adapter.getFullPath) continue;
          const path = vault.adapter.getFullPath(folder.path);
          const fs = require('fs');
          if (!fs.lstatSync(path).isDirectory() || fs.readdirSync(path).length) continue;
          await vault.trash(folder, false);
          folders++;
        }
      } finally {
        if (removed) saveKeys();
      }
    }
    this.plugin.art?.refresh();
    return { changed, removed, posters, nfoRead, nfoLocal, nfoFailed, folders, retained: candidates.length - removed };
  }
}
class SyncSettings extends PluginSettingTab {
  hide() {
    const { art } = this.plugin;
    art.onCacheChange = null;
    if (art.caching && !art.caching.automatic) art.stopCaching();
  }
  display() {
    const el = this.containerEl;
    el.empty();
    new Setting(el).setName('打开视频笔记时自动播放')
      .setDesc('未看完的视频从上次进度继续。关闭后，点击播放或继续时才会访问 NAS。')
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.autoplay !== false).onChange(async (value) => {
          this.plugin.settings.autoplay = value;
          await this.plugin.saveData(this.plugin.settings);
        })
      );
    new Setting(el).setName('自动播放下一个视频')
      .setDesc('从视频列表打开时按列表顺序连播，直接打开笔记时按同一文件夹的入库时间从新到旧连播。播到最后一篇停止。')
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.autoplayNext === true).onChange(async (value) => {
          this.plugin.settings.autoplayNext = value;
          await this.plugin.saveData(this.plugin.settings);
        })
      );
    addCoverSettings(this, el);
    el.createEl('h3', { text: 'OpenList 视频映射' });
    addConnectionSettings(this, el);
    el.createEl('p', {
      text:
        !this.plugin.mobileMedia
          ? '手动增量同步才会扫描 NAS，播放时按需加载媒体。未授权目录、隐藏项、系统回收站和符号链接会跳过。视频原件不受影响。'
          : '请在电脑上增量同步视频笔记。手机自动读取共享授权，也可以单独验证连接。',
    });
  }
}
class SyncDialog extends Modal {
  constructor(sync) {
    super(sync.app);
    this.sync = sync;
    this.abort = new AbortController();
  }
  onClose() {
    this.abort.abort();
    this.sync.active = null;
    this.contentEl.empty();
  }
  onOpen() {
    this.titleEl.setText('OpenList 增量同步');
    this.modalEl.addClass('ol-sync-modal');
    this.preview();
  }
  button(el, label, fn, kind) {
    const b = el.createEl('button', { text: label, cls: kind || '' });
    b.onclick = fn;
    return b;
  }
  error(err) {
    if (this.abort.signal.aborted) return;
    this.contentEl.empty();
    this.contentEl.createEl('p', { text: '操作中止，已完成的批次会保留。' });
    this.contentEl.createEl('p', {
      text: /^[\u4e00-\u9fff]/.test(err.message)
        ? err.message
        : '无法完成读写。请检查 NAS 连接、目录权限及本机可用空间。',
    });
    this.button(this.contentEl, '关闭', () => this.close());
  }
  async preview() {
    try {
      const el = this.contentEl;
      el.empty();
      el.createEl('p', { text: `正在核对 ${this.sync.root} 的视频清单，不会写入笔记。` });
      const text = el.createDiv({ text: '正在连接 NAS…' });
      this.button(el, '停止', () => this.close());
      const p = await this.sync.preview(
        this.abort.signal,
        (v, s) => text.setText(`已扫描 ${v.dirs} 个目录，发现 ${v.count} 个视频，跳过 ${s} 项`),
      );
      if (this.abort.signal.aborted) return;
      el.empty();
      el.createDiv({ cls: 'ol-sync-scope', text: `${p.root}　·　${p.dirs} 个目录　·　${p.count} 个视频` });
      const badges = el.createDiv({ cls: 'ol-sync-counts' });
      for (
        const [key, name] of [['add', '新增'], ['update', '更新'], ['renew', '刷新签名'], [
          'remove',
          '移入回收站',
        ]]
      ) {
        const box = badges.createDiv();
        box.createEl('strong', { text: String(p[key].length) });
        box.createDiv({ text: name });
      }
      el.createEl('p', {
        text: '仅整理 Obsidian 笔记，NAS 原件不变。无权限目录默认保留，可在下方逐项勾选。',
      });
      const jobs = [...p.update, ...p.add];
      if (jobs.length) {
        const posters = jobs.filter(({ it }) => it.poster).length;
        const nfos = jobs.filter(({ it }) => it.nfo).length;
        el.createDiv({
          cls: 'ol-sync-scope',
          text: `匹配海报 ${posters}　匹配 NFO ${nfos}`,
        });
      }
      const area = el.createDiv({ cls: 'ol-sync-lists' });
      const selected = new Set();
      if (p.denied.length) {
        const count = p.denied.reduce((sum, group) => sum + group.notes.length, 0);
        const section = area.createEl('details', { cls: 'ol-denied' });
        section.open = true;
        section.createEl('summary', { text: `无权限，默认保留（${count} 篇）` });
        section.createEl('p', {
          text: '源视频可能仍在。仅勾选你想从笔记库清理的路径。权限恢复后，后续同步可能重新生成笔记。',
        });
        for (const group of p.denied) {
          const label = section.createEl('label');
          const box = label.createEl('input', { type: 'checkbox' });
          label.createSpan({ text: `${group.path}　·　${group.notes.length} 篇` });
          box.onchange = () => {
            if (box.checked) selected.add(group.path);
            else selected.delete(group.path);
            check.checked = false;
            refresh();
          };
        }
      }
      for (
        const [key, name] of [
          ['remove', '源文件已删除'],
          ['protectedNotes', '仍存在或无法确认，保留笔记'],
          ['update', '更新或接管已有笔记'],
          ['add', '新视频'],
          ['skips', '已跳过的路径'],
        ]
      ) {
        const list = p[key];
        if (!list.length) continue;
        const details = area.createEl('details');
        details.createEl('summary', { text: `${name}（${list.length}）` });
        let index = 0;
        const more = () => {
          const batch = list.slice(index, index + 60);
          for (const a of batch) {
            const suffix =
              ({ denied: '无权限', excluded: '隐藏、系统项或链接', empty: '文件为空' })[a.reason];
            details.createDiv({
              text: (a.where || a.path || a.it?.path) + (suffix ? '　·　' + suffix : ''),
            });
          }
          index += batch.length;
          if (index < list.length) {
            const btn = this.button(details, '查看更多', () => {
              btn.remove();
              more();
            });
          }
        };
        details.ontoggle = () => {
          if (details.open && !index) more();
        };
      }
      const label = el.createEl('label', { cls: 'ol-sync-check' });
      const check = label.createEl('input', { type: 'checkbox' });
      const desc = label.createSpan();
      const buttons = el.createDiv({ cls: 'ol-sync-actions' });
      this.button(buttons, '关闭', () => this.close());
      if (p.add.length + p.update.length > 50) {
        this.button(buttons, '先处理 50 篇，不移除', () => this.commit(p, 50));
      }
      const clean = this.button(buttons, '仅清理笔记', () => {
        if (check.checked) this.commit({ ...p, add: [], update: [], renew: [] }, Infinity, selected);
      });
      const go = this.button(buttons, '确认同步', () => {
        if (!go.disabled) this.commit(p, Infinity, selected);
      }, 'mod-cta');
      const refresh = () => {
        const total = p.remove.length +
          p.denied.reduce((size, g) => size + (selected.has(g.path) ? g.notes.length : 0), 0);
        badges.lastElementChild.querySelector('strong').setText(String(total));
        desc.setText(`确认将 ${total} 篇笔记及手写内容移到仓库 .trash，并清理对应的空分类目录`);
        clean.hidden = label.hidden = total === 0;
        clean.disabled = !check.checked;
        go.disabled = total ? !check.checked : !jobs.length && !p.renew.length;
      };
      check.onchange = refresh;
      refresh();
    } catch (e) {
      this.error(e);
    }
  }
  async commit(p, limit, selected = new Set()) {
    if (this.busy) return;
    this.busy = true;
    try {
      const el = this.contentEl;
      el.empty();
      const progress = el.createDiv({ text: '准备写入…' });
      el.createEl('p', { text: '关闭窗口会停止后续操作。已完成的笔记保留，下次手动同步时继续。' });
      this.button(el, '停止', () => this.close());
      const r = await this.sync.apply(p, this.abort.signal, (t) => progress.setText(t), limit, selected);
      if (this.abort.signal.aborted) return;
      el.empty();
      el.createEl('p', {
        text: `已处理 ${r.changed} 篇，刷新 ${p.renew.length} 个签名，移入回收站 ${r.removed} 篇。`,
      });
      if (r.changed) {
        el.createEl('p', {
          text: `匹配海报 ${r.posters} 张。` + (this.sync.plugin.settings.autoCacheCovers !== false
            ? '下次播放时会自动补齐本机封面，也可在插件设置中手动补齐。'
            : '需要离线浏览时，请在插件设置中点「补齐本机封面」。'),
        });
      }
      if (r.nfoRead || r.nfoFailed) {
        el.createEl('p', {
          text: `已读取 ${r.nfoRead} 份 NFO` + (r.nfoLocal ? `，其中本机补读 ${r.nfoLocal} 份。` : '。') +
            (r.nfoFailed ? `${r.nfoFailed} 份读取失败，保留已有信息，下次同步重试。` : ''),
        });
      }
      if (r.folders) el.createEl('p', { text: `已移走 ${r.folders} 个空分类目录。` });
      if (r.retained) {
        el.createEl('p', { text: `保留 ${r.retained} 篇。源状态变化、笔记正在打开或已编辑时不会移除。` });
      }
      const left = p.add.length + p.update.length - r.changed + (limit === Infinity ? 0 : p.remove.length);
      if (left) el.createEl('p', { text: `还有 ${left} 篇未处理。下一次手动同步会重新核对。` });
      this.button(el, '完成', () => this.close(), 'mod-cta');
    } catch (e) {
      this.error(e);
    }
  }
}
