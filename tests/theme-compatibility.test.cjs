const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { project, chromium } = require('./fixtures/typora-host.cjs');

const roles = ['yukino', 'yui', 'hachiman'];
const nativeStyles = process.env.TYPORA_RESOURCES ? ['base.css', 'base-control.css', 'window.css']
  .map(name => require('node:fs').readFileSync(path.join(process.env.TYPORA_RESOURCES, 'style', name), 'utf8')).join('\n') : '';
const uiStyles = `html{font-size:16px}body{font-size:14px;line-height:1.42857143;margin:0;color:var(--text-color,#333);background:var(--bg-color,#fff)}
content{position:absolute;left:270px;right:0;top:28px;bottom:0;overflow:auto}#typora-sidebar{position:fixed;left:0;top:0;width:270px;height:100%;z-index:1;background:var(--side-bar-bg-color,#eee)}
.dropdown-menu{position:fixed;z-index:1000;display:block;left:100px;top:40px;background:var(--bg-color,#fff);padding:4px 0;width:224px;list-style:none}
.dropdown-menu>li{list-style:none}.dropdown-menu>li>a{display:block;padding:4px 24px;color:inherit;text-decoration:none}
#controls{position:fixed;left:800px;top:0;font-size:14px}#controls h1{font-size:24px}
#controls table{margin:0;width:auto}#controls td{padding:0;border:0}#controls code{font-size:13px;background:none;padding:0}#controls img{width:16px;height:16px}
`;

async function theme(role) {
  if (process.env.OREGAIRU_RELEASE) {
    const version = process.env.OREGAIRU_RELEASE;
    return fs.readFile(path.join(project, 'versions', `V${version}`, `oregairu-${role}-v${version}.css`), 'utf8');
  }
  return await fs.readFile(path.join(project, 'oregairu.css'), 'utf8') + '\n' +
    (await fs.readFile(path.join(project, `oregairu-${role}.css`), 'utf8')).replace(/^@import[^;]+;/m, '');
}

function fixture(css = '') {
  return `<!doctype html><html><head><meta charset="utf-8"><style>${nativeStyles}\n${uiStyles}\n${css}</style></head><body class="typora-node pin-outline">
    <aside id="typora-sidebar">目录树</aside><content><div id="write"><h1>正文标题</h1><p>正文文本</p></div>
    <ul class="dropdown-menu context-menu"><li><a id="delete">删除</a></li></ul></content>
    <div id="controls"><h1 id="dialog-heading">弹窗标题</h1><p id="dialog-p">弹窗内容</p><strong id="dialog-strong">强调</strong>
    <code id="dialog-code">code</code><table id="dialog-table"><tbody><tr><td id="dialog-td">设置</td></tr></tbody></table>
    <img id="dialog-image" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16'/%3E"></div>
  </body></html>`;
}

async function openPage(t) {
  const browser = await chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge' });
  t.after(() => browser.close());
  return browser.newPage({ viewport: { width: 1366, height: 900 } });
}

test('正文样式不改变原生弹窗的段落、强调、表格和图片布局', async t => {
  const page = await openPage(t);
  const read = () => page.evaluate(() => Object.fromEntries(
    ['dialog-p', 'dialog-strong', 'dialog-code', 'dialog-table', 'dialog-td', 'dialog-image'].map(id => {
      const style = getComputedStyle(document.getElementById(id));
      return [id, Object.fromEntries(['marginTop', 'marginBottom', 'fontWeight', 'paddingLeft', 'borderRadius'].map(name => [name, style[name]]))];
    })));
  await page.setContent(fixture());
  const native = await read();
  for (const role of roles) {
    await page.setContent(fixture(await theme(role)));
    assert.deepEqual(await read(), native, role);
  }
});

test('源码模式的空文档隐藏欢迎合照和静态立绘', async t => {
  const page = await openPage(t);
  for (const role of roles) {
    await page.setContent(fixture(await theme(role)));
    await page.evaluate(() => {
      document.getElementById('write').innerHTML = '<p></p>';
      document.body.classList.add('typora-sourceview-on');
    });
    const visible = await page.evaluate(() => {
      const style = getComputedStyle(document.querySelector('content'), '::after');
      return style.display !== 'none' && style.visibility !== 'hidden';
    });
    assert.equal(visible, false, role);
  }
});

test('原生右键菜单覆盖侧栏，正文滚动和居中排版保留', async t => {
  const page = await openPage(t);
  for (const role of roles) {
    await page.setContent(fixture(await theme(role)));
    const actual = await page.evaluate(() => {
      const menu = document.getElementById('delete');
      const rect = menu.getBoundingClientRect();
      const write = document.getElementById('write');
      for (let i = 0; i < 50; i++) write.appendChild(Object.assign(document.createElement('p'), { textContent: '测试正文' }));
      const content = document.querySelector('content'); content.scrollTop = 100;
      return { menuVisible:menu.contains(document.elementFromPoint(rect.left+35, rect.top+5)),
        linkBorder:getComputedStyle(menu).borderBottomWidth, scroll:content.scrollTop,
        fontSize:getComputedStyle(write).fontSize, maxWidth:getComputedStyle(write).maxWidth };
    });
    assert.deepEqual(actual, {menuVisible:true,linkBorder:'0px',scroll:100,fontSize:'16px',maxWidth:'900px'}, role);
  }
});

test('打印隐藏装饰，空白扉页在普通编辑模式仍显示', async t => {
  const page = await openPage(t);
  await page.setContent(fixture(await theme('yukino')));
  await page.evaluate(() => document.getElementById('write').innerHTML = '<p></p>');
  assert.match(await page.evaluate(() => getComputedStyle(document.querySelector('content'), '::after').content), /OREGAIRU/);
  await page.emulateMedia({media:'print'});
  assert.equal(await page.evaluate(() => {
    const style=getComputedStyle(document.querySelector('content'),'::after');
    return style.display==='none'||style.visibility==='hidden';
  }), true);
});

test('限定正文后代码块和目录链接不继承行内装饰', async t => {
  const page = await openPage(t);
  for (const role of roles) {
    await page.setContent(fixture(await theme(role)));
    await page.locator('#write').evaluate(el => {
      el.insertAdjacentHTML('beforeend','<pre class="md-fences"><code id="fenced-code">hello</code></pre><nav class="md-toc"><a id="toc-link">标题</a></nav>');
    });
    const actual=await page.evaluate(()=>({
      padding:getComputedStyle(document.getElementById('fenced-code')).paddingLeft,
      background:getComputedStyle(document.getElementById('fenced-code')).backgroundColor,
      tocBorder:getComputedStyle(document.getElementById('toc-link')).borderBottomWidth,
    }));
    assert.deepEqual(actual,{padding:'0px',background:'rgba(0, 0, 0, 0)',tocBorder:'0px'},role);
  }
});
