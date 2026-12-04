const { test } = require('node:test');
const assert = require('node:assert/strict');
const { openHost } = require('./fixtures/typora-host.cjs');

test('漏报变更后自动恢复真实子目录，并保留已展开目录和侧栏滚动', async t => {
  const { page, root, fs, path } = await openHost(t);
  await page.evaluate(root => window.editor.library.fileTree.expand(root + window.pathHost.sep + 'Windows'), root);
  await page.locator('#file-library').evaluate(el => { el.scrollTop = 35; });
  await fs.mkdir(path.join(root, 'Linux', '在线安装'));
  await fs.writeFile(path.join(root, 'Linux', '在线安装', 'guide.md'), '# guide');
  await page.evaluate(() => window.startGuard());
  await page.waitForFunction(() => window.refreshCount === 1 && !document.querySelector('#file-library-tree[data-state="rendering"]'), null, { timeout: 1800 });
  await page.waitForFunction(() => [...document.querySelectorAll('.file-node-expanded')].some(el => el.dataset.path.endsWith('Windows')), null, { timeout: 1800 });
  assert.equal(await page.locator('#file-library').evaluate(el => el.scrollTop), 35);
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('[data-path]')].find(el => el.dataset.path.endsWith('Linux')).dataset.hasSub), 'true');
});

test('点击无箭头目录时重新校验，并展开新识别出的子项', async t => {
  const { page, root, fs, path } = await openHost(t);
  await page.evaluate(() => window.startGuard());
  await fs.mkdir(path.join(root, 'Linux', '新目录'));
  await page.getByText('Linux', { exact: true }).click();
  await page.getByText('新目录', { exact: true }).waitFor({ state: 'visible', timeout: 1800 });
});

test('隐藏文件、不支持文件和真正空目录不会造成循环刷新', async t => {
  const { page, root, fs, path } = await openHost(t);
  await fs.writeFile(path.join(root, 'Linux', 'image.png'), 'not a markdown file');
  await fs.writeFile(path.join(root, 'Linux', '.hidden.md'), '# hidden');
  await page.evaluate(() => window.startGuard());
  await page.getByText('Linux', { exact: true }).click();
  await page.waitForTimeout(400);
  assert.equal(await page.evaluate(() => window.refreshCount), 0);
});

test('输入和重命名期间延迟刷新，结束后通过变更事件自动恢复', async t => {
  const { page, root, fs, path } = await openHost(t);
  await page.evaluate(() => window.startGuard());
  await page.getByText('Linux', { exact: true }).evaluate(el => el.parentElement.classList.add('file-node-on-edit'));
  await fs.writeFile(path.join(root, 'Linux', 'added.md'), '# added');
  await page.evaluate(() => window.fireWatch());
  await page.waitForTimeout(180);
  assert.equal(await page.evaluate(() => window.refreshCount), 0);
  await page.getByText('Linux', { exact: true }).evaluate(el => el.parentElement.classList.remove('file-node-on-edit'));
  await page.locator('#write').pressSequentially('continued typing', { delay: 20 });
  assert.equal(await page.evaluate(() => window.refreshCount), 0);
  await page.waitForFunction(() => window.refreshCount === 1, null, { timeout: 1800 });
});

test('卸载时关闭 watcher，移除计时器与点击恢复行为', async t => {
  const { page, root, fs, path } = await openHost(t);
  await page.evaluate(() => window.startGuard());
  await page.waitForFunction(() => window.watchCallbacks.length > 0, null, { timeout: 1800 });
  await page.evaluate(() => window.stopGuard());
  await fs.writeFile(path.join(root, 'Linux', 'after-stop.md'), '# stopped');
  await page.getByText('Linux', { exact: true }).click();
  await page.waitForTimeout(250);
  assert.equal(await page.evaluate(() => window.closedWatchers), 1);
  assert.equal(await page.evaluate(() => window.refreshCount), 0);
});

test('缺少箭头且缓存尚未标记 fetched 的可见目录也能恢复', async t => {
  const { page, root, fs, path } = await openHost(t);
  await page.evaluate(root => { window.editor.library.fileTree.findNodeFromPath(root + window.pathHost.sep + 'Linux').fetched = false; }, root);
  await fs.writeFile(path.join(root, 'Linux', 'new.md'), '# new');
  await page.evaluate(() => window.startGuard());
  await page.getByText('Linux', { exact: true }).click();
  await page.getByText('new.md', { exact: true }).waitFor({state:'visible',timeout:1800});
});

