// Both layouts virtualize cards. Capture the displayed order before the Base
// unloads, including results that haven't been scrolled into the viewport.
function galleryPaths(view) {
  const groups = view?.data?.groupedData || [];
  // Dynamic Views can shuffle within groups and loads its virtual items in batches.
  const order = view?.sortState?.isShuffled && view.sortState.order;
  const rank = order?.length ? new Map(order.map((file, i) => [file, i])) : null;
  const paths = groups.flatMap(group => {
    if (view.isGroupCollapsed?.(group)) return [];
    const files = group.entries.map(e => e.file);
    if (rank) files.sort((a, b) => (rank.get(a) ?? Infinity) - (rank.get(b) ?? Infinity));
    return files.map(file => file.path);
  });
  return [...new Set(paths)];
}

// The original scroll offset may now be many rows from the current card.
// Wait for the restored search and virtual layout before scrolling once.
function revealGalleryCard(controller, path) {
  const view = controller.view;
  const scroll = view?.scrollEl;
  if (!scroll) return;
  const query = controller.getSearchQuery();
  let remaining = 25;
  function reveal() {
    if (!scroll.isConnected || controller.view !== view || controller.getSearchQuery() !== query) return;
    const item = view.items?.find?.(i => i.entry?.file?.path === path) ||
      view.virtualItems?.find(i => i.cardData?.path === path);
    if (item?.el?.isConnected) {
      item.el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      item.el.animate?.([{ outline: '3px solid var(--interactive-accent)', outlineOffset: '-3px' },
        { outline: '3px solid transparent', outlineOffset: '-3px' }], 1800);
      return;
    }
    // Native cards only mount rows in the viewport. Dynamic Views exposes
    // the measured position of each virtual item within its group.
    if (item && Number.isFinite(item.y)) {
      scroll.scrollTop = (view.cachedGroupOffsets?.get(item.groupKey) || 0) + item.y;
    } else if (view.virtualItems?.length && view.virtualItemCount < view.totalEntries &&
               view.data?.data.some(e => e.file.path === path)) {
      scroll.scrollTop = scroll.scrollHeight;
    } else if (view.type === 'cards' && view.measurements?.cardsPerRow) {
      const m = view.measurements;
      for (const group of view.groups) {
        const index = group.group.entries.findIndex(e => e.file.path === path);
        if (index < 0) continue;
        const row = Math.floor(index / m.cardsPerRow);
        scroll.scrollTop = group.containerEl.offsetTop + m.groupPad.top + row * (m.cardHeight + m.cardGap);
        break;
      }
    }
    if (--remaining > 0) setTimeout(reveal, 60);
  }
  setTimeout(reveal, 100);
}

