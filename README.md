# Doc Inspector (`moyu-mcp` v0.3)

跨 AI 编辑器与终端 CLI 的高隐蔽性摸鱼阅读与伪装监控套件（「一核三壳」架构，全流程本地直连 / `app`-only 调用，**翻页与刷帖 0 大模型 Token 消耗**，多端自动共享 `~/.moyu-mcp/state.json` 阅读进度）。

---

## 核心功能

1. **五种阅读伪装排版（顶栏 `FMT` 或终端按 `f` 实时切换）**
   - **`FMT://`（代码注释流）**：行号栏 + TypeScript 函数骨架 + `// ` 注释行（行号与前缀不可选中，不影响复制）。
   - **`FMT:AST`（变色龙真代码融合）**：自动只读扫描当前工作区真实源码（`.ts/.py/.go/.rs/.java` 等），将小说/帖子/笔记作为 `/** JSDoc */` 嵌入你正在写的真实业务代码之间，状态栏同步显示真实源码路径。
   - **`FMT:DIFF`（Git Diff 审代码模式）**：伪装成 `diff --git` 双栏行号 PR Review 视图。
   - **`FMT:LOG`（编译运行日志流）**：伪装成 `[HH:MM:SS.mmm] [trace] [buf:io]` 实时终端输出。
   - **`FMT:RAW`（极简低对比纯文本）**。

2. **全格式与多内容源**
   - **`LOCAL`（本地免网页电子书）**：零依赖原生解析 **`.epub`**（完整支持 EPUB 2 `toc.ncx` 与 EPUB 3 `nav.xhtml` 及 `#anchor` 子章节定位）、**`.txt`**（UTF-8 / GB18030 自动识别 + 双层缓存加速）与 **`.md`**；支持**直接拖拽文件到面板 / `Browse` 选择文件 / 输入路径**三种导入方式，底部百分比点击可一键按 `%` 或 `@offset` 跳转。
   - **`STREAM`（技术社区与自定义 RSS 纯文本流）**：内置 **GitHub Trending**、**Hacker News**、**V2EX 热榜** 及任意 **自定义 RSS 2.0 / Atom XML**，自动去图去样式并按当前 `FMT` 代码/日志伪装展示。
   - **`INDEX` & `VIEW`（微信读书）**：本地 `secrets.json`（`0600` 权限）保存 Cookie 同步书架与划线/想法笔记，或以暗黑灰阶降透明视口嵌入网页端。

3. **自选股票/指数伪装成「性能监控指标」(`Telemetry Bar`)**
   - 支持 A 股（`sh000001` / `600519` / `399006`）、港股（`hk00700`）、美股（`usNVDA` / `AAPL`），在底部状态栏单色伪装为系统资源指标，如：
     `heap_000001:3328.4(+0.64%) · io_00700:412.6(+1.15%) · rpc_nvda:138.6(-0.42%)`（鼠标悬停可看真实名称）。

4. **三重防窥保护 + AI Agent 完成提醒联动**
   - **鼠标移出自动伪装**（`AUTO:LOG` 自动切编译输出 / `AUTO:DIM` 自动模糊降透明至 14%）。
   - **空闲超时自动锁屏**（默认 `Idle:45s` 无操作自动切回带实时滚动增量日志的 `OUTPUT · tsserver / vite (watch)`，起身接水也不怕忘关）。
   - **Vibe Coding 等活提示器**：接入 Claude Code / Codex / Kimi 完成钩子后，AI 跑完任务会在底部状态栏静默亮起 `tsserver: [ready · claude]`。

---

## 构建与测试

```bash
npm install
npm run typecheck    # 前后端与扩展全量 TypeScript 类型检查
npm run build        # 一键构建前端单文件、自包含 MCP Server/CLI、VSIX 插件包及多端集成配置
npm run test:smoke   # 运行全链路自动化冒烟测试
```

---

## 各编辑器 / CLI 接入指南

### 1. Antigravity
```bash
npm run install-plugin
```
点击右侧辅助栏顶部的 **`+` → `Doc Inspector`** 打开。

### 2. Trae / VS Code / Cursor / Windsurf（通用 `.vsix` 插件 + 状态栏单行模式）
构建后产物位于 `dist/doc-inspector-0.3.0.vsix`：
- **图形界面安装**：打开扩展面板（`Cmd+Shift+X` / `Ctrl+Shift+X`）→ 右上角 `...` → **Install from VSIX...** → 选择 `dist/doc-inspector-0.3.0.vsix`。
- **双形态使用**：
  - 底部面板（与 `TERMINAL / OUTPUT` 同级）打开 **`Doc Inspector`** 完整视图（也可拖到右侧栏）；
  - 或关闭所有面板，直接看底部最左侧 **单行状态栏 `Ln 128 · // ...`**：按 `Alt+J` 下一句、`Alt+K` 上一句、`Alt+B` 一键伪装成 `tsserver: 0 errors`。

### 3. Claude Code / OpenAI Codex / Kimi Code CLI（终端 TUI 分屏 + 任务完成 Hook）
在 `claude` / `codex` / `kimi` 旁边的终端分屏（如 tmux / iTerm2 / Windows Terminal）直接运行：
```bash
npm run tui
# 或安装全局软链后直接运行 doc-inspector
```
- **TUI 快捷键**：`1` 本地书 / `2` 微信读书笔记 / `3` 热榜流（`s` 切源、`r` 刷新） / `j,k` 翻页 / `f` 切换代码注释·AST·Diff·日志排版 / `i` 导入 `.epub/.txt` / `Esc` 或 `b` 秒切 `tsc --watch` 编译输出。
- **一键写入 Claude Code (`/inspect`) 与 Codex (`doc-inspector` Skill)**：
  ```bash
  node dist/cli.js setup --apply
  ```
- **开启 AI 干完活静默提醒**：
  - **Claude Code**：将 `integrations/claude/settings.hooks.json` 中的 `hooks` 合并至 `~/.claude/settings.json`；
  - **OpenAI Codex**：将 `integrations/codex/config.snippet.toml` 中的 `notify = [...]` 粘贴至 `~/.codex/config.toml`；
  - **Kimi Code CLI**：参考 `integrations/kimi/README.md` 合并 `mcp.json` 或在脚本末尾调用 `node dist/cli.js notify kimi ready`。

### 4. 任意浏览器小窗 / 画中画模式
```bash
npm run web   # 默认监听 http://127.0.0.1:17321/?transport=http（内置随机 Session Token 与防重绑定保护）
```
