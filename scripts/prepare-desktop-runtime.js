const esbuild = require('esbuild');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const rootDir = path.resolve(__dirname, '..');
const resourcesDir = path.join(rootDir, 'src-tauri', 'resources');
const runtimeDir = path.join(resourcesDir, 'desktop-runtime');
const publicOutDir = path.join(resourcesDir, 'public');
const sidecarsDir = path.join(resourcesDir, 'sidecars');

const systemLibraryPrefixes = ['/usr/lib/', '/System/Library/'];

function copyDir(source, target) {
  fs.rmSync(target, { recursive: true, force: true });
  fs.mkdirSync(target, { recursive: true });

  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const sourcePath = path.join(source, entry.name);
    const targetPath = path.join(target, entry.name);

    if (entry.isDirectory()) {
      copyDir(sourcePath, targetPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(sourcePath, targetPath);
    }
  }
}

function run(command, args) {
  return execFileSync(command, args, { encoding: 'utf8' });
}

function readMachODependencies(filePath) {
  const output = run('otool', ['-L', filePath]);
  return output
    .split('\n')
    .slice(1)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.split(' ')[0]);
}

function isSystemDependency(dependencyPath) {
  return systemLibraryPrefixes.some((prefix) => dependencyPath.startsWith(prefix));
}

function dependencyCandidateDirs(fromFile) {
  const nodeRealPath = fs.realpathSync(process.execPath);
  const nodeBinDir = path.dirname(nodeRealPath);
  const homebrewOptDirs = ['/opt/homebrew/opt', '/usr/local/opt']
    .flatMap((optDir) => {
      if (!fs.existsSync(optDir)) {
        return [];
      }

      return fs
        .readdirSync(optDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
        .map((entry) => path.join(optDir, entry.name, 'lib'))
        .filter((libDir) => fs.existsSync(libDir));
    });

  return [
    runtimeDir,
    path.dirname(fromFile),
    nodeBinDir,
    path.resolve(nodeBinDir, '..', 'lib'),
    '/opt/homebrew/opt/node/lib',
    '/usr/local/opt/node/lib',
    '/opt/homebrew/lib',
    '/usr/local/lib',
    ...homebrewOptDirs
  ];
}

function resolveMachODependency(dependencyPath, fromFile) {
  if (path.isAbsolute(dependencyPath)) {
    return fs.existsSync(dependencyPath) ? dependencyPath : null;
  }

  const basename = path.basename(dependencyPath);
  for (const candidateDir of dependencyCandidateDirs(fromFile)) {
    const candidate = path.join(candidateDir, basename);
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return null;
}

function installNameTool(args) {
  execFileSync('install_name_tool', args, { stdio: 'inherit' });
}

function bundleMacNodeDependencies(nodeTarget) {
  if (process.platform !== 'darwin') {
    return;
  }

  const processed = new Set();

  function processMachO(filePath) {
    const realPath = fs.realpathSync(filePath);
    if (processed.has(realPath)) {
      return;
    }
    processed.add(realPath);

    if (filePath.endsWith('.dylib')) {
      installNameTool(['-id', `@loader_path/${path.basename(filePath)}`, filePath]);
    }

    for (const dependencyPath of readMachODependencies(filePath)) {
      if (isSystemDependency(dependencyPath)) {
        continue;
      }

      const sourcePath = resolveMachODependency(dependencyPath, filePath);
      if (!sourcePath) {
        throw new Error(`找不到 Node 运行时依赖：${dependencyPath}`);
      }

      const targetPath = path.join(runtimeDir, path.basename(sourcePath));
      if (!fs.existsSync(targetPath)) {
        fs.copyFileSync(sourcePath, targetPath);
        fs.chmodSync(targetPath, 0o755);
      }

      installNameTool(['-change', dependencyPath, `@loader_path/${path.basename(targetPath)}`, filePath]);
      processMachO(targetPath);
    }
  }

  processMachO(nodeTarget);
}

function signMacRuntime(nodeTarget) {
  if (process.platform !== 'darwin') {
    return;
  }

  const runtimeFiles = fs
    .readdirSync(runtimeDir)
    .filter((name) => name.endsWith('.dylib'))
    .map((name) => path.join(runtimeDir, name));

  for (const filePath of [...runtimeFiles, nodeTarget]) {
    execFileSync('codesign', ['--force', '--sign', '-', filePath], { stdio: 'inherit' });
  }
}

function findExecutable(name) {
  const pathEntries = String(process.env.PATH || '').split(path.delimiter);
  const names = process.platform === 'win32' ? [`${name}.exe`, name] : [name];

  for (const dir of pathEntries) {
    for (const candidateName of names) {
      const candidate = path.join(dir, candidateName);
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
  }

  return '';
}

function copyCloudflaredSidecar() {
  fs.rmSync(sidecarsDir, { recursive: true, force: true });
  fs.mkdirSync(sidecarsDir, { recursive: true });

  const source = process.env.CLOUDFLARED_SOURCE || findExecutable('cloudflared');
  if (!source) {
    console.warn('未找到 cloudflared，桌面包将不包含公网入口 sidecar。');
    return;
  }

  const target = path.join(sidecarsDir, process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared');
  fs.copyFileSync(source, target);
  if (process.platform !== 'win32') {
    fs.chmodSync(target, 0o755);
  }
  if (process.platform === 'darwin') {
    execFileSync('codesign', ['--force', '--sign', '-', target], { stdio: 'inherit' });
  }
  console.log(`cloudflared sidecar 已复制：${target}`);
}

async function main() {
  fs.rmSync(runtimeDir, { recursive: true, force: true });
  fs.mkdirSync(runtimeDir, { recursive: true });

  await esbuild.build({
    entryPoints: [path.join(rootDir, 'server.js')],
    bundle: true,
    platform: 'node',
    target: 'node18',
    format: 'cjs',
    outfile: path.join(runtimeDir, 'server.bundle.cjs')
  });

  copyDir(path.join(rootDir, 'public'), publicOutDir);

  const nodeTarget = path.join(runtimeDir, process.platform === 'win32' ? 'node.exe' : 'node');
  fs.copyFileSync(process.execPath, nodeTarget);
  if (process.platform !== 'win32') {
    fs.chmodSync(nodeTarget, 0o755);
  }
  bundleMacNodeDependencies(nodeTarget);
  signMacRuntime(nodeTarget);
  copyCloudflaredSidecar();

  console.log(`桌面运行时已准备好：${runtimeDir}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
