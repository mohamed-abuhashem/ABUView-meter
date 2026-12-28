import { parsePasswordBytes } from "./codec";
import {
  normalizeAuthMode,
  type CommInterfaceType,
  type CommMode,
  type ConfigAuthLevel,
  type ConnectionConfig,
  type DlmsStandard,
} from "./constants";

export type FailureStage =
  | "TCP Connection"
  | "DLMS Association"
  | "Authentication"
  | "Association View"
  | "Data Reading";

export interface MeterCommProfile {
  id: string;
  name: string;
  interfaceType: CommInterfaceType;
  standard: DlmsStandard;
  clientAddress: number;
  serverAddress: number; // Physical Server Address
  logicalServerAddress: number;
  authentication: ConfigAuthLevel;
  useLogicalName: boolean;
  isPreset?: boolean;
  updatedAt?: string;
}

export const MUMS_INITIAL_DEFAULT_PASSWORD = "00000000";

export const ABUVIEW_DEFAULT_COMM_PROFILE: MeterCommProfile = {
  id: "preset-abuview-default",
  name: "ABUView Default (LN / Client 16)",
  interfaceType: "WRAPPER",
  standard: "DLMS",
  clientAddress: 16,
  serverAddress: 0,
  logicalServerAddress: 1,
  authentication: "NONE",
  useLogicalName: true,
  isPreset: true,
};

export const MUMS_INITIAL_COMM_PROFILE: MeterCommProfile = {
  id: "preset-mums-initial",
  name: "MUMS Initial Profile (QUILL / LOW)",
  interfaceType: "WRAPPER",
  standard: "DLMS",
  clientAddress: 17,
  serverAddress: 1,
  logicalServerAddress: 1,
  authentication: "LOW",
  useLogicalName: false,
  isPreset: true,
};

export const BUILTIN_COMM_PROFILES: MeterCommProfile[] = [
  ABUVIEW_DEFAULT_COMM_PROFILE,
  MUMS_INITIAL_COMM_PROFILE,
];

export function normalizeInterfaceType(
  value: unknown,
  fallback: CommInterfaceType = "WRAPPER"
): CommInterfaceType {
  if (typeof value !== "string") return fallback;
  const upper = value.trim().toUpperCase();
  if (upper === "HDLC") return "HDLC";
  if (upper === "WRAPPER") return "WRAPPER";
  return fallback;
}

export function normalizeDlmsStandard(
  value: unknown,
  fallback: DlmsStandard = "DLMS"
): DlmsStandard {
  if (typeof value !== "string") return fallback;
  const upper = value.trim().toUpperCase();
  if (upper === "DLMS") return "DLMS";
  return fallback;
}

export function normalizeConfigAuthLevel(
  value: unknown,
  fallback: ConfigAuthLevel = "NONE"
): ConfigAuthLevel {
  if (typeof value !== "string") return fallback;
  const upper = value.trim().toUpperCase();
  if (upper === "NONE") return "NONE";
  if (upper === "LOW" || upper === "LLS" || upper.startsWith("LOW ") || upper.startsWith("LLS ")) {
    return "LOW";
  }
  if (upper === "HIGH" || upper === "HLS" || upper.startsWith("HIGH ") || upper.startsWith("HLS ")) {
    return "HIGH";
  }
  return fallback;
}

export function resolveEffectiveAuthLevel(cfg: ConnectionConfig): ConfigAuthLevel {
  if (cfg.auth_level) {
    return normalizeConfigAuthLevel(cfg.auth_level, "NONE");
  }
  return normalizeAuthMode(cfg.auth_mode, "NONE") === "LLS" ? "LOW" : "NONE";
}

export function resolveEffectiveUseLogicalName(cfg: ConnectionConfig): boolean {
  return cfg.use_logical_name !== false;
}

export function resolveEffectiveInterfaceType(cfg: ConnectionConfig): CommInterfaceType {
  if (cfg.conn_mode === "Optical Sonda") {
    return "HDLC";
  }
  return normalizeInterfaceType(cfg.interface_type, "WRAPPER");
}

