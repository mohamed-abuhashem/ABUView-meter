export type DlmsErrorCode =
  | "BRIDGE_PROCESS_START_FAILURE"
  | "BRIDGE_STARTUP_FAILURE"
  | "BRIDGE_NOT_READY"
  | "COM_PORT_OPEN_FAILURE"
  | "COM_PORT_NOT_FOUND"
  | "COM_PORT_ACCESS_DENIED"
  | "COM_PORT_ALREADY_OPEN"
  | "SERIAL_TX_FAILURE"
  | "IEC_IDENTIFICATION_TIMEOUT"
  | "IEC_ACK_TX_FAILURE"
  | "IEC_HANDSHAKE_FAILURE"
  | "SERIAL_RECONFIGURATION_FAILURE"
  | "HDLC_SNRM_TIMEOUT"
  | "HDLC_UA_TIMEOUT"
  | "HDLC_NEGOTIATION_FAILURE"
  | "DLMS_AARQ_FAILURE"
  | "DLMS_AARE_FAILURE"
  | "METER_READING_FAILURE";

export const KNOWN_ERROR_CODES = new Set<DlmsErrorCode>([
  "BRIDGE_PROCESS_START_FAILURE",
  "BRIDGE_STARTUP_FAILURE",
  "BRIDGE_NOT_READY",
  "COM_PORT_OPEN_FAILURE",
  "COM_PORT_NOT_FOUND",
  "COM_PORT_ACCESS_DENIED",
  "COM_PORT_ALREADY_OPEN",
  "SERIAL_TX_FAILURE",
  "IEC_IDENTIFICATION_TIMEOUT",
  "IEC_ACK_TX_FAILURE",
  "IEC_HANDSHAKE_FAILURE",
  "SERIAL_RECONFIGURATION_FAILURE",
  "HDLC_SNRM_TIMEOUT",
  "HDLC_UA_TIMEOUT",
  "HDLC_NEGOTIATION_FAILURE",
  "DLMS_AARQ_FAILURE",
  "DLMS_AARE_FAILURE",
  "METER_READING_FAILURE",
]);

export const NON_FALLBACK_ERROR_CODES = new Set<DlmsErrorCode>([
  "BRIDGE_PROCESS_START_FAILURE",
  "BRIDGE_STARTUP_FAILURE",
  "BRIDGE_NOT_READY",
  "COM_PORT_OPEN_FAILURE",
  "COM_PORT_NOT_FOUND",
  "COM_PORT_ACCESS_DENIED",
  "COM_PORT_ALREADY_OPEN",
  "SERIAL_TX_FAILURE",
  "IEC_ACK_TX_FAILURE",
  "SERIAL_RECONFIGURATION_FAILURE",
]);

export function isBridgeOrPortErrorCode(code?: string | null): boolean {
  if (!code) return false;
  return NON_FALLBACK_ERROR_CODES.has(code as DlmsErrorCode);
}

export function shouldAllowOpticalFallback(code?: DlmsErrorCode | string | null): boolean {
  if (!code) return false;
  if (NON_FALLBACK_ERROR_CODES.has(code as DlmsErrorCode)) {
    return false;
  }
  return (
    code === "IEC_IDENTIFICATION_TIMEOUT" ||
    code === "IEC_HANDSHAKE_FAILURE" ||
    code === "HDLC_SNRM_TIMEOUT" ||
    code === "HDLC_UA_TIMEOUT" ||
    code === "HDLC_NEGOTIATION_FAILURE"
  );
}

