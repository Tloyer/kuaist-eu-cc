const DEVICE_PREFIX = 'device:';
const DEFAULT_TTL_SECONDS = 6 * 60 * 60;

export default {
  async fetch(request, env) {
    try {
      return await handleRequest(request, env);
    } catch (error) {
      return json({ success: false, message: error.message || 'Gateway error' }, 500);
    }
  }
};

async function handleRequest(request, env) {
  const url = new URL(request.url);
  const parts = url.pathname.split('/').filter(Boolean);

  if (request.method === 'GET' && parts.length === 0) {
    return html(renderHomePage(url.origin));
  }

  if (request.method === 'POST' && parts[0] === 'api' && parts[1] === 'devices' && parts[3] === 'register') {
    return registerDevice(request, env, parts[2]);
  }

  const slug = parts[0];
  if (!slug || !isSafeSlug(slug)) {
    return html(renderNotFoundPage(), 404);
  }

  const device = await getDevice(env, slug);

  if (request.method === 'GET' && parts.length === 1) {
    const code = url.searchParams.get('code') || '';

    if (!code) {
      return html(renderAccessPage(slug, url.origin));
    }

    const allowed = await isAccessAllowed(device, code);
    if (!allowed.ok) {
      return html(renderAccessPage(slug, url.origin, allowed.message), 403);
    }

    return redirectToTunnel(device, '/upload', code);
  }

  if (parts.length >= 2) {
    const code = url.searchParams.get('code') || request.headers.get('x-upload-code') || '';
    const allowed = await isAccessAllowed(device, code);

    if (!allowed.ok) {
      return html(renderAccessPage(slug, url.origin, allowed.message), 403);
    }

    return redirectToTunnel(device, `/${parts.slice(1).join('/')}`, code);
  }

  return html(renderNotFoundPage(), 404);
}

async function registerDevice(request, env, slug) {
  if (!isSafeSlug(slug)) {
    return json({ success: false, message: '设备入口码格式不正确。' }, 400);
  }

  const body = await request.json().catch(() => ({}));
  const adminSecret = String(body.adminSecret || '').trim();
  const accessCode = String(body.accessCode || '').trim();
  const tunnelUrl = normalizeUrl(body.tunnelUrl);
  const deviceName = String(body.deviceName || '快收台').trim().slice(0, 80);

  if (!adminSecret || !accessCode || !tunnelUrl) {
    return json({ success: false, message: '注册参数缺失。' }, 400);
  }

  const key = deviceKey(slug);
  const existing = await getDevice(env, slug);

  if (existing) {
    const adminHash = await hashSecret(adminSecret, existing.adminSalt);
    if (adminHash !== existing.adminSecretHash) {
      return json({ success: false, message: '设备入口码已被占用，或管理密钥不正确。' }, 403);
    }
  }

  const adminSalt = existing?.adminSalt || randomId();
  const accessSalt = existing?.accessSalt || randomId();
  const device = {
    slug,
    deviceName,
    tunnelUrl,
    adminSalt,
    adminSecretHash: await hashSecret(adminSecret, adminSalt),
    accessSalt,
    accessCodeHash: await hashSecret(accessCode, accessSalt),
    updatedAt: new Date().toISOString()
  };

  await env.DEVICES.put(key, JSON.stringify(device), { expirationTtl: DEFAULT_TTL_SECONDS });

  return json({
    success: true,
    slug,
    deviceName,
    fixedEntryUrl: `${new URL(request.url).origin}/${slug}`,
    expiresInSeconds: DEFAULT_TTL_SECONDS
  });
}

async function getDevice(env, slug) {
  const raw = await env.DEVICES.get(deviceKey(slug));
  if (!raw) return null;

  try {
    return JSON.parse(raw);
  } catch (error) {
    return null;
  }
}

