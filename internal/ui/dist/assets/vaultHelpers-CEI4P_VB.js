function f(r,i="secret",l="zh"){const c=r.trim(),e=c.replace(/^\/+|\/+$/g,"");if(!e)return{mount:i.trim().replace(/^\/+|\/+$/g,"")||"secret",path:"",rolePath:"",templatePath:"",templateExamplePath:"",hadDataPrefix:!1,hasTrailingSlash:!1,isWildcard:!1};const n=c.endsWith("/")&&e.includes("/"),d=e.indexOf("/");if(d<0)return{mount:e,path:"",rolePath:e,templatePath:`${e}/data`,templateExamplePath:`${e}/data`,hadDataPrefix:!1,hasTrailingSlash:n,isWildcard:!1};const a=e.slice(0,d);let t=e.slice(d+1).replace(/^\/+/,""),m=!1;t==="data"?(t="",m=!0):t.startsWith("data/")&&(t=t.slice(5),m=!0);const s=t.includes("*"),p=t?`${a}/data/${t}`:`${a}/data`,o=s?`${a}/data/${t.replace(/\*/g,l==="en"?"<secret-name>":"<你的密钥名>")}`:p;return{mount:a,path:t,rolePath:t?`${a}/${t}`:a,templatePath:p,templateExamplePath:o,hadDataPrefix:m,hasTrailingSlash:n,isWildcard:s}}function P(r,i=[],l="env"){const c=r||"secret/data/apps/demo";if(l==="file"){const e=i.find(n=>/pass|secret|token|key/i.test(n))||i[0]||"";return e?`{{ with secret ${JSON.stringify(c)} }}{{ index .Data.data ${JSON.stringify(e)} }}{{ end }}`:`{{ with secret ${JSON.stringify(c)} }}{{ .Data.data | toJSON }}{{ end }}`}if(i.length>0){const e=i.map(n=>`${n.toUpperCase().replace(/[^A-Za-z0-9_]/g,"_")}={{ index .Data.data ${JSON.stringify(n)} | toJSON }}`);return`{{ with secret ${JSON.stringify(c)} }}
${e.join(`
`)}
{{ end }}`}return`{{ with secret ${JSON.stringify(c)} }}
{{ range $k, $v := .Data.data }}{{ $k }}={{ $v | toJSON }}
{{ end }}{{ end }}`}function S(r){const l=f(r.secretPath).templatePath||"secret/data/apps/demo",c=P(l,r.keys,r.mode),e=(r.fileName||"app.secret").replace(/^\/+/,""),n=(r.envVarName||"APP_SECRET_FILE").trim()||"APP_SECRET_FILE";return r.mode==="file"?`vault {
  role = ${JSON.stringify(r.role||"default")}
  env  = false
}

env {
  ${n} = ${JSON.stringify(`/secrets/${e}`)}
}

template {
  destination = ${JSON.stringify(`secrets/${e}`)}
  perms       = "0600"
  change_mode = "restart"
  data        = <<EOT
${c}
EOT
}`:`vault {
  role = ${JSON.stringify(r.role||"default")}
  env  = false
}

template {
  destination = "secrets/app.env"
  env         = true
  change_mode = "restart"
  data        = <<EOT
${c}
EOT
}`}const O="nomad_deck_integration_job_draft";function u(r){return`[${r.map(i=>JSON.stringify(i)).join(", ")}]`}function h(r,i,l,c){const e=r.trim().replace(/^\/+|\/+$/g,"")||"secret",n=i.trim().replace(/^\/+/,""),d=n?`${e}/data/${n}`:`${e}/data`,a=n?`${e}/metadata/${n}`:`${e}/metadata`;return[`path ${JSON.stringify(d)} {`,`  capabilities = ${u(l)}`,"}","",`path ${JSON.stringify(a)} {`,`  capabilities = ${u(c)}`,"}"].join(`
`)}function N(r,i={}){var m;const l=(i.fallbackMount||"secret").trim().replace(/^\/+|\/+$/g,"")||"secret",c=(i.roleName||"").trim().replace(/^\/+|\/+$/g,"")||"app",e=`apps/${c}`,n=(i.secretPaths||"").split(/[,\r\n]+/).map(s=>s.trim()).filter(Boolean),d=n.map(s=>f(s,l)),a=((m=d.find(s=>s.mount))==null?void 0:m.mount)||l,t=d.find(s=>s.path);switch(r){case"from-paths":{if(i.policyMode==="templated"){const o=n.length>0?n.map($=>$.replace(/^\/+|\/+$/g,"")).filter(Boolean):[a];return{hcl:(o.length>0?o:[a]).map($=>h($,`default/${c}/*`,["read"],["read","list"])).join(`

`)}}return{hcl:(d.length>0?d:[f(`${a}/${e}`,a)]).map(o=>h(o.mount,o.path||"*",["read"],["read","list"])).join(`

`)}}case"single-rw":{const s=t&&!t.isWildcard?t.mount:a,p=t&&!t.isWildcard?t.path:e;return{hcl:h(s,p,["create","update","read"],["read","list"]),suggestedSecretPaths:`${s}/${p}`}}case"dir-rw":{const s=t?t.mount:a,o=`${t&&t.path.replace(/\/?\*+$/,"").replace(/\/+$/,"")||e}/*`;return{hcl:h(s,o,["create","update","read","delete"],["read","list","delete"]),suggestedSecretPaths:`${s}/${o}`}}case"shared-read-app-rw":return{hcl:[h(a,"shared/*",["read"],["read","list"]),h(a,`${e}/*`,["create","update","read","delete"],["read","list","delete"])].join(`

`),suggestedSecretPaths:`${a}/shared/*, ${a}/${e}/*`}}}export{O as I,N as a,P as b,S as c,f as p};
