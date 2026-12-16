// Keep optional Notebook Navigator API and DOM dependencies here. Its pane
// and plugin can appear or disappear after OpenList has loaded.
const notebookNavigator = (() => {
  const id = 'notebook-navigator';
  const fileRow = '.nn-file[data-path]';
  const thumbnail = '.nn-file-thumbnail';

  function register(plugin) {
    plugin.registerDomEvent(plugin.app.workspace.containerEl, 'click', (ev) => openPlatformRow(plugin.app, ev), true);
  }

  // Navigator normally selects the folder on a row click and opens its Base only
  // on a name click. Let its existing link handle both selection and opening.
  function openPlatformRow(app, ev) {
    if (ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.altKey || ev.shiftKey) return;
    const target = ev.target;
    const row = target.closest?.(`.nn-folder[data-path^="${FOLDER}"]`);
    if (!row) return;
    if (target !== row && !target.matches('.nn-navitem-content') &&
      !target.closest('.nn-navitem-icon,.nn-navitem-spacer,.nn-navitem-count')) return;
    const path = row.dataset.path;
    const platform = path.slice(FOLDER.length);
    if (!platform || platform.includes('/') || !app.vault.getFileByPath(`${path}/${platform}.base`)) return;
    const link = row.querySelector('.nn-navitem-name.nn-has-folder-note');
    if (!link) return;
    ev.stopPropagation();
    link.click();
  }

  async function revealAuthor(app, author, value) {
    const navigator = app.plugins?.getPlugin?.(id)?.api;
    if (!navigator?.propertyNodes?.buildValue || !navigator.navigation?.navigateToProperty) return false;
    try {
      const [leaf] = app.workspace.getLeavesOfType(id);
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

  return {
    register,
    revealAuthor,
    tileSelector: fileRow + ',' + thumbnail,
    coverSelector: fileRow + ' ' + thumbnail,
  };
})();
