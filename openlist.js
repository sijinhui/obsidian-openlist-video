// Only the API client gets the account token. Media requests use single-file signatures.
const AUTH_KEY = 'openlist-api-session';
let secretStore, temporarySession;
function storedSession(origin, store = secretStore) {
  if (temporarySession?.origin === origin) return temporarySession;
  if (!store?.isEncryptionAvailable?.()) return null;
  const raw = store?.getSecret(AUTH_KEY);
  if (!raw) return null;
  const data = JSON.parse(raw);
  return data.origin === origin && typeof data.token === 'string' && data.token ? data : null;
}

// Only the desktop writes the optional vault copy. Never include local NFO paths.
class VaultCredentials {
  constructor(plugin) {
    this.adapter = plugin.app.vault.adapter;
    this.path = plugin.manifest.dir + '/openlist-credentials.json';
  }
  async read() {
    this.enabled = await this.adapter.exists(this.path);
    if (!this.enabled) return null;
    const data = JSON.parse(await this.adapter.read(this.path));
    if (!SERVER || data.origin !== SERVER || data.mount !== defaultRoot || !data.token ||
      typeof data.token !== 'string' || !data.signs || typeof data.signs !== 'object') {
      throw Error('共享授权与当前服务不符，请等待同步完成。');
    }
    return data;
  }
  async publish() {
    if (!Platform.isDesktopApp) throw Error('请在电脑上设置共享授权。');
    const session = storedSession(SERVER);
    if (!session) throw Error('请先在电脑上测试连接并保存令牌。');
    const signs = JSON.parse(secretStore.getSecret(KEY) || '{}');
    const data = { origin: SERVER, mount: defaultRoot, token: session.token, signs };
    await this.adapter.write(this.path, JSON.stringify(data));
    this.enabled = true;
  }
  async disable() {
    if (!Platform.isDesktopApp) throw Error('请在电脑上关闭共享授权。');
    if (await this.adapter.exists(this.path)) await this.adapter.remove(this.path);
    this.enabled = false;
  }
}

