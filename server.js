const express = require('express');
const multer = require('multer');
const cors = require('cors');
const QRCode = require('qrcode');
const crypto = require('crypto');
const { spawn } = require('child_process');
const os = require('os');
const fs = require('fs');
const path = require('path');

const app = express();
const ROOT_DIR = process.env.LOCAL_RECEIVER_HOME
  ? path.resolve(process.env.LOCAL_RECEIVER_HOME)
  : __dirname;
const SETTINGS_PATH = path.join(ROOT_DIR, 'config', 'settings.json');
const dataDir = path.join(ROOT_DIR, 'data');
const messagesPath = path.join(dataDir, 'messages.json');
const runtimePublicPath = path.join(dataDir, 'runtime-public.json');

function readSettings() {
  const defaults = {
    port: 3456,
    uploadDir: 'uploads',
    maxFileSizeMB: 100,
    allowAllFileTypes: true,
    publicBaseUrl: '',
    accessCode: '123456',
    registry: {
      enabled: true,
      endpoint: '',
      deviceSlug: 'admin',
      deviceName: 'admin',
      adminSecret: ''
    },
    allowedExtensions: [
      '.jpg',
      '.jpeg',
      '.png',
      '.gif',
      '.webp',
      '.md',
      '.markdown',
      '.pdf',
      '.doc',
      '.docx',
      '.xls',
      '.xlsx',
      '.ppt',
      '.pptx',
      '.txt',
      '.zip',
      '.rar',
      '.7z'
    ]
  };

  try {
    const raw = fs.readFileSync(SETTINGS_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      ...defaults,
      ...parsed,
      allowedExtensions: Array.isArray(parsed.allowedExtensions)
        ? parsed.allowedExtensions.map((ext) => String(ext).toLowerCase())
        : defaults.allowedExtensions
    };
  } catch (error) {
    console.warn('未能读取 config/settings.json，已使用默认配置。');
    return defaults;
  }
}

const settings = readSettings();
const port = Number(process.env.PORT || settings.port) || 3456;
let uploadDir = resolveUploadDir(settings.uploadDir || 'uploads');
const publicDir = process.env.LOCAL_RECEIVER_PUBLIC_DIR
  ? path.resolve(process.env.LOCAL_RECEIVER_PUBLIC_DIR)
  : path.join(ROOT_DIR, 'public');
const maxFileSizeBytes = Math.max(1, Number(settings.maxFileSizeMB) || 100) * 1024 * 1024;
const allowAllFileTypes = settings.allowAllFileTypes !== false;
const allowedExtensions = new Set(
  settings.allowedExtensions.map((ext) => ext.toLowerCase())
);
settings.registry = {
  enabled: true,
  endpoint: '',
  deviceSlug: 'admin',
  deviceName: 'admin',
  adminSecret: '',
  ...(settings.registry || {})
};

fs.mkdirSync(uploadDir, { recursive: true });
fs.mkdirSync(dataDir, { recursive: true });
if (!fs.existsSync(messagesPath)) {
  fs.writeFileSync(messagesPath, '[]\n');
}
ensurePublicIdentity();

let messageWriteQueue = Promise.resolve();
let publicTunnelProcess = null;
let publicTunnelUrl = '';
let publicStartPromise = null;
let publicTunnelWarning = '';

function normalizeBaseUrl(value) {
  const url = String(value || '').trim().replace(/\/+$/, '');
  if (!url) return '';
  if (!/^https?:\/\//i.test(url)) {
    console.warn('publicBaseUrl 必须以 http:// 或 https:// 开头，当前配置已忽略。');
    return '';
  }
  return url;
}

function resolveUploadDir(value) {
  const raw = String(value || 'uploads').trim();
  if (!raw) return path.resolve(ROOT_DIR, 'uploads');
  return path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(ROOT_DIR, raw);
}

function resolveUploadedFile(name) {
  const safeName = path.basename(String(name || ''));
  if (!safeName || safeName !== String(name || '')) {
    return null;
  }

  const filePath = path.resolve(uploadDir, safeName);
  const uploadRoot = path.resolve(uploadDir);
  if (filePath !== uploadRoot && filePath.startsWith(`${uploadRoot}${path.sep}`)) {
    return filePath;
  }

  return null;
}

