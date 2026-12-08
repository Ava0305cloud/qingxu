# 晴序 V0.36.1

本次为 V0.36 的前端修复包，主要解决旧版 push-client.js 仍在加载、通知设置分散重复的问题。

请先阅读 `部署说明_V0.36.1.md`。

需要覆盖 GitHub 根目录的 4 个文件：
`index.html`、`cloud-sync.js`、`push-client.js`、`sw.js`。

保留已经配置好 VAPID 公钥的 `push-config.js`，不要覆盖云配置和图标。