// Reuse synced signatures first. For missing or expired signatures, share a
// short-lived directory listing among visible cards and the player.
class MobileMedia {
  constructor(plugin) {
    this.plugin = plugin;
    this.directories = new Map();
    this.controller = new AbortController();
  }
  reset() {
    this.controller.abort();
    this.controller = new AbortController();
    this.directories.clear();
  }
  async refresh() {
    try {
      this.shared = await this.plugin.sharing.read();
    } catch {
      this.shared = null;
      new Notice('共享授权尚未就绪，请等待 iCloud 同步完成后重试。');
    }
    this.reset();
  }
  async resolve(path, id, force = false) {
    const signs = this.shared?.signs;
    if (!force && signs?.[id]) return { sign: signs[id], poster: signs['poster-' + id] };
    const root = this.plugin.sync.root;
    if (!under(validatePath(path), root) || !matchVideo(path)) {
      throw Error('视频不在当前扫描目录内，请检查插件设置。');
    }
    const session = this.shared || storedSession(SERVER);
    if (!session) throw Error('请等待 iCloud 同步共享授权，或在「设置 → OpenList 视频卡片」中配置连接。');
    const dir = path.slice(0, path.lastIndexOf('/')), name = path.slice(dir.length + 1);
    const { signal } = this.controller;
    let entry = this.directories.get(dir);
    if (!entry || force || entry.expires <= Date.now()) {
      const files = clientFor(session, root, signal).then((client) => listAll(client, dir))
        .then((items) => ({ items: new Map(items.map((f) => [f.name, f])), find: artwork(items) }));
      entry = { files, expires: Date.now() + 60000 };
      this.directories.set(dir, entry);
      if (this.directories.size > 8) this.directories.delete(this.directories.keys().next().value);
      files.catch(() => {
        if (this.directories.get(dir) === entry) this.directories.delete(dir);
      });
    }
    const files = await entry.files;
    if (signal.aborted) throw Error('连接已更改，请重试。');
    const video = files.items.get(name);
    if (video?.is_dir || !video?.sign) throw Error('找不到视频或播放签名，请检查文件和访问权限。');
    const { image } = files.find(name);
    if (signs) signs[id] = video.sign;
    return {
      sign: video.sign,
      poster: image && { path: dir + '/' + image.name, sign: image.sign },
    };
  }
}
function validatePath(s) {
  if (
    typeof s !== 'string' || !s.startsWith('/') || s.includes('//') || /[\x00-\x1f\\]/.test(s) ||
    s.split('/').some((x) => x === '.' || x === '..')
  ) throw Error('OpenList 路径无效。');
  return s.replace(/\/$/, '') || '/';
}
class ApiFailure extends Error {
  constructor(code, reason) {
    const auth = code === 401 || code === 402 ||
      /token is invalid|token expired|login please/i.test(reason);
    const denied = !auth &&
      (code === 403 || /permission denied|access denied|no permission|password is incorrect/i.test(reason));
    const missing = !auth && !denied &&
      /object not found|file not found|no such file or directory|object not exist/i.test(reason);
    super(
      auth
        ? '令牌无效或已过期，请在插件设置中更换令牌。'
        : denied
        ? '该目录无访问权限。'
        : missing
        ? '路径不存在。'
        : `OpenList 请求失败（${code}）。`,
    );
    this.kind = auth ? 'auth' : denied ? 'denied' : missing ? 'missing' : 'unknown';
  }
}
async function apiRequest(origin, endpoint, token, body, signal) {
  const controller = new AbortController(), cancel = () => controller.abort();
  if (signal?.aborted) throw Error('已停止。');
  signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(cancel, 25000);
  try {
    const headers = { Accept: 'application/json' };
    if (token) headers.Authorization = token;
    if (body) headers['Content-Type'] = 'application/json';
    const res = await fetch(origin + '/api/' + endpoint, {
      method: body ? 'POST' : 'GET',
      body: body ? JSON.stringify(body) : undefined,
      headers,
      signal: controller.signal,
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
    });
    if (!res.ok) throw new ApiFailure(res.status, '');
    const reply = await res.json();
    if (reply.code !== 200) throw new ApiFailure(Number(reply.code) || 0, String(reply.message || ''));
    if (!reply.data || typeof reply.data !== 'object') throw Error();
    return reply.data;
  } catch (e) {
    if (e instanceof ApiFailure) throw e;
    throw Error(
      signal?.aborted ? '已停止。' : '无法连接 OpenList，请检查服务地址、网络、证书及跨域访问设置。',
    );
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}
async function authenticate(origin, root, token, signal) {
  if (typeof token !== 'string' || !token || /\s/.test(token)) {
    throw Error('请直接粘贴 OpenList 令牌，无需 Bearer 前缀。');
  }
  const session = { origin, token };
  const client = await clientFor(session, root, signal);
  await client.list(root, 1);
  return session;
}
async function clientFor(session, root, signal) {
  if (!session) throw Error('请在插件设置中填写 OpenList 令牌。');
  const { origin, token } = session;
  const user = await apiRequest(origin, 'me', token, null, signal);
  if (user.id == null || user.disabled || user.role === 1) {
    throw Error('请使用可访问视频的 OpenList 用户。');
  }
  const base = validatePath(user.base_path || '/');
  if (base !== '/' && !under(root, base)) throw Error('扫描目录需包含账号的完整基础路径。');
  const call = (method, path, args = {}) => {
    if (!under(validatePath(path), root)) throw Error('已拒绝范围外路径。');
    const relative = base === '/' ? path : path.slice(base.length) || '/';
    return apiRequest(origin, 'fs/' + method, token, { path: relative, ...args }, signal);
  };
  return {
    mount: JSON.stringify([origin, user.id, base, root]),
    list: (p, page) => call('list', p, { page, per_page: 500, refresh: false }),
    get: (p) => call('get', p),
  };
}
function checkedName(name) {
  if (typeof name !== 'string' || !name || name === '.' || name === '..' || /[\/\\\x00-\x1f]/.test(name)) {
    throw Error('目录返回了无效文件名。');
  }
  return name;
}
async function listAll(client, path) {
  const files = [], names = new Set();
  let total;
  for (let page = 1; page <= 100000; page++) {
    const data = await client.list(path, page);
    if (
      !Number.isSafeInteger(data.total) || data.total < 0 || total !== undefined && total !== data.total
    ) throw Error('目录条目数变化，已停止。');
    total = data.total;
    const part = data.content ?? [];
    if (!Array.isArray(part) || (!part.length && files.length < total)) throw Error('目录分页不完整。');
    for (const f of part) {
      const name = checkedName(f.name);
      if (names.has(name) || typeof f.is_dir !== 'boolean') throw Error('目录重复或格式无效。');
      names.add(name);
      files.push(f);
    }
    if (files.length === total) return files;
    if (files.length > total) break;
  }
  throw Error('目录总数不匹配。');
}
function fileHash(f) {
  const h = f.hash_info || {};
  for (const k of ['sha256', 'sha1', 'md5']) {
    if (typeof h[k] === 'string' && /^[a-f0-9]{32,64}$/i.test(h[k])) return k + ':' + h[k];
  }
  return '';
}
function fileStamp(f) {
  return [f.size, f.modified, fileHash(f)].join('|');
}
function excluded(name) {
  return name.startsWith('.') || ['#recycle', '@eaDir'].includes(name);
}
function artwork(files) {
  const byName = new Map();
  let count = 0;
  for (const f of files) {
    if (f.is_dir || excluded(f.name)) continue;
    if (matchVideo(f.name)) count++;
    const key = f.name.toLowerCase();
    byName.set(key, byName.has(key) ? null : f);
  }
  return (name) => {
    const stem = name.replace(/\.[^.]+$/, '').toLowerCase();
    const keys = [
      '-poster',
      '.poster',
      '_poster',
      '-cover',
      '.cover',
      '_cover',
      '-thumb',
      '.thumb',
      '_thumb',
      '',
    ].map((s) => stem + s);
    if (count === 1) keys.push('poster', 'cover', 'thumb', 'folder');
    let image;
    for (const key of keys) {
      for (const ext of ['jpg', 'jpeg', 'png', 'webp']) {
        const f = byName.get(`${key}.${ext}`);
        if (f && f.sign && f.size > 0 && f.size <= 33554432) {
          image = f;
          break;
        }
      }
      if (image) break;
    }
    const key = stem + '.nfo';
    const nfo = byName.has(key) ? byName.get(key) : count === 1 && byName.get('movie.nfo');
    return { image, nfo: nfo?.sign && nfo.size > 0 && nfo.size <= 1048576 ? nfo : undefined };
  };
}
async function listCatalog(client, root, notify) {
  const todo = [root], skips = [], rows = [];
  let dirs = 0;
  while (todo.length) {
    const dir = todo.pop();
    let files;
    try {
      files = await listAll(client, dir);
    } catch (e) {
      if (dir === root || e.kind !== 'denied') throw e;
      skips.push({ path: dir, reason: 'denied' });
      continue;
    }
    const find = artwork(files);
    for (const f of files) {
      const path = dir + '/' + f.name;
      if (excluded(f.name)) {
        skips.push({ path, reason: 'excluded' });
        continue;
      }
      if (f.is_dir) {
        if (path.split('/').length > 100) throw Error('目录层级过深。');
        todo.push(path);
        continue;
      }
      if (!matchVideo(path)) continue;
      if (!f.size) {
        skips.push({ path, reason: 'empty' });
        continue;
      }
      if (!f.sign) throw Error('视频未启用签名，请检查 OpenList 的存储签名选项。');
      const { image, nfo } = find(f.name);
      const ref = (o) => o ? { path: dir + '/' + o.name, sign: o.sign } : undefined;
      const stamp = JSON.stringify([
        fileStamp(f),
        ...[image, nfo].map((o) => o ? [o.name, fileStamp(o)] : null),
      ]);
      rows.push({
        path,
        sign: f.sign,
        size: f.size,
        mtime: Math.floor(Date.parse(f.modified) / 1000) || 0,
        identity: fileHash(f),
        stamp,
        poster: ref(image),
        nfo: nfo
          ? { ...ref(nfo), size: nfo.size, mtime: Math.floor(Date.parse(nfo.modified) / 1000) || 0 }
          : undefined,
      });
    }
    dirs++;
    notify?.({ dirs, count: rows.length }, skips.length);
  }
  return { mount: client.mount, rows, skips, count: rows.length, dirs };
}
async function reviewCatalog(client, root, paths) {
  const rows = [], cache = new Map();
  for (const path of paths) {
    if (!under(validatePath(path), root) || !matchVideo(path)) throw Error('待核对的路径不合法。');
    let dir = root, state = 'present', blocked;
    for (const name of path.slice(root.length + 1).split('/')) {
      let files;
      try {
        if (!cache.has(dir)) {
          cache.set(
            dir,
            listAll(client, dir).then((files) => new Map(files.map((f) => [f.name, f]))),
          );
        }
        files = await cache.get(dir);
      } catch (e) {
        if (e.kind !== 'denied' || dir === root) throw e;
        state = 'denied';
        blocked = dir;
        break;
      }
      const item = files.get(name);
      dir += '/' + name;
      if (!item) {
        // A missing listing entry alone is insufficient: also require an explicit object-not-found response.
        try {
          await client.get(dir);
          state = 'unknown';
        } catch (e) {
          if (e.kind === 'missing') state = 'missing';
          else if (e.kind === 'denied') state = 'unknown';
          else throw e;
        }
        break;
      }
      if (dir !== path && !item.is_dir) {
        state = 'unknown';
        break;
      }
    }
    rows.push({ type: 'review', path, state, blocked });
  }
  return { mount: client.mount, rows };
}
function parseNfo(xml) {
  if (/<!DOCTYPE/i.test(xml)) return null;
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const root = doc.documentElement;
  if (doc.querySelector('parsererror') || !/^(movie|episodedetails|musicvideo|video)$/i.test(root.localName)) {
    return null;
  }
  const children = (node, key) => [...node.children].filter((c) => c.localName.toLowerCase() === key);
  const text = (node, key) => children(node, key)[0]?.textContent.trim() || '';
  const value = (key) => text(root, key);
  const names = (key) => children(root, key).map((c) => text(c, 'name') || c.textContent.trim()).filter(Boolean);
  let authors = ['author', 'writer', 'artist', 'director', 'credits'].map(names).find((a) => a.length);
  if (!authors) {
    // Bilibili exports put the numeric UID in name and the display name in role.
    const bilibili = children(root, 'bilibiliid').length ||
      children(root, 'uniqueid').some((c) => c.getAttribute('type')?.toLowerCase() === 'bilibili');
    authors = children(root, 'actor').map((actor) => {
      const name = text(actor, 'name'), role = text(actor, 'role');
      if (/^(up主|作者|uploader|creator)$/i.test(role)) return name;
      if (/^\d+$/.test(name) && role) return role;
      return bilibili ? name : '';
    }).filter(Boolean);
  }
  for (const br of root.querySelectorAll('br, BR')) br.replaceWith('\n');
  const plot = ['plot', 'description', 'outline', 'review', 'biography'].map(value).find(Boolean) || '';
  // Keep text and paragraph breaks without rendering remote HTML in the vault.
  const description = plot.replace(/<br\s*\/?>|<\/p>/gi, '\n')
    .replace(/<\/?(?:a|b|i|em|strong|span|p)\b[^>]*>/gi, '')
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/g, '&').replace(/\r\n?/g, '\n').trim();
  return {
    nfoRead: true,
    title: value('title'),
    date: value('premiered').match(/^\d{4}-\d\d-\d\d$/)?.[0],
    author: [...new Set(authors)].join('、'),
    description,
  };
}
async function readRemoteNfo(nfo, signal) {
  const controller = new AbortController(), stop = () => controller.abort();
  signal.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(stop, 7000);
  try {
    const res = await fetch(mediaURL(nfo.path, nfo.sign), {
      signal: controller.signal,
      redirect: 'error',
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
    if (!res.ok || Number(res.headers.get('content-length')) > 1048576) return null;
    const xml = await res.text();
    return xml.length <= 1048576 ? parseNfo(xml) : null;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
  }
}
async function readLocalNfo(nfo, root, directory, signal) {
  const fs = require('fs').promises, path = require('path');
  if (!path.isAbsolute(directory) || !under(validatePath(nfo.path), root) ||
    !/\.nfo$/i.test(nfo.path) || nfo.size <= 0 || nfo.size > 1048576) return null;
  const base = await fs.realpath(directory);
  const target = path.join(base, nfo.path.slice(root.length + 1));
  // Only accept a regular, matching sidecar, with no symlinks along the relative path.
  if (await fs.realpath(target) !== target) return null;
  const stat = await fs.stat(target);
  if (!stat.isFile() || stat.size !== nfo.size) return null;
  return parseNfo(await fs.readFile(target, { encoding: 'utf8', signal }));
}
async function probeVideo(it, signal, root, directory) {
  const out = { path: it.path, stamp: it.stamp, stream: {} };
  if (signal.aborted) throw Error('已停止。');
  if (it.nfo) {
    let fields = await readRemoteNfo(it.nfo, signal).catch(() => null);
    if (!fields && directory && !signal.aborted) {
      fields = await readLocalNfo(it.nfo, root, directory, signal).catch(() => null);
      if (fields) out.nfoLocal = true;
    }
    Object.assign(out, fields);
  }
  if (signal.aborted) throw Error('已停止。');
  if (it.nfoOnly) return out;
  const v = document.createElement('video');
  v.preload = 'metadata';
  v.muted = true;
  try {
    await new Promise((resolve) => {
      const timer = setTimeout(done, 9000);
      function done() {
        clearTimeout(timer);
        signal.removeEventListener('abort', done);
        resolve();
      }
      v.onloadedmetadata = () => {
        out.stream.width = v.videoWidth;
        out.stream.height = v.videoHeight;
        out.seconds = v.duration;
        done();
      };
      v.onerror = done;
      signal.addEventListener('abort', done, { once: true });
      v.src = mediaURL(it.path, it.sign);
    });
  } finally {
    v.removeAttribute('src');
    v.load();
  }
  if (signal.aborted) throw Error('已停止。');
  return out;
}
async function catalog(request, notify, signal) {
  const session = storedSession(SERVER);
  const client = await clientFor(session, request.root, signal);
  if (request.action === 'scan') return listCatalog(client, request.root, notify);
  if (request.action === 'review') return reviewCatalog(client, request.root, request.paths);
  if (request.action === 'probe') {
    const rows = [];
    const directory = session.nfoRoot === request.root ? session.nfoDirectory : undefined;
    const probe = (file) => probeVideo(file, signal, request.root, directory);
    const limit = request.files.every((file) => file.nfoOnly) ? 4 : 1;
    for (let i = 0; i < request.files.length; i += limit) {
      rows.push(...await Promise.all(request.files.slice(i, i + limit).map(probe)));
    }
    return { mount: client.mount, rows };
  }
  throw Error('未知请求。');
}