export function sanitizeStoredProfile(raw: unknown): MeterCommProfile | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : "";
  const name = typeof obj.name === "string" && obj.name.trim() ? obj.name.trim() : "";
  if (!id || !name) return null;

  const clientAddress = Number(obj.clientAddress);
  const serverAddress = Number(obj.serverAddress);
  const logicalServerAddress = Number(obj.logicalServerAddress);

  return {
    id,
    name: name.slice(0, 80),
    interfaceType: normalizeInterfaceType(obj.interfaceType, "WRAPPER"),
    standard: normalizeDlmsStandard(obj.standard, "DLMS"),
    clientAddress: Number.isInteger(clientAddress) && clientAddress >= 0 ? clientAddress : 16,
    serverAddress: Number.isInteger(serverAddress) && serverAddress >= 0 ? serverAddress : 0,
    logicalServerAddress:
      Number.isInteger(logicalServerAddress) && logicalServerAddress >= 0
        ? logicalServerAddress
        : 1,
    authentication: normalizeConfigAuthLevel(obj.authentication, "NONE"),
    useLogicalName: typeof obj.useLogicalName === "boolean" ? obj.useLogicalName : true,
    isPreset: Boolean(obj.isPreset),
    updatedAt: typeof obj.updatedAt === "string" ? obj.updatedAt : undefined,
  };
}

export function sanitizeStoredProfileList(raw: unknown): MeterCommProfile[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: MeterCommProfile[] = [];
  for (const item of raw) {
    const clean = sanitizeStoredProfile(item);
    if (!clean || clean.isPreset || seen.has(clean.id)) continue;
    seen.add(clean.id);
    out.push(clean);
  }
  return out.slice(0, 100);
}

export function extractProfileFromConnectionConfig(
  cfg: ConnectionConfig,
  name = "Current Configuration",
  id = "current"
): MeterCommProfile {
  return {
    id,
    name,
    interfaceType: normalizeInterfaceType(cfg.interface_type, "WRAPPER"),
    standard: normalizeDlmsStandard(cfg.standard, "DLMS"),
    clientAddress: Number.isFinite(Number(cfg.client_address)) ? Number(cfg.client_address) : 16,
    serverAddress: Number.isFinite(Number(cfg.server_physical_address))
      ? Number(cfg.server_physical_address)
      : 0,
    logicalServerAddress: Number.isFinite(Number(cfg.server_address))
      ? Number(cfg.server_address)
      : 1,
    authentication: resolveEffectiveAuthLevel(cfg),
    useLogicalName: resolveEffectiveUseLogicalName(cfg),
  };
}

export function applyProfileToConnectionConfig(
  current: ConnectionConfig,
  profile: MeterCommProfile
): ConnectionConfig {
  const authLevel = normalizeConfigAuthLevel(profile.authentication, "NONE");
  return {
    ...current,
    interface_type: normalizeInterfaceType(profile.interfaceType, "WRAPPER"),
    standard: normalizeDlmsStandard(profile.standard, "DLMS"),
    client_address: profile.clientAddress,
    server_physical_address: profile.serverAddress,
    server_address: profile.logicalServerAddress,
    auth_level: authLevel,
    auth_mode: authLevel === "LOW" ? "LLS" : "NONE",
    use_logical_name: profile.useLogicalName,
    active_comm_profile_id: profile.id,
  };
}

export type ProfileValidationResult =
  | { ok: true }
  | { ok: false; stage: FailureStage; error: string };

export function validateConnectionProfile(
  cfg: ConnectionConfig,
  password: string
): ProfileValidationResult {
  const std = (cfg.standard ?? "DLMS").toString().trim().toUpperCase();
  if (std !== "DLMS") {
    return {
      ok: false,
      stage: "DLMS Association",
      error: `Unsupported protocol standard "${cfg.standard}". Expected DLMS.`,
    };
  }

  const iface = (cfg.interface_type ?? "WRAPPER").toString().trim().toUpperCase();
  if (iface !== "WRAPPER" && iface !== "HDLC") {
    return {
      ok: false,
      stage: "TCP Connection",
      error: `Unsupported Interface Type "${cfg.interface_type}". Expected WRAPPER or HDLC.`,
    };
  }

  const clientAddr = Number(cfg.client_address);
  if (!Number.isInteger(clientAddr) || clientAddr < 0 || clientAddr > 65535) {
    return {
      ok: false,
      stage: "DLMS Association",
      error: "Client Address must be an integer between 0 and 65535.",
    };
  }

  const physAddr = Number(cfg.server_physical_address);
  if (!Number.isInteger(physAddr) || physAddr < 0 || physAddr > 16383) {
    return {
      ok: false,
      stage: "DLMS Association",
      error: "Server Address (Physical) must be an integer between 0 and 16383.",
    };
  }

  const logicalAddr = Number(cfg.server_address);
  if (!Number.isInteger(logicalAddr) || logicalAddr < 0 || logicalAddr > 65535) {
    return {
      ok: false,
      stage: "DLMS Association",
      error: "Logical Server Address must be an integer between 0 and 65535.",
    };
  }

  const effectiveIface = resolveEffectiveInterfaceType(cfg);
  if (effectiveIface === "HDLC") {
    if (clientAddr > 16383) {
      return {
        ok: false,
        stage: "DLMS Association",
        error: "HDLC Client Address must be between 0 and 16383.",
      };
    }
    if (logicalAddr > 16383) {
      return {
        ok: false,
        stage: "DLMS Association",
        error: "HDLC Logical Server Address must be between 0 and 16383.",
      };
    }
  }

  const authLevel = resolveEffectiveAuthLevel(cfg);
  if (authLevel === "HIGH") {
    return {
      ok: false,
      stage: "Authentication",
      error:
        "Authentication mode HIGH (HLS) requires challenge-response security keys and is not supported yet. Select LOW (LLS) or NONE.",
    };
  }

  if (authLevel === "LOW") {
    try {
      parsePasswordBytes(password);
    } catch (err) {
      return {
        ok: false,
        stage: "Authentication",
        error: (err as Error).message,
      };
    }
  }

  if (cfg.conn_mode === "TCP/IP") {
    if (!cfg.ip || !cfg.ip.trim()) {
      return {
        ok: false,
        stage: "TCP Connection",
        error: "Enter a Meter IP Address / Host before connecting.",
      };
    }
    const port = Number(cfg.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return {
        ok: false,
        stage: "TCP Connection",
        error: "TCP Port must be an integer between 1 and 65535.",
      };
    }
  }

  return { ok: true };
}

