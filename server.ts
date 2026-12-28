import express from "express";
import fs from "fs";
import net from "net";
import path from "path";
import crypto from "crypto";
import { execFile } from "child_process";
import {
  BridgeCodedError,
  closeAllSerialSessions,
  closeSerialSession,
  getRecentBridgeDiagnostics,
  getSerialSession,
  listLocalSerialPorts,
  openManagedSerialPort,
  runBridgeSelfTest,
  sendSerialWorkerCommand,
  validateBaudRate,
  validateDataBits,
  validateParity,
} from "./src/server/comBridge";
import { DEFAULT_MEASUREMENTS, normalizeAuthMode } from "./src/dlms/constants";
import { sanitizeStoredProfileList } from "./src/dlms/commProfile";

const PORT = Number(process.env.PORT) || 3000;
const ROOT_DIR = process.env.ABUVIEW_ROOT_DIR
  ? path.resolve(process.env.ABUVIEW_ROOT_DIR)
  : process.cwd();
const DATA_DIR = path.resolve(ROOT_DIR, "data");

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DEFAULT_MEASUREMENTS_FILE = path.resolve(DATA_DIR, "measurements_config.json");
if (!fs.existsSync(DEFAULT_MEASUREMENTS_FILE)) {
  fs.writeFileSync(
    DEFAULT_MEASUREMENTS_FILE,
    JSON.stringify(DEFAULT_MEASUREMENTS, null, 2),
    "utf-8"
  );
}

const ALLOWED_STORES = new Set([
  "connection_config",
  "comm_profiles",
  "obis_labels",
  "objects_cache",
  "meter_info_config",
  "billing_config",
  "measurements_config",
  "meters_inventory",
]);

function resolveSafeStorePath(storeName: string): string {
  if (!ALLOWED_STORES.has(storeName)) {
    throw new Error("Unsupported configuration store.");
  }
  const target = path.resolve(DATA_DIR, `${storeName}.json`);
  if (!target.startsWith(DATA_DIR + path.sep)) {
    throw new Error("Invalid store path.");
  }
  return target;
}

function readJsonStore<T>(storeName: string, fallback: T): T {
  const filePath = resolveSafeStorePath(storeName);
  if (!fs.existsSync(filePath)) return fallback;
  try {
    const raw = fs.readFileSync(filePath, "utf-8");
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJsonStore(storeName: string, data: unknown): void {
  const filePath = resolveSafeStorePath(storeName);
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf-8");
}

function validateMeterEndpoint(hostRaw: unknown, portRaw: unknown): { host: string; port: number } {
  if (typeof hostRaw !== "string") {
    throw new Error("Meter IP/host must be a string.");
  }
  const host = hostRaw.trim();
  if (!host || host.length > 255 || /[\s\r\n\0\/\\]/.test(host)) {
    throw new Error("Invalid meter IP or hostname.");
  }
  const lower = host.toLowerCase();
  if (
    lower === "169.254.169.254" ||
    lower === "metadata.google.internal" ||
    lower === "metadata" ||
    lower.startsWith("169.254.")
  ) {
    throw new Error("Link-local metadata addresses are blocked.");
  }

  const port = Number(portRaw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("TCP port must be an integer between 1 and 65535.");
  }
  return { host, port };
}

interface TcpSession {
  id: string;
  socket: net.Socket;
  host: string;
  port: number;
  buffer: Buffer;
  lastUsed: number;
}

const tcpSessions = new Map<string, TcpSession>();

setInterval(() => {
  const now = Date.now();
  for (const [id, session] of tcpSessions.entries()) {
    if (now - session.lastUsed > 10 * 60 * 1000 || session.socket.destroyed) {
      try {
        session.socket.destroy();
      } catch {
        // ignore
      }
      tcpSessions.delete(id);
    }
  }
}, 60 * 1000).unref();

// Local Serial Port Bridge is managed by ./src/server/comBridge.ts
// using external script ./bridge/serial_bridge.ps1 (no -EncodedCommand).

function openTcpSocket(host: string, port: number, timeoutMs: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        socket.destroy();
        reject(new Error(`TCP connection to ${host}:${port} timed out after ${timeoutMs} ms.`));
      }
    }, timeoutMs);

    socket.once("connect", () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        socket.setNoDelay(true);
        resolve(socket);
      }
    });

    socket.once("error", (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        reject(err);
      }
    });
  });
}

