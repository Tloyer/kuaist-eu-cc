const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const rootDir = path.resolve(__dirname, '..');
const settingsPath = path.join(rootDir, 'config', 'settings.json');
const dataDir = path.join(rootDir, 'data');
const runtimePublicPath = path.join(dataDir, 'runtime-public.json');

function readSettings() {
  try {
    return JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  } catch (error) {
    return {};
  }
}

function writeSettings(nextSettings) {
  fs.writeFileSync(settingsPath, `${JSON.stringify(nextSettings, null, 2)}\n`);
}

function normalizeBaseUrl(value) {
  const url = String(value || '').trim().replace(/\/+$/, '');
  if (!url) return '';
  if (!/^https?:\/\//i.test(url)) return '';
  return url;
}

function randomAccessCode() {
  return crypto.randomBytes(3).toString('hex').toUpperCase();
}

function randomSecret() {
  return crypto.randomBytes(24).toString('hex');
}

function randomSlug() {
  const words = ['print', 'desk', 'shop', 'office', 'file', 'paper', 'fast', 'local'];
  const word = words[Math.floor(Math.random() * words.length)];
  return `${word}-${crypto.randomBytes(2).toString('hex')}`;
}

const settings = readSettings();
settings.registry = settings.registry || {};

const port = String(process.env.PORT || settings.port || 3456);
const registryEndpoint = normalizeBaseUrl(process.env.REGISTRY_ENDPOINT || settings.registry.endpoint || '');
const registryEnabled = Boolean(registryEndpoint && (process.env.REGISTRY_ENDPOINT || settings.registry.enabled));
const localTarget = `http://localhost:${port}`;
const isWindows = process.platform === 'win32';

let accessCode = String(process.env.ACCESS_CODE || settings.accessCode || '').trim();
let deviceSlug = String(process.env.DEVICE_SLUG || settings.registry.deviceSlug || '').trim();
let deviceName = String(process.env.DEVICE_NAME || settings.registry.deviceName || 'Fast Papaya').trim();
let adminSecret = String(process.env.DEVICE_ADMIN_SECRET || settings.registry.adminSecret || '').trim();

let tunnelProcess;
let serverProcess;
let tunnelUrl = '';
let serverStarted = false;
let usingExistingServer = false;

function ensurePublicSettings() {
  let changed = false;

  if (!accessCode) {
    accessCode = randomAccessCode();
    settings.accessCode = accessCode;
    changed = true;
  }

  if (registryEnabled) {
    settings.registry.enabled = true;
    settings.registry.endpoint = registryEndpoint;

    if (!deviceSlug) {
      deviceSlug = randomSlug();
      settings.registry.deviceSlug = deviceSlug;
      changed = true;
    }

    if (!deviceName) {
      deviceName = 'Fast Papaya';
      settings.registry.deviceName = deviceName;
      changed = true;
    }

    if (!adminSecret) {
      adminSecret = randomSecret();
      settings.registry.adminSecret = adminSecret;
      changed = true;
    }
  }

  if (changed) {
    writeSettings(settings);
  }
}

function stopAll() {
  try {
    if (fs.existsSync(runtimePublicPath)) fs.unlinkSync(runtimePublicPath);
  } catch (error) {}
  if (serverProcess && !serverProcess.killed) serverProcess.kill();
  if (tunnelProcess && !tunnelProcess.killed) tunnelProcess.kill();
}

async function checkExistingServer() {
  try {
    const response = await fetch(`${localTarget}/api/status`, { signal: AbortSignal.timeout(1500) });
    const data = await response.json();
    return Boolean(data && data.success);
  } catch (error) {
    return false;
  }
}

function writeRuntimePublicSettings(publicBaseUrl) {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(runtimePublicPath, `${JSON.stringify({
    publicBaseUrl,
    accessCode,
    controllerPid: process.pid,
    updatedAt: new Date().toISOString()
  }, null, 2)}\n`);
}

function printInstallHelp() {
  console.error('');
  console.error('没有找到 cloudflared，或 Cloudflare Tunnel 启动失败。');
  console.error('请先安装 cloudflared：');
  console.error('');
  console.error('macOS:');
  console.error('  brew install cloudflared');
  console.error('');
  console.error('Windows:');
  console.error('  1. 下载 cloudflared.exe');
  console.error('  2. 把它放到一个固定目录');
  console.error('  3. 将该目录加入 PATH');
  console.error('');
  console.error('官方下载：');
  console.error('  https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/');
}

async function registerDevice(currentTunnelUrl) {
  if (!registryEnabled) {
    return {
      publicBaseUrl: currentTunnelUrl,
      fixedEntryUrl: '',
      fixedUploadUrl: ''
    };
  }

  const response = await fetch(`${registryEndpoint}/api/devices/${encodeURIComponent(deviceSlug)}/register`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      adminSecret,
      accessCode,
      tunnelUrl: currentTunnelUrl,
      deviceName
    })
  });
  const data = await response.json().catch(() => ({}));

  if (!response.ok || data.success === false) {
    throw new Error(data.message || `固定入口注册失败（${response.status}）`);
  }

  const publicBaseUrl = `${registryEndpoint}/${encodeURIComponent(deviceSlug)}`;
  return {
    publicBaseUrl,
    fixedEntryUrl: publicBaseUrl,
    fixedUploadUrl: `${publicBaseUrl}/upload?code=${encodeURIComponent(accessCode)}`
  };
}