export function formatEffectiveCommParams(cfg: ConnectionConfig): string {
  const iface = resolveEffectiveInterfaceType(cfg);
  const std = normalizeDlmsStandard(cfg.standard, "DLMS");
  const auth = resolveEffectiveAuthLevel(cfg);
  const referencing = resolveEffectiveUseLogicalName(cfg)
    ? "Logical Name (LN)"
    : "Short Name (SN)";
  const endpoint =
    cfg.conn_mode === "Optical Sonda"
      ? cfg.com_port || "Web Serial"
      : `${cfg.ip || "N/A"}:${cfg.port}`;

  return (
    `Effective comm config: mode=${cfg.conn_mode}, endpoint=${endpoint}, ` +
    `interface=${iface}, standard=${std}, client=${cfg.client_address}, ` +
    `serverPhysical=${cfg.server_physical_address}, logicalServer=${cfg.server_address}, ` +
    `auth=${auth}, referencing=${referencing}`
  );
}

export function classifyDlmsFailureStage(
  errMessage: string,
  defaultStage: FailureStage = "DLMS Association"
): FailureStage {
  const msg = (errMessage || "").toLowerCase();

  // Explicit bracketed stage overrides
  if (msg.includes("[stage: tcp connection]")) return "TCP Connection";
  if (msg.includes("[stage: authentication]")) return "Authentication";
  if (msg.includes("[stage: association view]")) return "Association View";
  if (msg.includes("[stage: data reading]")) return "Data Reading";
  if (msg.includes("[stage: dlms association]")) return "DLMS Association";

  if (
    msg.includes("authentication") ||
    msg.includes("diagnostic=11") ||
    msg.includes("diagnostic=12") ||
    msg.includes("diagnostic=13") ||
    msg.includes("diagnostic=14") ||
    msg.includes("high (hls)") ||
    msg.includes("hex lls password")
  ) {
    return "Authentication";
  }

  if (
    msg.includes("association view") ||
    msg.includes("0.0.40.0.0.255") ||
    msg.includes("0xfa08") ||
    msg.includes("cosem objects")
  ) {
    return "Association View";
  }

  if (
    msg.includes("tcp") ||
    msg.includes("econnrefused") ||
    msg.includes("etimedout") ||
    msg.includes("enotfound") ||
    msg.includes("ehostunreach") ||
    msg.includes("meter closed the tcp connection") ||
    msg.includes("socket") ||
    msg.includes("timed out waiting for dlms")
  ) {
    return "TCP Connection";
  }

  if (
    msg.includes("dlms returned error code") ||
    msg.includes("get-response") ||
    msg.includes("readresponse") ||
    msg.includes("profile generic read failed") ||
    msg.includes("serial read failed") ||
    msg.includes("balance read failed")
  ) {
    return "Data Reading";
  }

  if (
    msg.includes("aare") ||
    msg.includes("aarq") ||
    msg.includes("association") ||
    msg.includes("hdlc") ||
    msg.includes("iec")
  ) {
    return "DLMS Association";
  }

  return defaultStage;
}

export function formatStagedErrorMessage(stage: FailureStage, detail: string): string {
  const clean = (detail || "").trim();
  if (/^\[Stage:\s*[^\]]+\]/i.test(clean)) {
    return clean;
  }
  return `[Stage: ${stage}] ${clean}`;
}
