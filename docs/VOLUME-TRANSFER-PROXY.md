# 反向代理部署与大文件数据卷导入导出配置指南

当 NomadDeck 控制面部署在 Nginx 或 Caddy 等反向代理之后（`tls.mode = "proxy"`）并需要通过 Web UI 执行大体积 **Docker Local Volume** 或 **Nomad Host Volume** 导入导出时，需要关闭代理请求/响应缓冲并放宽上传体积与超时限制，否则反向代理可能提前拦截大文件上传或缓存整个下载流导致代理节点磁盘写满。

> 提示：对于超过 10 GiB 或超大型归档，建议先将 `.tar.gz` / `.tar` / `.ndvol` 文件通过 `scp`、`rsync` 或挂载存储放到目标节点，再在导入弹窗中切换为 **「选择节点路径」** 导入，可完全绕开浏览器与反向代理的 HTTP 上传链路。

---

## 控制面配置要点（`nomad-deck.toml`）

```toml
listen = "127.0.0.1:8555"

[server]
public_url = "https://deck.example.com"

[tls]
mode = "proxy"
trusted_proxies = ["127.0.0.1/32"]
```

---

## Nginx 示例配置

重点配置项：
- `client_max_body_size 11g;`：放宽至略大于控制面默认的 10 GiB 浏览器上传上限（也可设为 `0` 由控制面自身做上限校验）。
- `proxy_request_buffering off;`：让上传文件直接流式透传至 NomadDeck 控制面，避免 Nginx 先落盘缓存完整上传体。
- `proxy_buffering off;`：让导出流与 SSE 日志流实时下发至浏览器，避免 Nginx 缓存整个 `.tar.gz` / `.ndvol` 导出包。
- `proxy_read_timeout` / `proxy_send_timeout`：调大长连接读写超时，防止大卷流式传输中途断开。

```nginx
server {
    listen 443 ssl http2;
    server_name deck.example.com;

    ssl_certificate     /etc/nginx/ssl/deck.crt;
    ssl_certificate_key /etc/nginx/ssl/deck.key;

    # 允许数据卷通过 Web UI 上传（控制面自身上限为 10 GiB）
    client_max_body_size 11g;

    location / {
        proxy_pass http://127.0.0.1:8555;
        proxy_http_version 1.1;

        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # WebSocket（主机终端 / Nomad Exec 终端）
        proxy_set_header Upgrade    $http_upgrade;
        proxy_set_header Connection "upgrade";

        # 关闭请求与响应缓冲，确保数据卷导出/导入、SSE 任务日志零缓存流式传输
        proxy_request_buffering off;
        proxy_buffering         off;

        # 大体积卷导入导出与长连接超时
        proxy_connect_timeout 30s;
        proxy_send_timeout    3600s;
        proxy_read_timeout    3600s;
    }
}
```

---

## Caddy 示例配置

Caddy 默认流式转发请求体且不设请求体大小上限；在反向代理中建议设置 `flush_interval -1` 以确保数据卷导出与 SSE 实时透传：

```caddyfile
deck.example.com {
    reverse_proxy 127.0.0.1:8555 {
        flush_interval -1
        transport http {
            read_timeout  1h
            write_timeout 1h
        }
    }
}
```