function readWrapperFrameFromSession(session: TcpSession, timeoutMs: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      session.socket.off("data", onData);
      session.socket.off("error", onError);
      session.socket.off("close", onClose);
    };

    const tryParse = () => {
      if (session.buffer.length < 8) return false;
      if (session.buffer[0] !== 0x00 || session.buffer[1] !== 0x01) {
        settled = true;
        cleanup();
        reject(
          new Error(
            `Invalid DLMS Wrapper header: ${session.buffer.subarray(0, 8).toString("hex").toUpperCase()}`
          )
        );
        return true;
      }
      const payloadLen = session.buffer.readUInt16BE(6);
      if (payloadLen <= 0 || payloadLen > 65535) {
        settled = true;
        cleanup();
        reject(new Error(`Invalid DLMS Wrapper payload length (${payloadLen}).`));
        return true;
      }
      const totalLen = 8 + payloadLen;
      if (session.buffer.length >= totalLen) {
        const frame = Buffer.from(session.buffer.subarray(0, totalLen));
        session.buffer = Buffer.from(session.buffer.subarray(totalLen));
        settled = true;
        cleanup();
        resolve(frame);
        return true;
      }
      return false;
    };

    const onData = (chunk: Buffer) => {
      session.buffer = Buffer.concat([session.buffer, chunk]);
      tryParse();
    };

    const onError = (err: Error) => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(err);
      }
    };

    const onClose = () => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(new Error("Meter closed the TCP connection."));
      }
    };

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(new Error(`Timed out waiting for DLMS Wrapper response (${timeoutMs} ms).`));
      }
    }, timeoutMs);

    if (tryParse()) return;
    session.socket.on("data", onData);
    session.socket.on("error", onError);
    session.socket.on("close", onClose);
  });
}

