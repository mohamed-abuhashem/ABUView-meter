import {
  buildAarqApdu,
  buildGetRequestNext,
  buildGetRequestNormal,
  buildGetRequestWithEntrySelection,
  buildGetRequestWithRangeSelection,
  buildHdlcDisc,
  buildHdlcIFrame,
  buildHdlcRr,
  buildHdlcSnrm,
  buildReadRequestNextBlock,
  buildReadRequestNormal,
  buildWrapperFrame,
  decodeAxdrValue,
  describeDlmsValue,
  formatHex,
  formatMeterValue,
  formatSanitizedDlmsHex,
  hexToBytes,
  parseAareApdu,
  parseAssociationSnView,
  parseAssociationView,
  parseGetResponse,
  parseHdlcFrame,
  parsePasswordBytes,
  parseReadResponse,
  parseWrapperFrame,
  sanitizeLogMessage,
  type DecodedDlmsValue,
} from "./codec";
import {
  DLMS_UNIT_LABELS,
  IEC_BAUD_MAP,
  identifyMeterProfileFromBanner,
  parseStrictAuthMode,
  type CommEvent,
  type ConnectionConfig,
  type CosemObjectEntry,
  type EventLevel,
  type OpticalConnectionMode,
  type ProfileKey,
  type ProfileReadMode,
} from "./constants";
import {
  classifyDlmsFailureStage,
  formatEffectiveCommParams,
  formatStagedErrorMessage,
  resolveEffectiveInterfaceType,
  resolveEffectiveUseLogicalName,
  validateConnectionProfile,
} from "./commProfile";
import {
  DlmsConnectionError,
  classifyBridgeOrPortErrorMessage,
  classifyOpticalProtocolError,
} from "./errors";

// Minimal Web Serial API type declarations for browser Optical Sonda support
interface SerialPortLike {
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
  open(options: {
    baudRate: number;
    dataBits?: 7 | 8;
    stopBits?: 1 | 2;
    parity?: "none" | "even" | "odd";
    flowControl?: "none" | "hardware";
  }): Promise<void>;
  setSignals?(signals: {
    dataTerminalReady?: boolean;
    requestToSend?: boolean;
  }): Promise<void>;
  close(): Promise<void>;
  getInfo?(): { usbVendorId?: number; usbProductId?: number };
}

interface NavigatorWithSerial extends Navigator {
  serial?: {
    requestPort(): Promise<SerialPortLike>;
    getPorts(): Promise<SerialPortLike[]>;
  };
}

export class CommEventRecorder {
  private events: CommEvent[] = [];
  private listeners = new Set<() => void>();
  private counter = 0;

  record(stage: string, message: string, level: EventLevel = "INFO"): CommEvent {
    const now = new Date();
    const ts = `${now.toTimeString().slice(0, 8)}.${String(now.getMilliseconds()).padStart(3, "0")}`;
    const safeMessage = sanitizeLogMessage(message, stage);
    const entry: CommEvent = {
      id: `${Date.now()}-${++this.counter}`,
      timestamp: ts,
      stage,
      level,
      message: safeMessage,
    };
    this.events.push(entry);
    if (this.events.length > 500) {
      this.events.splice(0, this.events.length - 500);
    }
    this.listeners.forEach((cb) => cb());
    return entry;
  }

  recent(limit = 40): CommEvent[] {
    if (limit <= 0) return [...this.events];
    return this.events.slice(-limit);
  }

  clear(): void {
    this.events = [];
    this.listeners.forEach((cb) => cb());
  }

  subscribe(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
}

export const COMM_EVENTS = new CommEventRecorder();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function isWebSerialSupported(): boolean {
  return typeof navigator !== "undefined" && Boolean((navigator as NavigatorWithSerial).serial);
}

export interface LocalSerialPortInfo {
  device: string;
  description: string;
  manufacturer: string;
  hwid: string;
}

export async function fetchLocalSerialPorts(): Promise<{
  localBridgeSupported: boolean;
  ports: LocalSerialPortInfo[];
  warning?: string;
}> {
  try {
    const resp = await fetch("/api/serial/ports");
    const body = await resp.json();
    if (!resp.ok || !body.ok) {
      return { localBridgeSupported: false, ports: [], warning: body.error };
    }
    return {
      localBridgeSupported: Boolean(body.localBridgeSupported),
      ports: Array.isArray(body.ports) ? body.ports : [],
      warning: body.warning,
    };
  } catch {
    return { localBridgeSupported: false, ports: [] };
  }
}

export interface BridgeSelfTestResponse {
  ok: boolean;
  platformSupported: boolean;
  platform: string;
  arch: string;
  targetPort: string;
  stages: {
    processStartup: { ok: boolean; detail: string; pid?: number | null; method?: string };
    readiness: { ok: boolean; detail: string };
    portDiscovery: { ok: boolean; detail: string; ports: LocalSerialPortInfo[] };
    portAccess: { ok: boolean; skipped?: boolean; detail: string; errorCode?: string };
    cleanShutdown: { ok: boolean; detail: string; remainingSessions: number };
  };
  diagnostics: Record<string, unknown> | null;
}

export async function runLocalBridgeSelfTest(
  portName = "COM6",
  testOpenPort = true
): Promise<{ ok: boolean; summaryText: string; report: BridgeSelfTestResponse }> {
  COMM_EVENTS.record(
    "BRIDGE_TEST",
    `Running independent Local COM Bridge self-test (target=${portName}, testOpenPort=${testOpenPort})...`,
    "INFO"
  );
  const resp = await fetch("/api/serial/self-test", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ portName, testOpenPort }),
  });
  const report = (await resp.json()) as BridgeSelfTestResponse & { error?: string };
  if (!resp.ok && !report.stages) {
    throw new Error(report.error || "Local COM Bridge self-test failed.");
  }

  const lines: string[] = [
    `Local COM Bridge Independent Self-Test (${report.platform}/${report.arch})`,
    `Target Port      : ${report.targetPort}`,
    `1. Startup       : ${report.stages.processStartup.ok ? "PASS" : "FAIL"} — ${report.stages.processStartup.detail}`,
    `2. Readiness     : ${report.stages.readiness.ok ? "PASS" : "FAIL"} — ${report.stages.readiness.detail}`,
    `3. Port Discovery: ${report.stages.portDiscovery.ok ? "PASS" : "FAIL"} — ${report.stages.portDiscovery.detail}`,
    `4. Port Access   : ${
      report.stages.portAccess.skipped
        ? "SKIPPED"
        : report.stages.portAccess.ok
        ? "PASS"
        : "FAIL"
    } — ${report.stages.portAccess.detail}`,
    `5. Clean Shutdown: ${report.stages.cleanShutdown.ok ? "PASS" : "FAIL"} — ${report.stages.cleanShutdown.detail}`,
  ];

  if (report.diagnostics) {
    lines.push("", "Startup Diagnostics:");
    lines.push(JSON.stringify(report.diagnostics, null, 2));
  }

  COMM_EVENTS.record(
    "BRIDGE_TEST",
    `Self-test finished: ok=${report.ok}, platformSupported=${report.platformSupported}`,
    report.ok ? "INFO" : report.platformSupported ? "ERROR" : "WARNING"
  );

  return {
    ok: Boolean(report.ok),
    summaryText: lines.join("\n"),
    report,
  };
}

function extractValidIecBanner(rawLine: Uint8Array, mask7Bit = false): Uint8Array | null {
  if (rawLine.length === 0) return null;
  const normalized = mask7Bit ? rawLine.map((b) => b & 0x7f) : rawLine;
  const rawText = new TextDecoder().decode(normalized);
  // Strip any leading half-duplex echo of our "/?!" wakeup (with or without \r/\n or glitch bytes)
  let searchOffset = 0;
  while (searchOffset < normalized.length) {
    const slashIdx = normalized.indexOf(0x2f, searchOffset);
    if (slashIdx < 0) return null;
    const tail = normalized.slice(slashIdx);
    const tailText = new TextDecoder().decode(tail).replace(/[\r\n\0]+/g, "").trim();
    if (tailText === "/?!" || tailText.startsWith("/?!")) {
      // Skip past "/?!" echo and keep scanning for the meter's real "/..." identification
      searchOffset = slashIdx + 3;
      continue;
    }
    // Valid IEC 62056-21 banner starts with '/' followed by >= 4 printable chars (e.g. /HLY5\2EX518)
    const firstLine = new TextDecoder().decode(tail).split(/[\r\n]/)[0].trim();
    if (firstLine.startsWith("/") && firstLine.length >= 5) {
      return tail;
    }
    searchOffset = slashIdx + 1;
  }
  void rawText;
  return null;
}

export interface SerialPortHardwareState {
  portName?: string;
  baudRate?: number;
  dataBits?: number;
  parity?: string;
  stopBits?: string;
  handshake?: string;
  dtrEnable?: boolean;
  rtsEnable?: boolean;
  ctsHolding?: boolean;
  dsrHolding?: boolean;
  cdHolding?: boolean;
  isOpen?: boolean;
  bytesToRead?: number;
  bytesToWrite?: number;
}

export interface HdlcRxTelemetry {
  rawRxHex: string;
  preambleHex: string;
  bytesReceived: number;
  rxStartedAt: string | null;
  firstByteAt: string | null;
  rxCompletedAt: string | null;
  elapsedMs: number;
  rxBufferBytesAtStart: number;
  activePortSettings: SerialPortHardwareState | null;
}

export interface OpticalSevenStageReport {
  stage1_iecId: { ok: boolean; detail: string; banner?: string; txHex?: string };
  stage2_iecAck: {
    ok: boolean;
    detail: string;
    ackHex?: string;
    ackVariant?: string;
    wireTimeMs?: number;
  };
  stage3_serialConfig: {
    ok: boolean;
    detail: string;
    portState?: SerialPortHardwareState | null;
  };
  stage4_postAckSettling: {
    ok: boolean;
    detail: string;
    turnaroundMs?: number;
    settleMs?: number;
  };
  stage5_snrmTx: {
    ok: boolean;
    detail: string;
    snrmHex?: string;
    variantLabel?: string;
  };
  stage6_hdlcRxMonitor: {
    ok: boolean;
    detail: string;
    rxTelemetry?: HdlcRxTelemetry | null;
  };
  stage7_uaValidation: { ok: boolean; detail: string; uaHex?: string };
}

export interface IecAckVariant {
  id: "mode_e_binary_v2" | "mode_e_normal_v0" | "legacy_5byte";
  label: string;
  protocolControlChar: string;
  bytes: Uint8Array;
  hexSpaced: string;
}

/**
 * IEC 62056-21 Clause 6.3.2 / 6.5 Mode E Acknowledgement / Option Select frame:
 * <ACK> V Z Y <CR> <LF>
 *   ACK = 0x06
 *   V   = Protocol control character ('2' = binary/HDLC Mode E per Gurux & IEC, '0' = normal option select)
 *   Z   = Baud rate identification character (e.g. '5' = 9600 baud)
 *   Y   = Mode control character ('2' = HDLC programming/DLMS Mode E)
 */
export function buildIecModeEAckVariants(baudChar: string): IecAckVariant[] {
  const z = (baudChar || "5").slice(0, 1);
  const enc = new TextEncoder();
  const v2 = enc.encode(`\x062${z}2\r\n`);
  const v0 = enc.encode(`\x060${z}2\r\n`);
  const legacy5 = enc.encode(`\x06${z}2\r\n`);
  return [
    {
      id: "mode_e_binary_v2",
      label: `IEC Mode E ACK (V='2' binary HDLC, Z='${z}', Y='2')`,
      protocolControlChar: "2",
      bytes: v2,
      hexSpaced: formatHex(v2),
    },
    {
      id: "mode_e_normal_v0",
      label: `IEC Mode E ACK (V='0' normal option select, Z='${z}', Y='2')`,
      protocolControlChar: "0",
      bytes: v0,
      hexSpaced: formatHex(v0),
    },
    {
      id: "legacy_5byte",
      label: `IEC Mode E ACK (legacy 5-byte quirk, Z='${z}', Y='2')`,
      protocolControlChar: "(none)",
      bytes: legacy5,
      hexSpaced: formatHex(legacy5),
    },
  ];
}

interface ReconfigResult {
  drainedHex: string;
  appliedSummary: string;
  portState?: SerialPortHardwareState | null;
}

interface SerialWriteConfirm {
  wireTimeMs: number;
  elapsedMs: number;
  txFlushedAt: string;
  bytesRequested: number;
  bytesAccepted: number;
  baudRate?: number;
  dataBits?: number;
  parity?: string;
  dtrEnable?: boolean;
  rtsEnable?: boolean;
  bytesToReadAfter?: number;
}

interface OpticalSerialTransport {
  readonly label: string;
  readonly supportsInPlaceReconfig: boolean;
  open(baudRate: number, dataBits: 7 | 8, parity: "none" | "even" | "odd"): Promise<void>;
  reconfigure(
    baudRate: number,
    dataBits: 7 | 8,
    parity: "none" | "even" | "odd",
    postSwitchSettleMs: number
  ): Promise<ReconfigResult>;
  getPortState?(): Promise<SerialPortHardwareState | null>;
  drain(stage: string): Promise<void>;
  write(data: Uint8Array, waitWireDrain?: boolean, txLabel?: string): Promise<SerialWriteConfirm>;
  readLine(timeoutMs: number): Promise<Uint8Array>;
  readHdlcFrame(timeoutMs: number, overtimeMs: number, stage: string): Promise<Uint8Array>;
  getLastRxTelemetry?(): HdlcRxTelemetry | null;
  close(): Promise<void>;
}

export class DlmsSessionClient {
  private tcpSessionId: string | null = null;
  private activeTcpFraming: "WRAPPER" | "HDLC" = "WRAPPER";
  private activeSerialTransport: OpticalSerialTransport | null = null;
  private sss = 0;
  private rrr = 0;
  private activeServerAddr = 1;
  private activeServerPhysical = 0;
  private activeServerBytes: 1 | 2 | 4 | undefined = undefined;
  private shortNameMap = new Map<string, number>();
  public connected = false;
  public meterIdBanner = "";
  public detectedProfileKey: Exclude<ProfileKey, "AUTO"> = "QUILL";
  public lastOpticalModeUsed: Exclude<OpticalConnectionMode, "Automatic"> | "" = "";

