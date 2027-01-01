# 网页远控网关部署

[English](README.md) · **简体中文**

[项目首页](../../README.zh-CN.md) · [完整运维手册](../../docs/guide.zh-CN.md) · [网页远控权限、P2P 与审计说明](../../docs/web-client-integration.zh-CN.md)

本文说明如何部署网页远控网关，让浏览器先经由 Console 核对权限再连接 `hbbs`/`hbbr`，以及如何按需关闭对外直接开放的 WebSocket 端口，防止用户绕过控制台直接连接。升级时请同步更新 **Console** 与 **Console Web**，并完成下方配置，让角色权限完整生效。

---

## 分步部署教程

浏览器先凭 Console 登录态申请一枚短期的一次性连接凭证（票据），并与目标设备和连接用途绑定，随后连接同源的 `/api/web-client/socket`。网关会校验当前登录 JTI、账号状态、角色权限和设备范围，桌面与文件通道分别授权。远端仍需要原生密码或用户同意——网关只负责核对权限并转发连接，密码和远控画面仍由浏览器与被控端直接端到端加密通信。

### 第一步：准备 `hbbs`/`hbbr` 地址与服务器公钥

先在运行 `hbbs` 的宿主机上读取服务器 Base64 公钥（使用官方 Compose `server` profile 时）：

```bash
cat ./data/server/id_ed25519.pub
```

再确认 **Console 后端**连接 `hbbs` 与 `hbbr` 的 WebSocket 地址：

- **同一份 Docker Compose（启用了 `server` profile）**：填写 `ws://hbbs:21118` 与 `ws://hbbr:21119`（`rustdesk-console` 容器已加入 `rustdesk` 网络）。
- **独立部署的外部 RustDesk 服务端**：填写内网 IP 地址（例如 `ws://10.0.0.10:21118`、`ws://10.0.0.10:21119`）或 TLS WebSocket 地址（`wss://id.example.com/ws/id`、`wss://relay.example.com/ws/relay`）。

这两个服务端地址仅由管理员配置并供 Console 后端使用，不会下发给普通浏览器用户，也无需对外暴露 `/ws/id` 或 `/ws/relay`。客户端收到的中继地址无法覆盖管理员配置的固定地址。

### 第二步：在 Console 中填写配置并运行连通性测试

使用超级管理员账号登录控制台，打开 **设置 → 网页远控**，按表填写：

| 设置字段 | 示例值 | 说明 |
| :--- | :--- | :--- |
| **启用开关** | 开启 | 开启后，其余必填项必须完整且有效 |
| **ID 服务器地址** | `ws://hbbs:21118` | Console 后端连接 `hbbs` 的 WebSocket 地址（`ws://` 或 `wss://`） |
| **中继服务器地址** | `ws://hbbr:21119` | Console 后端连接 `hbbr` 的 WebSocket 地址（`ws://` 或 `wss://`） |
| **服务器公钥** | `cat ./data/server/id_ed25519.pub` 输出内容 | `hbbs`/`hbbr` 生成的 Base64 公钥 |
| **允许的来源** *（可选）* | `https://console.example.com` | 允许访问的浏览器 origin，支持多行或逗号分隔以及本机 `http://localhost`；留空默认沿用 **设置 → 通用设置 → 站点前端地址** |

开启开关前（或保存后），直接点击页面上的 **测试连通性** 按钮。Console 会并行探测后端到 `hbbs`、`hbbr` 的 WebSocket 握手延迟，并签发 15 秒探测票据，验证浏览器经反向代理升级到 `/api/web-client/socket` 的通路是否畅通。

### 第三步：配置外层 HTTPS 反向代理（完整 Nginx 示例）

Console Web 的 Docker Nginx 配置与 **v1.8.1+** 原生前端二进制都已内置转发 `/api/web-client/socket` 的 WebSocket Upgrade（早于 `v1.8.1` 的旧版原生前端二进制需要外层代理把该路径直接转给 Console 后端）。