async function startServer(currentTunnelUrl) {
  if (serverStarted) return;
  serverStarted = true;

  let publicInfo;
  try {
    publicInfo = await registerDevice(currentTunnelUrl);
  } catch (error) {
    console.error('');
    console.error(error.message);
    console.error('已回退为临时 Cloudflare Tunnel 地址。');
    publicInfo = {
      publicBaseUrl: currentTunnelUrl,
      fixedEntryUrl: '',
      fixedUploadUrl: ''
    };
  }

  const publicBaseUrl = publicInfo.publicBaseUrl;
  writeRuntimePublicSettings(publicBaseUrl);

  console.log('');
  console.log('公网入口已创建');
  if (publicInfo.fixedEntryUrl) {
    console.log(`固定入口：${publicInfo.fixedEntryUrl}`);
    console.log(`固定上传页：${publicInfo.fixedUploadUrl}`);
    console.log(`当前隧道：${currentTunnelUrl}`);
    console.log(`设备入口码：${deviceSlug}`);
  } else {
    console.log(`公网管理页：${publicBaseUrl}`);
    console.log(`公网上传页：${publicBaseUrl}/upload?code=${encodeURIComponent(accessCode)}`);
  }
  console.log(`访问码：${accessCode}`);
  console.log('');

  if (usingExistingServer) {
    console.log(`检测到本地服务已经在 ${localTarget} 运行，已复用现有服务。`);
    console.log('请刷新电脑端管理页，二维码和上传链接会自动切换为公网地址。');
    console.log('按 Ctrl+C 可关闭公网入口。');
    console.log('');
    setTimeout(async () => {
      try {
        const response = await fetch(`${localTarget}/api/status`, { signal: AbortSignal.timeout(1500) });
        const data = await response.json();
        if (!String(data.uploadUrl || '').startsWith(publicBaseUrl)) {
          console.error('注意：当前运行的本地服务没有读取到新的公网配置。');
          console.error('请在旧的 npm start 窗口按 Ctrl+C 停止服务，然后重新运行 npm run public。');
        }
      } catch (error) {
        console.error('注意：无法确认本地服务是否已切换到公网配置，请刷新管理页检查上传链接。');
      }
    }, 1000);
    return;
  }

  serverProcess = spawn(process.execPath, ['server.js'], {
    cwd: rootDir,
    env: {
      ...process.env,
      PORT: port,
      PUBLIC_BASE_URL: publicBaseUrl,
      ACCESS_CODE: accessCode
    },
    stdio: 'inherit'
  });

  serverProcess.on('exit', (code) => {
    if (code !== 0 && code !== null) {
      console.error(`本地服务已退出，退出码：${code}`);
    }
    stopAll();
  });
}

function handleTunnelOutput(chunk) {
  const text = chunk.toString();
  process.stdout.write(text);

  const match = text.match(/https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/);
  if (match && !tunnelUrl) {
    tunnelUrl = match[0];
    startServer(tunnelUrl);
  }
}

async function main() {
  ensurePublicSettings();
  usingExistingServer = await checkExistingServer();

  if (usingExistingServer) {
    console.log(`检测到本地服务已运行：${localTarget}`);
  }

  console.log('正在启动 Cloudflare Quick Tunnel...');
  console.log(`本地目标：${localTarget}`);
  if (registryEnabled) {
    console.log(`固定入口服务：${registryEndpoint}`);
    console.log(`设备入口码：${deviceSlug}`);
  }
  console.log('');

  tunnelProcess = spawn('cloudflared', ['tunnel', '--url', localTarget], {
    cwd: rootDir,
    shell: isWindows
  });

  tunnelProcess.stdout.on('data', handleTunnelOutput);
  tunnelProcess.stderr.on('data', handleTunnelOutput);

  tunnelProcess.on('error', () => {
    printInstallHelp();
    stopAll();
    process.exit(1);
  });

  tunnelProcess.on('exit', (code) => {
    if (!serverStarted) {
      printInstallHelp();
      process.exit(code || 1);
    }
    stopAll();
  });

  setTimeout(() => {
    if (!tunnelUrl) {
      console.error('');
      console.error('45 秒内没有拿到 trycloudflare.com 地址。');
      console.error('请检查网络，或重新运行 npm run public。');
      stopAll();
      process.exit(1);
    }
  }, 45000);
}

main();

process.on('SIGINT', () => {
  console.log('');
  console.log('正在关闭公网入口和本地服务...');
  stopAll();
  process.exit(0);
});

process.on('SIGTERM', () => {
  stopAll();
  process.exit(0);
});
