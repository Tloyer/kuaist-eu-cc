# 快收台

一个面向小微企业、门店、打印店、财税公司、培训机构的资料接收工具。电脑启动本地服务后，手机扫码打开上传页，就可以把图片、PDF、Word、Excel、Markdown、压缩包等文件上传到电脑指定目录，也可以发送文本备注。

当前版本是 Web + 本地 Node.js 服务 MVP，不需要账号系统、不需要安装手机 App。默认适合同一局域网使用；如果需要不在同一个局域网访问，可以配合公网服务器、域名反向代理、Cloudflare Tunnel、ngrok、frp 或路由器端口映射使用。

## 使用场景

- 打印店接收顾客手机里的图片、PDF、文档。
- 财税公司接收客户临时发送的票据、表格、压缩包。
- 培训机构接收学员作业或报名资料。
- 门店电脑在局域网内快速收集手机文件。
- 外地客户通过公网/穿透地址上传资料到指定电脑或服务器。
- 客户先发一段文字说明，再上传文件，电脑端可以看到是哪台设备发送的。

## 安装方法

请先安装 Node.js 18 或以上版本，然后在项目目录执行：

```bash
npm install
```

## 启动方法：局域网

```bash
npm start
```

默认端口是 `3456`。启动后终端会显示：

- 本机局域网 IP
- 电脑端管理页地址
- 手机端上传页地址
- 文件保存目录

电脑浏览器可以打开：

```text
http://localhost:3456
```

也可以打开终端里显示的局域网管理地址，例如：

```text
http://192.168.1.10:3456
```

## 启动方法：临时公网地址

推荐使用 Cloudflare Quick Tunnel。它可以免费生成一个 `trycloudflare.com` 临时 HTTPS 地址，不需要买服务器，也不需要同一个 Wi-Fi。

先安装 `cloudflared`：

macOS：

```bash
brew install cloudflared
```

Windows：

1. 打开 Cloudflare 官方下载页。
2. 下载 Windows 版本的 `cloudflared.exe`。
3. 放到固定目录，并把该目录加入系统 `PATH`。

官方下载地址：

```text
https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/
```

安装完成后，在项目目录运行：

```bash
npm run public
```

这个命令会自动完成三件事：

1. 启动 Cloudflare Quick Tunnel。
2. 获取一个公网 HTTPS 地址，例如 `https://example.trycloudflare.com`。
3. 用这个公网地址启动本地接收服务，让管理页二维码和复制链接都变成公网地址。

终端会显示类似：

```text
公网管理页：https://example.trycloudflare.com
公网上传页：https://example.trycloudflare.com/upload?code=ABC123
访问码：ABC123
```

把“公网上传页”链接发给别人，对方不在同一个 Wi-Fi 也可以打开上传。

注意：Quick Tunnel 的地址通常是临时的，重新启动后可能变化。正式长期使用请看“固定公网域名”。

## 启动方法：固定入口，不买域名

如果用户有很多设备，不希望每次扫码，可以使用本项目里的 Cloudflare Worker 固定入口：

```text
https://receiver-gateway.xxx.workers.dev/adam-print
```

这个入口是固定的。用户只需要记住设备入口码，例如 `adam-print`。入口本身不等于上传权限，访问时仍然需要输入访问码。

架构：

```text
Cloudflare Worker 固定入口
  保存：设备入口码 -> 当前 cloudflared tunnel 地址
  校验：访问码 hash

本地桌面端 / npm run public
  启动本地服务
  启动 cloudflared
  自动注册当前 tunnel 地址
```

### 部署固定入口 Worker

进入 Worker 目录：

```bash
cd cloudflare/receiver-gateway
npm install
```

登录 Cloudflare：

```bash
npx wrangler login
```

创建 KV：

```bash
npx wrangler kv namespace create DEVICES
```

命令会输出一个 `id`。把它填入 `wrangler.toml`：

```toml
[[kv_namespaces]]
binding = "DEVICES"
id = "你的 KV namespace id"
```

部署：

```bash
npm run deploy
```

部署后会得到类似：

```text
https://receiver-gateway.xxx.workers.dev
```

### 启用固定入口

编辑 `config/settings.json`：

```json
{
  "accessCode": "678A93",
  "registry": {
    "enabled": true,
    "endpoint": "https://receiver-gateway.xxx.workers.dev",
    "deviceSlug": "adam-print",
    "deviceName": "Adam 打印店",
    "adminSecret": ""
  }
}
```

说明：

- `deviceSlug` 是用户固定入口码。
- `accessCode` 是上传访问码。
- `adminSecret` 可以留空，第一次运行会自动生成并保存。
- Worker 只保存访问码 hash，不保存明文访问码。

启动：

```bash
npm run public
```

终端会显示：

```text
固定入口：https://receiver-gateway.xxx.workers.dev/adam-print
固定上传页：https://receiver-gateway.xxx.workers.dev/adam-print/upload?code=678A93
当前隧道：https://random.trycloudflare.com
```

