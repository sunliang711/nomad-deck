import{c as a}from"./index-DGjdIvP0.js";/**
 * @license lucide-react v0.468.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const s=a("Network",[["rect",{x:"16",y:"16",width:"6",height:"6",rx:"1",key:"4q2zg0"}],["rect",{x:"2",y:"16",width:"6",height:"6",rx:"1",key:"8cvhb9"}],["rect",{x:"9",y:"2",width:"6",height:"6",rx:"1",key:"1egb70"}],["path",{d:"M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3",key:"1jsf9p"}],["path",{d:"M12 12V8",key:"2874zd"}]]);/**
 * @license lucide-react v0.468.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const i=a("SlidersHorizontal",[["line",{x1:"21",x2:"14",y1:"4",y2:"4",key:"obuewd"}],["line",{x1:"10",x2:"3",y1:"4",y2:"4",key:"1q6298"}],["line",{x1:"21",x2:"12",y1:"12",y2:"12",key:"1iu8h1"}],["line",{x1:"8",x2:"3",y1:"12",y2:"12",key:"ntss68"}],["line",{x1:"21",x2:"16",y1:"20",y2:"20",key:"14d8ph"}],["line",{x1:"12",x2:"3",y1:"20",y2:"20",key:"m0wm8r"}],["line",{x1:"14",x2:"14",y1:"2",y2:"6",key:"14e1ph"}],["line",{x1:"8",x2:"8",y1:"10",y2:"14",key:"1i6ji0"}],["line",{x1:"16",x2:"16",y1:"18",y2:"22",key:"1lctlv"}]]),r="/opt/nomad-deck/nomad/volumes/",u={readOnly:{zh:"只读",en:"Read-only"},autoCreate:{zh:"自动创建",en:"Auto-create"}},n={name:"loopback",cidr:"127.0.0.1/32",interface:"",reserved_ports:""};function l(){return{name:"",path:r,read_only:!1,create:!0,customPath:!1}}function h(e,t){const o=t.trim()?`${r}${t.trim()}`:r;return{...e,name:t,path:e.customPath?e.path:o}}function d(e,t){return e.includes(t)?[...e]:[...e,t]}function x(e,t){return e.includes(t)?e.filter(o=>o!==t):[...e,t]}function k(e,t){return e.filter(o=>o!==t).map(o=>o>t?o-1:o)}function y(e){return e.some(t=>t.name.trim().toLowerCase()==="loopback"||t.cidr.trim()==="127.0.0.1/32")}function p(e){return y(e)?[...e]:[...e,{...n}]}export{u as H,s as N,i as S,d as a,p as b,l as c,y as h,k as r,x as t,h as u};