async function isAccessAllowed(device, code) {
  if (!device) {
    return { ok: false, message: '设备当前不在线，请联系接收方打开桌面端。' };
  }

  if (!code) {
    return { ok: false, message: '请输入访问码。' };
  }

  const accessHash = await hashSecret(code, device.accessSalt);
  if (accessHash !== device.accessCodeHash) {
    return { ok: false, message: '访问码不正确。' };
  }

  return { ok: true };
}

function redirectToTunnel(device, pathname, code) {
  if (!device || !device.tunnelUrl) {
    return html(renderAccessPage('', '', '设备当前不在线。'), 404);
  }

  const target = new URL(pathname, `${device.tunnelUrl}/`);
  if (code) target.searchParams.set('code', code);
  return Response.redirect(target.toString(), 302);
}

function renderHomePage(origin) {
  return page('快收台固定入口', `
    <h1>快收台</h1>
    <p>请输入你的设备入口码，例如 <code>adam-print</code>。</p>
    <form onsubmit="event.preventDefault(); const v = document.querySelector('#slug').value.trim(); if (v) location.href='/' + encodeURIComponent(v);">
      <input id="slug" placeholder="设备入口码" autocomplete="off" />
      <button>打开</button>
    </form>
    <p class="muted">入口格式：${escapeHtml(origin)}/设备入口码</p>
  `);
}

function renderAccessPage(slug, origin, error = '') {
  return page('输入访问码', `
    <h1>访问 ${escapeHtml(slug)}</h1>
    <p>请输入接收方提供的访问码。设备入口码只是门牌号，不代表上传权限。</p>
    ${error ? `<div class="error">${escapeHtml(error)}</div>` : ''}
    <form method="GET" action="/${escapeHtml(slug)}">
      <input name="code" placeholder="访问码" autocomplete="one-time-code" />
      <button>进入上传页</button>
    </form>
    <p class="muted">固定入口：${escapeHtml(origin)}/${escapeHtml(slug)}</p>
  `);
}

function renderNotFoundPage() {
  return page('页面不存在', '<h1>页面不存在</h1><p>请检查设备入口码是否正确。</p>');
}

function page(title, body) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <style>
    body{margin:0;min-height:100vh;display:grid;place-items:center;background:#080d1b;color:#f4f7fb;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif}
    main{width:min(520px,calc(100% - 32px));padding:28px;border:1px solid rgba(119,167,255,.22);border-radius:18px;background:#121a2d;box-shadow:0 28px 80px rgba(0,0,0,.35)}
    h1{margin:0 0 12px;font-size:30px}
    p{color:#b8c3d8;line-height:1.7}
    form{display:grid;gap:12px;margin-top:18px}
    input{height:48px;padding:0 14px;border:1px solid rgba(119,167,255,.35);border-radius:12px;background:#1b253b;color:#fff;font:inherit}
    button{height:48px;border:0;border-radius:12px;background:linear-gradient(135deg,#77a7ff,#68e1fd);font-weight:900;color:#071022;cursor:pointer}
    code{color:#9bdcff}
    .muted{font-size:13px;color:#8796b3}
    .error{padding:10px 12px;border-radius:12px;color:#ffdad7;background:rgba(255,95,87,.18)}
  </style>
</head>
<body><main>${body}</main></body>
</html>`;
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*'
    }
  });
}

function html(body, status = 200) {
  return new Response(body, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8'
    }
  });
}

function normalizeUrl(value) {
  try {
    const url = new URL(String(value || '').trim());
    if (url.protocol !== 'https:') return '';
    return url.toString().replace(/\/+$/, '');
  } catch (error) {
    return '';
  }
}

function isSafeSlug(slug) {
  return /^[a-z0-9][a-z0-9-]{2,48}$/i.test(String(slug || ''));
}

function deviceKey(slug) {
  return `${DEVICE_PREFIX}${slug.toLowerCase()}`;
}

function randomId() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function hashSecret(secret, salt) {
  const data = new TextEncoder().encode(`${salt}:${secret}`);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}