test('切换笔记库后丢弃旧目录的异步扫描结果并关闭旧监控', async t => {
  const { page, root, fs, path } = await openHost(t);
  await fs.mkdir(path.join(root, 'Other'));
  await page.evaluate(async () => {
    const original = window.fsHost.promises.readdir;
    window.fsHost.promises.readdir = async (...args) => {
      window.scanStarted = true;
      await new Promise(resolve => { window.finishScan = resolve; });
      return original(...args);
    };
    await window.startGuard();
  });
  await page.waitForFunction(() => window.scanStarted, null, {timeout:1800});
  await page.evaluate(root => { window.rootPath = root + window.pathHost.sep + 'Other'; window.finishScan(); }, root);
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => window.refreshCount), 0);
  assert.ok(await page.evaluate(() => window.closedWatchers >= 1));
});

test('读取权限错误时不刷新已有目录树', async t => {
  const { page } = await openHost(t);
  await page.evaluate(async () => {
    window.fsHost.promises.readdir = async () => { const error = new Error('access denied'); error.code='EACCES'; throw error; };
    await window.startGuard();
  });
  await page.waitForFunction(() => window.warnings.length > 0, null, {timeout:1800});
  assert.equal(await page.evaluate(() => window.refreshCount), 0);
  assert.equal(await page.getByText('Linux', {exact:true}).isVisible(), true);
});

test('扩展刚加载时点击异常目录不会丢失展开意图', async t => {
  const { page, root, fs, path } = await openHost(t);
  await fs.writeFile(path.join(root, 'Linux', 'first-click.md'), '# first');
  await page.evaluate(async () => {
    await window.startGuard({debounceMs:120});
    const title=[...document.querySelectorAll('.file-node-content')].find(el=>el.textContent==='Linux');
    title.dispatchEvent(new MouseEvent('click',{bubbles:true,button:0}));
  });
  await page.getByText('first-click.md', {exact:true}).waitFor({state:'visible',timeout:1800});
});

test('系统不支持递归 watcher 时仍通过周期检查发现目录变化', async t => {
  const { page, root, fs, path } = await openHost(t);
  await page.evaluate(async () => {
    window.fsHost.watch=()=>{throw new Error('recursive watching unavailable');};
    await window.startGuard();
  });
  await page.waitForFunction(() => window.warnings.length > 0, null, {timeout:1800});
  await fs.writeFile(path.join(root, 'Linux', 'fallback.md'), '# fallback');
  await page.waitForFunction(() => window.refreshCount===1, null, {timeout:1800});
});

test('同名文件替换为目录后也会校验文件类型并刷新', async t => {
  const { page, root, fs, path } = await openHost(t);
  const filename=path.join(root,'Linux','same.md');
  await fs.writeFile(filename,'# old');
  await page.evaluate(async () => { window.editor.library.refreshPanelCommand(); await window.refreshed; });
  await fs.unlink(filename); await fs.mkdir(filename);
  await page.evaluate(() => window.startGuard());
  await page.waitForFunction(() => window.refreshCount===2, null, {timeout:1800});
});

test('仅修改 Markdown 内容时不重建目录树', async t => {
  const { page, root, fs, path } = await openHost(t);
  await page.evaluate(() => window.startGuard());
  await fs.writeFile(path.join(root,'Windows','guide.md'),'# changed content');
  await page.waitForTimeout(350);
  assert.equal(await page.evaluate(() => window.refreshCount),0);
});

test('原生忽略的目录和 Windows 隐藏文件不产生差异，无扩展名文件保留', async t => {
  const {page,root,fs,path}=await openHost(t);
  await fs.mkdir(path.join(root,'Linux','node_modules'));
  await fs.mkdir(path.join(root,'Linux','empty.textbundle'));
  await fs.writeFile(path.join(root,'Linux','secret.md'),'# hidden');
  await fs.writeFile(path.join(root,'Linux','README'),'README');
  await page.evaluate(async root=>{
    window.File.option.supportTextBundle=true;
    window.nativeAttributes[root+window.pathHost.sep+'Linux'+window.pathHost.sep+'secret.md']={IS_HIDDEN:true};
    window.editor.library.refreshPanelCommand(); await window.refreshed; window.refreshCount=0;
    await window.startGuard();
  },root);
  await page.waitForTimeout(350);
  assert.equal(await page.evaluate(()=>window.refreshCount),0);
});