  getLearnedOpticalMode(cfg?: ConnectionConfig): Exclude<OpticalConnectionMode, "Automatic"> {
    if (
      cfg?.last_successful_optical_mode === "IEC Mode E (300 -> 9600)" ||
      cfg?.last_successful_optical_mode === "Direct DLMS/HDLC (9600)"
    ) {
      return cfg.last_successful_optical_mode;
    }
    try {
      const saved =
        typeof localStorage !== "undefined"
          ? localStorage.getItem("abuview_learned_optical_mode")
          : null;
      if (saved === "IEC Mode E (300 -> 9600)" || saved === "Direct DLMS/HDLC (9600)") {
        return saved;
      }
    } catch {
      // ignore
    }
    return "IEC Mode E (300 -> 9600)";
  }

  recordVerifiedOpticalMode(mode: Exclude<OpticalConnectionMode, "Automatic">): void {
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem("abuview_learned_optical_mode", mode);
      }
    } catch {
      // ignore
    }
  }

  endpointLabel(cfg: ConnectionConfig): string {
    if (cfg.conn_mode === "Optical Sonda") {
      return `Optical Sonda (${cfg.com_port || "Web Serial"})`;
    }
    return cfg.ip ? `${cfg.ip}:${cfg.port}` : "Not configured";
  }

  // --------------------------------------------------------
  // OPTICAL ADAPTER 1: LOCAL WINDOWS COM BRIDGE (IN-PLACE BAUD SWITCH)
  // --------------------------------------------------------

  private createLocalBridgeTransport(portName: string): OpticalSerialTransport {
    let sessionId: string | null = null;
    let lastRxTelemetry: HdlcRxTelemetry | null = null;

    const closeRemote = async () => {
      if (!sessionId) return;
      const sid = sessionId;
      sessionId = null;
      try {
        await fetch("/api/serial/close", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId: sid }),
        });
      } catch {
        // ignore
      }
    };

    const throwBridgeError = (
      stage: string,
      fallbackMsg: string,
      body?: { error?: string; errorCode?: string; diagnostics?: Record<string, unknown> | null }
    ): never => {
      const msg = body?.error || fallbackMsg;
      const code = classifyBridgeOrPortErrorMessage(msg, body?.errorCode);
      throw new DlmsConnectionError({
        code,
        stage,
        message: msg,
        allowOpticalFallback: false,
        diagnostics: body?.diagnostics ?? null,
      });
    };

    const toRxTelemetry = (body: Record<string, unknown>): HdlcRxTelemetry => ({
      rawRxHex: String(body.rawRxHex || ""),
      preambleHex: String(body.preambleHex || ""),
      bytesReceived: Number(body.bytesReceived ?? 0),
      rxStartedAt: body.rxStartedAt ? String(body.rxStartedAt) : null,
      firstByteAt: body.firstByteAt ? String(body.firstByteAt) : null,
      rxCompletedAt: body.rxCompletedAt ? String(body.rxCompletedAt) : null,
      elapsedMs: Number(body.elapsedMs ?? 0),
      rxBufferBytesAtStart: Number(body.rxBufferBytesAtStart ?? 0),
      activePortSettings: (body.activePortSettings as SerialPortHardwareState | null) ?? null,
    });

    return {
      label: `Local COM Bridge (${portName})`,
      supportsInPlaceReconfig: true,
      getLastRxTelemetry() {
        return lastRxTelemetry;
      },
      async open(baudRate, dataBits, parity) {
        await closeRemote();
        lastRxTelemetry = null;
        let resp: Response;
        let body: {
          ok?: boolean;
          sessionId?: string;
          pid?: number;
          startupMethod?: string;
          portConfig?: SerialPortHardwareState & { portState?: SerialPortHardwareState };
          error?: string;
          errorCode?: string;
          diagnostics?: Record<string, unknown> | null;
        };
        try {
          resp = await fetch("/api/serial/open", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ portName, baudRate, dataBits, parity }),
          });
          body = await resp.json();
        } catch (netErr) {
          throw new DlmsConnectionError({
            code: "BRIDGE_PROCESS_START_FAILURE",
            stage: "BRIDGE_STARTUP",
            message: `Failed calling Local COM Bridge (/api/serial/open): ${(netErr as Error).message}`,
            allowOpticalFallback: false,
          });
        }
        if (!resp.ok || !body.ok || !body.sessionId) {
          throwBridgeError("BRIDGE_STARTUP", `Failed to open ${portName}`, body);
        }
        sessionId = body.sessionId!;
        const pc = body.portConfig?.portState ?? body.portConfig;
        const hwInfo = pc
          ? `${pc.baudRate ?? baudRate} ${pc.dataBits ?? dataBits}${pc.parity ?? parity} Stop=${pc.stopBits ?? "One"} Handshake=${pc.handshake ?? "None"} DTR=${pc.dtrEnable ?? true} RTS=${pc.rtsEnable ?? true} CTS=${pc.ctsHolding ?? false} DSR=${pc.dsrHolding ?? false} isOpen=${pc.isOpen ?? true}`
          : `${baudRate} ${dataBits}${parity[0].toUpperCase()}1`;
        COMM_EVENTS.record(
          "BRIDGE",
          `Local COM Bridge ready on ${portName} (PID=${body.pid ?? "N/A"}, method=${body.startupMethod ?? "ps"}, ${hwInfo})`,
          "INFO"
        );
      },
      async reconfigure(baudRate, dataBits, parity, postSwitchSettleMs) {
        if (!sessionId) {
          throw new DlmsConnectionError({
            code: "BRIDGE_NOT_READY",
            stage: "SERIAL_CFG",
            message: "Local COM session is not open.",
            allowOpticalFallback: false,
          });
        }
        const resp = await fetch("/api/serial/config", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sessionId,
            baudRate,
            dataBits,
            parity,
            drainBefore: true,
            drainAfter: false,
          }),
        });
        const body = await resp.json();
        if (!resp.ok || !body.ok) {
          throwBridgeError("SERIAL_CFG", `Failed to switch ${portName} to ${baudRate}`, {
            ...body,
            errorCode: body.errorCode || "SERIAL_RECONFIGURATION_FAILURE",
          });
        }
        if (postSwitchSettleMs > 0) {
          await sleep(postSwitchSettleMs);
        }
        const ps: SerialPortHardwareState = (body.portState as SerialPortHardwareState) ?? {
          portName,
          baudRate: body.appliedBaudRate ?? baudRate,
          dataBits: body.appliedDataBits ?? dataBits,
          parity: body.appliedParity ?? parity,
          stopBits: body.appliedStopBits ?? "One",
          handshake: body.handshake ?? "None",
          dtrEnable: body.dtrEnable ?? true,
          rtsEnable: body.rtsEnable ?? true,
          isOpen: body.isOpen ?? true,
        };
        const appliedSummary = `in-place, baud=${ps.baudRate ?? baudRate}, dataBits=${ps.dataBits ?? dataBits}, parity=${ps.parity ?? parity}, stopBits=${ps.stopBits ?? "One"}, handshake=${ps.handshake ?? "None"}, DTR=${ps.dtrEnable ?? true}, RTS=${ps.rtsEnable ?? true}, isOpen=${ps.isOpen ?? true}, settle=${postSwitchSettleMs}ms`;
        return {
          drainedHex: String(body.drainedHex || ""),
          appliedSummary,
          portState: ps,
        };
      },
      async getPortState() {
        if (!sessionId) return null;
        try {
          const resp = await fetch("/api/serial/state", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ sessionId }),
          });
          if (!resp.ok) return null;
          const body = await resp.json();
          if (body.ok && body.portState) {
            return body.portState as SerialPortHardwareState;
          }
          return null;
        } catch {
          return null;
        }
      },
      async drain(stage) {
        if (!sessionId) return;
        const resp = await fetch("/api/serial/drain", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId }),
        });
        const body = await resp.json();
        if (body.ok && body.drainedHex) {
          COMM_EVENTS.record(
            stage,
            `Drained ${body.drainedHex.length / 2} stale byte(s): ${body.drainedHex}`,
            "WARNING"
          );
        }
      },
      async write(data, waitWireDrain = true, txLabel = "Serial TX") {
        const reqIso = new Date().toISOString();
        const hexSpaced = formatHex(data);
        const safeHexSpaced = formatSanitizedDlmsHex(data, {
          spaced: true,
          stageHint: txLabel,
          messageHint: txLabel,
        });
        COMM_EVENTS.record(
          "TX_REQUESTED",
          `[${txLabel}] ${data.length}B @ ${reqIso}: ${safeHexSpaced}`,
          "INFO"
        );
        if (!sessionId) {
          const msg = "Local COM session is not open.";
          COMM_EVENTS.record("TX_ERROR", `[${txLabel}] ${data.length}B failed: ${msg}`, "ERROR");
          throw new DlmsConnectionError({
            code: "COM_PORT_OPEN_FAILURE",
            stage: "SERIAL_WRITE",
            message: msg,
            allowOpticalFallback: false,
          });
        }
        const hex = hexSpaced.replace(/\s+/g, "");
        let resp: Response;
        let body: Record<string, unknown>;
        try {
          resp = await fetch("/api/serial/write", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ sessionId, hex, waitWireDrain }),
          });
          body = (await resp.json()) as Record<string, unknown>;
        } catch (netErr) {
          const msg = `Serial write request failed on ${portName}: ${(netErr as Error).message}`;
          COMM_EVENTS.record("TX_ERROR", `[${txLabel}] ${data.length}B error: ${msg}`, "ERROR");
          throw new DlmsConnectionError({
            code: "SERIAL_TX_FAILURE",
            stage: "SERIAL_WRITE",
            message: msg,
            allowOpticalFallback: false,
          });
        }
        if (!resp.ok || !body.ok) {
          const msg = String(body.error || `Serial write failed on ${portName}`);
          COMM_EVENTS.record(
            "TX_ERROR",
            `[${txLabel}] ${data.length}B error (${body.errorCode || "SERIAL_TX_FAILURE"}): ${msg}`,
            "ERROR"
          );
          throwBridgeError("SERIAL_WRITE", msg, {
            error: msg,
            errorCode: String(body.errorCode || "SERIAL_TX_FAILURE"),
          });
        }
        const txFlushedAt = String(body.txFlushedAt ?? new Date().toISOString());
        COMM_EVENTS.record(
          "TX_WRITE_STARTED",
          `[${txLabel}] ${body.bytesRequested ?? data.length}B @ ${body.txStartedAt ?? reqIso} (bytesToWriteBefore=${body.bytesToWriteBefore ?? 0}, baud=${body.baudRate ?? "?"} ${body.dataBits ?? "?"}${body.parity ?? ""})`,
          "INFO"
        );
        COMM_EVENTS.record(
          "TX_WRITE_COMPLETED",
          `[${txLabel}] accepted ${body.bytesAccepted ?? data.length}/${body.bytesRequested ?? data.length}B @ ${body.txCompletedAt ?? new Date().toISOString()} (DTR=${body.dtrEnable ?? true}, RTS=${body.rtsEnable ?? true})`,
          "INFO"
        );
        COMM_EVENTS.record(
          "TX_FLUSH_COMPLETED",
          `[${txLabel}] ${data.length}B flushed=${body.flushed ?? true} @ ${txFlushedAt} (bytesToWriteAfter=${body.bytesToWriteAfter ?? 0}, bytesToReadAfter=${body.bytesToReadAfter ?? 0}, wireMin=${body.wireTimeMs ?? 0}ms, elapsed=${body.elapsedMs ?? 0}ms)`,
          "INFO"
        );
        return {
          wireTimeMs: Number(body.wireTimeMs ?? 0),
          elapsedMs: Number(body.elapsedMs ?? 0),
          txFlushedAt,
          bytesRequested: Number(body.bytesRequested ?? data.length),
          bytesAccepted: Number(body.bytesAccepted ?? data.length),
          baudRate: body.baudRate !== undefined ? Number(body.baudRate) : undefined,
          dataBits: body.dataBits !== undefined ? Number(body.dataBits) : undefined,
          parity: body.parity !== undefined ? String(body.parity) : undefined,
          dtrEnable: body.dtrEnable !== undefined ? Boolean(body.dtrEnable) : undefined,
          rtsEnable: body.rtsEnable !== undefined ? Boolean(body.rtsEnable) : undefined,
          bytesToReadAfter: body.bytesToReadAfter !== undefined ? Number(body.bytesToReadAfter) : undefined,
        };
      },
      async readLine(timeoutMs) {
        if (!sessionId) {
          throw new DlmsConnectionError({
            code: "BRIDGE_NOT_READY",
            stage: "SERIAL_READ",
            message: "Local COM session is not open.",
            allowOpticalFallback: false,
          });
        }
        const resp = await fetch("/api/serial/read-line", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId, timeoutMs }),
        });
        const body = await resp.json();
        if (!resp.ok || !body.ok) {
          throwBridgeError("SERIAL_READ", `Serial read-line failed on ${portName}`, body);
        }
        return body.hex ? hexToBytes(body.hex) : new Uint8Array(0);
      },
      async readHdlcFrame(timeoutMs, overtimeMs, stage) {
        if (!sessionId) {
          throw new DlmsConnectionError({
            code: "BRIDGE_NOT_READY",
            stage,
            message: "Local COM session is not open.",
            allowOpticalFallback: false,
          });
        }
        const resp = await fetch("/api/serial/read-hdlc", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId, timeoutMs, overtimeMs }),
        });
        const body = (await resp.json()) as Record<string, unknown>;
        const telemetry = toRxTelemetry(body);
        lastRxTelemetry = telemetry;

        const ps = telemetry.activePortSettings;
        const psText = ps
          ? `${ps.baudRate ?? "?"} ${ps.dataBits ?? "?"}${ps.parity ?? ""} Handshake=${ps.handshake ?? "None"} DTR=${ps.dtrEnable ?? true} RTS=${ps.rtsEnable ?? true} CTS=${ps.ctsHolding ?? false} DSR=${ps.dsrHolding ?? false} isOpen=${ps.isOpen ?? true}`
          : "N/A";
        const safeRawRxHex = telemetry.rawRxHex
          ? (() => {
              try {
                return formatSanitizedDlmsHex(hexToBytes(telemetry.rawRxHex), {
                  spaced: false,
                  stageHint: stage,
                });
              } catch {
                return sanitizeLogMessage(telemetry.rawRxHex, stage);
              }
            })()
          : "none";
        COMM_EVENTS.record(
          "RX_MONITOR",
          `[${stage}] bytesReceived=${telemetry.bytesReceived}, rxBufferAtStart=${telemetry.rxBufferBytesAtStart}B, elapsed=${telemetry.elapsedMs}ms, rawHex=${safeRawRxHex}, port=[${psText}]`,
          telemetry.bytesReceived > 0 ? "INFO" : "WARNING"
        );

        if (!resp.ok || !body.ok) {
          const errMsg = String(body.error || `HDLC read failed on ${portName}`);
          const classified = classifyBridgeOrPortErrorMessage(
            errMsg,
            body.errorCode ? String(body.errorCode) : undefined
          );
          if (
            classified === "BRIDGE_PROCESS_START_FAILURE" ||
            classified === "BRIDGE_STARTUP_FAILURE" ||
            classified === "BRIDGE_NOT_READY" ||
            classified === "COM_PORT_OPEN_FAILURE" ||
            classified === "COM_PORT_NOT_FOUND" ||
            classified === "COM_PORT_ACCESS_DENIED" ||
            classified === "COM_PORT_ALREADY_OPEN" ||
            classified === "SERIAL_TX_FAILURE" ||
            classified === "SERIAL_RECONFIGURATION_FAILURE"
          ) {
            throwBridgeError(stage, errMsg, {
              error: errMsg,
              errorCode: classified,
            });
          }
          throw new DlmsConnectionError({
            code: classified,
            stage,
            message: errMsg,
            allowOpticalFallback: true,
            diagnostics: {
              rxTelemetry: {
                ...telemetry,
                rawRxHex: safeRawRxHex === "none" ? "" : safeRawRxHex,
              },
            },
          });
        }
        if (body.preambleHex) {
          const pre = String(body.preambleHex);
          const safePre = (() => {
            try {
              return formatSanitizedDlmsHex(hexToBytes(pre), {
                spaced: false,
                stageHint: stage,
              });
            } catch {
              return sanitizeLogMessage(pre, stage);
            }
          })();
          COMM_EVENTS.record(
            stage,
            `Discarded non-HDLC preamble (${pre.length / 2}B): ${safePre}`,
            "WARNING"
          );
        }
        const frame = hexToBytes(String(body.frameHex || ""));
        COMM_EVENTS.record(
          stage,
          `RX HDLC (${frame.length} bytes): ${formatSanitizedDlmsHex(frame, {
            spaced: true,
            stageHint: stage,
          })}`,
          "INFO"
        );
        return frame;
      },
      async close() {
        await closeRemote();
      },
    };
  }

  // --------------------------------------------------------
  // OPTICAL ADAPTER 2: BROWSER WEB SERIAL API
  // --------------------------------------------------------

  private createWebSerialTransport(port: SerialPortLike): OpticalSerialTransport {
    let serialReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    let pendingRead: Promise<{ value?: Uint8Array; done: boolean }> | null = null;
    const rxBuffer: number[] = [];

    const closeReaderAndPort = async () => {
      pendingRead = null;
      if (serialReader) {
        try {
          await serialReader.cancel();
        } catch {
          // ignore
        }
        try {
          serialReader.releaseLock();
        } catch {
          // ignore
        }
        serialReader = null;
      }
      try {
        await port.close();
      } catch {
        // ignore
      }
    };

    const readByte = async (timeoutMs: number): Promise<number | null> => {
      if (rxBuffer.length > 0) {
        return rxBuffer.shift()!;
      }
      if (!port.readable) return null;
      if (!serialReader) {
        serialReader = port.readable.getReader();
      }
      const deadline = performance.now() + timeoutMs;
      while (rxBuffer.length === 0) {
        const remaining = deadline - performance.now();
        if (remaining <= 0) return null;
        if (!pendingRead) {
          pendingRead = serialReader.read();
        }
        let timerId: ReturnType<typeof setTimeout> | null = null;
        const raceResult = await Promise.race([
          pendingRead.then((res) => ({ timedOut: false as const, res })),
          new Promise<{ timedOut: true }>((resolve) => {
            timerId = setTimeout(() => resolve({ timedOut: true }), remaining);
          }),
        ]);
        if (timerId) clearTimeout(timerId);
        if (raceResult.timedOut) {
          return null;
        }
        pendingRead = null;
        const { value, done } = raceResult.res;
        if (value && value.length > 0) {
          for (const b of value) rxBuffer.push(b);
          return rxBuffer.shift()!;
        }
        if (done) return null;
      }
      return rxBuffer.shift()!;
    };

    let currentBaud = 300;
    const openPort = async (
      baudRate: number,
      dataBits: 7 | 8,
      parity: "none" | "even" | "odd"
    ) => {
      pendingRead = null;
      rxBuffer.length = 0;
      await port.open({
        baudRate,
        dataBits,
        stopBits: 1,
        parity,
        flowControl: "none",
      });
      currentBaud = baudRate;
      if (port.setSignals) {
        await port.setSignals({ dataTerminalReady: true, requestToSend: true });
      }
    };

    return {
      label: "Browser Web Serial",
      supportsInPlaceReconfig: false,
      async open(baudRate, dataBits, parity) {
        await closeReaderAndPort();
        await openPort(baudRate, dataBits, parity);
      },
      async reconfigure(baudRate, dataBits, parity, postSwitchSettleMs) {
        await closeReaderAndPort();
        await openPort(baudRate, dataBits, parity);
        let drained = "";
        if (rxBuffer.length > 0) {
          drained = formatHex(new Uint8Array(rxBuffer.splice(0))).replace(/\s+/g, "");
        }
        if (postSwitchSettleMs > 0) {
          await sleep(postSwitchSettleMs);
        }
        if (rxBuffer.length > 0) {
          drained += formatHex(new Uint8Array(rxBuffer.splice(0))).replace(/\s+/g, "");
        }
        return {
          drainedHex: drained,
          appliedSummary: `Web Serial reopen, baud=${baudRate}, dataBits=${dataBits}, parity=${parity}, settle=${postSwitchSettleMs}ms`,
        };
      },
      async drain(stage) {
        if (rxBuffer.length > 0) {
          const drained = new Uint8Array(rxBuffer.splice(0));
          COMM_EVENTS.record(
            stage,
            `Drained ${drained.length} stale byte(s): ${formatHex(drained)}`,
            "WARNING"
          );
        }
      },
      async getPortState() {
        return {
          portName: "Web Serial",
          baudRate: currentBaud,
          isOpen: Boolean(port.readable && port.writable),
        };
      },
      async write(data, waitWireDrain = true, txLabel = "WebSerial TX") {
        const reqIso = new Date().toISOString();
        const safeHex = formatSanitizedDlmsHex(data, {
          spaced: true,
          stageHint: txLabel,
          messageHint: txLabel,
        });
        COMM_EVENTS.record("TX_REQUESTED", `[${txLabel}] ${data.length}B @ ${reqIso}: ${safeHex}`, "INFO");
        if (!port.writable) {
          const msg = "Optical Sonda serial port is not writable.";
          COMM_EVENTS.record("TX_ERROR", `[${txLabel}] ${data.length}B error: ${msg}`, "ERROR");
          throw new DlmsConnectionError({
            code: "SERIAL_TX_FAILURE",
            stage: "SERIAL_WRITE",
            message: msg,
            allowOpticalFallback: false,
          });
        }
        const writer = port.writable.getWriter();
        const t0 = performance.now();
        COMM_EVENTS.record(
          "TX_WRITE_STARTED",
          `[${txLabel}] ${data.length}B @ ${new Date().toISOString()} (baud=${currentBaud})`,
          "INFO"
        );
        try {
          await writer.write(data);
          COMM_EVENTS.record(
            "TX_WRITE_COMPLETED",
            `[${txLabel}] accepted ${data.length}/${data.length}B @ ${new Date().toISOString()}`,
            "INFO"
          );
          const wireMinMs = Math.ceil((data.length * 10 * 1000) / Math.max(300, currentBaud));
          if (waitWireDrain) {
            const elapsed = performance.now() - t0;
            const rem = wireMinMs + 15 - elapsed;
            if (rem > 0) await sleep(Math.ceil(rem));
          }
          const txFlushedAt = new Date().toISOString();
          const elapsedMs = Math.round(performance.now() - t0);
          COMM_EVENTS.record(
            "TX_FLUSH_COMPLETED",
            `[${txLabel}] ${data.length}B @ ${txFlushedAt} (wireMin=${wireMinMs}ms, elapsed=${elapsedMs}ms)`,
            "INFO"
          );
          return {
            wireTimeMs: wireMinMs,
            elapsedMs,
            txFlushedAt,
            bytesRequested: data.length,
            bytesAccepted: data.length,
            baudRate: currentBaud,
          };
        } catch (err) {
          COMM_EVENTS.record(
            "TX_ERROR",
            `[${txLabel}] ${data.length}B error: ${(err as Error).message}`,
            "ERROR"
          );
          throw new DlmsConnectionError({
            code: "SERIAL_TX_FAILURE",
            stage: "SERIAL_WRITE",
            message: (err as Error).message,
            allowOpticalFallback: false,
          });
        } finally {
          writer.releaseLock();
        }
      },
      async readLine(timeoutMs) {
        const out: number[] = [];
        const deadline = performance.now() + timeoutMs;
        let sawSlash = false;
        let sawCr = false;
        while (performance.now() < deadline) {
          const rem = deadline - performance.now();
          const slice = sawSlash && sawCr ? Math.min(80, rem) : Math.max(50, rem);
          const b = await readByte(slice);
          if (b === null) {
            if (sawSlash && sawCr) break;
            if (performance.now() >= deadline) break;
            continue;
          }
          out.push(b);
          if ((b & 0x7f) === 0x2f) sawSlash = true;
          if ((b & 0x7f) === 0x0d) sawCr = true;
          if ((b & 0x7f) === 0x0a) break;
        }
        return new Uint8Array(out);
      },
      async readHdlcFrame(timeoutMs, overtimeMs, stage) {
        const startDeadline = performance.now() + Math.max(500, timeoutMs);
        const preamble: number[] = [];

        while (true) {
          const frame: number[] = [];
          while (true) {
            const remaining = startDeadline - performance.now();
            if (remaining <= 0) {
              const detail =
                preamble.length > 0
                  ? ` Received non-HDLC bytes: ${formatSanitizedDlmsHex(new Uint8Array(preamble), {
                      spaced: true,
                      stageHint: stage,
                    })}`
                  : " No bytes received.";
              throw new Error(
                `Timeout (${(timeoutMs / 1000).toFixed(2)}s) waiting for HDLC start flag (0x7E) from Optical Sonda.${detail}`
              );
            }
            const b = await readByte(Math.min(200, remaining));
            if (b !== null) {
              if (b === 0x7e) {
                if (preamble.length > 0) {
                  COMM_EVENTS.record(
                    stage,
                    `Discarded non-HDLC bytes before 0x7E (${preamble.length}B): ${formatSanitizedDlmsHex(
                      new Uint8Array(preamble),
                      { spaced: true, stageHint: stage }
                    )}`,
                    "WARNING"
                  );
                  preamble.length = 0;
                }
                frame.push(b);
                break;
              }
              preamble.push(b);
            }
          }

          let payloadDeadline = performance.now() + Math.max(500, overtimeMs);
          while (true) {
            const rem = payloadDeadline - performance.now();
            if (rem <= 0) {
              throw new Error(
                `Timeout (${(overtimeMs / 1000).toFixed(2)}s) reading HDLC frame header. Partial: ${formatSanitizedDlmsHex(
                  new Uint8Array(frame),
                  { spaced: true, stageHint: stage }
                )}`
              );
            }
            const b = await readByte(Math.min(200, rem));
            if (b !== null) {
              if (b !== 0x7e) {
                frame.push(b);
                break;
              }
              payloadDeadline = performance.now() + Math.max(500, overtimeMs);
            }
          }

          if ((frame[1] & 0xf0) !== 0xa0) {
            COMM_EVENTS.record(
              stage,
              `Non-Type3 byte after 0x7E (${formatSanitizedDlmsHex(new Uint8Array(frame), {
                spaced: true,
                stageHint: stage,
              })}); resynchronizing...`,
              "WARNING"
            );
            preamble.push(...frame);
            continue;
          }

          const remLen = payloadDeadline - performance.now();
          const b2 = await readByte(Math.max(200, remLen));
          if (b2 === null) {
            throw new Error(
              `Timeout reading HDLC frame length. Partial: ${formatSanitizedDlmsHex(
                new Uint8Array(frame),
                { spaced: true, stageHint: stage }
              )}`
            );
          }
          frame.push(b2);

          const frameLen = ((frame[1] & 0x07) << 8) | frame[2];
          const remainingBytes = frameLen - 2 + 1;
          if (frameLen < 5 || remainingBytes < 1) {
            throw new Error(`Invalid HDLC frame length (${frameLen}).`);
          }

          let restDeadline = performance.now() + Math.max(500, overtimeMs);
          let got = 0;
          while (got < remainingBytes) {
            const rem = restDeadline - performance.now();
            if (rem <= 0) {
              throw new Error(
                `Timeout reading HDLC frame payload (${got}/${remainingBytes} bytes). Partial: ${formatSanitizedDlmsHex(
                  new Uint8Array(frame),
                  { spaced: true, stageHint: stage }
                )}`
              );
            }
            const b = await readByte(Math.min(200, rem));
            if (b !== null) {
              frame.push(b);
              got++;
              restDeadline = performance.now() + Math.max(500, overtimeMs);
            }
          }

          if (frame[frame.length - 1] !== 0x7e) {
            throw new Error(
              `HDLC frame missing closing 0x7E flag. RX (${frame.length}B): ${formatSanitizedDlmsHex(
                new Uint8Array(frame),
                { spaced: true, stageHint: stage }
              )}`
            );
          }

          const complete = new Uint8Array(frame);
          COMM_EVENTS.record(
            stage,
            `RX HDLC (${complete.length} bytes): ${formatSanitizedDlmsHex(complete, {
              spaced: true,
              stageHint: stage,
            })}`,
            "INFO"
          );
          return complete;
        }
      },
      async close() {
        await closeReaderAndPort();
      },
    };
  }

  // --------------------------------------------------------
  // IEC 62056-21 MODE E HANDSHAKE (SHARED BY BOTH ADAPTERS)
  // --------------------------------------------------------

  private async readIecBanner(
    transport: OpticalSerialTransport,
    timeoutMs: number,
    mask7Bit = false
  ): Promise<Uint8Array> {
    const deadline = performance.now() + timeoutMs;
    const rawCollected: number[] = [];
    while (performance.now() < deadline) {
      const rem = Math.max(120, deadline - performance.now());
      const line = await transport.readLine(rem);
      if (line.length === 0) break;
      for (const b of line) rawCollected.push(b);
      const valid = extractValidIecBanner(new Uint8Array(rawCollected), mask7Bit);
      if (valid) {
        return valid;
      }
      const lineText = new TextDecoder().decode(mask7Bit ? line.map((b) => b & 0x7f) : line).trim();
      if (lineText === "/?!") {
        COMM_EVENTS.record("IEC_RX", "Skipped half-duplex optical echo of '/?!' wakeup.", "INFO");
        rawCollected.length = 0;
      }
    }
    return new Uint8Array(rawCollected);
  }

  private async wakeAndIdentifyIec(
    transport: OpticalSerialTransport,
    cfg: ConnectionConfig
  ): Promise<{ idText: string; baudChar: string; targetBaud: number; txHex: string }> {
    const startBaud = Number(cfg.start_baud) || 300;
    const comDelayMs = Math.max(0, Number(cfg.com_delay_ms) || 300);
    const overtimeMs = Math.max(1500, Number(cfg.overtime_ms) || 2000);

    await transport.open(startBaud, 7, "even");
    // Give bus-powered optical probes (DTR/RTS) 300ms to stabilize before transmitting
    await sleep(300);
    await transport.drain("IEC_STARTUP");

    const wakeup = new TextEncoder().encode("/?!\r\n");
    const txHex = formatHex(wakeup);

    const tryWakeup = async (label: string, mask7Bit = false): Promise<Uint8Array> => {
      await transport.drain("IEC_TX");
      COMM_EVENTS.record("IEC_TX", `${label} TX @ ${startBaud}: ${txHex}`, "INFO");
      await transport.write(wakeup, true, label);
      await sleep(Math.min(120, Math.max(40, Math.round(comDelayMs * 0.25))));
      const rx = await this.readIecBanner(transport, overtimeMs + 300, mask7Bit);
      COMM_EVENTS.record(
        "IEC_RX",
        `${label} RX (${rx.length}B): ${formatHex(rx)}`,
        rx.length > 0 ? "INFO" : "WARNING"
      );
      return extractValidIecBanner(rx, mask7Bit) ?? new Uint8Array(0);
    };

    // Attempt 1: Standard startBaud 7E1
    let idLine = await tryWakeup("IEC Mode E Wakeup (7E1 #1)");

    // Attempt 2: Second pulse at 7E1 in case meter optical receiver was sleeping
    if (idLine.length === 0) {
      await sleep(200);
      idLine = await tryWakeup("IEC Mode E Wakeup (7E1 #2)");
    }

    // Attempt 3: Recover if meter was left in 9600 8N1 Mode E from a previous run
    if (idLine.length === 0) {
      COMM_EVENTS.record(
        "IEC_TX",
        "No 7E1 reply; sending HDLC DISC @ 9600 8N1 to exit any active Mode E session...",
        "WARNING"
      );
      await transport.reconfigure(9600, 8, "none", 80);
      const disc = buildHdlcDisc(
        cfg.client_address,
        cfg.server_address,
        cfg.server_physical_address
      );
      await transport.write(disc, true, "Mode E Recovery DISC");
      await sleep(200);
      await transport.reconfigure(startBaud, 7, "even", 250);
      idLine = await tryWakeup("IEC Mode E Wakeup (7E1 post-DISC)");
    }

    // Attempt 4: Fallback 8N1 wakeup (masking parity bit on RX)
    if (idLine.length === 0) {
      await transport.reconfigure(startBaud, 8, "none", 200);
      idLine = await tryWakeup("IEC Mode E Wakeup (8N1)", true);
    }

    if (idLine.length === 0 || idLine[0] !== 0x2f) {
      throw new DlmsConnectionError({
        code: "IEC_IDENTIFICATION_TIMEOUT",
        stage: "IEC_IDENTIFICATION",
        message:
          `No valid IEC 62056-21 identification received via ${transport.label} @ ${startBaud} baud ` +
          `(got ${idLine.length}B: ${idLine.length > 0 ? formatHex(idLine) : "none"}). ` +
          "Verify optical alignment, COM port, and Start Baud (300).",
        allowOpticalFallback: true,
      });
    }

    const idText = new TextDecoder().decode(idLine).split(/[\r\n]/)[0].trim();
    COMM_EVENTS.record("IEC_RX", `Meter Identification Banner: ${idText}`, "INFO");

    const detected = identifyMeterProfileFromBanner(idText);
    if (detected) {
      this.detectedProfileKey = detected;
      COMM_EVENTS.record("PROFILE", `Auto-identified meter profile: ${detected}`, "INFO");
    }

    const baudChar = idText.length >= 5 ? idText[4] : "5";
    const targetBaud = IEC_BAUD_MAP[baudChar] ?? 9600;
    return { idText, baudChar, targetBaud, txHex };
  }

  private async trySnrmVariants(
    transport: OpticalSerialTransport,
    cfg: ConnectionConfig,
    snrmWaitMs: number,
    overtimeMs: number,
    stageTag: string,
    tryCompactSnrm: boolean
  ): Promise<{
    uaReceived: boolean;
    uaFrame?: Uint8Array;
    snrmHex: string;
    variantLabel: string;
    rxTelemetry: HdlcRxTelemetry | null;
    error?: Error;
  }> {
    const snrmVariants = [
      {
        label: "SNRM (with HDLC params)",
        bytes: buildHdlcSnrm(cfg.client_address, cfg.server_address, cfg.server_physical_address, true),
        waitMs: snrmWaitMs,
      },
      ...(tryCompactSnrm
        ? [
            {
              label: "SNRM (compact)",
              bytes: buildHdlcSnrm(
                cfg.client_address,
                cfg.server_address,
                cfg.server_physical_address,
                false
              ),
              waitMs: Math.min(snrmWaitMs, 2500),
            },
          ]
        : []),
    ];

    let lastErr: Error | undefined;
    let lastSnrmHex = formatHex(snrmVariants[0].bytes);
    let lastVariantLabel = snrmVariants[0].label;

    for (let i = 0; i < snrmVariants.length; i++) {
      const variant = snrmVariants[i];
      lastSnrmHex = formatHex(variant.bytes);
      lastVariantLabel = variant.label;

      try {
        COMM_EVENTS.record(
          stageTag,
          `${variant.label} TX #${i + 1} [C=${cfg.client_address}, S=${cfg.server_address}, P=${cfg.server_physical_address}] (wait=${(
            variant.waitMs / 1000
          ).toFixed(2)}s): ${lastSnrmHex}`,
          "INFO"
        );
        await transport.write(variant.bytes, true, `${variant.label} #${i + 1}`);
        let uaFrame = await transport.readHdlcFrame(variant.waitMs, overtimeMs, stageTag);
        if (
          uaFrame.length === variant.bytes.length &&
          uaFrame.every((b, idx) => b === variant.bytes[idx])
        ) {
          COMM_EVENTS.record(stageTag, "Ignored half-duplex TX echo of SNRM frame.", "WARNING");
          uaFrame = await transport.readHdlcFrame(variant.waitMs, overtimeMs, stageTag);
        }
        const parsedUa = parseHdlcFrame(uaFrame);
        if (!parsedUa.isUa) {
          throw new DlmsConnectionError({
            code: "HDLC_NEGOTIATION_FAILURE",
            stage: "HDLC_NEGOTIATION",
            message: `Expected HDLC UA response, got control=0x${parsedUa.control.toString(16)}`,
            allowOpticalFallback: true,
          });
        }
        COMM_EVENTS.record(stageTag, "HDLC UA response parsed successfully.", "INFO");
        return {
          uaReceived: true,
          uaFrame,
          snrmHex: lastSnrmHex,
          variantLabel: variant.label,
          rxTelemetry: transport.getLastRxTelemetry?.() ?? null,
        };
      } catch (err) {
        lastErr = err as Error;
        if (err instanceof DlmsConnectionError && !err.allowOpticalFallback) {
          throw err;
        }
        if (i + 1 < snrmVariants.length) {
          COMM_EVENTS.record(
            stageTag,
            `${variant.label} failed (${lastErr.message}). Retrying with compact SNRM...`,
            "WARNING"
          );
          await sleep(150);
        }
      }
    }

    return {
      uaReceived: false,
      snrmHex: lastSnrmHex,
      variantLabel: lastVariantLabel,
      rxTelemetry: transport.getLastRxTelemetry?.() ?? null,
      error: lastErr,
    };
  }

  /**
   * Shared 7-stage Optical Mode E + HDLC SNRM/UA negotiation routine used by both
   * normal Connect and Optical TX/RX Diagnostic Test.
   */
  private async negotiateOpticalHdlcLink(
    transport: OpticalSerialTransport,
    cfg: ConnectionConfig,
    optMode: Exclude<OpticalConnectionMode, "Automatic">,
    options: { stageTag: string; tryCompactSnrm: boolean }
  ): Promise<{
    uaReceived: boolean;
    banner: string;
    targetBaud: number;
    ackVariantUsed?: IecAckVariant;
    uaFrame?: Uint8Array;
    stages: OpticalSevenStageReport;
    error?: DlmsConnectionError;
  }> {
    const startBaud = Number(cfg.start_baud) || 300;
    const directBaud = Number(cfg.direct_baud) || 9600;
    const comDelayMs = Math.max(0, Number(cfg.com_delay_ms) || 300);
    const overtimeMs = Math.max(500, Number(cfg.overtime_ms) || 2000);
    const postAckMs = Math.max(50, Number(cfg.post_ack_delay_ms) || 250);
    const snrmWaitMs = Math.max(overtimeMs, Math.min(Number(cfg.timeout) * 1000 || 20000, 4000));

    const stages: OpticalSevenStageReport = {
      stage1_iecId: { ok: false, detail: "Not started" },
      stage2_iecAck: { ok: false, detail: "Not started" },
      stage3_serialConfig: { ok: false, detail: "Not started", portState: null },
      stage4_postAckSettling: { ok: false, detail: "Not started" },
      stage5_snrmTx: { ok: false, detail: "Not started" },
      stage6_hdlcRxMonitor: { ok: false, detail: "Not started", rxTelemetry: null },
      stage7_uaValidation: { ok: false, detail: "Not started" },
    };

    if (optMode === "Direct DLMS/HDLC (9600)") {
      await transport.open(directBaud, 8, "none");
      await sleep(300);
      await transport.drain("DIRECT_HDLC");
      const portState = (await transport.getPortState?.()) ?? {
        baudRate: directBaud,
        dataBits: 8,
        parity: "None",
        isOpen: true,
      };
      const banner = `Direct DLMS/HDLC @ ${directBaud} 8N1`;
      COMM_EVENTS.record(
        "DIRECT_HDLC",
        `Opened Direct DLMS/HDLC @ ${directBaud} 8N1 via ${transport.label} (skipped IEC /?! & ACK)`,
        "INFO"
      );

      stages.stage1_iecId = {
        ok: true,
        detail: `SKIPPED (Direct DLMS/HDLC @ ${directBaud} 8N1 does not send IEC /?!)`,
      };
      stages.stage2_iecAck = {
        ok: true,
        detail: "SKIPPED (Direct DLMS/HDLC skips IEC Mode E ACK)",
      };
      stages.stage3_serialConfig = {
        ok: Boolean(portState.isOpen ?? true),
        detail: `Direct HDLC open verified: ${portState.baudRate ?? directBaud} ${portState.dataBits ?? 8}${portState.parity ?? "None"} DTR=${portState.dtrEnable ?? true} RTS=${portState.rtsEnable ?? true}`,
        portState,
      };
      stages.stage4_postAckSettling = {
        ok: true,
        detail: "300ms probe power-up settle complete (no baud switch)",
        turnaroundMs: 0,
        settleMs: 300,
      };

      const snrmRes = await this.trySnrmVariants(
        transport,
        cfg,
        snrmWaitMs,
        overtimeMs,
        options.stageTag,
        options.tryCompactSnrm
      );
      stages.stage5_snrmTx = {
        ok: true,
        detail: `${snrmRes.variantLabel} TX flushed: ${snrmRes.snrmHex}`,
        snrmHex: snrmRes.snrmHex,
        variantLabel: snrmRes.variantLabel,
      };
      stages.stage6_hdlcRxMonitor = {
        ok: snrmRes.uaReceived,
        detail: snrmRes.rxTelemetry
          ? `bytesReceived=${snrmRes.rxTelemetry.bytesReceived}, rxBufferAtStart=${snrmRes.rxTelemetry.rxBufferBytesAtStart}B, elapsed=${snrmRes.rxTelemetry.elapsedMs}ms, rawHex=${snrmRes.rxTelemetry.rawRxHex || "none"}`
          : snrmRes.error?.message || "HDLC RX completed",
        rxTelemetry: snrmRes.rxTelemetry,
      };
      if (snrmRes.uaReceived && snrmRes.uaFrame) {
        stages.stage7_uaValidation = {
          ok: true,
          detail: `Valid HDLC UA (${snrmRes.uaFrame.length}B): ${formatHex(snrmRes.uaFrame)}`,
          uaHex: formatHex(snrmRes.uaFrame),
        };
        return {
          uaReceived: true,
          banner,
          targetBaud: directBaud,
          uaFrame: snrmRes.uaFrame,
          stages,
        };
      }
      const errMsg = snrmRes.error?.message || "No HDLC UA response received in Direct HDLC mode.";
      const errCode =
        snrmRes.error instanceof DlmsConnectionError
          ? snrmRes.error.code
          : classifyOpticalProtocolError("HDLC_NEGOTIATION", errMsg);
      stages.stage7_uaValidation = { ok: false, detail: `FAIL [${errCode}] ${errMsg}` };
      return {
        uaReceived: false,
        banner,
        targetBaud: directBaud,
        stages,
        error: new DlmsConnectionError({
          code: errCode,
          stage: "HDLC_NEGOTIATION",
          message: errMsg,
          allowOpticalFallback: true,
          diagnostics: snrmRes.rxTelemetry ? { rxTelemetry: snrmRes.rxTelemetry } : null,
        }),
      };
    }

    // IEC Mode E (300 -> 9600): Step 1 Wakeup & Identification Banner
    let bannerInfo = await this.wakeAndIdentifyIec(transport, cfg);
    stages.stage1_iecId = {
      ok: true,
      detail: `TX=${bannerInfo.txHex} -> RX=${bannerInfo.idText} (targetBaud=${bannerInfo.targetBaud})`,
      banner: bannerInfo.idText,
      txHex: bannerInfo.txHex,
    };

    const ackVariants = buildIecModeEAckVariants(bannerInfo.baudChar);
    const postWireTurnaroundMs = Math.max(40, Math.min(120, Math.round(comDelayMs * 0.2)));
    const settleMs = Math.max(120, Math.min(postAckMs, 300));

    let lastSnrmErr: Error | undefined;
    for (let ackIdx = 0; ackIdx < ackVariants.length; ackIdx++) {
      const ackVar = ackVariants[ackIdx];
      if (ackIdx > 0) {
        COMM_EVENTS.record(
          "IEC_TX",
          `Previous Mode E ACK yielded HDLC_UA_TIMEOUT; resetting to ${startBaud} 7E1 for ${ackVar.label}...`,
          "WARNING"
        );
        bannerInfo = await this.wakeAndIdentifyIec(transport, cfg);
      }

      const ackWireMs = Math.ceil((ackVar.bytes.length * 10 * 1000) / Math.max(300, startBaud));
      COMM_EVENTS.record(
        "IEC_TX",
        `${ackVar.label} TX @ ${startBaud} (wireMin=${ackWireMs}ms): ${ackVar.hexSpaced} -> target ${bannerInfo.targetBaud} baud`,
        "INFO"
      );

      let ackConfirm: SerialWriteConfirm;
      try {
        ackConfirm = await transport.write(ackVar.bytes, true, ackVar.label);
      } catch (ackErr) {
        throw new DlmsConnectionError({
          code: "IEC_ACK_TX_FAILURE",
          stage: "IEC_IDENTIFICATION",
          message: `IEC Mode E ACK transmission failed: ${(ackErr as Error).message}`,
          allowOpticalFallback: false,
        });
      }

      stages.stage2_iecAck = {
        ok: true,
        detail: `${ackVar.label}: ${ackVar.hexSpaced} (${ackConfirm.bytesAccepted}/${ackConfirm.bytesRequested}B flushed @ ${ackConfirm.txFlushedAt}, wireMin=${ackConfirm.wireTimeMs || ackWireMs}ms)`,
        ackHex: ackVar.hexSpaced,
        ackVariant: ackVar.id,
        wireTimeMs: ackConfirm.wireTimeMs || ackWireMs,
      };

      // Stage 4a: Post-wire turnaround before SetCommState switch
      await sleep(postWireTurnaroundMs);

      // Stage 3: Reconfigure open COM handle to 9600 8N1 & verify live port readback
      const reconfigRes = await transport.reconfigure(bannerInfo.targetBaud, 8, "none", settleMs);
      if (reconfigRes.drainedHex) {
        COMM_EVENTS.record(
          "SERIAL_CFG",
          `Drained ${reconfigRes.drainedHex.length / 2} pre-SNRM baud-switch byte(s): ${reconfigRes.drainedHex}`,
          "WARNING"
        );
      }
      const verifiedPortState = (await transport.getPortState?.()) ?? reconfigRes.portState ?? null;
      const psOk = verifiedPortState
        ? verifiedPortState.baudRate === bannerInfo.targetBaud &&
          verifiedPortState.dataBits === 8 &&
          String(verifiedPortState.parity || "").toLowerCase() === "none" &&
          verifiedPortState.isOpen !== false
        : true;

      stages.stage3_serialConfig = {
        ok: psOk,
        detail: verifiedPortState
          ? `Readback verified: baud=${verifiedPortState.baudRate}, dataBits=${verifiedPortState.dataBits}, parity=${verifiedPortState.parity}, stopBits=${verifiedPortState.stopBits ?? "One"}, handshake=${verifiedPortState.handshake ?? "None"}, DTR=${verifiedPortState.dtrEnable ?? true}, RTS=${verifiedPortState.rtsEnable ?? true}, CTS=${verifiedPortState.ctsHolding ?? false}, DSR=${verifiedPortState.dsrHolding ?? false}, rxBuf=${verifiedPortState.bytesToRead ?? 0}B, isOpen=${verifiedPortState.isOpen ?? true}`
          : `Switched to ${bannerInfo.targetBaud} 8N1 (${reconfigRes.appliedSummary})`,
        portState: verifiedPortState,
      };
      stages.stage4_postAckSettling = {
        ok: true,
        detail: `wireDrain>=${ackWireMs + 15}ms + postWireTurnaround=${postWireTurnaroundMs}ms + postSwitchSettle=${settleMs}ms (RX buffer active, zero purge after SNRM)`,
        turnaroundMs: postWireTurnaroundMs,
        settleMs,
      };

      COMM_EVENTS.record(
        "SERIAL_CFG",
        `Switched to DLMS HDLC @ ${bannerInfo.targetBaud} 8N1 (${reconfigRes.appliedSummary})`,
        "INFO"
      );

      // Stage 5-7: SNRM TX, RX Monitoring, UA Validation
      const perAckWaitMs = ackIdx === 0 ? snrmWaitMs : Math.min(snrmWaitMs, 2500);
      const snrmRes = await this.trySnrmVariants(
        transport,
        cfg,
        perAckWaitMs,
        overtimeMs,
        options.stageTag,
        options.tryCompactSnrm
      );

      stages.stage5_snrmTx = {
        ok: true,
        detail: `${snrmRes.variantLabel} TX flushed: ${snrmRes.snrmHex}`,
        snrmHex: snrmRes.snrmHex,
        variantLabel: snrmRes.variantLabel,
      };
      stages.stage6_hdlcRxMonitor = {
        ok: snrmRes.uaReceived,
        detail: snrmRes.rxTelemetry
          ? `bytesReceived=${snrmRes.rxTelemetry.bytesReceived}, rxBufferAtStart=${snrmRes.rxTelemetry.rxBufferBytesAtStart}B, elapsed=${snrmRes.rxTelemetry.elapsedMs}ms, rawHex=${snrmRes.rxTelemetry.rawRxHex || "none"}`
          : snrmRes.error?.message || "HDLC RX completed",
        rxTelemetry: snrmRes.rxTelemetry,
      };

      if (snrmRes.uaReceived && snrmRes.uaFrame) {
        stages.stage7_uaValidation = {
          ok: true,
          detail: `Valid HDLC UA (${snrmRes.uaFrame.length}B) via ${ackVar.label}: ${formatHex(snrmRes.uaFrame)}`,
          uaHex: formatHex(snrmRes.uaFrame),
        };
        return {
          uaReceived: true,
          banner: bannerInfo.idText,
          targetBaud: bannerInfo.targetBaud,
          ackVariantUsed: ackVar,
          uaFrame: snrmRes.uaFrame,
          stages,
        };
      }

      lastSnrmErr = snrmRes.error;
    }

    const errMsg =
      lastSnrmErr?.message || "No HDLC UA response received after IEC Mode E ACK transition.";
    const errCode =
      lastSnrmErr instanceof DlmsConnectionError
        ? lastSnrmErr.code
        : classifyOpticalProtocolError("HDLC_NEGOTIATION", errMsg);
    stages.stage7_uaValidation = {
      ok: false,
      detail: `FAIL [${errCode}] ${errMsg}`,
    };
    return {
      uaReceived: false,
      banner: bannerInfo.idText,
      targetBaud: bannerInfo.targetBaud,
      stages,
      error: new DlmsConnectionError({
        code: errCode,
        stage: "HDLC_NEGOTIATION",
        message: errMsg,
        allowOpticalFallback: true,
        diagnostics: stages.stage6_hdlcRxMonitor.rxTelemetry
          ? { rxTelemetry: stages.stage6_hdlcRxMonitor.rxTelemetry }
          : null,
      }),
    };
  }

  // --------------------------------------------------------
  // PUBLIC OPERATIONS
  // --------------------------------------------------------

  async testTcpPing(cfg: ConnectionConfig): Promise<{ tcpOk: boolean; message: string }> {
    if (cfg.conn_mode !== "TCP/IP") {
      throw new Error("TEST TCP / PING is only available in TCP/IP mode.");
    }
    if (!cfg.ip || !cfg.ip.trim()) {
      throw new Error("Enter a Meter IP Address / Host before running TEST TCP / PING.");
    }

    COMM_EVENTS.record("TCP_TEST", `Running TEST TCP / PING to ${cfg.ip}:${cfg.port}...`, "INFO");
    const resp = await fetch("/api/dlms/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        host: cfg.ip.trim(),
        port: cfg.port,
        timeoutMs: Math.min(15000, Math.round((Number(cfg.timeout) || 5) * 1000)),
      }),
    });
    const body = await resp.json();
    if (!resp.ok || !body.ok) {
      COMM_EVENTS.record("TCP_TEST", body.error || "TCP / Ping test failed.", "ERROR");
      throw new Error(body.error || "TCP / Ping test failed.");
    }
    COMM_EVENTS.record(
      "TCP_TEST",
      `Ping=${body.ping_status} | TCP=${body.tcp_ok ? "OPEN" : "FAILED"} (${body.tcp_latency_ms} ms)`,
      body.tcp_ok ? "INFO" : "WARNING"
    );
    return {
      tcpOk: Boolean(body.tcp_ok),
      message: String(body.message || "TCP / Ping test finished."),
    };
  }

  private async connectSingleOpticalMode(
    transport: OpticalSerialTransport,
    cfg: ConnectionConfig,
    aarq: Uint8Array,
    optMode: Exclude<OpticalConnectionMode, "Automatic">
  ): Promise<void> {
    this.sss = 0;
    this.rrr = 0;
    let stage = optMode === "IEC Mode E (300 -> 9600)" ? "IEC_IDENTIFICATION" : "DIRECT_HDLC";
    let uaEstablished = false;

    try {
      const link = await this.negotiateOpticalHdlcLink(transport, cfg, optMode, {
        stageTag: "SNRM",
        tryCompactSnrm: true,
      });
      this.meterIdBanner = link.banner;
      stage = "HDLC_NEGOTIATION";

      if (!link.uaReceived) {
        throw (
          link.error ??
          new DlmsConnectionError({
            code: "HDLC_UA_TIMEOUT",
            stage: "HDLC_NEGOTIATION",
            message: "No HDLC UA response received.",
            allowOpticalFallback: true,
          })
        );
      }

      uaEstablished = true;
      this.activeServerAddr = cfg.server_address;
      this.activeServerPhysical = cfg.server_physical_address;
      this.activeServerBytes = undefined;

      stage = "DLMS_ASSOCIATION";
      COMM_EVENTS.record(
        "AARQ",
        `Sending AARQ: ${formatSanitizedDlmsHex(aarq, { spaced: true, stageHint: "AARQ" })}`,
        "INFO"
      );
      this.activeSerialTransport = transport;
      const aareApdu = await this.exchangeSerialApdu(cfg, aarq, "AARE");
      const aareStatus = parseAareApdu(aareApdu);
      if (!aareStatus.accepted) {
        throw new Error(aareStatus.diagnostic);
      }
      COMM_EVENTS.record("ASSOC", `DLMS HDLC association established (${optMode}).`, "INFO");
      this.lastOpticalModeUsed = optMode;
      this.connected = true;
    } catch (err) {
      if (uaEstablished) {
        try {
          const disc = buildHdlcDisc(
            cfg.client_address,
            cfg.server_address,
            cfg.server_physical_address
          );
          COMM_EVENTS.record("CLEANUP", `Sending HDLC DISC after association failure: ${formatHex(disc)}`, "WARNING");
          await transport.write(disc, true, "HDLC Cleanup DISC");
          await sleep(150);
        } catch {
          // ignore cleanup error
        }
      } else {
        COMM_EVENTS.record(
          "CLEANUP",
          "No HDLC UA received; skipping DISC frame and closing COM port cleanly.",
          "INFO"
        );
      }
      this.activeSerialTransport = null;
      await transport.close();
      if (err instanceof DlmsConnectionError) {
        throw new DlmsConnectionError({
          code: err.code,
          stage,
          message: `[${err.code}] [Stage: ${stage}] [${optMode}] ${err.message}`,
          allowOpticalFallback: err.allowOpticalFallback,
          diagnostics: err.diagnostics,
        });
      }
      const msg = (err as Error).message || String(err);
      const code = classifyOpticalProtocolError(stage, msg);
      throw new DlmsConnectionError({
        code,
        stage,
        message: `[${code}] [Stage: ${stage}] [${optMode}] ${msg}`,
      });
    }
  }

  /**
   * Independent read-only 7-stage hardware TX/RX diagnostic mode using the shared
   * Mode E + SNRM negotiation engine (never sends AARQ or write/config commands).
   */
  async runOpticalTxRxDiagnostic(cfg: ConnectionConfig): Promise<{
    ok: boolean;
    summaryText: string;
    banner: string | null;
    uaReceived: boolean;
    errorCode?: string;
    stages?: OpticalSevenStageReport;
  }> {
    if (cfg.conn_mode !== "Optical Sonda") {
      throw new Error("Optical TX/RX Test is only available when Optical Sonda mode is selected.");
    }
    const requestedPort = (cfg.com_port || "").trim();
    const useLocalComBridge = /^COM\d{1,3}$/i.test(requestedPort);
    let transport: OpticalSerialTransport;
    if (useLocalComBridge) {
      transport = this.createLocalBridgeTransport(requestedPort.toUpperCase());
    } else {
      if (!isWebSerialSupported()) {
        throw new DlmsConnectionError({
          code: "COM_PORT_OPEN_FAILURE",
          stage: "OPENING_PORT",
          message: "Web Serial API is unavailable and no Windows COM port (e.g. COM6) is selected.",
          allowOpticalFallback: false,
        });
      }
      const serialApi = (navigator as NavigatorWithSerial).serial!;
      const port = await serialApi.requestPort();
      transport = this.createWebSerialTransport(port);
    }

    const startBaud = Number(cfg.start_baud) || 300;
    const diagMode: Exclude<OpticalConnectionMode, "Automatic"> =
      cfg.optical_mode === "Direct DLMS/HDLC (9600)"
        ? "Direct DLMS/HDLC (9600)"
        : "IEC Mode E (300 -> 9600)";

    const lines: string[] = [
      `Optical Sonda Safe Read-Only 7-Stage Diagnostic (${transport.label}, Mode=${diagMode}, Start=${startBaud} 7E1)`,
      `Target Addressing: Client=${cfg.client_address}, Server=${cfg.server_address}, Physical=${cfg.server_physical_address}`,
    ];
    let banner: string | null = null;
    let uaReceived = false;
    let errorCode: string | undefined;
    let stages: OpticalSevenStageReport | undefined;

    try {
      const res = await this.negotiateOpticalHdlcLink(transport, cfg, diagMode, {
        stageTag: "DIAG_TX_RX",
        tryCompactSnrm: true,
      });
      banner = res.banner;
      uaReceived = res.uaReceived;
      stages = res.stages;
      errorCode = res.error?.code;

      lines.push(`1. IEC Identification TX/RX     : ${stages.stage1_iecId.ok ? "PASS" : "FAIL"} — ${stages.stage1_iecId.detail}`);
      lines.push(`2. IEC ACK TX Confirmation      : ${stages.stage2_iecAck.ok ? "PASS" : "FAIL"} — ${stages.stage2_iecAck.detail}`);
      lines.push(`3. Serial Config Verification   : ${stages.stage3_serialConfig.ok ? "PASS" : "FAIL"} — ${stages.stage3_serialConfig.detail}`);
      lines.push(`4. Post-ACK Settling            : ${stages.stage4_postAckSettling.ok ? "PASS" : "FAIL"} — ${stages.stage4_postAckSettling.detail}`);
      lines.push(`5. SNRM TX Confirmation         : ${stages.stage5_snrmTx.ok ? "PASS" : "FAIL"} — ${stages.stage5_snrmTx.detail}`);
      lines.push(`6. HDLC RX Monitoring           : ${stages.stage6_hdlcRxMonitor.ok ? "PASS" : "INFO"} — ${stages.stage6_hdlcRxMonitor.detail}`);
      lines.push(`7. HDLC UA Frame Validation     : ${stages.stage7_uaValidation.ok ? "PASS" : "FAIL"} — ${stages.stage7_uaValidation.detail}`);
      lines.push(`8. Read-Only Safety Boundary    : PASS (stopped before AARQ; no write/config/relay/tariff commands sent)`);
    } catch (err) {
      const e = err as Error;
      errorCode =
        err instanceof DlmsConnectionError
          ? err.code
          : classifyOpticalProtocolError("IEC_IDENTIFICATION", e.message);
      lines.push(`1. Optical Handshake Stage      : FAIL [${errorCode}] ${e.message}`);
    } finally {
      if (uaReceived) {
        try {
          const disc = buildHdlcDisc(
            cfg.client_address,
            cfg.server_address,
            cfg.server_physical_address
          );
          COMM_EVENTS.record("DIAG_TX_RX", `Closing established HDLC session with DISC: ${formatHex(disc)}`, "INFO");
          await transport.write(disc, true, "Diagnostic DISC");
          await sleep(100);
        } catch {
          // ignore cleanup error
        }
      } else {
        COMM_EVENTS.record(
          "DIAG_TX_RX",
          "No HDLC UA received; skipping DISC cleanup and closing COM port cleanly.",
          "INFO"
        );
      }
      await transport.close();
      lines.push(`9. COM Port Clean Release       : DONE (${transport.label} closed${uaReceived ? " after DISC" : ", no DISC sent"})`);
    }

    const recentTx = COMM_EVENTS.recent(30)
      .map((e) => `[${e.timestamp}] [${e.level}] [${e.stage}] ${e.message}`)
      .join("\n");

    return {
      ok: Boolean(banner && uaReceived),
      summaryText: `${lines.join("\n")}\n\nRecent TX/RX Trace:\n${recentTx}`,
      banner,
      uaReceived,
      errorCode,
      stages,
    };
  }

  async connect(cfg: ConnectionConfig, llsPassword: string): Promise<void> {
    await this.disconnect(cfg);
    this.shortNameMap.clear();

    COMM_EVENTS.record("CONFIG", formatEffectiveCommParams(cfg), "INFO");

    const validation = validateConnectionProfile(cfg, llsPassword);
    if (!validation.ok) {
      const staged = formatStagedErrorMessage(validation.stage, validation.error);
      COMM_EVENTS.record("CONFIG", staged, "ERROR");
      throw new DlmsConnectionError({
        code: validation.stage === "Authentication" ? "DLMS_AARQ_FAILURE" : "DLMS_AARQ_FAILURE",
        stage: validation.stage,
        message: staged,
        allowOpticalFallback: false,
      });
    }

    const effectiveAuthMode = parseStrictAuthMode(cfg.auth_mode);
    const passwordBytes = effectiveAuthMode === "LLS" ? parsePasswordBytes(llsPassword) : null;
    const useLogicalName = resolveEffectiveUseLogicalName(cfg);
    const aarq = buildAarqApdu(effectiveAuthMode, passwordBytes, { useLogicalName });
    COMM_EVENTS.record(
      "CONNECT",
      `Prepared DLMS AARQ (${effectiveAuthMode}, ${useLogicalName ? "LN" : "SN"}, ${aarq.length}B)`,
      "INFO"
    );

    if (cfg.conn_mode === "Optical Sonda") {
      const requestedPort = (cfg.com_port || "").trim();
      const useLocalComBridge = /^COM\d{1,3}$/i.test(requestedPort);

      let transport: OpticalSerialTransport;
      if (useLocalComBridge) {
        transport = this.createLocalBridgeTransport(requestedPort.toUpperCase());
      } else {
        if (!isWebSerialSupported()) {
          throw new DlmsConnectionError({
            code: "COM_PORT_OPEN_FAILURE",
            stage: "OPENING_PORT",
            message:
              "Web Serial API is unavailable in this browser. Select a local COM port or open this app in Chrome/Edge.",
            allowOpticalFallback: false,
          });
        }
        const serialApi = (navigator as NavigatorWithSerial).serial!;
        const port = await serialApi.requestPort();
        transport = this.createWebSerialTransport(port);
      }

      const requestedMode = cfg.optical_mode || "Automatic";
      let plan: Array<Exclude<OpticalConnectionMode, "Automatic">>;
      if (
        requestedMode === "IEC Mode E (300 -> 9600)" ||
        requestedMode === "Direct DLMS/HDLC (9600)"
      ) {
        plan = [requestedMode];
      } else {
        const primary = this.getLearnedOpticalMode(cfg);
        const fallback: Exclude<OpticalConnectionMode, "Automatic"> =
          primary === "IEC Mode E (300 -> 9600)"
            ? "Direct DLMS/HDLC (9600)"
            : "IEC Mode E (300 -> 9600)";
        plan = [primary, fallback];
        COMM_EVENTS.record(
          "CONNECT",
          `Automatic optical plan (${transport.label}): primary="${primary}" -> fallback="${fallback}"`,
          "INFO"
        );
      }

      const attemptErrors: string[] = [];
      for (let i = 0; i < plan.length; i++) {
        const stepMode = plan[i];
        try {
          await this.connectSingleOpticalMode(transport, cfg, aarq, stepMode);
          return;
        } catch (err) {
          const errMsg = (err as Error).message || String(err);
          attemptErrors.push(errMsg);

          if (err instanceof DlmsConnectionError && !err.allowOpticalFallback) {
            COMM_EVENTS.record(
              "CONNECT",
              `${errMsg}. Bridge/port failure (${err.code}) — protocol fallback disabled.`,
              "ERROR"
            );
            this.activeSerialTransport = null;
            this.connected = false;
            throw err;
          }

          if (i + 1 < plan.length) {
            COMM_EVENTS.record(
              "CONNECT",
              `${errMsg}. Protocol fallback to [${plan[i + 1]}]...`,
              "WARNING"
            );
            await sleep(450);
          }
        }
      }

      this.activeSerialTransport = null;
      this.connected = false;
      throw new Error(attemptErrors.join("\n"));
    }

    // TCP/IP Mode (WRAPPER or HDLC-over-TCP)
    const timeoutMs = Math.round((Number(cfg.timeout) || 20) * 1000);
    const tcpFraming = resolveEffectiveInterfaceType(cfg);
    this.activeTcpFraming = tcpFraming;
    COMM_EVENTS.record(
      "TCP",
      `Connecting TCP/IP (${tcpFraming}) to ${cfg.ip}:${cfg.port}...`,
      "INFO"
    );

    let connResp: Response;
    let connBody: { ok?: boolean; sessionId?: string; error?: string };
    try {
      connResp = await fetch("/api/dlms/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ host: cfg.ip, port: cfg.port, timeoutMs }),
      });
      connBody = await connResp.json();
    } catch (err) {
      const msg = formatStagedErrorMessage("TCP Connection", (err as Error).message || "TCP connect failed.");
      COMM_EVENTS.record("TCP", msg, "ERROR");
      throw new Error(msg);
    }
    if (!connResp.ok || !connBody.ok || !connBody.sessionId) {
      const msg = formatStagedErrorMessage("TCP Connection", connBody.error || "TCP connect failed.");
      COMM_EVENTS.record("TCP", msg, "ERROR");
      throw new Error(msg);
    }

    this.tcpSessionId = connBody.sessionId;
    this.meterIdBanner = "";

    try {
      if (tcpFraming === "HDLC") {
        this.sss = 0;
        this.rrr = 0;
        this.activeServerAddr = cfg.server_address;
        this.activeServerPhysical = cfg.server_physical_address;
        this.activeServerBytes = undefined;

        const snrm = buildHdlcSnrm(
          cfg.client_address,
          cfg.server_address,
          cfg.server_physical_address,
          true
        );
        COMM_EVENTS.record(
          "SNRM",
          `TX TCP HDLC SNRM (${snrm.length}B): ${formatHex(snrm)}`,
          "INFO"
        );
        const uaBytes = await this.exchangeTcpRawFrame(cfg, snrm, "HDLC", "SNRM");
        const parsedUa = parseHdlcFrame(uaBytes);
        if (!parsedUa.isUa) {
          throw new Error(
            formatStagedErrorMessage(
              "DLMS Association",
              `Expected HDLC UA response over TCP, got control=0x${parsedUa.control.toString(16)}.`
            )
          );
        }
        COMM_EVENTS.record("SNRM", `RX TCP HDLC UA (${uaBytes.length}B): ${formatHex(uaBytes)}`, "INFO");
      }

      COMM_EVENTS.record(
        "AARQ",
        `Sending AARQ over DLMS ${tcpFraming}: ${formatSanitizedDlmsHex(aarq, {
          spaced: true,
          stageHint: "AARQ",
        })}`,
        "INFO"
      );
      const aareApdu = await this.exchangeTcpApdu(cfg, aarq, "AARE");
      const aareStatus = parseAareApdu(aareApdu);
      if (!aareStatus.accepted) {
        const failStage = classifyDlmsFailureStage(aareStatus.diagnostic, "DLMS Association");
        throw new Error(formatStagedErrorMessage(failStage, aareStatus.diagnostic));
      }
      COMM_EVENTS.record("ASSOC", `DLMS TCP/IP (${tcpFraming}) association established.`, "INFO");
      this.connected = true;
    } catch (err) {
      await this.disconnect(cfg);
      const msg = (err as Error).message || String(err);
      const failStage = classifyDlmsFailureStage(msg, "DLMS Association");
      throw new Error(formatStagedErrorMessage(failStage, msg));
    }
  }

  async disconnect(cfg: ConnectionConfig): Promise<void> {
    if (this.tcpSessionId) {
      const sid = this.tcpSessionId;
      const wasHdlcConnected = this.activeTcpFraming === "HDLC" && this.connected;
      if (wasHdlcConnected) {
        try {
          const disc = buildHdlcDisc(
            cfg.client_address,
            this.activeServerAddr,
            this.activeServerPhysical,
            this.activeServerBytes
          );
          COMM_EVENTS.record("DISC", `Sending TCP HDLC DISC: ${formatHex(disc)}`, "INFO");
          await fetch("/api/dlms/exchange", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              sessionId: sid,
              framing: "HDLC",
              frameHex: formatHex(disc).replace(/\s+/g, ""),
              timeoutMs: 2000,
            }),
          });
        } catch {
          // ignore cleanup DISC failure
        }
      }
      this.tcpSessionId = null;
      this.activeTcpFraming = "WRAPPER";
      try {
        await fetch("/api/dlms/disconnect", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId: sid }),
        });
      } catch {
        // ignore
      }
      COMM_EVENTS.record("DISC", "TCP/IP DLMS session closed.", "INFO");
    }

    if (this.activeSerialTransport) {
      const transport = this.activeSerialTransport;
      this.activeSerialTransport = null;
      try {
        if (this.connected) {
          const disc = buildHdlcDisc(
            cfg.client_address,
            this.activeServerAddr,
            this.activeServerPhysical,
            this.activeServerBytes
          );
          COMM_EVENTS.record("DISC", `Sending HDLC DISC: ${formatHex(disc)}`, "INFO");
          await transport.write(disc, true, "Disconnect DISC");
          await sleep(250);
        }
      } catch {
        // ignore
      }
      await transport.close();
      COMM_EVENTS.record("DISC", `Optical Sonda serial port closed (${transport.label}).`, "INFO");
    }

    this.shortNameMap.clear();
    this.connected = false;
  }

  /**
   * Verifies that the currently active DLMS session (TCP/IP or Optical Sonda)
   * actually receives a valid DLMS response from the meter without reconnecting.
   */
  async verifyConnection(cfg: ConnectionConfig): Promise<{
    alive: boolean;
    message: string;
    respondedObis?: string;
    detail?: string;
  }> {
    const isSerial = cfg.conn_mode === "Optical Sonda";
    const hasHandle = isSerial ? Boolean(this.activeSerialTransport) : Boolean(this.tcpSessionId);
    const label = this.endpointLabel(cfg);

    if (!this.connected || !hasHandle) {
      this.connected = false;
      COMM_EVENTS.record(
        "KEEPALIVE",
        `Refresh Connection: no active ${cfg.conn_mode} DLMS session (${label}).`,
        "WARNING"
      );
      return {
        alive: false,
        message: "Status: Disconnected — no active DLMS session to verify.",
      };
    }

    const probeCfg: ConnectionConfig = {
      ...cfg,
      timeout: Math.min(Math.max(Number(cfg.timeout) || 5, 2), 6),
    };
    const useLn = resolveEffectiveUseLogicalName(probeCfg);

    try {
      if (useLn) {
        const candidates: Array<{ classId: number; obis: string; name: string }> = [
          { classId: 8, obis: "0.0.1.0.0.255", name: "Clock" },
          { classId: 1, obis: "0.0.96.1.0.255", name: "Serial Number" },
        ];
        let lastErrCode: number | null = null;
        let lastObis = "";

        for (const target of candidates) {
          const req = buildGetRequestNormal(target.classId, target.obis, 2);
          const rxApdu = await this.exchangeApdu(probeCfg, req, "KEEPALIVE");
          const parsed = parseGetResponse(rxApdu);
          lastObis = target.obis;
          if (parsed.errorCode === 0) {
            const msg = `Status: Connected — meter responded to DLMS GET (${target.name} ${target.obis}) via ${label}.`;
            COMM_EVENTS.record("KEEPALIVE", msg, "INFO");
            return { alive: true, respondedObis: target.obis, message: msg };
          }
          lastErrCode = parsed.errorCode;
        }

        const msg = `Status: Connected — meter responded to DLMS GET (${lastObis}, DLMS code ${lastErrCode}) via ${label}.`;
        COMM_EVENTS.record("KEEPALIVE", msg, "INFO");
        return { alive: true, respondedObis: lastObis, message: msg };
      }

      // Short Name (SN) referencing
      const clockSn = this.shortNameMap.get("8:0.0.1.0.0.255");
      const serialSn = this.shortNameMap.get("1:0.0.96.1.0.255");
      const snTarget =
        clockSn !== undefined
          ? { sn: (clockSn + 8) & 0xffff, obis: "0.0.1.0.0.255" }
          : serialSn !== undefined
          ? { sn: (serialSn + 8) & 0xffff, obis: "0.0.96.1.0.255" }
          : { sn: 0xfa08, obis: "0.0.40.0.0.255" };

      const req = buildReadRequestNormal(snTarget.sn);
      const rxApdu = await this.exchangeApdu(probeCfg, req, "KEEPALIVE");
      const parsed = parseReadResponse(rxApdu);
      const detail =
        parsed.errorCode === 0
          ? `SN 0x${snTarget.sn.toString(16).toUpperCase()}`
          : `SN 0x${snTarget.sn.toString(16).toUpperCase()}, DLMS code ${parsed.errorCode}`;
      const msg = `Status: Connected — meter responded to DLMS Read (${detail}) via ${label}.`;
      COMM_EVENTS.record("KEEPALIVE", msg, "INFO");
      return { alive: true, respondedObis: snTarget.obis, detail, message: msg };
    } catch (err) {
      const reason = (err as Error).message || String(err);
      // Mark disconnected before calling disconnect so stale handles close without sending DISC
      this.connected = false;
      try {
        await this.disconnect(cfg);
      } catch {
        // ignore stale session teardown errors
      }
      const msg = `Status: Disconnected — meter did not respond via ${label}: ${reason}`;
      COMM_EVENTS.record("KEEPALIVE", msg, "ERROR");
      return { alive: false, detail: reason, message: msg };
    }
  }

  private async exchangeTcpRawFrame(
    cfg: ConnectionConfig,
    frame: Uint8Array,
    framing: "WRAPPER" | "HDLC",
    stage: string
  ): Promise<Uint8Array> {
    if (!this.tcpSessionId) {
      throw new Error("No active TCP DLMS session.");
    }
    const payload: Record<string, unknown> = {
      sessionId: this.tcpSessionId,
      frameHex: formatHex(frame).replace(/\s+/g, ""),
      timeoutMs: Math.round((Number(cfg.timeout) || 20) * 1000),
    };
    if (framing === "HDLC") {
      payload.framing = "HDLC";
    }
    const resp = await fetch("/api/dlms/exchange", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body = await resp.json();
    if (!resp.ok || !body.ok) {
      COMM_EVENTS.record(`${stage}_RX`, body.error || "TCP exchange failed.", "ERROR");
      throw new Error(body.error || "TCP exchange failed.");
    }
    return hexToBytes(body.frameHex);
  }

  private async exchangeTcpApdu(
    cfg: ConnectionConfig,
    apdu: Uint8Array,
    stage: string
  ): Promise<Uint8Array> {
    if (!this.tcpSessionId) {
      throw new Error("No active TCP DLMS session.");
    }

    if (this.activeTcpFraming === "HDLC") {
      const iFrame = buildHdlcIFrame(
        cfg.client_address,
        this.activeServerAddr,
        this.activeServerPhysical,
        this.sss,
        this.rrr,
        apdu,
        this.activeServerBytes
      );
      this.sss = (this.sss + 1) & 0x07;

      COMM_EVENTS.record(
        `${stage}_TX`,
        `TX TCP HDLC (${iFrame.length}B): ${formatSanitizedDlmsHex(iFrame, {
          spaced: true,
          stageHint: `${stage}_TX`,
        })}`,
        "INFO"
      );

      const chunks: Uint8Array[] = [];
      let txFrame = iFrame;
      while (true) {
        const rxBytes = await this.exchangeTcpRawFrame(cfg, txFrame, "HDLC", stage);
        COMM_EVENTS.record(
          `${stage}_RX`,
          `RX TCP HDLC (${rxBytes.length}B): ${formatSanitizedDlmsHex(rxBytes, {
            spaced: true,
            stageHint: `${stage}_RX`,
          })}`,
          "INFO"
        );
        const parsed = parseHdlcFrame(rxBytes);
        if (parsed.isIFrame) {
          this.rrr = (parsed.sss + 1) & 0x07;
          chunks.push(parsed.apdu);
          if (!parsed.segmented) {
            break;
          }
          txFrame = buildHdlcRr(
            cfg.client_address,
            this.activeServerAddr,
            this.activeServerPhysical,
            this.rrr,
            this.activeServerBytes
          );
        } else if (parsed.isDm) {
          throw new Error("Meter returned HDLC DM (Disconnected Mode).");
        } else {
          throw new Error(`Unexpected HDLC frame control=0x${parsed.control.toString(16)}`);
        }
      }

      const totalLen = chunks.reduce((acc, c) => acc + c.length, 0);
      const merged = new Uint8Array(totalLen);
      let offset = 0;
      for (const c of chunks) {
        merged.set(c, offset);
        offset += c.length;
      }
      return merged;
    }

    const frame = buildWrapperFrame(cfg.client_address, cfg.server_address, apdu);
    COMM_EVENTS.record(
      `${stage}_TX`,
      `TX Wrapper (${frame.length}B): ${formatSanitizedDlmsHex(frame, {
        spaced: true,
        stageHint: `${stage}_TX`,
      })}`,
      "INFO"
    );

    const rxBytes = await this.exchangeTcpRawFrame(cfg, frame, "WRAPPER", stage);
    COMM_EVENTS.record(`${stage}_RX`, `RX Wrapper (${rxBytes.length}B): ${formatHex(rxBytes)}`, "INFO");
    return parseWrapperFrame(rxBytes);
  }

  private async exchangeSerialApdu(
    cfg: ConnectionConfig,
    apdu: Uint8Array,
    stage: string
  ): Promise<Uint8Array> {
    if (!this.activeSerialTransport) {
      throw new Error("No active Optical Sonda serial session.");
    }
    const transport = this.activeSerialTransport;
    const responseTimeoutMs = Math.max(2000, (Number(cfg.timeout) || 20) * 1000);
    const overtimeMs = Math.max(500, Number(cfg.overtime_ms) || 2000);

    const iFrame = buildHdlcIFrame(
      cfg.client_address,
      this.activeServerAddr,
      this.activeServerPhysical,
      this.sss,
      this.rrr,
      apdu,
      this.activeServerBytes
    );
    this.sss = (this.sss + 1) & 0x07;

    COMM_EVENTS.record(
      `${stage}_TX`,
      `TX HDLC (${iFrame.length}B): ${formatSanitizedDlmsHex(iFrame, {
        spaced: true,
        stageHint: `${stage}_TX`,
      })}`,
      "INFO"
    );
    await transport.write(iFrame, true, `${stage} I-Frame`);

    const chunks: Uint8Array[] = [];
    while (true) {
      let rxFrame = await transport.readHdlcFrame(responseTimeoutMs, overtimeMs, `${stage}_RX`);
      if (
        rxFrame.length === iFrame.length &&
        rxFrame.every((b, idx) => b === iFrame[idx])
      ) {
        COMM_EVENTS.record(`${stage}_RX`, "Ignored half-duplex TX echo of HDLC I-frame.", "WARNING");
        rxFrame = await transport.readHdlcFrame(responseTimeoutMs, overtimeMs, `${stage}_RX`);
      }
      const parsed = parseHdlcFrame(rxFrame);
      if (parsed.isIFrame) {
        this.rrr = (parsed.sss + 1) & 0x07;
        chunks.push(parsed.apdu);
        if (!parsed.segmented) {
          break;
        }
        const rr = buildHdlcRr(
          cfg.client_address,
          this.activeServerAddr,
          this.activeServerPhysical,
          this.rrr,
          this.activeServerBytes
        );
        await transport.write(rr, true, `${stage} RR`);
      } else if (parsed.isDm) {
        throw new Error("Meter returned HDLC DM (Disconnected Mode).");
      } else {
        throw new Error(`Unexpected HDLC frame control=0x${parsed.control.toString(16)}`);
      }
    }

    const totalLen = chunks.reduce((acc, c) => acc + c.length, 0);
    const merged = new Uint8Array(totalLen);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.length;
    }
    return merged;
  }

  private async exchangeApdu(
    cfg: ConnectionConfig,
    apdu: Uint8Array,
    stage: string
  ): Promise<Uint8Array> {
    if (cfg.conn_mode === "Optical Sonda") {
      return this.exchangeSerialApdu(cfg, apdu, stage);
    }
    return this.exchangeTcpApdu(cfg, apdu, stage);
  }

  private async readShortNameRaw(
    cfg: ConnectionConfig,
    shortName: number,
    stage: string,
    label: string
  ): Promise<DecodedDlmsValue> {
    const req = buildReadRequestNormal(shortName);
    let rxApdu = await this.exchangeApdu(cfg, req, stage);
    let parsed = parseReadResponse(rxApdu);
    if (parsed.errorCode !== 0) {
      throw new Error(`DLMS returned error code ${parsed.errorCode} for ${label} (SN 0x${shortName.toString(16).toUpperCase()}).`);
    }

    const parts: Uint8Array[] = [parsed.rawDataBytes];
    let blocks = 0;
    while (parsed.isBlock && !parsed.lastBlock) {
      blocks++;
      if (blocks > 5000) throw new Error("Too many response blocks.");
      const nextReq = buildReadRequestNextBlock(parsed.blockNumber);
      rxApdu = await this.exchangeApdu(cfg, nextReq, stage);
      parsed = parseReadResponse(rxApdu);
      if (parsed.errorCode !== 0) {
        throw new Error(`DLMS block error code ${parsed.errorCode}.`);
      }
      parts.push(parsed.rawDataBytes);
    }

    const total = parts.reduce((sum, p) => sum + p.length, 0);
    const fullData = new Uint8Array(total);
    let off = 0;
    for (const p of parts) {
      fullData.set(p, off);
      off += p.length;
    }

    const { value } = decodeAxdrValue(fullData, 0);
    const desc = describeDlmsValue(value);
    COMM_EVENTS.record(
      stage,
      `Read SN OK [${label} @ 0x${shortName.toString(16).toUpperCase()}]: type=${desc.dataType}, raw=${desc.raw}`,
      "INFO"
    );
    return value;
  }

  async readAttributeRaw(
    cfg: ConnectionConfig,
    classId: number,
    obis: string,
    attrIndex: number
  ): Promise<DecodedDlmsValue> {
    if (!this.connected) {
      throw new Error(formatStagedErrorMessage("Data Reading", "No active DLMS session. Connect to the meter first."));
    }

    try {
      if (!resolveEffectiveUseLogicalName(cfg)) {
        if (this.shortNameMap.size === 0) {
          await this.loadAssociationView(cfg);
        }
        const baseName = this.shortNameMap.get(`${classId}:${obis}`);
        if (baseName === undefined) {
          throw new Error(
            `Short Name base_name not found in Association SN for Class ${classId} OBIS ${obis}.`
          );
        }
        const sn = (baseName + (attrIndex - 1) * 8) & 0xffff;
        return await this.readShortNameRaw(cfg, sn, "DLMS_GET", `${obis} attr ${attrIndex}`);
      }

      const req = buildGetRequestNormal(classId, obis, attrIndex);
      let rxApdu = await this.exchangeApdu(cfg, req, "DLMS_GET");
      let parsed = parseGetResponse(rxApdu);
      if (parsed.errorCode !== 0) {
        throw new Error(`DLMS returned error code ${parsed.errorCode} for ${obis} attr ${attrIndex}.`);
      }

      const parts: Uint8Array[] = [parsed.rawDataBytes];
      let blocks = 0;
      while (parsed.isBlock && !parsed.lastBlock) {
        blocks++;
        if (blocks > 5000) throw new Error("Too many response blocks.");
        const nextReq = buildGetRequestNext(parsed.blockNumber);
        rxApdu = await this.exchangeApdu(cfg, nextReq, "DLMS_GET");
        parsed = parseGetResponse(rxApdu);
        if (parsed.errorCode !== 0) {
          throw new Error(`DLMS block error code ${parsed.errorCode}.`);
        }
        parts.push(parsed.rawDataBytes);
      }

      const total = parts.reduce((sum, p) => sum + p.length, 0);
      const fullData = new Uint8Array(total);
      let off = 0;
      for (const p of parts) {
        fullData.set(p, off);
        off += p.length;
      }

      const { value } = decodeAxdrValue(fullData, 0);
      const desc = describeDlmsValue(value);
      COMM_EVENTS.record(
        "DLMS_GET",
        `Read OK [${obis} attr ${attrIndex}]: type=${desc.dataType}, raw=${desc.raw}`,
        "INFO"
      );
      return value;
    } catch (err) {
      const msg = (err as Error).message || String(err);
      const stage = classifyDlmsFailureStage(msg, "Data Reading");
      throw new Error(formatStagedErrorMessage(stage, msg));
    }
  }

  /**
   * Additive cancellable multi-block GET helper for Billing Profile reads.
   * Checks AbortSignal only between complete APDU exchanges so HDLC/TCP framing stays intact.
   */
  async executeGetRequestWithBlocks(
    cfg: ConnectionConfig,
    initialReqApdu: Uint8Array,
    stage = "BILLING_GET",
    options?: {
      signal?: AbortSignal;
      onBlock?: (info: { blockNumber: number; bytesLoaded: number }) => void;
    }
  ): Promise<{ errorCode: number; fullData: Uint8Array; blocksRead: number }> {
    if (!this.connected) {
      throw new Error("No active DLMS session. Connect to the meter first.");
    }
    if (options?.signal?.aborted) {
      throw new Error("Reading stopped by user.");
    }

    let rxApdu = await this.exchangeApdu(cfg, initialReqApdu, stage);
    let parsed = parseGetResponse(rxApdu);
    if (parsed.errorCode !== 0) {
      return {
        errorCode: parsed.errorCode,
        fullData: new Uint8Array(0),
        blocksRead: 0,
      };
    }

    const parts: Uint8Array[] = [parsed.rawDataBytes];
    let bytesLoaded = parsed.rawDataBytes.length;
    let blocksRead = 1;
    options?.onBlock?.({ blockNumber: parsed.blockNumber || 1, bytesLoaded });

    while (parsed.isBlock && !parsed.lastBlock) {
      if (options?.signal?.aborted) {
        throw new Error("Reading stopped by user.");
      }
      if (blocksRead >= 5000) {
        throw new Error("Too many response blocks.");
      }
      const nextReq = buildGetRequestNext(parsed.blockNumber);
      rxApdu = await this.exchangeApdu(cfg, nextReq, stage);
      parsed = parseGetResponse(rxApdu);
      if (parsed.errorCode !== 0) {
        return {
          errorCode: parsed.errorCode,
          fullData: new Uint8Array(0),
          blocksRead,
        };
      }
      parts.push(parsed.rawDataBytes);
      bytesLoaded += parsed.rawDataBytes.length;
      blocksRead++;
      options?.onBlock?.({ blockNumber: parsed.blockNumber || blocksRead, bytesLoaded });
    }

    const total = parts.reduce((sum, p) => sum + p.length, 0);
    const fullData = new Uint8Array(total);
    let off = 0;
    for (const p of parts) {
      fullData.set(p, off);
      off += p.length;
    }

    return { errorCode: 0, fullData, blocksRead };
  }

  async loadAssociationView(cfg: ConnectionConfig): Promise<CosemObjectEntry[]> {
    try {
      if (!resolveEffectiveUseLogicalName(cfg)) {
        COMM_EVENTS.record("CATALOG", "Requesting Association SN View (0xFA08)...", "INFO");
        const decoded = await this.readShortNameRaw(cfg, 0xfa08, "CATALOG", "Association SN 0xFA08");
        const snObjects = parseAssociationSnView(decoded);
        if (snObjects.length === 0) {
          throw new Error("Association View (SN 0xFA08) returned no COSEM objects.");
        }
        this.shortNameMap.clear();
        for (const obj of snObjects) {
          this.shortNameMap.set(`${obj.class_id}:${obj.logical_name}`, obj.base_name);
        }
        COMM_EVENTS.record(
          "CATALOG",
          `Association SN View loaded: ${snObjects.length} objects.`,
          "INFO"
        );
        return snObjects;
      }

      COMM_EVENTS.record("CATALOG", "Requesting Association View (0.0.40.0.0.255 attr 2)...", "INFO");
      const decoded = await this.readAttributeRaw(cfg, 15, "0.0.40.0.0.255", 2);
      const objects = parseAssociationView(decoded);
      if (objects.length === 0) {
        throw new Error("Association View returned no COSEM objects.");
      }
      COMM_EVENTS.record("CATALOG", `Association View loaded: ${objects.length} objects.`, "INFO");
      return objects;
    } catch (err) {
      const msg = (err as Error).message || String(err);
      const stage = classifyDlmsFailureStage(msg, "Association View");
      throw new Error(formatStagedErrorMessage(stage, msg));
    }
  }

  async readProfileGeneric(
    cfg: ConnectionConfig,
    obis: string,
    options: {
      readMode?: ProfileReadMode;
      fromTime?: string;
      toTime?: string;
      fromEntry?: number;
      toEntry?: number;
      entryLimit?: number;
    },
    resolveLabel: (code: string) => string
  ): Promise<{
    headers: string[];
    rawColObis: string[];
    rows: string[][];
    capturePeriodSec: number | null;
    entriesInUse: number | null;
    profileEntries: number | null;
  }> {
    if (!this.connected) {
      throw new Error("No active DLMS session. Connect to the meter first.");
    }

    const rawColObis: string[] = [];
    let headers: string[] = [];
    const colScalers: Array<{ scale: number; unit: string }> = [];

    // 1. Capture Objects (Attr 3) + Scaler/Unit lookup for Register/Demand columns
    try {
      const capVal = await this.readAttributeRaw(cfg, 7, obis, 3);
      if (capVal && typeof capVal === "object" && "items" in capVal) {
        for (const item of capVal.items) {
          if (item && typeof item === "object" && "items" in item && item.items.length >= 2) {
            const clsId = Number(item.items[0]) || 0;
            const lnVal = item.items[1];
            const ln =
              lnVal instanceof Uint8Array
                ? Array.from(lnVal).join(".")
                : formatMeterValue(lnVal);
            rawColObis.push(ln);

            let scale = 1;
            let unitLabel = "";
            if ([3, 4, 5].includes(clsId) && ln) {
              try {
                const suVal = await this.readAttributeRaw(cfg, clsId, ln, 3);
                if (suVal && typeof suVal === "object" && "items" in suVal && suVal.items.length >= 2) {
                  const exp = Number(suVal.items[0]);
                  const unitNode = suVal.items[1];
                  const unitEnum =
                    unitNode && typeof unitNode === "object" && "value" in unitNode
                      ? Number(unitNode.value)
                      : Number(unitNode);
                  const baseUnit = DLMS_UNIT_LABELS[unitEnum] ?? "";
                  if (Number.isFinite(exp)) {
                    // Convert Wh/varh/W with k-prefix nicely when matching standard meter display
                    if ((baseUnit === "Wh" || baseUnit === "varh" || baseUnit === "W") && exp >= -3) {
                      scale = Math.pow(10, exp - 3);
                      unitLabel = `k${baseUnit}`;
                    } else {
                      scale = Math.pow(10, exp);
                      unitLabel = baseUnit;
                    }
                  } else {
                    unitLabel = baseUnit;
                  }
                }
              } catch {
                // optional scaler_unit
              }
            }
            colScalers.push({ scale, unit: unitLabel });
            const baseName = resolveLabel(ln);
            headers.push(unitLabel ? `${baseName} (${unitLabel})` : baseName);
          }
        }
      }
    } catch (err) {
      COMM_EVENTS.record(
        "PROFILE_GET",
        `Capture objects (Attr 3) skipped: ${(err as Error).message}`,
        "WARNING"
      );
    }

    // 2. Read Capture Period (Attr 4), Entries in Use (Attr 7), Profile Entries (Attr 8)
    let capturePeriodSec: number | null = null;
    try {
      const cp = await this.readAttributeRaw(cfg, 7, obis, 4);
      if (typeof cp === "number" && Number.isFinite(cp)) capturePeriodSec = cp;
    } catch {
      capturePeriodSec = null;
    }

    let entriesInUse: number | null = null;
    try {
      const cntVal = await this.readAttributeRaw(cfg, 7, obis, 7);
      const n = Number(cntVal);
      if (Number.isFinite(n)) entriesInUse = n;
    } catch {
      entriesInUse = null;
    }

    let profileEntries: number | null = null;
    try {
      const pe = await this.readAttributeRaw(cfg, 7, obis, 8);
      const n = Number(pe);
      if (Number.isFinite(n)) profileEntries = n;
    } catch {
      profileEntries = null;
    }

    // 3. Build GET request based on selection mode
    const mode = options.readMode ?? "entry";
    let req: Uint8Array;
    if (mode === "time" && options.fromTime && options.toTime) {
      const clockObis = rawColObis.find((c) => c === "0.0.1.0.0.255") ?? "0.0.1.0.0.255";
      req = buildGetRequestWithRangeSelection(7, obis, 2, options.fromTime, options.toTime, clockObis);
    } else if (mode === "entry") {
      if (
        options.fromEntry &&
        options.toEntry &&
        options.fromEntry >= 1 &&
        options.toEntry >= options.fromEntry
      ) {
        req = buildGetRequestWithEntrySelection(7, obis, 2, options.fromEntry, options.toEntry);
      } else if (options.entryLimit && options.entryLimit > 0 && entriesInUse && entriesInUse > 0) {
        const count = Math.min(options.entryLimit, entriesInUse);
        const startIndex = Math.max(1, entriesInUse - count + 1);
        req = buildGetRequestWithEntrySelection(7, obis, 2, startIndex, entriesInUse);
      } else {
        req = buildGetRequestNormal(7, obis, 2);
      }
    } else {
      req = buildGetRequestNormal(7, obis, 2);
    }

    let rxApdu = await this.exchangeApdu(cfg, req, "PROFILE_GET");
    let parsed = parseGetResponse(rxApdu);
    if (parsed.errorCode !== 0) {
      throw new Error(`Profile Generic read failed with DLMS error ${parsed.errorCode}.`);
    }

    const parts: Uint8Array[] = [parsed.rawDataBytes];
    let blocks = 0;
    while (parsed.isBlock && !parsed.lastBlock) {
      blocks++;
      if (blocks > 5000) throw new Error("Too many profile response blocks.");
      const nextReq = buildGetRequestNext(parsed.blockNumber);
      rxApdu = await this.exchangeApdu(cfg, nextReq, "PROFILE_GET");
      parsed = parseGetResponse(rxApdu);
      if (parsed.errorCode !== 0) {
        throw new Error(`Profile block read failed with DLMS error ${parsed.errorCode}.`);
      }
      parts.push(parsed.rawDataBytes);
    }

    const total = parts.reduce((sum, p) => sum + p.length, 0);
    const fullData = new Uint8Array(total);
    let off = 0;
    for (const p of parts) {
      fullData.set(p, off);
      off += p.length;
    }

    const formatProfileCell = (val: DecodedDlmsValue, colIdx: number): string => {
      const colObis = rawColObis[colIdx] ?? "";
      const isStatusCol = colObis.startsWith("0.0.96.10.");
      if (isStatusCol) {
        if (val === null || val === 0 || val === "0") return "null";
        if (typeof val === "number") {
          const flags: string[] = [];
          if (val & 0x80) flags.push("Critical error");
          if (val & 0x20) flags.push("Clock invalid");
          if (val & 0x04) flags.push("Clock adjusted");
          if (val & 0x01 || val & 0x10) flags.push("Power down");
          return flags.length > 0 ? `[${flags.join(", ")}]` : `0x${val.toString(16).toUpperCase()}`;
        }
        if (val && typeof val === "object" && "bits" in val) {
          if (!val.bits.includes("1")) return "null";
          return `[${val.bits}]`;
        }
      }

      if (val === null) return "null";

      // Format Clock column nicely (DD/MM/YYYY HH:mm:ss)
      const str = formatMeterValue(val);
      if (colObis === "0.0.1.0.0.255") {
        const m = str.match(/^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}:\d{2}:\d{2})$/);
        if (m) return `${m[3]}/${m[2]}/${m[1]} ${m[4]}`;
      }

      const scaler = colScalers[colIdx];
      if (scaler && typeof val === "number" && scaler.scale !== 1) {
        const scaled = val * scaler.scale;
        const clean = scaled.toFixed(4).replace(/\.?0+$/, "");
        return clean === "" || clean === "-0" ? "0" : clean;
      }
      return str;
    };

    const { value: decodedRows } = decodeAxdrValue(fullData, 0);
    const rows: string[][] = [];
    let maxCols = headers.length;

    if (decodedRows && typeof decodedRows === "object" && "items" in decodedRows) {
      for (const rowNode of decodedRows.items) {
        let cells: string[];
        if (rowNode && typeof rowNode === "object" && "items" in rowNode) {
          cells = rowNode.items.map((c, idx) => formatProfileCell(c, idx));
        } else {
          cells = [formatProfileCell(rowNode, 0)];
        }
        maxCols = Math.max(maxCols, cells.length);
        rows.push(cells);
      }
    }

    if (headers.length === 0) {
      headers = Array.from({ length: maxCols }, (_, i) => `Column ${i + 1}`);
    } else if (headers.length < maxCols) {
      for (let i = headers.length; i < maxCols; i++) {
        headers.push(`Column ${i + 1}`);
        rawColObis.push("");
      }
    }

    const normalizedRows = rows.map((r) => {
      const padded = [...r];
      while (padded.length < headers.length) padded.push("");
      return padded;
    });

    COMM_EVENTS.record(
      "PROFILE_GET",
      `Profile Generic ${obis} complete: ${normalizedRows.length} row(s), ${headers.length} col(s).`,
      "INFO"
    );

    return {
      headers,
      rawColObis,
      rows: normalizedRows,
      capturePeriodSec,
      entriesInUse,
      profileEntries,
    };
  }
}