export function classifyBridgeOrPortErrorMessage(
  message: string,
  explicitCode?: string | null
): DlmsErrorCode {
  if (explicitCode && KNOWN_ERROR_CODES.has(explicitCode as DlmsErrorCode)) {
    return explicitCode as DlmsErrorCode;
  }
  const msg = (message || "").toLowerCase();

  // 1. Protocol timeouts/framing from READ_HDLC must NEVER be classified as bridge startup failure
  if (
    msg.includes("waiting for hdlc start flag") ||
    msg.includes("no hdlc ua") ||
    msg.includes("hdlc_ua_timeout")
  ) {
    return "HDLC_UA_TIMEOUT";
  }
  if (
    msg.includes("hdlc header") ||
    msg.includes("hdlc frame length") ||
    msg.includes("hdlc payload") ||
    msg.includes("missing closing 0x7e") ||
    msg.includes("hdlc_negotiation_failure")
  ) {
    return "HDLC_NEGOTIATION_FAILURE";
  }

  // 2. Bridge readiness / active session errors
  if (
    msg.includes("not ready") ||
    msg.includes("report ready") ||
    msg.includes("before reporting ready") ||
    msg.includes("readiness") ||
    msg.includes("exited before ready") ||
    msg.includes("session is closed") ||
    msg.includes("session is not active") ||
    msg.includes("exited unexpectedly")
  ) {
    return "BRIDGE_NOT_READY";
  }

  // 3. COM port discovery / open / lock errors
  if (
    msg.includes("not found") ||
    msg.includes("does not exist") ||
    msg.includes("com_port_not_found")
  ) {
    return "COM_PORT_NOT_FOUND";
  }
  if (
    msg.includes("already open") ||
    msg.includes("com_port_already_open") ||
    msg.includes("port is already locked")
  ) {
    return "COM_PORT_ALREADY_OPEN";
  }
  if (
    msg.includes("access denied") ||
    msg.includes("access to the port") ||
    msg.includes("com_port_access_denied")
  ) {
    return "COM_PORT_ACCESS_DENIED";
  }
  if (
    msg.includes("port is not open") ||
    msg.includes("failed to enter open state") ||
    msg.includes("com_port_open_failure")
  ) {
    return "COM_PORT_OPEN_FAILURE";
  }

  // 4. Serial reconfiguration / TX errors
  if (
    msg.includes("reconfig") ||
    msg.includes("setcommstate") ||
    msg.includes("serial_reconfiguration_failure")
  ) {
    return "SERIAL_RECONFIGURATION_FAILURE";
  }
  if (
    msg.includes("iec_ack_tx_failure") ||
    (msg.includes("ack") && msg.includes("tx"))
  ) {
    return "IEC_ACK_TX_FAILURE";
  }
  if (
    msg.includes("serial write failed") ||
    msg.includes("tx buffer") ||
    msg.includes("writetimeout") ||
    msg.includes("serial_tx_failure") ||
    msg.includes("bytes accepted")
  ) {
    return "SERIAL_TX_FAILURE";
  }

  // 5. Process spawn / startup errors
  if (
    msg.includes("spawn") ||
    msg.includes("eperm") ||
    msg.includes("eacces") ||
    msg.includes("enoent") ||
    msg.includes("powershell") ||
    msg.includes("unsupported") ||
    msg.includes("script missing") ||
    msg.includes("working directory")
  ) {
    return "BRIDGE_PROCESS_START_FAILURE";
  }

  return "BRIDGE_NOT_READY";
}

export function classifyOpticalProtocolError(
  stage: string,
  message: string
): DlmsErrorCode {
  const msg = (message || "").toLowerCase();
  if (stage === "IEC_IDENTIFICATION") {
    if (msg.includes("ack") && (msg.includes("write") || msg.includes("tx"))) {
      return "IEC_ACK_TX_FAILURE";
    }
    if (msg.includes("no valid iec") || msg.includes("timeout") || msg.includes("timed out")) {
      return "IEC_IDENTIFICATION_TIMEOUT";
    }
    return "IEC_HANDSHAKE_FAILURE";
  }
  if (stage === "HDLC_NEGOTIATION") {
    if (
      msg.includes("waiting for hdlc start flag") ||
      msg.includes("no hdlc ua") ||
      msg.includes("timeout") ||
      msg.includes("timed out")
    ) {
      return "HDLC_UA_TIMEOUT";
    }
    return "HDLC_NEGOTIATION_FAILURE";
  }
  if (stage === "DLMS_ASSOCIATION") {
    if (msg.includes("aare") || msg.includes("rejected dlms association")) {
      return "DLMS_AARE_FAILURE";
    }
    return "DLMS_AARQ_FAILURE";
  }
  return "METER_READING_FAILURE";
}

export interface BridgeStartupDiagnostics {
  attemptId: string;
  timestamp: string;
  comPort: string;
  executablePath: string;
  executableExists: boolean;
  executableIsFile: boolean;
  scriptPath: string;
  scriptExists: boolean;
  scriptIsFile: boolean;
  workingDirectory: string;
  workingDirectoryValid: boolean;
  spawnArgs: string[];
  nodeExecPath: string;
  nodeVersion: string;
  appDir: string;
  platform: string;
  arch: string;
  osRelease: string;
  userContext: string;
  startupMethod: string;
  pid: number | null;
  ready: boolean;
  exitCode: number | null;
  signal: string | null;
  errorObject?: {
    message: string;
    code?: string;
    errno?: number | string;
    syscall?: string;
    path?: string;
    spawnargs?: string[];
    stack?: string;
  } | null;
}

export class DlmsConnectionError extends Error {
  public readonly code: DlmsErrorCode;
  public readonly stage: string;
  public readonly allowOpticalFallback: boolean;
  public readonly diagnostics?: BridgeStartupDiagnostics | Record<string, unknown> | null;

  constructor(options: {
    code: DlmsErrorCode;
    stage: string;
    message: string;
    allowOpticalFallback?: boolean;
    diagnostics?: BridgeStartupDiagnostics | Record<string, unknown> | null;
  }) {
    super(options.message);
    this.name = "DlmsConnectionError";
    this.code = options.code;
    this.stage = options.stage;
    this.allowOpticalFallback =
      options.allowOpticalFallback ?? shouldAllowOpticalFallback(options.code);
    this.diagnostics = options.diagnostics ?? null;
  }
}