以后用户可以直接打开固定入口：

```text
https://receiver-gateway.xxx.workers.dev/adam-print
```

输入访问码后进入上传页。

### 固定入口的安全设计

- 设备入口码只是门牌号，不是密码。
- 没有访问码，只能看到访问码输入页。
- Worker 校验访问码 hash 后才跳转到当前 tunnel。
- Worker 不展示本机 IP、保存目录、历史消息等设备信息。
- `adminSecret` 只保存在用户本机，用来更新设备当前 tunnel 地址。
- 如果入口泄露，可以在本机重置 `accessCode`，旧访问码立即失效。

当前 Worker 不代理大文件上传，只负责校验和跳转。这样可以避开 Worker 请求体大小限制，真正上传仍然走 cloudflared tunnel 直连用户电脑。

## 手机如何上传文件：同一 Wi-Fi 模式

1. 确认手机和电脑连接同一个 Wi-Fi。
2. 电脑打开管理页：`http://localhost:3456`。
3. 手机扫描管理页上的二维码。
4. 在手机页面点击“选择文件”。
5. 选择一个或多个文件后点击“开始上传”。
6. 上传完成后，电脑端管理页会显示最近上传记录，文件会保存到 `uploads` 目录。

手机页面也支持发送文本消息：

1. 在“我的设备名”里填写设备名称，例如 `张三手机`、`前台 iPad`。
2. 在“文本消息”里填写备注、客户姓名、取件号码等内容。
3. 点击“发送文本”。
4. 电脑端会像群聊一样显示设备名、设备短 ID、发送时间和消息内容。

## 如何查看和发送实时消息

电脑端打开管理页后，在“文本消息”区域可以看到实时消息流。页面会自动刷新，不需要手动点刷新。

电脑端也可以给所有打开上传页的人发送消息：

1. 在“文本消息”区域底部输入发送方名称，例如 `电脑端`、`前台电脑`。
2. 输入要发送的文字。
3. 点击“发送”。

手机端打开上传页后，也会看到“实时消息”区域。电脑端发出的消息会显示在这里。注意：这是网页内实时消息，用户关闭上传页后就收不到后续消息，不是微信推送通知。

## 手机如何上传文件：不在同一个局域网

仅靠本机 Node.js 服务无法直接让外网手机访问，因为家庭/门店网络通常在路由器或运营商 NAT 后面。最简单方式是运行：

```bash
npm run public
```

然后复制终端里的“公网上传页”链接发给对方。

也可以使用固定公网域名。

可选方案：

- 使用 Cloudflare Tunnel、ngrok、frp 等内网穿透工具，把本机 `3456` 端口映射成 HTTPS 地址。
- 把项目部署到一台公网 VPS 上。
- 使用路由器端口映射，把公网端口转发到当前电脑的 `3456` 端口。

### 固定公网域名

如果你有自己的域名，例如 `yourdomain.com`，推荐用 Cloudflare Tunnel 配置：

```text
https://upload.yourdomain.com
```

然后把固定地址写入配置：

```json
{
  "publicBaseUrl": "https://upload.yourdomain.com",
  "accessCode": "123456"
}
```

然后重启：

```bash
npm start
```

启用 `publicBaseUrl` 后，管理页二维码和 `/api/qrcode` 会使用公网上传地址。启用 `accessCode` 后，上传二维码会自动带上访问码，普通用户扫码即可上传；没有正确访问码的上传请求会被拒绝。

也可以用环境变量临时启动：

```bash
PUBLIC_BASE_URL=https://your-domain.example.com ACCESS_CODE=123456 npm start
```

Windows PowerShell：

```powershell
$env:PUBLIC_BASE_URL="https://your-domain.example.com"
$env:ACCESS_CODE="123456"
npm start
```

## 项目结构

```text
local-file-receiver/
├── package.json
├── server.js
├── README.md
├── uploads/
├── data/
│   └── messages.json
├── scripts/
│   └── start-public.js
├── public/
│   ├── index.html
│   ├── upload.html
│   ├── style.css
│   └── app.js
└── config/
    └── settings.json
```

## 核心接口

- `GET /api/status`：读取服务状态、局域网地址、上传地址、保存目录。
- `GET /api/qrcode`：返回手机上传页二维码 base64 图片。
- `GET /api/files`：返回最近 100 条上传记录。
- `POST /api/upload`：接收多文件上传，字段名为 `files`。
- `GET /api/messages`：返回最近 100 条文本消息。
- `POST /api/messages`：发送文本消息，需要 `senderName`、`senderId`、`text`。

## 常见问题

### 手机打不开页面怎么办？

先确认电脑端服务正在运行，并检查手机访问的是终端或管理页显示的局域网地址，不是 `localhost`。`localhost` 只适合电脑自己访问。

### 是否必须同一个 Wi-Fi？

默认局域网模式需要同一个 Wi-Fi。如果运行 `npm run public`，或配置了 `publicBaseUrl`，就可以不在同一个 Wi-Fi 下上传。

