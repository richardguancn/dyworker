// 生成物：由 scripts/build-plugins.mjs 从 src/client.tsx 打包而来，请勿手改。
window.__ModuleLoader__.load({
  id: "dyworker-remote-relay",
  factory: function (require) {
    var module = { exports: {} };
    var exports = module.exports;
(function (module, exports, require) {
"use strict";var Ce=Object.defineProperty;var ia=Object.getOwnPropertyDescriptor;var ca=Object.getOwnPropertyNames;var na=Object.prototype.hasOwnProperty;var pa=(l,d)=>{for(var t in d)Ce(l,t,{get:d[t],enumerable:!0})},ma=(l,d,t,s)=>{if(d&&typeof d=="object"||typeof d=="function")for(let n of ca(d))!na.call(l,n)&&n!==t&&Ce(l,n,{get:()=>d[n],enumerable:!(s=ia(d,n))||s.enumerable});return l};var La=l=>ma(Ce({},"__esModule",{value:!0}),l);var ba={};pa(ba,{default:()=>wa});module.exports=La(ba);var ue=require("react");var Te=l=>l.replace(/([a-z0-9])([A-Z])/g,"$1-$2").toLowerCase(),de=(...l)=>l.filter((d,t,s)=>!!d&&d.trim()!==""&&s.indexOf(d)===t).join(" ").trim();var z=require("react");var qe={xmlns:"http://www.w3.org/2000/svg",width:24,height:24,viewBox:"0 0 24 24",fill:"none",stroke:"currentColor",strokeWidth:2,strokeLinecap:"round",strokeLinejoin:"round"};var Ue=(0,z.forwardRef)(({color:l="currentColor",size:d=24,strokeWidth:t=2,absoluteStrokeWidth:s,className:n="",children:C,iconNode:R,...v},T)=>(0,z.createElement)("svg",{ref:T,...qe,width:d,height:d,stroke:l,strokeWidth:s?Number(t)*24/Number(d):t,className:de("lucide",n),...v},[...R.map(([q,w])=>(0,z.createElement)(q,w)),...Array.isArray(C)?C:[C]]));var u=(l,d)=>{let t=(0,ue.forwardRef)(({className:s,...n},C)=>(0,ue.createElement)(Ue,{ref:C,iconNode:d,className:de(`lucide-${Te(l)}`,s),...n}));return t.displayName=`${l}`,t};var B=u("Check",[["path",{d:"M20 6 9 17l-5-5",key:"1gmf2c"}]]);var N=u("ChevronDown",[["path",{d:"m6 9 6 6 6-6",key:"qrunsl"}]]);var G=u("ChevronRight",[["path",{d:"m9 18 6-6-6-6",key:"mthhwq"}]]);var E=u("Copy",[["rect",{width:"14",height:"14",x:"8",y:"8",rx:"2",ry:"2",key:"17jyea"}],["path",{d:"M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2",key:"zix9uf"}]]);var V=u("EyeOff",[["path",{d:"M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49",key:"ct8e1f"}],["path",{d:"M14.084 14.158a3 3 0 0 1-4.242-4.242",key:"151rxh"}],["path",{d:"M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143",key:"13bj9a"}],["path",{d:"m2 2 20 20",key:"1ooewy"}]]);var W=u("Eye",[["path",{d:"M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0",key:"1nclc0"}],["circle",{cx:"12",cy:"12",r:"3",key:"1v7zrd"}]]);var X=u("Laptop",[["path",{d:"M20 16V7a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9m16 0H4m16 0 1.28 2.55a1 1 0 0 1-.9 1.45H3.62a1 1 0 0 1-.9-1.45L4 16",key:"tarvll"}]]);var k=u("Lock",[["rect",{width:"18",height:"11",x:"3",y:"11",rx:"2",ry:"2",key:"1w4ew1"}],["path",{d:"M7 11V7a5 5 0 0 1 10 0v4",key:"fwvmzm"}]]);var K=u("QrCode",[["rect",{width:"5",height:"5",x:"3",y:"3",rx:"1",key:"1tu5fj"}],["rect",{width:"5",height:"5",x:"16",y:"3",rx:"1",key:"1v8r4q"}],["rect",{width:"5",height:"5",x:"3",y:"16",rx:"1",key:"1x03jg"}],["path",{d:"M21 16h-3a2 2 0 0 0-2 2v3",key:"177gqh"}],["path",{d:"M21 21v.01",key:"ents32"}],["path",{d:"M12 7v3a2 2 0 0 1-2 2H7",key:"8crl2c"}],["path",{d:"M3 12h.01",key:"nlz23k"}],["path",{d:"M12 3h.01",key:"n36tog"}],["path",{d:"M12 16v.01",key:"133mhm"}],["path",{d:"M16 12h1",key:"1slzba"}],["path",{d:"M21 12v.01",key:"1lwtk9"}],["path",{d:"M12 21v-1",key:"1880an"}]]);var M=u("RefreshCw",[["path",{d:"M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8",key:"v9h5vc"}],["path",{d:"M21 3v5h-5",key:"1q7to0"}],["path",{d:"M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16",key:"3uifl3"}],["path",{d:"M8 16H3v5",key:"1cv678"}]]);var Z=u("ShieldAlert",[["path",{d:"M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z",key:"oel41y"}],["path",{d:"M12 8v4",key:"1got3b"}],["path",{d:"M12 16h.01",key:"1drbdi"}]]);var F=u("ShieldCheck",[["path",{d:"M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z",key:"oel41y"}],["path",{d:"m9 12 2 2 4-4",key:"dzmm74"}]]);var J=u("SlidersHorizontal",[["line",{x1:"21",x2:"14",y1:"4",y2:"4",key:"obuewd"}],["line",{x1:"10",x2:"3",y1:"4",y2:"4",key:"1q6298"}],["line",{x1:"21",x2:"12",y1:"12",y2:"12",key:"1iu8h1"}],["line",{x1:"8",x2:"3",y1:"12",y2:"12",key:"ntss68"}],["line",{x1:"21",x2:"16",y1:"20",y2:"20",key:"14d8ph"}],["line",{x1:"12",x2:"3",y1:"20",y2:"20",key:"m0wm8r"}],["line",{x1:"14",x2:"14",y1:"2",y2:"6",key:"14e1ph"}],["line",{x1:"8",x2:"8",y1:"10",y2:"14",key:"1i6ji0"}],["line",{x1:"16",x2:"16",y1:"18",y2:"22",key:"1lctlv"}]]);var D=u("Smartphone",[["rect",{width:"14",height:"20",x:"5",y:"2",rx:"2",ry:"2",key:"1yt0o3"}],["path",{d:"M12 18h.01",key:"mhygvu"}]]);var $=u("Trash2",[["path",{d:"M3 6h18",key:"d0wm0j"}],["path",{d:"M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6",key:"4alrt4"}],["path",{d:"M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2",key:"v07s0e"}],["line",{x1:"10",x2:"10",y1:"11",y2:"17",key:"1uufr5"}],["line",{x1:"14",x2:"14",y1:"11",y2:"17",key:"xtxkd"}]]);var b=u("TriangleAlert",[["path",{d:"m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3",key:"wmoenq"}],["path",{d:"M12 9v4",key:"juzpu7"}],["path",{d:"M12 17h.01",key:"p32p05"}]]);var Q=u("Unplug",[["path",{d:"m19 5 3-3",key:"yk6iyv"}],["path",{d:"m2 22 3-3",key:"19mgm9"}],["path",{d:"M6.3 20.3a2.4 2.4 0 0 0 3.4 0L12 18l-6-6-2.3 2.3a2.4 2.4 0 0 0 0 3.4Z",key:"goz73y"}],["path",{d:"M7.5 13.5 10 11",key:"7xgeeb"}],["path",{d:"M10.5 16.5 13 14",key:"10btkg"}],["path",{d:"m12 6 6 6 2.3-2.3a2.4 2.4 0 0 0 0-3.4l-2.6-2.6a2.4 2.4 0 0 0-3.4 0Z",key:"1snsnr"}]]);var j=u("X",[["path",{d:"M18 6 6 18",key:"1bl5f8"}],["path",{d:"m6 6 12 12",key:"d8bk6v"}]]);var c=require("react");var Oe=`
.remote-relay-card {
  margin-bottom: 20px;
  padding: 18px;
  border-radius: 14px;
  border: 1px solid var(--border, var(--line));
  background: var(--card, rgba(127, 127, 127, 0.04));
  box-shadow: var(--shadow-xs, none);
}

.remote-relay-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 14px;
}

.remote-relay-title-group {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  min-width: 0;
}

.remote-relay-icon {
  flex: 0 0 auto;
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border-radius: 9px;
  border: 1px solid var(--border, var(--line));
  background: var(--sidebar-hover, rgba(127, 127, 127, 0.08));
  color: var(--ink);
}

.remote-relay-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--ink);
  line-height: 1.35;
}

.remote-relay-subtitle {
  margin-top: 2px;
  font-size: 12px;
  line-height: 1.45;
  color: var(--muted);
}

.remote-relay-header-right {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 10px;
}

.remote-relay-card label.skill-switch,
.settings-dialog .remote-relay-card label.skill-switch {
  display: inline-block;
  margin: 0;
  flex: 0 0 auto;
}

.remote-relay-status-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 11px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  border: 1px solid var(--border, var(--line));
  background: var(--sidebar-hover, rgba(127, 127, 127, 0.08));
  color: var(--muted);
}

.remote-relay-status-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: currentColor;
}

.remote-relay-status-pill.is-online {
  color: #22c55e;
  border-color: rgba(34, 197, 94, 0.35);
  background: rgba(34, 197, 94, 0.12);
}

.remote-relay-status-pill.is-connecting {
  color: #d97706;
  border-color: rgba(217, 119, 6, 0.3);
  background: rgba(217, 119, 6, 0.1);
}

.remote-relay-status-pill.is-offline {
  color: #dc2626;
  border-color: rgba(220, 38, 38, 0.28);
  background: rgba(220, 38, 38, 0.08);
}

.remote-relay-banner {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-top: 12px;
  padding: 9px 12px;
  border-radius: 9px;
  border: 1px solid var(--border, var(--line));
  background: var(--sidebar-hover, rgba(127, 127, 127, 0.05));
  color: var(--muted);
  font-size: 12px;
  line-height: 1.45;
}

.remote-relay-banner-body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.remote-relay-banner-title {
  font-weight: 600;
  color: var(--ink);
}

.remote-relay-banner-sub {
  font-size: 11px;
  color: var(--muted);
  line-height: 1.4;
}

.remote-relay-banner.is-personal {
  border-color: var(--border, var(--line));
  background: var(--sidebar-hover, rgba(127, 127, 127, 0.06));
}

.remote-relay-banner.is-managed {
  color: #22c55e;
  border-color: rgba(34, 197, 94, 0.28);
  background: rgba(34, 197, 94, 0.08);
}

.remote-relay-banner.is-managed .remote-relay-banner-title {
  color: #16a34a;
}

.remote-relay-banner.is-error {
  color: #dc2626;
  border-color: rgba(220, 38, 38, 0.28);
  background: rgba(220, 38, 38, 0.08);
}

.remote-relay-banner.is-error .remote-relay-banner-title {
  color: #dc2626;
}

.remote-relay-auth-card {
  margin-top: 16px;
  padding: 16px;
  border-radius: 11px;
  border: 1px solid var(--border, var(--line));
  background: var(--sidebar-hover, rgba(127, 127, 127, 0.05));
}

.remote-relay-auth-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.remote-relay-auth-title {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 13px;
  font-weight: 600;
  color: var(--ink);
}

.remote-relay-auth-status {
  font-size: 12px;
  font-weight: 500;
  color: var(--muted);
}

.remote-relay-auth-status.is-logged-in {
  color: #22c55e;
}

.remote-relay-auth-desc {
  margin: 8px 0 12px;
  font-size: 12px;
  line-height: 1.45;
  color: var(--muted);
}

.remote-relay-auth-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 32px;
  height: 32px;
  padding: 0 14px;
  border-radius: 8px;
  border: 1px solid var(--border, var(--line));
  background: var(--card, rgba(255, 255, 255, 0.04));
  color: var(--ink);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.remote-relay-auth-btn:hover {
  background: var(--sidebar-hover, rgba(127, 127, 127, 0.14));
}

.remote-relay-form {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 14px;
}

.remote-relay-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.remote-relay-field-label,
.remote-relay-card label.remote-relay-field-label,
.settings-dialog .remote-relay-card label.remote-relay-field-label {
  display: block;
  margin: 0;
  font-size: 12px;
  font-weight: 500;
  line-height: 1.4;
  color: var(--muted);
}

.remote-relay-url-wrap {
  position: relative;
  display: flex;
  align-items: center;
}

.remote-relay-input,
.remote-relay-card input.remote-relay-input,
html .settings-dialog .settings-content .remote-relay-card input.remote-relay-input {
  width: 100%;
  min-width: 0;
  height: 38px;
  padding: 0 12px;
  border-radius: 9px;
  border: 1px solid var(--border, var(--line));
  background: var(--input-bg, var(--card, #fff));
  color: var(--ink);
  font-size: 13px;
  outline: none;
  box-sizing: border-box;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}

.remote-relay-input:focus,
.remote-relay-card input.remote-relay-input:focus,
html .settings-dialog .settings-content .remote-relay-card input.remote-relay-input:focus {
  border-color: var(--ink);
  box-shadow: 0 0 0 2px rgba(107, 144, 119, 0.18);
}

.remote-relay-url-wrap .remote-relay-input,
html .settings-dialog .settings-content .remote-relay-card .remote-relay-url-wrap input.remote-relay-input {
  padding-right: 36px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12px;
}

.remote-relay-eye-btn {
  position: absolute;
  right: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
}

.remote-relay-eye-btn:hover {
  background: var(--sidebar-hover, rgba(127, 127, 127, 0.12));
  color: var(--ink);
}

.remote-relay-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.remote-relay-row .remote-relay-input {
  flex: 1 1 auto;
}

.remote-relay-row .button-secondary,
.remote-relay-actions .button-primary,
.remote-relay-actions .button-secondary,
.remote-relay-device-row .button-secondary,
.remote-relay-device-row .button-primary {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  white-space: nowrap;
  font-size: 13px;
}

.remote-relay-row .button-secondary {
  min-height: 38px;
  height: 38px;
  padding: 0 15px;
}

.remote-relay-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 8px;
  font-size: 11px;
  color: var(--muted);
  line-height: 1.4;
  word-break: break-all;
}

.remote-relay-meta code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 11px;
  color: var(--ink);
  opacity: 0.85;
}

.remote-relay-error {
  margin-top: 10px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid rgba(220, 38, 38, 0.25);
  background: rgba(220, 38, 38, 0.08);
  color: #dc2626;
  font-size: 12px;
  line-height: 1.4;
}

.remote-relay-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 12px;
  flex-wrap: wrap;
}

.remote-relay-actions .button-primary {
  min-height: 36px;
  height: 36px;
  padding: 0 14px;
}

.remote-relay-pair-box {
  display: flex;
  align-items: center;
  gap: 14px;
  margin-top: 12px;
  padding: 12px;
  border-radius: 10px;
  border: 1px solid var(--border, var(--line));
  background: var(--sidebar-hover, rgba(127, 127, 127, 0.05));
}

.remote-relay-qr {
  flex: 0 0 auto;
  width: 112px;
  height: 112px;
  padding: 6px;
  border-radius: 8px;
  background: #fff;
  border: 1px solid rgba(0, 0, 0, 0.08);
}

.remote-relay-pair-info {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.remote-relay-pair-label {
  font-size: 12px;
  color: var(--muted);
}

.remote-relay-code-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.remote-relay-code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 26px;
  font-weight: 700;
  letter-spacing: 4px;
  color: var(--ink);
  line-height: 1.2;
}

.remote-relay-copy-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 9px;
  border-radius: 7px;
  border: 1px solid var(--border, var(--line));
  background: var(--card, #fff);
  color: var(--ink);
  font-size: 12px;
  cursor: pointer;
}

.remote-relay-copy-btn:hover {
  background: var(--sidebar-hover, rgba(127, 127, 127, 0.12));
}

.remote-relay-pair-tip {
  font-size: 11px;
  color: var(--muted);
  word-break: break-all;
}

.remote-relay-devices {
  margin-top: 16px;
  padding-top: 14px;
  border-top: 1px solid var(--border, var(--line));
}

.remote-relay-devices.is-pending {
  margin-top: 14px;
  padding: 12px;
  border-radius: 10px;
  border: 1px solid rgba(217, 119, 6, 0.35);
  background: rgba(217, 119, 6, 0.05);
}

.remote-relay-devices-title {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-bottom: 10px;
  font-size: 13px;
  font-weight: 600;
  color: var(--ink);
}

.remote-relay-device-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.remote-relay-device-row {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--border, var(--line));
  background: var(--sidebar-hover, rgba(127, 127, 127, 0.04));
}

.remote-relay-device-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.remote-relay-device-main {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.remote-relay-device-icon {
  flex: 0 0 auto;
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  border-radius: 8px;
  background: var(--card, #fff);
  border: 1px solid var(--border, var(--line));
  color: var(--ink);
}

.remote-relay-device-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.remote-relay-device-name {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 13px;
  font-weight: 600;
  color: var(--ink);
}

.remote-relay-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 500;
  border: 1px solid rgba(217, 119, 6, 0.35);
  background: rgba(217, 119, 6, 0.12);
  color: #d97706;
}

.remote-relay-device-sub {
  font-size: 11px;
  color: var(--muted);
}

.remote-relay-device-sub.is-online {
  color: #22c55e;
}

.remote-relay-device-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.remote-relay-device-row .button-secondary,
.remote-relay-device-row .button-primary {
  min-height: 28px;
  height: 28px;
  padding: 0 10px;
  font-size: 12px;
  border-radius: 7px;
}

.remote-relay-grant-editor {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--border, var(--line));
}

.remote-relay-ws-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.remote-relay-ws-refresh {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 6px;
  border: 1px solid var(--border, var(--line));
  background: var(--card, transparent);
  color: var(--muted);
  font-size: 11px;
  cursor: pointer;
}

.remote-relay-ws-refresh:hover:not(:disabled) {
  color: var(--ink);
  background: var(--sidebar-hover, rgba(127, 127, 127, 0.1));
}

.remote-relay-ws-refresh:disabled {
  opacity: 0.55;
  cursor: default;
}

.remote-relay-ws-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 210px;
  overflow-y: auto;
  padding: 8px;
  border-radius: 10px;
  border: 1px solid var(--border, var(--line));
  background: var(--card, transparent);
}

.remote-relay-ws-item,
.remote-relay-card label.remote-relay-ws-item,
.settings-dialog .remote-relay-card label.remote-relay-ws-item {
  display: flex;
  flex-direction: row;
  align-items: flex-start;
  gap: 10px;
  margin: 0;
  padding: 9px 11px;
  border-radius: 8px;
  border: 1px solid transparent;
  background: var(--sidebar-hover, rgba(127, 127, 127, 0.05));
  color: var(--ink);
  font-weight: 400;
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease;
}

.remote-relay-ws-item:hover,
.settings-dialog .remote-relay-card label.remote-relay-ws-item:hover {
  background: var(--sidebar-hover, rgba(127, 127, 127, 0.09));
}

.remote-relay-ws-item.is-selected,
.settings-dialog .remote-relay-card label.remote-relay-ws-item.is-selected {
  border-color: var(--ink);
  background: var(--sidebar-hover, rgba(127, 127, 127, 0.12));
}

.remote-relay-ws-item input[type="checkbox"],
.remote-relay-card .remote-relay-ws-item input[type="checkbox"] {
  width: 15px;
  height: 15px;
  min-width: 15px;
  margin: 2px 0 0;
  padding: 0;
  flex: 0 0 auto;
  accent-color: var(--ink);
  cursor: pointer;
}

.remote-relay-ws-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1 1 auto;
}

.remote-relay-ws-name {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 13px;
  font-weight: 600;
  line-height: 1.35;
  color: var(--ink);
}

.remote-relay-ws-tag {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 500;
  border: 1px solid var(--border, var(--line));
  color: var(--muted);
  background: var(--card, transparent);
}

.remote-relay-ws-tag.is-managed {
  color: #16a34a;
  border-color: rgba(34, 197, 94, 0.35);
  background: rgba(34, 197, 94, 0.08);
}

.remote-relay-ws-path {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 11.5px;
  line-height: 1.35;
  color: var(--muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.remote-relay-ws-empty {
  padding: 12px 10px;
  border-radius: 8px;
  border: 1px dashed var(--border, var(--line));
  background: var(--sidebar-hover, rgba(127, 127, 127, 0.03));
  font-size: 12px;
  line-height: 1.45;
  color: var(--muted);
}

.remote-relay-preset-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.remote-relay-preset-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 5px;
  padding: 11px 12px;
  border-radius: 10px;
  border: 1px solid var(--border, var(--line));
  background: var(--card, transparent);
  color: var(--ink);
  text-align: left;
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease;
}

.remote-relay-preset-card:hover:not(:disabled) {
  background: var(--sidebar-hover, rgba(127, 127, 127, 0.08));
}

.remote-relay-preset-card.is-active {
  border-color: var(--ink);
  background: var(--sidebar-hover, rgba(127, 127, 127, 0.12));
}

.remote-relay-preset-card.is-locked,
.remote-relay-preset-card:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.remote-relay-preset-title {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--ink);
}

.remote-relay-preset-desc {
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--muted);
}

.remote-relay-preset-note {
  font-size: 11px;
  line-height: 1.35;
  color: #d97706;
}

.remote-relay-grant-options {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 2px;
}

.remote-relay-grant-check,
.remote-relay-card label.remote-relay-grant-check,
.settings-dialog .remote-relay-card label.remote-relay-grant-check {
  display: inline-flex;
  flex-direction: row;
  align-items: center;
  gap: 8px;
  margin: 0;
  flex-wrap: wrap;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--ink);
  cursor: pointer;
}

.remote-relay-grant-check input[type="checkbox"],
.remote-relay-card .remote-relay-grant-check input[type="checkbox"] {
  width: 15px;
  height: 15px;
  min-width: 15px;
  margin: 0;
  padding: 0;
  flex: 0 0 auto;
  accent-color: var(--ink);
  cursor: pointer;
}

.remote-relay-grant-check.is-locked,
.settings-dialog .remote-relay-card label.remote-relay-grant-check.is-locked {
  color: var(--muted);
  cursor: not-allowed;
}

.remote-relay-lock-tag {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 500;
  border: 1px solid var(--border, var(--line));
  background: var(--sidebar-hover, rgba(127, 127, 127, 0.08));
  color: var(--muted);
}

.remote-relay-policy-note {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 8px 11px;
  border-radius: 8px;
  border: 1px solid var(--border, var(--line));
  background: var(--sidebar-hover, rgba(127, 127, 127, 0.04));
  font-size: 11.5px;
  line-height: 1.4;
  color: var(--muted);
}

.remote-relay-policy-note svg {
  flex: 0 0 auto;
}

.remote-relay-ttl-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--ink);
}

.remote-relay-ttl-chip {
  height: 28px;
  padding: 0 10px;
  border-radius: 7px;
  border: 1px solid var(--border, var(--line));
  background: var(--card, transparent);
  color: var(--ink);
  font-size: 12px;
  cursor: pointer;
}

.remote-relay-ttl-chip:hover:not(:disabled) {
  background: var(--sidebar-hover, rgba(127, 127, 127, 0.1));
}

.remote-relay-ttl-chip.is-active {
  border-color: var(--ink);
  background: var(--sidebar-hover, rgba(127, 127, 127, 0.14));
  font-weight: 600;
}

.remote-relay-ttl-chip:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.remote-relay-ttl-input,
.remote-relay-card input.remote-relay-ttl-input,
html .settings-dialog .settings-content .remote-relay-card input.remote-relay-ttl-input {
  width: 72px;
  min-width: 72px;
  max-width: 72px;
  flex: 0 0 72px;
  height: 28px;
  padding: 0 8px;
  border-radius: 7px;
  font-size: 12px;
  text-align: center;
  box-sizing: border-box;
}

.remote-relay-ttl-cap {
  font-size: 11px;
  color: var(--muted);
}

.remote-relay-grant-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.remote-relay-advanced {
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid var(--border, var(--line));
}

.remote-relay-advanced-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--muted);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.remote-relay-advanced-toggle:hover {
  color: var(--ink);
}

.remote-relay-advanced-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-top: 12px;
}

.remote-relay-audit-list {
  max-height: 180px;
  overflow-y: auto;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--border, var(--line));
  background: var(--sidebar-hover, rgba(127, 127, 127, 0.04));
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 11px;
  color: var(--muted);
}

.remote-relay-audit-item {
  padding: 3px 0;
  border-bottom: 1px solid var(--border, rgba(127, 127, 127, 0.12));
}

.remote-relay-audit-item:last-child {
  border-bottom: 0;
}

@media (max-width: 560px) {
  .remote-relay-header,
  .remote-relay-device-top,
  .remote-relay-auth-head {
    flex-direction: column;
    align-items: stretch;
  }

  .remote-relay-header-right,
  .remote-relay-device-actions {
    justify-content: space-between;
  }

  .remote-relay-row {
    flex-wrap: wrap;
  }

  .remote-relay-pair-box {
    flex-direction: column;
    align-items: flex-start;
  }

  .remote-relay-preset-grid {
    grid-template-columns: 1fr;
  }
}
`;var e=require("react/jsx-runtime"),se="/api/dyworker-remote-relay",xa="dyworker-remote-relay:state-changed",He="dyworker-remote-relay-style",Ia={viewSessions:!0,sendMessages:!1,createSessions:!1,uploadAttachments:!1,cancelTasks:!1,browseFiles:!0,previewFiles:!0,approveTasks:!1,downloadOriginal:!1,exportOrShare:!1,copyContent:!1},ga={viewSessions:!0,sendMessages:!0,createSessions:!0,uploadAttachments:!0,cancelTasks:!0,browseFiles:!0,previewFiles:!0,approveTasks:!0,downloadOriginal:!1,exportOrShare:!1,copyContent:!1},ze=[{key:"sendMessages",label:"\u53D1\u9001/\u8FFD\u95EE"},{key:"createSessions",label:"\u65B0\u5EFA\u4F1A\u8BDD"},{key:"uploadAttachments",label:"\u4E0A\u4F20\u9644\u4EF6"},{key:"cancelTasks",label:"\u505C\u6B62\u4EFB\u52A1"},{key:"approveTasks",label:"\u4EFB\u52A1\u5BA1\u6279"}],ha=[{label:"24 \u5C0F\u65F6",hours:24},{label:"7 \u5929",hours:168},{label:"30 \u5929",hours:720}];function Ca(l,d,t){let s=l==="collaborate"?{...ga}:{...Ia};if(t)for(let n of Object.keys(s))s[n]=!!(s[n]&&t.maxActions[n]);return s.downloadOriginal=!1,s.exportOrShare=!1,s.copyContent=!!(d&&(!t||t.allowCopyPreview)),s}function Sa(l,d=!0){return d?l?!!(l.sendMessages||l.createSessions||l.uploadAttachments||l.cancelTasks||l.approveTasks)?"collaborate":"readonly":"collaborate":"readonly"}function Ne(l){if(!l)return"";try{let d=new URL(l);return d.searchParams.has("token")?(d.searchParams.set("token","\u2022\u2022\u2022\u2022\u2022\u2022"),d.toString()):l}catch{return l.replace(/([?&]token=)[^&]+/i,"$1\u2022\u2022\u2022\u2022\u2022\u2022")}}function ya(l){let d=l?.listSettingsSections?.()??[];return(d.find(s=>s.id==="account")??d.find(s=>s.icon==="key")??d.find(s=>/account|auth|iam/i.test(s.id))??d.find(s=>/账户|认证/.test(s.label)))?.id||"account"}function ka(){if(typeof document>"u"||document.getElementById(He))return;let l=document.createElement("style");l.id=He,l.textContent=Oe,document.head.appendChild(l)}async function fe(l,d){return await(await fetch(l,d)).json()}function Ge({pluginEvents:l,shellUi:d}){let[t,s]=(0,c.useState)(null),[n,C]=(0,c.useState)(!1),[R,v]=(0,c.useState)(""),[T,q]=(0,c.useState)(""),[w,Ve]=(0,c.useState)(!1),[Se,ie]=(0,c.useState)(!1),[x,m]=(0,c.useState)(!1),[ye,i]=(0,c.useState)(""),[We,Xe]=(0,c.useState)(()=>Date.now()),[ke,Ke]=(0,c.useState)([]),[we,be]=(0,c.useState)(!1),[ce,Pe]=(0,c.useState)([]),[U,Y]=(0,c.useState)(168),[ne,_]=(0,c.useState)("collaborate"),[ee,pe]=(0,c.useState)(!1),[Ze,me]=(0,c.useState)(null),[Le,Je]=(0,c.useState)(!1),[ve,$e]=(0,c.useState)(!1),ae=async()=>{be(!0);try{let a=await fe(`${se}/workspaces`);Array.isArray(a?.workspaces)&&Ke(a.workspaces)}catch{}finally{be(!1)}};(0,c.useEffect)(()=>{ka();let a=!1;fe(`${se}/state`).then(r=>{a||!r||(s(r),C(r.enabled),v(r.relayUrl||""),q(r.hostName||""))}).catch(r=>{a||i(r instanceof Error?r.message:String(r))}),ae();let o=l?.on?.(xa,r=>{let f=r;f&&(s(f),C(f.enabled),i(f.lastError||""))});return()=>{a=!0,o?.()}},[l]),(0,c.useEffect)(()=>{t?.managementMode&&ae()},[t?.managementMode]);let g=t?.policyCaps,S=t?.managementMode==="managed",L=t?.managementMode==="managed-error",Ae=t?.secretStorageLocked?t.lastError?.includes("\u4E0D\u53EF\u7528")?"\u7CFB\u7EDF\u5B89\u5168\u5B58\u50A8\u4E0D\u53EF\u7528\uFF0C\u5DF2\u963B\u6B62\u660E\u6587\u964D\u7EA7":"\u51ED\u636E\u89E3\u5BC6\u5931\u8D25\uFF0C\u5DF2\u4FDD\u7559\u539F\u6587\u4EF6":"",I=Math.max(1,g?.maxGrantTtlHours||24*365),y=!L&&(!g||g.allowCopyPreview),h=!L&&(!g||ze.some(a=>!!g.maxActions[a.key])),Be=g?ze.filter(a=>!g.maxActions[a.key]).map(a=>a.label):[],O=h?ne:"readonly";(0,c.useEffect)(()=>{!h&&ne!=="readonly"&&_("readonly")},[h,ne]),(0,c.useEffect)(()=>{!y&&ee&&pe(!1)},[y,ee]),(0,c.useEffect)(()=>{U>I&&Y(I)},[U,I]),(0,c.useEffect)(()=>{if(!t?.pairCode)return;let a=setInterval(()=>Xe(Date.now()),1e3);return()=>clearInterval(a)},[t?.pairCode?.expiresAt]);let xe=a=>Math.min(Math.max(1,Math.round(Number(a)||168)),I),Qe=a=>{Pe(o=>o.includes(a)?o.filter(r=>r!==a):[...o,a])},te=()=>{if(S&&g){let a=new Set(ke.map(o=>o.path));return ce.filter(o=>a.has(o))}return ce},Ie=()=>({workspaces:te(),actions:Ca(O,y&&ee,g),ttlHours:xe(U)}),A=async(a,o)=>fe(`${se}${a}`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(o??{})}),oe=async(a,o=R,r=T)=>{m(!0),i("");try{let f=await fe(`${se}/config`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({enabled:a,relayUrl:o.trim(),hostName:r.trim()})});f&&f.ok===!1?i(f.error||"\u4FDD\u5B58\u914D\u7F6E\u5931\u8D25"):f&&(s(f),C(f.enabled),v(f.relayUrl||""),q(f.hostName||""),f.lastError&&i(f.lastError))}catch(f){i(f instanceof Error?f.message:String(f))}finally{m(!1)}},je=async()=>{m(!0),i(""),ie(!1);try{let a=te(),o=await A("/pair-code",a.length>0?{preapproved:Ie()}:{});o?.ok&&o.state?s(o.state):i(o?.error||"\u751F\u6210\u914D\u5BF9\u7801\u5931\u8D25")}catch(a){i(a instanceof Error?a.message:String(a))}finally{m(!1)}},Ye=async a=>{if(te().length===0){i("\u8BF7\u5148\u4ECE\u4E0B\u65B9\u5217\u8868\u52FE\u9009\u81F3\u5C11\u4E00\u4E2A\u5141\u8BB8\u8BBF\u95EE\u7684\u5DE5\u4F5C\u533A");return}m(!0),i("");try{let r=await A("/pending/approve",{reqId:a,grant:Ie()});r?.ok&&r.state?s(r.state):i(r?.error||"\u6838\u51C6\u8BBE\u5907\u5931\u8D25")}catch(r){i(r instanceof Error?r.message:String(r))}finally{m(!1)}},_e=async a=>{m(!0),i("");try{let o=await A("/pending/reject",{reqId:a});o?.ok&&o.state?s(o.state):i(o?.error||"\u62D2\u7EDD\u5931\u8D25")}catch(o){i(o instanceof Error?o.message:String(o))}finally{m(!1)}},ea=async a=>{if(te().length===0){i("\u8BF7\u81F3\u5C11\u52FE\u9009\u4E00\u4E2A\u5141\u8BB8\u8BBF\u95EE\u7684\u5DE5\u4F5C\u533A");return}m(!0),i("");try{let r=await A("/devices/grant",{deviceId:a,grant:Ie()});r?.ok&&r.state?(s(r.state),me(null)):i(r?.error||"\u66F4\u65B0\u6388\u6743\u5931\u8D25")}catch(r){i(r instanceof Error?r.message:String(r))}finally{m(!1)}},aa=async a=>{m(!0),i("");try{let o=await A("/devices/disconnect",{deviceId:a});o?.ok&&o.state?s(o.state):i(o?.error||"\u65AD\u5F00\u8BBE\u5907\u5931\u8D25")}catch(o){i(o instanceof Error?o.message:String(o))}finally{m(!1)}},ta=async a=>{m(!0),i("");try{let o=await A("/devices/revoke",{deviceId:a});o?.ok&&o.state?s(o.state):i(o?.error||"\u79FB\u9664\u8BBE\u5907\u5931\u8D25")}catch(o){i(o instanceof Error?o.message:String(o))}finally{m(!1)}},oa=async a=>{try{let o=window.dyworker;o?.writeClipboardText?await o.writeClipboardText(a):await navigator.clipboard.writeText(a),ie(!0),setTimeout(()=>ie(!1),1800)}catch{}},P=!!t?.auth?.available,ge=!!t?.auth?.loggedIn,Me=/[?&]token=/i.test(R),H=t?.pairCode?Math.max(0,Math.floor((t.pairCode.expiresAt-We)/1e3)):0,la=n?t?.connected?"is-online":t?.connecting?"is-connecting":"is-offline":"is-off",ra=n?t?.secretStorageLocked?"\u5B89\u5168\u5B58\u50A8\u9501\u5B9A":t?.managementMode==="managed-error"?"\u53D7\u7BA1\u7B56\u7565\u5F02\u5E38":t?.connected?"\u4E2D\u7EE7\u5DF2\u8FDE\u63A5":t?.connecting?"\u8FDE\u63A5\u4E2D\u2026":"\u672A\u8FDE\u63A5":"\u672A\u5F00\u542F",da=t?.relayUrlSource==="auth"?"\u81EA\u52A8\u590D\u7528\u7EDF\u4E00\u8BA4\u8BC1\u670D\u52A1\u5730\u5740":t?.relayUrlSource==="telemetry"?"\u81EA\u52A8\u590D\u7528\u5B89\u5168\u76D1\u7BA1\u5E73\u53F0":t?.relayUrlSource==="default"?"\u4F7F\u7528\u9884\u7F6E\u9ED8\u8BA4\u4E2D\u7EE7":"\u81EA\u5B9A\u4E49\u5730\u5740",Fe=()=>(0,e.jsxs)(e.Fragment,{children:[(0,e.jsxs)("div",{className:"remote-relay-field",children:[(0,e.jsx)("label",{className:"remote-relay-field-label",htmlFor:"remote-relay-url",children:P?"\u4E2D\u7EE7\u5730\u5740\uFF08\u7559\u7A7A\u81EA\u52A8\u590D\u7528\u8BA4\u8BC1\u670D\u52A1\u5730\u5740\uFF09":"\u670D\u52A1\u4E2D\u7EE7\u5730\u5740\uFF08\u7559\u7A7A\u81EA\u52A8\u590D\u7528\u8FD0\u8425\u5730\u5740\uFF09"}),(0,e.jsxs)("div",{className:"remote-relay-url-wrap",children:[(0,e.jsx)("input",{id:"remote-relay-url",className:"remote-relay-input",type:Me&&!w?"password":"text",value:R,placeholder:"wss://\u57DF\u540D/api/v1/dyworker/relay\uFF08\u7559\u7A7A\u81EA\u52A8\u63A8\u5BFC\uFF09",onChange:a=>v(a.target.value)}),Me&&(0,e.jsx)("button",{type:"button",className:"remote-relay-eye-btn",title:w?"\u9690\u85CF\u4EE4\u724C":"\u663E\u793A\u5B8C\u6574\u5730\u5740","aria-label":w?"\u9690\u85CF\u4EE4\u724C":"\u663E\u793A\u5B8C\u6574\u5730\u5740",onClick:()=>Ve(a=>!a),children:w?(0,e.jsx)(V,{size:15}):(0,e.jsx)(W,{size:15})})]})]}),t?.effectiveRelayUrl&&(0,e.jsxs)("div",{className:"remote-relay-meta",children:[(0,e.jsxs)("span",{children:["\u751F\u6548\u5730\u5740\uFF08",da,"\uFF09\uFF1A"]}),(0,e.jsx)("code",{children:w?t.effectiveRelayUrl:Ne(t.effectiveRelayUrl)})]})]}),De=()=>(0,e.jsx)("button",{type:"button",className:"button-secondary",disabled:x,onClick:()=>{let a="ws://127.0.0.1:4320/api/v1/dyworker/relay";v(a),oe(!0,a,T)},children:"\u672C\u673A\u6D4B\u8BD5"}),Re=()=>n&&(0,e.jsxs)(e.Fragment,{children:[(0,e.jsx)("div",{className:"remote-relay-actions",children:(0,e.jsxs)("button",{type:"button",className:"button-primary",disabled:x,onClick:()=>void je(),children:[t?.pairCode&&H>0?(0,e.jsx)(M,{size:15}):(0,e.jsx)(K,{size:15}),(0,e.jsx)("span",{children:t?.pairCode&&H>0?"\u5237\u65B0\u914D\u5BF9\u7801":"\u751F\u6210\u914D\u5BF9\u7801 / \u4E8C\u7EF4\u7801"})]})}),t?.pairCode&&H>0&&(0,e.jsxs)("div",{className:"remote-relay-pair-box",children:[t.pairCode.qrDataUrl&&(0,e.jsx)("img",{className:"remote-relay-qr",src:t.pairCode.qrDataUrl,alt:"iOS \u914D\u5BF9\u4E8C\u7EF4\u7801"}),(0,e.jsxs)("div",{className:"remote-relay-pair-info",children:[(0,e.jsx)("div",{className:"remote-relay-pair-label",children:"\u7528 iPhone \u626B\u7801\uFF0C\u6216\u5728 App \u5185\u8F93\u5165 6 \u4F4D\u914D\u5BF9\u7801"}),(0,e.jsxs)("div",{className:"remote-relay-code-row",children:[(0,e.jsx)("span",{className:"remote-relay-code",children:t.pairCode.code}),(0,e.jsxs)("button",{type:"button",className:"remote-relay-copy-btn",onClick:()=>void oa(t.pairCode.code),children:[Se?(0,e.jsx)(B,{size:13}):(0,e.jsx)(E,{size:13}),(0,e.jsx)("span",{children:Se?"\u5DF2\u590D\u5236":"\u590D\u5236"})]})]}),(0,e.jsxs)("div",{className:"remote-relay-pair-tip",children:[Math.floor(H/60),":",String(H%60).padStart(2,"0")," \u540E\u8FC7\u671F\uFF08\u4E00\u6B21\u6709\u6548\uFF0C\u4E8C\u7EF4\u7801\u4E0D\u542B\u767B\u5F55\u51ED\u636E\uFF09"]}),t.pairCode.qrRelayUrl&&(0,e.jsxs)("div",{className:"remote-relay-pair-tip",children:["\u624B\u673A\u8FDE\u63A5\uFF1A",w?t.pairCode.qrRelayUrl:Ne(t.pairCode.qrRelayUrl)]})]})]})]}),ua=a=>{let o=[...ke];if(!S&&!L&&Array.isArray(a)){let r=new Set(o.map(f=>f.path));for(let f of a){if(!f||r.has(f))continue;r.add(f);let le=f.split(/[\\/]/).filter(Boolean);o.push({path:f,name:le[le.length-1]||f,source:"granted"})}}return o},sa=a=>a==="managed"?"\u5355\u4F4D\u5141\u8BB8":a==="pinned"?"\u5DF2\u7F6E\u9876":a==="granted"?"\u5F53\u524D\u5DF2\u6388\u6743":"\u8FD1\u671F\u4F1A\u8BDD",he=(a,o)=>{let r=ua(o),f=L?"\u53D7\u7BA1\u7B56\u7565\u5F02\u5E38\uFF0C\u6682\u4E0D\u53EF\u914D\u7F6E\u6388\u6743\u76EE\u5F55\u3002":S?"\u5355\u4F4D\u7B56\u7565\u6682\u672A\u5F00\u653E\u53EF\u8FDC\u7A0B\u8BBF\u95EE\u7684\u5DE5\u4F5C\u533A\uFF0C\u8BF7\u8054\u7CFB\u7BA1\u7406\u5458\u914D\u7F6E\u3002":"\u6682\u65E0\u53EF\u9009\u9879\u76EE\u5DE5\u4F5C\u533A\uFF0C\u8BF7\u5148\u5728\u684C\u9762\u7AEF\u6253\u5F00\u6216\u7F6E\u9876\u5177\u4F53\u9879\u76EE\u6587\u4EF6\u5939\u540E\u70B9\u51FB\u5237\u65B0\u3002",le=I>=24&&I%24===0?`${I/24} \u5929`:`${I} \u5C0F\u65F6`;return(0,e.jsxs)(e.Fragment,{children:[(0,e.jsxs)("div",{className:"remote-relay-field",children:[(0,e.jsxs)("div",{className:"remote-relay-ws-head",children:[(0,e.jsx)("span",{className:"remote-relay-field-label",children:S?"\u6388\u6743\u5DE5\u4F5C\u533A\uFF08\u4EC5\u9650\u5355\u4F4D\u767D\u540D\u5355\u5185\u52FE\u9009\uFF09":"\u6388\u6743\u5DE5\u4F5C\u533A\uFF08\u4ECE\u672C\u673A\u5DF2\u77E5\u9879\u76EE\u52FE\u9009\uFF09"}),(0,e.jsxs)("button",{type:"button",className:"remote-relay-ws-refresh",disabled:we,onClick:()=>void ae(),children:[(0,e.jsx)(M,{size:11}),(0,e.jsx)("span",{children:we?"\u5237\u65B0\u4E2D\u2026":"\u5237\u65B0"})]})]}),r.length===0?(0,e.jsx)("div",{className:"remote-relay-ws-empty",children:f}):(0,e.jsx)("div",{className:"remote-relay-ws-list",role:"group","aria-label":"\u5141\u8BB8\u8BBF\u95EE\u7684\u5DE5\u4F5C\u533A",children:r.map(p=>{let re=ce.includes(p.path);return(0,e.jsxs)("label",{className:`remote-relay-ws-item${re?" is-selected":""}`,children:[(0,e.jsx)("input",{type:"checkbox",checked:re,disabled:L,onChange:()=>Qe(p.path)}),(0,e.jsxs)("div",{className:"remote-relay-ws-info",children:[(0,e.jsxs)("span",{className:"remote-relay-ws-name",children:[(0,e.jsx)("span",{children:p.name}),(0,e.jsx)("span",{className:`remote-relay-ws-tag${p.source==="managed"?" is-managed":""}`,children:sa(p.source)})]}),(0,e.jsx)("span",{className:"remote-relay-ws-path",title:p.path,children:p.path})]})]},`${a}-${p.path}`)})})]}),(0,e.jsxs)("div",{className:"remote-relay-field",children:[(0,e.jsx)("span",{className:"remote-relay-field-label",children:"\u6743\u9650\u6863\u4F4D"}),(0,e.jsxs)("div",{className:"remote-relay-preset-grid",role:"radiogroup","aria-label":"\u8BBE\u5907\u6743\u9650\u6863\u4F4D",children:[(0,e.jsxs)("button",{type:"button",role:"radio","aria-checked":O==="readonly",disabled:L,className:`remote-relay-preset-card${O==="readonly"?" is-active":""}${L?" is-locked":""}`,onClick:()=>_("readonly"),children:[(0,e.jsx)("span",{className:"remote-relay-preset-title",children:"\u53EA\u8BFB\u67E5\u770B\u4E0E\u9884\u89C8"}),(0,e.jsx)("span",{className:"remote-relay-preset-desc",children:"\u4EC5\u53EF\u67E5\u770B\u4F1A\u8BDD\u3001\u6D4F\u89C8\u6240\u9009\u76EE\u5F55\u4E0E\u5B89\u5168\u9884\u89C8\u6587\u4EF6\uFF0C\u4E0D\u53EF\u53D1\u9001\u6307\u4EE4\u6216\u5BA1\u6279\u3002"})]}),(0,e.jsxs)("button",{type:"button",role:"radio","aria-checked":O==="collaborate",disabled:!h,className:`remote-relay-preset-card${O==="collaborate"?" is-active":""}${h?"":" is-locked"}`,onClick:()=>{h&&_("collaborate")},children:[(0,e.jsxs)("span",{className:"remote-relay-preset-title",children:[(0,e.jsx)("span",{children:"\u65E5\u5E38\u529E\u516C\u534F\u540C"}),!h&&(0,e.jsxs)("span",{className:"remote-relay-lock-tag",children:[(0,e.jsx)(k,{size:10}),(0,e.jsx)("span",{children:"\u7531\u5355\u4F4D\u7B56\u7565\u9650\u5236\u4E3A\u53EA\u8BFB"})]})]}),(0,e.jsx)("span",{className:"remote-relay-preset-desc",children:"\u652F\u6301\u67E5\u770B\u4F1A\u8BDD\u3001\u53D1\u9001\u8FFD\u95EE\u3001\u4E0A\u4F20\u9644\u4EF6\u3001\u5B89\u5168\u9884\u89C8\u4E0E\u4EFB\u52A1\u5BA1\u6279\uFF08\u53D7\u8FDC\u7A0B\u6C99\u7BB1\u4FDD\u62A4\uFF09\u3002"}),h&&Be.length>0&&(0,e.jsxs)("span",{className:"remote-relay-preset-note",children:["\u5DF2\u6309\u5355\u4F4D\u7B56\u7565\u9650\u5236\uFF1A",Be.join("\u3001")]})]})]})]}),(0,e.jsxs)("div",{className:"remote-relay-grant-options",children:[(0,e.jsxs)("label",{className:`remote-relay-grant-check${y?"":" is-locked"}`,children:[(0,e.jsx)("input",{type:"checkbox",checked:y&&ee,disabled:!y,onChange:p=>{y&&pe(p.target.checked)}}),(0,e.jsx)("span",{children:"\u5141\u8BB8\u9884\u89C8\u65F6\u590D\u5236\u5185\u5BB9"}),!y&&(0,e.jsxs)("span",{className:"remote-relay-lock-tag",children:[(0,e.jsx)(k,{size:10}),(0,e.jsx)("span",{children:"\u7531\u5355\u4F4D\u7B56\u7565\u7981\u6B62"})]})]}),(0,e.jsxs)("div",{className:"remote-relay-policy-note",children:[(0,e.jsx)(k,{size:12}),(0,e.jsx)("span",{children:g?.allowDownloadOriginal?"\u539F\u4EF6\u4E0B\u8F7D\u4E0E\u5916\u53D1\u5DF2\u7531\u5355\u4F4D\u5355\u6B21\u6587\u4EF6\u5BA1\u6279\u6D41\u7BA1\u63A7\uFF0C\u4E0D\u53EF\u5728\u8BBE\u5907\u6743\u9650\u4E2D\u5E38\u9A7B\u5F00\u542F\u3002":"\u539F\u4EF6\u4E0B\u8F7D\u4E0E\u5916\u53D1\u9ED8\u8BA4\u5173\u95ED\uFF0C\u4E0D\u652F\u6301\u7531\u8BBE\u5907\u6388\u6743\u81EA\u884C\u5F00\u542F\u3002"})]}),(0,e.jsxs)("div",{className:"remote-relay-ttl-row",children:[(0,e.jsx)("span",{children:"\u6388\u6743\u6709\u6548\u671F"}),ha.map(p=>{let re=L||p.hours>I,fa=U===p.hours;return(0,e.jsx)("button",{type:"button",disabled:re,className:`remote-relay-ttl-chip${fa?" is-active":""}`,onClick:()=>Y(p.hours),children:p.label},`${a}-ttl-${p.hours}`)}),(0,e.jsx)("input",{type:"number",min:1,max:I,disabled:L,className:"remote-relay-input remote-relay-ttl-input","aria-label":"\u6388\u6743\u6709\u6548\u671F\u5C0F\u65F6\u6570",value:U,onChange:p=>Y(xe(Number(p.target.value)))}),(0,e.jsx)("span",{children:"\u5C0F\u65F6"}),(0,e.jsx)("span",{className:"remote-relay-ttl-cap",children:S?`\u5355\u4F4D\u4E0A\u9650\uFF1A${I} \u5C0F\u65F6`:`\u6700\u957F ${le}`})]})]})]})};return(0,e.jsxs)("section",{className:"remote-relay-card","aria-label":"App \u8FDC\u7A0B\u8FDE\u63A5",children:[(0,e.jsxs)("div",{className:"remote-relay-header",children:[(0,e.jsxs)("div",{className:"remote-relay-title-group",children:[(0,e.jsx)("div",{className:"remote-relay-icon","aria-hidden":"true",children:(0,e.jsx)(X,{size:16})}),(0,e.jsxs)("div",{children:[(0,e.jsx)("div",{className:"remote-relay-title",children:"App \u8FDC\u7A0B\u8FDE\u63A5\uFF08E2EE \u670D\u52A1\u4E2D\u7EE7\uFF09"}),(0,e.jsx)("div",{className:"remote-relay-subtitle",children:"\u901A\u8FC7\u72EC\u7ACB\u65E0\u72B6\u6001\u4E2D\u7EE7\u7AEF\u5230\u7AEF\u52A0\u5BC6\u8FDE\u63A5\uFF0C\u4E2D\u7EE7\u4E0D\u63A5\u89E6\u804A\u5929\u4E0E\u6587\u4EF6\u660E\u6587\u3002"})]})]}),(0,e.jsxs)("div",{className:"remote-relay-header-right",children:[(0,e.jsxs)("span",{className:`remote-relay-status-pill ${la}`,children:[(0,e.jsx)("span",{className:"remote-relay-status-dot"}),ra]}),(0,e.jsx)("label",{className:"skill-switch",title:n?"\u70B9\u51FB\u5173\u95ED\u8FDC\u7A0B\u8FDE\u63A5":"\u70B9\u51FB\u5F00\u542F\u8FDC\u7A0B\u8FDE\u63A5",children:(0,e.jsx)("input",{type:"checkbox",checked:n,disabled:x,onChange:a=>void oe(a.target.checked)})})]})]}),t&&(0,e.jsxs)("div",{className:`remote-relay-banner${L||t.secretStorageLocked?" is-error":S?" is-managed":" is-personal"}`,children:[L||t.secretStorageLocked?(0,e.jsx)(Z,{size:15}):S?(0,e.jsx)(F,{size:15}):(0,e.jsx)(k,{size:14}),(0,e.jsxs)("div",{className:"remote-relay-banner-body",children:[(0,e.jsxs)("span",{className:"remote-relay-banner-title",children:[S?`\u5355\u4F4D\u53D7\u7BA1 \xB7 ${t.orgName||"\u5DF2\u542F\u7528\u7B56\u7565"}`:L?"\u53D7\u7BA1\u7B56\u7565\u5F02\u5E38\uFF08\u5DF2\u6682\u505C\u8FDC\u7A0B\u8BBF\u95EE\uFF0C\u963B\u6B62\u964D\u7EA7\u4E3A\u4E2A\u4EBA\u6A21\u5F0F\uFF09":"\u4E2A\u4EBA\u81EA\u7528\u6A21\u5F0F\uFF08\u672A\u63A5\u5165\u5355\u4F4D\u53D7\u7BA1\u7B56\u7565\uFF09",t.secretStorageLocked?` \xB7 ${Ae}`:""]}),(0,e.jsx)("span",{className:"remote-relay-banner-sub",children:S?`\u5B89\u5168\u4E0A\u9650\u7531\u5355\u4F4D\u7B56\u7565\u9501\u5B9A\uFF08\u4EC5\u5141\u8BB8\u5728\u767D\u540D\u5355\u4E0E\u6743\u9650\u4E0A\u9650\u5185\u8FDB\u4E00\u6B65\u6536\u7D27\uFF0C\u4E0D\u53EF\u653E\u5BBD\uFF09${t.policyCaps?.watermarkEnabled?" \xB7 \u5DF2\u5F3A\u5236\u9884\u89C8\u6C34\u5370":""}`:L?"\u8BF7\u8054\u7CFB\u7BA1\u7406\u5458\u68C0\u67E5\u5355\u4F4D\u7B56\u7565\u914D\u7F6E\u6216\u7B7E\u540D\u516C\u94A5\u3002":"\u5F53\u524D\u914D\u7F6E\u4EC5\u7528\u4E8E\u672C\u673A\u9632\u624B\u673A\u4E22\u5931\u3001\u9632\u8BEF\u64CD\u4F5C\u4E0E\u9879\u76EE\u9694\u79BB\uFF1B\u4F01\u4E1A\u5F3A\u5236\u7BA1\u63A7\u9700\u7531\u7BA1\u7406\u5458\u4E0B\u53D1\u53D7\u7BA1\u7B56\u7565\u3002"})]})]}),P&&(0,e.jsxs)("div",{className:"remote-relay-auth-card",children:[(0,e.jsxs)("div",{className:"remote-relay-auth-head",children:[(0,e.jsxs)("span",{className:"remote-relay-auth-title",children:[(0,e.jsx)(F,{size:15}),(0,e.jsx)("span",{children:"\u7EDF\u4E00\u8EAB\u4EFD\u8BA4\u8BC1"})]}),(0,e.jsx)("span",{className:`remote-relay-auth-status${ge?" is-logged-in":""}`,children:ge?`\u5DF2\u590D\u7528\u8D26\u53F7\uFF1A${t?.auth?.userName||t?.auth?.userSub}`:"\u672A\u767B\u5F55"})]}),(0,e.jsx)("p",{className:"remote-relay-auth-desc",children:ge?"\u5728 App \u4E2D\u767B\u5F55\u540C\u4E00\u7EDF\u4E00\u8D26\u53F7\u5373\u53EF\u81EA\u52A8\u53D1\u73B0\u5E76\u5EFA\u7ACB\u7AEF\u5230\u7AEF\u52A0\u5BC6\u8FDE\u63A5\u3002":"\u8BF7\u5728\u8D26\u6237\u8BBE\u7F6E\u4E2D\u767B\u5F55\u7EDF\u4E00\u8EAB\u4EFD\u8BA4\u8BC1\uFF0C\u767B\u5F55\u540E\u5373\u53EF\u81EA\u52A8\u53D1\u73B0\u5E76\u5EFA\u7ACB\u7AEF\u5230\u7AEF\u52A0\u5BC6\u8FDE\u63A5\u3002"}),(0,e.jsx)("button",{type:"button",className:"remote-relay-auth-btn",onClick:()=>d?.openSettings?.(ya(d)),children:"\u8D26\u6237\u8BBE\u7F6E"})]}),(0,e.jsxs)("div",{className:"remote-relay-form",children:[!P&&Fe(),(0,e.jsxs)("div",{className:"remote-relay-row",children:[(0,e.jsx)("input",{className:"remote-relay-input",value:T,placeholder:"\u6B64\u7535\u8111\u663E\u793A\u540D\u79F0","aria-label":"\u6B64\u7535\u8111\u663E\u793A\u540D\u79F0",onChange:a=>q(a.target.value)}),(0,e.jsx)("button",{type:"button",className:"button-secondary",disabled:x,onClick:()=>void oe(n),children:"\u4FDD\u5B58"}),!P&&De()]})]}),!P&&Re(),(ye||t?.policyError)&&(0,e.jsx)("div",{className:"remote-relay-error",role:"alert",children:ye||t?.policyError}),!P&&(t?.anomalyAlerts?.length||0)>0&&(0,e.jsxs)("div",{className:"remote-relay-error",role:"alert",children:["\u5F02\u5E38\u63D0\u9192\uFF1A",t.anomalyAlerts[0].deviceName," - ",t.anomalyAlerts[0].reason]}),(t?.pendingRequests?.length||0)>0&&(0,e.jsxs)("div",{className:"remote-relay-devices is-pending",children:[(0,e.jsxs)("div",{className:"remote-relay-devices-title",children:[(0,e.jsx)(b,{size:14,color:"#d97706"}),(0,e.jsxs)("span",{children:["\u5F85\u6838\u51C6\u8BBE\u5907\uFF08",t.pendingRequests.length,"\uFF09"]})]}),(0,e.jsx)("div",{className:"remote-relay-grant-editor",style:{borderTop:0,paddingTop:0,marginBottom:10},children:he("remote-pending-grant")}),(0,e.jsx)("div",{className:"remote-relay-device-list",children:t.pendingRequests.map(a=>(0,e.jsx)("div",{className:"remote-relay-device-row",children:(0,e.jsxs)("div",{className:"remote-relay-device-top",children:[(0,e.jsxs)("div",{className:"remote-relay-device-main",children:[(0,e.jsx)("div",{className:"remote-relay-device-icon","aria-hidden":"true",children:(0,e.jsx)(D,{size:14})}),(0,e.jsxs)("div",{className:"remote-relay-device-text",children:[(0,e.jsxs)("span",{className:"remote-relay-device-name",children:[a.deviceName," \xB7 \u6307\u7EB9 ",a.deviceFingerprint]}),(0,e.jsx)("span",{className:"remote-relay-device-sub",children:a.reason})]})]}),(0,e.jsxs)("div",{className:"remote-relay-device-actions",children:[(0,e.jsxs)("button",{type:"button",className:"button-primary",disabled:x,onClick:()=>void Ye(a.reqId),children:[(0,e.jsx)(B,{size:13}),(0,e.jsx)("span",{children:"\u6838\u51C6"})]}),(0,e.jsxs)("button",{type:"button",className:"button-secondary",disabled:x,onClick:()=>void _e(a.reqId),children:[(0,e.jsx)(j,{size:13}),(0,e.jsx)("span",{children:"\u62D2\u7EDD"})]})]})]})},a.reqId))})]}),(t?.devices?.length||0)>0&&(0,e.jsxs)("div",{className:"remote-relay-devices",children:[(0,e.jsxs)("div",{className:"remote-relay-devices-title",children:["\u5DF2\u914D\u5BF9\u8BBE\u5907\uFF08",t.devices.length,"\uFF09"]}),(0,e.jsx)("div",{className:"remote-relay-device-list",children:t.devices.map(a=>{let o=Ze===a.deviceId;return(0,e.jsxs)("div",{className:"remote-relay-device-row",children:[(0,e.jsxs)("div",{className:"remote-relay-device-top",children:[(0,e.jsxs)("div",{className:"remote-relay-device-main",children:[(0,e.jsx)("div",{className:"remote-relay-device-icon","aria-hidden":"true",children:(0,e.jsx)(D,{size:14})}),(0,e.jsxs)("div",{className:"remote-relay-device-text",children:[(0,e.jsxs)("span",{className:"remote-relay-device-name",children:[(0,e.jsx)("span",{children:a.deviceName}),a.needsScopeUpgrade&&(0,e.jsx)("span",{className:"remote-relay-badge",children:"\u5F85\u8865\u9009\u8303\u56F4"}),a.reauthRequired&&(0,e.jsx)("span",{className:"remote-relay-badge",children:"\u5F85\u518D\u9A8C\u8BC1"})]}),(0,e.jsxs)("span",{className:`remote-relay-device-sub${a.online?" is-online":""}`,children:[a.online?"\u5728\u7EBF":"\u79BB\u7EBF"," \xB7 \u914D\u5BF9\u4E8E ",new Date(a.pairedAt).toLocaleString()]})]})]}),(0,e.jsxs)("div",{className:"remote-relay-device-actions",children:[(0,e.jsxs)("button",{type:"button",className:"button-secondary",disabled:x,onClick:()=>{if(o)me(null);else{if(me(a.deviceId),Pe([...a.workspaces||[]]),_(a.needsScopeUpgrade?h?"collaborate":"readonly":Sa(a.actions,h)),pe(!!(a.actions?.copyContent&&y)),a.expiresAt){let r=Math.ceil((Date.parse(a.expiresAt)-Date.now())/36e5);Number.isFinite(r)&&r>0&&Y(xe(r))}ae()}},children:[(0,e.jsx)(J,{size:13}),(0,e.jsx)("span",{children:a.needsScopeUpgrade?"\u8865\u9009\u8303\u56F4":"\u6743\u9650"})]}),(0,e.jsxs)("button",{type:"button",className:"button-secondary",disabled:x,onClick:()=>void ta(a.deviceId),children:[(0,e.jsx)($,{size:13}),(0,e.jsx)("span",{children:"\u79FB\u9664"})]})]})]}),o&&(0,e.jsxs)("div",{className:"remote-relay-grant-editor",children:[he(`remote-dev-${a.deviceId}`,a.workspaces),(0,e.jsxs)("div",{className:"remote-relay-grant-footer",children:[a.online&&(0,e.jsxs)("button",{type:"button",className:"button-secondary",disabled:x,onClick:()=>void aa(a.deviceId),children:[(0,e.jsx)(Q,{size:13}),(0,e.jsx)("span",{children:"\u65AD\u5F00"})]}),(0,e.jsx)("button",{type:"button",className:"button-primary",disabled:x,onClick:()=>void ea(a.deviceId),children:"\u4FDD\u5B58\u6743\u9650"})]})]})]},a.deviceId)})})]}),(0,e.jsxs)("div",{className:"remote-relay-advanced",children:[(0,e.jsxs)("button",{type:"button",className:"remote-relay-advanced-toggle","aria-expanded":Le,onClick:()=>Je(a=>!a),children:[Le?(0,e.jsx)(N,{size:14}):(0,e.jsx)(G,{size:14}),(0,e.jsx)("span",{children:"\u9AD8\u7EA7\u8BBE\u7F6E\u4E0E\u5B89\u5168\u8BB0\u5F55"})]}),Le&&(0,e.jsxs)("div",{className:"remote-relay-advanced-body",children:[P&&(0,e.jsxs)(e.Fragment,{children:[Fe(),(0,e.jsxs)("div",{className:"remote-relay-actions",style:{marginTop:0},children:[(0,e.jsx)("button",{type:"button",className:"button-secondary",disabled:x,onClick:()=>void oe(n),children:"\u4FDD\u5B58\u4E2D\u7EE7\u5730\u5740"}),De()]}),Re()]}),(0,e.jsxs)("div",{className:"remote-relay-field",children:[(0,e.jsx)("div",{className:"remote-relay-field-label",children:"\u9ED8\u8BA4\u6388\u6743\u8303\u56F4\u6A21\u677F\uFF08\u7528\u4E8E\u65B0\u8BBE\u5907\u914D\u5BF9\u7801\u9884\u9009\u4E0E\u6838\u51C6\uFF09"}),he("remote-default-grant")]}),t?.secretStorageStatus&&(0,e.jsxs)("div",{className:"remote-relay-meta",style:{marginTop:0},children:[(0,e.jsx)(k,{size:12}),(0,e.jsx)("span",{children:t.secretStorageStatus==="encrypted"?"\u957F\u671F\u51ED\u636E\u5DF2\u4F7F\u7528\u7CFB\u7EDF\u5B89\u5168\u5B58\u50A8\u52A0\u5BC6":t.secretStorageStatus==="locked"?Ae||"\u51ED\u636E\u89E3\u5BC6\u5931\u8D25\uFF0C\u5DF2\u4FDD\u7559\u539F\u6587\u4EF6":t.secretStorageStatus==="plaintext-test"?"\u5F53\u524D\u4E3A\u6D4B\u8BD5\u660E\u6587\u5B58\u50A8\u6A21\u5F0F":"\u5F53\u524D\u73AF\u5883\u7CFB\u7EDF\u5B89\u5168\u5B58\u50A8\u4E0D\u53EF\u7528"})]}),(t?.anomalyAlerts?.length||0)>0&&(0,e.jsxs)("div",{className:"remote-relay-error",style:{marginTop:0},role:"alert",children:["\u5F02\u5E38\u63D0\u9192\uFF1A",t.anomalyAlerts[0].deviceName," - ",t.anomalyAlerts[0].reason]}),(t?.recentActivities?.length||0)>0&&(0,e.jsxs)("div",{children:[(0,e.jsxs)("div",{style:{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:6},children:[(0,e.jsxs)("span",{className:"remote-relay-field-label",children:["\u8FDC\u7A0B\u5B89\u5168\u8BB0\u5F55\uFF08\u6700\u8FD1 ",t.recentActivities.length," \u6761\uFF0C\u65E0\u6B63\u6587/\u5BC6\u94A5\uFF09"]}),(0,e.jsx)("button",{type:"button",className:"button-secondary",style:{height:26,minHeight:26,padding:"0 10px",fontSize:11},onClick:()=>$e(a=>!a),children:ve?"\u6536\u8D77":"\u5C55\u5F00"})]}),ve&&(0,e.jsx)("div",{className:"remote-relay-audit-list",children:t.recentActivities.map(a=>(0,e.jsxs)("div",{className:"remote-relay-audit-item",children:["[",new Date(a.ts).toLocaleTimeString(),"] ",a.deviceName||a.deviceId.slice(0,8)," \xB7 ",a.action," \xB7 ",a.decision," (",a.reasonCode,")"]},a.eventId))})]})]})]})]})}var Ee=require("react/jsx-runtime"),wa={name:"dyworker-remote-relay-client",inject:["slots","pluginEvents","shellUi"],apply(l){function d(){return(0,Ee.jsx)(Ge,{pluginEvents:l.pluginEvents,shellUi:l.shellUi})}l.slots.inject("settings.channels.top",()=>l.slots.register({name:"settings.channels.top",id:"remote-relay",key:"remote-relay",order:10,label:()=>"App \u8FDC\u7A0B\u8FDE\u63A5"},d))}};
})(module, exports, require);
    // 容器（ClientPluginHost.load）不做 default 解包，这里替它解一次：
    // 插件源码写的是 `export default { name, inject, apply }`
    return module.exports && module.exports.default ? module.exports.default : module.exports;
  },
});