function canPreviewUploadedFile(name) {
  return new Set([
    '.jpg',
    '.jpeg',
    '.png',
    '.gif',
    '.webp',
    '.svg',
    '.pdf',
    '.txt',
    '.md',
    '.markdown',
    '.csv',
    '.json',
    '.xml',
    '.html',
    '.htm',
    '.url'
  ]).has(path.extname(String(name || '')).toLowerCase());
}

function settingsUploadDirValue(dirPath) {
  const relative = path.relative(ROOT_DIR, dirPath);
  if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) {
    return relative || '.';
  }
  return dirPath;
}

function writeSettings(nextSettings) {
  fs.mkdirSync(path.dirname(SETTINGS_PATH), { recursive: true });
  fs.writeFileSync(SETTINGS_PATH, `${JSON.stringify(nextSettings, null, 2)}\n`);
}

function randomAccessCode() {
  return crypto.randomBytes(3).toString('hex').toUpperCase();
}

function randomSecret() {
  return crypto.randomBytes(24).toString('hex');
}

function sanitizeDeviceSlug(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 48);
}

function sanitizeAccessCode(value) {
  return String(value || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '')
    .slice(0, 24);
}

function ensurePublicIdentity() {
  settings.registry = settings.registry || {};
  let changed = false;

  if (!settings.accessCode) {
    settings.accessCode = randomAccessCode();
    changed = true;
  }

  if (!settings.registry.deviceSlug) {
    settings.registry.deviceSlug = sanitizeDeviceSlug(os.hostname()) || `device-${crypto.randomBytes(2).toString('hex')}`;
    changed = true;
  } else {
    const safeSlug = sanitizeDeviceSlug(settings.registry.deviceSlug);
    if (safeSlug !== settings.registry.deviceSlug) {
      settings.registry.deviceSlug = safeSlug;
      changed = true;
    }
  }

  if (!settings.registry.deviceName) {
    settings.registry.deviceName = settings.registry.deviceSlug || '快收台';
    changed = true;
  }

  if (!settings.registry.adminSecret) {
    settings.registry.adminSecret = randomSecret();
    changed = true;
  }

  if (changed) {
    writeSettings(settings);
  }
}

function writeRuntimePublicSettings(publicBaseUrl) {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(runtimePublicPath, `${JSON.stringify({
    publicBaseUrl,
    accessCode: getAccessCode(),
    controllerPid: process.pid,
    updatedAt: new Date().toISOString()
  }, null, 2)}\n`);
}

function clearRuntimePublicSettings() {
  try {
    if (fs.existsSync(runtimePublicPath)) fs.unlinkSync(runtimePublicPath);
  } catch (error) {}
}

function writeRuntimePublicWarning(message) {
  publicTunnelWarning = String(message || '').trim();
}

function getCloudflaredPath() {
  const configured = String(process.env.CLOUDFLARED_PATH || '').trim();
  if (configured && fs.existsSync(configured)) return configured;
  return process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
}

function getPublicControlStatus() {
  const runtime = readRuntimePublicSettings();
  const registryEndpoint = normalizeBaseUrl(settings.registry && settings.registry.endpoint);
  const deviceSlug = sanitizeDeviceSlug(settings.registry && settings.registry.deviceSlug);
  const fixedEntryUrl = registryEndpoint && deviceSlug
    ? `${registryEndpoint}/${encodeURIComponent(deviceSlug)}`
    : '';
  const publicBaseUrl = runtime.publicBaseUrl || '';
  const fixedEntryActive = Boolean(fixedEntryUrl && publicBaseUrl === fixedEntryUrl);

  return {
    running: Boolean(publicTunnelProcess && !publicTunnelProcess.killed && publicBaseUrl),
    tunnelUrl: publicTunnelUrl,
    publicBaseUrl,
    uploadUrl: publicBaseUrl
      ? `${publicBaseUrl}/upload?code=${encodeURIComponent(getAccessCode())}`
      : '',
    fixedEntryEnabled: Boolean(settings.registry && settings.registry.enabled && registryEndpoint),
    fixedEntryActive,
    fixedEntryUrl,
    warning: publicTunnelWarning,
    deviceSlug,
    deviceName: String(settings.registry && settings.registry.deviceName || ''),
    accessCode: getAccessCode(),
    registryEndpoint,
    cloudflaredBundled: Boolean(process.env.CLOUDFLARED_PATH && fs.existsSync(process.env.CLOUDFLARED_PATH))
  };
}