### `npm run public` 和 `npm start` 有什么区别？

- `npm start`：只启动本地服务，适合局域网使用。
- `npm run public`：先启动 Cloudflare Quick Tunnel，再启动本地服务，适合把链接发给外地客户。

### 公网链接每次都会变吗？

使用 Cloudflare Quick Tunnel 时通常会变。它适合临时收资料和演示。如果你需要长期稳定链接，请使用自己的域名配置 Cloudflare Tunnel。

### 公网模式安全吗？

公网模式一定要启用访问码。`npm run public` 如果发现你没有配置 `accessCode`，会自动生成一个临时访问码并放进上传链接里。不要把管理页地址和上传链接发到公开群或公开网页。

### Windows 防火墙拦截怎么办？

首次启动 Node.js 服务时，Windows 可能弹出防火墙提示。请选择允许当前网络访问。若已经拦截，可以在 Windows 安全中心或防火墙设置里允许 Node.js 通过专用网络。

### 文件保存在哪里？

默认保存在项目目录下的 `uploads` 文件夹。电脑端管理页也会显示完整保存目录。

### 如何修改文件保存目录？

电脑端管理页左侧有“修改保存目录”输入框。输入本机目录路径后点击“保存路径”即可。

示例：

macOS：

```text
/Users/yourname/Documents/接收资料
```

Windows：

```text
D:\接收资料
```

服务会自动创建目录，并测试目录是否可写。修改成功后，后续上传文件会保存到新目录。

### 文本消息保存在哪里？

文本消息默认保存在 `data/messages.json`。系统最多保留最近 500 条消息，电脑端显示最近 100 条。

### 如何识别文本消息来自哪个设备？

手机浏览器首次打开上传页时会生成一个本地设备 ID，并默认显示类似 `设备 A1B2` 的名称。用户可以把“我的设备名”改成 `张三手机`、`客户王女士`、`前台 iPad` 等。电脑端会显示设备名和设备短 ID。

### 如何修改端口？

编辑 `config/settings.json`：

```json
{
  "port": 3456
}
```

修改后需要重新执行 `npm start`。

也可以用环境变量临时指定：

```bash
PORT=8080 npm start
```

### 如何修改上传文件大小限制？

编辑 `config/settings.json` 中的 `maxFileSizeMB`：

```json
{
  "maxFileSizeMB": 100
}
```

修改后重启服务。当前限制是单个文件大小限制。

### 如何修改允许上传的文件类型？

默认配置为：

```json
{
  "allowAllFileTypes": true
}
```

这表示允许上传任意扩展名文件，包括 `.md`、`.json`、`.csv`、`.psd` 等。如果想改回白名单限制，把它设为 `false`，然后编辑 `allowedExtensions`，扩展名需要带英文点号，例如 `.pdf`。

## 基础安全说明

- 单个文件默认最大 100MB。
- 默认允许上传任意文件类型；如需严格限制，可关闭 `allowAllFileTypes` 并使用扩展名白名单。
- 上传文件名会做安全化处理，避免路径穿越和特殊字符问题。
- 上传目录不存在时会自动创建。
- 当前版本不开放 `uploads` 目录静态下载。
- 如果对公网开放，必须启用 `accessCode`，并优先使用 HTTPS 地址。

## 桌面端打包方向

可以把本项目封装成 Windows `.exe` 和 macOS `.dmg`。推荐使用 Tauri：

- Tauri 负责桌面窗口、系统托盘、开机启动、原生选择文件夹、安装包。
- Node.js 服务作为本地 sidecar 后台进程运行。
- `cloudflared` 作为 sidecar 二进制随安装包一起分发，用户不需要自己安装。
- 用户点击“启动公网入口”时，应用自动运行 cloudflared，并把生成的公网地址写入本地服务。

不推荐在正式产品里每次启动都自动下载 cloudflared。更稳的做法是：

1. 构建安装包时内置对应平台的 cloudflared。
2. 首次启动时检查 sidecar 是否存在。
3. 如果缺失，再从 Cloudflare 官方地址下载，并校验版本或 checksum。

这样用户安装后可以直接使用：

1. 打开桌面应用。
2. 选择文件保存目录。
3. 点击“启动本地接收”。
4. 如需外网访问，点击“启动公网入口”。
5. 复制链接或二维码发给别人。

当前项目已经加入 Tauri v2 桌面壳：

```bash
npm run desktop:dev
npm run desktop:build
```

详细说明见 [docs/DESKTOP_PACKAGING.md](docs/DESKTOP_PACKAGING.md)。

## 后续可扩展方向

- 使用 Tauri 封装桌面端，提供托盘、开机启动、目录选择等能力。
- 增加客户手机号或客户名称归档。
- 上传记录导出 Excel。
- 文件一键打印。
- 与报价单系统、订单系统打通。
- 增加按日期或客户自动分文件夹保存。
