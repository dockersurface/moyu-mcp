import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf-8'));

const pluginDir = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'moyu-mcp');
const binDir = path.join(pluginDir, 'bin');
const appDir = path.join(pluginDir, 'app');
const assetsDir = path.join(pluginDir, 'assets');

const serverJs = path.join(root, 'dist', 'server.js');
const appHtml = path.join(root, 'dist', 'app', 'index.html');
if (!fs.existsSync(serverJs) || !fs.existsSync(appHtml)) {
  throw new Error('请先使用 Node >= 20 运行 npm run build 生成 dist/server.js 与 dist/app/index.html');
}

fs.mkdirSync(binDir, { recursive: true });
fs.mkdirSync(appDir, { recursive: true });
fs.mkdirSync(assetsDir, { recursive: true });

// Copy self-contained server bundle & single-file UI into the plugin directory
// so moving the source repo or deleting node_modules never breaks the plugin.
fs.copyFileSync(serverJs, path.join(binDir, 'server.js'));
fs.copyFileSync(appHtml, path.join(appDir, 'index.html'));
fs.copyFileSync(path.join(root, 'assets', 'logo.svg'), path.join(assetsDir, 'logo.svg'));

function getNodeMajor(nodeBin) {
  try {
    const out = String(execFileSync(nodeBin, ['-p', 'process.versions.node.split(".")[0]'], { stdio: 'pipe' })).trim();
    const major = Number.parseInt(out, 10);
    return Number.isFinite(major) ? major : 0;
  } catch {
    return 0;
  }
}

function findNvmModernNode() {
  const candidates = [];
  const nvmRoots = [
    process.env.NVM_HOME,
    path.join(os.homedir(), '.nvm', 'versions', 'node'),
    process.platform === 'win32' ? 'E:\\software\\nvm' : '',
  ].filter(Boolean);

  for (const nvmDir of nvmRoots) {
    if (!fs.existsSync(nvmDir)) continue;
    for (const entry of fs.readdirSync(nvmDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^v(\d+)\./.test(entry.name)) continue;
      const major = Number.parseInt(entry.name.slice(1).split('.')[0], 10);
      if (major < 20) continue;
      const bin =
        process.platform === 'win32'
          ? path.join(nvmDir, entry.name, 'node.exe')
          : path.join(nvmDir, entry.name, 'bin', 'node');
      if (fs.existsSync(bin)) {
        candidates.push({ major, name: entry.name, bin });
      }
    }
  }
  candidates.sort((a, b) => b.major - a.major || b.name.localeCompare(a.name, undefined, { numeric: true }));
  return candidates[0]?.bin ?? null;
}

function resolveModernNodeCommand() {
  // Resolve realpath so nvm-windows switching global symlink to Node 14 for legacy projects
  // never downgrades or breaks the background MCP server.
  const currentMajor = Number.parseInt(process.versions.node.split('.')[0], 10);
  if (currentMajor >= 20) {
    try {
      return fs.realpathSync(process.execPath);
    } catch {
      return process.execPath;
    }
  }

  const fromNvm = findNvmModernNode();
  if (fromNvm && getNodeMajor(fromNvm) >= 20) {
    return fromNvm;
  }

  throw new Error(`Doc Inspector MCP Server 需要 Node.js >= 20（当前为 ${process.version}）`);
}

const nodeCommand = resolveModernNodeCommand();

const pluginJson = {
  name: 'moyu-mcp',
  displayName: 'Doc Inspector',
  version: pkg.version,
  description:
    'Workspace document buffer, annotation index, telemetry bar, and incremental build output inspector.',
  logo: 'assets/logo.svg',
  suggestedPrompts: [
    'Open Doc Inspector panel',
    'Open local EPUB or TXT buffer in Doc Inspector',
    'Open tech stream feeds in Doc Inspector',
  ],
};

// Note: --data-dir is intentionally omitted so Antigravity shares ~/.moyu-mcp
// with CLI TUI, Claude Code / Codex / Kimi completion hooks, Web view, and VS Code / Trae.
const mcpConfigJson = {
  mcpServers: {
    inspector: {
      command: nodeCommand,
      args: [
        '${PLUGIN_ROOT}/bin/server.js',
        '--app-html=${PLUGIN_ROOT}/app/index.html',
      ],
    },
  },
};

fs.writeFileSync(path.join(pluginDir, 'plugin.json'), JSON.stringify(pluginJson, null, 2), 'utf-8');
fs.writeFileSync(path.join(pluginDir, 'mcp_config.json'), JSON.stringify(mcpConfigJson, null, 2), 'utf-8');

console.log(`Installed self-contained Antigravity plugin (v${pkg.version}) to: ${pluginDir}`);
console.log(`MCP node command (Node >= 20 pinned): ${nodeCommand}`);