async function ensureWritableDirectory(dirPath) {
  await fs.promises.mkdir(dirPath, { recursive: true });
  const probePath = path.join(dirPath, `.write-test-${Date.now()}`);
  await fs.promises.writeFile(probePath, 'ok');
  await fs.promises.unlink(probePath);
}

function readRuntimePublicSettings() {
  try {
    const stat = fs.statSync(runtimePublicPath);
    const ageMs = Date.now() - stat.mtimeMs;
    if (ageMs > 12 * 60 * 60 * 1000) return {};

    const parsed = JSON.parse(fs.readFileSync(runtimePublicPath, 'utf8'));
    if (!parsed.controllerPid || !isProcessAlive(Number(parsed.controllerPid))) {
      return {};
    }
    return {
      publicBaseUrl: normalizeBaseUrl(parsed.publicBaseUrl || ''),
      accessCode: String(parsed.accessCode || '').trim()
    };
  } catch (error) {
    return {};
  }
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return false;
  }
}

function getPublicBaseUrl() {
  const runtime = readRuntimePublicSettings();
  return normalizeBaseUrl(process.env.PUBLIC_BASE_URL || runtime.publicBaseUrl || settings.publicBaseUrl || '');
}

function getAccessCode() {
  const runtime = readRuntimePublicSettings();
  return String(process.env.ACCESS_CODE || settings.accessCode || runtime.accessCode || '').trim();
}

function getLanIp() {
  const interfaces = os.networkInterfaces();
  const candidates = [];

  Object.values(interfaces).forEach((items) => {
    (items || []).forEach((item) => {
      if (item.family === 'IPv4' && !item.internal && item.address !== '127.0.0.1') {
        candidates.push(item.address);
      }
    });
  });

  const privateIp = candidates.find((ip) => {
    if (ip.startsWith('192.168.')) return true;
    if (ip.startsWith('10.')) return true;
    const match = ip.match(/^172\.(\d{1,2})\./);
    if (!match) return false;
    const second = Number(match[1]);
    return second >= 16 && second <= 31;
  });

  return privateIp || candidates[0] || 'localhost';
}

function getBaseUrl() {
  const publicBaseUrl = getPublicBaseUrl();
  if (publicBaseUrl) return publicBaseUrl;
  return `http://${getLanIp()}:${port}`;
}

function getLocalBaseUrl() {
  return `http://${getLanIp()}:${port}`;
}

function getUploadUrl() {
  const uploadUrl = new URL(`${getBaseUrl()}/`);
  uploadUrl.pathname = `${uploadUrl.pathname.replace(/\/$/, '')}/upload`;
  const accessCode = getAccessCode();
  if (accessCode) {
    uploadUrl.searchParams.set('code', accessCode);
  }
  return uploadUrl.toString();
}

function formatTimestamp(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0');
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate())
  ].join('') + '_' + [
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds())
  ].join('');
}

function safeFileName(originalName) {
  const parsed = path.parse(decodeUploadFileName(originalName) || 'file');
  const ext = parsed.ext.toLowerCase();
  const base = parsed.name
    .normalize('NFKC')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/\.+/g, '.')
    .replace(/^_+|_+$/g, '')
    .slice(0, 120);

  const safeBase = base || 'file';
  return `${safeBase}${ext}`;
}

function decodeUploadFileName(value) {
  const name = String(value || 'file');

  try {
    const decoded = Buffer.from(name, 'latin1').toString('utf8');
    if (decoded && decoded !== name && !decoded.includes('\uFFFD')) {
      return decoded.normalize('NFKC');
    }
  } catch (error) {}

  return name.normalize('NFKC');
}

function ensureInsideUploadDir(filePath) {
  const relative = path.relative(uploadDir, filePath);
  return relative && !relative.startsWith('..') && !path.isAbsolute(relative);
}