function readHdlcFrameFromTcpSession(session: TcpSession, timeoutMs: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      session.socket.off("data", onData);
      session.socket.off("error", onError);
      session.socket.off("close", onClose);
    };

    const tryParse = () => {
      while (session.buffer.length > 0) {
        const startIdx = session.buffer.indexOf(0x7e);
        if (startIdx < 0) {
          session.buffer = Buffer.alloc(0);
          return false;
        }
        if (startIdx > 0) {
          session.buffer = Buffer.from(session.buffer.subarray(startIdx));
        }
        // Skip duplicate consecutive 0x7E inter-frame flags
        if (session.buffer.length >= 2 && session.buffer[1] === 0x7e) {
          session.buffer = Buffer.from(session.buffer.subarray(1));
          continue;
        }
        if (session.buffer.length < 3) return false;
        if ((session.buffer[1] & 0xf0) !== 0xa0) {
          session.buffer = Buffer.from(session.buffer.subarray(1));
          continue;
        }
        const declaredLen = ((session.buffer[1] & 0x07) << 8) | session.buffer[2];
        if (declaredLen < 5) {
          settled = true;
          cleanup();
          reject(new Error(`Invalid HDLC over TCP frame length (${declaredLen}).`));
          return true;
        }
        const totalLen = 2 + declaredLen;
        if (session.buffer.length < totalLen) return false;
        if (session.buffer[totalLen - 1] !== 0x7e) {
          settled = true;
          cleanup();
          reject(new Error("HDLC over TCP frame missing closing 0x7E flag."));
          return true;
        }
        const frame = Buffer.from(session.buffer.subarray(0, totalLen));
        session.buffer = Buffer.from(session.buffer.subarray(totalLen));
        settled = true;
        cleanup();
        resolve(frame);
        return true;
      }
      return false;
    };

    const onData = (chunk: Buffer) => {
      session.buffer = Buffer.concat([session.buffer, chunk]);
      tryParse();
    };

    const onError = (err: Error) => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(err);
      }
    };

    const onClose = () => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(new Error("Meter closed the TCP connection."));
      }
    };

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(new Error(`Timed out waiting for DLMS HDLC-over-TCP response (${timeoutMs} ms).`));
      }
    }, timeoutMs);

    if (tryParse()) return;
    session.socket.on("data", onData);
    session.socket.on("error", onError);
    session.socket.on("close", onClose);
  });
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: "2mb" }));

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true, service: "abuview-meter-manager", version: "1.10.0" });
  });

  // Local Serial Port Bridge Endpoints (Windows COM ports) & Optical Sonda Status
  app.get("/api/optical/status", async (_req, res) => {
    const result = await listLocalSerialPorts(ROOT_DIR);
    res.json({
      ok: true,
      phase: "phase-1",
      platform: process.platform,
      localBridgeSupported: result.localBridgeSupported,
      ports: result.ports,
      futureAgentIntegration: "Planned for Phase 2 (browser-to-USB / Local Agent)",
      message: result.localBridgeSupported
        ? "Windows Local COM Bridge is available for Optical Sonda."
        : "Local COM Bridge is unavailable on this host; browser Web Serial or Phase-2 Local Agent is required for physical Optical Sonda USB probes.",
    });
  });

  app.get("/api/serial/ports", async (_req, res) => {
    const result = await listLocalSerialPorts(ROOT_DIR);
    res.json({ ok: true, ...result });
  });

  app.get("/api/serial/diagnostics", (_req, res) => {
    res.json({ ok: true, diagnostics: getRecentBridgeDiagnostics() });
  });

  app.post("/api/serial/self-test", async (req, res) => {
    try {
      const report = await runBridgeSelfTest({
        portName: req.body?.portName ? String(req.body.portName) : "COM6",
        testOpenPort: req.body?.testOpenPort !== false,
        rootDir: ROOT_DIR,
      });
      res.json(report);
    } catch (err) {
      res.status(400).json({ ok: false, error: (err as Error).message });
    }
  });

  app.post("/api/serial/open", async (req, res) => {
    try {
      const { session, portName, portConfig } = await openManagedSerialPort({
        portName: req.body?.portName,
        baudRate: req.body?.baudRate ?? 300,
        dataBits: req.body?.dataBits ?? 7,
        parity: req.body?.parity ?? "even",
        rootDir: ROOT_DIR,
      });
      res.json({
        ok: true,
        sessionId: session.id,
        portName,
        pid: session.pid,
        startupMethod: session.diagnostics.startupMethod,
        portConfig,
      });
    } catch (err) {
      if (err instanceof BridgeCodedError) {
        res.status(err.errorCode === "COM_PORT_NOT_FOUND" ? 404 : 502).json({
          ok: false,
          errorCode: err.errorCode,
          error: err.message,
          diagnostics: err.diagnostics ?? null,
        });
        return;
      }
      const e = err as NodeJS.ErrnoException;
      const errMsg = e.message || String(e);
      res.status(502).json({
        ok: false,
        errorCode: "BRIDGE_PROCESS_START_FAILURE",
        error: `Local COM Bridge Spawn Error: ${errMsg}${e.code ? ` (code: ${e.code})` : ""}`,
      });
    }
  });

  app.post("/api/serial/state", async (req, res) => {
    const session = getSerialSession(String(req.body?.sessionId || ""));
    if (!session || session.closed) {
      res.status(404).json({
        ok: false,
        errorCode: "BRIDGE_NOT_READY",
        error: "Serial session is not active.",
      });
      return;
    }
    try {
      const resp = await sendSerialWorkerCommand<{
        checkedAt?: string;
        portState?: Record<string, unknown>;
      }>(session, { cmd: "GET_PORT_STATE" }, 4000);
      res.json({
        ok: true,
        checkedAt: resp.checkedAt,
        portState: resp.portState ?? null,
      });
    } catch (err) {
      const code = err instanceof BridgeCodedError ? err.errorCode : "COM_PORT_OPEN_FAILURE";
      res.status(502).json({ ok: false, errorCode: code, error: (err as Error).message });
    }
  });

  app.post("/api/serial/config", async (req, res) => {
    const session = getSerialSession(String(req.body?.sessionId || ""));
    if (!session || session.closed) {
      res.status(404).json({
        ok: false,
        errorCode: "BRIDGE_NOT_READY",
        error: "Serial session is not active.",
      });
      return;
    }
    try {
      const baudRate = validateBaudRate(req.body?.baudRate ?? 9600);
      const dataBits = validateDataBits(req.body?.dataBits ?? 8);
      const parity = validateParity(req.body?.parity ?? "none");
      const drainBefore = Boolean(req.body?.drainBefore);
      const drainAfter = Boolean(req.body?.drainAfter);
      const resp = await sendSerialWorkerCommand<{
        drainedHex?: string;
        appliedBaudRate?: number;
        appliedDataBits?: number;
        appliedParity?: string;
        appliedStopBits?: string;
        handshake?: string;
        dtrEnable?: boolean;
        rtsEnable?: boolean;
        isOpen?: boolean;
        configuredAt?: string;
        portState?: Record<string, unknown>;
      }>(
        session,
        { cmd: "CONFIG", baudRate, dataBits, parity, drainBefore, drainAfter },
        6000
      );
      res.json({
        ok: true,
        drainedHex: resp.drainedHex || "",
        appliedBaudRate: resp.appliedBaudRate ?? baudRate,
        appliedDataBits: resp.appliedDataBits ?? dataBits,
        appliedParity: resp.appliedParity ?? parity,
        appliedStopBits: resp.appliedStopBits ?? "One",
        handshake: resp.handshake ?? "None",
        dtrEnable: resp.dtrEnable ?? true,
        rtsEnable: resp.rtsEnable ?? true,
        isOpen: resp.isOpen ?? true,
        configuredAt: resp.configuredAt,
        portState: resp.portState ?? null,
      });
    } catch (err) {
      const code =
        err instanceof BridgeCodedError ? err.errorCode : "SERIAL_RECONFIGURATION_FAILURE";
      res.status(502).json({ ok: false, errorCode: code, error: (err as Error).message });
    }
  });

  app.post("/api/serial/drain", async (req, res) => {
    const session = getSerialSession(String(req.body?.sessionId || ""));
    if (!session || session.closed) {
      res.status(404).json({
        ok: false,
        errorCode: "BRIDGE_NOT_READY",
        error: "Serial session is not active.",
      });
      return;
    }
    try {
      const resp = await sendSerialWorkerCommand<{ drainedHex?: string }>(
        session,
        { cmd: "DRAIN" },
        4000
      );
      res.json({ ok: true, drainedHex: resp.drainedHex || "" });
    } catch (err) {
      const code = err instanceof BridgeCodedError ? err.errorCode : "BRIDGE_NOT_READY";
      res.status(502).json({ ok: false, errorCode: code, error: (err as Error).message });
    }
  });

  app.post("/api/serial/write", async (req, res) => {
    const session = getSerialSession(String(req.body?.sessionId || ""));
    if (!session || session.closed) {
      res.status(404).json({
        ok: false,
        errorCode: "BRIDGE_NOT_READY",
        error: "Serial session is not active.",
      });
      return;
    }
    try {
      const hex = String(req.body?.hex || "").replace(/[^0-9a-fA-F]/g, "");
      if (!hex || hex.length % 2 !== 0 || hex.length > 65536) {
        res
          .status(400)
          .json({ ok: false, errorCode: "SERIAL_TX_FAILURE", error: "Invalid serial write hex payload." });
        return;
      }
      const waitWireDrain = Boolean(req.body?.waitWireDrain);
      const resp = await sendSerialWorkerCommand<Record<string, unknown>>(
        session,
        { cmd: "WRITE", hex, waitWireDrain },
        8000
      );
      res.json({
        ok: true,
        portName: resp.portName,
        txRequestedAt: resp.txRequestedAt,
        txStartedAt: resp.txStartedAt,
        txCompletedAt: resp.txCompletedAt,
        txFlushedAt: resp.txFlushedAt,
        bytesRequested: resp.bytesRequested ?? hex.length / 2,
        bytesAccepted: resp.bytesAccepted ?? hex.length / 2,
        bytesToWriteBefore: resp.bytesToWriteBefore ?? 0,
        bytesToWriteAfter: resp.bytesToWriteAfter ?? 0,
        bytesToReadAfter: resp.bytesToReadAfter ?? 0,
        flushed: resp.flushed ?? true,
        wireTimeMs: resp.wireTimeMs ?? 0,
        elapsedMs: resp.elapsedMs ?? 0,
        baudRate: resp.baudRate,
        dataBits: resp.dataBits,
        parity: resp.parity,
        handshake: resp.handshake,
        dtrEnable: resp.dtrEnable,
        rtsEnable: resp.rtsEnable,
        ctsHolding: resp.ctsHolding,
        dsrHolding: resp.dsrHolding,
        isOpen: resp.isOpen,
      });
    } catch (err) {
      const code = err instanceof BridgeCodedError ? err.errorCode : "SERIAL_TX_FAILURE";
      res.status(502).json({ ok: false, errorCode: code, error: (err as Error).message });
    }
  });

  app.post("/api/serial/read-line", async (req, res) => {
    const session = getSerialSession(String(req.body?.sessionId || ""));
    if (!session || session.closed) {
      res.status(404).json({
        ok: false,
        errorCode: "BRIDGE_NOT_READY",
        error: "Serial session is not active.",
      });
      return;
    }
    try {
      const timeoutMs = Math.min(10000, Math.max(100, Number(req.body?.timeoutMs) || 2000));
      const resp = await sendSerialWorkerCommand<{ hex?: string }>(
        session,
        { cmd: "READ_LINE", timeoutMs },
        timeoutMs + 3000
      );
      res.json({ ok: true, hex: resp.hex || "" });
    } catch (err) {
      const code = err instanceof BridgeCodedError ? err.errorCode : "BRIDGE_NOT_READY";
      res.status(502).json({ ok: false, errorCode: code, error: (err as Error).message });
    }
  });

  app.post("/api/serial/read-hdlc", async (req, res) => {
    const session = getSerialSession(String(req.body?.sessionId || ""));
    if (!session || session.closed) {
      res.status(404).json({
        ok: false,
        errorCode: "BRIDGE_NOT_READY",
        error: "Serial session is not active.",
      });
      return;
    }
    try {
      const timeoutMs = Math.min(60000, Math.max(500, Number(req.body?.timeoutMs) || 4000));
      const overtimeMs = Math.min(15000, Math.max(500, Number(req.body?.overtimeMs) || 2000));
      const resp = await sendSerialWorkerCommand<{
        frameHex?: string;
        preambleHex?: string;
        rawRxHex?: string;
        bytesReceived?: number;
        rxStartedAt?: string;
        firstByteAt?: string | null;
        rxCompletedAt?: string;
        elapsedMs?: number;
        rxBufferBytesAtStart?: number;
        activePortSettings?: Record<string, unknown>;
      }>(
        session,
        { cmd: "READ_HDLC", timeoutMs, overtimeMs },
        timeoutMs + overtimeMs + 3000
      );
      res.json({
        ok: true,
        frameHex: resp.frameHex || "",
        preambleHex: resp.preambleHex || "",
        rawRxHex: resp.rawRxHex || "",
        bytesReceived: resp.bytesReceived ?? 0,
        rxStartedAt: resp.rxStartedAt ?? null,
        firstByteAt: resp.firstByteAt ?? null,
        rxCompletedAt: resp.rxCompletedAt ?? null,
        elapsedMs: resp.elapsedMs ?? 0,
        rxBufferBytesAtStart: resp.rxBufferBytesAtStart ?? 0,
        activePortSettings: resp.activePortSettings ?? null,
      });
    } catch (err) {
      const code = err instanceof BridgeCodedError ? err.errorCode : "HDLC_UA_TIMEOUT";
      const data = err instanceof BridgeCodedError ? err.responseData : undefined;
      res.status(502).json({
        ok: false,
        errorCode: code,
        error: (err as Error).message,
        preambleHex: data?.preambleHex ?? "",
        rawRxHex: data?.rawRxHex ?? "",
        bytesReceived: data?.bytesReceived ?? 0,
        rxStartedAt: data?.rxStartedAt ?? null,
        firstByteAt: data?.firstByteAt ?? null,
        rxCompletedAt: data?.rxCompletedAt ?? null,
        elapsedMs: data?.elapsedMs ?? 0,
        rxBufferBytesAtStart: data?.rxBufferBytesAtStart ?? 0,
        activePortSettings: data?.activePortSettings ?? null,
      });
    }
  });

  app.post("/api/serial/close", async (req, res) => {
    const session = getSerialSession(String(req.body?.sessionId || ""));
    if (session) {
      await closeSerialSession(session);
    }
    res.json({ ok: true });
  });

  // Config & Inventory JSON Stores
  app.get("/api/config/:store", (req, res) => {
    try {
      const store = req.params.store;
      const data = readJsonStore(store, null);
      if (store === "connection_config" && data && typeof data === "object") {
        const sanitized = { ...(data as Record<string, unknown>) };
        sanitized.auth_mode = normalizeAuthMode(sanitized.auth_mode, "NONE");
        delete sanitized.lls_password;
        delete sanitized.password;
        res.json({ ok: true, data: sanitized });
        return;
      }
      if (store === "comm_profiles") {
        res.json({ ok: true, data: sanitizeStoredProfileList(data) });
        return;
      }
      res.json({ ok: true, data });
    } catch (err) {
      res.status(400).json({ ok: false, error: (err as Error).message });
    }
  });

  app.put("/api/config/:store", (req, res) => {
    try {
      const store = req.params.store;
      const payload = req.body?.data;
      if (store === "connection_config" && payload && typeof payload === "object") {
        // Ensure sensitive password is never persisted
        const sanitized = { ...(payload as Record<string, unknown>) };
        sanitized.auth_mode = normalizeAuthMode(sanitized.auth_mode, "NONE");
        delete sanitized.lls_password;
        delete sanitized.password;
        writeJsonStore(store, sanitized);
      } else if (store === "comm_profiles") {
        // Persist profile metadata only; never persist passwords
        writeJsonStore(store, sanitizeStoredProfileList(payload));
      } else {
        writeJsonStore(store, payload);
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ ok: false, error: (err as Error).message });
    }
  });

  // Phase 3 Meter Inventory Upsert
  app.post("/api/inventory/upsert", (req, res) => {
    try {
      const record = req.body;
      if (!record || typeof record.serial_number !== "string" || !record.serial_number.trim()) {
        res.status(400).json({ ok: false, error: "serial_number is required" });
        return;
      }
      const list = readJsonStore<Array<Record<string, unknown>>>("meters_inventory", []);
      const idx = list.findIndex((m) => m.serial_number === record.serial_number);
      const next = {
        serial_number: String(record.serial_number).trim(),
        manufacturer: String(record.manufacturer || "Unknown"),
        comm_type: String(record.comm_type || "TCP/IP"),
        endpoint: String(record.endpoint || ""),
        last_connected_at: record.last_connected_at || (idx >= 0 ? list[idx].last_connected_at : null),
        last_reading_at: record.last_reading_at || (idx >= 0 ? list[idx].last_reading_at : null),
        updated_at: new Date().toISOString(),
      };
      if (idx >= 0) {
        list[idx] = next;
      } else {
        list.unshift(next);
      }
      writeJsonStore("meters_inventory", list.slice(0, 500));
      res.json({ ok: true, items: list.slice(0, 500) });
    } catch (err) {
      res.status(400).json({ ok: false, error: (err as Error).message });
    }
  });

  // TCP/IP DLMS Wrapper Endpoints & TCP/Ping Diagnostics
  app.post("/api/dlms/test", async (req, res) => {
    try {
      const { host, port } = validateMeterEndpoint(req.body?.host, req.body?.port);
      const timeoutMs = Math.min(15000, Math.max(1000, Number(req.body?.timeoutMs) || 5000));

      // 1. ICMP Ping check (safe execFile without shell)
      const pingResult = await new Promise<{
        status: "PASS" | "FAIL" | "UNSUPPORTED";
        latencyMs: number | null;
        detail: string;
      }>((resolve) => {
        const t0 = performance.now();
        const isWin = process.platform === "win32";
        const isMac = process.platform === "darwin";
        const args = isWin
          ? ["-n", "1", "-w", String(Math.min(3000, timeoutMs)), host]
          : isMac
          ? ["-c", "1", "-t", String(Math.max(1, Math.min(3, Math.round(timeoutMs / 1000)))), host]
          : ["-c", "1", "-W", String(Math.max(1, Math.min(3, Math.round(timeoutMs / 1000)))), host];

        execFile("ping", args, { timeout: Math.min(5000, timeoutMs + 1000) }, (err, stdout, stderr) => {
          const elapsed = Math.round((performance.now() - t0) * 10) / 10;
          if (!err) {
            const match = String(stdout || "").match(/time[=<]\s*([\d.]+)\s*ms/i);
            const rtt = match ? `${match[1]} ms` : `${elapsed.toFixed(1)} ms`;
            resolve({
              status: "PASS",
              latencyMs: elapsed,
              detail: `Reply received (RTT ${rtt})`,
            });
            return;
          }
          const code = (err as NodeJS.ErrnoException).code;
          if (code === "ENOENT" || code === "EACCES" || code === "EPERM") {
            resolve({
              status: "UNSUPPORTED",
              latencyMs: null,
              detail: `ICMP ping not supported in server environment (${code}).`,
            });
            return;
          }
          const output = `${stdout || ""} ${stderr || ""}`.trim();
          resolve({
            status: "FAIL",
            latencyMs: elapsed,
            detail: output ? output.split(/\r?\n/).pop()! : err.message,
          });
        });
      });

      // 2. TCP Port connectivity test
      const tTcp0 = performance.now();
      let tcpOk = false;
      let tcpDetail = "";
      let tcpLatencyMs = 0;
      try {
        const socket = await openTcpSocket(host, port, timeoutMs);
        tcpLatencyMs = Math.round((performance.now() - tTcp0) * 10) / 10;
        socket.destroy();
        tcpOk = true;
        tcpDetail = `TCP port ${port} is OPEN (${tcpLatencyMs.toFixed(1)} ms).`;
      } catch (err) {
        tcpLatencyMs = Math.round((performance.now() - tTcp0) * 10) / 10;
        tcpOk = false;
        tcpDetail = (err as Error).message;
      }

      const lines = [
        `TCP / Ping Diagnostic`,
        `Target IP / Host : ${host}`,
        `Target TCP Port  : ${port}`,
        `ICMP Ping Result : ${pingResult.status} — ${pingResult.detail}`,
        `TCP Port Result  : ${tcpOk ? "OPEN" : "FAILED"} (${tcpLatencyMs.toFixed(1)} ms) — ${tcpDetail}`,
        "",
        "Note: Ping success does not guarantee the TCP port is open, and an open TCP port",
        "      does not guarantee DLMS association will succeed. Press Connect for full DLMS login.",
      ];

      res.json({
        ok: true,
        target_ip: host,
        target_port: port,
        ping_status: pingResult.status,
        ping_latency_ms: pingResult.latencyMs,
        ping_detail: pingResult.detail,
        tcp_ok: tcpOk,
        tcp_latency_ms: tcpLatencyMs,
        tcp_detail: tcpDetail,
        message: lines.join("\n"),
      });
    } catch (err) {
      res.status(400).json({ ok: false, error: (err as Error).message });
    }
  });

  app.post("/api/dlms/connect", async (req, res) => {
    try {
      const { host, port } = validateMeterEndpoint(req.body?.host, req.body?.port);
      const timeoutMs = Math.min(60000, Math.max(1000, Number(req.body?.timeoutMs) || 20000));
      const socket = await openTcpSocket(host, port, timeoutMs);
      const sessionId = crypto.randomUUID();
      const session: TcpSession = {
        id: sessionId,
        socket,
        host,
        port,
        buffer: Buffer.alloc(0),
        lastUsed: Date.now(),
      };
      tcpSessions.set(sessionId, session);
      res.json({ ok: true, sessionId });
    } catch (err) {
      res.status(502).json({ ok: false, error: (err as Error).message });
    }
  });

  app.post("/api/dlms/exchange", async (req, res) => {
    const sessionId = String(req.body?.sessionId || "");
    const session = tcpSessions.get(sessionId);
    if (!session || session.socket.destroyed) {
      res.status(404).json({ ok: false, error: "TCP DLMS session is not active or expired." });
      return;
    }

    try {
      const framing = req.body?.framing === "HDLC" ? "HDLC" : "WRAPPER";
      const frameHex = String(req.body?.frameHex || "").replace(/[^0-9a-fA-F]/g, "");
      if (!frameHex || frameHex.length % 2 !== 0 || frameHex.length > 131072) {
        res.status(400).json({ ok: false, error: `Invalid DLMS ${framing} frame hex payload.` });
        return;
      }
      const timeoutMs = Math.min(60000, Math.max(1000, Number(req.body?.timeoutMs) || 20000));
      const txBuf = Buffer.from(frameHex, "hex");
      session.lastUsed = Date.now();

      await new Promise<void>((resolve, reject) => {
        session.socket.write(txBuf, (err) => (err ? reject(err) : resolve()));
      });

      const rxBuf =
        framing === "HDLC"
          ? await readHdlcFrameFromTcpSession(session, timeoutMs)
          : await readWrapperFrameFromSession(session, timeoutMs);
      session.lastUsed = Date.now();
      res.json({ ok: true, frameHex: rxBuf.toString("hex").toUpperCase() });
    } catch (err) {
      try {
        session.socket.destroy();
      } catch {
        // ignore
      }
      tcpSessions.delete(sessionId);
      res.status(502).json({ ok: false, error: (err as Error).message });
    }
  });

  app.post("/api/dlms/disconnect", (req, res) => {
    const sessionId = String(req.body?.sessionId || "");
    const session = tcpSessions.get(sessionId);
    if (session) {
      try {
        session.socket.destroy();
      } catch {
        // ignore
      }
      tcpSessions.delete(sessionId);
    }
    res.json({ ok: true });
  });

  app.use("/api", (_req, res) => {
    res.status(404).json({ ok: false, error: "API endpoint not found." });
  });

  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(ROOT_DIR, "dist");
    if (!fs.existsSync(path.resolve(distDir, "index.html"))) {
      throw new Error(`Production frontend build not found at ${distDir}.`);
    }
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      res.sendFile("index.html", { root: distDir });
    });
  }

  const server = app.listen(PORT, "0.0.0.0", () => {
    console.log(`ABUView Meter Manager v1.10.0 listening on http://localhost:${PORT}`);
  });

  server.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EADDRINUSE") {
      console.error(`Port ${PORT} is already in use by another process.`);
    } else {
      console.error("Server error:", err.message);
    }
    process.exit(1);
  });

  const shutdown = async () => {
    await closeAllSerialSessions();
    for (const session of tcpSessions.values()) {
      try {
        session.socket.destroy();
      } catch {
        // ignore
      }
    }
    tcpSessions.clear();
    server.close();
  };

  process.once("SIGINT", () => {
    void shutdown().finally(() => process.exit(0));
  });
  process.once("SIGTERM", () => {
    void shutdown().finally(() => process.exit(0));
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
