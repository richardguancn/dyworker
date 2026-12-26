export interface RemoteRelayAuthStatus {
  available: boolean;
  loggedIn: boolean;
  userSub: string;
  userName: string;
}

export interface RemoteRelayDeviceActions {
  viewSessions: boolean;
  sendMessages: boolean;
  createSessions: boolean;
  uploadAttachments: boolean;
  cancelTasks: boolean;
  browseFiles: boolean;
  previewFiles: boolean;
  approveTasks: boolean;
  downloadOriginal: boolean;
  exportOrShare: boolean;
  copyContent: boolean;
}

export interface RemoteRelayGrantInput {
  workspaces: string[];
  actions?: Partial<RemoteRelayDeviceActions>;
  maxClassification?: "public" | "internal" | "restricted" | "secret";
  deviceTrust?: "personal-phone" | "managed-device";
  expiresAt?: string;
  ttlHours?: number;
}

export interface RemoteRelayAuditEntry {
  ts: string;
  eventId: string;
  actorSub: string;
  deviceId: string;
  deviceName: string;
  hostId: string;
  workspaceHash: string;
  resourceId: string;
  action: string;
  count: number;
  policyRule: string;
  decision: "allow" | "deny" | "block" | "warn" | "reauth" | "revoke" | "info";
  reasonCode: string;
}

export interface RemoteRelayDevice {
  deviceId: string;
  deviceName: string;
  deviceFingerprint?: string;
  pairedAt: string;
  lastSeenAt?: string;
  online: boolean;
  status?: "pending" | "approved" | "legacy-needs-scope" | "revoked" | "expired";
  workspaces?: string[];
  actions?: RemoteRelayDeviceActions;
  maxClassification?: "public" | "internal" | "restricted" | "secret";
  deviceTrust?: "personal-phone" | "managed-device";
  expiresAt?: string;
  needsScopeUpgrade?: boolean;
  reauthRequired?: boolean;
}

export interface RemoteRelayPendingRequest {
  reqId: string;
  mode: "pair" | "account";
  deviceId: string;
  deviceName: string;
  deviceFingerprint: string;
  userSub: string;
  reason: string;
  requestedAt: string;
}

export interface RemoteRelayPublicState {
  enabled: boolean;
  relayUrl: string;
  effectiveRelayUrl: string;
  relayUrlSource?: "custom" | "auth" | "telemetry" | "default" | "none";
  hostId: string;
  hostFingerprint?: string;
  hostName: string;
  connected: boolean;
  connecting: boolean;
  lastError: string;
  managementMode?: "personal" | "managed" | "managed-error";
  orgName?: string;
  policyVersion?: string;
  policyError?: string;
  secretStorageLocked?: boolean;
  secretStorageStatus?: "encrypted" | "plaintext-test" | "locked" | "unavailable";
  auth?: RemoteRelayAuthStatus;
  pairCode: {
    code: string;
    expiresAt: number;
    qrPayload: string;
    qrRelayUrl?: string;
    qrDataUrl?: string;
    preapprovedWorkspaces?: string[];
  } | null;
  pendingRequests?: RemoteRelayPendingRequest[];
  devices: RemoteRelayDevice[];
  recentActivities?: RemoteRelayAuditEntry[];
  anomalyAlerts?: Array<{ ts: string; deviceId: string; deviceName: string; reason: string; counts: unknown }>;
}

export interface SettingsSectionSummary {
  id: string;
  label: string;
  icon: string;
  group: string;
  pluginId: string;
}

export interface PluginEventsBridge {
  on?: (topic: string, listener: (payload: unknown) => void) => () => void;
}

export interface ShellUiBridge {
  notify?: (message: string) => void;
  openSettings?: (tabId: string) => void;
  listSettingsSections?: () => SettingsSectionSummary[];
}