function uniqueSavedName(originalName) {
  const safeName = safeFileName(originalName);
  const timestamp = formatTimestamp();
  const parsed = path.parse(safeName);
  let candidate = `${timestamp}_${parsed.name}${parsed.ext}`;
  let target = path.join(uploadDir, candidate);
  let counter = 1;

  while (fs.existsSync(target)) {
    candidate = `${timestamp}_${parsed.name}_${counter}${parsed.ext}`;
    target = path.join(uploadDir, candidate);
    counter += 1;
  }

  if (!ensureInsideUploadDir(target)) {
    throw new Error('文件名不安全，已拒绝保存。');
  }

  return candidate;
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

function safeText(value, maxLength) {
  return String(value || '')
    .replace(/\x00/g, '')
    .trim()
    .slice(0, maxLength);
}

async function readMessages() {
  try {
    const raw = await fs.promises.readFile(messagesPath, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    return [];
  }
}

async function writeMessages(messages) {
  const recent = messages.slice(-500);
  await fs.promises.writeFile(messagesPath, `${JSON.stringify(recent, null, 2)}\n`);
  return recent;
}

function appendMessage(message) {
  messageWriteQueue = messageWriteQueue.then(async () => {
    const messages = await readMessages();
    messages.push(message);
    await writeMessages(messages);
  });
  return messageWriteQueue;
}

function cleanupUploadedFiles(files = []) {
  files.forEach((file) => {
    if (!file || !file.path) return;
    const filePath = path.resolve(file.path);
    if (!ensureInsideUploadDir(filePath)) return;
    fs.promises.unlink(filePath).catch(() => {});
  });
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, uploadDir);
  },
  filename: (req, file, cb) => {
    try {
      file.decodedOriginalName = decodeUploadFileName(file.originalname);
      cb(null, uniqueSavedName(file.decodedOriginalName));
    } catch (error) {
      cb(error);
    }
  }
});

const upload = multer({
  storage,
  limits: {
    fileSize: maxFileSizeBytes,
    files: 50
  },
  fileFilter: (req, file, cb) => {
    if (allowAllFileTypes) {
      cb(null, true);
      return;
    }

    const ext = path.extname(decodeUploadFileName(file.originalname) || '').toLowerCase();
    if (!allowedExtensions.has(ext)) {
      cb(new Error(`不支持的文件类型：${ext || '未知扩展名'}`));
      return;
    }
    cb(null, true);
  }
});

function isUploadAuthorized(req) {
  const accessCode = getAccessCode();
  if (!accessCode) return true;
  const queryCode = String(req.query.code || '').trim();
  const headerCode = String(req.get('x-upload-code') || '').trim();
  return queryCode === accessCode || headerCode === accessCode;
}

function isLocalOrPrivateHost(req) {
  const host = String(req.hostname || '').toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1') return true;
  if (host.startsWith('192.168.')) return true;
  if (host.startsWith('10.')) return true;
  const match = host.match(/^172\.(\d{1,2})\./);
  if (!match) return false;
  const second = Number(match[1]);
  return second >= 16 && second <= 31;
}

function canReadPrivateData(req) {
  return isLocalOrPrivateHost(req) || isUploadAuthorized(req);
}

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function fetchWithRetry(url, options, retries = 3) {
  let lastError;

  for (let attempt = 1; attempt <= retries; attempt += 1) {
    try {
      return await fetch(url, options);
    } catch (error) {
      lastError = error;
      if (attempt < retries) {
        await sleep(800 * attempt);
      }
    }
  }

  const cause = lastError && lastError.cause
    ? lastError.cause.code || lastError.cause.message
    : '';
  const message = cause ? `${lastError.message}（${cause}）` : lastError.message;
  throw new Error(message);
}

async function registerPublicDevice(tunnelUrl) {
  const registry = settings.registry || {};
  const registryEndpoint = normalizeBaseUrl(registry.endpoint || '');
  const registryEnabled = Boolean(registry.enabled && registryEndpoint);

  if (!registryEnabled) {
    return {
      publicBaseUrl: tunnelUrl,
      fixedEntryUrl: '',
      fixedUploadUrl: ''
    };
  }

  const deviceSlug = sanitizeDeviceSlug(registry.deviceSlug);
  if (!deviceSlug) {
    throw new Error('请先设置设备码。');
  }

  if (!registry.adminSecret) {
    registry.adminSecret = randomSecret();
    writeSettings(settings);
  }

  const response = await fetchWithRetry(`${registryEndpoint}/api/devices/${encodeURIComponent(deviceSlug)}/register`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      adminSecret: registry.adminSecret,
      accessCode: getAccessCode(),
      tunnelUrl,
      deviceName: registry.deviceName || deviceSlug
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
    fixedUploadUrl: `${publicBaseUrl}/upload?code=${encodeURIComponent(getAccessCode())}`
  };
}

function stopPublicTunnel() {
  publicStartPromise = null;
  publicTunnelUrl = '';
  publicTunnelWarning = '';
  clearRuntimePublicSettings();

  if (publicTunnelProcess && !publicTunnelProcess.killed) {
    publicTunnelProcess.kill();
  }
  publicTunnelProcess = null;
}

