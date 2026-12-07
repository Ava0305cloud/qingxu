# V0.33 更新说明（优先阅读）

1. 在 cloud-config.js 中，将你的 Supabase Publishable key 粘贴到 key: "" 的引号内。项目 URL 已按你提供的 Project ID 填入。只使用 sb_publishable_ 开头的公开密钥。
2. 将 index.html、cloud-config.js、cloud-sync.js、sw.js 上传并提交至原 GitHub 仓库根目录。不要重新运行初始化 SQL，不要删除网站数据。
3. 部署成功后联网关闭并重新打开 PWA。新设备只需要邮箱和登录密码注册/登录；首次解锁依旧需要独立同步加密密码。已有设备会继续沿用相同项目的会话和本地数据。
4. 新增边缘向内滑动切换主导航，原有中部滑动保留；Safari 最外缘的系统手势可能优先。
5. 云同步状态只更新自己的卡片，不再因轮询重建设置页面。收到真实数据变化时仍会刷新相关业务界面。
6. 本地数据与旧版本存储结构不变。退出账号不会清除本地记录，当前仍只适合个人设备，不要在同一个浏览器切换不同人的账号。

以下为历史部署说明，其中逐台配置连接的步骤已由 cloud-config.js 取代。

# 晴序 Qingxu · V0.32 PWA

V0.32 修复移动端输入聚焦缩放，支持内容区横向滑动切换可见导航栏目，保留手动缩放、纵向滚动、表单和拖动操作。

基于 V0.30 PWA 版增加 Supabase 账号和加密多设备同步。保留原来的 `qingxu-v1` LocalStorage、`qingxu-attachments` IndexedDB、JSON/ZIP 备份格式和离线本地使用方式。

## 文件

- `index.html`：晴序 V0.32 主程序
- `cloud-sync.js`：Supabase Auth、数据库、私有 Storage、冲突检测及客户端加密同步
- `supabase-schema.sql`：Supabase 数据表、私有桶及 RLS 策略
- `manifest.json`、`sw.js`、PNG 图标：PWA 安装与离线缓存

## Supabase 初始化

1. 在 https://supabase.com 创建项目。建议选择主要使用设备网络可稳定访问的区域；项目区域创建后通常不能直接更改。
2. 等待项目完成初始化，打开 SQL Editor。
3. 打开本仓库中的 `supabase-schema.sql`，复制全部内容到 SQL Editor，点击 Run。
4. 在 Project Settings / API Keys（或 Connect 对应区域）找到 Project URL 和 Publishable key。旧项目也可能显示 `anon public` key。
5. 绝对不要把 `service_role` 或 `secret` key 填入晴序。
6. 在 Authentication → URL Configuration 设置 Site URL 为实际 GitHub Pages 地址，例如 `https://你的用户名.github.io/qingxu/`；Redirect URLs 加入同一地址（必要时加 `https://你的用户名.github.io/qingxu/**`）。
7. 保留邮箱验证功能。用户注册后需点击验证邮件，再回到晴序登录。注意：Supabase 默认邮件服务仅用于测试，通常只允许发送到项目组织成员邮箱，且每小时邮件数有限。正式使用建议在 Authentication → SMTP Settings 配置自定义 SMTP；若只是先测试，可用项目所有者/组织成员邮箱。

## GitHub Pages 更新

将本目录的所有文件上传到现有 `qingxu` 仓库 `main` 分支根目录并覆盖同名文件。确认 `index.html`、`cloud-sync.js`、`sw.js`、`manifest.json`、图标均位于根目录。提交后等待 GitHub Pages 部署成功。

## 晴序内配置

1. 每台设备打开「我的空间 → 云端账号与多设备同步」。
2. 输入相同 Supabase Project URL 和 Publishable/anon public key，保存并连接。
3. 使用同一个邮箱注册/登录。
4. 第一次使用该账号时设置一个独立的同步加密密码（至少 12 位）。其他设备输入同一个同步加密密码解锁。
5. 首台设备若已有本地数据，会首次上传；其他空白设备登录后会自动下载云端数据。若本机也已有记录，晴序会先询问数据来源，不会静默覆盖。

## 加密和隐私

- 数据快照及附件在浏览器端使用 PBKDF2-SHA-256（310,000 次迭代）派生 AES-256-GCM 密钥后加密，再上传。
- 同步加密密码不上传；派生的不可导出 CryptoKey 仅保存在本机独立 IndexedDB keyring 中。
- Supabase 数据表和 Storage 使用 RLS，按 `auth.uid()` 与用户文件夹限制访问。
- 云端只保存密文、盐值、版本号和更新时间；文件名与附件内容元数据保存在加密快照中。
- 忘记同步加密密码且没有仍可解锁的设备/本地完整备份时，无法解密云端数据。请妥善保管密码并定期导出完整 ZIP。
- 不要上传个人 JSON/ZIP 备份到 GitHub。

## 同步行为与限制

- 本机保存后约 2.2 秒触发上传；前台联网时约每 30 秒检查一次云端版本，切回页面/恢复网络时也会检查。
- 离线时继续使用本地数据，联网后重试。
- 若云端比上次同步版本更新且本机也有未同步修改，会暂停并要求选择下载云端或上传本机，避免静默覆盖。
- 同步采用单用户加密快照和乐观版本号；数据库保留最近 20 个加密历史快照，可在「云端历史版本」中恢复。不是逐条 CRDT 合并；同时编辑时可合并两边记录（同 ID 冲突以本机字段优先），或选择一侧作为当前版本。选择前应先导出 ZIP。
- 附件按不可变 ID 上传；删除记录后会在后续成功上传快照时清理该用户目录下不再引用的云端文件。
- Supabase SDK 通过 jsDelivr / unpkg CDN 按需加载；如果 CDN 在某个网络不可达，晴序本地功能仍可用，但云同步暂不可用。
- 每台设备/浏览器需各自配置 Supabase URL/key、登录账号并首次解锁同步密码。浏览器本地存储和 PWA 安装容器可能彼此隔离。
- Supabase 免费/付费额度、区域可达性和邮箱发送限制以 Supabase 控制台当时显示为准。默认邮件服务限制见官方 SMTP 文档；正式使用建议配置自定义 SMTP。