若在 `21114` 端口前置了外层 Nginx HTTPS 反向代理，可参考以下完整配置，确保保留 `Origin`、`Upgrade`、`Connection` 请求头并支持长连接：

```nginx
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

server {
    listen 443 ssl http2;
    server_name console.example.com;

    ssl_certificate     /etc/letsencrypt/live/console.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/console.example.com/privkey.pem;

    # Console 网页端与常规 API 请求
    location / {
        proxy_pass http://127.0.0.1:21114;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
        proxy_buffering off;
    }

    # 网页远控 WebSocket 网关
    location /api/web-client/socket {
        # 若仍使用早于 v1.8.1 的旧版原生前端二进制，请直接转发至 Console 后端地址（如 http://127.0.0.1:3000）
        proxy_pass http://127.0.0.1:21114;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header Origin $http_origin;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
        proxy_buffering off;
    }
}
```

检查配置并重载 Nginx，随后通过 `https://console.example.com` 访问控制台，在 **设置 → 网页远控** 再次点击 **测试连通性**，确认浏览器 WebSocket Upgrade 校验通过：

```bash
sudo nginx -t && sudo systemctl reload nginx
```

> [!NOTE]
> **保护票据不外泄**：不要在访问日志、错误页或请求体调试日志里打印票据；票据只出现在第一帧 WebSocket 消息中，登录 JWT 绝不会进入远控 Worker。

### 第四步：为普通用户分配网页远控角色

系统所有者默认拥有全部权限；其他普通用户按以下步骤授权：

1. 用系统所有者账号打开 **角色管理**，新建或编辑角色。
2. 勾选 `web_client.connect`（浏览器远程桌面必需）；如需文件传输或查看远端摄像头，在**同一角色**内同时勾选 `web_client.file_transfer` 和/或 `web_client.view_camera`。
3. 选择权限范围：**全局** 或指定 **设备组**（`web_client.connect` 与文件/摄像头权限的范围都须覆盖目标设备）。
4. 在 **用户管理** 中把该角色分配给对应用户。

- **不会隐式授权**：设备归属、原生设备组 ACL 和 `devices.view` 都不会自动附带网页远控权限。
- **不会自动为旧角色附加权限**：升级不会自动向既有普通角色添加新权限，亦不会改动旧版 `/peers` 兼容 ACL。升级完成后，请由系统所有者按需分配角色。

---

## 可选加固：关闭对外直接开放的 WebSocket 端口

跳过本节不影响网页远控经由 Console 网关正常使用。如需防止用户通过其他网页客户端绕过控制台直接连接 `hbbs`/`hbbr`，请排查**所有**对外开放的入口——包括旧版 `/ws/id`、`/ws/relay` 以及 `21118`/`21119` 端口：

- **关闭对外直接开放的 WebSocket 端口**：勿将 `hbbs`/`hbbr` 的 `21118`/`21119` 端口直接映射到公网，仅保留在 Docker 内网中；或将其置于入口反向代理之后，由代理拒绝所有携带 `Origin` 请求头的连接。
- **保留原生 TCP/UDP 端口**：`21115`/`21116`/`21117` 维持原配置，不影响桌面客户端正常连接。
- **如需兼容桌面端 WebSocket 模式**：若仍有桌面客户端使用 WebSocket 连接，代理可放行不带 `Origin` 头的原生握手。本目录附带的 [`nginx-raw-websocket.conf.example`](nginx-raw-websocket.conf.example) 提供了具体配置示例；上线前请使用真实桌面客户端验证，切勿仅以脚本模拟。
- **同步限制外层 HTTPS 的 `/ws/id` 与 `/ws/relay`**：若外层 HTTPS 反向代理此前开放过 `/ws/id` 与 `/ws/relay`，同样须拒绝携带 `Origin` 头的请求，不可仅关闭 `21118`/`21119`。Console 网关连接 `hbbs`/`hbbr` 为服务端内部直连，不依赖浏览器 `Origin`。
- **明确 `Origin` 校验的边界**：浏览器握手时会自动附加 `Origin`，但非浏览器程序可自行省略或伪造。因此该规则仅用于阻止其他网页客户端绕过控制台直连，并非原生客户端身份认证，不能替代 RustDesk 密码与远端同意确认；桌面客户端通过原生 TCP/WS 连接时亦不受 Console 网页角色限制。