function startPublicTunnel() {
  if (publicStartPromise) {
    return publicStartPromise;
  }

  const existingStatus = getPublicControlStatus();
  if (existingStatus.running) {
    return Promise.resolve(existingStatus);
  }

  publicStartPromise = new Promise((resolve, reject) => {
    const cloudflaredPath = getCloudflaredPath();
    const localTarget = `http://localhost:${port}`;
    let settled = false;
    let outputBuffer = '';

    const fail = (error) => {
      if (settled) return;
      settled = true;
      stopPublicTunnel();
      reject(error);
    };

    const finish = async (tunnelUrl) => {
      if (settled) return;
      settled = true;

      try {
        publicTunnelUrl = tunnelUrl;
        const publicInfo = await registerPublicDevice(tunnelUrl);
        writeRuntimePublicWarning('');
        writeRuntimePublicSettings(publicInfo.publicBaseUrl);
        resolve({
          ...getPublicControlStatus(),
          tunnelUrl,
          publicBaseUrl: publicInfo.publicBaseUrl,
          fixedEntryUrl: publicInfo.fixedEntryUrl,
          uploadUrl: publicInfo.fixedUploadUrl || `${publicInfo.publicBaseUrl}/upload?code=${encodeURIComponent(getAccessCode())}`
        });
      } catch (error) {
        writeRuntimePublicWarning(`固定入口注册失败，已回退为临时链接：${error.message}`);
        writeRuntimePublicSettings(tunnelUrl);
        resolve({
          ...getPublicControlStatus(),
          tunnelUrl,
          publicBaseUrl: tunnelUrl,
          warning: publicTunnelWarning
        });
      }
    };

    try {
      publicTunnelProcess = spawn(cloudflaredPath, ['tunnel', '--url', localTarget], {
        cwd: ROOT_DIR,
        shell: process.platform === 'win32'
      });
    } catch (error) {
      fail(new Error(`无法启动 cloudflared：${error.message}`));
      return;
    }

    const handleOutput = (chunk) => {
      const text = chunk.toString();
      outputBuffer = `${outputBuffer}${text}`.slice(-4000);
      const match = text.match(/https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/);
      if (match) {
        finish(match[0]);
      }
    };

    publicTunnelProcess.stdout.on('data', handleOutput);
    publicTunnelProcess.stderr.on('data', handleOutput);
    publicTunnelProcess.on('error', (error) => {
      fail(new Error(`无法启动 cloudflared：${error.message}`));
    });
    publicTunnelProcess.on('exit', (code) => {
      if (!settled) {
        fail(new Error(`cloudflared 已退出，退出码：${code || 0}。${outputBuffer.trim()}`));
        return;
      }
      stopPublicTunnel();
    });

    setTimeout(() => {
      if (!settled) {
        fail(new Error('45 秒内没有拿到公网地址，请检查网络后重试。'));
      }
    }, 45000);
  }).finally(() => {
    publicStartPromise = null;
  });

  return publicStartPromise;
}

app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: false }));
app.use(express.static(publicDir));

app.get('/upload', (req, res) => {
  res.sendFile(path.join(publicDir, 'upload.html'));
});

app.get('/api/status', (req, res) => {
  const baseUrl = getBaseUrl();
  const accessCode = getAccessCode();
  const canReadPrivate = canReadPrivateData(req);
  const publicControl = getPublicControlStatus();

  res.json({
    success: true,
    status: 'running',
    lanIp: getLanIp(),
    port,
    adminUrl: canReadPrivate ? baseUrl : '',
    localAdminUrl: canReadPrivate ? getLocalBaseUrl() : '',
    localUploadUrl: canReadPrivate ? `${getLocalBaseUrl()}/upload` : '',
    uploadUrl: canReadPrivate ? getUploadUrl() : `${baseUrl}/upload`,
    uploadDir: canReadPrivate ? uploadDir : '',
    maxFileSizeMB: settings.maxFileSizeMB,
    allowAllFileTypes,
    uploadAccessRequired: Boolean(accessCode),
    runtimePublicConfig: Boolean(readRuntimePublicSettings().publicBaseUrl),
    publicControl: canReadPrivate
      ? publicControl
      : {
          running: publicControl.running,
          publicBaseUrl: publicControl.publicBaseUrl,
          fixedEntryEnabled: publicControl.fixedEntryEnabled,
          fixedEntryUrl: publicControl.fixedEntryUrl,
          deviceSlug: publicControl.deviceSlug
        },
    allowedExtensions: allowAllFileTypes ? [] : Array.from(allowedExtensions)
  });
});

