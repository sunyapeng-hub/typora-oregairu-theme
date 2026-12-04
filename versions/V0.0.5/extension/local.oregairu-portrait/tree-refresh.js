/* Recover stale Typora directory caches through its native refresh command. */
export function startTreeAutoRefresh({
  win, doc, fs, path, debounceMs = 800, idleMs = 1500,
  intervalMs = 15000, cooldownMs = 5000,
  getAttributes = null,
  reportError = error => console.warn('[Oregairu 目录刷新]', error),
}) {
  if (!fs || !path || !win || !doc) return () => {};
  const read = fs.promises?.readdir?.bind(fs.promises) || fs.readdir?.bind(fs);
  if (!read) return () => {};
  let stopped = false, busy = false, timer = 0, watcher = null, watchedRoot = '';
  let lastInput = 0, lastRefresh = 0, dragging = false, requestedPath = null;
  let generation = 0, interaction = 0, userScroll = 0, clickVersion = 0;
  const clicks = new Map();
  if (!getAttributes && win.File?.isWin && typeof win.reqnode === 'function') {
    try {
      const fswin = win.reqnode('fswin');
      getAttributes = filename => new Promise(resolve => fswin.getAttributes(filename, resolve));
    } catch (error) { reportError(error); }
  }
  const unresolved = new Map();
  const now = () => Date.now();
  const library = () => win.editor?.library;
  const mount = () => win.File?.getMountFolder?.();
  const treeElement = () => doc.getElementById('file-library-tree');
  const elementFor = filename => [...(treeElement()?.querySelectorAll('[data-path]') || [])]
    .find(element => element.dataset.path === filename);
  const paused = () => dragging || !!doc.querySelector('.file-node-on-edit,.modal.in,.dropdown-menu.open,.context-menu.show') ||
    library()?.isSuppressOnChange?.() || now() - lastInput < idleMs;
  const active = () => !stopped && doc.visibilityState !== 'hidden' &&
    doc.body?.classList.contains('pin-outline') && library()?.useTreeStyle &&
    library()?.isFileTabShown?.() && !!mount() && treeElement()?.dataset.state !== 'rendering';

  function schedule() {
    if (!stopped && !timer) timer = win.setTimeout(run, debounceMs);
  }

  function syncWatcher() {
    const root = mount() || '';
    if (root === watchedRoot) return;
    watcher?.close(); watcher = null; watchedRoot = root; unresolved.clear(); clicks.clear(); generation++;
    if (requestedPath && requestedPath !== root && !requestedPath.startsWith(root + path.sep)) requestedPath = null;
    if (!root || typeof fs.watch !== 'function') return;
    try {
      const current = fs.watch(root, { recursive: true }, type => { if (type === 'rename') schedule(); });
      watcher = current;
      current.on?.('error', error => { current.close(); if (watcher === current) watcher = null; reportError(error); });
    } catch (error) { reportError(error); }
  }

  async function until(predicate, valid, timeout = 5000) {
    const deadline = now() + timeout;
    while (!predicate()) {
      if (!valid() || now() >= deadline) return false;
      await new Promise(resolve => win.setTimeout(resolve, 40));
    }
    return valid();
  }

  async function diskNames(folder, host, node) {
    const extensions = new Set((win.File?.SupportedFiles || ['md', 'markdown', 'txt'])
      .filter(Boolean).map(extension => String(extension).replace(/^\./, '').toLowerCase()));
    const known = new Set([
      ...(node.subdir || []).map(item => 'd:' + item.name),
      ...(node.content || []).map(item => 'f:' + item.name),
    ]);
    const result = [];
    for (const entry of await read(folder, { withFileTypes: true })) {
      const filename = path.join(folder, entry.name);
      if (entry.name.startsWith('.') || host.shouldIgnore?.(filename)) continue;
      let isDirectory = entry.isDirectory(), isFile = entry.isFile();
      if (!isDirectory && !isFile && fs.promises?.stat) {
        const stat = await fs.promises.stat(filename);
        isDirectory = stat.isDirectory(); isFile = stat.isFile();
      }
      if (isDirectory && entry.name === 'node_modules') continue;
      const bundle = isDirectory && win.File?.option?.supportTextBundle && /\.textbundle$/i.test(entry.name);
      const key = (isDirectory && !bundle ? 'd:' : 'f:') + entry.name;
      if (known.has(key)) { result.push(key); continue; }
      if (!isDirectory && (!isFile || entry.name.includes('.') && !extensions.has(entry.name.split('.').pop().toLowerCase()))) continue;
      // Match FileHelper.statWrapper for candidates not already accepted by the native cache.
      if (getAttributes) {
        const attributes = await getAttributes(filename);
        if (!attributes || !isDirectory && (attributes.IS_HIDDEN || attributes.IS_SYSTEM || attributes.IS_TEMPORARY)) continue;
      }
      if (bundle) {
        const textExtensions = new Set(win.File.SupportedTextFiles || ['md', 'markdown', 'txt']);
        const children = await read(filename, { withFileTypes: true });
        if (!children.some(child => child.isFile() && /^text\./.test(child.name) && textExtensions.has(child.name.split('.').pop().toLowerCase()))) continue;
      }
      result.push(key);
    }
    return result.sort();
  }

  async function refresh(root, host, mismatches, clickedPath, epoch) {
    const container = treeElement();
    const opened = [...container.querySelectorAll('.file-node-expanded[data-is-directory="true"]')]
      .map(element => element.dataset.path);
    if (clickedPath) opened.push(clickedPath);
    const paths = [...new Set(opened)].filter(filename => filename !== root).sort((a, b) => a.length - b.length);
    const scroller = doc.getElementById('file-library');
    const scrollTop = scroller?.scrollTop || 0;
    const focusPath = doc.activeElement?.closest?.('.file-tree-node')?.dataset.path;
    const beforeInteraction = interaction, beforeScroll = userScroll, beforeClicks = clickVersion;
    const valid = () => !stopped && mount() === root && library() === host && generation === epoch;
    if (!valid() || paused() || !active()) return;
    lastRefresh = now();
    host.refreshPanelCommand();
    const ready = await until(() => host.fileTree?.getRoot?.()?.path === root &&
      treeElement()?.dataset.state !== 'rendering' && !!treeElement()?.firstElementChild, valid);
    if (!ready) return;
    for (const filename of paths) {
      if (!await until(() => !paused() && active(), valid, Infinity)) return;
      if ([...clicks.entries()].some(([parent, action]) => action.version > beforeClicks && !action.open &&
        (filename === parent || filename.startsWith(parent + path.sep)))) continue;
      if (!elementFor(filename) || !host.fileTree?.expand) continue;
      host.fileTree.expand(filename);
      await until(() => {
        const element = elementFor(filename), node = host.fileTree.findNodeFromPath(filename);
        if (!element || !node) return true;
        const count = (node.subdir?.length || 0) + (node.content?.length || 0);
        return element.classList.contains('file-node-expanded') &&
          (element.querySelector(':scope > .file-node-children')?.children.length || 0) >= count ||
          count === 0 && node.fetched !== false && element.dataset.hasSub !== 'true';
      }, valid, 3000);
    }
    if (!valid()) return;
    if (interaction === beforeInteraction && focusPath && !doc.activeElement?.closest?.('#write,#typora-source')) elementFor(focusPath)?.focus({ preventScroll: true });
    if (userScroll === beforeScroll && scroller?.isConnected) scroller.scrollTop = scrollTop;
    for (const [filename, signature] of mismatches) unresolved.set(filename, { signature, at: now() });
  }

  async function run() {
    timer = 0;
    if (stopped) return;
    syncWatcher();
    if (!active() || busy) return;
    if (paused() || !requestedPath && now() - lastRefresh < cooldownMs) { schedule(); return; }
    const host = library(), root = mount(), epoch = generation;
    if (typeof host?.refreshPanelCommand !== 'function' || !host.fileTree?.findNodeFromPath) return;
    busy = true;
    const clickedPath = requestedPath; requestedPath = null;
    const rootNode = host.fileTree.getRoot?.();
    const valid = () => !stopped && mount() === root && library() === host && generation === epoch && host.fileTree.getRoot?.() === rootNode;
    try {
      const viewport = doc.getElementById('file-library')?.getBoundingClientRect();
      const elements = [...treeElement().querySelectorAll('[data-is-directory="true"][data-path]')]
        .sort((a, b) => Number(b.dataset.path === clickedPath) - Number(a.dataset.path === clickedPath));
      const folders = elements.filter(element => {
        const rect = element.getBoundingClientRect();
        return element.dataset.path === clickedPath || (rect.width > 0 && rect.height > 0 &&
          (!viewport || rect.bottom >= viewport.top && rect.top <= viewport.bottom));
      }).slice(0, 60);
      const mismatches = [];
      for (const element of folders) {
        if (!valid() || paused() || !active()) return;
        const filename = element.dataset.path;
        const node = host.fileTree.findNodeFromPath(filename);
        if (!node?.isDirectory) continue;
        let actual;
        try { actual = await diskNames(filename, host, node); }
        catch (error) { if (error.code !== 'ENOENT') reportError(error); continue; }
        const cached = [
          ...(node.subdir || []).map(item => 'd:' + item.name),
          ...(node.content || []).map(item => 'f:' + item.name),
        ].sort();
        const current = elementFor(filename);
        const missingArrow = actual.length > 0 && current && !current.classList.contains('file-node-root') &&
          !['true', '1'].includes(current.dataset.hasSub);
        if (JSON.stringify(actual) === JSON.stringify(cached) && !missingArrow) { unresolved.delete(filename); continue; }
        const signature = JSON.stringify(actual);
        const previous = unresolved.get(filename);
        if (!previous || previous.signature !== signature || now() - previous.at > 60000 || filename === clickedPath) {
          mismatches.push([filename, signature]);
        }
      }
      if (mismatches.length && valid() && active() && !paused()) await refresh(root, host, mismatches, clickedPath, epoch);
    } catch (error) { reportError(error); }
    finally { busy = false; if (requestedPath && !stopped) schedule(); }
  }

  const onInput = () => { lastInput = now(); interaction++; };
  const onUserScroll = event => {
    const scroller = doc.getElementById('file-library');
    if (scroller?.contains(event.target)) { userScroll++; interaction++; }
  };
  const onDragStart = () => { dragging = true; interaction++; };
  const onDragEnd = () => { dragging = false; schedule(); };
  const onClick = event => {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const row = event.target.closest?.('.file-node-content');
    const node = row?.parentElement;
    if (node?.closest('#file-library-tree') && node.dataset.isDirectory === 'true') {
      interaction++;
      clicks.set(node.dataset.path, { version: ++clickVersion, open: !node.classList.contains('file-node-expanded') });
    }
    if (node?.closest('#file-library-tree') && node.dataset.isDirectory === 'true' && node.dataset.hasSub !== 'true') {
      requestedPath = node.dataset.path; schedule();
    }
  };
  const listeners = [
    [win, 'focus', schedule, false], [doc, 'visibilitychange', schedule, false],
    [doc, 'input', onInput, true], [doc, 'keydown', onInput, true],
    [doc, 'click', onClick, true], [doc, 'scroll', schedule, true],
    [doc, 'wheel', onUserScroll, true], [doc, 'touchmove', onUserScroll, true], [doc, 'pointerdown', onUserScroll, true],
    [doc, 'dragstart', onDragStart, true], [doc, 'dragend', onDragEnd, true], [doc, 'drop', onDragEnd, true],
  ];
  listeners.forEach(([target, event, handler, capture]) => target.addEventListener(event, handler, capture));
  const interval = win.setInterval(schedule, intervalMs);
  schedule();
  return () => {
    stopped = true; win.clearTimeout(timer); win.clearInterval(interval); watcher?.close(); watcher = null;
    listeners.forEach(([target, event, handler, capture]) => target.removeEventListener(event, handler, capture));
    unresolved.clear(); clicks.clear();
  };
}
