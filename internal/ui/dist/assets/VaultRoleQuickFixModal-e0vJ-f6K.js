import{c as ue,u as be,r as v,j as i,w as He,b1 as ke,q as U,h as z,R as st,T as Pe,C as Ue,bF as rt,L as Ie,I as Fe,aS as se,y as je,z as ot,F as it,a2 as Be,E as Ge,P as lt,aV as dt,al as ct,f as mt,W as pt,G as ut,X as Ve,ar as gt,b4 as ft}from"./index-gOD8CWug.js";import{C as ze}from"./chevron-down-BX_wwusa.js";import{A as $e}from"./arrow-up-right-DNiKv-DD.js";import{S as Ee}from"./shield-check-Dwd9nAC3.js";import{K as Te}from"./key-round-aGfhJW-H.js";import{S as ht}from"./sparkles-BY4gAOwl.js";import{m as bt}from"./jobs-CL9KesWb.js";import{x as kt,F as yt,z as xt}from"./vaultHelpers-NGUfAGxn.js";import{C as Ke}from"./CodeEditor-XLYM0_U4.js";import{S as vt}from"./SectionTabs-DUktRL0t.js";import{P as _t}from"./plus-3ZUXLV43.js";import{p as St,f as wt,h as Nt}from"./integrations-uzt7cgnW.js";import{I as ve}from"./Input-4gJ6nsKD.js";/**
 * @license lucide-react v0.468.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const ia=ue("ArrowDown",[["path",{d:"M12 5v14",key:"s699le"}],["path",{d:"m19 12-7 7-7-7",key:"1idqje"}]]);/**
 * @license lucide-react v0.468.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const Et=ue("BookOpen",[["path",{d:"M12 7v14",key:"1akyts"}],["path",{d:"M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z",key:"ruj8y"}]]);/**
 * @license lucide-react v0.468.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const Le=ue("Dices",[["rect",{width:"12",height:"12",x:"2",y:"10",rx:"2",ry:"2",key:"6agr2n"}],["path",{d:"m17.92 14 3.5-3.5a2.24 2.24 0 0 0 0-3l-5-4.92a2.24 2.24 0 0 0-3 0L10 6",key:"1o487t"}],["path",{d:"M6 18h.01",key:"uhywen"}],["path",{d:"M10 14h.01",key:"ssrbsk"}],["path",{d:"M15 6h.01",key:"cblpky"}],["path",{d:"M18 9h.01",key:"2061c0"}]]);/**
 * @license lucide-react v0.468.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const la=ue("FilePlus2",[["path",{d:"M4 22h14a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v4",key:"1pf5j1"}],["path",{d:"M14 2v4a2 2 0 0 0 2 2h4",key:"tnqrlb"}],["path",{d:"M3 15h6",key:"4e2qda"}],["path",{d:"M6 12v6",key:"1u72j0"}]]);/**
 * @license lucide-react v0.468.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const da=ue("LayoutGrid",[["rect",{width:"7",height:"7",x:"3",y:"3",rx:"1",key:"1g98yp"}],["rect",{width:"7",height:"7",x:"14",y:"3",rx:"1",key:"6d4xhi"}],["rect",{width:"7",height:"7",x:"14",y:"14",rx:"1",key:"nxv5o0"}],["rect",{width:"7",height:"7",x:"3",y:"14",rx:"1",key:"1bb6yr"}]]);function ca(a,e="zh"){return e==="en"&&a.labelEn?a.labelEn:a.label}function ma(a,e="zh"){return e==="en"&&a.tagsEn?a.tagsEn:a.tags}function pa(a,e="zh"){return e==="en"&&a.descEn?a.descEn:a.desc}function ua(a,e="zh"){return(a.requires||[]).map(t=>({kind:t.kind,label:e==="en"?t.labelEn:t.label}))}function Tt(a,e="zh"){return(a.notes||[]).map(t=>({title:e==="en"?t.titleEn:t.title,detail:e==="en"?t.detailEn:t.detail,optional:!!t.optional,linkTo:t.linkTo,linkLabel:t.linkTo?e==="en"&&t.linkLabelEn||t.linkLabel:void 0}))}const ga=[{id:"docker",label:"Nginx 容器服务",labelEn:"Nginx Container Service",tags:["Docker","入门"],tagsEn:["Docker","Starter"],desc:"标准 Docker Web 容器示例，默认动态映射 80 端口，无需额外前置配置即可在 Nomad Client 运行",descEn:"Standard Docker web container example with dynamic port mapping to 80, ready to run on any Docker-enabled Nomad Client",requires:[{kind:"driver",label:"Docker 驱动",labelEn:"Docker Driver"},{kind:"port",label:"端口 80（动态映射）",labelEn:"Port 80 (dynamic)"}],hcl:`job "nginx" {
  datacenters = ["dc1"]
  type        = "service"

  group "app" {
    count = 1
    network {
      port "http" {
        to = 80
      }
    }

    task "nginx" {
      driver = "docker"
      config {
        logging {
          type = "json-file"
          config {
            max-file = "2"
            max-size = "1m"
          }
        }
        image = "nginx:alpine"
        ports = ["http"]
      }
      resources {
        cpu    = 100
        memory = 128
      }
    }
  }
}
`},{id:"caddy",label:"Caddy 反向代理",labelEn:"Caddy Reverse Proxy",tags:["Docker","网关"],tagsEn:["Docker","Gateway"],desc:"轻量级 Web 服务器与自动 HTTPS 反向代理，内置 nomadService 动态发现示例并暴露 80 / 443 端口",descEn:"Lightweight web server & automatic HTTPS reverse proxy with nomadService upstream example and ports 80/443",requires:[{kind:"driver",label:"Docker 驱动",labelEn:"Docker Driver"},{kind:"port",label:"端口 80 / 443",labelEn:"Ports 80 / 443"}],notes:[{title:"按文件维护站点配置",titleEn:"Manage sites by file",detail:"主 Caddyfile 通过 import 加载站点与公共片段。在「环境与模板」添加 local/caddy-sites/名称.caddy 模板即可增加站点，公共命名片段放在 local/caddy-snippets/ 下；目录挂载已配置，模板变更沿用 restart。修改后先验证并提交 Job。",detailEn:"The main Caddyfile imports sites and shared snippets. Add local/caddy-sites/name.caddy templates in Environment & Templates and keep named snippets under local/caddy-snippets/. Directory mounts are configured; template changes restart the task. Validate and submit the Job after editing.",optional:!0},{title:"生产持久化 ACME 证书",titleEn:"Persist ACME certificates in production",detail:"默认使用 ephemeral_disk 暂存证书数据；生产环境建议将 local/caddy-data 替换为 Host Volume，防止重调度丢失 ACME 凭据。",detailEn:"Uses ephemeral_disk by default; replace local/caddy-data with a Host Volume in production so ACME credentials survive rescheduling.",optional:!1},{title:"启用自动 HTTPS 与 nomadService 反向代理",titleEn:"Enable auto HTTPS & nomadService upstream",detail:"在 local/caddy-sites/default.caddy 中用真实域名替换 :80 即可自动签发 HTTPS；启用反向代理示例时，请确保目标后端已在 Nomad 注册同名 service。",detailEn:"Replace :80 with your domain in local/caddy-sites/default.caddy for automatic HTTPS, and ensure the target backend registers the matching Nomad service name.",optional:!0}],hcl:`job "caddy" {
  datacenters = ["dc1"]
  type        = "service"

  group "proxy" {
    count          = 1
    shutdown_delay = "5s"
    network {
      port "http" {
        static = 80
        to     = 80
      }
      port "https" {
        static = 443
        to     = 443
      }
    }

    ephemeral_disk {
      size   = 256
      sticky = true
    }

    service {
      name     = "caddy"
      port     = "http"
      provider = "nomad"
      check {
        name     = "tcp-http"
        type     = "tcp"
        interval = "15s"
        timeout  = "3s"
      }
    }

    task "caddy" {
      driver = "docker"
      config {
        logging {
          type = "json-file"
          config {
            max-file = "2"
            max-size = "1m"
          }
        }
        image   = "caddy:2-alpine"
        ports   = ["http", "https"]
        volumes = [
          "local/Caddyfile:/etc/caddy/Caddyfile:ro",
          "local/caddy-sites:/etc/caddy/sites:ro",
          "local/caddy-snippets:/etc/caddy/snippets:ro",
          "local/caddy-data:/data",
          "local/caddy-config:/config",
        ]
      }

      template {
        destination = "local/Caddyfile"
        change_mode = "restart"
        data        = <<-EOT
import /etc/caddy/snippets/*.caddy
import /etc/caddy/sites/*.caddy
EOT
      }

      template {
        destination = "local/caddy-sites/default.caddy"
        change_mode = "restart"
        data        = <<-EOT
# Replace :80 with your domain for automatic HTTPS; use nomadService to discover backends:
# app.example.com {
#   reverse_proxy {{ range nomadService "app" }}{{ .Address }}:{{ .Port }} {{ end }}
# }
:80 {
  respond "NomadDeck Caddy ready" 200
}
EOT
      }

      template {
        destination = "local/caddy-snippets/common.caddy"
        change_mode = "restart"
        data        = <<-EOT
# 在这里定义可复用的 Caddyfile 命名片段，并在站点中 import。
# 例如：
# (common_headers) {
#   header -Server
# }
EOT
      }

      resources {
        cpu    = 100
        memory = 128
      }
    }
  }
}
`},{id:"traefik",label:"Traefik 服务网关",labelEn:"Traefik Service Gateway",tags:["Docker","网关"],tagsEn:["Docker","Gateway"],desc:"云原生边缘网关，含 80 / 443 入口、8080 面板、Nomad 服务发现与 ACME DNS-01 (alidns / cloudflare) 自动 HTTPS 模板",descEn:"Cloud-native edge router with 80/443 entrypoints, 8080 dashboard, Nomad provider, and ACME DNS-01 (alidns / cloudflare) template",requires:[{kind:"driver",label:"Docker 驱动",labelEn:"Docker Driver"},{kind:"port",label:"端口 80 / 443 / 8080",labelEn:"Ports 80 / 443 / 8080"}],notes:[{title:"可选：启用 Traefik 的 Nomad 服务发现（providers.nomad）",titleEn:"Optional: Enable Traefik Nomad service discovery (providers.nomad)",detail:"在「Nomad 集群 → 治理 → ACL Policies」新建只读 Policy（可直接使用「网关服务发现」或「全局只读」参考模板），再到「ACL Tokens & Roles → 签发 Client Token」获取 Secret ID；若需校验 Nomad TLS，挂载 /opt/nomad-deck/nomad/etc/nomad.d/tls/ca.pem 并取消 traefik.yml 中 nomad provider 注释。",detailEn:'Create a read-only ACL Policy (e.g. "Gateway Discovery" or "Read-Only (All)" template) under Nomad Cluster -> Governance -> ACL Policies, issue a Client Token to get its Secret ID, mount the Nomad CA if using TLS, and uncomment providers.nomad in traefik.yml.',optional:!0,linkTo:"/nomad",linkLabel:"前往 Nomad ACL 治理",linkLabelEn:"Open Nomad ACL"},{title:"可选：通过 Vault 注入 NOMAD_TOKEN 与 DNS-01 密钥（阿里云 / Cloudflare）",titleEn:"Optional: Inject NOMAD_TOKEN & DNS-01 credentials via Vault (Aliyun / Cloudflare)",detail:'在「Vault 集群 → KV v2」的 secret/apps/traefik 写入 nomad_token 与所用 DNS 厂商密钥（阿里云填 ali_key、ali_secret；Cloudflare 填 cf_token），在「集群联动」新建 Role "traefik"（授权 secret/apps/traefik）并点击「应用联动」，随后取消 HCL 中 vault / template、对应环境变量及 certificatesResolvers（alidns 或 cloudflare）注释。',detailEn:'Write nomad_token and DNS provider credentials at secret/apps/traefik in Vault KV v2 (ali_key & ali_secret for Aliyun; cf_token for Cloudflare), create Role "traefik" for secret/apps/traefik in Integrations and apply it, then uncomment the vault/template, matching env vars, and certificatesResolvers block (alidns or cloudflare).',optional:!0,linkTo:"/integrations",linkLabel:"前往集群联动",linkLabelEn:"Open Integrations"},{title:"生产持久化 acme.json",titleEn:"Persist acme.json in production",detail:"生产环境建议将 local/acme 替换为 Host Volume，避免重调度重复签发证书触发 CA 限流。",detailEn:"Replace local/acme with a Host Volume in production to avoid re-issuing certs and hitting ACME rate limits.",optional:!1}],secretHints:{nomad_token:{secret:!0,placeholder:"Nomad 只读 Client Token",placeholderEn:"Nomad read-only Client Token"},ali_key:{secret:!0,placeholder:"Alibaba Cloud AccessKey ID",placeholderEn:"Alibaba Cloud AccessKey ID",hint:"使用 alidns 时填写",hintEn:"Required for alidns"},ali_secret:{secret:!0,placeholder:"Alibaba Cloud AccessKey Secret",placeholderEn:"Alibaba Cloud AccessKey Secret",hint:"使用 alidns 时填写",hintEn:"Required for alidns"},cf_token:{secret:!0,placeholder:"Cloudflare DNS API Token",placeholderEn:"Cloudflare DNS API Token",hint:"使用 cloudflare 时填写 (Zone:DNS:Edit)",hintEn:"Required for cloudflare (Zone:DNS:Edit)"}},hcl:`job "traefik" {
  datacenters = ["dc1"]
  type        = "service"

  group "gateway" {
    count          = 1
    shutdown_delay = "5s"
    network {
      port "web" {
        static = 80
        to     = 80
      }
      port "websecure" {
        static = 443
        to     = 443
      }
      port "admin" {
        static = 8080
        to     = 8080
      }
    }

    ephemeral_disk {
      size   = 256
      sticky = true
    }

    # 建议生产环境将 /acme 挂载为 Host Volume 持久化 acme.json，避免重调度重复签发证书触发 CA 限流：
    # 在「Nomad 集群 → 节点插件与配置」创建如 traefik_acme 后，取消下方 volume 与 task 内 volume_mount 注释，并移除 volumes 中的 "local/acme:/acme"
    # volume "traefik_acme" {
    #   type      = "host"
    #   source    = "traefik_acme"
    #   read_only = false
    # }

    service {
      name     = "traefik"
      port     = "web"
      provider = "nomad"
      check {
        name     = "ping"
        type     = "http"
        port     = "admin"
        path     = "/ping"
        interval = "10s"
        timeout  = "2s"
      }
    }

    task "traefik" {
      driver = "docker"
      config {
        logging {
          type = "json-file"
          config {
            max-file = "2"
            max-size = "1m"
          }
        }
        image   = "traefik:v3.2"
        ports   = ["web", "websecure", "admin"]
        volumes = [
          "local/traefik.yml:/etc/traefik/traefik.yml",
          "local/dynamic.yml:/etc/traefik/dynamic.yml",
          # 建议生产环境改用 Host Volume 挂载 /acme 持久化证书（见上方 volume 与下方 volume_mount 注释）
          "local/acme:/acme",
          # Optional: mount Nomad CA for strict TLS verification with providers.nomad:
          # "/opt/nomad-deck/nomad/etc/nomad.d/tls/ca.pem:/etc/ssl/nomad-ca.pem:ro",
        ]
      }

      # Optional: mount Host Volume to /acme (pair with group volume "traefik_acme" above, and remove "local/acme:/acme"):
      # volume_mount {
      #   volume      = "traefik_acme"
      #   destination = "/acme"
      #   read_only   = false
      # }

      # Optional: inject NOMAD_TOKEN and DNS-01 credentials from Vault (Role "traefik"):
      # vault {
      #   role = "traefik"
      #   env  = false
      # }
      #
      # template {
      #   destination = "secrets/traefik.env"
      #   env         = true
      #   change_mode = "restart"
      #   data        = <<-EOT
      # {{ with secret "secret/data/apps/traefik" }}
      # nomad_token 需为 Nomad 只读 ACL Client Token：前往「Nomad 集群 → 治理 → ACL Policies」套用“网关服务发现”或“全局只读”模板，再「签发 Client Token」获取 Secret ID
      # NOMAD_TOKEN={{ .Data.data.nomad_token | toJSON }}
      # 阿里云 DNS-01（配合下方 certificatesResolvers.alidns）：
      # ALICLOUD_ACCESS_KEY={{ or .Data.data.ali_key "" | toJSON }}
      # ALICLOUD_SECRET_KEY={{ or .Data.data.ali_secret "" | toJSON }}
      # Cloudflare DNS-01（配合下方 certificatesResolvers.cloudflare）：
      # CF_DNS_API_TOKEN={{ or .Data.data.cf_token "" | toJSON }}
      # {{ end }}
      # EOT
      # }

      template {
        destination = "local/traefik.yml"
        change_mode = "restart"
        data        = <<-EOT
entryPoints:
  web:
    address: ":80"
    # Optional HTTP -> HTTPS redirect:
    # http:
    #   redirections:
    #     entryPoint:
    #       to: websecure
    #       scheme: https
  websecure:
    address: ":443"
  traefik:
    address: ":8080"

ping:
  entryPoint: "traefik"

api:
  dashboard: true
  insecure: true

providers:
  file:
    filename: /etc/traefik/dynamic.yml
    watch: true
  # Optional Nomad service discovery (replace 10.0.0.10 with your Nomad node IP):
  # 若 Nomad 已启用 ACL，请同时开启上方 vault/template 块并配置只读 ACL Client Token (NOMAD_TOKEN)
  # nomad:
  #   exposedByDefault: false
  #   endpoint:
  #     address: "https://10.0.0.10:4646"
  #     tls:
  #       ca: /etc/ssl/nomad-ca.pem

# Optional DNS-01 wildcard certs (uncomment your DNS provider below and matching env vars in secrets/traefik.env):
# certificatesResolvers:
#   # 阿里云 DNS-01（需要 ALICLOUD_ACCESS_KEY / ALICLOUD_SECRET_KEY）：
#   alidns:
#     acme:
#       email: "admin@example.com"
#       storage: /acme/acme.json
#       dnsChallenge:
#         provider: alidns
#         delayBeforeCheck: 15
#   # Cloudflare DNS-01（需要 CF_DNS_API_TOKEN）：
#   cloudflare:
#     acme:
#       email: "admin@example.com"
#       storage: /acme/acme.json
#       dnsChallenge:
#         provider: cloudflare
#         delayBeforeCheck: 15
EOT
      }

      template {
        destination = "local/dynamic.yml"
        change_mode = "noop"
        data        = <<-EOT
http:
  routers: {}
  services: {}
EOT
      }

      resources {
        cpu    = 150
        memory = 128
      }
    }
  }
}
`},{id:"nginx-gateway",label:"Nginx 网关 + Vault 证书",labelEn:"Nginx Gateway + Vault Certs",tags:["Docker","网关","Vault"],tagsEn:["Docker","Gateway","Vault"],desc:"标准 Nginx 反向代理网关，支持 nomadService 动态上游与 Vault 证书 SIGHUP 无缝热加载（无需 Lua 时的轻量首选）",descEn:"Standard Nginx reverse proxy with nomadService dynamic upstreams and Vault cert SIGHUP hot-reload (lightweight alternative to OpenResty)",requires:[{kind:"driver",label:"Docker 驱动",labelEn:"Docker Driver"},{kind:"port",label:"端口 80 / 443",labelEn:"Ports 80 / 443"},{kind:"vault",label:"可选 Vault HTTPS",labelEn:"Optional Vault HTTPS"}],notes:[{title:"按文件维护网关配置",titleEn:"Manage gateway configuration by file",detail:"在「环境与模板」选择对应模板，分别编辑主配置、上游、站点、TLS 和代理参数。新增站点可添加 local/gateway/sites/名称.conf 模板，现有目录挂载与 include 会加载它；修改后先验证并提交 Job。",detailEn:"Select a template in Environment & Templates to edit the main config, upstreams, sites, TLS, or proxy settings. Add sites as local/gateway/sites/name.conf; the directory mount and include load them. Validate and submit the Job after editing.",optional:!0},{title:"可选：启用 HTTPS 与 Vault 证书 SIGHUP 热加载",titleEn:"Optional: Enable HTTPS with Vault cert SIGHUP hot-reload",detail:'在「集群联动」创建 Role "nginx-gateway"（explicit 模式，路径 secret/certs/tls）并点击「应用联动」，通过 acme-cert-sync 或手动在 Vault secret/certs/tls 写入 fullchain 与 privkey，再取消 HCL 中的 vault / cert template 与 local/gateway/sites/default.conf 中的 443 server 注释（取消后体检会自动核对 Role 与密钥）。',detailEn:'Create Role "nginx-gateway" (explicit path secret/certs/tls) in Integrations and apply it, populate fullchain & privkey at secret/certs/tls (via acme-cert-sync or manually), then uncomment the vault, cert templates, and the 443 server block in local/gateway/sites/default.conf.',optional:!0,linkTo:"/integrations",linkLabel:"前往集群联动",linkLabelEn:"Open Integrations"},{title:"可选：启用 nomadService 动态上游",titleEn:"Optional: Enable nomadService dynamic upstream",detail:'取消 local/gateway/upstreams.conf 中的 upstream app_backend 注释并将 "app" 替换为目标后端在 Nomad 注册的 service 名称。',detailEn:'Uncomment upstream app_backend in local/gateway/upstreams.conf and replace "app" with your backend Nomad service name.',optional:!0}],hcl:`job "nginx-gateway" {
  datacenters = ["dc1"]
  type        = "service"

  group "gateway" {
    count          = 1
    shutdown_delay = "5s"
    network {
      port "http" {
        static = 80
        to     = 80
      }
      port "https" {
        static = 443
        to     = 443
      }
    }

    service {
      name     = "nginx-gateway"
      port     = "http"
      provider = "nomad"
      check {
        name     = "http-health"
        type     = "http"
        path     = "/healthz"
        interval = "15s"
        timeout  = "3s"
      }
    }

    task "nginx" {
      driver = "docker"
      config {
        logging {
          type = "json-file"
          config {
            max-file = "2"
            max-size = "1m"
          }
        }
        image   = "nginx:alpine"
        ports   = ["http", "https"]
        volumes = [
          "local/nginx.conf:/etc/nginx/nginx.conf:ro",
          "local/gateway:/etc/nginx/nomad:ro",
        ]
      }

      # Optional HTTPS certs from Vault (Role "nginx-gateway", path secret/certs/tls):
      # vault {
      #   role = "nginx-gateway"
      #   env  = false
      # }
      #
      # template {
      #   destination   = "secrets/cert.pem"
      #   perms         = "0640"
      #   change_mode   = "signal"
      #   change_signal = "SIGHUP"
      #   data          = <<-EOT
      # {{ with secret "secret/data/certs/tls" }}{{ .Data.data.fullchain }}{{ end }}
      # EOT
      # }
      #
      # template {
      #   destination   = "secrets/cert.key"
      #   perms         = "0600"
      #   change_mode   = "signal"
      #   change_signal = "SIGHUP"
      #   data          = <<-EOT
      # {{ with secret "secret/data/certs/tls" }}{{ .Data.data.privkey }}{{ end }}
      # EOT
      # }

      template {
        destination   = "local/nginx.conf"
        change_mode   = "signal"
        change_signal = "SIGHUP"
        data          = <<-EOT
events {
  worker_connections 1024;
}

http {
  include       /etc/nginx/mime.types;
  default_type  application/octet-stream;
  server_tokens off;
  sendfile      on;
  client_max_body_size 100M;

  map $http_upgrade $connection_upgrade {
    default upgrade;
    ""      close;
  }

  include /etc/nginx/nomad/upstreams.conf;
  include /etc/nginx/nomad/sites/*.conf;
}
EOT
      }

      template {
        destination   = "local/gateway/upstreams.conf"
        change_mode   = "signal"
        change_signal = "SIGHUP"
        data          = <<-EOT
  # Optional nomadService dynamic upstream (replace "app" with your service name):
  # upstream app_backend {
  #   server 127.0.0.1:9 down;
  #   {{- range nomadService "app" }}
  #   server {{ .Address }}:{{ .Port }};
  #   {{- end }}
  #   keepalive 16;
  # }
EOT
      }

      template {
        destination   = "local/gateway/sites/default.conf"
        change_mode   = "signal"
        change_signal = "SIGHUP"
        data          = <<-EOT
  server {
    listen 80;
    server_name _;

    location = /healthz {
      access_log off;
      default_type text/plain;
      return 200 "ok
";
    }

    # Optional HTTP -> HTTPS redirect:
    # location / { return 301 https://$host$request_uri; }
    location / {
      default_type text/plain;
      return 200 "NomadDeck Nginx Gateway ready
";
    }
  }

  # Optional HTTPS server (enable with Vault cert templates above):
  # server {
  #   listen 443 ssl http2;
  #   server_name app.example.com;
  #
  #   include /etc/nginx/nomad/tls.conf;
  #
  #   location / {
  #     proxy_pass http://app_backend;
  #     include /etc/nginx/nomad/proxy.conf;
  #   }
  # }
EOT
      }

      template {
        destination   = "local/gateway/tls.conf"
        change_mode   = "signal"
        change_signal = "SIGHUP"
        data          = <<-EOT
ssl_certificate     /secrets/cert.pem;
ssl_certificate_key /secrets/cert.key;
ssl_protocols       TLSv1.2 TLSv1.3;
ssl_session_cache   shared:SSL:10m;
EOT
      }

      template {
        destination   = "local/gateway/proxy.conf"
        change_mode   = "signal"
        change_signal = "SIGHUP"
        data          = <<-EOT
proxy_http_version 1.1;
proxy_set_header Host $host;
proxy_set_header X-Real-IP $remote_addr;
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
proxy_set_header X-Forwarded-Proto https;
proxy_set_header Upgrade $http_upgrade;
proxy_set_header Connection $connection_upgrade;
EOT
      }

      resources {
        cpu    = 100
        memory = 64
      }
    }
  }
}
`},{id:"openresty-gateway",label:"OpenResty 网关 + Lua WAF",labelEn:"OpenResty Gateway + Lua WAF",tags:["Docker","网关","OpenResty","Vault"],tagsEn:["Docker","Gateway","OpenResty","Vault"],desc:"基于 openresty/openresty:alpine，内置 nomadService 动态上游、Lua 敏感路径/404 封禁与 IP/路径白名单、Vault 证书 SIGHUP 热加载",descEn:"OpenResty gateway with nomadService dynamic upstreams, Lua sensitive-path/404 WAF protection with IP & path whitelists, and Vault cert SIGHUP hot-reload",requires:[{kind:"driver",label:"Docker 驱动",labelEn:"Docker Driver"},{kind:"port",label:"端口 80 / 443",labelEn:"Ports 80 / 443"},{kind:"vault",label:"可选 Vault HTTPS",labelEn:"Optional Vault HTTPS"}],notes:[{title:"按文件维护网关配置",titleEn:"Manage gateway configuration by file",detail:"在「环境与模板」选择对应模板，分别编辑主配置、上游、站点、TLS 和代理参数。新增站点可添加 local/gateway/sites/名称.conf 模板，现有目录挂载与 include 会加载它；修改后先验证并提交 Job。",detailEn:"Select a template in Environment & Templates to edit the main config, upstreams, sites, TLS, or proxy settings. Add sites as local/gateway/sites/name.conf; the directory mount and include load them. Validate and submit the Job after editing.",optional:!0},{title:"可选：启用 HTTPS 与 Vault 证书 SIGHUP 热加载",titleEn:"Optional: Enable HTTPS with Vault cert SIGHUP hot-reload",detail:'在「集群联动」创建 Role "openresty-gateway"（explicit 模式，路径 secret/certs/tls）并点击「应用联动」，通过 acme-cert-sync 或手动在 Vault secret/certs/tls 写入 fullchain 与 privkey，再取消 HCL 中的 vault / cert template 与 local/gateway/sites/default.conf 中的 443 server 注释。',detailEn:'Create Role "openresty-gateway" (explicit path secret/certs/tls) in Integrations and apply it, populate fullchain & privkey at secret/certs/tls, then uncomment the vault, cert templates, and the 443 server block in local/gateway/sites/default.conf.',optional:!0,linkTo:"/integrations",linkLabel:"前往集群联动",linkLabelEn:"Open Integrations"},{title:"可选：启用 nomadService 动态上游",titleEn:"Optional: Enable nomadService dynamic upstream",detail:'取消 local/gateway/upstreams.conf 中的 upstream app_backend 注释并将 "app" 替换为目标后端在 Nomad 注册的 service 名称。',detailEn:'Uncomment upstream app_backend in local/gateway/upstreams.conf and replace "app" with your backend Nomad service name.',optional:!0}],hcl:`job "openresty-gateway" {
  datacenters = ["dc1"]
  type        = "service"

  group "gateway" {
    count          = 1
    shutdown_delay = "5s"
    network {
      port "http" {
        static = 80
        to     = 80
      }
      port "https" {
        static = 443
        to     = 443
      }
    }

    service {
      name     = "openresty-gateway"
      port     = "http"
      provider = "nomad"
      check {
        name     = "http-health"
        type     = "http"
        path     = "/healthz"
        interval = "15s"
        timeout  = "3s"
      }
    }

    task "openresty" {
      driver = "docker"
      config {
        logging {
          type = "json-file"
          config {
            max-file = "2"
            max-size = "1m"
          }
        }
        image   = "openresty/openresty:alpine"
        ports   = ["http", "https"]
        volumes = [
          "local/nginx.conf:/usr/local/openresty/nginx/conf/nginx.conf:ro",
          "local/gateway:/usr/local/openresty/nginx/conf/nomad:ro",
          "local/ban-rules.conf:/usr/local/openresty/nginx/conf/ban-rules.conf:ro",
          "local/ban-check.lua:/usr/local/openresty/nginx/conf/ban-check.lua:ro",
          "local/ban-log.lua:/usr/local/openresty/nginx/conf/ban-log.lua:ro",
        ]
      }

      # Optional HTTPS certs from Vault (Role "openresty-gateway", path secret/certs/tls):
      # vault {
      #   role = "openresty-gateway"
      #   env  = false
      # }
      #
      # template {
      #   destination   = "secrets/cert.pem"
      #   perms         = "0640"
      #   change_mode   = "signal"
      #   change_signal = "SIGHUP"
      #   data          = <<-EOT
      # {{ with secret "secret/data/certs/tls" }}{{ .Data.data.fullchain }}{{ end }}
      # EOT
      # }
      #
      # template {
      #   destination   = "secrets/cert.key"
      #   perms         = "0600"
      #   change_mode   = "signal"
      #   change_signal = "SIGHUP"
      #   data          = <<-EOT
      # {{ with secret "secret/data/certs/tls" }}{{ .Data.data.privkey }}{{ end }}
      # EOT
      # }

      template {
        destination   = "local/ban-rules.conf"
        change_mode   = "signal"
        change_signal = "SIGHUP"
        data          = <<-EOT
lua_shared_dict waf_probe_counter 10m;
lua_shared_dict waf_ban_ip 10m;
lua_shared_dict waf_404_counter 10m;

geo $waf_ip_whitelist {
  default 0;
  127.0.0.1 1;
  ::1 1;
  # 添加白名单 IP 或 CIDR，例如:
  # 1.2.3.4 1;
  # 10.1.1.0/24 1;
}

map $uri $waf_path_whitelist {
  default 0;
  /healthz 1;
  # 添加白名单路径（精确匹配直接写路径；前缀/正则用 ~ 或 ~*），例如:
  # /favicon.ico 1;
  # ~^/api/sub2/ 1;
}

map $uri $sensitive_probe_path {
  default "";
  ~*^/\\.env(?:$|[./]) env;
  ~*^/\\.git/config$ git-config;
  ~*^/wp-admin(?:/|$) wp-admin;
  ~*^/wp-login\\.php$ wp-login;
  ~*^/phpmyadmin(?:/|$) phpmyadmin;
  ~*^/(?:jeecg(?:-boot)?/|api/)?jmreport/ jmreport;
  ~*^/api/v1/auto_login$ auto-login;
}
EOT
      }

      template {
        destination   = "local/ban-check.lua"
        change_mode   = "signal"
        change_signal = "SIGHUP"
        data          = <<-EOT
local ip = ngx.var.remote_addr or ""
if ip == "" or ngx.var.waf_ip_whitelist == "1" then
  return
end
local ban = ngx.shared.waf_ban_ip
if ban and ban:get(ip) then
  return ngx.exit(444)
end
if ngx.var.waf_path_whitelist == "1" then
  return
end
local hit = ngx.var.sensitive_probe_path
if hit and hit ~= "" then
  local counter = ngx.shared.waf_probe_counter
  if counter then
    local n = counter:incr(ip, 1, 0, 600)
    if n and n >= 2 and ban then
      ban:set(ip, hit, 3600)
      ngx.log(ngx.WARN, "WAF banned ", ip, " probe=", hit)
    end
  end
  return ngx.exit(444)
end
EOT
      }

      template {
        destination   = "local/ban-log.lua"
        change_mode   = "signal"
        change_signal = "SIGHUP"
        data          = <<-EOT
local WINDOW = 600
local LIMIT = 20
local BAN_SECONDS = 7200

-- 只统计主请求最终返回的 404，跳过白名单路径与白名单 IP。
if ngx.is_subrequest or ngx.status ~= 404 or ngx.var.waf_path_whitelist == "1" then
  return
end
local ip = ngx.var.remote_addr or ""
if ip == "" or ngx.var.waf_ip_whitelist == "1" then
  return
end

local counter = ngx.shared.waf_404_counter
local ban = ngx.shared.waf_ban_ip
if not counter or not ban then
  ngx.log(ngx.ERR, "WAF shared dictionaries are missing")
  return
end
if ban:get(ip) then
  return
end

-- 计数窗口从首次 404 开始，不随后续请求延长。
local n, err = counter:incr(ip, 1, 0, WINDOW)
if not n then
  ngx.log(ngx.ERR, "WAF 404 counter failed: ", err)
  return
end
if n >= LIMIT then
  local ok, ban_err = ban:add(ip, "too-many-404", BAN_SECONDS)
  if ok then
    counter:delete(ip)
    ngx.log(ngx.WARN, "WAF banned ", ip, " reason=too-many-404 count=", n)
  elseif ban_err ~= "exists" then
    ngx.log(ngx.ERR, "WAF ban failed: ", ban_err)
  end
end
EOT
      }

      template {
        destination   = "local/nginx.conf"
        change_mode   = "signal"
        change_signal = "SIGHUP"
        data          = <<-EOT
error_log /dev/stderr warn;

events {
  worker_connections 1024;
}

http {
  include       mime.types;
  default_type  application/octet-stream;
  server_tokens off;
  sendfile      on;
  client_max_body_size 100M;

  map $http_upgrade $connection_upgrade {
    default upgrade;
    ""      close;
  }

  include /usr/local/openresty/nginx/conf/nomad/upstreams.conf;
  include /usr/local/openresty/nginx/conf/nomad/sites/*.conf;

  include /usr/local/openresty/nginx/conf/ban-rules.conf;
  server_rewrite_by_lua_file /usr/local/openresty/nginx/conf/ban-check.lua;
  log_by_lua_file /usr/local/openresty/nginx/conf/ban-log.lua;
}
EOT
      }

      template {
        destination   = "local/gateway/upstreams.conf"
        change_mode   = "signal"
        change_signal = "SIGHUP"
        data          = <<-EOT
  # Optional nomadService dynamic upstream (replace "app" with your service name):
  # upstream app_backend {
  #   server 127.0.0.1:9 down;
  #   {{- range nomadService "app" }}
  #   server {{ .Address }}:{{ .Port }};
  #   {{- end }}
  #   keepalive 16;
  # }
EOT
      }

      template {
        destination   = "local/gateway/sites/default.conf"
        change_mode   = "signal"
        change_signal = "SIGHUP"
        data          = <<-EOT
  server {
    listen 80;
    server_name _;

    # server_rewrite_by_lua_file /usr/local/openresty/nginx/conf/ban-check.lua;

    location = /healthz {
      access_log off;
      default_type text/plain;
      return 200 "ok
";
    }

    location / {
      default_type text/plain;
      return 200 "NomadDeck OpenResty Gateway ready
";
    }
  }

  # Optional HTTPS server (enable with Vault cert templates above):
  # server {
  #   listen 443 ssl http2;
  #   server_name app.example.com;
  #
  #   include /usr/local/openresty/nginx/conf/nomad/tls.conf;
  #
  #   # server_rewrite_by_lua_file /usr/local/openresty/nginx/conf/ban-check.lua;
  #
  #   location / {
  #     proxy_pass http://app_backend;
  #     include /usr/local/openresty/nginx/conf/nomad/proxy.conf;
  #   }
  # }
EOT
      }

      template {
        destination   = "local/gateway/tls.conf"
        change_mode   = "signal"
        change_signal = "SIGHUP"
        data          = <<-EOT
ssl_certificate     /secrets/cert.pem;
ssl_certificate_key /secrets/cert.key;
ssl_protocols       TLSv1.2 TLSv1.3;
ssl_session_cache   shared:SSL:10m;
EOT
      }

      template {
        destination   = "local/gateway/proxy.conf"
        change_mode   = "signal"
        change_signal = "SIGHUP"
        data          = <<-EOT
proxy_http_version 1.1;
proxy_set_header Host $host;
proxy_set_header X-Real-IP $remote_addr;
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
proxy_set_header X-Forwarded-Proto https;
proxy_set_header Upgrade $http_upgrade;
proxy_set_header Connection $connection_upgrade;
EOT
      }

      resources {
        cpu    = 120
        memory = 96
      }
    }
  }
}
`},{id:"acme-cert-sync",label:"ACME 证书自动续期 (Vault 同步)",labelEn:"ACME Cert Renewal (Vault Sync)",tags:["Docker","证书","Vault","定时任务"],tagsEn:["Docker","TLS","Vault","Periodic"],desc:"需先配置 acme-cert-sync 读写 Role 与 secret/certs/dns，定时续期通配符证书并推送 Vault KV 触发网关 SIGHUP 热加载",descEn:"Requires acme-cert-sync read/write Role & secret/certs/dns; renews wildcard certs on schedule and pushes to Vault KV for gateway SIGHUP reload",requires:[{kind:"driver",label:"Docker 驱动",labelEn:"Docker Driver"},{kind:"vault",label:"Role: acme-cert-sync (读写)",labelEn:"Role: acme-cert-sync (R/W)"},{kind:"vault",label:"KV: secret/certs/dns",labelEn:"KV: secret/certs/dns"},{kind:"network",label:"外网访问 ACME / DNS API",labelEn:"Internet: ACME & DNS API"}],notes:[{title:"DNS 服务商配置",titleEn:"DNS provider configuration",detail:"在 Vault 的 secret/certs/dns 中设置 dns_provider。阿里云填 dns_ali，并填写 ali_key 和 ali_secret。Cloudflare 填 dns_cf，并填写有 Zone:DNS:Edit 权限的 cf_token。留空默认使用 dns_ali。",detailEn:"Set dns_provider in Vault at secret/certs/dns. For Alibaba Cloud, use dns_ali and set ali_key and ali_secret. For Cloudflare, use dns_cf and set cf_token with Zone:DNS:Edit permission. The default is dns_ali.",optional:!1},{title:"外网连通性与持久化建议",titleEn:"Internet access & state persistence",detail:"容器需能访问外网 Alpine APK 源、ACME CA（Let's Encrypt 等）与 DNS 服务商 API；生产环境建议将 /acme.sh 挂载到 Host Volume，避免重调度重复签发。",detailEn:"Container requires outbound access to Alpine APK repos, ACME CA, and your DNS provider API. Mount /acme.sh on a Host Volume in production to avoid re-issuing on reschedule.",optional:!1},{title:"自定义读写 Policy 说明",titleEn:"Custom read/write Policy note",detail:"任务需读取 secret/data/certs/dns 并写入 secret/data/certs/tls（create/update/read）；点击下方体检项中的「一键创建并应用 Role」会自动生成完整自定义 Policy HCL。",detailEn:'Reads secret/data/certs/dns and writes secret/data/certs/tls (create/update/read). Clicking "Create & Apply Role" in the preflight panel auto-generates the required custom Policy HCL.',optional:!1,linkTo:"/integrations",linkLabel:"查看集群联动",linkLabelEn:"View Integrations"}],secretHints:{domain:{placeholder:"例：*.example.com",placeholderEn:"e.g. *.example.com",hint:"主证书域名",hintEn:"Primary certificate domain"},vault_addr:{placeholder:"例：https://10.0.0.10:8200",placeholderEn:"e.g. https://10.0.0.10:8200",hint:"可在「Vault 集群 → 集群状态详情」查看",hintEn:"Find under Vault Cluster -> Status"},dns_provider:{defaultValue:"dns_ali",placeholder:"例：dns_ali / dns_cf",placeholderEn:"e.g. dns_ali / dns_cf",hint:"阿里云填 dns_ali，Cloudflare 填 dns_cf",hintEn:"dns_ali for Aliyun, dns_cf for Cloudflare"},ali_key:{secret:!0,placeholder:"阿里云 AccessKey ID",placeholderEn:"Alibaba Cloud AccessKey ID",hint:"dns_ali 时填写",hintEn:"Required for dns_ali"},ali_secret:{secret:!0,placeholder:"阿里云 AccessKey Secret",placeholderEn:"Alibaba Cloud AccessKey Secret",hint:"dns_ali 时填写",hintEn:"Required for dns_ali"},cf_token:{secret:!0,placeholder:"Cloudflare DNS API Token",placeholderEn:"Cloudflare DNS API Token",hint:"dns_cf 时填写 (Zone:DNS:Edit)",hintEn:"Required for dns_cf (Zone:DNS:Edit)"},cf_account_id:{placeholder:"Cloudflare Account ID（可选）",placeholderEn:"Cloudflare Account ID (optional)",hint:"仅单 Zone 窄权限 Token 需要时填写",hintEn:"Optional for scoped Cloudflare tokens"},cf_zone_id:{placeholder:"Cloudflare Zone ID（可选）",placeholderEn:"Cloudflare Zone ID (optional)",hint:"仅单 Zone 窄权限 Token 需要时填写",hintEn:"Optional for scoped Cloudflare tokens"},acme_ca:{defaultValue:"letsencrypt",placeholder:"默认：letsencrypt",placeholderEn:"Default: letsencrypt"},acme_email:{placeholder:"例：admin@example.com",placeholderEn:"e.g. admin@example.com"},alt_domains:{placeholder:"例：example.com",placeholderEn:"e.g. example.com",hint:"逗号分隔的附加 SAN 域名",hintEn:"Comma-separated SAN domains"},vault_kv_path:{defaultValue:"secret/data/certs/tls",placeholder:"默认：secret/data/certs/tls",placeholderEn:"Default: secret/data/certs/tls"},vault_skip_verify:{defaultValue:"false",placeholder:"默认：false",placeholderEn:"Default: false"}},hcl:`job "acme-cert-sync" {
  datacenters = ["dc1"]
  type        = "batch"

  periodic {
    crons            = ["0 2 * * *"]
    prohibit_overlap = true
    time_zone        = "Asia/Shanghai"
  }

  group "acme" {
    count = 1

    ephemeral_disk {
      size   = 128
      sticky = true
    }

    task "renew" {
      driver = "docker"
      config {
        logging {
          type = "json-file"
          config {
            max-file = "2"
            max-size = "1m"
          }
        }
        image      = "neilpang/acme.sh:latest"
        entrypoint = ["/bin/sh"]
        args       = ["/local/sync.sh"]
        volumes = [
          "local/acme-home:/acme.sh",
          # Mount the Vault CA to verify HTTPS when uploading certificates to Vault.
          "/opt/nomad-deck/nomad/etc/nomad.d/tls/vault-ca.crt:/etc/ssl/vault-ca.crt:ro",
        ]
      }

      vault {
        role = "acme-cert-sync"
        env  = true
      }

      # secret/certs/dns 中的域名配置示例：
      # domain = "*.example.com"：主申请域名，覆盖 www.example.com、api.example.com 等一级子域名。
      # alt_domains = "example.com"：追加到同一张证书，补上通配符不覆盖的 example.com。
      # 多个附加域名用英文逗号分隔，如 "example.com,*.api.example.com"；没有则留空。
      # dns_provider defaults to dns_ali (Alibaba Cloud). Set ali_key and ali_secret for dns_ali.
      # For Cloudflare, set dns_provider to dns_cf and set cf_token with Zone:DNS:Edit permission.
      template {
        destination = "secrets/acme.env"
        env         = true
        change_mode = "noop"
        data        = <<-EOT
{{ with secret "secret/data/certs/dns" }}
DOMAIN={{ .Data.data.domain | toJSON }}
ALT_DOMAINS={{ or .Data.data.alt_domains "" | toJSON }}
DNS_PROVIDER={{ or .Data.data.dns_provider "dns_ali" | toJSON }}
ACME_CA={{ or .Data.data.acme_ca "letsencrypt" | toJSON }}
ACME_EMAIL={{ or .Data.data.acme_email "" | toJSON }}
VAULT_ADDR={{ .Data.data.vault_addr | toJSON }}
VAULT_KV_PATH={{ or .Data.data.vault_kv_path "secret/data/certs/tls" | toJSON }}
VAULT_SKIP_VERIFY={{ or .Data.data.vault_skip_verify "false" | toJSON }}
Ali_Key={{ or .Data.data.ali_key "" | toJSON }}
Ali_Secret={{ or .Data.data.ali_secret "" | toJSON }}
CF_Token={{ or .Data.data.cf_token "" | toJSON }}
CF_Account_ID={{ or .Data.data.cf_account_id "" | toJSON }}
CF_Zone_ID={{ or .Data.data.cf_zone_id "" | toJSON }}
{{ end }}
EOT
      }

      template {
        destination = "secrets/vault-ca.crt"
        perms       = "0644"
        change_mode = "noop"
        data        = <<-EOT
{{ with secret "secret/data/certs/dns" }}{{ or .Data.data.vault_cacert "" }}{{ end }}
EOT
      }

      template {
        destination = "local/sync.sh"
        perms       = "0755"
        change_mode = "noop"
        data        = <<-EOT
#!/bin/sh
set -eu

command -v curl >/dev/null 2>&1 || apk add --no-cache curl >/dev/null

if [ -z "$DOMAIN" ] || [ -z "$VAULT_ADDR" ]; then
  echo "missing DOMAIN or VAULT_ADDR in secret/data/certs/dns" >&2
  exit 1
fi

export HOME=/acme.sh
CERT_DIR="/acme.sh/$DOMAIN""_ecc"
OUT_DIR="/acme.sh/out/$DOMAIN"
mkdir -p "$OUT_DIR"

ISSUED=0
if [ -f "$CERT_DIR/$DOMAIN.cer" ]; then
  acme.sh --renew -d "$DOMAIN" --ecc --home /acme.sh || ISSUED=$?
  # acme.sh exit code 2 means cert is not due for renewal yet
  if [ "$ISSUED" -ne 0 ] && [ "$ISSUED" -ne 2 ]; then
    exit "$ISSUED"
  fi
else
  ARGS="--issue -d $DOMAIN --dns $DNS_PROVIDER --server $ACME_CA --home /acme.sh"
  if [ -n "$ALT_DOMAINS" ]; then
    for d in $(echo "$ALT_DOMAINS" | tr ',' ' '); do
      ARGS="$ARGS -d $d"
    done
  fi
  if [ -n "$ACME_EMAIL" ]; then
    acme.sh --register-account -m "$ACME_EMAIL" --server "$ACME_CA" --home /acme.sh || true
  fi
  # shellcheck disable=SC2086
  acme.sh $ARGS
fi

acme.sh --install-cert -d "$DOMAIN" --ecc --home /acme.sh \\
  --fullchain-file "$OUT_DIR/fullchain.pem" \\
  --key-file "$OUT_DIR/privkey.pem"

esc_pem() {
  awk '{printf "%s\\\\n", $0}' "$1" | sed 's/"/\\\\"/g'
}

FULLCHAIN_JSON="$(esc_pem "$OUT_DIR/fullchain.pem")"
PRIVKEY_JSON="$(esc_pem "$OUT_DIR/privkey.pem")"

# 自定义 CA 仅含模板换行或空白时，回退到挂载的 CA。
CURL_TLS=""
if [ "$VAULT_SKIP_VERIFY" = "true" ]; then
  CURL_TLS="-k"
elif [ -s /secrets/vault-ca.crt ] && grep -q '[^[:space:]]' /secrets/vault-ca.crt; then
  CURL_TLS="--cacert /secrets/vault-ca.crt"
elif [ -s /etc/ssl/vault-ca.crt ]; then
  CURL_TLS="--cacert /etc/ssl/vault-ca.crt"
fi

BASE_URL=$(printf '%s' "$VAULT_ADDR" | sed 's:/*$::')
KV_PATH=$(printf '%s' "$VAULT_KV_PATH" | sed 's:^/*::')

# shellcheck disable=SC2086
curl -fsS $CURL_TLS \\
  -X POST \\
  -H "X-Vault-Token: $VAULT_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d "{\\"data\\":{\\"domain\\":\\"$DOMAIN\\",\\"fullchain\\":\\"$FULLCHAIN_JSON\\",\\"privkey\\":\\"$PRIVKEY_JSON\\"}}" \\
  "$BASE_URL/v1/$KV_PATH" >/dev/null

echo "Synced certificate for $DOMAIN to $VAULT_KV_PATH"
EOT
      }

      resources {
        cpu    = 100
        memory = 128
      }
    }
  }
}
`},{id:"postgres",label:"PostgreSQL + Vault 密钥",labelEn:"PostgreSQL + Vault Secrets",tags:["Docker","Vault","数据库"],tagsEn:["Docker","Vault","Database"],desc:"自动从 Vault 注入 0600 密码文件与账号环境变量（支持体检面板一键补齐 Role 与密钥）",descEn:"Injects 0600 password file & credentials from Vault (supports one-click Role & secret setup in preflight)",requires:[{kind:"driver",label:"Docker 驱动",labelEn:"Docker Driver"},{kind:"port",label:"端口 5432",labelEn:"Port 5432"},{kind:"vault",label:"Role: postgres",labelEn:"Role: postgres"},{kind:"vault",label:"KV: secret/apps/postgres",labelEn:"KV: secret/apps/postgres"}],notes:[{title:"生产数据持久化建议",titleEn:"Persist database storage in production",detail:"示例使用 sticky ephemeral_disk，数据保留在当前 Allocation；生产环境建议替换为 Host Volume 或 CSI 持久卷并定期备份。",detailEn:"Uses a sticky ephemeral_disk for quick starts; switch to a Host Volume or CSI volume with backups for production.",optional:!1}],secretHints:{username:{defaultValue:"postgres",placeholder:"默认：postgres",placeholderEn:"Default: postgres"},password:{secret:!0,placeholder:"强密码（可点右侧随机生成）",placeholderEn:"Strong password (or click generate)"},database:{defaultValue:"app",placeholder:"默认：app",placeholderEn:"Default: app"}},hcl:`job "postgres" {
  datacenters = ["dc1"]
  type        = "service"

  group "database" {
    count          = 1
    shutdown_delay = "5s"
    network {
      port "db" {
        static = 5432
        to     = 5432
      }
    }

    ephemeral_disk {
      size   = 1024
      sticky = true
    }

    service {
      name     = "postgres"
      port     = "db"
      provider = "nomad"
      check {
        name     = "tcp-postgres"
        type     = "tcp"
        interval = "15s"
        timeout  = "3s"
      }
    }

    task "postgres" {
      driver = "docker"
      config {
        logging {
          type = "json-file"
          config {
            max-file = "2"
            max-size = "1m"
          }
        }
        image   = "postgres:17-bookworm"
        ports   = ["db"]
        volumes = ["local/pgdata:/var/lib/postgresql/data"]
      }

      vault {
        role = "postgres"
        env  = false
      }

      env {
        POSTGRES_PASSWORD_FILE = "/secrets/postgres-password"
      }

      template {
        destination = "secrets/postgres-password"
        perms       = "0600"
        change_mode = "noop"
        data        = <<-EOT
{{ with secret "secret/data/apps/postgres" }}{{ .Data.data.password }}{{ end }}
EOT
      }

      template {
        destination = "secrets/postgres.env"
        env         = true
        data        = <<-EOT
{{ with secret "secret/data/apps/postgres" }}
POSTGRES_USER={{ .Data.data.username | toJSON }}
POSTGRES_DB={{ .Data.data.database | toJSON }}
{{ end }}
EOT
      }

      resources {
        cpu    = 200
        memory = 256
      }
    }
  }
}
`},{id:"mysql",label:"MySQL 8 + Vault 密钥",labelEn:"MySQL 8 + Vault Secrets",tags:["Docker","Vault","数据库"],tagsEn:["Docker","Vault","Database"],desc:"自动从 Vault 注入 0600 密码文件与业务库账号（支持体检面板一键补齐 Role 与密钥）",descEn:"Injects 0600 root & user password files from Vault (supports one-click Role & secret setup in preflight)",requires:[{kind:"driver",label:"Docker 驱动",labelEn:"Docker Driver"},{kind:"port",label:"端口 3306",labelEn:"Port 3306"},{kind:"vault",label:"Role: mysql",labelEn:"Role: mysql"},{kind:"vault",label:"KV: secret/apps/mysql",labelEn:"KV: secret/apps/mysql"}],notes:[{title:"生产数据持久化建议",titleEn:"Persist database storage in production",detail:"示例使用 sticky ephemeral_disk；生产环境建议改用 Host Volume 或 CSI 持久卷。",detailEn:"Uses a sticky ephemeral_disk by default; switch to a Host Volume or CSI volume for production.",optional:!1}],secretHints:{root_password:{secret:!0,placeholder:"Root 强密码",placeholderEn:"Strong root password"},username:{defaultValue:"app",placeholder:"默认：app",placeholderEn:"Default: app"},password:{secret:!0,placeholder:"业务用户强密码",placeholderEn:"Strong app password"},database:{defaultValue:"app",placeholder:"默认：app",placeholderEn:"Default: app"}},hcl:`job "mysql" {
  datacenters = ["dc1"]
  type        = "service"

  group "database" {
    count          = 1
    shutdown_delay = "5s"
    network {
      port "db" {
        static = 3306
        to     = 3306
      }
    }

    ephemeral_disk {
      size   = 2048
      sticky = true
    }

    service {
      name     = "mysql"
      port     = "db"
      provider = "nomad"
      check {
        name     = "tcp-mysql"
        type     = "tcp"
        interval = "15s"
        timeout  = "3s"
      }
    }

    task "mysql" {
      driver = "docker"
      config {
        logging {
          type = "json-file"
          config {
            max-file = "2"
            max-size = "1m"
          }
        }
        image   = "mysql:8.4"
        ports   = ["db"]
        volumes = ["local/mysql:/var/lib/mysql"]
      }

      vault {
        role = "mysql"
        env  = false
      }

      env {
        MYSQL_ROOT_PASSWORD_FILE = "/secrets/mysql-root-password"
        MYSQL_PASSWORD_FILE      = "/secrets/mysql-password"
      }

      template {
        destination = "secrets/mysql-root-password"
        perms       = "0600"
        change_mode = "noop"
        data        = <<-EOT
{{ with secret "secret/data/apps/mysql" }}{{ .Data.data.root_password }}{{ end }}
EOT
      }

      template {
        destination = "secrets/mysql-password"
        perms       = "0600"
        change_mode = "noop"
        data        = <<-EOT
{{ with secret "secret/data/apps/mysql" }}{{ .Data.data.password }}{{ end }}
EOT
      }

      template {
        destination = "secrets/mysql.env"
        env         = true
        data        = <<-EOT
{{ with secret "secret/data/apps/mysql" }}
MYSQL_USER={{ .Data.data.username | toJSON }}
MYSQL_DATABASE={{ .Data.data.database | toJSON }}
{{ end }}
EOT
      }

      resources {
        cpu    = 300
        memory = 512
      }
    }
  }
}
`},{id:"redis",label:"Redis + Vault 密钥",labelEn:"Redis + Vault Secrets",tags:["Docker","Vault","缓存"],tagsEn:["Docker","Vault","Cache"],desc:"通过 0600 内存配置文件安全注入 requirepass（支持体检面板一键补齐 Role 与密钥）",descEn:"Injects requirepass safely from a 0600 Vault tmpfs config file (supports one-click Role & secret setup in preflight)",requires:[{kind:"driver",label:"Docker 驱动",labelEn:"Docker Driver"},{kind:"port",label:"端口 6379",labelEn:"Port 6379"},{kind:"vault",label:"Role: redis",labelEn:"Role: redis"},{kind:"vault",label:"KV: secret/apps/redis",labelEn:"KV: secret/apps/redis"}],notes:[{title:"示例存储与维护边界",titleEn:"Example storage and maintenance limits",detail:"AOF 写入当前 Allocation 临时盘 /alloc/data，不保证跨节点持久化。单副本和静态端口可能造成维护中断。长期保存数据时，先在节点插件与配置创建 Host Volume，再在编排器声明卷并挂载到 /alloc/data；跨节点存储使用 CSI，维护前核对访问模式、备份和恢复。",detailEn:"AOF uses the allocation ephemeral disk at /alloc/data; cross-node persistence is not guaranteed. A single replica and static port may interrupt maintenance. Configure a Host Volume in node settings, declare and mount it at /alloc/data in the composer; use CSI for cross-node storage and verify access modes, backups and recovery.",linkTo:"/nomad?tab=ops&sub=config",linkLabel:"配置持久存储",linkLabelEn:"Configure persistent storage"}],secretHints:{password:{secret:!0,placeholder:"Redis 访问密码",placeholderEn:"Redis requirepass password"}},hcl:String.raw`job "redis" {
  datacenters = ["dc1"]
  type        = "service"

  group "cache" {
    count          = 1
    shutdown_delay = "5s"
    network {
      port "redis" {
        static = 6379
        to     = 6379
      }
    }

    # 示例临时盘不保证跨节点持久化；AOF 仅写入当前 Allocation 的 /alloc/data。
    # 长期存储：在「Nomad 集群 → 节点插件与配置」创建 Host Volume，
    # 在编排器「声明卷」引用该卷并通过 volume_mount 挂载至 /alloc/data；
    # 跨节点共享存储请使用 CSI，并验证访问模式、备份和恢复。
    ephemeral_disk {
      size   = 512
      sticky = true
    }

    task "redis" {
      driver = "docker"
      config {
        logging {
          type = "json-file"
          config {
            max-file = "2"
            max-size = "1m"
          }
        }
        image      = "redis:7-alpine"
        ports      = ["redis"]
        args = [
          "redis-server",
          "--bind", "0.0.0.0",
          "--port", "6379",
          "--appendonly", "yes",
          "--dir", "/alloc/data",
          "--include", "/secrets/redis-auth.conf"
        ]
      }

      vault {
        role = "redis"
        env  = false
      }

      template {
        destination = "secrets/redis-auth.conf"
        perms       = "0600"
        # 与官方 Alpine 镜像的 redis 用户匹配，允许读取 0600 配置文件。
        uid         = 999
        gid         = 1000
        change_mode = "restart"
        data        = <<-EOT
{{ with secret "secret/data/apps/redis" }}requirepass "{{ .Data.data.password | replaceAll "\\" "\\\\" | replaceAll "\"" "\\\"" | replaceAll "\n" "\\n" | replaceAll "\r" "\\r" }}"{{ end }}
EOT
      }

      resources {
        cpu    = 150
        memory = 128
      }
      service {
        name         = "redis"
        port         = "redis"
        provider     = "nomad"
        address_mode = "driver"
        check {
          type     = "tcp"
          interval = "10s"
          timeout  = "2s"
        }
      }
    }
    restart {
      attempts = 3
      interval = "10m"
      delay    = "15s"
      mode     = "fail"
    }
  }
}
`},{id:"rabbitmq",label:"RabbitMQ + Vault 密钥",labelEn:"RabbitMQ + Vault Secrets",tags:["Docker","Vault","消息队列"],tagsEn:["Docker","Vault","Message Queue"],desc:"含 AMQP (5672) 与 Web 管理面板 (15672)，账号密码由 Vault 注入（支持体检面板一键补齐）",descEn:"Exposes AMQP (5672) & Web UI (15672) with Vault-injected credentials (supports one-click setup in preflight)",requires:[{kind:"driver",label:"Docker 驱动",labelEn:"Docker Driver"},{kind:"port",label:"端口 5672 / 15672",labelEn:"Ports 5672 / 15672"},{kind:"vault",label:"Role: rabbitmq",labelEn:"Role: rabbitmq"},{kind:"vault",label:"KV: secret/apps/rabbitmq",labelEn:"KV: secret/apps/rabbitmq"}],secretHints:{username:{defaultValue:"admin",placeholder:"默认：admin",placeholderEn:"Default: admin"},password:{secret:!0,placeholder:"管理账号强密码",placeholderEn:"Strong RabbitMQ password"}},hcl:`job "rabbitmq" {
  datacenters = ["dc1"]
  type        = "service"

  group "mq" {
    count          = 1
    shutdown_delay = "5s"
    network {
      port "amqp" {
        static = 5672
        to     = 5672
      }
      port "mgmt" {
        static = 15672
        to     = 15672
      }
    }

    ephemeral_disk {
      size   = 1024
      sticky = true
    }

    service {
      name     = "rabbitmq"
      port     = "amqp"
      provider = "nomad"
      check {
        name     = "tcp-amqp"
        type     = "tcp"
        interval = "15s"
        timeout  = "3s"
      }
    }

    task "rabbitmq" {
      driver = "docker"
      config {
        logging {
          type = "json-file"
          config {
            max-file = "2"
            max-size = "1m"
          }
        }
        image   = "rabbitmq:3.13-management-alpine"
        ports   = ["amqp", "mgmt"]
        volumes = ["local/rabbitmq:/var/lib/rabbitmq"]
      }

      vault {
        role = "rabbitmq"
        env  = false
      }

      template {
        destination = "secrets/rabbitmq.env"
        env         = true
        change_mode = "restart"
        data        = <<-EOT
{{ with secret "secret/data/apps/rabbitmq" }}
RABBITMQ_DEFAULT_USER={{ .Data.data.username | toJSON }}
RABBITMQ_DEFAULT_PASS={{ .Data.data.password | toJSON }}
{{ end }}
EOT
      }

      resources {
        cpu    = 250
        memory = 384
      }
    }
  }
}
`},{id:"rocketmq",label:"RocketMQ 单机服务",labelEn:"RocketMQ Single-Node",tags:["Docker","消息队列"],tagsEn:["Docker","Message Queue"],desc:"同 Group 协同运行 NameServer (9876) 与 Broker (10911)，内建 broker.conf 模板与持久化存储目录",descEn:"Runs NameServer (9876) and Broker (10911) together with a built-in broker.conf template and persistent disk",requires:[{kind:"driver",label:"Docker 驱动",labelEn:"Docker Driver"},{kind:"port",label:"端口 9876 / 10909-10912",labelEn:"Ports 9876 / 10909-10912"},{kind:"network",label:"节点 IP 直连 & ≥1.2G 内存",labelEn:"Direct Node IP & >=1.2G RAM"}],notes:[{title:"资源与网络直连要求",titleEn:"Resource & client network requirements",detail:"同 Group 两个 Task 共需至少 500 MHz CPU 与 1152 MiB 内存；brokerIP1 使用 NOMAD_IP_broker，需确保生产者/消费者可直连该节点 IP。",detailEn:"Requires at least 500 MHz CPU and 1152 MiB RAM on one node. brokerIP1 advertises NOMAD_IP_broker, so producers and consumers must reach that node IP.",optional:!1}],hcl:`job "rocketmq" {
  datacenters = ["dc1"]
  type        = "service"

  group "rocketmq" {
    count          = 1
    shutdown_delay = "5s"
    network {
      port "namesrv" {
        static = 9876
        to     = 9876
      }
      port "vip" {
        static = 10909
        to     = 10909
      }
      port "broker" {
        static = 10911
        to     = 10911
      }
      port "fast" {
        static = 10912
        to     = 10912
      }
    }

    ephemeral_disk {
      size   = 2048
      sticky = true
    }

    service {
      name     = "rocketmq-namesrv"
      port     = "namesrv"
      provider = "nomad"
      check {
        name     = "tcp-namesrv"
        type     = "tcp"
        interval = "15s"
        timeout  = "3s"
      }
    }

    # Broker 以 rocketmq 用户运行，先准备共享存储目录的所有权。
    task "prepare-data" {
      lifecycle {
        hook    = "prestart"
        sidecar = false
      }
      driver = "docker"
      config {
        logging {
          type = "json-file"
          config {
            max-file = "2"
            max-size = "1m"
          }
        }
        image   = "busybox:1.37.0"
        command = "/bin/sh"
        args    = ["-ec", "chown 3000:3000 /data && chmod 0750 /data"]
        volumes = ["../alloc/data/rocketmq:/data"]
      }
      resources {
        cpu    = 10
        memory = 32
      }
    }

    task "namesrv" {
      driver = "docker"
      config {
        logging {
          type = "json-file"
          config {
            max-file = "2"
            max-size = "1m"
          }
        }
        image   = "apache/rocketmq:5.3.1"
        ports   = ["namesrv"]
        command = "sh"
        args    = ["mqnamesrv"]
      }

      env {
        JAVA_OPT_EXT = "-Xms128m -Xmx256m"
      }

      resources {
        cpu    = 200
        memory = 384
      }
    }

    task "broker" {
      driver = "docker"
      config {
        logging {
          type = "json-file"
          config {
            max-file = "2"
            max-size = "1m"
          }
        }
        image   = "apache/rocketmq:5.3.1"
        ports   = ["vip", "broker", "fast"]
        command = "sh"
        args    = ["mqbroker", "-n", "\${NOMAD_ADDR_namesrv}", "-c", "/etc/rocketmq/broker.conf"]
        volumes = [
          "local/broker.conf:/etc/rocketmq/broker.conf",
          "../alloc/data/rocketmq:/home/rocketmq/store",
        ]
      }

      env {
        JAVA_OPT_EXT = "-Xms256m -Xmx512m -Xmn128m"
      }

      template {
        destination = "local/broker.conf"
        change_mode = "restart"
        data        = <<-EOT
brokerClusterName = DefaultCluster
brokerName = broker-a
brokerId = 0
deleteWhen = 04
fileReservedTime = 48
brokerRole = ASYNC_MASTER
flushDiskType = ASYNC_FLUSH
brokerIP1 = {{ env "NOMAD_IP_broker" }}
EOT
      }

      resources {
        cpu    = 300
        memory = 768
      }
    }
  }
}
`},{id:"prometheus",label:"Prometheus 指标采集",labelEn:"Prometheus Metrics",tags:["Docker","监控"],tagsEn:["Docker","Monitoring"],desc:"时序指标采集与告警引擎，内置 prometheus.yml 模板（含 Nomad Telemetry 抓取示例）与 9090 端口",descEn:"Time-series metrics & alerting engine with built-in prometheus.yml template (including Nomad Telemetry) on port 9090",requires:[{kind:"driver",label:"Docker 驱动",labelEn:"Docker Driver"},{kind:"port",label:"端口 9090",labelEn:"Port 9090"}],notes:[{title:"可选：采集 Nomad 集群 Prometheus 指标",titleEn:"Optional: Scrape Nomad Telemetry metrics",detail:'先在「Nomad 集群 → 集群运维 → 集群配置 → 运行指标采集」勾选 prometheus_metrics；若启用了 ACL，在「治理 → ACL Policies」建含 agent { policy = "read" } 的策略并「签发 Client Token」填入 bearer_token；若启用了 TLS，挂载 /opt/nomad-deck/nomad/etc/nomad.d/tls/ca.pem 并配置 scheme: https。',detailEn:'Enable prometheus_metrics under Nomad Cluster -> Cluster Ops -> Cluster Config -> Telemetry. If ACL is enabled, create a Policy with agent { policy = "read" } and issue a Client Token for bearer_token; if TLS is enabled, mount the Nomad CA and set scheme: https.',optional:!0,linkTo:"/nomad?tab=ops&sub=config",linkLabel:"前往 Nomad 集群配置",linkLabelEn:"Open Nomad Cluster Config"}],hcl:`job "prometheus" {
  datacenters = ["dc1"]
  type        = "service"

  group "monitoring" {
    count          = 1
    shutdown_delay = "5s"
    network {
      port "http" {
        static = 9090
        to     = 9090
      }
    }

    ephemeral_disk {
      size   = 2048
      sticky = true
    }

    service {
      name     = "prometheus"
      port     = "http"
      provider = "nomad"
      check {
        name     = "healthy"
        type     = "http"
        path     = "/-/healthy"
        interval = "15s"
        timeout  = "3s"
      }
    }

    # 初始化共享数据目录权限，主服务保持镜像默认的非 root 用户。
    task "prepare-data" {
      lifecycle {
        hook    = "prestart"
        sidecar = false
      }
      driver = "docker"
      config {
        logging {
          type = "json-file"
          config {
            max-file = "2"
            max-size = "1m"
          }
        }
        image   = "busybox:1.37.0"
        command = "/bin/sh"
        args    = ["-ec", "chown 65534:65534 /data && chmod 0750 /data"]
        volumes = ["../alloc/data/prometheus:/data"]
      }
      resources {
        cpu    = 10
        memory = 32
      }
    }

    task "prometheus" {
      driver = "docker"
      config {
        logging {
          type = "json-file"
          config {
            max-file = "2"
            max-size = "1m"
          }
        }
        image = "prom/prometheus:v3.0.1"
        ports = ["http"]
        args  = [
          "--config.file=/etc/prometheus/prometheus.yml",
          "--storage.tsdb.path=/prometheus",
          "--storage.tsdb.retention.time=15d",
          "--web.enable-lifecycle",
        ]
        volumes = [
          "local/prometheus.yml:/etc/prometheus/prometheus.yml",
          "../alloc/data/prometheus:/prometheus",
        ]
      }

      template {
        destination   = "local/prometheus.yml"
        change_mode   = "signal"
        change_signal = "SIGHUP"
        data          = <<-EOT
global:
  scrape_interval: 15s

scrape_configs:
  - job_name: "prometheus"
    static_configs:
      - targets: ["localhost:9090"]

  # Optional Nomad telemetry scrape target (replace 10.0.0.10 with your Nomad node IP):
  # - job_name: "nomad"
  #   metrics_path: "/v1/metrics"
  #   params:
  #     format: ["prometheus"]
  #   # scheme: https
  #   # tls_config:
  #   #   ca_file: /etc/ssl/nomad-ca.pem
  #   # bearer_token: "<Nomad Client Token with agent read policy>"
  #   static_configs:
  #     - targets: ["10.0.0.10:4646"]
EOT
      }

      resources {
        cpu    = 200
        memory = 512
      }
    }
  }
}
`},{id:"grafana",label:"Grafana + Vault 密钥",labelEn:"Grafana + Vault Secrets",tags:["Docker","Vault","监控"],tagsEn:["Docker","Vault","Monitoring"],desc:"管理员账号密码由 Vault 注入（支持体检面板一键补齐），可配合系统设置中的 Grafana 跳转链接使用",descEn:"Injects admin credentials from Vault (supports one-click setup in preflight); pairs with System Settings Grafana URL",requires:[{kind:"driver",label:"Docker 驱动",labelEn:"Docker Driver"},{kind:"port",label:"端口 3000",labelEn:"Port 3000"},{kind:"vault",label:"Role: grafana",labelEn:"Role: grafana"},{kind:"vault",label:"KV: secret/apps/grafana",labelEn:"KV: secret/apps/grafana"}],notes:[{title:"可选：配置控制台快捷跳转链接",titleEn:"Optional: Configure quick link in System Settings",detail:"运行后可在「系统设置 → 集群与快照 → Grafana 跳转链接模板」填入 Grafana 地址，方便在总览与监控页面一键跳转。",detailEn:"Set the Grafana URL template under System Settings to enable quick links from cluster monitoring views.",optional:!0,linkTo:"/settings",linkLabel:"前往系统设置",linkLabelEn:"Open Settings"}],secretHints:{admin_user:{defaultValue:"admin",placeholder:"默认：admin",placeholderEn:"Default: admin"},admin_password:{secret:!0,placeholder:"管理员强密码",placeholderEn:"Strong admin password"}},hcl:`job "grafana" {
  datacenters = ["dc1"]
  type        = "service"

  group "dashboard" {
    count          = 1
    shutdown_delay = "5s"
    network {
      port "http" {
        static = 3000
        to     = 3000
      }
    }

    ephemeral_disk {
      size   = 512
      sticky = true
    }

    service {
      name     = "grafana"
      port     = "http"
      provider = "nomad"
      check {
        name     = "api-health"
        type     = "http"
        path     = "/api/health"
        interval = "15s"
        timeout  = "3s"
      }
    }

    # 初始化共享数据目录权限，主服务保持镜像默认的非 root 用户。
    task "prepare-data" {
      lifecycle {
        hook    = "prestart"
        sidecar = false
      }
      driver = "docker"
      config {
        logging {
          type = "json-file"
          config {
            max-file = "2"
            max-size = "1m"
          }
        }
        image   = "busybox:1.37.0"
        command = "/bin/sh"
        args    = ["-ec", "chown 472:0 /data && chmod 0750 /data"]
        volumes = ["../alloc/data/grafana:/data"]
      }
      resources {
        cpu    = 10
        memory = 32
      }
    }

    task "grafana" {
      driver = "docker"
      config {
        logging {
          type = "json-file"
          config {
            max-file = "2"
            max-size = "1m"
          }
        }
        image   = "grafana/grafana:11.4.0"
        ports   = ["http"]
        volumes = ["../alloc/data/grafana:/var/lib/grafana"]
      }

      vault {
        role = "grafana"
        env  = false
      }

      env {
        GF_SECURITY_ADMIN_PASSWORD__FILE = "/secrets/grafana-admin-password"
      }

      template {
        destination = "secrets/grafana-admin-password"
        perms       = "0600"
        uid         = 472
        gid         = 0
        change_mode = "noop"
        data        = <<-EOT
{{ with secret "secret/data/apps/grafana" }}{{ .Data.data.admin_password }}{{ end }}
EOT
      }

      template {
        destination = "secrets/grafana.env"
        env         = true
        data        = <<-EOT
{{ with secret "secret/data/apps/grafana" }}
GF_SECURITY_ADMIN_USER={{ .Data.data.admin_user | toJSON }}
{{ end }}
EOT
      }

      resources {
        cpu    = 200
        memory = 256
      }
    }
  }
}
`},{id:"docker_registry",label:"Docker Registry 镜像库",labelEn:"Docker Registry",tags:["Docker","镜像库"],tagsEn:["Docker","Registry"],desc:"私有容器镜像仓库与内网镜像缓存（5000 端口），支持删除镜像及切换为 Pull-through Cache",descEn:"Private container registry and pull-through cache (port 5000) with image deletion enabled",requires:[{kind:"driver",label:"Docker 驱动",labelEn:"Docker Driver"},{kind:"port",label:"端口 5000",labelEn:"Port 5000"}],notes:[{title:"HTTP 推拉镜像或挂载 HTTPS 网关",titleEn:"Configure insecure-registries or HTTPS gateway",detail:"若宿主机通过 HTTP（非 HTTPS）直接推拉镜像，需在「Docker 引擎」为 daemon.json 配置 insecure-registries，或前方配合网关挂 HTTPS；生产环境建议替换为 Host Volume / CSI 持久卷。",detailEn:"If pushing/pulling over plain HTTP, configure insecure-registries under Docker Engine, or place an HTTPS gateway in front. Use a persistent volume in production.",optional:!1,linkTo:"/docker",linkLabel:"前往 Docker 引擎",linkLabelEn:"Open Docker Engine"}],hcl:`job "docker-registry" {
  datacenters = ["dc1"]
  type        = "service"

  group "registry" {
    count          = 1
    shutdown_delay = "5s"
    network {
      port "http" {
        static = 5000
        to     = 5000
      }
    }

    ephemeral_disk {
      size   = 4096
      sticky = true
    }

    service {
      name     = "docker-registry"
      port     = "http"
      provider = "nomad"
      check {
        name     = "registry-v2"
        type     = "http"
        path     = "/v2/"
        interval = "15s"
        timeout  = "3s"
      }
    }

    task "registry" {
      driver = "docker"
      config {
        logging {
          type = "json-file"
          config {
            max-file = "2"
            max-size = "1m"
          }
        }
        image   = "registry:2"
        ports   = ["http"]
        volumes = ["local/registry:/var/lib/registry"]
      }

      env {
        REGISTRY_STORAGE_DELETE_ENABLED = "true"
        # Optional Docker Hub pull-through cache:
        # REGISTRY_PROXY_REMOTEURL = "https://registry-1.docker.io"
      }

      resources {
        cpu    = 150
        memory = 256
      }
    }
  }
}
`},{id:"raw_exec",label:"Shell 守护脚本",labelEn:"Shell Daemon Script",tags:["raw_exec","轻量"],tagsEn:["raw_exec","Lightweight"],desc:"无需 Docker，直接在节点运行轻量脚本（需先在节点插件配置中开启 raw_exec 驱动）",descEn:"Runs a lightweight script directly on the host without Docker (requires raw_exec enabled on the Client node)",requires:[{kind:"driver",label:"需开启 raw_exec 驱动",labelEn:"Requires raw_exec Driver"}],hcl:`job "shell-daemon" {
  datacenters = ["dc1"]
  type        = "service"

  group "app" {
    count = 1
    task "echo" {
      driver = "raw_exec"
      config {
        command = "/bin/sh"
        args    = ["-c", "while true; do echo 'NomadDeck shell-daemon at '$(date); sleep 15; done"]
      }
      resources {
        cpu    = 50
        memory = 64
      }
    }
  }
}
`},{id:"consul-connect-demo",label:"Consul Connect 服务网格演示",labelEn:"Consul Connect Mesh Demo",tags:["Consul","Connect","Docker"],tagsEn:["Consul","Connect","Docker"],desc:"基于 Nomad + Consul Connect Envoy Sidecar 的 mTLS 零信任服务间通信（Frontend 通过 127.0.0.1:9001 调用 Backend）。",descEn:"Zero-trust mTLS service-to-service traffic via Nomad + Consul Connect Envoy sidecars (frontend connects to backend over 127.0.0.1:9001).",requires:[{kind:"driver",label:"Docker",labelEn:"Docker"},{kind:"network",label:"CNI Bridge 网络",labelEn:"CNI Bridge Network"},{kind:"consul",label:"Consul Connect 同机联动",labelEn:"Consul Connect Integration"}],notes:[{title:"前置条件：Intention 放行与同机 Consul Client",titleEn:"Prerequisites: Connect Intention & Co-located Consul Client",detail:"1) 已应用 Nomad-Consul 联动且至少 1 台 Nomad Client 同机部署 Consul；2) 在 Consul「Intentions」放行 demo-frontend → demo-backend。",detailEn:"1) Applied Nomad-Consul integration with co-located Consul on Nomad Client; 2) Add an allow Intention demo-frontend -> demo-backend in Consul.",linkTo:"/integrations",linkLabel:"查看集群联动",linkLabelEn:"Open Integrations"}],hcl:`job "consul-connect-demo" {
  datacenters = ["dc1"]
  type        = "service"

  group "backend" {
    count = 1

    network {
      mode = "bridge"
    }

    service {
      name     = "demo-backend"
      port     = "5678"
      provider = "consul"

      connect {
        sidecar_service {}
      }
    }

    task "api" {
      driver = "docker"

      config {
        image = "hashicorp/http-echo:1.0"
        args  = ["-listen=:5678", "-text=hello-from-consul-connect"]
      }

      resources {
        cpu    = 50
        memory = 64
      }
    }
  }

  group "frontend" {
    count = 1

    network {
      mode = "bridge"
      port "http" {
        to = 8080
      }
    }

    service {
      name     = "demo-frontend"
      port     = "8080"
      provider = "consul"

      connect {
        sidecar_service {
          proxy {
            upstreams {
              destination_name = "demo-backend"
              local_bind_port  = 9001
            }
          }
        }
      }
    }

    task "web" {
      driver = "docker"

      config {
        image   = "busybox:1.36"
        command = "/bin/sh"
        args    = ["-c", "echo 'Serving on :8080 -> upstream :9001'; while true; do { printf 'HTTP/1.1 200 OK\\r\\n\\r\\n'; wget -qO- http://127.0.0.1:9001 || echo upstream-blocked; } | nc -l -p 8080; done"]
      }

      resources {
        cpu    = 50
        memory = 64
      }
    }
  }
}
`},{id:"consul-kv-app",label:"Consul KV 动态配置注入",labelEn:"Consul KV Dynamic Config Injection",tags:["Consul","KV","Docker"],tagsEn:["Consul","KV","Docker"],desc:"通过 Workload Identity + template 从 Consul KV 读取应用配置（键值变更自动重载）。",descEn:"Renders live configuration from Consul KV into the container via Nomad Workload Identity and template blocks.",requires:[{kind:"driver",label:"Docker",labelEn:"Docker"},{kind:"consul",label:"Nomad-Consul 联动",labelEn:"Nomad-Consul Integration"}],hcl:`job "consul-kv-app" {
  datacenters = ["dc1"]
  type        = "service"

  group "app" {
    count = 1

    task "web" {
      driver = "docker"

      identity {
        name = "consul_task"
        aud  = ["consul.io"]
        ttl  = "1h"
        file = true
      }

      config {
        image   = "alpine:3.20"
        command = "/bin/sh"
        args    = ["-c", "cat /local/app.env; sleep 3600"]
      }

      template {
        destination = "local/app.env"
        change_mode = "restart"
        data        = <<-EOT
APP_MESSAGE={{ keyOrDefault "apps/demo/message" "hello-consul" }}
EOT
      }

      resources {
        cpu    = 50
        memory = 64
      }
    }
  }
}
`},{id:"batch",label:"一次性批处理任务",labelEn:"One-Shot Batch Task",tags:["batch","raw_exec"],tagsEn:["batch","raw_exec"],desc:"执行完即退出的短任务示例，可搭配定时周期调度（需开启 raw_exec 驱动）",descEn:"Short-lived batch job example that exits upon completion, pairable with periodic scheduling (requires raw_exec)",requires:[{kind:"driver",label:"需开启 raw_exec 驱动",labelEn:"Requires raw_exec Driver"}],hcl:`job "batch-task" {
  datacenters = ["dc1"]
  type        = "batch"

  group "job" {
    count = 1
    task "run" {
      driver = "raw_exec"
      config {
        command = "/bin/sh"
        args    = ["-c", "echo 'Batch task finished on '$(hostname); uname -a"]
      }
      resources {
        cpu    = 50
        memory = 32
      }
    }
  }
}
`}];function fa({checks:a,loading:e,error:t,blueprint:n,customDescription:o,clusterName:s,needsDeployment:r,isAdmin:d,onRefresh:l,onFixAction:c,defaultExpanded:m,stickyWhenCollapsed:u=!1}){const{locale:h,tr:g}=be(),[O,C]=v.useState(m??null),b=a.filter(N=>N.status==="error").length,T=a.filter(N=>N.status==="warning").length,D=a.filter(N=>N.status==="ok").length,M=n?Tt(n,h):[],L=M.length>0||!!(o!=null&&o.trim()),J=O!==null?O:b>0||T>0||!!t;if(!e&&a.length===0&&!t&&!L&&!r)return null;const K=u&&!J,Z=b>0?K?"border-rose-200/90 bg-rose-50/95 dark:border-rose-500/35 dark:bg-rose-950/95":"border-rose-200/90 bg-rose-50/40 dark:border-rose-500/35 dark:bg-rose-950/20":T>0?K?"border-amber-200/90 bg-amber-50/95 dark:border-amber-500/35 dark:bg-amber-950/95":"border-amber-200/90 bg-amber-50/40 dark:border-amber-500/35 dark:bg-amber-950/15":K?"border-slate-200/90 bg-slate-50/95 dark:border-slate-800 dark:bg-slate-950/95":"border-slate-200/90 bg-slate-50/60 dark:border-slate-800 dark:bg-slate-950/40";return i.jsxs("div",{className:`rounded-xl border text-xs transition ${K?"sticky top-0 z-10 shadow-sm backdrop-blur-sm":""} ${Z}`,children:[i.jsxs("div",{className:"flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5",children:[i.jsxs("button",{type:"button",onClick:()=>C(!J),className:"flex flex-wrap items-center gap-2 text-left",children:[J?i.jsx(ze,{className:"h-3.5 w-3.5 text-slate-400 shrink-0"}):i.jsx(He,{className:"h-3.5 w-3.5 text-slate-400 shrink-0"}),i.jsx("span",{className:"font-semibold text-slate-800 dark:text-slate-100",children:g("前置条件与环境体检","Prerequisites & Live Preflight")}),s&&i.jsxs("span",{className:"text-[11px] text-slate-400 dark:text-slate-500",children:["· ",s]}),e?i.jsxs("span",{className:"inline-flex items-center gap-1 text-[11px] text-indigo-600 dark:text-indigo-400",children:[i.jsx(ke,{className:"h-3 w-3 animate-spin"}),g("体检中…","Checking...")]}):r?i.jsx(U,{tone:"neutral",children:g("集群尚未部署","Cluster not deployed")}):i.jsxs("div",{className:"flex flex-wrap items-center gap-1.5",children:[b>0&&i.jsx(U,{tone:"red",children:g(`${b} 项待补齐`,`${b} missing`)}),T>0&&i.jsx(U,{tone:"amber",children:g(`${T} 项提醒`,`${T} warning`)}),D>0&&i.jsx(U,{tone:"green",children:g(`${D} 项已就绪`,`${D} ready`)}),L&&i.jsx(U,{tone:"neutral",children:g(`${M.length+(o!=null&&o.trim()?1:0)} 条说明`,`${M.length+(o!=null&&o.trim()?1:0)} note(s)`)})]})]}),!r&&i.jsxs(z,{size:"sm",disabled:e,onClick:l,children:[i.jsx(st,{className:`h-3 w-3 ${e?"animate-spin":""}`}),i.jsx("span",{children:g("重新体检","Re-check")})]})]}),J&&i.jsxs("div",{className:"space-y-2.5 border-t border-slate-200/70 px-3.5 py-3 dark:border-slate-800/80",children:[t&&i.jsxs("div",{className:"flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50/80 px-3 py-2 text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/25 dark:text-amber-200",children:[i.jsx(Pe,{className:"mt-0.5 h-3.5 w-3.5 shrink-0"}),i.jsx("span",{className:"leading-5",children:t})]}),a.length>0&&i.jsx("div",{className:"space-y-1.5",children:a.map(N=>{const q=h==="en"&&N.title_en||N.title,$=h==="en"&&N.detail_en||N.detail,R=N.fix_action,ae=R?h==="en"&&R.label_en||R.label:"",Y=N.status==="error"?"border-rose-200/80 bg-white dark:border-rose-500/30 dark:bg-slate-900/80":N.status==="warning"?"border-amber-200/80 bg-white dark:border-amber-500/30 dark:bg-slate-900/80":"border-emerald-200/70 bg-white/80 dark:border-emerald-500/20 dark:bg-slate-900/50";return i.jsxs("div",{className:`flex flex-wrap items-center justify-between gap-2.5 rounded-lg border px-3 py-2 ${Y}`,children:[i.jsxs("div",{className:"flex min-w-0 flex-1 items-start gap-2",children:[N.status==="ok"?i.jsx(Ue,{className:"mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400"}):N.status==="warning"?i.jsx(Pe,{className:"mt-0.5 h-4 w-4 shrink-0 text-amber-500 dark:text-amber-400"}):i.jsx(rt,{className:"mt-0.5 h-4 w-4 shrink-0 text-rose-500 dark:text-rose-400"}),i.jsxs("div",{className:"min-w-0",children:[i.jsx("div",{className:"font-medium text-slate-900 dark:text-slate-100",children:q}),$&&i.jsx("p",{className:"mt-0.5 text-[11px] leading-4 text-slate-500 dark:text-slate-400",children:$})]})]}),R&&i.jsx("div",{className:"shrink-0",children:R.type==="link"&&R.path?i.jsxs(Ie,{to:R.path,className:"inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-700 transition hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:border-indigo-500/50 dark:hover:text-indigo-300",children:[i.jsx("span",{children:ae||g("前往配置","Configure")}),i.jsx($e,{className:"h-3 w-3"})]}):d&&(R.type==="vault_role"||R.type==="vault_kv")?i.jsxs(z,{size:"sm",variant:"primary",onClick:()=>c(R),children:[R.type==="vault_role"?i.jsx(Ee,{className:"h-3.5 w-3.5"}):i.jsx(Te,{className:"h-3.5 w-3.5"}),i.jsx("span",{children:ae||g("一键补齐","Quick Fix")})]}):null})]},N.id)})}),(o==null?void 0:o.trim())&&i.jsxs("div",{className:"flex items-start gap-2 rounded-lg border border-slate-200/80 bg-white/80 px-3 py-2 dark:border-slate-800 dark:bg-slate-900/60",children:[i.jsx(Fe,{className:"mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-500"}),i.jsxs("div",{children:[i.jsx("div",{className:"font-medium text-slate-800 dark:text-slate-100",children:g("自定义模板说明","Custom Template Note")}),i.jsx("p",{className:"mt-0.5 whitespace-pre-wrap text-[11px] leading-4 text-slate-600 dark:text-slate-300",children:o.trim()})]})]}),M.length>0&&i.jsxs("div",{className:"space-y-1.5 pt-0.5",children:[i.jsxs("div",{className:"flex items-center gap-1.5 text-[11px] font-semibold text-slate-500 dark:text-slate-400",children:[i.jsx(ht,{className:"h-3 w-3 text-indigo-500"}),i.jsx("span",{children:g("使用说明与可选进阶","Notes & Optional Capabilities")})]}),M.map((N,q)=>i.jsxs("div",{className:"flex flex-wrap items-start justify-between gap-2 rounded-lg border border-slate-200/70 bg-white/80 px-3 py-2 dark:border-slate-800 dark:bg-slate-900/50",children:[i.jsxs("div",{className:"min-w-0 flex-1",children:[i.jsxs("div",{className:"flex flex-wrap items-center gap-1.5",children:[i.jsx("span",{className:"font-medium text-slate-800 dark:text-slate-100",children:N.title}),i.jsx(U,{tone:N.optional?"blue":"neutral",children:N.optional?g("可选进阶","Optional"):g("运行说明","Runtime Note")})]}),i.jsx("p",{className:"mt-0.5 text-[11px] leading-4 text-slate-500 dark:text-slate-400",children:N.detail})]}),N.linkTo&&i.jsxs(Ie,{to:N.linkTo,className:"inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-medium text-slate-600 transition hover:border-indigo-300 hover:text-indigo-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300",children:[i.jsx("span",{children:N.linkLabel||g("前往","Open")}),i.jsx($e,{className:"h-3 w-3"})]})]},q))]})]})]})}const Ot={attributes:[],blocks:[],labels:0,map_kind:"expression"};function te(a,e){let t=a,n;for(const o of e){if(n=t.nodes[o],!n)return;t=n.body||{nodes:[],trailing:""}}return n}function S(a,e){var n;const t=e.length?(n=te(a,e))==null?void 0:n.body:a;if(!t)throw new Error(se("当前元素没有可添加的子层级","Current element cannot contain child items"));return t}function jt(a,e,t){var s,r,d;let n="Document",o=a;for(const l of e){const c=o.nodes[l];if(!c||c.kind!=="block")return"";if(n=((r=(s=t.types[n])==null?void 0:s.blocks.find(m=>m.name===c.name))==null?void 0:r.type)||"",n==="DriverConfig"){const m=((d=o.nodes.find(u=>u.kind==="attribute"&&u.name==="driver"))==null?void 0:d.expression)||"";try{const u=JSON.parse(m);typeof u=="string"&&t.types[`driver.${u}`]&&(n=`driver.${u}`)}catch{}}o=c.body||{nodes:[],trailing:""}}return n}function We(a,e,t){return t.types[jt(a,e,t)]||Ot}function w(a,e){const t=structuredClone(a);return e(t),t}function Qe(a,e,t,n){const o=S(a,e),s=We(a,e,n);if(t.kind==="attribute")return!o.nodes.some(l=>l.kind==="attribute"&&l.name===t.name)&&!o.nodes.some(l=>l.kind==="block"&&l.name===t.name)&&!!(s.map_kind||s.attributes.some(l=>l.name===t.name));const r=s.blocks.find(l=>l.name===t.name);if(!r)return!1;const d=o.nodes.filter(l=>l.kind==="block"&&l.name===t.name);return!o.nodes.some(l=>l.kind==="attribute"&&l.name===t.name)&&(!r.max||d.length<r.max)&&(!r.labels||!d.some(l=>JSON.stringify(l.labels)===JSON.stringify(t.labels)))}function ce(a,e,t=e){const n=new Set(a.nodes.filter(s=>s.kind==="block"&&s.name===e).map(s=>{var r;return(r=s.labels)==null?void 0:r[0]}));if(!n.has(t))return t;let o=2;for(;n.has(`${t}-${o}`);)o++;return`${t}-${o}`}function Ct(a){return a.name==="driver"?'"docker"':a.name==="hook"?'"prestart"':a.name==="datacenters"?'["dc1"]':a.kind==="number"?a.name==="cpu"?"100":a.name==="memory"?"128":"0":a.kind==="bool"?"false":a.kind==="list"?"[]":'""'}function ha(a,e,t,n){var l;const o=ce(S(a,e),t.name),s=t.type==="DriverConfig"?(()=>{var m;const c=((m=S(a,e).nodes.find(u=>u.name==="driver"))==null?void 0:m.expression)||"";try{return n.types[`driver.${JSON.parse(c)}`]?`driver.${JSON.parse(c)}`:"DriverConfig"}catch{return"DriverConfig"}})():t.type,r=((l=n.types[s])==null?void 0:l.attributes.filter(c=>c.required))||[];return{kind:"block",name:t.name,labels:Array.from({length:t.labels},(c,m)=>m?`label-${m+1}`:o),leading:`
`,body:{nodes:r.map(c=>({kind:"attribute",name:c.name,expression:Ct(c),leading:`
`})),trailing:`
`}}}function ba(a,e,t){var l;const n=te(a,e),o=e.slice(0,-1);if(!n||n.kind!=="block")throw new Error(se("只能复制可重复的块","Only repeatable blocks can be duplicated"));const s=We(a,o,t).blocks.find(c=>c.name===n.name);if(!s||s.max===1)throw new Error(se("单个块不能复制","Singleton blocks cannot be duplicated"));const r=structuredClone(n);if(r.leading=r.leading||`
`,s.labels&&(r.labels=[ce(S(a,o),n.name,`${((l=n.labels)==null?void 0:l[0])||n.name}-copy`),...(n.labels||[]).slice(1)]),!Qe(a,o,r,t))throw new Error(se("当前层级不能再添加该元素","Cannot add more of this element at this level"));const d=e[e.length-1]+1;return{document:w(a,c=>S(c,o).nodes.splice(d,0,r)),path:[...o,d]}}function ka(a,e,t,n){if(!e.length||t.length>=e.length&&e.every((c,m)=>t[m]===c))throw new Error(se("不能把元素移入自身或它的子元素","Cannot move an element into itself or its children"));const o=te(a,e);if(!o)throw new Error(se("待移动元素不存在","Element to move does not exist"));if(!(JSON.stringify(e.slice(0,-1))===JSON.stringify(t))&&!Qe(a,t,o,n))throw new Error(se("该层级不允许此元素，或已经存在同名单个元素","This element is not allowed here or a singleton with this name already exists"));const r=[...t],d=e.slice(0,-1);t.length>d.length&&d.every((c,m)=>t[m]===c)&&t[d.length]>e[e.length-1]&&r[d.length]--;const l=w(a,c=>{S(c,d).nodes.splice(e[e.length-1],1),S(c,r).nodes.push(structuredClone(o))});return{document:l,path:[...r,S(l,r).nodes.length-1]}}function ya(a){return a.kind==="block"?`${a.name}${(a.labels||[]).map(e=>` "${e}"`).join("")}`:a.name}function _e(a,e,t){const n=a.nodes.find(o=>o.kind==="attribute"&&o.name===e);if(n){n.expression=t;return}a.nodes.push({kind:"attribute",name:e,expression:t,leading:`
`})}function xa(a,e,t){return w(a,n=>{const o=S(n,e);let s=o.nodes.find(c=>c.kind==="block"&&c.name==="vault");s||(s={kind:"block",name:"vault",labels:[],leading:`
`,body:{nodes:[],trailing:`
`}},o.nodes.push(s)),s.body=s.body||{nodes:[],trailing:`
`},_e(s.body,"role",JSON.stringify(t.role||"default")),_e(s.body,"env",t.vaultEnv?"true":"false");const r=(t.fileName||"app.secret").replace(/^\/+/,"");if(t.mode==="file"){const c=(t.envVarName||"APP_SECRET_FILE").trim()||"APP_SECRET_FILE";let m=o.nodes.find(u=>u.kind==="block"&&u.name==="env");!m&&!o.nodes.some(u=>u.kind==="attribute"&&u.name==="env")&&(m={kind:"block",name:"env",labels:[],leading:`
`,body:{nodes:[],trailing:`
`}},o.nodes.push(m)),m&&(m.body=m.body||{nodes:[],trailing:`
`},_e(m.body,c,JSON.stringify(`/secrets/${r}`)))}const d=t.templateData.endsWith(`
`)?t.templateData:`${t.templateData}
`,l=[{kind:"attribute",name:"destination",expression:JSON.stringify(t.mode==="file"?`secrets/${r}`:"secrets/app.env"),leading:`
`},...t.mode==="file"?[{kind:"attribute",name:"perms",expression:'"0600"',leading:`
`}]:[{kind:"attribute",name:"env",expression:"true",leading:`
`}],{kind:"attribute",name:"change_mode",expression:'"restart"',leading:`
`},{kind:"attribute",name:"data",expression:`<<EOT
${d}EOT`,leading:`
`}];o.nodes.push({kind:"block",name:"template",labels:[],leading:`
`,body:{nodes:l,trailing:`
`}})})}function ie(a){if(a)try{const e=JSON.parse(a);if(typeof e=="string")return e}catch{}}function Je(a){if(a)try{const e=JSON.parse(a);if(typeof e=="number"&&Number.isFinite(e))return e}catch{}}function va(a){if(a)try{const e=JSON.parse(a);if(typeof e=="boolean")return e}catch{}}function Ze(a){if(!a)return;let e=0;const t=()=>{for(;e<a.length;)if(/\s/.test(a[e]))e++;else if(a[e]==="#"||a.startsWith("//",e)){const o=a.indexOf(`
`,e);e=o<0?a.length:o+1}else if(a.startsWith("/*",e)){const o=a.indexOf("*/",e+2);if(o<0)return!1;e=o+2}else break;return!0};if(!t()||a[e++]!=="[")return;const n=[];for(;t();){if(a[e]==="]")return e++,t()&&e===a.length?n:void 0;const o=a.slice(e).match(/^"(?:[^"\\\r\n]|\\.)*"/);if(!o)return;try{n.push(JSON.parse(o[0]))}catch{return}if(e+=o[0].length,!t())return;if(a[e]===",")e++;else if(a[e]!=="]")return}}function Ye(a){if(!a)return{text:"",editable:!0,marker:"EOT",indented:!1};const e=ie(a);if(e!==void 0)return{text:e,editable:!0,marker:"EOT",indented:!1};const t=a.match(/^<<(-)?([A-Za-z_][A-Za-z0-9_]*)\r?\n([\s\S]*?)\r?\n[ \t]*\2$/);if(t)return{text:t[3],editable:!0,marker:t[2],indented:!!t[1]};const n=a.match(/^<<(-)?([A-Za-z_][A-Za-z0-9_]*)\r?\n[ \t]*\2$/);return n?{text:"",editable:!0,marker:n[2],indented:!!n[1]}:{text:a,editable:!1,marker:"EOT",indented:!1}}function Xe(a,e="EOT",t=!1){const n=a.replace(/\r\n/g,`
`);let o=e||"EOT";const s=n.split(`
`);for(;s.some(d=>d.trim()===o);)o=`${o}_END`;const r=n.endsWith(`
`)?n:`${n}
`;return`<<${t?"-":""}${o}
${r}${o}`}function Dt(a){const e=a.nodes.findIndex(t=>t.kind==="block"&&t.name==="job");return e>=0?[e]:null}function de(a,e,t){const n=S(a,e),o=[];return n.nodes.forEach((s,r)=>{var d;s.kind==="block"&&s.name===t&&o.push({path:[...e,r],node:s,name:s.name,label:((d=s.labels)==null?void 0:d[0])||""})}),o}function le(a,e,t){return de(a,e,t)[0]||null}function E(a,e){return a==null?void 0:a.nodes.find(t=>t.kind==="attribute"&&t.name===e)}function Ce(a,e,t){var n;return(n=E(S(a,e),t))==null?void 0:n.expression}function Oe(a,e,t,n){return w(a,o=>{const s=S(o,e),r=s.nodes.findIndex(d=>d.kind==="attribute"&&d.name===t);if(n===null){r>=0&&s.nodes.splice(r,1);return}r>=0?s.nodes[r].expression=n:s.nodes.push({kind:"attribute",name:t,expression:n,leading:`
`})})}function _a(a,e,t,n=0){return w(a,o=>{const s=te(o,e);!s||s.kind!=="block"||(s.labels=s.labels?[...s.labels]:[],s.labels[n]=t)})}function F(a,e,t,n=[]){const o=S(a,e);let s=o.nodes.find(r=>r.kind==="block"&&r.name===t);return s||(s={kind:"block",name:t,labels:n,leading:`
`,body:{nodes:[],trailing:`
`}},o.nodes.push(s)),s.body=s.body||{nodes:[],trailing:`
`},s}function f(a,e,t){const n=a.nodes.findIndex(o=>o.kind==="attribute"&&o.name===e);if(t===null){n>=0&&a.nodes.splice(n,1);return}n>=0?a.nodes[n].expression=t:a.nodes.push({kind:"attribute",name:e,expression:t,leading:`
`})}function At(a,e){return e.length?w(a,t=>{S(t,e.slice(0,-1)).nodes.splice(e[e.length-1],1)}):a}const Se={type:"json-file",maxFile:"2",maxSize:"1m"};function et(){return{kind:"block",name:"logging",labels:[],leading:`
`,body:{nodes:[{kind:"attribute",name:"type",expression:JSON.stringify(Se.type),leading:`
`},{kind:"block",name:"config",labels:[],leading:`
`,body:{nodes:[{kind:"attribute",name:"max-file",expression:JSON.stringify(Se.maxFile),leading:`
`},{kind:"attribute",name:"max-size",expression:JSON.stringify(Se.maxSize),leading:`
`}],trailing:`
`}}],trailing:`
`}}}function Sa(a,e,t){const n=le(a,e,"config");if(E(n==null?void 0:n.node.body,"logging"))return a;if(t===null){const o=n&&le(a,n.path,"logging");return o?At(a,o.path):a}return w(a,o=>{const s=F(o,e,"config").body;let r=s.nodes.find(l=>l.kind==="block"&&l.name==="logging");r||(r=et(),s.nodes.push(r));const d=r.body;if(t.type!==void 0){const l=E(d,"driver")&&!E(d,"type")?"driver":"type";f(d,l,t.type)}if(t.maxFile!==void 0||t.maxSize!==void 0){if(E(d,"config"))return;const l=d.nodes.find(m=>m.kind==="block"&&m.name==="config"),c=l||{kind:"block",name:"config",labels:[],leading:`
`,body:{nodes:[],trailing:`
`}};l||d.nodes.push(c),t.maxFile!==void 0&&f(c.body,"max-file",t.maxFile==='""'?null:t.maxFile||null),t.maxSize!==void 0&&f(c.body,"max-size",t.maxSize==='""'?null:t.maxSize||null)}})}function Rt(a,e,t={}){const n=S(a,e),o=ce(n,"task",t.name||"app"),s=t.driver||"docker",r=t.cpu??100,d=t.memory??128,l=s==="docker"?[{kind:"attribute",name:"image",expression:JSON.stringify(t.image||"nginx:alpine"),leading:`
`},et()]:[{kind:"attribute",name:"command",expression:'"/bin/sh"',leading:`
`},{kind:"attribute",name:"args",expression:'["-c", "echo hello && sleep 3600"]',leading:`
`}],c={kind:"block",name:"task",labels:[o],leading:`
`,body:{nodes:[{kind:"attribute",name:"driver",expression:JSON.stringify(s),leading:`
`},{kind:"block",name:"config",labels:[],leading:`
`,body:{nodes:l,trailing:`
`}},{kind:"block",name:"resources",labels:[],leading:`
`,body:{nodes:[{kind:"attribute",name:"cpu",expression:String(r),leading:`
`},{kind:"attribute",name:"memory",expression:String(d),leading:`
`}],trailing:`
`}}],trailing:`
`}},m=n.nodes.length;return{document:w(a,h=>{S(h,e).nodes.push(c)}),path:[...e,m]}}function wa(a,e,t={}){const n=S(a,e),o=ce(n,"group",t.name||"service"),s=n.nodes.length,r=w(a,c=>{S(c,e).nodes.push({kind:"block",name:"group",labels:[o],leading:`
`,body:{nodes:[{kind:"attribute",name:"count",expression:String(t.count??1),leading:`
`}],trailing:`
`}})}),d=[...e,s];return{document:Rt(r,d,{name:t.taskName||"server",image:t.image||"nginx:alpine"}).document,path:d}}function Pt(a,e){const t=le(a,e,"network");if(!t||!t.node.body)return[];const n=[];return t.node.body.nodes.forEach((o,s)=>{var c,m,u,h;if(o.kind!=="block"||o.name!=="port")return;const r=Je((c=E(o.body,"static"))==null?void 0:c.expression),d=Je((m=E(o.body,"to"))==null?void 0:m.expression),l=ie((u=E(o.body,"host_network"))==null?void 0:u.expression);n.push({path:[...t.path,s],label:((h=o.labels)==null?void 0:h[0])||"",staticPort:r!==void 0?String(r):"",toPort:d!==void 0?String(d):"",hostNetwork:l||""})}),n}function It(a,e,t={}){return w(a,n=>{const s=F(n,e,"network").body,r=ce(s,"port",t.label||"http"),d=[];t.staticPort!=null&&t.staticPort>0&&d.push({kind:"attribute",name:"static",expression:String(t.staticPort),leading:`
`}),t.toPort!=null&&t.toPort>0&&d.push({kind:"attribute",name:"to",expression:String(t.toPort),leading:`
`}),s.nodes.push({kind:"block",name:"port",labels:[r],leading:`
`,body:{nodes:d,trailing:`
`}})})}function Na(a,e,t){return w(a,n=>{const o=te(n,e);if(!(!o||o.kind!=="block"||!o.body)){if(t.label!==void 0&&(o.labels=[t.label]),t.staticPort!==void 0){const s=t.staticPort.trim(),r=Number(s);f(o.body,"static",s&&Number.isInteger(r)&&r>0?String(r):null)}if(t.toPort!==void 0){const s=t.toPort.trim(),r=Number(s);f(o.body,"to",s&&Number.isInteger(r)&&r>0?String(r):null)}if(t.hostNetwork!==void 0){const s=t.hostNetwork.trim();f(o.body,"host_network",s?JSON.stringify(s):null)}}})}function Vt(a,e,t){return w(a,n=>{var c;const s=F(n,e,"config").body,r=Ze((c=E(s,"ports"))==null?void 0:c.expression)||[],l=r.includes(t)?r.filter(m=>m!==t):[...r,t];f(s,"ports",l.length>0?JSON.stringify(l):null)})}function Ea(a,e,t,n,o){var c;const s=le(a,t,"config"),r=(c=E(s==null?void 0:s.node.body,"ports"))==null?void 0:c.expression,d=Ze(r);if(r!==void 0&&d===void 0||Pt(a,e).some(m=>m.label===n))return a;const l=It(a,e,{label:n,toPort:o});return d!=null&&d.includes(n)?l:Vt(l,t,n)}function Ta(a,e,t){return w(a,n=>{const s=F(n,e,"resources").body;t.cpu!==void 0&&f(s,"cpu",t.cpu!=null&&t.cpu>0?String(Math.round(t.cpu)):null),t.memory!==void 0&&f(s,"memory",t.memory!=null&&t.memory>0?String(Math.round(t.memory)):null),t.memoryMax!==void 0&&f(s,"memory_max",t.memoryMax!=null&&t.memoryMax>0?String(Math.round(t.memoryMax)):null)})}function Oa(a,e,t,n){return w(a,o=>{const s=F(o,e,"config");f(s.body,t,n)})}function ja(a,e,t){return w(a,n=>{const o=S(n,e);f(o,"driver",JSON.stringify(t));const r=F(n,e,"config").body;t==="docker"&&!E(r,"image")?f(r,"image",'"nginx:alpine"'):(t==="exec"||t==="raw_exec")&&!E(r,"command")&&f(r,"command",'"/bin/sh"')})}function Ca(a,e){const t=S(a,e),n=E(t,"env");if(n)return{mode:"attribute",rows:[],rawExpression:n.expression};const o=le(a,e,"env");if(!o||!o.node.body)return{mode:"none",rows:[]};const s=[];return o.node.body.nodes.forEach((r,d)=>{if(r.kind!=="attribute")return;const l=ie(r.expression);s.push({path:[...o.path,d],key:r.name,value:l!==void 0?l:r.expression||"",isRawExpression:l===void 0})}),{mode:"block",rows:s}}function Da(a,e,t="",n=""){return w(a,o=>{const s=F(o,e,"env"),r=new Set(s.body.nodes.filter(l=>l.kind==="attribute").map(l=>l.name));let d=t||"APP_ENV";if(!t){let l=1;for(;r.has(d);)d=`APP_ENV_${++l}`}s.body.nodes.push({kind:"attribute",name:d,expression:JSON.stringify(n),leading:`
`})})}function Aa(a,e,t){return w(a,n=>{const o=te(n,e);!o||o.kind!=="attribute"||(t.key!==void 0&&(o.name=t.key),t.value!==void 0&&(o.expression=t.raw?t.value:JSON.stringify(t.value)))})}function Ra(a,e,t,n){return w(a,o=>{const s=S(o,e),r=s.nodes.findIndex(c=>c.kind==="block"&&c.name==="ephemeral_disk");if(!t){r>=0&&s.nodes.splice(r,1);return}const l=F(o,e,"ephemeral_disk").body;(n==null?void 0:n.size)!==void 0?f(l,"size",n.size>0?String(Math.round(n.size)):"300"):E(l,"size")||f(l,"size","512"),(n==null?void 0:n.sticky)!==void 0&&f(l,"sticky",n.sticky?"true":"false"),(n==null?void 0:n.migrate)!==void 0&&f(l,"migrate",n.migrate?"true":"false")})}function Pa(a,e,t,n){return w(a,o=>{const s=S(o,e),r=s.nodes.findIndex(c=>c.kind==="block"&&c.name==="restart");if(!t){r>=0&&s.nodes.splice(r,1);return}const l=F(o,e,"restart").body;(n==null?void 0:n.attempts)!==void 0?f(l,"attempts",String(Math.max(0,Math.round(n.attempts)))):E(l,"attempts")||f(l,"attempts","3"),(n==null?void 0:n.interval)!==void 0?f(l,"interval",JSON.stringify(n.interval||"10m")):E(l,"interval")||f(l,"interval",'"10m"'),(n==null?void 0:n.delay)!==void 0?f(l,"delay",JSON.stringify(n.delay||"15s")):E(l,"delay")||f(l,"delay",'"15s"'),(n==null?void 0:n.mode)!==void 0?f(l,"mode",JSON.stringify(n.mode||"delay")):E(l,"mode")||f(l,"mode",'"delay"')})}function Ia(a,e,t={}){return w(a,n=>{const o=S(n,e),s=[{kind:"attribute",name:"name",expression:JSON.stringify(t.name||"my-service"),leading:`
`},{kind:"attribute",name:"provider",expression:JSON.stringify(t.provider||"nomad"),leading:`
`}];t.addressMode&&s.push({kind:"attribute",name:"address_mode",expression:JSON.stringify(t.addressMode),leading:`
`}),t.port&&s.push({kind:"attribute",name:"port",expression:JSON.stringify(t.port),leading:`
`}),o.nodes.push({kind:"block",name:"service",labels:[],leading:`
`,body:{nodes:s,trailing:`
`}})})}function Va(a,e,t={}){return w(a,n=>{const o=S(n,e),s=t.type||"http",r=[{kind:"attribute",name:"type",expression:JSON.stringify(s),leading:`
`},...s==="http"?[{kind:"attribute",name:"path",expression:JSON.stringify(t.path||"/"),leading:`
`}]:[],...t.addressMode?[{kind:"attribute",name:"address_mode",expression:JSON.stringify(t.addressMode),leading:`
`}]:[],{kind:"attribute",name:"interval",expression:JSON.stringify(t.interval||"10s"),leading:`
`},{kind:"attribute",name:"timeout",expression:JSON.stringify(t.timeout||"2s"),leading:`
`}];o.nodes.push({kind:"block",name:"check",labels:[],leading:`
`,body:{nodes:r,trailing:`
`}})})}function $a(a,e,t,n){return w(a,o=>{const s=S(o,e),r=s.nodes.findIndex(c=>c.kind==="block"&&c.name==="update");if(!t){r>=0&&s.nodes.splice(r,1);return}const l=F(o,e,"update").body;(n==null?void 0:n.maxParallel)!==void 0?f(l,"max_parallel",String(Math.max(1,Math.round(n.maxParallel)))):E(l,"max_parallel")||f(l,"max_parallel","1"),(n==null?void 0:n.minHealthyTime)!==void 0?f(l,"min_healthy_time",JSON.stringify(n.minHealthyTime||"10s")):E(l,"min_healthy_time")||f(l,"min_healthy_time",'"10s"'),(n==null?void 0:n.healthyDeadline)!==void 0?f(l,"healthy_deadline",JSON.stringify(n.healthyDeadline||"3m")):E(l,"healthy_deadline")||f(l,"healthy_deadline",'"3m"'),(n==null?void 0:n.autoRevert)!==void 0?f(l,"auto_revert",n.autoRevert?"true":"false"):E(l,"auto_revert")||f(l,"auto_revert","true")})}function La(a,e,t,n){return w(a,o=>{const s=S(o,e),r=s.nodes.findIndex(c=>c.kind==="block"&&c.name==="periodic");if(!t){r>=0&&s.nodes.splice(r,1);return}const l=F(o,e,"periodic").body;(n==null?void 0:n.cron)!==void 0?f(l,"cron",JSON.stringify(n.cron||"0 * * * *")):E(l,"cron")||f(l,"cron",'"0 * * * *"'),(n==null?void 0:n.prohibitOverlap)!==void 0?f(l,"prohibit_overlap",n.prohibitOverlap?"true":"false"):E(l,"prohibit_overlap")||f(l,"prohibit_overlap","true"),(n==null?void 0:n.timeZone)!==void 0&&f(l,"time_zone",n.timeZone.trim()?JSON.stringify(n.timeZone.trim()):null)})}function Ja(a,e,t={}){return w(a,n=>{S(n,e).nodes.push({kind:"block",name:"constraint",labels:[],leading:`
`,body:{nodes:[{kind:"attribute",name:"attribute",expression:JSON.stringify(t.attribute||"${attr.kernel.name}"),leading:`
`},{kind:"attribute",name:"operator",expression:JSON.stringify(t.operator||"="),leading:`
`},{kind:"attribute",name:"value",expression:JSON.stringify(t.value||"linux"),leading:`
`}],trailing:`
`}})})}function Ma(a,e,t,n){return w(a,o=>{const s=S(o,e),r=s.nodes.findIndex(c=>c.kind==="block"&&c.name==="vault");if(t===null){r>=0&&s.nodes.splice(r,1);return}const l=F(o,e,"vault").body;f(l,"role",JSON.stringify(t)),(n==null?void 0:n.env)!==void 0?f(l,"env",n.env?"true":"false"):E(l,"env")||f(l,"env","false"),(n==null?void 0:n.changeMode)!==void 0&&f(l,"change_mode",n.changeMode?JSON.stringify(n.changeMode):null)})}function qa(a,e,t={}){return w(a,n=>{const o=S(n,e),s=!!t.env,r=new Set(de(a,e,"template").map(c=>ie(Ce(a,c.path,"destination"))));let d=t.destination||(s?"secrets/app.env":"local/app.conf");if(!t.destination)for(let c=2;r.has(d);c++)d=s?`secrets/app-${c}.env`:`local/app-${c}.conf`;const l=[{kind:"attribute",name:"destination",expression:JSON.stringify(d),leading:`
`},...s?[{kind:"attribute",name:"env",expression:"true",leading:`
`}]:t.perms?[{kind:"attribute",name:"perms",expression:JSON.stringify(t.perms),leading:`
`}]:[],{kind:"attribute",name:"change_mode",expression:JSON.stringify(t.changeMode||"restart"),leading:`
`},{kind:"attribute",name:"data",expression:Xe(t.data||se("# 模板内容","# template content")),leading:`
`}];o.nodes.push({kind:"block",name:"template",labels:[],leading:`
`,body:{nodes:l,trailing:`
`}})})}function Ha(a,e,t){return w(a,n=>{var r;const o=te(n,e);if(!o||o.kind!=="block"||!o.body)return;const s=o.body;if(t.destination!==void 0&&f(s,"destination",JSON.stringify(t.destination)),t.mode!==void 0&&(t.mode==="env"?(f(s,"env","true"),f(s,"perms",null)):(f(s,"env",null),E(s,"perms")||f(s,"perms",'"0600"'))),t.perms!==void 0&&f(s,"perms",t.perms.trim()?JSON.stringify(t.perms.trim()):null),t.changeMode!==void 0&&f(s,"change_mode",t.changeMode?JSON.stringify(t.changeMode):null),t.changeSignal!==void 0&&f(s,"change_signal",t.changeSignal.trim()?JSON.stringify(t.changeSignal.trim()):null),t.dataText!==void 0){const d=Ye((r=E(s,"data"))==null?void 0:r.expression);f(s,"data",Xe(t.dataText,d.marker||"EOT",d.indented))}})}function $t(a,e,t={}){return w(a,n=>{const o=S(n,e),s=ce(o,"volume",t.name||"data");o.nodes.push({kind:"block",name:"volume",labels:[s],leading:`
`,body:{nodes:[{kind:"attribute",name:"type",expression:JSON.stringify(t.type||"host"),leading:`
`},{kind:"attribute",name:"source",expression:JSON.stringify(t.source||s),leading:`
`},{kind:"attribute",name:"read_only",expression:t.readOnly?"true":"false",leading:`
`}],trailing:`
`}})})}function Lt(a,e,t={}){return w(a,n=>{S(n,e).nodes.push({kind:"block",name:"volume_mount",labels:[],leading:`
`,body:{nodes:[{kind:"attribute",name:"volume",expression:JSON.stringify(t.volume||"data"),leading:`
`},{kind:"attribute",name:"destination",expression:JSON.stringify(t.destination||"/data"),leading:`
`},{kind:"attribute",name:"read_only",expression:t.readOnly?"true":"false",leading:`
`}],trailing:`
`}})})}function Ua(a,e,t,n,o){if(de(a,e,"volume").some(r=>r.label===n.name))return a;let s=$t(a,e,n);if(n.type==="csi"){const r=[...e,S(s,e).nodes.length-1];s=Oe(s,r,"attachment_mode",'"file-system"'),s=Oe(s,r,"access_mode",n.readOnly?'"single-node-reader-only"':'"single-node-writer"')}return Lt(s,t,{volume:n.name,destination:o,readOnly:n.readOnly})}function Fa(a,e,t){const n=S(a,e),o=[];return n.nodes.forEach((s,r)=>{var d;s.kind==="block"&&!t.has(s.name)&&o.push({path:[...e,r],node:s,name:s.name,label:((d=s.labels)==null?void 0:d[0])||""})}),o}const Ba=["string","number","bool","any","list(string)","list(number)","set(string)","map(string)"];function Jt(a,e){const t=ie(e);if(t!==void 0)return{summary:t,isExpression:!1,literal:t};const n=(e==null?void 0:e.trim())||"";if(!n)return{summary:"",isExpression:!1};const o=n.match(/^var\.([A-Za-z_][A-Za-z0-9_-]*)$/);if(!o)return{summary:n,isExpression:!0};const s=o[1],r=De(a).find(l=>l.label===s),d=r?ie(Ce(a,r.path,"default")):void 0;return{summary:d?`${n} (${d})`:n,isExpression:!0,variableName:s,variable:r,variableDefault:d}}function De(a){return de(a,[],"variable")}function Ga(a){const e=(a||"").trim();return e==="number"?"0":e==="bool"?"false":e.startsWith("list(")||e.startsWith("set(")||e==="list"||e==="set"?"[]":e.startsWith("map(")||e.startsWith("object(")||e==="map"?"{}":'""'}function Mt(a,e={}){const t=new Set(De(a).map(l=>l.label)),n=e.name||"var";let o=e.name||"var_1";if(t.has(o)){let l=e.name?2:1;for(;t.has(`${n}_${l}`);)l++;o=`${n}_${l}`}const s=[{kind:"attribute",name:"type",expression:e.type||"string",leading:`
`}];e.defaultExpr!==void 0&&s.push({kind:"attribute",name:"default",expression:e.defaultExpr,leading:`
`}),e.description!==void 0&&s.push({kind:"attribute",name:"description",expression:JSON.stringify(e.description),leading:`
`});let r=a.nodes.length;return{document:w(a,l=>{const c=l.nodes.findIndex(g=>g.kind==="block"&&g.name==="job");let m=-1;const u=c>=0?c:l.nodes.length;for(let g=0;g<u;g++){const O=l.nodes[g];O.kind==="block"&&O.name==="variable"&&(m=g)}r=m>=0?m+1:c>=0?c:l.nodes.length;const h={kind:"block",name:"variable",labels:[o],leading:r===0?"":`
`,body:{nodes:s,trailing:`
`}};l.nodes.splice(r,0,h),r===0&&l.nodes[1]&&!l.nodes[1].leading.startsWith(`
`)&&(l.nodes[1].leading=`
${l.nodes[1].leading}`)}),path:[r]}}function za(a,e){const t=le(a,e,"config");if(!t||!t.node.body)return[];const n=[];return t.node.body.nodes.forEach((o,s)=>{var r;o.kind==="block"&&(o.name==="mount"||o.name==="mounts")&&n.push({path:[...t.path,s],node:o,name:o.name,label:((r=o.labels)==null?void 0:r[0])||""})}),n}function Ka(a,e,t={}){const n=t.type||"volume";return w(a,o=>{const s=F(o,e,"config"),r=[{kind:"attribute",name:"type",expression:JSON.stringify(n),leading:`
`},...n==="tmpfs"?[]:[{kind:"attribute",name:"source",expression:JSON.stringify(t.source??""),leading:`
`}],{kind:"attribute",name:"target",expression:JSON.stringify(t.target??""),leading:`
`},{kind:"attribute",name:"readonly",expression:t.readonly?"true":"false",leading:`
`}];s.body.nodes.push({kind:"block",name:"mount",labels:[],leading:`
`,body:{nodes:r,trailing:`
`}})})}function Wa(a,e,t){return w(a,n=>{const o=te(n,e);if(!o||o.kind!=="block"||!o.body)return;const s=o.body;if(f(s,"type",JSON.stringify(t)),t==="tmpfs")f(s,"source",null);else if(!E(s,"source")){const d=s.nodes.findIndex(c=>c.kind==="attribute"&&c.name==="type"),l={kind:"attribute",name:"source",expression:'""',leading:`
`};s.nodes.splice(d>=0?d+1:0,0,l)}const r=t==="volume"?new Set(["bind_options","tmpfs_options"]):t==="bind"?new Set(["volume_options","tmpfs_options"]):new Set(["volume_options","bind_options"]);s.nodes=s.nodes.filter(d=>!(d.kind==="block"&&r.has(d.name)))})}function Qa(a,e,t){return w(a,n=>{var c;const o=te(n,e);if(!o||o.kind!=="block"||!o.body)return;const s=o.body;let r=s.nodes.find(m=>m.kind==="block"&&m.name==="volume_options");const d=!!t.noCopy||!!((c=t.driverName)!=null&&c.trim());if(!r){if(!d)return;r={kind:"block",name:"volume_options",labels:[],leading:`
`,body:{nodes:[],trailing:`
`}},s.nodes.push(r)}const l=r.body||(r.body={nodes:[],trailing:`
`});if(t.noCopy!==void 0&&f(l,"no_copy",t.noCopy?"true":null),t.driverName!==void 0){const m=t.driverName.trim(),u=l.nodes.findIndex(h=>h.kind==="block"&&h.name==="driver_config");if(m){const h=u>=0?l.nodes[u]:{kind:"block",name:"driver_config",labels:[],leading:`
`,body:{nodes:[],trailing:`
`}};u<0&&l.nodes.push(h),h.body=h.body||{nodes:[],trailing:`
`},f(h.body,"name",JSON.stringify(m))}else if(u>=0){const h=l.nodes[u].body;h?(f(h,"name",null),h.nodes.length===0&&l.nodes.splice(u,1)):l.nodes.splice(u,1)}}if(l.nodes.length===0){const m=s.nodes.indexOf(r);m>=0&&s.nodes.splice(m,1)}})}function Za(a){let e=(a||"").trim();if(!e||/\s/.test(e))return null;const t=e.indexOf("@");if(t>=0&&(e=e.slice(0,t)),!e)return null;const n=e.indexOf("/");if(n>=0){const u=e.slice(0,n);if(u==="docker.io"||u==="index.docker.io")e=e.slice(n+1);else if(u.includes(".")||u.includes(":")||u==="localhost")return null}if(!e)return null;const o=e.lastIndexOf("/"),s=e.lastIndexOf(":");let r=e,d;s>o&&(r=e.slice(0,s),d=e.slice(s+1)||void 0);const l=r.split("/").filter(Boolean);if(l.length===0||l.length>2)return null;const c=/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/;return l.some(u=>u.includes("..")||!c.test(u))?null:{repository:l.length===2&&l[0]==="library"?l[1]:l.join("/"),tag:d}}function Ya(a,e,t){const n=De(a).find(o=>o.label===e);return n?Oe(a,n.path,"default",t):Mt(a,{name:e,type:"string",defaultExpr:t}).document}function Xa(a,e){if(!e)return!1;const t=Dt(a);if(!t)return!1;for(const n of de(a,t,"group"))for(const o of de(a,n.path,"task")){const s=le(a,o.path,"config");if(!s)continue;if(Jt(a,Ce(a,s.path,"image")).variableName===e)return!0}return!1}const X=(a,e)=>{var t;return((t=a==null?void 0:a.body)==null?void 0:t.nodes.filter(n=>n.kind==="block"&&n.name===e))||[]},ee=(a,e)=>{var t,n;return(n=(t=a==null?void 0:a.body)==null?void 0:t.nodes.find(o=>o.kind==="attribute"&&o.name===e))==null?void 0:n.expression};function oe(a){const e=ie(a);return e&&!e.includes("${")&&!e.includes("%{")?e:""}function Me(a){const e=new Map;for(const t of X(a,"template")){const n=Ye(ee(t,"data"));if(n.editable)for(const o of n.text.matchAll(/\{\{-?\s*with\s+secret\s+("(?:\\.|[^"\\])*")\s*-?\}\}([\s\S]*?)\{\{-?\s*end\s*-?\}\}/g)){const s=oe(o[1]);if(!s)continue;const r=e.get(s)||new Set;for(const d of o[2].matchAll(/\.Data\.data\.([A-Za-z_][A-Za-z0-9_]*)|index\s+\.Data\.data\s+"([A-Za-z_][A-Za-z0-9_]*)"/g))r.add(d[1]||d[2]);e.set(s,r)}}return Array.from(e,([t,n])=>({path:t,fields:Array.from(n)}))}function qt(a,e="default"){var s,r;const t=a.nodes.find(d=>d.kind==="block"&&d.name==="job");if(!t)throw new Error("Job block not found");const n=ee(t,"namespace"),o={namespace:n===void 0?e:oe(n),type:oe(ee(t,"type"))||"service",ports:[],services:[],secrets:[]};for(const d of X(t,"group")){for(const m of X(d,"network"))for(const u of X(m,"port")){const h=(s=u.labels)==null?void 0:s[0];h&&!h.includes("${")&&!h.includes("%{")&&o.ports.push({group:((r=d.labels)==null?void 0:r[0])||"",label:h})}const l=X(d,"task");for(const m of l)o.secrets.push(...Me(m));const c=(m,u)=>{var C;const h=oe(ee(m,"port")),g=u.filter(b=>{try{return JSON.parse(ee(X(b,"config")[0],"ports")||"[]").includes(h)}catch{return!1}}),O=g.length===1?g[0]:u.length===1?u[0]:void 0;o.services.push({name:oe(ee(m,"name")),provider:ee(m,"provider")===void 0?"consul":oe(ee(m,"provider")),port:h,group:((C=d.labels)==null?void 0:C[0])||"",image:oe(ee(X(O,"config")[0],"image")),secrets:O?Me(O):[]})};for(const m of X(d,"service"))c(m,l);for(const m of l)for(const u of X(m,"service"))c(u,[m])}return o}function Ht(a){const e=JSON.parse(a),t=e.Job||e;if(!t||!Array.isArray(t.TaskGroups))throw new Error("Expected Nomad Job JSON");const n=(r,d)=>({kind:"attribute",name:r,expression:JSON.stringify(d),leading:""}),o=(r,d,l)=>({kind:"block",name:r,labels:l?[l]:[],body:{nodes:d,trailing:""},leading:""}),s=r=>o("service",[...r.Name?[n("name",r.Name)]:[],...r.PortLabel?[n("port",r.PortLabel)]:[],...r.Provider?[n("provider",r.Provider)]:[]]);return{trailing:"",nodes:[o("job",[...t.Namespace?[n("namespace",t.Namespace)]:[],n("type",t.Type||"service"),...t.TaskGroups.map(r=>o("group",[...(r.Networks||[]).map(d=>o("network",[...[...d.ReservedPorts||[],...d.DynamicPorts||[]].filter(l=>l.Label).map(l=>o("port",[],l.Label))])),...(r.Services||[]).map(s),...(r.Tasks||[]).map(d=>{var l,c;return o("task",[o("config",[n("image",((l=d.Config)==null?void 0:l.image)||""),n("ports",((c=d.Config)==null?void 0:c.ports)||[])]),...(d.Services||[]).map(s),...(d.Templates||[]).map(m=>o("template",[n("data",m.EmbeddedTmpl||"")]))],d.Name)})],r.Name))],t.ID||t.Name)]}}const Ut={postgres:{host:"PGHOST",port:"PGPORT",fields:{username:"PGUSER",password:"PGPASSWORD",database:"PGDATABASE"}},mysql:{host:"MYSQL_HOST",port:"MYSQL_PORT",fields:{username:"MYSQL_USER",password:"MYSQL_PASSWORD",database:"MYSQL_DATABASE"}},redis:{host:"REDIS_HOST",port:"REDIS_PORT",fields:{password:"REDIS_PASSWORD"}}};function Ft(a){var h;if(!a.name||a.provider!=="nomad"||!a.port)return null;const e=((h=a.image.split("/").pop())==null?void 0:h.split(/[:@]/)[0])||"",t=a.name.replace(/[^A-Za-z0-9_-]/g,"_"),n=t.toUpperCase().replace(/-/g,"_"),o=/^[A-Za-z_]/.test(n)?n:`SERVICE_${n}`,s=Ut[e]||{host:`${o}_HOST`,port:`${o}_PORT`,fields:{}},r=[],d=[],l=[s.host,s.port];for(const g of a.secrets){const O=g.fields.filter(C=>s.fields[C]&&!l.includes(s.fields[C]));O.length&&(r.push(`{{ with secret ${JSON.stringify(g.path)} }}`,...O.map(C=>`${s.fields[C]}={{ index .Data.data ${JSON.stringify(C)} | toJSON }}`),"{{ end }}"),l.push(...O.map(C=>s.fields[C])),d.push(g.path))}const m=`${d.length?`vault {
  role = "app-reader"
  env  = false
}

`:""}template {
  destination = "secrets/${t}.env"
  env         = true
  perms       = "0600"
  change_mode = "restart"
  data        = <<-EOT
{{ with nomadService ${JSON.stringify(a.name)} }}
${s.host}={{ (index . 0).Address | toJSON }}
${s.port}={{ (index . 0).Port }}
{{ end }}
${r.length?`${r.join(`
`)}
`:""}EOT
}`,u=Array.from(new Set(d)).map(g=>`path ${JSON.stringify(g)} {
  capabilities = ["read"]
}`).join(`

`);return{task:m,policy:u,variables:l}}function en({source:a,clusterId:e,namespace:t,inputType:n="hcl",isAdmin:o,defaultExpanded:s=!1}){const{tr:r}=be(),d=je(),[l,c]=v.useState(s),[m,u]=v.useState(null);v.useEffect(()=>{if(!l||!a.trim()||!o)return;let b=!0;const T=window.setTimeout(async()=>{try{const D=n==="json"?Ht(a):(await bt(e,a)).document;b&&u({source:a,inputType:n,clusterId:e,document:D})}catch(D){b&&u({source:a,inputType:n,clusterId:e,error:(D==null?void 0:D.message)||r("无法解析当前配置","Cannot parse the current configuration")})}},400);return()=>{b=!1,window.clearTimeout(T)}},[l,a,n,e,o,r]);const h=(m==null?void 0:m.source)===a&&m.inputType===n&&m.clusterId===e?m:null,g=v.useMemo(()=>{if(!(h!=null&&h.document))return null;try{return qt(h.document,t)}catch{return null}},[h,t]),O=async b=>{try{await it(b),d.success(r("已复制连接配置","Connection configuration copied"))}catch(T){d.error((T==null?void 0:T.message)||r("复制失败，请手动复制","Copy failed; please copy manually"))}},C=(b,T)=>i.jsxs("div",{className:"min-w-0 overflow-hidden rounded-lg border border-slate-200/80 dark:border-slate-700",children:[i.jsxs("div",{className:"flex flex-wrap items-center justify-between gap-2 bg-slate-50 px-3 py-1.5 dark:bg-slate-900",children:[i.jsx("span",{className:"font-medium text-slate-700 dark:text-slate-200",children:b}),i.jsxs(z,{size:"sm",onClick:()=>void O(T),children:[i.jsx(ot,{className:"h-3 w-3"}),r("复制","Copy")]})]}),i.jsx("pre",{className:"max-h-80 overflow-auto bg-white p-3 text-[11px] leading-5 text-slate-700 dark:bg-slate-950 dark:text-slate-200",children:i.jsx("code",{children:T})})]});return i.jsxs("div",{className:"min-w-0 rounded-xl border border-indigo-200/80 bg-indigo-50/30 text-xs dark:border-indigo-500/25 dark:bg-indigo-950/15",children:[i.jsxs("button",{type:"button","aria-expanded":l,onClick:()=>c(!l),className:"flex w-full flex-wrap items-center gap-2 px-3.5 py-2.5 text-left",children:[l?i.jsx(ze,{className:"h-3.5 w-3.5 shrink-0 text-slate-400"}):i.jsx(He,{className:"h-3.5 w-3.5 shrink-0 text-slate-400"}),i.jsx(Et,{className:"h-3.5 w-3.5 shrink-0 text-indigo-500"}),i.jsx("span",{className:"font-semibold text-slate-800 dark:text-slate-100",children:r("连接与使用","Connect & Use")}),i.jsx("span",{className:"text-[11px] text-slate-500 dark:text-slate-400",children:r("服务发现 · 密钥读取 · 引用示例","Service discovery · Secrets · Examples")})]}),l&&i.jsxs("div",{className:"min-w-0 space-y-3 border-t border-indigo-200/60 px-3.5 py-3 dark:border-indigo-500/20",children:[i.jsxs("p",{className:"flex items-start gap-2 leading-5 text-slate-600 dark:text-slate-300",children:[i.jsx(Fe,{className:"mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-500"}),r("以下指引根据当前配置生成，不代表服务已经部署或健康。先部署此 Job，再在同一 Nomad 集群与 Namespace 的应用中引用。","This guide reflects the current configuration, not deployment or health status. Deploy this Job first, then reference it from an application in the same Nomad cluster and namespace.")]}),o?a.trim()?h!=null&&h.error?i.jsxs("p",{role:"alert",className:"break-words text-amber-700 dark:text-amber-300",children:[r("请先修正配置，连接示例暂不可用：","Fix the configuration before generating connection examples: "),h.error]}):h!=null&&h.document&&!g?i.jsx("p",{role:"alert",className:"text-amber-700 dark:text-amber-300",children:r("当前配置没有可识别的 Job，请先补全 Job 定义。","No Job was found in this configuration. Complete the Job definition first.")}):g?i.jsxs(i.Fragment,{children:[i.jsxs("div",{className:"flex flex-wrap items-center gap-2 text-slate-600 dark:text-slate-300",children:[i.jsx("span",{children:"Namespace"}),i.jsx(U,{tone:"blue",children:g.namespace||r("动态表达式，需确认实际值","Dynamic expression; confirm the resolved value")})]}),g.services.length===0&&i.jsx("div",{className:"space-y-2 rounded-lg border border-slate-200/80 bg-white/80 p-3 leading-5 dark:border-slate-800 dark:bg-slate-900/60",children:g.type==="batch"?i.jsx("p",{children:r("这是批处理任务，不提供常驻连接端口。运行后在「运行态 Jobs → Allocation → 日志与详情」查看完成状态、日志及生成文件；定时任务还需查看各次派生执行。","This batch Job does not expose a persistent endpoint. After running it, open Runtime Jobs → Allocation → Logs & Inspect for completion status, logs and files. For periodic Jobs, inspect each dispatched run.")}):g.ports.length===0?i.jsxs(i.Fragment,{children:[i.jsx("p",{children:r("当前未注册服务，也未声明网络端口。此类守护脚本或后台任务通常通过 Allocation 日志查看运行结果，不能直接添加引用未声明端口的 service 块。","No service or network port is declared. Inspect Allocation logs for daemon scripts and background tasks; do not add a service block referencing an undeclared port.")}),i.jsx("p",{children:r("若需供其他 Job 连接，先让应用监听端口，在对应 Group 的 network 中声明端口，并按驱动要求完成 Task 的端口绑定，再添加服务注册。","To accept connections from other Jobs, make the application listen, declare the port in its Group network, bind it to the Task as required by the driver, and then register a service.")})]}):i.jsxs(i.Fragment,{children:[i.jsx("p",{children:r("当前未注册服务，其他 Job 无法通过 nomadService 发现它。选择与应用监听端口对应的一项，将配置放入标注的 Group 并替换服务名；确认应用实际监听该端口且 Task 已完成端口绑定。","No service is registered, so other Jobs cannot discover it with nomadService. Choose the entry matching the application listener, add it to the indicated Group, and replace the service name. Ensure the application listens on that port and the Task binds it.")}),g.ports.map((b,T)=>i.jsx("div",{children:C(r(`服务注册示例 · Group: ${b.group} · port: ${b.label}`,`Service registration · Group: ${b.group} · port: ${b.label}`),`service {
  name     = "your-service"
  provider = "nomad"
  port     = ${JSON.stringify(b.label)}
}`)},`${b.group}-${b.label}-${T}`)),i.jsx("p",{children:r("只查看本任务的运行结果时，可直接进入运行态 Jobs 查看 Allocation 日志和端口。","To inspect this task directly, open its Allocation logs and ports in Runtime Jobs.")})]})}),g.services.map((b,T)=>{var M;const D=g.namespace?Ft(b):null;return i.jsxs("div",{className:"min-w-0 space-y-3 rounded-lg border border-slate-200/80 bg-white/80 p-3 dark:border-slate-800 dark:bg-slate-900/60",children:[i.jsxs("div",{className:"flex flex-wrap items-center gap-2",children:[i.jsx("span",{className:"break-all font-semibold text-slate-800 dark:text-slate-100",children:b.name||r("服务名为动态表达式或未设置","Dynamic or unset service name")}),i.jsx(U,{tone:"neutral",children:b.provider||r("动态 provider","Dynamic provider")}),i.jsxs("span",{className:"break-all text-slate-500 dark:text-slate-400",children:["Group: ",b.group," · port: ",b.port||r("未确定","unresolved")]})]}),b.secrets.length>0&&i.jsxs("div",{className:"space-y-1 leading-5 text-slate-600 dark:text-slate-300",children:[i.jsx("div",{className:"font-medium",children:r("Vault 模板读取路径与字段（不显示密钥值）","Vault template paths and fields (values are never displayed)")}),b.secrets.map((L,J)=>i.jsxs("p",{className:"break-all",children:[i.jsx("code",{children:L.path}),L.fields.length>0&&i.jsxs(i.Fragment,{children:[" · ",L.fields.join(", ")]})]},J))]}),D?i.jsxs(i.Fragment,{children:[i.jsx("p",{className:"leading-5 text-slate-600 dark:text-slate-300",children:r(`将以下片段放入调用方应用的 Task 中，调用方 Job 的 namespace 设为 ${JSON.stringify(g.namespace)}。应用需要读取这些环境变量：${D.variables.join("、")}；变量名应按应用要求调整。`,`Place this snippet inside the consuming application's Task and set its Job namespace to ${JSON.stringify(g.namespace)}. The application must read ${D.variables.join(", ")}; adapt variable names to its configuration.`)}),C(r("调用方 Task 配置","Consumer Task configuration"),D.task),D.policy&&i.jsxs(i.Fragment,{children:[i.jsx("p",{className:"leading-5 text-slate-600 dark:text-slate-300",children:r("app-reader 是调用方自己的 Vault Role 占位名。请在「集群联动」的对应联动中添加 Role，将「允许使用的 Nomad Namespace」设为调用方的 Namespace，再把下方策略粘贴到「高级选项 → 自定义 Policy HCL」，保存并应用后替换示例中的 Role 名称。","app-reader is a placeholder for the consuming application’s own Vault Role. Add a Role in the matching Cluster Integration, set Allowed Nomad Namespace to the consumer namespace, and paste the policy below into Advanced Options → Custom Policy HCL. Save and apply it, then replace the Role name in the example.")}),i.jsx("p",{className:"leading-5 text-slate-500 dark:text-slate-400",children:r("同时引用多个服务时，Task 只保留一个 vault 块，合并所需路径的读取策略并授权给同一个应用 Role，各 template 块分别保留。","For multiple dependencies, keep one vault block, merge the required read policies into one application Role, and keep each template block.")}),((M=b.image.split("/").pop())==null?void 0:M.startsWith("mysql:"))&&i.jsx("p",{className:"leading-5 text-slate-500 dark:text-slate-400",children:r("示例不注入 root_password。Vault 权限按路径生效，建议将业务账号凭据放到独立路径，与 Root 密码隔离，并同步更新提供方和调用方配置。","The example does not inject root_password. Vault authorizes entire paths; keep application credentials at a separate path from the root password and update both provider and consumer configurations.")}),C(r("调用方 Vault Policy · 只读","Consumer Vault Policy · Read only"),D.policy)]}),b.secrets.length>0&&!D.policy&&i.jsx("p",{className:"leading-5 text-slate-500 dark:text-slate-400",children:r("此示例仅生成地址变量。自定义镜像或密钥字段需按上方路径与字段列表自行补充 Vault 读取模板和应用配置。","This example generates only address variables. For custom images or secret fields, add the Vault template and application configuration using the paths and fields listed above.")}),i.jsx("p",{className:"leading-5 text-slate-500 dark:text-slate-400",children:r("nomadService 获取服务注册的地址和端口，请确认调用方容器的网络可达该地址；发现 IPv6 地址时，调用方需具备 IPv6 连通性，拼接 URL 时使用 [IPv6]:端口。示例取首个实例；多个数据库实例需自行确定主库。未发现服务时不会生成地址变量，应用需等待依赖就绪。连接或密钥变化会触发应用 Task 重启。","nomadService returns the registered address and port; ensure the consuming container can reach it. An IPv6 address requires IPv6 connectivity; wrap it in brackets when building a URL: [IPv6]:port. This example selects the first instance; select the primary explicitly for database clusters. No address variables are generated until a service is discovered, so the application must wait for dependencies. Connection or secret changes restart the consuming Task.")})]}):i.jsx("p",{className:"leading-5 text-amber-700 dark:text-amber-300",children:b.provider&&b.provider!=="nomad"?r("此服务未使用 Nomad provider，不能直接套用 nomadService 示例。请使用对应的服务发现方式，或先将 provider 改为 nomad。","This service does not use the Nomad provider. Use its matching discovery mechanism or switch its provider to nomad before using nomadService."):r("请先将服务名、port 和 Namespace 配置为明确值，再生成可复制的连接示例。","Set explicit service name, port and namespace values before generating a copyable connection example.")})]},`${b.group}-${T}`)}),g.services.length===0&&g.secrets.length>0&&i.jsxs("p",{className:"break-all leading-5 text-slate-500 dark:text-slate-400",children:[r("本任务读取的 Vault 路径：","Vault paths read by this task: "),Array.from(new Set(g.secrets.map(b=>b.path))).join("、")]})]}):i.jsxs("p",{role:"status",className:"flex items-center gap-2 text-slate-500 dark:text-slate-400",children:[i.jsx(ke,{className:"h-3.5 w-3.5 animate-spin"}),r("正在读取当前配置…","Reading the current configuration...")]}):i.jsx("p",{className:"text-slate-500 dark:text-slate-400",children:r("填写 Job 配置后即可查看连接指引。","Enter a Job configuration to view its connection guide.")}):i.jsx("p",{className:"text-slate-500 dark:text-slate-400",children:r("请联系管理员查看配置并生成连接示例。","Ask an administrator to inspect the configuration and generate connection examples.")})]})]})}function Bt(a){return typeof a=="object"&&a!==null&&!Array.isArray(a)}function Gt(a){return a===null||["string","number","boolean"].includes(typeof a)}function tt(a){return Object.values(a).every(Gt)}function pe(a){return a!=null&&String(a).trim()!==""}function at(a,e={}){const t={...a.existingData},n=!!e.includeEmptyRequired;for(const o of a.requiredKeys){const s=a.values[o]??"";(n||s!=="")&&(t[o]=s)}for(const o of a.optionalKeys){const s=a.values[o]??"";s.trim()!==""?t[o]=s:a.existingData[o]!==void 0&&s===""&&delete t[o]}for(const o of a.extraRows){const s=o.key.trim();s&&(t[s]=o.value)}if(e.includeEmptyOptionalFallback&&Object.keys(t).length===0&&a.optionalKeys.length>0)for(const o of a.optionalKeys)t[o]=a.values[o]??"";return t}function we(a){const e=at(a,{includeEmptyRequired:!0,includeEmptyOptionalFallback:!0});return JSON.stringify(e,null,2)}function he(a,e,t,n={}){let o;try{o=JSON.parse(a.trim()||"{}")}catch{return{ok:!1,errorCode:"invalid_json"}}if(!Bt(o))return{ok:!1,errorCode:"not_object"};if(n.requireFlatForForm&&!tt(o))return{ok:!1,errorCode:"nested_value"};const s=new Set([...e,...t]),r={};for(const m of s){const u=o[m];r[m]=u==null?"":String(u)}const d=[];let l=0;for(const[m,u]of Object.entries(o))s.has(m)||d.push({id:`json-row-${l++}-${m}`,key:m,value:u==null?"":String(u)});const c=t.some(m=>pe(o[m]));return{ok:!0,data:o,values:r,extraRows:d,hasFilledOptional:c}}function qe(a,e){return e.filter(t=>!pe(a[t]))}const zt=/(pass|secret|token|key)/i;function Ne(a=24){var o;const e="ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789",t=new Uint8Array(a);if(typeof window<"u"&&((o=window.crypto)!=null&&o.getRandomValues))window.crypto.getRandomValues(t);else for(let s=0;s<a;s++)t[s]=Math.floor(Math.random()*256);let n="";for(let s=0;s<a;s++)n+=e[t[s]%e.length];return n}function tn({open:a,action:e,secretHints:t,onClose:n,onFixed:o}){const{locale:s,tr:r}=be(),d=je(),[l,c]=v.useState(!1),[m,u]=v.useState(!1),[h,g]=v.useState(""),[O,C]=v.useState(0),[b,T]=v.useState("form"),[D,M]=v.useState({}),[L,J]=v.useState({}),[K,Z]=v.useState({}),[N,q]=v.useState([]),[$,R]=v.useState("{}"),[ae,Y]=v.useState(!1),V=v.useMemo(()=>(e==null?void 0:e.required_keys)||[],[e]),H=v.useMemo(()=>(e==null?void 0:e.optional_keys)||[],[e]),me=p=>{var k;return!!((k=t==null?void 0:t[p])!=null&&k.secret)||zt.test(p)};v.useEffect(()=>{var ne;if(!a||!(e!=null&&e.vault_cluster_id)||!e.mount||!e.secret_path)return;const{vault_cluster_id:p,mount:k,secret_path:x}=e;let _=!0;const y=e.required_keys||[],B=e.optional_keys||[];c(!0),u(!1),g(""),C(0),T("form"),M({}),Z({}),q([]);const I={};for(const j of[...y,...B]){const G=(ne=t==null?void 0:t[j])==null?void 0:ne.defaultValue;I[j]=G??""}J(I),R(we({existingData:{},requiredKeys:y,optionalKeys:B,values:I,extraRows:[]}));const re=B.some(j=>["ali_key","ali_secret","cf_token","cf_account_id","cf_zone_id"].includes(j));return Y(y.length===0||re),kt(p,k,x).then(j=>{var Ae,Re;if(!_)return;const G=(j.secret&&"data"in j.secret?j.secret.data:{})||{},nt=Number(((Re=(Ae=j.secret)==null?void 0:Ae.metadata)==null?void 0:Re.version)??0);M(G),C(nt);const ge={...I};for(const fe of Object.keys(ge))G[fe]!==void 0&&G[fe]!==null&&(ge[fe]=String(G[fe]));J(ge),R(we({existingData:G,requiredKeys:y,optionalKeys:B,values:ge,extraRows:[]})),tt(G)||T("json")}).catch(async()=>{var j;if(_)try{const G=await yt(p,k,x);if(!_)return;C(Number(((j=G.metadata)==null?void 0:j.current_version)??0))}catch{_&&C(0)}}).finally(()=>{_&&c(!1)}),()=>{_=!1}},[a,e,t]);const P=v.useMemo(()=>b==="json"?he($,V,H):null,[b,$,V,H]),W=v.useMemo(()=>b==="json"?P!=null&&P.ok?V.filter(p=>me(p)&&!pe(P.data[p])):[]:V.filter(p=>me(p)&&!(L[p]||"").trim()),[b,P,V,L]),Q=()=>{if(b==="json"){const p=he($,V,H);if(!p.ok){g(r("请先修正 JSON 语法后再自动生成密码","Fix JSON syntax before generating passwords"));return}const k={...p.data};for(const x of W)k[x]=Ne(24);R(JSON.stringify(k,null,2));return}J(p=>{const k={...p};for(const x of W)k[x]=Ne(24);return k}),Z(p=>{const k={...p};for(const x of W)k[x]=!0;return k})},ye=p=>{if(p===b)return;if(g(""),p==="json"){R(we({existingData:D,requiredKeys:V,optionalKeys:H,values:L,extraRows:N})),T("json");return}const k=he($,V,H,{requireFlatForForm:!0});if(!k.ok){k.errorCode==="invalid_json"?g(r("当前 JSON 语法不合法，请修正后再切换到表单模式","Invalid JSON syntax; fix errors before switching to Form mode")):k.errorCode==="not_object"?g(r("JSON 顶层必须是键值对对象才能切换到表单模式","Top-level JSON must be a key-value object to switch to Form mode")):g(r("包含嵌套对象或数组，请继续在 JSON 源码模式下编辑","Contains nested objects or arrays; edit in Raw JSON mode"));return}M({}),J(k.values),q(k.extraRows),k.hasFilledOptional&&Y(!0),T("form")},xe=async p=>{if(p.preventDefault(),!(e!=null&&e.vault_cluster_id)||!e.mount||!e.secret_path||m)return;g("");let k;if(b==="json"){const x=he($,V,H);if(!x.ok){g(x.errorCode==="not_object"?r('JSON 顶层必须是键值对对象，例如 {"key": "value"}','Top-level JSON must be a key-value object, e.g. {"key": "value"}'):r("KV 数据必须是合法 JSON","KV data must be valid JSON"));return}const _=qe(x.data,V);if(_.length>0){g(r(`请先填写必填字段：${_.join("、")}`,`Please fill required field(s): ${_.join(", ")}`));return}k=x.data}else{const x=qe(L,V);if(x.length>0){g(r(`请先填写必填字段：${x.join("、")}`,`Please fill required field(s): ${x.join(", ")}`));return}k=at({existingData:D,requiredKeys:V,optionalKeys:H,values:L,extraRows:N})}if(Object.keys(k).length===0){g(r("请至少填写一个密钥字段","Please provide at least one secret field"));return}u(!0);try{await xt(e.vault_cluster_id,e.mount,e.secret_path,{data:k,cas:O}),await Promise.resolve(o()),d.success(r(`已写入 Vault 密钥 ${e.mount}/${e.secret_path}`,`Saved Vault secret ${e.mount}/${e.secret_path}`)),n()}catch(x){g((x==null?void 0:x.message)||r("写入 Vault 密钥失败","Failed to write Vault secret"))}finally{u(!1)}},A=(p,k)=>{const x=me(p),_=!!K[p],y=t==null?void 0:t[p],B=s==="en"&&(y==null?void 0:y.placeholderEn)||(y==null?void 0:y.placeholder)||(x?r("输入密钥值","Enter secret value"):r(`输入 ${p}`,`Enter ${p}`)),I=s==="en"&&(y==null?void 0:y.hintEn)||(y==null?void 0:y.hint),re=pe(L[p]),ne=k&&!re;return i.jsxs("div",{className:"space-y-1",children:[i.jsxs("div",{className:"flex flex-wrap items-center justify-between gap-1.5",children:[i.jsxs("label",{className:"flex items-center gap-1.5 font-mono text-[11px] font-semibold text-slate-800 dark:text-slate-100",children:[i.jsx("span",{children:p}),k&&i.jsx("span",{className:"text-rose-500",children:"*"}),ne&&i.jsx(U,{tone:"red",children:r("缺失","Missing")}),re&&i.jsx(U,{tone:"green",children:r("已填","OK")})]}),I&&i.jsx("span",{className:"text-[11px] text-slate-400 dark:text-slate-500",children:I})]}),i.jsxs("div",{className:"flex items-center gap-1.5",children:[i.jsx("input",{type:x&&!_?"password":"text",value:L[p]??"",disabled:m,onChange:j=>J(G=>({...G,[p]:j.target.value})),placeholder:B,className:"w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-400 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"}),x&&i.jsxs(i.Fragment,{children:[i.jsx("button",{type:"button",title:_?r("隐藏","Hide"):r("显示","Show"),onClick:()=>Z(j=>({...j,[p]:!j[p]})),className:"rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-700 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800",children:_?i.jsx(dt,{className:"h-3.5 w-3.5"}):i.jsx(ct,{className:"h-3.5 w-3.5"})}),i.jsxs(z,{type:"button",size:"sm",disabled:m,title:r("随机生成 24 位强密钥","Generate 24-char random secret"),onClick:()=>{J(j=>({...j,[p]:Ne(24)})),Z(j=>({...j,[p]:!0}))},children:[i.jsx(Le,{className:"h-3.5 w-3.5"}),i.jsx("span",{children:r("随机生成","Generate")})]})]})]})]},p)};return i.jsx(Be,{open:a,title:r(`写入 Vault 密钥 · ${(e==null?void 0:e.mount)||"secret"}/${(e==null?void 0:e.secret_path)||""}`,`Write Vault Secret · ${(e==null?void 0:e.mount)||"secret"}/${(e==null?void 0:e.secret_path)||""}`),onClose:m?()=>{}:n,wide:!0,children:e?i.jsxs("form",{onSubmit:p=>void xe(p),className:"space-y-4 text-xs",children:[i.jsx(Ge,{message:h,onClose:()=>g("")}),i.jsxs("div",{className:"flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-900/50",children:[i.jsxs("div",{className:"flex flex-wrap items-center gap-2 text-slate-600 dark:text-slate-300",children:[i.jsx(Te,{className:"h-4 w-4 text-emerald-600 shrink-0"}),i.jsxs("span",{children:[r("Vault 集群：","Vault Cluster: "),i.jsx("strong",{className:"font-semibold text-slate-900 dark:text-slate-100",children:e.vault_cluster||e.vault_cluster_id})]}),i.jsx("span",{children:"·"}),i.jsxs("code",{className:"font-mono text-slate-800 dark:text-slate-200",children:[e.mount,"/",e.secret_path]}),O>0&&i.jsx(U,{tone:"blue",children:r(`更新 v${O}（保留已有字段）`,`Updating v${O} (preserves existing keys)`)})]}),W.length>0&&i.jsxs(z,{type:"button",size:"sm",onClick:Q,children:[i.jsx(Le,{className:"h-3.5 w-3.5"}),i.jsx("span",{children:r("一键生成缺失密码","Generate Missing Passwords")})]})]}),l?i.jsxs("div",{className:"flex items-center justify-center gap-2 py-8 text-slate-500",children:[i.jsx(ke,{className:"h-4 w-4 animate-spin"}),i.jsx("span",{children:r("正在读取当前密钥状态…","Loading current secret state...")})]}):i.jsxs("div",{className:"space-y-4",children:[i.jsx(vt,{variant:"underline",tabs:[{id:"form",label:r("键值对表单","Key-Value Form")},{id:"json",label:r("JSON 源码","Raw JSON")}],active:b,onChange:p=>ye(p)}),b==="json"?i.jsxs("div",{className:"space-y-3",children:[i.jsx(Ke,{label:r("Secret 数据（JSON）","Secret Data (JSON)"),value:$,onChange:R,height:"260px",readOnly:m}),V.length>0&&i.jsxs("div",{className:"flex flex-wrap items-center gap-1.5 rounded-xl border border-slate-200/80 bg-slate-50/70 px-3 py-2 dark:border-slate-800 dark:bg-slate-950/40",children:[i.jsx("span",{className:"text-[11px] font-medium text-slate-600 dark:text-slate-300",children:r("模板必填字段：","Required fields:")}),V.map(p=>{const k=(P==null?void 0:P.ok)&&pe(P.data[p]);return i.jsxs(U,{tone:k?"green":"red",children:[i.jsx("span",{className:"font-mono",children:p}),i.jsx("span",{className:"ml-1",children:k?r("已填","OK"):r("缺失","Missing")})]},p)})]}),P&&!P.ok&&i.jsx("p",{className:"text-[11px] text-amber-600 dark:text-amber-400",children:P.errorCode==="not_object"?r('顶层必须是 JSON 对象（{ "key": "value" }）。','Top-level value must be a JSON object ({ "key": "value" }).'):r("当前 JSON 语法尚未闭合或有误，请检查括号与引号。","JSON syntax is incomplete or invalid; check braces and quotes.")})]}):i.jsxs(i.Fragment,{children:[V.length>0&&i.jsxs("div",{className:"space-y-3",children:[i.jsx("div",{className:"font-semibold text-slate-800 dark:text-slate-100",children:r("模板必需字段","Required Fields")}),i.jsx("div",{className:"space-y-2.5",children:V.map(p=>A(p,!0))})]}),H.length>0&&i.jsxs("div",{className:"rounded-xl border border-slate-200/80 bg-slate-50/40 p-3 dark:border-slate-800 dark:bg-slate-950/30",children:[i.jsxs("button",{type:"button",onClick:()=>Y(p=>!p),className:"flex w-full items-center justify-between text-left font-medium text-slate-700 dark:text-slate-200",children:[i.jsx("span",{children:r(`可选字段（${H.length} 项）`,`Optional Fields (${H.length})`)}),i.jsx("span",{className:"text-[11px] text-indigo-600 dark:text-indigo-400",children:ae?r("收起","Hide"):r("展开填写","Expand")})]}),ae&&i.jsx("div",{className:"mt-3 space-y-2.5",children:H.map(p=>A(p,!1))})]}),i.jsxs("div",{className:"space-y-2",children:[i.jsxs("div",{className:"flex items-center justify-between",children:[i.jsx("span",{className:"font-medium text-slate-600 dark:text-slate-300",children:r("附加自定义字段（可选）","Additional Custom Fields (Optional)")}),i.jsxs(z,{type:"button",size:"sm",disabled:m,onClick:()=>q(p=>[...p,{id:`${Date.now()}-${p.length}`,key:"",value:""}]),children:[i.jsx(_t,{className:"h-3.5 w-3.5"}),i.jsx("span",{children:r("添加字段","Add Field")})]})]}),N.map(p=>i.jsxs("div",{className:"grid grid-cols-[1fr_1.4fr_auto] gap-2",children:[i.jsx("input",{value:p.key,disabled:m,onChange:k=>q(x=>x.map(_=>_.id===p.id?{..._,key:k.target.value}:_)),placeholder:r("字段名","Key"),className:"rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"}),i.jsx("input",{value:p.value,disabled:m,onChange:k=>q(x=>x.map(_=>_.id===p.id?{..._,value:k.target.value}:_)),placeholder:r("字段值","Value"),className:"rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"}),i.jsx("button",{type:"button",onClick:()=>q(k=>k.filter(x=>x.id!==p.id)),className:"rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15",children:i.jsx(lt,{className:"h-3.5 w-3.5"})})]},p.id))]})]})]}),i.jsxs("div",{className:"flex justify-end gap-2 pt-1",children:[i.jsx(z,{type:"button",disabled:m,onClick:n,children:r("取消","Cancel")}),i.jsxs(z,{type:"submit",variant:"primary",loading:m,disabled:l,children:[i.jsx(Te,{className:"h-3.5 w-3.5"}),i.jsx("span",{children:r("写入 Vault","Save to Vault")})]})]})]}):null})}function an({open:a,action:e,clusterMode:t,onClose:n,onFixed:o}){const{tr:s}=be(),r=je(),{openTask:d}=mt(),[l,c]=v.useState(""),[m,u]=v.useState("default"),[h,g]=v.useState(""),[O,C]=v.useState(""),[b,T]=v.useState(!1),[D,M]=v.useState(!0),[L,J]=v.useState(!1),[K,Z]=v.useState(!1),[N,q]=v.useState(!1),[$,R]=v.useState(""),[ae,Y]=v.useState(""),[V,H]=v.useState(""),[me,P]=v.useState("");v.useEffect(()=>{!a||!e||(c(e.role_name||""),u(e.namespace||"default"),g((e.secret_paths||[]).join(", ")),C(e.custom_policy_hcl||""),T(!!e.custom_policy_hcl),M(!0),J(!1),Z(!1),q(!1),R(""),Y(""),H(""),P(""))},[a,e]),v.useEffect(()=>{if(!a||!$)return;let A=!0;const p=async(_,y)=>{if(A){if(Y(_),ft(_)){P(y||s("应用联动任务失败，可点击右侧按钮打开任务日志查看详情","Failed to apply integration; open task logs for details"));return}await Promise.resolve(o()),A&&(r.success(e!=null&&e.needs_apply_only?s(`联动「${e.integration_name||""}」已应用生效`,`Integration "${e.integration_name||""}" applied`):s(`Vault Role「${l}」已创建并生效`,`Vault Role "${l}" saved and active`)),n())}},k=pt($,{onEvent:(_,y)=>{A&&(_==="step"&&(y!=null&&y.name)?H(y.name):_==="done"&&y&&(k(),p(y.status||"succeeded",y.error)))}}),x=window.setInterval(()=>{ut($).then(_=>{var B,I;const y=((B=_.operation)==null?void 0:B.status)||"";y&&!Ve(y)&&(window.clearInterval(x),k(),p(y,(I=_.operation)==null?void 0:I.error_message))}).catch(()=>{})},2500);return()=>{A=!1,window.clearInterval(x),k()}},[a,$,l,e==null?void 0:e.needs_apply_only,e==null?void 0:e.integration_name]);const W=!!$&&(!ae||Ve(ae)),Q=N||W,ye=async A=>{var x,_,y,B;if(A.preventDefault(),!(e!=null&&e.integration_id)||Q)return;P("");const p=!!e.needs_apply_only,k=h.split(/[\n,]/).map(I=>I.trim()).filter(Boolean);if(!p){if(!l.trim()){P(s("请填写 Vault Role 名称","Please enter a Vault Role name"));return}if(k.length===0&&!O.trim()){P(s("请至少填写一条授权 Secret 路径或自定义 Policy HCL","Provide at least one secret path or custom Policy HCL"));return}}q(!0);try{if(!p){const j={role_name:l.trim(),policy_mode:e.policy_mode||"explicit",secret_paths:k,custom_policy_hcl:O.trim(),bound_claims:{nomad_namespace:m.trim()||"default"}};e.policy_name&&(j.policy_name=e.policy_name),e.token_period&&(j.token_period=e.token_period),await St(e.integration_id,e.role_id||void 0,j)}if(!p&&!D){await Promise.resolve(o()),r.success(s(`Vault Role「${l.trim()}」已保存为草稿`,`Vault Role "${l.trim()}" saved as draft`)),n();return}const I=await wt(e.integration_id);if((_=(x=I.plan)==null?void 0:x.errors)!=null&&_.length)throw new Error(I.plan.errors.join(`
`));const re=t==="single"&&((y=I.plan)==null?void 0:y.scope)==="vault_and_nomad";if(re&&!K){J(!0),P(s("应用此联动将重启单节点 Nomad Server 并造成短暂中断，请先勾选下方确认框后再继续。","Applying this integration restarts the single-node Nomad Server briefly. Check the confirmation box below to continue."));return}const ne=await Nt(e.integration_id,{confirm_single_node:re&&K});(B=ne.task)!=null&&B.id?(R(ne.task.id),Y("running"),d(ne.task.id,s(`应用联动：${e.integration_name||e.role_name||""}`,`Apply Integration: ${e.integration_name||e.role_name||""}`))):(await Promise.resolve(o()),r.success(s("联动已应用生效","Integration applied")),n())}catch(I){P((I==null?void 0:I.message)||s("操作失败","Operation failed"))}finally{q(!1)}},xe=e!=null&&e.needs_apply_only?s("应用 Nomad-Vault 联动","Apply Nomad-Vault Integration"):e!=null&&e.role_id?s(`一键修复 Vault Role · ${e.role_name||""}`,`Fix Vault Role · ${e.role_name||""}`):s(`一键创建 Vault Role · ${(e==null?void 0:e.role_name)||""}`,`Create Vault Role · ${(e==null?void 0:e.role_name)||""}`);return i.jsx(Be,{open:a,title:xe,onClose:W?()=>{}:n,wide:!0,children:e?i.jsxs("form",{onSubmit:A=>void ye(A),className:"space-y-4 text-xs",children:[i.jsx(Ge,{message:me,onClose:()=>P("")}),i.jsxs("div",{className:"flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-900/50",children:[i.jsx(Ee,{className:"h-4 w-4 text-indigo-500 shrink-0"}),i.jsxs("span",{className:"text-slate-600 dark:text-slate-300",children:[s("目标联动：","Target Integration: "),i.jsx("strong",{className:"font-semibold text-slate-900 dark:text-slate-100",children:e.integration_name||e.integration_id})]}),e.role_id&&!e.needs_apply_only&&i.jsx(U,{tone:"amber",children:s("将更新已有 Role","Updating existing Role")})]}),e.needs_apply_only?i.jsx("p",{className:"leading-5 text-slate-600 dark:text-slate-300",children:s("即将对联动配置执行 Plan 并下发应用，使草稿 Role 或最新 CA 配置生效。仅更新 Vault Role 时不会重启 Nomad Server。","This will plan and apply the integration so pending roles or updated CA certificates become active. Vault-only role updates do not restart Nomad Server.")}):i.jsxs("div",{className:"space-y-3",children:[i.jsxs("div",{className:"grid gap-3 sm:grid-cols-2",children:[i.jsx(ve,{label:s("Vault Role 名称","Vault Role Name"),value:l,disabled:!!e.role_id||Q,onChange:A=>c(A.target.value),placeholder:s("例：postgres","e.g. postgres")}),i.jsx(ve,{label:s("允许 Nomad Namespace","Allowed Nomad Namespace"),value:m,disabled:Q,onChange:A=>u(A.target.value),placeholder:s("默认：default","Default: default")})]}),i.jsx(ve,{label:s("授权 KV 逻辑路径（逗号分隔，不含 /data/）","Authorized KV Logical Paths (comma-separated, without /data/)"),value:h,disabled:Q,onChange:A=>g(A.target.value),placeholder:s("例：secret/apps/postgres","e.g. secret/apps/postgres"),hint:s("已根据当前模板自动推导所需路径；精确路径不含子路径，如需目录通配可用 /*。","Automatically inferred from the current template; exact paths do not include subpaths (use /* for wildcards).")}),i.jsxs("div",{className:"rounded-xl border border-slate-200/80 bg-slate-50/50 p-3 dark:border-slate-800 dark:bg-slate-950/40",children:[i.jsxs("button",{type:"button",onClick:()=>T(A=>!A),className:"flex w-full items-center justify-between text-left font-medium text-slate-700 dark:text-slate-200",children:[i.jsx("span",{children:s("自定义 Vault Policy HCL（写权限或细粒度策略）","Custom Vault Policy HCL (write permissions or fine-grained rules)")}),i.jsx("span",{className:"text-[11px] text-indigo-600 dark:text-indigo-400",children:b?s("收起","Hide"):O.trim()?s("已填入 · 展开查看","Pre-filled · Expand"):s("展开选填","Expand optional")})]}),b&&i.jsxs("div",{className:"mt-2.5 space-y-1.5",children:[i.jsx(Ke,{label:s("自定义 Vault Policy HCL","Custom Vault Policy HCL"),value:O,onChange:C,textarea:{rows:6,disabled:Q,placeholder:`path "secret/data/..." {
  capabilities = ["read"]
}`,className:"w-full rounded-lg border border-slate-200 bg-white p-2.5 font-mono text-[11px] text-slate-900 focus:border-indigo-400 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"}}),i.jsx("p",{className:"text-[11px] text-slate-500 dark:text-slate-400",children:s("留空则按上方路径自动生成只读 Policy；填入后将以该 HCL 覆盖默认策略。","Leave blank to auto-generate a read-only policy from the paths above; non-empty HCL overrides the default policy.")})]})]}),i.jsxs("label",{className:"flex items-center gap-2 cursor-pointer text-slate-700 dark:text-slate-200",children:[i.jsx("input",{type:"checkbox",checked:D,disabled:Q,onChange:A=>M(A.target.checked)}),i.jsx("span",{children:s("保存后立即应用联动（仅新增/修改 Role 时只更新 Vault，不重启 Nomad）","Apply integration immediately after saving (role-only updates touch Vault only without restarting Nomad)")})]})]}),L&&i.jsxs("label",{className:"flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-amber-950 cursor-pointer dark:border-amber-500/40 dark:bg-amber-950/30 dark:text-amber-100",children:[i.jsx("input",{type:"checkbox",className:"mt-0.5",checked:K,disabled:Q,onChange:A=>Z(A.target.checked)}),i.jsx("span",{className:"leading-5",children:s("我了解当前为单节点 Nomad 集群，应用联动会重启 Nomad Server 并造成短暂服务中断。","I understand this is a single-node Nomad cluster and applying the integration will briefly restart Nomad Server.")})]}),$&&i.jsxs("div",{className:"flex items-center justify-between gap-3 rounded-xl border border-indigo-200 bg-indigo-50/70 px-3.5 py-2.5 dark:border-indigo-500/30 dark:bg-indigo-950/30",children:[i.jsxs("div",{className:"flex items-center gap-2 text-indigo-900 dark:text-indigo-200",children:[W?i.jsx(ke,{className:"h-4 w-4 animate-spin shrink-0"}):i.jsx(Ue,{className:"h-4 w-4 text-emerald-600 shrink-0"}),i.jsx("span",{children:W?V||s("正在应用联动配置，请稍候…","Applying integration configuration..."):s("联动应用已完成","Integration apply completed")})]}),i.jsxs(z,{type:"button",size:"sm",onClick:()=>d($,s(`应用联动：${e.integration_name||""}`,`Apply Integration: ${e.integration_name||""}`)),children:[i.jsx(gt,{className:"h-3.5 w-3.5"}),i.jsx("span",{children:s("查看任务日志","Task Logs")})]})]}),i.jsxs("div",{className:"flex justify-end gap-2 pt-1",children:[i.jsx(z,{type:"button",disabled:W,onClick:n,children:s("取消","Cancel")}),i.jsxs(z,{type:"submit",variant:"primary",loading:Q,children:[i.jsx(Ee,{className:"h-3.5 w-3.5"}),i.jsx("span",{children:e.needs_apply_only?s("立即应用联动","Apply Integration"):D?s("保存并应用联动","Save & Apply"):s("仅保存草稿","Save Draft")})]})]})]}):null})}export{qa as $,ia as A,Et as B,ba as C,At as D,_a as E,la as F,Ba as G,Oe as H,Ga as I,fa as J,Xa as K,da as L,Fa as M,wa as N,$a as O,La as P,Ja as Q,Rt as R,ga as S,Na as T,It as U,an as V,Jt as W,Ra as X,$t as Y,Pa as Z,Oa as _,pa as a,Ha as a0,Ye as a1,za as a2,Wa as a3,Qa as a4,Ka as a5,Ca as a6,ja as a7,Ya as a8,Ta as a9,Vt as aa,Aa as ab,Da as ac,Ma as ad,Sa as ae,We as af,jt as ag,ya as ah,w as ai,ka as aj,ha as ak,Ct as al,Qe as am,Mt as an,ma as b,ua as c,en as d,tn as e,xa as f,ca as g,Ea as h,Ua as i,Lt as j,S as k,Ia as l,Va as m,te as n,de as o,Pt as p,ie as q,Ce as r,le as s,E as t,Ze as u,Dt as v,De as w,Za as x,va as y,Je as z};
