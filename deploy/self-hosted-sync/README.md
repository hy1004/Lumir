# 自建远程同步部署指南（Lumir）

除直接使用坚果云、OneDrive / iCloud / Syncthing 同步盘外，本目录提供了 4 种零厂商锁定、极低成本甚至免费的远程同步路径。

## 方案对比

| 方案 | 协议 | 成本 | 难度 | 特点 |
| :--- | :--- | :--- | :--- | :--- |
| **1. Cloudflare R2 直连** | S3（原生内置） | 免费 10GB + 零流量费 | ★☆☆☆☆ | 无需服务器、全球 CDN 加速、最省心 |
| **2. Docker 一键 `dufs`** | WebDAV | 自有 VPS / NAS | ★★☆☆☆ | 单容器 ~10MB 内存，最轻自建 WebDAV |
| **3. Docker 一键 `MinIO`** | S3 | 自有 VPS / NAS | ★★☆☆☆ | 工业级对象存储，支持大 PDF 并发上传 |
| **4. Cloudflare Workers + R2** | WebDAV | 免费额度极充裕 | ★★★☆☆ | 无服务器网关，可同时供任意 WebDAV 客户端复用 |

---

## 方案 1：Cloudflare R2 直连（推荐，免运维）

1. 登录 Cloudflare Dashboard → **R2 Object Storage** → 创建存储桶（如 `lumir-vault`）。
2. 在 **Manage R2 API Tokens** 创建一个具备 **Object Read & Write** 权限的令牌，记录：
   - **Access Key ID**
   - **Secret Access Key**
   - **S3 API Endpoint**：`https://<account-id>.r2.cloudflarestorage.com`
3. 打开 Lumir → **设置 → 存储与同步 → S3 对象存储**，点击 **Cloudflare R2** 预设，填入 Endpoint、Bucket、Access Key、Secret Key，点击 **测试连接 → 保存并立即同步**。

---

## 方案 2：Docker 一键启动 `dufs`（最轻自建 WebDAV）

1. 复制 `.env.example` 为 `.env`，修改 `LUMIR_WEBDAV_USER` 和 `LUMIR_WEBDAV_PASS`（务必改为强密码）。
2. 启动容器：
   ```bash
   docker compose -f docker-compose.dufs.yml up -d
   ```
3. Lumir 配置：
   - 协议：**WebDAV 网盘 / NAS**
   - 服务器地址：`http://127.0.0.1:5005/`（如通过反向代理 / Tailscale 访问，填写对应 HTTPS 或 Tailscale 地址）
   - 用户名 / 密码：`.env` 中配置的值
   - 远端文件夹名：`LumirVault`

---

## 方案 3：Docker 一键启动 `MinIO`（自建 S3 对象存储）

1. 复制 `.env.example` 为 `.env`，修改 `MINIO_ROOT_USER` 和 `MINIO_ROOT_PASSWORD`。
2. 启动容器：
   ```bash
   docker compose -f docker-compose.minio.yml up -d
   ```
3. 浏览器打开 `http://127.0.0.1:9001`，登录后创建一个存储桶（如 `lumir-vault`），并在 **Access Keys** 中创建一个独立读写密钥（不要直接把 Root 密码填到客户端）。
4. Lumir 配置：
   - 协议：**S3 对象存储**，点击 **自建 MinIO** 预设
   - Endpoint：`http://127.0.0.1:9000`
   - Bucket：`lumir-vault`
   - Region：`us-east-1`
   - 保持 **强制 Path-Style** 为开启状态

---

## 方案 4：Cloudflare Workers + R2（免费无服务器 WebDAV 网关）

1. 进入 `cloudflare-worker/` 目录并登录 Wrangler：
   ```bash
   cd cloudflare-worker
   npx wrangler login
   ```
2. 创建 R2 存储桶：
   ```bash
   npx wrangler r2 bucket create lumir-vault
   ```
3. 设置 Basic Auth 凭据（作为 Secret 安全存储，不写入代码）：
   ```bash
   npx wrangler secret put WEBDAV_USER
   npx wrangler secret put WEBDAV_PASS
   ```
4. 部署：
   ```bash
   npx wrangler deploy
   ```
5. 将输出的 `https://lumir-webdav.<your-subdomain>.workers.dev/` 填入 Lumir 的 **WebDAV** 服务器地址即可。

---

## 公网访问与安全建议

- 默认 Compose 配置仅绑定 `127.0.0.1`，**请勿直接把明文 HTTP 端口暴露到公网**。
- 推荐以下两种安全访问方式之一：
  1. **Tailscale / ZeroTier 异地组网**：零公网端口暴露，加密点对点直连家中 NAS 或电脑；
  2. **Caddy / Nginx + HTTPS 反向代理**：绑定域名并自动申请 TLS 证书。
