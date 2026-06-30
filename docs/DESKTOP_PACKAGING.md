# 桌面端打包方案

当前项目已经加入 Tauri v2 桌面壳。

## 当前可用命令

开发预览：

```bash
npm run desktop:dev
```

构建安装包：

```bash
npm run desktop:build
```

macOS 会生成 `.app` / `.dmg`。Windows 需要在 Windows 机器或 Windows CI 上构建，生成 `.exe` / `.msi` / NSIS 安装包。

## 当前实现方式

Tauri 启动后会：

1. 检查 `localhost:3456` 是否已有服务。
2. 如果没有，运行安装包内置的 Node 运行时和已打包的 `server.bundle.cjs`。
3. 打开桌面窗口并加载 `http://localhost:3456`。

这个版本已经可以作为 macOS DMG 发给测试用户使用。用户不需要提前安装 Node.js。

## 当前 DMG 包含

- Tauri 桌面壳；
- 内置 Node 运行时；
- 打包后的 Express 本地服务；
- 内置 cloudflared sidecar；
- 前端静态页面；
- 新图标和应用名「快收台」。

生成位置：

```text
src-tauri/target/release/bundle/dmg/快收台_0.1.0_aarch64.dmg
```

## 公网入口

当前源码模式可继续使用：

```bash
npm run public
```

桌面管理页已经提供“启动公网入口”按钮。用户可以在页面中设置：

- 设备码：用于固定入口路径，例如 `adam-print`；
- 接收码：用于上传和读取消息鉴权，例如 `123A89`；
- 固定入口服务：Cloudflare Worker 地址，可为空。

桌面应用内部实际执行：

```bash
cloudflared tunnel --url http://localhost:3456
```

拿到 `trycloudflare.com` 地址后，本地服务自动更新二维码和上传链接。

## 固定入口

如果配置了 Cloudflare Worker 固定入口，桌面端启动公网入口时会自动注册：

```text
设备入口码 -> 当前 trycloudflare.com tunnel 地址
```

用户以后可以收藏固定入口：

```text
https://receiver-gateway.xxx.workers.dev/adam-print
```

访问时仍需要访问码。

## 打包注意事项

- macOS 的 `.dmg` 只能在 macOS 上构建。
- Windows 的 `.exe` 建议在 Windows 上构建，或用 GitHub Actions。Windows 构建前需要让 `scripts/prepare-desktop-runtime.js` 能找到 Windows 版 `cloudflared.exe`。
- macOS 正式分发给陌生用户需要 Apple Developer ID 签名和 notarization，否则会有安全拦截。
- Windows 正式分发建议代码签名证书，否则 SmartScreen 可能提示风险。
- 当前 Tauri 壳还没有原生“选择目录”对话框，Web 管理页已经支持手动输入保存路径。后续可用 Tauri 原生 dialog 插件升级。

## Android 常驻方案

Android 不能直接复用当前 macOS DMG。要让安卓机长期在线提供服务，推荐做一个独立 Android Host 版：

- 用 Tauri Android 或原生 Kotlin 包一个 WebView 管理界面；
- 内置或重写本地 HTTP 服务；
- 内置 Android arm64 版 cloudflared，或改用 Cloudflare Named Tunnel/自建中转；
- 用 Foreground Service 常驻，并显示系统通知；
- 处理电池优化白名单、开机自启、文件存储目录权限；
- 上传文件建议保存到 App 专属目录或用户选择的 Documents 目录。

这是可行的，但不是简单换一个打包目标。MVP 估计需要 2-4 天做出可用版，稳定商用还需要重点打磨后台保活和不同安卓品牌的权限策略。
