// 生成物：由 scripts/build-plugins.mjs 从 src/client.tsx 打包而来，请勿手改。
window.__ModuleLoader__.load({
  id: "dyworker-oauth",
  factory: function (require) {
    var module = { exports: {} };
    var exports = module.exports;
(function (module, exports, require) {
"use strict";var k=Object.defineProperty;var E=Object.getOwnPropertyDescriptor;var L=Object.getOwnPropertyNames;var x=Object.prototype.hasOwnProperty;var W=(t,e)=>{for(var i in e)k(t,i,{get:e[i],enumerable:!0})},B=(t,e,i,l)=>{if(e&&typeof e=="object"||typeof e=="function")for(let r of L(e))!x.call(t,r)&&r!==i&&k(t,r,{get:()=>e[r],enumerable:!(l=E(e,r))||l.enumerable});return t};var T=t=>B(k({},"__esModule",{value:!0}),t);var H={};W(H,{default:()=>$});module.exports=T(H);var w=require("react");function d(t){return t==="logged-in"||t==="renewing"}var C={issuer:"",clientId:""};function O(t){return!!(t?.issuer?.trim()&&t?.clientId?.trim())}var A="dyworker-oauth-styles",P=`
.reference-layout .rail-auth {
  display: flex;
  border: 0;
  padding: 4px;
  background: transparent;
  cursor: pointer;
  border-radius: 50%;
}
.account-settings-panel label {
  display: block;
  margin-bottom: 10px;
}
.account-status-card {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 14px;
  margin-bottom: 14px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--card);
}
.account-status-copy {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.account-status-copy small {
  color: var(--muted);
  font-size: 12px;
}
.account-detail {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: 12px;
}
.account-detail-row {
  display: flex;
  justify-content: space-between;
  gap: 16px;
  padding: 7px 2px;
  border-bottom: 1px solid var(--border);
  font-size: 13.5px;
}
.account-detail-row > span {
  flex: none;
  color: var(--muted);
}
.account-detail-row .account-sub {
  font-weight: 400;
  color: var(--muted);
  word-break: break-all;
}
.account-dialog {
  max-width: 440px;
}
.account-error {
  color: #b3564d;
}
.account-settings-panel .settings-actions,
.account-dialog .settings-actions {
  display: flex;
  align-items: center;
  gap: 9px;
  margin-top: 6px;
}
.account-dialog .settings-actions {
  justify-content: flex-end;
}
`;function v(t){let e=String(t||"").trim();return e.length>=7?`${e.slice(0,3)}****${e.slice(-4)}`:e}function M(){if(typeof document>"u"||!document.head)return()=>{};let t=document.getElementById(A);return t||(t=document.createElement("style"),t.id=A,t.textContent=P,document.head.appendChild(t)),()=>{document.getElementById(A)?.remove()}}function N(t){let e={state:{status:"logged-out"},config:{...C},accountDialogOpen:!1,loaded:!1},i=null,l=!1,r=new Set,c=()=>{for(let n of[...r])n()},y=(n,o=!1)=>{!n||typeof n!="object"||(o&&(i==="logging-in"&&n.status==="logged-in"?t.shellUi?.notify?.(`\u5DF2\u767B\u5F55\uFF1A${n.user?.name||n.user?.sub||"\u7EDF\u4E00\u8EAB\u4EFD"}`):i==="logging-in"&&n.status==="logged-out"&&n.cancelled?t.shellUi?.notify?.("\u5DF2\u53D6\u6D88\u767B\u5F55"):i==="logging-in"&&n.status==="logged-out"&&n.lastError?t.shellUi?.notify?.(`\u767B\u5F55\u5931\u8D25\uFF1A${n.lastError}`):d(i)&&n.status==="logged-out"&&t.shellUi?.notify?.(n.lastError||"\u5DF2\u767B\u51FA"),n.persistenceWarning&&t.shellUi?.notify?.(n.persistenceWarning)),i=n.status,e={...e,state:n,accountDialogOpen:d(n.status)&&e.accountDialogOpen},c())};async function f(){try{let n=await fetch("/api/auth/state");if(!n.ok||l)return;let o=await n.json().catch(()=>null);if(l||!o?.ok)return;e={...e,state:o.state||e.state,config:o.config?{...C,...o.config}:e.config,loaded:!0},i===null&&o.state?.status&&(i=o.state.status),c()}catch{}}return t.effect(()=>M()),t.effect(()=>{l=!1;let n=t.pluginEvents?.on?.("auth:changed",o=>{!l&&o&&typeof o=="object"&&y(o,!0)});return f(),()=>{l=!0,n?.(),r.clear()}}),{getSnapshot:()=>e,subscribe(n){return r.add(n),()=>r.delete(n)},openAccountDialog(){d(e.state.status)&&(e={...e,accountDialogOpen:!0},c())},closeAccountDialog(){e.accountDialogOpen&&(e={...e,accountDialogOpen:!1},c())},openAccountSettings(){e={...e,accountDialogOpen:!1},c(),t.shellUi?.openSettings?.("account")},async startLogin(){if(!O(e.config))return t.shellUi?.notify?.("\u8BF7\u5148\u5728\u300C\u8BBE\u7F6E \u2192 \u8D26\u6237\u300D\u914D\u7F6E\u8BA4\u8BC1\u670D\u52A1\u5730\u5740\u4E0E Client ID"),t.shellUi?.openSettings?.("account"),{ok:!1,error:"\u8BF7\u5148\u914D\u7F6E\u8BA4\u8BC1\u670D\u52A1\u5730\u5740\u4E0E Client ID"};t.shellUi?.notify?.("\u5DF2\u6253\u5F00\u7CFB\u7EDF\u6D4F\u89C8\u5668\uFF0C\u8BF7\u5B8C\u6210\u767B\u5F55\u6388\u6743");try{let o=await(await fetch("/api/auth/login",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({})})).json().catch(()=>({ok:!1,error:"\u767B\u5F55\u8BF7\u6C42\u54CD\u5E94\u65E0\u6548"}));return!o?.ok&&o?.error&&!o?.cancelled&&e.state.status!=="logging-in"&&t.shellUi?.notify?.(o.error),await f(),o}catch(n){let o=String(n?.message||n||"\u53D1\u8D77\u767B\u5F55\u5931\u8D25");return t.shellUi?.notify?.(o),{ok:!1,error:o}}},async cancelLogin(){try{let o=await(await fetch("/api/auth/cancel",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({})})).json().catch(()=>({ok:!1,error:"\u53D6\u6D88\u767B\u5F55\u5931\u8D25"}));return o&&!o.ok&&t.shellUi?.notify?.(o.error||"\u6CA1\u6709\u6B63\u5728\u8FDB\u884C\u7684\u767B\u5F55"),await f(),o}catch(n){let o=String(n?.message||n||"\u53D6\u6D88\u767B\u5F55\u5931\u8D25");return t.shellUi?.notify?.(o),{ok:!1,error:o}}},async logout(){e={...e,accountDialogOpen:!1},c();try{let o=await(await fetch("/api/auth/logout",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({})})).json().catch(()=>({ok:!1,error:"\u767B\u51FA\u5931\u8D25"}));return o&&!o.ok&&t.shellUi?.notify?.(o.error||"\u767B\u51FA\u5931\u8D25"),await f(),o}catch(n){let o=String(n?.message||n||"\u767B\u51FA\u5931\u8D25");return t.shellUi?.notify?.(o),{ok:!1,error:o}}},async saveConfig(n){try{let o=await fetch("/api/auth/config",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(n)}),u=await o.json().catch(()=>({ok:!1,error:"\u4FDD\u5B58\u914D\u7F6E\u5931\u8D25"}));if(!o.ok||!u?.ok){let b=u?.error||"\u4FDD\u5B58\u8D26\u6237\u914D\u7F6E\u5931\u8D25";return t.shellUi?.notify?.(b),{ok:!1,error:b}}return e={...e,config:u.config},c(),t.shellUi?.notify?.("\u8D26\u6237\u914D\u7F6E\u5DF2\u4FDD\u5B58"),{ok:!0,config:u.config}}catch(o){let u=String(o?.message||o||"\u4FDD\u5B58\u8D26\u6237\u914D\u7F6E\u5931\u8D25");return t.shellUi?.notify?.(u),{ok:!1,error:u}}},notify(n){t.shellUi?.notify?.(n)}}}function h(t){return(0,w.useSyncExternalStore)(t.subscribe,t.getSnapshot,t.getSnapshot)}var g=require("react/jsx-runtime");function _({size:t=15}){return(0,g.jsxs)("svg",{width:t,height:t,viewBox:"0 0 24 24",fill:"none",stroke:"currentColor",strokeWidth:"2",strokeLinecap:"round",strokeLinejoin:"round","aria-hidden":"true",children:[(0,g.jsx)("circle",{cx:"12",cy:"8",r:"5"}),(0,g.jsx)("path",{d:"M20 21a8 8 0 0 0-16 0"})]})}function z({size:t=15}){return(0,g.jsx)("svg",{className:"spin",width:t,height:t,viewBox:"0 0 24 24",fill:"none",stroke:"currentColor",strokeWidth:"2",strokeLinecap:"round",strokeLinejoin:"round","aria-hidden":"true",children:(0,g.jsx)("path",{d:"M21 12a9 9 0 1 1-6.219-8.56"})})}function I({store:t}){let{state:e}=h(t),i=d(e.status);return(0,g.jsx)("button",{className:"rail-auth",type:"button",onClick:()=>{i?t.openAccountDialog():e.status==="logging-in"?t.notify("\u767B\u5F55\u8FDB\u884C\u4E2D\uFF0C\u8BF7\u5728\u6D4F\u89C8\u5668\u5B8C\u6210\u6388\u6743\uFF1B\u5982\u9700\u53D6\u6D88\u8BF7\u5230 \u8BBE\u7F6E \u2192 \u8D26\u6237"):t.startLogin()},disabled:e.status==="logging-in","aria-label":i?"\u8D26\u53F7\u4FE1\u606F":"\u767B\u5F55\u7EDF\u4E00\u8EAB\u4EFD\u8BA4\u8BC1",title:i?"\u67E5\u770B\u8D26\u53F7\u4FE1\u606F":e.status==="logging-in"?"\u767B\u5F55\u4E2D\u2026":"\u767B\u5F55\u7EDF\u4E00\u8EAB\u4EFD\u8BA4\u8BC1",children:(0,g.jsx)("span",{className:"avatar","data-auth-status":e.status,children:e.status==="logging-in"?(0,g.jsx)(z,{size:15}):(0,g.jsx)(_,{size:15})})})}var s=require("react/jsx-runtime");function J(){return(0,s.jsxs)("svg",{width:18,height:18,viewBox:"0 0 24 24",fill:"none",stroke:"currentColor",strokeWidth:"2",strokeLinecap:"round",strokeLinejoin:"round","aria-hidden":"true",children:[(0,s.jsx)("path",{d:"M18 6 6 18"}),(0,s.jsx)("path",{d:"m6 6 12 12"})]})}function D({store:t}){let{state:e,config:i,accountDialogOpen:l}=h(t);return!l||!d(e.status)?null:(0,s.jsx)("div",{className:"modal-backdrop",role:"presentation",onMouseDown:()=>t.closeAccountDialog(),children:(0,s.jsxs)("div",{className:"settings-dialog account-dialog",role:"dialog","aria-modal":"true","aria-labelledby":"account-dialog-title",onMouseDown:r=>r.stopPropagation(),children:[(0,s.jsxs)("div",{className:"dialog-header",children:[(0,s.jsxs)("div",{children:[(0,s.jsx)("span",{className:"dialog-kicker",children:"\u7EDF\u4E00\u8EAB\u4EFD\u8BA4\u8BC1"}),(0,s.jsx)("h2",{id:"account-dialog-title",children:"\u8D26\u53F7\u4FE1\u606F"})]}),(0,s.jsx)("button",{className:"icon-button",type:"button",onClick:()=>t.closeAccountDialog(),"aria-label":"\u5173\u95ED",children:(0,s.jsx)(J,{})})]}),(0,s.jsxs)("div",{className:"account-detail",children:[(0,s.jsxs)("div",{className:"account-detail-row",children:[(0,s.jsx)("span",{children:"\u59D3\u540D"}),(0,s.jsx)("strong",{children:e.user?.name||"\u2014"})]}),(0,s.jsxs)("div",{className:"account-detail-row",children:[(0,s.jsx)("span",{children:"\u90E8\u95E8"}),(0,s.jsx)("strong",{children:e.user?.department||"\u2014"})]}),(0,s.jsxs)("div",{className:"account-detail-row",children:[(0,s.jsx)("span",{children:"\u624B\u673A\u53F7"}),(0,s.jsx)("strong",{children:v(e.user?.phone)||"\u2014"})]}),(0,s.jsxs)("div",{className:"account-detail-row",children:[(0,s.jsx)("span",{children:"\u7528\u6237 ID"}),(0,s.jsx)("strong",{className:"account-sub",children:e.user?.sub||"\u2014"})]}),(0,s.jsxs)("div",{className:"account-detail-row",children:[(0,s.jsx)("span",{children:"\u8BA4\u8BC1\u670D\u52A1"}),(0,s.jsx)("strong",{className:"account-sub",children:e.issuer||i.issuer})]}),e.status==="renewing"?(0,s.jsxs)("div",{className:"account-detail-row",children:[(0,s.jsx)("span",{children:"\u767B\u5F55\u72B6\u6001"}),(0,s.jsx)("strong",{children:"\u6B63\u5728\u81EA\u52A8\u7EED\u671F"})]}):e.expiresAt?(0,s.jsxs)("div",{className:"account-detail-row",children:[(0,s.jsx)("span",{children:"\u5F53\u524D\u51ED\u8BC1\u6709\u6548\u671F"}),(0,s.jsx)("strong",{children:new Date(e.expiresAt).toLocaleString("zh-CN")})]}):null]}),e.lastError?(0,s.jsx)("p",{className:"dialog-note account-error",children:e.lastError}):null,e.persistenceWarning?(0,s.jsx)("p",{className:"dialog-note account-error",children:e.persistenceWarning}):null,(0,s.jsxs)("div",{className:"settings-actions",children:[(0,s.jsx)("button",{type:"button",className:"button-secondary",onClick:()=>t.openAccountSettings(),children:"\u8D26\u6237\u8BBE\u7F6E"}),(0,s.jsx)("button",{type:"button",className:"button-secondary danger",onClick:()=>void t.logout(),children:"\u767B\u51FA"})]})]})})}var m=require("react");var a=require("react/jsx-runtime");function R(){return(0,a.jsxs)("svg",{width:16,height:16,viewBox:"0 0 24 24",fill:"none",stroke:"currentColor",strokeWidth:"2",strokeLinecap:"round",strokeLinejoin:"round","aria-hidden":"true",children:[(0,a.jsx)("circle",{cx:"12",cy:"8",r:"5"}),(0,a.jsx)("path",{d:"M20 21a8 8 0 0 0-16 0"})]})}function U({store:t}){let{state:e,config:i}=h(t),[l,r]=(0,m.useState)(i.issuer),[c,y]=(0,m.useState)(i.clientId),[f,n]=(0,m.useState)(!1);(0,m.useEffect)(()=>{r(i.issuer),y(i.clientId)},[i.issuer,i.clientId]);let o=l!==i.issuer||c!==i.clientId,u=O(i),b=d(e.status),S=e.status==="logging-in",j=async()=>{n(!0);try{let p=await t.saveConfig({issuer:l.trim(),clientId:c.trim()});p.ok&&p.config&&(r(p.config.issuer),y(p.config.clientId))}finally{n(!1)}};return(0,a.jsxs)("div",{className:"account-settings-panel",children:[(0,a.jsx)("div",{className:"dialog-section-title",children:"\u767B\u5F55\u72B6\u6001"}),(0,a.jsxs)("div",{className:"account-status-card",children:[(0,a.jsx)("span",{className:"avatar","data-auth-status":e.status,children:(0,a.jsx)(R,{})}),(0,a.jsx)("div",{className:"account-status-copy",children:b?(0,a.jsxs)(a.Fragment,{children:[(0,a.jsx)("strong",{children:e.user?.name||"\u5DF2\u767B\u5F55"}),(0,a.jsx)("small",{children:[e.user?.department,v(e.user?.phone)].filter(Boolean).join(" \xB7 ")||e.user?.sub||""}),e.status==="renewing"?(0,a.jsx)("small",{role:"status",children:"\u6B63\u5728\u81EA\u52A8\u7EED\u671F"}):e.expiresAt?(0,a.jsxs)("small",{children:["\u5F53\u524D\u51ED\u8BC1\u6709\u6548\u671F\u81F3 ",new Date(e.expiresAt).toLocaleString("zh-CN")]}):null]}):S?(0,a.jsxs)(a.Fragment,{children:[(0,a.jsx)("strong",{children:"\u767B\u5F55\u4E2D\u2026"}),(0,a.jsx)("small",{children:"\u8BF7\u5728\u7CFB\u7EDF\u6D4F\u89C8\u5668\u4E2D\u5B8C\u6210\u767B\u5F55\u6388\u6743\uFF08\u53EF\u968F\u65F6\u53D6\u6D88\uFF09"})]}):(0,a.jsxs)(a.Fragment,{children:[(0,a.jsx)("strong",{children:"\u672A\u767B\u5F55"}),(0,a.jsx)("small",{children:u?"\u767B\u5F55\u540E\u53EF\u4F7F\u7528\u7EDF\u4E00\u8EAB\u4EFD\u8BBF\u95EE\u5185\u90E8\u670D\u52A1":"\u8BF7\u5148\u5728\u4E0B\u65B9\u586B\u5199\u8BA4\u8BC1\u670D\u52A1\u5730\u5740\u4E0E Client ID \u5E76\u4FDD\u5B58"})]})}),b?(0,a.jsx)("button",{type:"button",className:"button-secondary",onClick:()=>void t.logout(),children:"\u767B\u51FA"}):S?(0,a.jsx)("button",{type:"button",className:"button-secondary",onClick:()=>void t.cancelLogin(),children:"\u53D6\u6D88\u767B\u5F55"}):(0,a.jsx)("button",{type:"button",className:"button-primary",disabled:!u,title:u?void 0:"\u8BF7\u5148\u914D\u7F6E\u8BA4\u8BC1\u670D\u52A1\u5730\u5740\u4E0E Client ID",onClick:()=>void t.startLogin(),children:"\u767B\u5F55"})]}),e.lastError?(0,a.jsxs)("p",{className:"dialog-note account-error",children:["\u8D26\u6237\u63D0\u793A\uFF1A",e.lastError]}):null,e.persistenceWarning?(0,a.jsx)("p",{className:"dialog-note account-error",children:e.persistenceWarning}):null,(0,a.jsx)("div",{className:"dialog-section-title",children:"\u8BA4\u8BC1\u670D\u52A1"}),(0,a.jsxs)("label",{children:["\u8BA4\u8BC1\u670D\u52A1\u5730\u5740\uFF08Issuer\uFF09",(0,a.jsx)("input",{value:l,placeholder:"https://auth.example.com",onChange:p=>r(p.target.value)})]}),(0,a.jsx)("p",{className:"dialog-note",children:"\u7EDF\u4E00\u8BA4\u8BC1\u670D\u52A1\u5730\u5740\u3002id_token \u7684 iss \u6821\u9A8C\u4E25\u683C\u5339\u914D\u8BE5\u503C\u2014\u2014\u8BA4\u8BC1\u670D\u52A1\u7684 IAM_ISSUER \u914D\u7F6E\u5FC5\u987B\u4E0E\u8FD9\u91CC\u5B8C\u5168\u4E00\u81F4\uFF0C\u5426\u5219\u9A8C\u7B7E\u4F1A\u5931\u8D25\u3002"}),(0,a.jsxs)("label",{children:["Client ID",(0,a.jsx)("input",{value:c,placeholder:"your-client-id",onChange:p=>y(p.target.value)})]}),(0,a.jsx)("p",{className:"dialog-note",children:"\u9700\u5728\u7BA1\u7406\u540E\u53F0\u767B\u8BB0\u7684\u63A5\u5165\u7AEF client_id\u3002redirect_uri \u4E3A http://127.0.0.1:<\u968F\u673A\u7AEF\u53E3>/callback\uFF0C\u56DE\u73AF\u5730\u5740\u5141\u8BB8\u7AEF\u53E3\u4E0D\u540C\uFF0C\u767B\u8BB0 http://127.0.0.1/callback \u5373\u53EF\u3002"}),(0,a.jsx)("div",{className:"settings-actions",children:(0,a.jsx)("button",{type:"button",className:"button-primary",disabled:!o||f,onClick:()=>void j(),children:f?"\u4FDD\u5B58\u4E2D\u2026":"\u4FDD\u5B58\u914D\u7F6E"})})]})}var $={name:"dyworker-oauth-client",inject:["slots","pluginEvents","shellUi"],apply(t){let e=N(t),i=()=>({store:e});t.slots.inject("rail.footer.action",()=>t.slots.register({name:"rail.footer.action",id:"oauth-rail-button",key:"oauth-rail-button",order:10,inject:i},I)),t.slots.inject("shell.overlay",()=>t.slots.register({name:"shell.overlay",id:"oauth-account-dialog",key:"oauth-account-dialog",inject:i},D)),t.slots.inject("settings.section",()=>t.slots.register({name:"settings.section",id:"account",key:"account",group:"preferences",order:10,icon:"key",label:()=>"\u8D26\u6237",keywords:["\u767B\u5F55","\u8D26\u53F7","\u7EDF\u4E00\u8EAB\u4EFD","OIDC","OAuth"],inject:i},U))}};
})(module, exports, require);
    // 容器（ClientPluginHost.load）不做 default 解包，这里替它解一次：
    // 插件源码写的是 `export default { name, inject, apply }`
    return module.exports && module.exports.default ? module.exports.default : module.exports;
  },
});
