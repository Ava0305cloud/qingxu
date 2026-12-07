# 晴序 Qingxu · V0.30 PWA

基于 V0.30 单 HTML 源码，添加 PWA 配置和离线缓存，不改业务逻辑或存储结构。

## GitHub Pages 部署

1. 创建公开仓库 `qingxu`（免费 GitHub Pages 使用公开仓库）。
2. 将本目录中的全部文件上传到 `main` 分支根目录，`index.html` 必须位于根目录。
3. Settings → Pages → Build and deployment → Deploy from a branch → main → /(root) → Save。
4. 打开 Pages 给出的 HTTPS 地址。不要上传个人 ZIP/JSON 备份。
5. 首次联网打开，等 Service Worker 安装完成。通过 Safari 添加到主屏幕或 Chrome/Edge 安装应用。

## 更新

将新版 HTML 命名为 `index.html`，保留 manifest、图标及 service worker 注册代码。每次升级同时修改 `sw.js` 中 `RELEASE`，提交到同一个仓库和分支。保持同一个网站地址。

## 数据安全

原存储键 `qingxu-v1` 和 IndexedDB `qingxu-attachments` 不变。不同来源、设备、浏览器和安装容器的本地数据可能独立。迁移前导出完整 ZIP，进入目标环境后导入。GitHub 仅托管程序，并不提供账号登录、云同步或云端备份。不要公开个人备份。离线功能仅缓存静态程序文件，浏览器可能清理本地存储。后台定时提醒仍受平台限制。