// A history entry owns its own snapshot, even for two tabs on the same Base.
function registerGalleryNavigation(plugin) {
  const { workspace, metadataCache } = plugin.app;
  const snapshots = new WeakMap();
  const listeners = new Map();
  const gallery = path => path?.startsWith(FOLDER) || path?.startsWith('01.视频视图/');

  function context(leaf) {
    const previous = leaf?.history?.backHistory?.at(-1);
    const saved = snapshots.get(previous?.eState?.views);
    if (saved && previous.state?.state?.file === saved.path) return saved;
  }

  function current(leaf) {
    const view = leaf?.view;
    if (view?.getViewType() !== 'markdown' || !view.file?.path.startsWith(FOLDER)) return;
    const saved = context(leaf);
    if (!saved || !saved.paths.includes(view.file.path) ||
        !validId(metadataCache.getFileCache(view.file)?.frontmatter?.openlist_id)) return;
    return saved;
  }

  // Live Preview focuses the editor automatically on open. Release just that
  // initial focus. Clicking into the text again keeps normal editing keys.
  function focusNote(view, saved) {
    if (saved.current === view.file.path) return;
    saved.current = view.file.path;
    const active = view.containerEl.ownerDocument?.activeElement;
    if (active?.matches('.cm-content') && view.containerEl.contains(active) &&
        view.containerEl.querySelector('.ol-player-shell')) active.blur();
  }

  function watch() {
    const leaf = workspace.activeLeaf;
    const view = leaf?.view;
    if (view?.getViewType() === 'markdown' && !leaf.working) {
      const saved = current(leaf);
      if (saved) focusNote(view, saved);
      return;
    }
    if (view?.getViewType() !== 'bases' || !gallery(view.file?.path)) return;
    // These Bases internals are optional. Leave native navigation alone if
    // the host does not expose its search menu or per-view history state.
    const controller = view.controller;
    const menu = controller?.searchMenu;
    if (!menu?.register || !menu.open || !controller.getSearchQuery ||
        !controller.updateSearchQuery || !controller.viewEstates || listeners.has(menu)) return;

    const ref = leaf.on('history-change', () => {
      const saved = snapshots.get(controller.viewEstates);
      if (!saved || saved.path !== view.file?.path || leaf.view !== view) return;
      snapshots.delete(controller.viewEstates);
      if (saved.query) {
        controller.updateSearchQuery(saved.query);
        menu.open();
        menu.inputEl?.blur();
      }
      if (saved.last) revealGalleryCard(controller, saved.last);
    });
    listeners.set(menu, () => leaf.offref(ref));
    // The menu clears the query in onunload, after registered callbacks run.
    menu.register(() => {
      if (!listeners.delete(menu)) return;
      leaf.offref(ref);
      const query = controller.getSearchQuery();
      const path = view.file?.path;
      if (gallery(path) && controller.viewEstates) {
        const paths = galleryPaths(controller.view);
        if (paths.length || query?.trim()) snapshots.set(controller.viewEstates, { path, query, paths });
      }
    });
  }
  workspace.onLayoutReady(watch);
  for (const event of ['active-leaf-change', 'file-open']) {
    plugin.registerEvent(workspace.on(event, watch));
  }
  plugin.register(() => {
    for (const remove of listeners.values()) remove();
    listeners.clear();
  });

  // Generated notes link to the home Base. Return to the originating list.
  plugin.registerDomEvent(document, 'click', ev => {
    if (ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.altKey || ev.shiftKey) return;
    const link = ev.target.closest?.('a.internal-link, .cm-hmd-internal-link .cm-underline');
    if (link?.textContent !== '‹ 视频收藏' || link.closest('.markdown-embed,.internal-embed,.popover')) return;
    const leaf = workspace.activeLeaf;
    const view = leaf?.view;
    if (view?.getViewType() !== 'markdown' || !view.file?.path.startsWith(FOLDER) ||
        !view.containerEl.contains(link)) return;
    const saved = context(leaf);
    if (!saved || (!saved.query && !current(leaf)) || !leaf.history.back) return;
    // Live Preview only renders the alias, so check its actual link target.
    let href = link.dataset.href;
    if (!href) {
      const editor = view.editor;
      const offset = editor?.cm?.posAtDOM?.(link);
      if (offset == null) return;
      href = editor.getClickableTokenAt?.(editor.offsetToPos(offset))?.text;
    }
    if (href !== FOLDER + '00.视频收藏.base') return;
    ev.preventDefault();
    ev.stopPropagation();
    leaf.history.back();
  }, true);

  async function move(leaf, saved, direction, automatic = false) {
    if (saved.busy || leaf.working) return;
    const { view } = leaf, from = view.file;
    const { paths } = saved;
    let file;
    for (let i = paths.indexOf(from.path) + direction; i >= 0 && i < paths.length; i += direction) {
      if (!paths[i]?.startsWith(FOLDER) || !paths[i].endsWith('.md')) continue;
      const candidate = plugin.app.vault.getFileByPath(paths[i]);
      if (!candidate || candidate === from) continue;
      const meta = metadataCache.getFileCache(candidate)?.frontmatter;
      if (!validId(meta?.openlist_id)) continue;
      if (automatic) {
        try { videoPath(meta); } catch { continue; }
      }
      file = candidate;
      break;
    }
    if (!file) {
      if (!automatic) new Notice(direction < 0 ? '已经是第一篇视频笔记。' : '已经是最后一篇视频笔记。');
      return;
    }
    saved.busy = true;
    try {
      if (!automatic && !await plugin.playback.saveCurrent()) return;
      if (plugin.playback.closed || workspace.activeLeaf !== leaf || leaf.view.file !== from ||
          context(leaf) !== saved || leaf.working) return;
      // Replace the detail in place so a single Back returns to the Base.
      await leaf.setViewState({
        type: 'markdown', state: { file: file.path, mode: view.getMode() }, popstate: true,
      });
      if (leaf.view.file !== file) return;
      saved.last = file.path;
      if (workspace.activeLeaf === leaf) {
        focusNote(leaf.view, saved);
        if (automatic) plugin.playback.schedule(true);
      }
    } catch {
      new Notice('无法切换视频笔记，请检查文件是否仍在收藏中。');
    } finally {
      saved.busy = false;
    }
  }

  plugin.registerDomEvent(document, 'keydown', ev => {
    if (ev.defaultPrevented || ev.isComposing || ev.metaKey || ev.ctrlKey || ev.altKey || ev.shiftKey ||
        (ev.key !== 'ArrowUp' && ev.key !== 'ArrowDown')) return;
    const leaf = workspace.activeLeaf, target = ev.target;
    if (leaf?.view?.getViewType() !== 'markdown' || (target !== document.body && !leaf.view.containerEl.contains(target)) ||
        target.isContentEditable || target.closest?.('input,textarea,select,video,audio,[role="textbox"],.cm-content,.metadata-container,.popover') ||
        document.fullscreenElement || document.querySelector('.modal-container,.prompt,.menu,.suggestion-container')) return;
    const saved = current(leaf);
    if (!saved) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (!ev.repeat) return move(leaf, saved, ev.key === 'ArrowDown' ? 1 : -1);
  }, true);
  return { current, move };
}
