export const REMOTE_RELAY_CSS = `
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
`;