app.get('/api/public/status', (req, res) => {
  res.json({
    success: true,
    publicControl: getPublicControlStatus()
  });
});

app.post('/api/public/register', async (req, res, next) => {
  if (!isLocalOrPrivateHost(req)) {
    res.status(403).json({
      success: false,
      message: '只能在本机或局域网管理页重新注册固定入口。'
    });
    return;
  }

  try {
    const runtime = readRuntimePublicSettings();
    const tunnelUrl = publicTunnelUrl || runtime.publicBaseUrl || '';
    if (!tunnelUrl || !tunnelUrl.includes('trycloudflare.com')) {
      res.status(400).json({
        success: false,
        message: '当前没有可注册的 Cloudflare 临时隧道，请先启动公网入口。'
      });
      return;
    }

    const publicInfo = await registerPublicDevice(tunnelUrl);
    writeRuntimePublicWarning('');
    writeRuntimePublicSettings(publicInfo.publicBaseUrl);
    res.json({
      success: true,
      publicControl: getPublicControlStatus()
    });
  } catch (error) {
    writeRuntimePublicWarning(`固定入口注册失败：${error.message}`);
    next(error);
  }
});

app.post('/api/settings/public', async (req, res, next) => {
  if (!isLocalOrPrivateHost(req)) {
    res.status(403).json({
      success: false,
      message: '只能在本机或局域网管理页修改公网配置。'
    });
    return;
  }

  const nextAccessCode = sanitizeAccessCode(req.body.accessCode);
  const nextDeviceSlug = sanitizeDeviceSlug(req.body.deviceSlug);
  const nextDeviceName = safeText(req.body.deviceName, 80) || nextDeviceSlug;
  const nextRegistryEndpoint = normalizeBaseUrl(req.body.registryEndpoint || '');

  if (!nextAccessCode || nextAccessCode.length < 4) {
    res.status(400).json({
      success: false,
      message: '接收码至少需要 4 位，可使用数字和大写字母。'
    });
    return;
  }

  if (!nextDeviceSlug || nextDeviceSlug.length < 3) {
    res.status(400).json({
      success: false,
      message: '设备码至少需要 3 位，只能使用英文、数字和短横线。'
    });
    return;
  }

  settings.accessCode = nextAccessCode;
  settings.registry = settings.registry || {};
  settings.registry.deviceSlug = nextDeviceSlug;
  settings.registry.deviceName = nextDeviceName;
  settings.registry.endpoint = nextRegistryEndpoint;
  settings.registry.enabled = Boolean(nextRegistryEndpoint);
  if (!settings.registry.adminSecret) {
    settings.registry.adminSecret = randomSecret();
  }
  writeSettings(settings);

  try {
    if (publicTunnelUrl) {
      const publicInfo = await registerPublicDevice(publicTunnelUrl);
      writeRuntimePublicWarning('');
      writeRuntimePublicSettings(publicInfo.publicBaseUrl);
    } else {
      clearRuntimePublicSettings();
    }

    res.json({
      success: true,
      publicControl: getPublicControlStatus()
    });
  } catch (error) {
    writeRuntimePublicWarning(`入口配置已保存，但固定入口同步失败：${error.message}`);
    res.json({
      success: true,
      publicControl: getPublicControlStatus()
    });
  }
});

app.post('/api/public/start', async (req, res, next) => {
  if (!isLocalOrPrivateHost(req)) {
    res.status(403).json({
      success: false,
      message: '只能在本机或局域网管理页启动公网入口。'
    });
    return;
  }

  try {
    if (req.body && (req.body.accessCode || req.body.deviceSlug || req.body.deviceName)) {
      const nextAccessCode = sanitizeAccessCode(req.body.accessCode || settings.accessCode);
      const nextDeviceSlug = sanitizeDeviceSlug(req.body.deviceSlug || settings.registry.deviceSlug);
      const nextDeviceName = safeText(req.body.deviceName || settings.registry.deviceName, 80) || nextDeviceSlug;
      const nextRegistryEndpoint = normalizeBaseUrl(req.body.registryEndpoint || settings.registry.endpoint || '');

      if (!nextAccessCode || nextAccessCode.length < 4) {
        throw new Error('接收码至少需要 4 位，可使用数字和大写字母。');
      }
      if (!nextDeviceSlug || nextDeviceSlug.length < 3) {
        throw new Error('设备码至少需要 3 位，只能使用英文、数字和短横线。');
      }

      settings.accessCode = nextAccessCode;
      settings.registry.deviceSlug = nextDeviceSlug;
      settings.registry.deviceName = nextDeviceName;
      settings.registry.endpoint = nextRegistryEndpoint;
      settings.registry.enabled = Boolean(nextRegistryEndpoint);
      if (!settings.registry.adminSecret) {
        settings.registry.adminSecret = randomSecret();
      }
      writeSettings(settings);
    }

    const publicControl = await startPublicTunnel();
    res.json({
      success: true,
      publicControl
    });
  } catch (error) {
    next(error);
  }
});