test('缓存已有子项但 DOM 缺失展开标志时也能恢复', async t => {
  const {page}=await openHost(t);
  await page.evaluate(async ()=>{
    const title=[...document.querySelectorAll('.file-node-content')].find(el=>el.textContent==='Windows');
    title.parentElement.removeAttribute('data-has-sub');
    title.parentElement.classList.remove('file-node-collapsed');
    await window.startGuard();
  });
  await page.getByText('Windows',{exact:true}).click();
  await page.getByText('guide.md',{exact:true}).waitFor({state:'visible',timeout:1800});
});

test('原生 show 状态的右键菜单打开时不刷新，关闭后恢复', async t => {
  const {page,root,fs,path}=await openHost(t);
  await page.evaluate(async()=>{
    document.body.insertAdjacentHTML('beforeend','<ul class="context-menu show" id="file-menu"></ul>');
    await window.startGuard();
  });
  await fs.writeFile(path.join(root,'Linux','added.md'),'# added');
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(()=>window.refreshCount),0);
  await page.locator('#file-menu').evaluate(el=>el.remove());
  await page.waitForFunction(()=>window.refreshCount===1,null,{timeout:1800});
});

test('原生提前触发展开回调时仍等待 DOM 并恢复孙目录', async t => {
  const {page,root,fs,path}=await openHost(t);
  await fs.mkdir(path.join(root,'Windows','nested'));
  await fs.writeFile(path.join(root,'Windows','nested','deep.md'),'# deep');
  await page.evaluate(async root=>{
    const lib=window.editor.library;
    lib.refreshPanelCommand();await window.refreshed;
    lib.fileTree.expand(root+window.pathHost.sep+'Windows');
    lib.fileTree.expand(root+window.pathHost.sep+'Windows'+window.pathHost.sep+'nested');
    window.expandDelay=120;
    await window.startGuard();
  },root);
  await fs.writeFile(path.join(root,'Linux','new.md'),'# new');
  await page.waitForFunction(()=>window.refreshCount===2,null,{timeout:1800});
  await page.getByText('deep.md',{exact:true}).waitFor({state:'visible',timeout:1800});
});

test('重建中开始输入后延后恢复展开，不覆盖新的滚动位置', async t => {
  const {page,root,fs,path}=await openHost(t);
  await page.evaluate(async root=>{
    window.editor.library.fileTree.expand(root+window.pathHost.sep+'Windows');
    window.onRefreshStart=()=>{
      const write=document.getElementById('write');write.focus();
      write.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:'a'}));
      const scroller=document.getElementById('file-library');
      scroller.dispatchEvent(new WheelEvent('wheel',{bubbles:true,deltaY:80}));scroller.scrollTop=100;
    };
    await window.startGuard();
  },root);
  await fs.writeFile(path.join(root,'Linux','new.md'),'# new');
  await page.waitForFunction(()=>window.refreshCount===1,null,{timeout:1800});
  await page.getByText('guide.md',{exact:true}).waitFor({state:'visible',timeout:1800});
  assert.equal(await page.locator('#file-library').evaluate(el=>el.scrollTop),100);
  assert.equal(await page.locator('#write').evaluate(el=>el===document.activeElement),true);
});

test('异步扫描中切到列表模式时不发起目录刷新', async t => {
  const {page,root,fs,path}=await openHost(t);
  await fs.writeFile(path.join(root,'Linux','new.md'),'# new');
  await page.evaluate(async ()=>{
    const original=window.fsHost.promises.readdir;let first=true;
    window.fsHost.promises.readdir=async(...args)=>{
      if(first){first=false;window.scanStarted=true;await new Promise(resolve=>window.finishScan=resolve);}
      return original(...args);
    };
    await window.startGuard();
  });
  await page.waitForFunction(()=>window.scanStarted,null,{timeout:1800});
  await page.evaluate(()=>{window.editor.library.useTreeStyle=false;window.finishScan();});
  await page.waitForTimeout(220);
  assert.equal(await page.evaluate(()=>window.refreshCount),0);
});
