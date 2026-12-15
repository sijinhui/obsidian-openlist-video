// Pure comparison, also used by the fixture tests. All paths are decoded OpenList paths.
const under = (path, root) => path === root || path.startsWith(root + '/');
// Preserve unmodified 0.3.x notes. OpenList does not expose local filesystem IDs.
function matchesLegacyMedia(note, item) {
  return /^\d+:\d+:\d+:/.test(note.stamp) && note.size === item.size && note.mtime === item.mtime &&
    note.poster === !!item.poster;
}
function matchesStamp(note, item) {
  if (note.stamp === item.stamp) return true;
  if (!matchesLegacyMedia(note, item)) return false;
  const fields = note.stamp.split(':');
  return Number(fields[4]) === (item.nfo?.size || 0) &&
    Math.floor(Number(fields[5])) === (item.nfo?.mtime || 0);
}
function sameMedia(note, item) {
  if (matchesLegacyMedia(note, item)) return true;
  const stamp = note.stamp, next = item.stamp;
  // Catalog stamps contain [video, poster, nfo]. Older versions used a different format.
  if (typeof stamp !== 'string' || !stamp.startsWith('[') || !next.startsWith('[')) return false;
  try {
    const a = JSON.parse(stamp), b = JSON.parse(next);
    return a.length === 3 && b.length === 3 && a[0] === b[0] &&
      JSON.stringify(a[1]) === JSON.stringify(b[1]);
  } catch {
    return false;
  }
}
function planSync({ root, items, notes, skips, signs, idFor }) {
  const add = [],
    update = [],
    remove = [],
    deniedGroups = new Map(),
    keep = [],
    renew = [],
    seen = new Set(),
    files = new Map(),
    byKey = new Map(),
    reserved = new Set(),
    duplicates = new Map(),
    ids = new Set();
  const skipped = new Map(skips.map((s) => [s.path, s.reason]));
  function protectedPath(path) {
    for (let p = path; under(p, root); p = p.slice(0, p.lastIndexOf('/'))) {
      if (skipped.has(p)) return p;
      if (p === root) break;
    }
  }
  for (const it of items) {
    if (!under(it.path, root) || files.has(it.path) || !it.sign || !it.stamp) {
      throw Error('目录清单不完整或有重复，已停止。');
    }
    files.set(it.path, it);
    if (it.identity) {
      const list = byKey.get(it.identity) || [];
      list.push(it);
      byKey.set(it.identity, list);
    }
  }
  for (const n of notes) {
    ids.add(n.id);
    if (reserved.has(n.id) || seen.has(n.path)) {
      throw Error('多篇笔记使用相同的映射编号或视频路径。请先检查重复笔记。');
    }
    reserved.add(n.id);
    seen.add(n.path);
    if (n.identity) {
      if (duplicates.has(n.identity)) duplicates.set(n.identity, 2);
      else duplicates.set(n.identity, 1);
    }
  }
  const matched = new Set();
  for (const n of notes) {
    if (!under(n.path, root)) {
      keep.push(n);
      continue;
    }
    const blocked = protectedPath(n.path);
    if (blocked) {
      if (n.managed && skipped.get(blocked) === 'denied' && !files.has(n.path)) {
        if (!deniedGroups.has(blocked)) deniedGroups.set(blocked, []);
        deniedGroups.get(blocked).push(n);
      }
      keep.push(n);
      continue;
    }
    let it = files.get(n.path);
    if (!it && n.identity && duplicates.get(n.identity) === 1) {
      const rows = byKey.get(n.identity) || [];
      if (
        rows.length === 1 && !seen.has(rows[0].path) && rows[0].size === n.size && rows[0].mtime === n.mtime
      ) it = rows[0];
    }
    if (!it) {
      if (n.managed) remove.push(n);
      else keep.push(n);
      continue;
    }
    matched.add(it.path);
    const row = { it, n, id: n.id };
    const samePath = n.managed && n.path === it.path;
    const unchanged = samePath && matchesStamp(n, it);
    if (!unchanged || (it.nfo && !n.nfoSynced)) {
      if (it.nfo && samePath && (unchanged || sameMedia(n, it))) row.nfoOnly = true;
      update.push(row);
    } else if (
      signs[n.id] !== it.sign || signs['poster-' + n.id]?.sign !== it.poster?.sign ||
      signs['poster-' + n.id]?.path !== it.poster?.path
    ) renew.push(row);
  }
  for (const it of items) {
    if (matched.has(it.path)) continue;
    let id = idFor(it.path), i = 0;
    while (ids.has(id)) id = idFor(it.path + '#' + (++i));
    ids.add(id);
    add.push({ it, id });
  }
  const denied = Array.from(deniedGroups, ([path, notes]) => ({ path, notes }));
  return { add, update, remove, keep, renew, denied };
}
