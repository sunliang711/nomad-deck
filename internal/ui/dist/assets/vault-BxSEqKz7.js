import{a as $,b6 as f,bj as w,ad as y,A as v,ae as P,ag as p,bk as O,af as S,bq as E}from"./index-DnFj0M8I.js";function V(t,e="secret",n="zh"){const s=t.trim(),a=s.replace(/^\/+|\/+$/g,"");if(!a)return{mount:e.trim().replace(/^\/+|\/+$/g,"")||"secret",path:"",rolePath:"",templatePath:"",templateExamplePath:"",hadDataPrefix:!1,hasTrailingSlash:!1,isWildcard:!1};const l=s.endsWith("/")&&a.includes("/"),u=a.indexOf("/");if(u<0)return{mount:a,path:"",rolePath:a,templatePath:`${a}/data`,templateExamplePath:`${a}/data`,hadDataPrefix:!1,hasTrailingSlash:l,isWildcard:!1};const o=a.slice(0,u);let i=a.slice(u+1).replace(/^\/+/,""),h=!1;i==="data"?(i="",h=!0):i.startsWith("data/")&&(i=i.slice(5),h=!0);const c=i.includes("*"),m=i?`${o}/data/${i}`:`${o}/data`,d=c?`${o}/data/${i.replace(/\*/g,n==="en"?"<secret-name>":"<你的密钥名>")}`:m;return{mount:o,path:i,rolePath:i?`${o}/${i}`:o,templatePath:m,templateExamplePath:d,hadDataPrefix:h,hasTrailingSlash:l,isWildcard:c}}function _(t,e=[],n="env"){const s=t||"secret/data/apps/demo";if(n==="file"){const a=e.find(l=>/pass|secret|token|key/i.test(l))||e[0]||"";return a?`{{ with secret ${JSON.stringify(s)} }}{{ index .Data.data ${JSON.stringify(a)} }}{{ end }}`:`{{ with secret ${JSON.stringify(s)} }}{{ .Data.data | toJSON }}{{ end }}`}if(e.length>0){const a=e.map(l=>`${l.toUpperCase().replace(/[^A-Za-z0-9_]/g,"_")}={{ index .Data.data ${JSON.stringify(l)} | toJSON }}`);return`{{ with secret ${JSON.stringify(s)} }}
${a.join(`
`)}
{{ end }}`}return`{{ with secret ${JSON.stringify(s)} }}
{{ range $k, $v := .Data.data }}{{ $k }}={{ $v | toJSON }}
{{ end }}{{ end }}`}function T(t){const n=V(t.secretPath).templatePath||"secret/data/apps/demo",s=_(n,t.keys,t.mode),a=(t.fileName||"app.secret").replace(/^\/+/,""),l=(t.envVarName||"APP_SECRET_FILE").trim()||"APP_SECRET_FILE";return t.mode==="file"?`vault {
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
}`}const A="nomad_deck_integration_job_draft";function b(t){return`[${t.map(e=>JSON.stringify(e)).join(", ")}]`}function g(t,e,n,s){const a=t.trim().replace(/^\/+|\/+$/g,"")||"secret",l=e.trim().replace(/^\/+/,""),u=l?`${a}/data/${l}`:`${a}/data`,o=l?`${a}/metadata/${l}`:`${a}/metadata`;return[`path ${JSON.stringify(u)} {`,`  capabilities = ${b(n)}`,"}","",`path ${JSON.stringify(o)} {`,`  capabilities = ${b(s)}`,"}"].join(`
`)}function x(t,e={}){var h;const n=(e.fallbackMount||"secret").trim().replace(/^\/+|\/+$/g,"")||"secret",s=(e.roleName||"").trim().replace(/^\/+|\/+$/g,"")||"app",a=`apps/${s}`,l=(e.secretPaths||"").split(/[,\r\n]+/).map(c=>c.trim()).filter(Boolean),u=l.map(c=>V(c,n)),o=((h=u.find(c=>c.mount))==null?void 0:h.mount)||n,i=u.find(c=>c.path);switch(t){case"from-paths":{if(e.policyMode==="templated"){const d=l.length>0?l.map(k=>k.replace(/^\/+|\/+$/g,"")).filter(Boolean):[o];return{hcl:(d.length>0?d:[o]).map(k=>g(k,`default/${s}/*`,["read"],["read","list"])).join(`

`)}}return{hcl:(u.length>0?u:[V(`${o}/${a}`,o)]).map(d=>g(d.mount,d.path||"*",["read"],["read","list"])).join(`

`)}}case"single-rw":{const c=i&&!i.isWildcard?i.mount:o,m=i&&!i.isWildcard?i.path:a;return{hcl:g(c,m,["create","update","read"],["read","list"]),suggestedSecretPaths:`${c}/${m}`}}case"dir-rw":{const c=i?i.mount:o,d=`${i&&i.path.replace(/\/?\*+$/,"").replace(/\/+$/,"")||a}/*`;return{hcl:g(c,d,["create","update","read","delete"],["read","list","delete"]),suggestedSecretPaths:`${c}/${d}`}}case"shared-read-app-rw":return{hcl:[g(o,"shared/*",["read"],["read","list"]),g(o,`${a}/*`,["create","update","read","delete"],["read","list","delete"])].join(`

`),suggestedSecretPaths:`${o}/shared/*, ${o}/${a}/*`}}}function r(t){return`${v}/vault/${P(t)}`}function K(t){return $(`${v}/clusters/${P(t)}/status`)}function D(t){return $(`${v}/clusters/${P(t)}/snapshots`)}function j(t){return $(`${r(t)}/key-generations`)}function M(t,e){return p(`${r(t)}/init`,e)}function C(t,e={}){return p(`${r(t)}/unseal`,e)}function I(t,e={}){return p(`${r(t)}/seal`,e)}function R(t,e){return y(`${r(t)}/custody`,e)}function W(t,e){return p(`${r(t)}/rekey`,e)}function B(t,e){return p(`${r(t)}/custody/recover-token`,{current_password:e})}function G(t,e,n){return O(`${r(t)}/custody/backup`,e,n)}function L(t,e){return p(`${r(t)}/root-token`,{current_password:e})}function F(t,e){return p(`${r(t)}/root-token/revoke`,{token:e})}function z(t,e){return p(`${r(t)}/ui-login`,e)}function U(t){return $(`${r(t)}/auth`)}function q(t,e){return p(`${r(t)}/auth`,e)}function Q(t,e){return S(f(`${r(t)}/auth`,{path:e}))}function Y(t){return $(`${r(t)}/policies`)}function Z(t,e){return $(`${r(t)}/policies/${P(e)}`)}function H(t,e,n){return y(`${r(t)}/policies/${P(e)}`,{policy:n})}function X(t,e){return S(`${r(t)}/policies/${P(e)}`)}function tt(t){return $(`${r(t)}/kv/mounts`)}function et(t,e){return p(`${r(t)}/kv/mounts`,e)}function at(t,e,n){return $(f(`${r(t)}/kv/list`,{mount:e,path:n}))}function nt(t,e,n,s={}){return w(f(`${r(t)}/kv/metadata`,{mount:e,path:n}),{signal:s.signal},{skipAuthPrompt:s.skipAuthPrompt})}function rt(t,e,n){return $(f(`${r(t)}/kv/item`,{mount:e,path:n}))}function st(t,e,n,s){return y(f(`${r(t)}/kv/item`,{mount:e,path:n}),s)}function it(t,e,n,s){return S(f(`${r(t)}/kv/item`,{mount:e,path:n,mode:s}))}function ot(t,e,n,s){return O(f(`${r(t)}/kv/export`,{mount:e,path:n}),{passphrase:s})}function lt(t,e,n,s,a){return E(f(`${r(t)}/kv/import`,{mount:e,path:n}),[["passphrase",a]],s)}export{Q as A,H as B,X as C,F as D,x as E,nt as F,T as G,A as I,j as a,Z as b,U as c,Y as d,tt as e,z as f,K as g,L as h,q as i,M as j,C as k,D as l,B as m,G as n,et as o,lt as p,ot as q,W as r,I as s,V as t,R as u,_ as v,at as w,rt as x,it as y,st as z};