app.post('/api/public/stop', (req, res) => {
  if (!isLocalOrPrivateHost(req)) {
    res.status(403).json({
      success: false,
      message: '只能在本机或局域网管理页关闭公网入口。'
    });
    return;
  }

  stopPublicTunnel();
  res.json({
    success: true,
    publicControl: getPublicControlStatus()
  });
});

app.get('/api/qrcode', async (req, res, next) => {
  if (!canReadPrivateData(req)) {
    res.status(403).json({
      success: false,
      message: '读取二维码需要接收码。'
    });
    return;
  }

  try {
    const uploadUrl = getUploadUrl();
    const dataUrl = await QRCode.toDataURL(uploadUrl, {
      width: 300,
      margin: 2,
      color: {
        dark: '#1268d6',
        light: '#ffffff'
      }
    });

    res.json({
      success: true,
      url: uploadUrl,
      qrcode: dataUrl
    });
  } catch (error) {
    next(error);
  }
});

app.post('/api/settings/upload-dir', async (req, res, next) => {
  if (!isLocalOrPrivateHost(req)) {
    res.status(403).json({
      success: false,
      message: '只能在本机或局域网管理页修改保存目录。'
    });
    return;
  }

  try {
    const nextDir = resolveUploadDir(req.body.uploadDir);
    await ensureWritableDirectory(nextDir);

    uploadDir = nextDir;
    settings.uploadDir = settingsUploadDirValue(nextDir);
    writeSettings(settings);

    res.json({
      success: true,
      uploadDir
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: `保存目录不可用：${error.message}`
    });
  }
});

app.get('/api/files', async (req, res, next) => {
  if (!canReadPrivateData(req)) {
    res.status(403).json({
      success: false,
      message: '读取上传记录需要接收码。'
    });
    return;
  }

  try {
    const entries = await fs.promises.readdir(uploadDir, { withFileTypes: true });
    const files = await Promise.all(
      entries
        .filter((entry) => entry.isFile() && !entry.name.startsWith('.'))
        .map(async (entry) => {
          const filePath = path.join(uploadDir, entry.name);
          const stat = await fs.promises.stat(filePath);
          return {
            name: entry.name,
            size: stat.size,
            sizeText: formatSize(stat.size),
            uploadedAt: stat.mtime.toISOString(),
            uploadedAtText: stat.mtime.toLocaleString('zh-CN', { hour12: false })
          };
        })
    );

    files.sort((a, b) => new Date(b.uploadedAt) - new Date(a.uploadedAt));
    res.json({
      success: true,
      files: files.slice(0, 100)
    });
  } catch (error) {
    next(error);
  }
});

