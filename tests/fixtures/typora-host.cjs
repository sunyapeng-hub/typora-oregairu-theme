const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { chromium } = require('playwright');

const project = path.resolve(__dirname, '../..');

async function openHost(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'oregairu-tree-'));
  await fs.mkdir(path.join(root, 'Linux'));
  await fs.mkdir(path.join(root, 'Windows'));
  await fs.writeFile(path.join(root, 'Windows', 'guide.md'), '# guide');
  const browser = await chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge' });
  t.after(async () => { await browser.close(); await fs.rm(root, { recursive: true, force: true }); });
  const page = await browser.newPage({ viewport: { width: 1100, height: 700 } });
  const readDirectory = async directory => {
    const relative = path.relative(root, directory);
    if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Fixture path escaped temporary root');
    return (await fs.readdir(directory, { withFileTypes: true })).map(entry => ({ name: entry.name, directory: entry.isDirectory() }));
  };
  await page.exposeFunction('readDirectory', readDirectory);
  await page.setContent(`<!doctype html><html><head><style>
    #typora-sidebar { position:fixed;left:0;top:0;width:260px;height:600px }
    #file-library {height:160px;overflow:auto}
    .file-node-content{height:25px;white-space:nowrap}
    .file-node-children{padding-left:12px}
    .file-node-collapsed>.file-node-children{display:none}
    #file-library-tree{padding-bottom:300px}
    #write{margin-left:300px}
  </style></head><body class="pin-outline"><aside id="typora-sidebar" class="active-tab-files use-file-tree-style">
    <div id="file-library"><div id="file-library-tree"></div></div>
  </aside><div id="write" contenteditable="true">编辑中的正文</div></body></html>`);
  await page.evaluate(async ({ root, separator }) => {
    window.rootPath = root;
    window.refreshCount = 0;
    window.watchCallbacks = [];
    window.closedWatchers = 0;
    window.warnings = [];
    window.nativeAttributes = {};
    window.expandDelay = 0;
    const join = (a, b) => a.replace(/[\\/]+$/, '') + separator + b;
    window.pathHost = { join, sep: separator };
    window.fsHost = {
      promises: { readdir: async folder => (await window.readDirectory(folder)).map(entry => ({
        name: entry.name, isDirectory: () => entry.directory, isFile: () => !entry.directory,
      })) },
      watch: (folder, options, callback) => {
        const item = { folder, callback, closed: false };
        window.watchCallbacks.push(item);
        return { on() {}, close() { item.closed = true; window.closedWatchers++; } };
      },
    };
    window.File = { getMountFolder: () => window.rootPath, SupportedFiles: ['md', 'markdown', 'txt'], SupportedTextFiles: ['md','markdown','txt'], option: {} };
    const container = document.getElementById('file-library-tree');
    const nodes = new Map();
    async function scan(folder) {
      const node = { path: folder, name: folder.split(/[\\/]/).pop(), isDirectory: true, isOpen: folder === window.rootPath,
        fetched: true, subdir: [], content: [] };
      nodes.set(folder, node);
      for (const entry of await window.readDirectory(folder)) {
        if (entry.name.startsWith('.') || entry.directory && entry.name==='node_modules') continue;
        const filename=join(folder,entry.name);
        if (entry.directory && window.File.option.supportTextBundle && /\.textbundle$/i.test(entry.name)) {
          if ((await window.readDirectory(filename)).some(child=>!child.directory && /^text\.(md|markdown|txt)$/.test(child.name))) node.content.push({path:filename,name:entry.name});
        } else if (entry.directory) node.subdir.push(await scan(filename));
        else if (!Object.values(window.nativeAttributes[filename]||{}).some(Boolean) &&
          (!entry.name.includes('.') || /\.(md|markdown|txt)$/i.test(entry.name))) node.content.push({ path: filename, name: entry.name });
      }
      return node;
    }
    function render(node) {
      const element = document.createElement('div');
      element.className = 'file-tree-node file-library-node' + (node === library.root ? ' file-node-root' : '');
      element.dataset.path = node.path;
      element.dataset.isDirectory = 'true';
      if (node.subdir.length || node.content.length) {
        element.dataset.hasSub = 'true';
        element.classList.add(node.isOpen ? 'file-node-expanded' : 'file-node-collapsed');
      }
      const title = element.appendChild(document.createElement('div'));
      title.className = 'file-node-content'; title.textContent = node.name;
      const children = element.appendChild(document.createElement('div'));
      children.className = 'file-node-children';
      if (node.isOpen) {
        node.subdir.forEach(child => children.appendChild(render(child)));
        node.content.forEach(file => { const el = children.appendChild(document.createElement('div')); el.textContent = file.name; el.dataset.path = file.path; });
      }
      return element;
    }
    const library = {
      root: null, useTreeStyle: true,
      isFileTabShown: () => true,
      isSuppressOnChange: () => false,
      shouldIgnore: filename => /[\\/]\./.test(filename),
      refreshPanelCommand() {
        window.refreshCount++;
        window.onRefreshStart?.();
        library.root = null; container.dataset.state = 'rendering'; container.replaceChildren();
        window.refreshed = (async () => {
          await new Promise(resolve => setTimeout(resolve, 20));
          nodes.clear(); library.root = await scan(window.rootPath);
          container.replaceChildren(render(library.root)); container.dataset.state = '';
        })();
      },
      fileTree: {
        getRoot: () => library.root,
        findNodeFromPath: filename => nodes.get(filename),
        findElemFromPath: filename => [...container.querySelectorAll('[data-path]')].filter(el => el.dataset.path === filename),
        expand(filename, unused, callback) {
          const node = nodes.get(filename);
          if (node && window.expandDelay) {
            setTimeout(()=>{ node.isOpen=true; container.replaceChildren(render(library.root)); },window.expandDelay);
          } else if (node) { node.isOpen = true; container.replaceChildren(render(library.root)); }
          callback?.(); return !!node;
        },
      },
    };
    window.editor = { library };
    library.root = await scan(root); container.replaceChildren(render(library.root));
    container.addEventListener('click', event => {
      const nodeElement = event.target.closest('.file-node-content')?.parentElement;
      if (!nodeElement || nodeElement.dataset.hasSub !== 'true') return;
      library.fileTree.expand(nodeElement.dataset.path);
    });
    window.fireWatch = () => window.watchCallbacks.filter(item => !item.closed).forEach(item => item.callback('rename', 'Linux'));
    window.startGuard = async (options = {}) => {
      const source = await window.getGuardSource();
      const { startTreeAutoRefresh } = await import('data:text/javascript;base64,' + source);
      window.stopGuard = startTreeAutoRefresh({
        win: window, doc: document, fs: window.fsHost, path: window.pathHost,
        debounceMs: 30, idleMs: 80, intervalMs: 100, cooldownMs: 80,
        reportError: error => window.warnings.push(String(error)),
        getAttributes: async filename => ({ ...window.nativeAttributes[filename] }),
        ...options,
      });
    };
  }, { root, separator: path.sep });
  await page.exposeFunction('getGuardSource', async () => {
    try { return (await fs.readFile(path.join(project, 'extensions/oregairu-portrait/tree-refresh.js'))).toString('base64'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; return Buffer.from('export function startTreeAutoRefresh() { return () => {}; }').toString('base64'); }
  });
  return { page, root, fs, path };
}

module.exports = { openHost, project, chromium };
