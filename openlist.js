// Only the API client gets the account token. Media requests use single-file signatures.
const AUTH_KEY = 'openlist-api-session';
let secretStore;
function storedSession(origin, store = secretStore) {
  if (!store?.isEncryptionAvailable?.()) return null;
  const raw = store?.getSecret(AUTH_KEY);
  if (!raw) return null;
  const data = JSON.parse(raw);
  return data.origin === origin && typeof data.token === 'string' && data.token ? data : null;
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
    const nfo = byName.get(stem + '.nfo');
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
async function probeVideo(it, signal) {
  const out = { path: it.path, stamp: it.stamp, stream: {} };
  if (it.nfo) {
    const controller = new AbortController(), stop = () => controller.abort();
    signal.addEventListener('abort', stop, { once: true });
    const timer = setTimeout(stop, 7000);
    try {
      const res = await fetch(mediaURL(it.nfo.path, it.nfo.sign), {
        signal: controller.signal,
        redirect: 'error',
        cache: 'no-store',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
      });
      if (res.ok && Number(res.headers.get('content-length')) <= 1048576) {
        const xml = await res.text();
        if (xml.length <= 1048576) {
          const doc = new DOMParser().parseFromString(xml, 'application/xml');
          out.title = doc.querySelector('title')?.textContent;
          out.date = doc.querySelector('premiered')?.textContent?.match(/^\d{4}-\d\d-\d\d$/)?.[0];
        }
      }
    } catch {
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
    }
  }
  if (signal.aborted) throw Error('已停止。');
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
  const client = await clientFor(storedSession(SERVER), request.root, signal);
  if (request.action === 'scan') return listCatalog(client, request.root, notify);
  if (request.action === 'review') return reviewCatalog(client, request.root, request.paths);
  if (request.action === 'probe') {
    const rows = [];
    for (const file of request.files) rows.push(await probeVideo(file, signal));
    return { mount: client.mount, rows };
  }
  throw Error('未知请求。');
}