app.get('/api/files/:name/preview', async (req, res, next) => {
  if (!canReadPrivateData(req)) {
    res.status(403).send('预览文件需要接收码。');
    return;
  }

  try {
    const filePath = resolveUploadedFile(req.params.name);
    if (!filePath) {
      res.status(400).send('文件名不合法。');
      return;
    }

    if (!canPreviewUploadedFile(req.params.name)) {
      res.status(415).send('该文件类型暂不支持预览，请到保存目录中打开。');
      return;
    }

    await fs.promises.access(filePath, fs.constants.R_OK);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(path.basename(filePath))}`);
    res.sendFile(filePath);
  } catch (error) {
    if (error.code === 'ENOENT') {
      res.status(404).send('文件不存在或已被删除。');
      return;
    }
    next(error);
  }
});

app.delete('/api/files/:name', async (req, res, next) => {
  if (!canReadPrivateData(req)) {
    res.status(403).json({
      success: false,
      message: '删除文件需要接收码。'
    });
    return;
  }

  try {
    const filePath = resolveUploadedFile(req.params.name);
    if (!filePath) {
      res.status(400).json({
        success: false,
        message: '文件名不合法。'
      });
      return;
    }

    await fs.promises.unlink(filePath);
    res.json({
      success: true
    });
  } catch (error) {
    if (error.code === 'ENOENT') {
      res.status(404).json({
        success: false,
        message: '文件不存在或已被删除。'
      });
      return;
    }
    next(error);
  }
});

app.get('/api/messages', async (req, res, next) => {
  if (!canReadPrivateData(req)) {
    res.status(403).json({
      success: false,
      message: '读取消息需要访问码。'
    });
    return;
  }

  try {
    const messages = await readMessages();
    const recent = messages.slice(-100).map((message) => ({
      ...message,
      createdAtText: new Date(message.createdAt).toLocaleString('zh-CN', { hour12: false })
    }));

    res.json({
      success: true,
      messages: recent
    });
  } catch (error) {
    next(error);
  }
});

app.post('/api/messages', async (req, res, next) => {
  if (!isUploadAuthorized(req)) {
    res.status(403).json({
      success: false,
      message: '消息链接缺少正确的访问码，请重新扫描电脑端二维码。'
    });
    return;
  }

  try {
    const text = safeText(req.body.text, 2000);
    const senderName = safeText(req.body.senderName, 40) || '未命名设备';
    const senderId = safeText(req.body.senderId, 80) || 'unknown';

    if (!text) {
      res.status(400).json({
        success: false,
        message: '请输入要发送的文本消息。'
      });
      return;
    }

    const message = {
      id: `${Date.now()}_${Math.random().toString(16).slice(2, 10)}`,
      senderName,
      senderId,
      text,
      createdAt: new Date().toISOString()
    };

    await appendMessage(message);

    res.json({
      success: true,
      message: {
        ...message,
        createdAtText: new Date(message.createdAt).toLocaleString('zh-CN', { hour12: false })
      }
    });
  } catch (error) {
    next(error);
  }
});

app.post('/api/upload', (req, res, next) => {
  if (!isUploadAuthorized(req)) {
    res.status(403).json({
      success: false,
      message: '上传链接缺少正确的访问码，请重新扫描电脑端二维码。'
    });
    return;
  }

  upload.array('files', 50)(req, res, (error) => {
    if (error) {
      cleanupUploadedFiles(req.files);
      next(error);
      return;
    }

    if (!req.files || req.files.length === 0) {
      res.status(400).json({
        success: false,
        message: '请选择要上传的文件。'
      });
      return;
    }

    res.json({
      success: true,
      files: req.files.map((file) => ({
        originalName: file.decodedOriginalName || decodeUploadFileName(file.originalname),
        savedName: file.filename,
        size: file.size,
        path: file.path
      }))
    });
  });
});

app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: '接口或页面不存在。'
  });
});

app.use((error, req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }

  let message = error.message || '服务器处理失败。';
  let statusCode = 400;

  if (error instanceof multer.MulterError) {
    if (error.code === 'LIMIT_FILE_SIZE') {
      message = `单个文件不能超过 ${settings.maxFileSizeMB}MB。`;
    } else if (error.code === 'LIMIT_FILE_COUNT') {
      message = '一次最多上传 50 个文件。';
    } else {
      message = `上传失败：${error.message}`;
    }
  } else if (!message.includes('不支持的文件类型')) {
    statusCode = 500;
    console.error(error);
  }

  res.status(statusCode).json({
    success: false,
    message
  });
});

app.listen(port, '0.0.0.0', () => {
  const baseUrl = getBaseUrl();
  const publicBaseUrl = getPublicBaseUrl();
  const accessCode = getAccessCode();
  console.log('快收台已启动');
  console.log(`本机局域网 IP：${getLanIp()}`);
  console.log(`管理页：${baseUrl}`);
  console.log(`上传页：${getUploadUrl()}`);
  console.log(`本机访问：http://localhost:${port}`);
  console.log(`保存目录：${uploadDir}`);
  console.log(`文件类型限制：${allowAllFileTypes ? '允许任意文件类型' : '仅允许配置白名单'}`);
  if (publicBaseUrl) {
    console.log(`公网/穿透地址：${publicBaseUrl}`);
  }
  if (accessCode) {
    console.log('上传访问码：已启用');
  }
});