> [!NOTE]
> 参考标准：[WebSocket RFC 6455 — 客户端握手与 Origin 安全边界](https://www.rfc-editor.org/rfc/rfc6455.html#section-4.1)。跨域请求不能作为合法的网页网关入口，网关会拒绝缺失或不匹配的 `Origin` 头。

### 可选加固的 Compose 与 Nginx 配置示例

请保留现有的 Console 数据、RustDesk 服务端数据、密钥、证书和正常使用的 TCP/UDP 端口，不要直接整份覆盖 `docker-compose.yml`，只对现有配置做局部修改：

1. **将 `hbbs`/`hbbr` 的 WS 端口改为仅内网 `expose`，按需由 Console Web 内置 Nginx 代理原生 WS 端口**：

   > [!IMPORTANT]
   > 挂载前请先核对上游服务名：[`nginx-raw-websocket.conf.example`](nginx-raw-websocket.conf.example) 中的 `proxy_pass` 使用了 `rustdesk-hbbs:21118` 与 `rustdesk-hbbr:21119`。如使用官方 [`docker-compose.yml`](../../docker-compose.yml)（服务名为 `hbbs` 与 `hbbr`），请先复制一份文件（`cp deploy/web-client-gateway/nginx-raw-websocket.conf.example deploy/web-client-gateway/nginx-raw-websocket.conf`），将其中的 `rustdesk-hbbs` / `rustdesk-hbbr` 修改为 `hbbs` / `hbbr`，再挂载修改后的文件。

   ```yaml
   services:
     rustdesk-console-web:
       ports:
         - '21114:80'
         # 仅在桌面客户端仍需连接原生 WS 端口 21118/21119 时保留以下两行
         - '21118:21118'
         - '21119:21119'
       volumes:
         # 请确保配置文件中的上游服务名与你的 Compose 服务名一致（hbbs/hbbr 或 rustdesk-hbbs/rustdesk-hbbr）
         - ./deploy/web-client-gateway/nginx-raw-websocket.conf:/etc/nginx/conf.d/20-raw-websocket.conf:ro
       networks:
         - default
         - rustdesk

     hbbs:
       ports:
         - '21115:21115'
         - '21116:21116'
         - '21116:21116/udp'
       expose:
         - '21118'

     hbbr:
       ports:
         - '21117:21117'
       expose:
         - '21119'
   ```

   *（若无桌面客户端使用原生 WS `21118`/`21119` 端口，只需移除 `hbbs`/`hbbr` 对外的 `21118:21118` 与 `21119:21119` 映射、保留 `expose`，无需挂载 `20-raw-websocket.conf`。）*

2. **在外层 HTTPS 反向代理上拒绝携带 `Origin` 头的旧版 `/ws/id` 与 `/ws/relay` 请求**（若不再使用，建议直接移除这两段路由）：

   ```nginx
   location /ws/id {
       if ($http_origin != "") { return 403; }
       proxy_pass http://127.0.0.1:21118;
       proxy_http_version 1.1;
       proxy_set_header Upgrade $http_upgrade;
       proxy_set_header Connection "upgrade";
       proxy_read_timeout 3600s;
       proxy_send_timeout 3600s;
       proxy_buffering off;
   }

   location /ws/relay {
       if ($http_origin != "") { return 403; }
       proxy_pass http://127.0.0.1:21119;
       proxy_http_version 1.1;
       proxy_set_header Upgrade $http_upgrade;
       proxy_set_header Connection "upgrade";
       proxy_read_timeout 3600s;
       proxy_send_timeout 3600s;
       proxy_buffering off;
   }
   ```

3. **切换前核对与备份**：被控端上报的中继地址仍需符合固定中继地址校验规则。保留旧版容器镜像和旧 `docker-compose.yml` 以便回滚；正式切换前先在测试环境验证 Nginx 配置和升级过程。

---

## 上线验收

建议至少准备四个账号逐项测试：系统所有者、无远控权限账号、设备组 A 的操作员，以及只有 `web_client.connect` 权限的操作员：

| 场景 | 预期结果 |
| :--- | :--- |
| 无权限账号连接自己的设备 | 拒绝；Worker 不会发起原生连接 |
| A 组操作员手动输入 B 组设备 ID | 拒绝；与设备列表权限范围一致 |
| 只有 `web_client.connect` 的账号打开文件传输 | 独立文件通道被拒绝；桌面会话仍可正常使用 |
| 会话中移除角色、禁用账号或撤销登录 | 在中继模式（经控制台转发，默认）下，服务端复查后强制关闭桌面和文件子连接；如果开启了可选 WebRTC P2P，只能依赖标准浏览器每 15 秒检查状态并自动断开，服务端无法在网络层强切已经建立的直连 |
| 会话中禁用设备或修改登记 ID | 在中继模式（经控制台转发）下，服务端会直接终止连接；在 WebRTC P2P 模式下，标准浏览器会在 15 秒检查后断开，但无法阻止被修改过的客户端继续保持直连 |
| 管理员点击断开会话 | 仅在管理员拥有覆盖该设备的 `devices.disconnect` 权限时允许；中继模式（经控制台转发）下由网关直接切断，WebRTC P2P 模式下会回收授权并依赖浏览器每 15 秒检查状态后自动断开 |
| 从浏览器直接访问旧公开 WS/WSS *（启用可选加固时）* | 全部在入口反向代理层被拒绝 |
| 原生 TCP 与保留的原生 WS | 真实桌面客户端可以正常注册并连接 |
| 查看审计日志 | 记录操作者、目标 ID、关联会话、来源与结束原因，不含密码或文件内容 |

> [!WARNING]
> 定期检查存在一定延迟，取消权限后不是立即断开。异常断网、进程退出或超时都不会永久残留可用票据，重启 Console 后内存里的旧票据也会失效。开启可选 **WebRTC P2P 加速** 后，桌面画面和控制流量不再经过 Console 网关，服务端只能回收授权和备用票据，等待标准浏览器每 15 秒检查状态并自动断开（60 秒未收到检查则回收授权），**无法在网络层强行切断被修改过的客户端**。如果合规要求必须由服务端强制断网，请保持 WebRTC P2P 关闭。

---

## 审计日志记录范围

- **服务端记录与浏览器上报**：Console 操作审计中的 `web_client_session` 记录服务端直接观测到的事件——签发授权、打开中继通道、接受 P2P 接管并作废备用票据（`webrtc_takeover_accepted`）以及会话关闭。P2P DataChannel 建立（`webrtc_open`）、远端认证结果与文件传输结果由浏览器上报，均明确标注 `source=browser`，不可作为浏览器已实际建成 P2P 通道、远端应用已执行操作或文件已写入磁盘的证明。
- **原生心跳与 UUID 的局限**：该网关不改变原生公共心跳与审计上报原有的来源校验局限，亦不可仅凭登记 UUID 将其视作可信硬件身份。
- **加密通信内容不留存**：网关不会读取加密后的键鼠操作、剪贴板、聊天或录屏内容。网页远控角色仅控制桌面连接与独立文件连接，不提供仅依赖前端开关实现的“只读角色”。
- **独立文件权限与被控端控制**：官方原生客户端依据加密后的 `LoginRequest` 决定连接用途，未与 `hbbs` 明文信令强绑定。若经篡改的客户端持桌面授权在加密通道内自行发起文件请求，网关无法察觉或拦截。如需彻底禁止文件传输，请在被控端关闭原生文件传输权限，不应仅依赖隐藏网页端文件入口。

源码参考：[官方 RustDesk 连接与用途授权实现](https://github.com/rustdesk/rustdesk/blob/4812a9815bd3c6a93f3ad903f29504168c4930a1/src/server/connection.rs)。另见 [网页远控权限、P2P 与审计说明](../../docs/web-client-integration.zh-CN.md)。
