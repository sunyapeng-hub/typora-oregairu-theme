# Tree Refresh and Theme Compatibility Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans inline; the user's standing instruction opts out of questions and requests direct changes to the current theme.

**Goal:** 自动恢复漏更新的目录树，并避免当前主题正文样式影响原生界面。

**Architecture:** 为现有社区扩展增加独立目录刷新模块，磁盘与原生目录缓存不一致时调用原生刷新，恢复展开和滚动状态。CSS 只收紧作用范围和装饰图层，不重新设计外观。

**Tech Stack:** 原生 JavaScript ES modules、Node fs、Typora Community Plugin 2.10.21、Node test runner、Playwright。

**Spec:** `docs/superpowers/specs/2026-12-04-tree-refresh-and-compatibility-design.md`

## Global Constraints

- 历史 versions/、releases/ 和 GitHub 发布不改动。
- 不修改 Typora 程序文件和笔记内容。
- 防抖、输入空闲检测、刷新并发控制；卸载时移除监听和计时器。
- 提交文案：`fix(theme): 增加目录树自动恢复并修复原生界面兼容性`。

## Review Focus

- 切换笔记库期间的异步结果不能恢复到新目录树。
- 真正空目录、隐藏文件、不支持的文件不能造成反复刷新。
- 重命名、拖拽、菜单和输入期间不重建目录树。
- 没有兼容原生接口或目录不可读时安静降级，不丢失现有界面。
- 原生菜单、源码模式、扉页、打印和立绘必须保持可用。

## Task 1: 自动恢复

- [x] 添加真实临时目录和浏览器 DOM 的回归测试，先运行确认失败。
- [x] 新建 `extensions/oregairu-portrait/tree-refresh.js`，导出 `startTreeAutoRefresh({win, doc, fs, path, ...timing})`，返回清理函数。
- [x] 在现有 main.js 生命周期中加载和卸载模块。
- [x] 验证目录增加、无箭头目录点击、保留状态、空目录、输入延迟、卸载、切库隔离。

## Task 2: CSS 兼容

- [x] 先增加原生控件布局、菜单命中、源码空页装饰和打印测试，运行确认失败。
- [x] 修改当前四个 CSS：限制正文标签样式、移除 content 容器覆盖、降低静态装饰图层，源码模式隐藏装饰。
- [x] 三款角色分别验证，正文配色和布局不变。

## Task 3: 安装与交付

- [x] 更新扩展和兼容性说明；同步当前 CSS 和扩展到已启用的本机安装目录。
- [x] 一次独立代码审查，处理影响功能的问题；运行完整相关测试。
- [x] 核对安装文件一致、历史版本无修改，记录实际窗口重载验证限制。

## 完成记录

- 完整测试：`node --test tests/*.test.cjs`，使用本机 Typora 原生 CSS，23/23 通过。
- 审查提出 6 项 Important，均先写失败测试，再修复并通过完整测试；没有遗留 Critical/Important。
- main.js、tree-refresh.js 通过 Node 语法检查；7 个安装文件 SHA-256 与源码一致。
- versions/ 和 releases/ 无修改，GitHub 未推送或重新发布。
- 原生窗口工具受 Windows 1385 启动策略阻止。新扩展脚本将在下次重启 Typora 后加载，未声称当前进程已重载。
