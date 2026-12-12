import{a as $,aV as f,bC as w,a5 as y,A as v,a6 as P,a8 as p,be as b,a7 as S,bf as E}from"./index-DiUrhPGe.js";function r(t){return`${v}/vault/${P(t)}`}function T(t){return $(`${v}/clusters/${P(t)}/status`)}function A(t){return $(`${v}/clusters/${P(t)}/snapshots`)}function x(t){return $(`${r(t)}/key-generations`)}function K(t,e){return p(`${r(t)}/init`,e)}function D(t,e={}){return p(`${r(t)}/unseal`,e)}function C(t,e={}){return p(`${r(t)}/seal`,e)}function M(t,e){return y(`${r(t)}/custody`,e)}function j(t,e){return p(`${r(t)}/rekey`,e)}function I(t,e){return p(`${r(t)}/custody/recover-token`,{current_password:e})}function R(t,e,n){return b(`${r(t)}/custody/backup`,e,n)}function W(t,e){return p(`${r(t)}/root-token`,{current_password:e})}function B(t,e){return p(`${r(t)}/root-token/revoke`,{token:e})}function G(t,e){return p(`${r(t)}/ui-login`,e)}function L(t){return $(`${r(t)}/auth`)}function F(t,e){return p(`${r(t)}/auth`,e)}function z(t,e){return S(f(`${r(t)}/auth`,{path:e}))}function U(t){return $(`${r(t)}/policies`)}function q(t,e){return $(`${r(t)}/policies/${P(e)}`)}function Q(t,e,n){return y(`${r(t)}/policies/${P(e)}`,{policy:n})}function Y(t,e){return S(`${r(t)}/policies/${P(e)}`)}function Z(t){return $(`${r(t)}/kv/mounts`)}function H(t,e){return p(`${r(t)}/kv/mounts`,e)}function X(t,e,n){return $(f(`${r(t)}/kv/list`,{mount:e,path:n}))}function tt(t,e,n,s={}){return w(f(`${r(t)}/kv/metadata`,{mount:e,path:n}),{signal:s.signal},{skipAuthPrompt:s.skipAuthPrompt})}function et(t,e,n){return $(f(`${r(t)}/kv/item`,{mount:e,path:n}))}function at(t,e,n,s){return y(f(`${r(t)}/kv/item`,{mount:e,path:n}),s)}function nt(t,e,n,s){return S(f(`${r(t)}/kv/item`,{mount:e,path:n,mode:s}))}function rt(t,e,n,s){return b(f(`${r(t)}/kv/export`,{mount:e,path:n}),{passphrase:s})}function st(t,e,n,s,a){return E(f(`${r(t)}/kv/import`,{mount:e,path:n}),[["passphrase",a]],s)}function V(t,e="secret",n="zh"){const s=t.trim(),a=s.replace(/^\/+|\/+$/g,"");if(!a)return{mount:e.trim().replace(/^\/+|\/+$/g,"")||"secret",path:"",rolePath:"",templatePath:"",templateExamplePath:"",hadDataPrefix:!1,hasTrailingSlash:!1,isWildcard:!1};const l=s.endsWith("/")&&a.includes("/"),u=a.indexOf("/");if(u<0)return{mount:a,path:"",rolePath:a,templatePath:`${a}/data`,templateExamplePath:`${a}/data`,hadDataPrefix:!1,hasTrailingSlash:l,isWildcard:!1};const o=a.slice(0,u);let i=a.slice(u+1).replace(/^\/+/,""),h=!1;i==="data"?(i="",h=!0):i.startsWith("data/")&&(i=i.slice(5),h=!0);const c=i.includes("*"),m=i?`${o}/data/${i}`:`${o}/data`,d=c?`${o}/data/${i.replace(/\*/g,n==="en"?"<secret-name>":"<你的密钥名>")}`:m;return{mount:o,path:i,rolePath:i?`${o}/${i}`:o,templatePath:m,templateExamplePath:d,hadDataPrefix:h,hasTrailingSlash:l,isWildcard:c}}function _(t,e=[],n="env"){const s=t||"secret/data/apps/demo";if(n==="file"){const a=e.find(l=>/pass|secret|token|key/i.test(l))||e[0]||"";return a?`{{ with secret ${JSON.stringify(s)} }}{{ index .Data.data ${JSON.stringify(a)} }}{{ end }}`:`{{ with secret ${JSON.stringify(s)} }}{{ .Data.data | toJSON }}{{ end }}`}if(e.length>0){const a=e.map(l=>`${l.toUpperCase().replace(/[^A-Za-z0-9_]/g,"_")}={{ index .Data.data ${JSON.stringify(l)} | toJSON }}`);return`{{ with secret ${JSON.stringify(s)} }}
${a.join(`
`)}
{{ end }}`}return`{{ with secret ${JSON.stringify(s)} }}
{{ range $k, $v := .Data.data }}{{ $k }}={{ $v | toJSON }}
{{ end }}{{ end }}`}function it(t){const n=V(t.secretPath).templatePath||"secret/data/apps/demo",s=_(n,t.keys,t.mode),a=(t.fileName||"app.secret").replace(/^\/+/,""),l=(t.envVarName||"APP_SECRET_FILE").trim()||"APP_SECRET_FILE";return t.mode==="file"?`vault {
  role = ${JSON.stringify(t.role||"default")}
  env  = false
}

env {
  ${l} = ${JSON.stringify(`/secrets/${a}`)}
}

template {
  destination = ${JSON.stringify(`secrets/${a}`)}
  perms       = "0600"
  change_mode = "restart"
  data        = <<EOT
${s}
EOT
}`:`vault {
  role = ${JSON.stringify(t.role||"default")}
  env  = false
}

template {
  destination = "secrets/app.env"
  env         = true
  change_mode = "restart"
  data        = <<EOT
${s}
EOT
}`}const ot="nomad_deck_integration_job_draft";function O(t){return`[${t.map(e=>JSON.stringify(e)).join(", ")}]`}function g(t,e,n,s){const a=t.trim().replace(/^\/+|\/+$/g,"")||"secret",l=e.trim().replace(/^\/+/,""),u=l?`${a}/data/${l}`:`${a}/data`,o=l?`${a}/metadata/${l}`:`${a}/metadata`;return[`path ${JSON.stringify(u)} {`,`  capabilities = ${O(n)}`,"}","",`path ${JSON.stringify(o)} {`,`  capabilities = ${O(s)}`,"}"].join(`
`)}function lt(t,e={}){var h;const n=(e.fallbackMount||"secret").trim().replace(/^\/+|\/+$/g,"")||"secret",s=(e.roleName||"").trim().replace(/^\/+|\/+$/g,"")||"app",a=`apps/${s}`,l=(e.secretPaths||"").split(/[,\r\n]+/).map(c=>c.trim()).filter(Boolean),u=l.map(c=>V(c,n)),o=((h=u.find(c=>c.mount))==null?void 0:h.mount)||n,i=u.find(c=>c.path);switch(t){case"from-paths":{if(e.policyMode==="templated"){const d=l.length>0?l.map(k=>k.replace(/^\/+|\/+$/g,"")).filter(Boolean):[o];return{hcl:(d.length>0?d:[o]).map(k=>g(k,`default/${s}/*`,["read"],["read","list"])).join(`

`)}}return{hcl:(u.length>0?u:[V(`${o}/${a}`,o)]).map(d=>g(d.mount,d.path||"*",["read"],["read","list"])).join(`

`)}}case"single-rw":{const c=i&&!i.isWildcard?i.mount:o,m=i&&!i.isWildcard?i.path:a;return{hcl:g(c,m,["create","update","read"],["read","list"]),suggestedSecretPaths:`${c}/${m}`}}case"dir-rw":{const c=i?i.mount:o,d=`${i&&i.path.replace(/\/?\*+$/,"").replace(/\/+$/,"")||a}/*`;return{hcl:g(c,d,["create","update","read","delete"],["read","list","delete"]),suggestedSecretPaths:`${c}/${d}`}}case"shared-read-app-rw":return{hcl:[g(o,"shared/*",["read"],["read","list"]),g(o,`${a}/*`,["create","update","read","delete"],["read","list","delete"])].join(`

`),suggestedSecretPaths:`${o}/shared/*, ${o}/${a}/*`}}}export{z as A,Q as B,Y as C,B as D,lt as E,tt as F,it as G,ot as I,x as a,q as b,L as c,U as d,Z as e,G as f,T as g,W as h,F as i,K as j,D as k,A as l,I as m,R as n,H as o,st as p,rt as q,j as r,C as s,V as t,M as u,_ as v,X as w,et as x,nt as y,at as z};
