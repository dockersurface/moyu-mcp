import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { build as esbuild } from 'esbuild';

// IEEE 802.3 CRC-32 lookup table
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function createZipBuffer(files) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.path.replace(/\\/g, '/'), 'utf-8');
    const rawBuf = Buffer.isBuffer(file.content) ? file.content : Buffer.from(file.content, 'utf-8');
    const crc = crc32(rawBuf);
    const useStore = file.store === true;
    const compBuf = useStore ? rawBuf : zlib.deflateRawSync(rawBuf, { level: 9 });
    const method = useStore ? 0 : 8;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(0x4821, 10);
    localHeader.writeUInt16LE(0x598d, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compBuf.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(0x4821, 12);
    centralHeader.writeUInt16LE(0x598d, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compBuf.length, 20);
    centralHeader.writeUInt32LE(rawBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    localParts.push(localHeader, nameBuf, compBuf);
    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compBuf.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

export async function packVsix() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const appHtmlPath = path.join(root, 'dist', 'app', 'index.html');
  if (!fs.existsSync(appHtmlPath)) {
    throw new Error('Missing dist/app/index.html. Run vite build first.');
  }

  const extOutJs = path.join(root, 'dist', 'vscode', 'extension.cjs');
  await esbuild({
    entryPoints: [path.join(root, 'src', 'vscode', 'extension.ts')],
    outfile: extOutJs,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    external: ['vscode'],
    sourcemap: false,
  });

  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf-8'));
  const version = pkg.version;
  const publisher = 'local-dev';
  const extName = 'doc-inspector';

  const extPackageJson = {
    name: extName,
    displayName: 'Doc Inspector',
    description: 'Workspace document buffer, annotation index, telemetry bar, and incremental build output inspector.',
    version,
    publisher,
    engines: {
      vscode: '^1.85.0',
    },
    categories: ['Other'],
    activationEvents: ['onStartupFinished'],
    main: './dist/extension.cjs',
    contributes: {
      views: {
        panel: [
          {
            type: 'webview',
            id: 'docInspector.panelView',
            name: 'Doc Inspector',
            icon: 'assets/logo.svg',
          },
        ],
      },
      commands: [
        {
          command: 'docInspector.importFile',
          title: 'Doc Inspector: Load Local EPUB / TXT Buffer',
        },
        {
          command: 'docInspector.toggleMask',
          title: 'Doc Inspector: Toggle Output Mask',
        },
        {
          command: 'docInspector.nextLine',
          title: 'Doc Inspector: Next Status Line',
        },
        {
          command: 'docInspector.prevLine',
          title: 'Doc Inspector: Previous Status Line',
        },
      ],
      keybindings: [
        {
          command: 'docInspector.toggleMask',
          key: 'alt+b',
          mac: 'alt+b',
        },
        {
          command: 'docInspector.nextLine',
          key: 'alt+j',
          mac: 'alt+j',
        },
        {
          command: 'docInspector.prevLine',
          key: 'alt+k',
          mac: 'alt+k',
        },
      ],
    },
  };

  const contentTypesXml = `<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="json" ContentType="application/json"/>
  <Default Extension="cjs" ContentType="application/javascript"/>
  <Default Extension="html" ContentType="text/html"/>
  <Default Extension="svg" ContentType="image/svg+xml"/>
  <Default Extension="md" ContentType="text/markdown"/>
  <Default Extension="vsixmanifest" ContentType="text/xml"/>
</Types>`;

  const vsixManifestXml = `<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="en-US" Id="${extName}" Version="${version}" Publisher="${publisher}" />
    <DisplayName>Doc Inspector</DisplayName>
    <Description xml:space="preserve">Workspace document buffer, annotation index, and incremental build output inspector.</Description>
    <Tags>inspector,buffer,output</Tags>
    <Categories>Other</Categories>
    <GalleryFlags>Public</GalleryFlags>
  </Metadata>
  <Installation>
    <InstallationTarget Id="Microsoft.VisualStudio.Code" />
  </Installation>
  <Dependencies />
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true" />
  </Assets>
</PackageManifest>`;

  const vsixOutPath = path.join(root, 'dist', `doc-inspector-${version}.vsix`);
  const zipBuf = createZipBuffer([
    { path: '[Content_Types].xml', content: contentTypesXml },
    { path: 'extension.vsixmanifest', content: vsixManifestXml },
    { path: 'extension/package.json', content: JSON.stringify(extPackageJson, null, 2) },
    { path: 'extension/README.md', content: '# Doc Inspector\n\nWorkspace document buffer and build output inspector.\n' },
    { path: 'extension/assets/logo.svg', content: fs.readFileSync(path.join(root, 'assets', 'logo.svg')) },
    { path: 'extension/dist/extension.cjs', content: fs.readFileSync(extOutJs) },
    { path: 'extension/dist/app/index.html', content: fs.readFileSync(appHtmlPath) },
  ]);

  fs.writeFileSync(vsixOutPath, zipBuf);
  console.log(`Packaged VSIX (Trae / VS Code / Cursor): ${vsixOutPath} (${(zipBuf.length / 1024).toFixed(1)} kB)`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await packVsix();
}
