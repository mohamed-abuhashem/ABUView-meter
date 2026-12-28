import fs from "fs";
import os from "os";
import path from "path";
import crypto from "crypto";
import { execFile, spawn, type ChildProcessWithoutNullStreams } from "child_process";
import {
  classifyBridgeOrPortErrorMessage,
  type BridgeStartupDiagnostics,
  type DlmsErrorCode,
} from "../dlms/errors";

const ALLOWED_BAUD_RATES = new Set([
  300, 600, 1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200,
]);

export function validateSerialPortName(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new Error("COM port name must be a string.");
  }
  const trimmed = raw.trim().toUpperCase();
  if (!/^COM\d{1,3}$/.test(trimmed)) {
    throw new Error(`Invalid Windows COM port name "${raw}". Expected e.g. COM6.`);
  }
  return trimmed;
}

export function validateBaudRate(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || !ALLOWED_BAUD_RATES.has(n)) {
    throw new Error(`Unsupported baud rate: ${raw}`);
  }
  return n;
}

export function validateDataBits(raw: unknown): 7 | 8 {
  const n = Number(raw);
  if (n !== 7 && n !== 8) {
    throw new Error(`Unsupported data bits: ${raw}`);
  }
  return n;
}

export function validateParity(raw: unknown): "None" | "Even" | "Odd" {
  const s = String(raw || "none").trim().toLowerCase();
  if (s === "even") return "Even";
  if (s === "odd") return "Odd";
  if (s === "none") return "None";
  throw new Error(`Unsupported parity: ${raw}`);
}

export interface BridgePathResolution {
  appDir: string;
  bridgeScriptPath: string;
  listPortsScriptPath: string;
  bridgeScriptExists: boolean;
  bridgeScriptIsFile: boolean;
  listPortsScriptExists: boolean;
  workingDirectory: string;
  workingDirectoryValid: boolean;
}

export function resolveBridgePaths(rootDir = process.cwd()): BridgePathResolution {
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const candidateRoots = [
    rootDir,
    path.resolve(rootDir, ".."),
    ...(resourcesPath
      ? [resourcesPath, path.join(resourcesPath, "app.asar.unpacked")]
      : []),
  ];

  let bridgeScriptPath = path.resolve(rootDir, "bridge", "serial_bridge.ps1");
  let listPortsScriptPath = path.resolve(rootDir, "bridge", "list_ports.ps1");

  for (const base of candidateRoots) {
    const bridgeCandidate = path.resolve(base, "bridge", "serial_bridge.ps1");
    if (fs.existsSync(bridgeCandidate)) {
      bridgeScriptPath = bridgeCandidate;
      const listCandidate = path.resolve(base, "bridge", "list_ports.ps1");
      if (fs.existsSync(listCandidate)) {
        listPortsScriptPath = listCandidate;
      }
      break;
    }
  }

  let bridgeScriptExists = false;
  let bridgeScriptIsFile = false;
  try {
    const st = fs.statSync(bridgeScriptPath);
    bridgeScriptExists = true;
    bridgeScriptIsFile = st.isFile();
  } catch {
    // missing
  }

  let listPortsScriptExists = false;
  try {
    listPortsScriptExists = fs.statSync(listPortsScriptPath).isFile();
  } catch {
    // missing
  }

  let workingDirectory = rootDir;
  let workingDirectoryValid = false;
  try {
    workingDirectoryValid = fs.statSync(workingDirectory).isDirectory();
  } catch {
    workingDirectory = path.dirname(bridgeScriptPath);
    try {
      workingDirectoryValid = fs.statSync(workingDirectory).isDirectory();
    } catch {
      workingDirectoryValid = false;
    }
  }

  return {
    appDir: rootDir,
    bridgeScriptPath,
    listPortsScriptPath,
    bridgeScriptExists,
    bridgeScriptIsFile,
    listPortsScriptExists,
    workingDirectory,
    workingDirectoryValid,
  };
}

export interface SpawnCandidate {
  method: string;
  executablePath: string;
  args: string[];
  exists: boolean;
  isFile: boolean;
}

function findExecutableOnPath(exeName: string): string | null {
  const pathEnv = process.env.PATH || "";
  const sep = process.platform === "win32" ? ";" : ":";
  for (const dir of pathEnv.split(sep)) {
    const cleanDir = dir.trim().replace(/^"+|"+$/g, "");
    if (!cleanDir) continue;
    const full = path.join(cleanDir, exeName);
    try {
      if (fs.statSync(full).isFile()) {
        return full;
      }
    } catch {
      // continue
    }
  }
  return null;
}

export function resolvePowerShellCandidates(
  bridgeScriptPath: string,
  platform: NodeJS.Platform = process.platform
): SpawnCandidate[] {
  const candidates: SpawnCandidate[] = [];
  const winPs = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
  const pwsh7 = "C:\\Program Files\\PowerShell\\7\\pwsh.exe";

  const addIfAvailable = (method: string, exePath: string, args: string[], requireExists = false) => {
    let exists = false;
    let isFile = false;
    try {
      const st = fs.statSync(exePath);
      exists = true;
      isFile = st.isFile();
    } catch {
      // not found at exact path
    }
    if (requireExists && !isFile) return;
    candidates.push({ method, executablePath: exePath, args, exists, isFile });
  };

  if (platform === "win32") {
    const resolvedPathPs = findExecutableOnPath("powershell.exe");
    const primaryExe = fs.existsSync(winPs) ? winPs : resolvedPathPs || winPs;

    addIfAvailable(
      "win-ps5-file-bypass",
      primaryExe,
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", bridgeScriptPath],
      false
    );

    const resolvedPwsh = fs.existsSync(pwsh7) ? pwsh7 : findExecutableOnPath("pwsh.exe");
    if (resolvedPwsh) {
      addIfAvailable(
        "pwsh7-file-bypass",
        resolvedPwsh,
        ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", bridgeScriptPath],
        true
      );
    }

    addIfAvailable(
      "win-ps5-file-default-policy",
      primaryExe,
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-File", bridgeScriptPath],
      false
    );
  } else {
    const pwshLinux = findExecutableOnPath("pwsh");
    if (pwshLinux) {
      addIfAvailable(
        "pwsh-unix",
        pwshLinux,
        ["-NoLogo", "-NoProfile", "-NonInteractive", "-File", bridgeScriptPath],
        true
      );
    }
  }

  return candidates;
}

export function parseBridgeReadyLine(line: string): {
  ready: boolean;
  pid?: number;
  psVersion?: string;
  error?: string;
} {
  const trimmed = line.trim();
  if (!trimmed) {
    return { ready: false };
  }
  const parsed = JSON.parse(trimmed) as {
    ok?: boolean;
    ready?: boolean;
    pid?: number;
    psVersion?: string;
    error?: string;
  };
  if (parsed.ok === false) {
    return { ready: false, error: parsed.error || "Bridge reported startup error." };
  }
  return {
    ready: Boolean(parsed.ready),
    pid: parsed.pid,
    psVersion: parsed.psVersion,
  };
}

function safeUserContext(): string {
  try {
    return os.userInfo().username || process.env.USERNAME || process.env.USER || "unknown";
  } catch {
    return process.env.USERNAME || process.env.USER || "unknown";
  }
}

export class BridgeCodedError extends Error {
  public readonly errorCode: DlmsErrorCode;
  public readonly diagnostics?: BridgeStartupDiagnostics;
  public readonly responseData?: Record<string, unknown>;

  constructor(
    message: string,
    errorCode: DlmsErrorCode,
    diagnostics?: BridgeStartupDiagnostics,
    responseData?: Record<string, unknown>
  ) {
    super(message);
    this.name = "BridgeCodedError";
    this.errorCode = errorCode;
    this.diagnostics = diagnostics;
    this.responseData = responseData;
  }
}

export interface SerialSession {
  id: string;
  portName: string;
  worker: ChildProcessWithoutNullStreams;
  lineBuffer: string;
  queue: Promise<unknown>;
  lastUsed: number;
  closed: boolean;
  ready: boolean;
  pid: number | null;
  diagnostics: BridgeStartupDiagnostics;
  spawnError: Error | null;
}

const serialSessions = new Map<string, SerialSession>();
const portSessionMap = new Map<string, string>();
const portOperationLocks = new Map<string, Promise<void>>();
const recentDiagnostics: BridgeStartupDiagnostics[] = [];

function recordDiagnostic(diag: BridgeStartupDiagnostics): void {
  recentDiagnostics.push(diag);
  if (recentDiagnostics.length > 50) {
    recentDiagnostics.splice(0, recentDiagnostics.length - 50);
  }
  const level = diag.errorObject ? "ERROR" : diag.ready ? "INFO" : "WARN";
  console.log(
    `[LocalCOMBridge] [${diag.timestamp}] [${level}] [attempt=${diag.attemptId}] ` +
      `port=${diag.comPort} method=${diag.startupMethod} exe="${diag.executablePath}" ` +
      `exists=${diag.executableExists} isFile=${diag.executableIsFile} ` +
      `script="${diag.scriptPath}" scriptExists=${diag.scriptExists} ` +
      `cwd="${diag.workingDirectory}" pid=${diag.pid ?? "null"} ready=${diag.ready}` +
      (diag.errorObject
        ? ` error=${diag.errorObject.message} code=${diag.errorObject.code ?? "N/A"} errno=${diag.errorObject.errno ?? "N/A"}`
        : "")
  );
}

export function getRecentBridgeDiagnostics(): BridgeStartupDiagnostics[] {
  return [...recentDiagnostics];
}

export function getActiveSerialSessionsCount(): number {
  return serialSessions.size;
}

export function getActivePortLockCount(): number {
  return portSessionMap.size;
}

async function withPortLock<T>(portKey: string, fn: () => Promise<T>): Promise<T> {
  const prev = portOperationLocks.get(portKey) ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  portOperationLocks.set(portKey, prev.then(() => next));
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (portOperationLocks.get(portKey) === next) {
      portOperationLocks.delete(portKey);
    }
  }
}

export async function closeSerialSession(session: SerialSession): Promise<void> {
  if (session.closed) return;
  session.closed = true;
  serialSessions.delete(session.id);
  if (portSessionMap.get(session.portName) === session.id) {
    portSessionMap.delete(session.portName);
  }

  await new Promise<void>((resolve) => {
    let finished = false;
    const done = () => {
      if (finished) return;
      finished = true;
      clearTimeout(killTimer);
      resolve();
    };

    if (session.worker.killed || session.worker.exitCode !== null) {
      done();
      return;
    }

    session.worker.once("exit", done);
    session.worker.once("close", done);

    try {
      session.worker.stdin.write(JSON.stringify({ cmd: "CLOSE" }) + "\n");
    } catch {
      // ignore
    }

    const killTimer = setTimeout(() => {
      try {
        if (!session.worker.killed && session.worker.exitCode === null) {
          session.worker.kill();
        }
      } catch {
        // ignore
      }
      done();
    }, 600);
    killTimer.unref();
  });
}

export async function closeSerialSessionsForPort(portName: string): Promise<void> {
  const normalized = portName.trim().toUpperCase();
  const toClose: SerialSession[] = [];
  for (const session of serialSessions.values()) {
    if (session.portName.toUpperCase() === normalized) {
      toClose.push(session);
    }
  }
  for (const s of toClose) {
    await closeSerialSession(s);
  }
  if (portSessionMap.has(normalized)) {
    portSessionMap.delete(normalized);
  }
}

export async function closeAllSerialSessions(): Promise<void> {
  const all = Array.from(serialSessions.values());
  await Promise.all(all.map((s) => closeSerialSession(s)));
  portSessionMap.clear();
}

export function getSerialSession(sessionId: string): SerialSession | undefined {
  return serialSessions.get(sessionId);
}

// Reap idle sessions periodically
setInterval(() => {
  const now = Date.now();
  for (const session of serialSessions.values()) {
    if (now - session.lastUsed > 10 * 60 * 1000 || session.closed) {
      void closeSerialSession(session);
    }
  }
}, 60 * 1000).unref();

async function spawnAndAwaitReadyCandidate(
  portName: string,
  candidate: SpawnCandidate,
  paths: BridgePathResolution,
  attemptId: string,
  timeoutMs = 6000
): Promise<SerialSession> {
  const diag: BridgeStartupDiagnostics = {
    attemptId,
    timestamp: new Date().toISOString(),
    comPort: portName,
    executablePath: candidate.executablePath,
    executableExists: candidate.exists,
    executableIsFile: candidate.isFile,
    scriptPath: paths.bridgeScriptPath,
    scriptExists: paths.bridgeScriptExists,
    scriptIsFile: paths.bridgeScriptIsFile,
    workingDirectory: paths.workingDirectory,
    workingDirectoryValid: paths.workingDirectoryValid,
    spawnArgs: [...candidate.args],
    nodeExecPath: process.execPath,
    nodeVersion: process.version,
    appDir: paths.appDir,
    platform: process.platform,
    arch: process.arch,
    osRelease: os.release(),
    userContext: safeUserContext(),
    startupMethod: candidate.method,
    pid: null,
    ready: false,
    exitCode: null,
    signal: null,
    errorObject: null,
  };

  if (!paths.bridgeScriptExists || !paths.bridgeScriptIsFile) {
    const err = new Error(
      `Local COM bridge script missing or invalid at "${paths.bridgeScriptPath}".`
    );
    diag.errorObject = { message: err.message, code: "ENOENT", path: paths.bridgeScriptPath };
    recordDiagnostic(diag);
    throw new BridgeCodedError(err.message, "BRIDGE_PROCESS_START_FAILURE", diag);
  }

  if (!paths.workingDirectoryValid) {
    const err = new Error(
      `Working directory for Local COM bridge is invalid: "${paths.workingDirectory}".`
    );
    diag.errorObject = { message: err.message, code: "ENOENT", path: paths.workingDirectory };
    recordDiagnostic(diag);
    throw new BridgeCodedError(err.message, "BRIDGE_PROCESS_START_FAILURE", diag);
  }

  const id = crypto.randomUUID();
  let worker: ChildProcessWithoutNullStreams;
  try {
    worker = spawn(candidate.executablePath, candidate.args, {
      cwd: paths.workingDirectory,
      windowsHide: true,
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
    });
  } catch (syncErr) {
    const e = syncErr as NodeJS.ErrnoException & { spawnargs?: string[] };
    diag.errorObject = {
      message: e.message || String(syncErr),
      code: e.code,
      errno: e.errno,
      syscall: e.syscall,
      path: e.path || candidate.executablePath,
      spawnargs: e.spawnargs || candidate.args,
      stack: e.stack,
    };
    recordDiagnostic(diag);
    throw new BridgeCodedError(
      `Local COM Bridge Spawn Error (${candidate.method}): ${diag.errorObject.message}` +
        `${e.code ? ` (code: ${e.code})` : ""}`,
      "BRIDGE_PROCESS_START_FAILURE",
      diag
    );
  }

  const session: SerialSession = {
    id,
    portName,
    worker,
    lineBuffer: "",
    queue: Promise.resolve(),
    lastUsed: Date.now(),
    closed: false,
    ready: false,
    pid: worker.pid ?? null,
    diagnostics: diag,
    spawnError: null,
  };

  return new Promise<SerialSession>((resolve, reject) => {
    let settled = false;
    let stderrBuf = "";

    const cleanupListeners = () => {
      clearTimeout(timer);
      worker.stdout.off("data", onStdout);
      worker.stderr.off("data", onStderr);
      worker.off("spawn", onSpawn);
      worker.off("error", onError);
      worker.off("exit", onExit);
      worker.off("close", onClose);
    };

    const fail = (errCode: DlmsErrorCode, message: string, rawErr?: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      if (rawErr) {
        const e = rawErr as NodeJS.ErrnoException & { spawnargs?: string[] };
        diag.errorObject = {
          message: e.message || message,
          code: e.code,
          errno: e.errno,
          syscall: e.syscall,
          path: e.path || candidate.executablePath,
          spawnargs: e.spawnargs || candidate.args,
          stack: e.stack,
        };
      } else if (!diag.errorObject) {
        diag.errorObject = { message };
      }
      recordDiagnostic(diag);
      session.closed = true;
      try {
        if (!worker.killed && worker.exitCode === null) worker.kill();
      } catch {
        // ignore
      }
      reject(new BridgeCodedError(message, errCode, diag));
    };

    const onSpawn = () => {
      diag.pid = worker.pid ?? null;
      session.pid = diag.pid;
    };

    const onStderr = (chunk: Buffer) => {
      stderrBuf += chunk.toString("utf8");
    };

    const onStdout = (chunk: Buffer) => {
      session.lineBuffer += chunk.toString("ascii");
      let nlIdx = session.lineBuffer.indexOf("\n");
      while (nlIdx >= 0) {
        const line = session.lineBuffer.slice(0, nlIdx).trim();
        session.lineBuffer = session.lineBuffer.slice(nlIdx + 1);
        if (line) {
          try {
            const parsed = parseBridgeReadyLine(line);
            if (parsed.ready) {
              if (!settled) {
                settled = true;
                cleanupListeners();
                diag.ready = true;
                diag.pid = parsed.pid ?? worker.pid ?? null;
                session.ready = true;
                session.pid = diag.pid;
                serialSessions.set(id, session);
                recordDiagnostic(diag);

                worker.on("exit", (code, signal) => {
                  diag.exitCode = code;
                  diag.signal = signal;
                  session.closed = true;
                  serialSessions.delete(id);
                  if (portSessionMap.get(portName) === id) {
                    portSessionMap.delete(portName);
                  }
                });
                worker.on("error", (err: NodeJS.ErrnoException) => {
                  session.spawnError = err;
                });

                resolve(session);
                return;
              }
            } else if (parsed.error) {
              fail("BRIDGE_NOT_READY", parsed.error);
              return;
            }
          } catch (parseErr) {
            fail(
              "BRIDGE_NOT_READY",
              `Invalid readiness output from Local COM Bridge: "${line}" (${(parseErr as Error).message})`
            );
            return;
          }
        }
        nlIdx = session.lineBuffer.indexOf("\n");
      }
    };

    const onError = (err: NodeJS.ErrnoException) => {
      session.spawnError = err;
      const codeSuffix = err.code ? ` (code: ${err.code})` : "";
      fail(
        "BRIDGE_PROCESS_START_FAILURE",
        `Local COM Bridge Spawn Error [${candidate.method}]: ${err.message}${codeSuffix}`,
        err
      );
    };

    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      diag.exitCode = code;
      diag.signal = signal;
      const detail = stderrBuf.trim() ? `: ${stderrBuf.trim()}` : "";
      fail(
        "BRIDGE_NOT_READY",
        `Local COM Bridge exited before reporting ready (code=${code ?? "null"}, signal=${signal ?? "none"})${detail}`
      );
    };

    const onClose = (code: number | null, signal: NodeJS.Signals | null) => {
      diag.exitCode = code;
      diag.signal = signal;
      const detail = stderrBuf.trim() ? `: ${stderrBuf.trim()}` : "";
      fail(
        "BRIDGE_NOT_READY",
        `Local COM Bridge closed before reporting ready (code=${code ?? "null"}, signal=${signal ?? "none"})${detail}`
      );
    };

    const timer = setTimeout(() => {
      const detail = stderrBuf.trim() ? ` stderr: ${stderrBuf.trim()}` : "";
      fail(
        "BRIDGE_NOT_READY",
        `Local COM Bridge did not report READY within ${timeoutMs} ms.${detail}`
      );
    }, timeoutMs);

    worker.stdout.on("data", onStdout);
    worker.stderr.on("data", onStderr);
    worker.on("spawn", onSpawn);
    worker.on("error", onError);
    worker.on("exit", onExit);
    worker.on("close", onClose);
  });
}

export async function spawnReadySerialBridge(
  portName: string,
  rootDir = process.cwd()
): Promise<SerialSession> {
  const attemptId = crypto.randomUUID().slice(0, 8);
  const paths = resolveBridgePaths(rootDir);
  const candidates = resolvePowerShellCandidates(paths.bridgeScriptPath, process.platform);

  if (candidates.length === 0) {
    const diag: BridgeStartupDiagnostics = {
      attemptId,
      timestamp: new Date().toISOString(),
      comPort: portName,
      executablePath: "powershell.exe",
      executableExists: false,
      executableIsFile: false,
      scriptPath: paths.bridgeScriptPath,
      scriptExists: paths.bridgeScriptExists,
      scriptIsFile: paths.bridgeScriptIsFile,
      workingDirectory: paths.workingDirectory,
      workingDirectoryValid: paths.workingDirectoryValid,
      spawnArgs: [],
      nodeExecPath: process.execPath,
      nodeVersion: process.version,
      appDir: paths.appDir,
      platform: process.platform,
      arch: process.arch,
      osRelease: os.release(),
      userContext: safeUserContext(),
      startupMethod: "none",
      pid: null,
      ready: false,
      exitCode: null,
      signal: null,
      errorObject: {
        message: `Local COM Bridge is unsupported on ${process.platform} (${process.arch}).`,
        code: "UNSUPPORTED_PLATFORM",
      },
    };
    recordDiagnostic(diag);
    throw new BridgeCodedError(
      `Local COM Bridge is only available on Windows hosts (current OS: ${process.platform}/${process.arch}).`,
      "BRIDGE_PROCESS_START_FAILURE",
      diag
    );
  }

  let lastErr: BridgeCodedError | null = null;
  for (const candidate of candidates) {
    try {
      return await spawnAndAwaitReadyCandidate(portName, candidate, paths, attemptId, 7000);
    } catch (err) {
      lastErr =
        err instanceof BridgeCodedError
          ? err
          : new BridgeCodedError((err as Error).message, "BRIDGE_PROCESS_START_FAILURE");
    }
  }

  throw (
    lastErr ??
    new BridgeCodedError("Failed to start Local COM Bridge.", "BRIDGE_PROCESS_START_FAILURE")
  );
}

export function sendSerialWorkerCommand<T extends Record<string, unknown>>(
  session: SerialSession,
  payload: Record<string, unknown>,
  timeoutMs = 15000
): Promise<T> {
  const run = session.queue.then(
    () =>
      new Promise<T>((resolve, reject) => {
        if (session.closed || session.worker.killed || session.worker.exitCode !== null) {
          reject(new BridgeCodedError("Serial worker session is closed.", "BRIDGE_NOT_READY"));
          return;
        }
        session.lastUsed = Date.now();
        let settled = false;
        let stderrBuf = "";

        const cleanup = () => {
          clearTimeout(timer);
          session.worker.stdout.off("data", onData);
          session.worker.stderr.off("data", onErr);
          session.worker.off("error", onError);
          session.worker.off("exit", onExit);
          session.worker.off("close", onClose);
        };

        const onData = (chunk: Buffer) => {
          session.lineBuffer += chunk.toString("ascii");
          let nlIdx = session.lineBuffer.indexOf("\n");
          while (nlIdx >= 0) {
            const line = session.lineBuffer.slice(0, nlIdx).trim();
            session.lineBuffer = session.lineBuffer.slice(nlIdx + 1);
            if (line) {
              if (!settled) {
                settled = true;
                cleanup();
                try {
                  const parsed = JSON.parse(line) as T & {
                    ok?: boolean;
                    error?: string;
                    errorCode?: string;
                  };
                  if (!parsed.ok) {
                    const code = classifyBridgeOrPortErrorMessage(
                      parsed.error || "",
                      parsed.errorCode
                    );
                    reject(
                      new BridgeCodedError(
                        parsed.error || "Serial command failed.",
                        code,
                        session.diagnostics,
                        parsed
                      )
                    );
                  } else {
                    resolve(parsed);
                  }
                } catch (err) {
                  reject(
                    new BridgeCodedError(
                      `Invalid serial worker response: ${(err as Error).message}`,
                      "BRIDGE_NOT_READY",
                      session.diagnostics
                    )
                  );
                }
                return;
              }
            }
            nlIdx = session.lineBuffer.indexOf("\n");
          }
        };

        const onErr = (chunk: Buffer) => {
          stderrBuf += chunk.toString("utf8");
        };

        const onError = (err: NodeJS.ErrnoException) => {
          if (!settled) {
            settled = true;
            cleanup();
            reject(
              new BridgeCodedError(
                `Serial worker error: ${err.message}${err.code ? ` (code: ${err.code})` : ""}`,
                "BRIDGE_PROCESS_START_FAILURE",
                session.diagnostics
              )
            );
          }
        };

        const onExit = (code: number | null) => {
          if (!settled) {
            settled = true;
            cleanup();
            reject(
              new BridgeCodedError(
                stderrBuf.trim() || `Serial worker exited unexpectedly (code ${code ?? "null"}).`,
                "BRIDGE_NOT_READY",
                session.diagnostics
              )
            );
          }
        };

        const onClose = (code: number | null) => {
          onExit(code);
        };

        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            cleanup();
            reject(
              new BridgeCodedError(
                `Serial worker timed out after ${timeoutMs} ms.`,
                "BRIDGE_NOT_READY",
                session.diagnostics
              )
            );
          }
        }, timeoutMs);

        session.worker.stdout.on("data", onData);
        session.worker.stderr.on("data", onErr);
        session.worker.on("error", onError);
        session.worker.on("exit", onExit);
        session.worker.on("close", onClose);

        try {
          session.worker.stdin.write(JSON.stringify(payload) + "\n");
        } catch (err) {
          if (!settled) {
            settled = true;
            cleanup();
            reject(
              new BridgeCodedError(
                `Failed writing to serial bridge stdin: ${(err as Error).message}`,
                "BRIDGE_PROCESS_START_FAILURE",
                session.diagnostics
              )
            );
          }
        }
      })
  );
  session.queue = run.catch(() => undefined);
  return run;
}

export async function openManagedSerialPort(options: {
  portName: unknown;
  baudRate?: unknown;
  dataBits?: unknown;
  parity?: unknown;
  rootDir?: string;
}): Promise<{
  session: SerialSession;
  portName: string;
  portConfig: Record<string, unknown>;
}> {
  const portName = validateSerialPortName(options.portName);
  const baudRate = validateBaudRate(options.baudRate ?? 300);
  const dataBits = validateDataBits(options.dataBits ?? 7);
  const parity = validateParity(options.parity ?? "even");

  return withPortLock(portName, async () => {
    // Ensure no existing bridge session holds this COM port
    await closeSerialSessionsForPort(portName);

    const session = await spawnReadySerialBridge(portName, options.rootDir);
    try {
      const openResp = await sendSerialWorkerCommand<Record<string, unknown>>(
        session,
        { cmd: "OPEN", portName, baudRate, dataBits, parity },
        8000
      );
      portSessionMap.set(portName, session.id);
      return { session, portName, portConfig: openResp };
    } catch (err) {
      await closeSerialSession(session);
      throw err;
    }
  });
}

export interface LocalPortEntry {
  device: string;
  description: string;
  manufacturer: string;
  hwid: string;
}

export async function listLocalSerialPorts(rootDir = process.cwd()): Promise<{
  localBridgeSupported: boolean;
  ports: LocalPortEntry[];
  warning?: string;
}> {
  if (process.platform !== "win32") {
    return { localBridgeSupported: false, ports: [] };
  }

  const paths = resolveBridgePaths(rootDir);
  if (!paths.listPortsScriptExists) {
    return {
      localBridgeSupported: true,
      ports: [],
      warning: `Port discovery script missing at "${paths.listPortsScriptPath}".`,
    };
  }

  const winPs = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
  const exe = fs.existsSync(winPs) ? winPs : "powershell.exe";

  return new Promise((resolve) => {
    execFile(
      exe,
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", paths.listPortsScriptPath],
      { timeout: 6000, windowsHide: true, cwd: paths.workingDirectory },
      (err, stdout) => {
        if (err) {
          resolve({ localBridgeSupported: true, ports: [], warning: err.message });
          return;
        }
        try {
          const text = String(stdout || "").trim();
          const parsed = text ? JSON.parse(text) : [];
          const ports = Array.isArray(parsed) ? parsed : [parsed];
          resolve({ localBridgeSupported: true, ports });
        } catch {
          resolve({ localBridgeSupported: true, ports: [] });
        }
      }
    );
  });
}

export interface BridgeSelfTestReport {
  ok: boolean;
  platformSupported: boolean;
  platform: string;
  arch: string;
  targetPort: string;
  stages: {
    processStartup: { ok: boolean; detail: string; pid?: number | null; method?: string };
    readiness: { ok: boolean; detail: string };
    portDiscovery: { ok: boolean; detail: string; ports: LocalPortEntry[] };
    portAccess: { ok: boolean; skipped?: boolean; detail: string; errorCode?: DlmsErrorCode };
    cleanShutdown: { ok: boolean; detail: string; remainingSessions: number };
  };
  diagnostics: BridgeStartupDiagnostics | null;
}

export async function runBridgeSelfTest(options: {
  portName?: string;
  testOpenPort?: boolean;
  rootDir?: string;
} = {}): Promise<BridgeSelfTestReport> {
  const targetPort = options.portName
    ? validateSerialPortName(options.portName)
    : "COM6";
  const testOpenPort = options.testOpenPort !== false;
  const rootDir = options.rootDir || process.cwd();

  if (process.platform !== "win32") {
    const paths = resolveBridgePaths(rootDir);
    return {
      ok: false,
      platformSupported: false,
      platform: process.platform,
      arch: process.arch,
      targetPort,
      stages: {
        processStartup: {
          ok: false,
          detail: `Windows COM bridge cannot execute on ${process.platform}/${process.arch} (requires Windows host with PowerShell/.NET SerialPort). Bridge script found=${paths.bridgeScriptExists} at ${paths.bridgeScriptPath}.`,
        },
        readiness: { ok: false, detail: "Skipped (non-Windows host)." },
        portDiscovery: { ok: false, detail: "Skipped (non-Windows host).", ports: [] },
        portAccess: {
          ok: false,
          skipped: true,
          detail: "Skipped (requires physical Windows COM port).",
        },
        cleanShutdown: {
          ok: true,
          detail: "No active bridge sessions.",
          remainingSessions: getActiveSerialSessionsCount(),
        },
      },
      diagnostics: null,
    };
  }

  let session: SerialSession | null = null;
  let ports: LocalPortEntry[] = [];
  let diag: BridgeStartupDiagnostics | null = null;

  const report: BridgeSelfTestReport = {
    ok: false,
    platformSupported: true,
    platform: process.platform,
    arch: process.arch,
    targetPort,
    stages: {
      processStartup: { ok: false, detail: "Not started" },
      readiness: { ok: false, detail: "Not started" },
      portDiscovery: { ok: false, detail: "Not started", ports: [] },
      portAccess: { ok: false, skipped: !testOpenPort, detail: "Not started" },
      cleanShutdown: { ok: false, detail: "Not started", remainingSessions: 0 },
    },
    diagnostics: null,
  };

  try {
    session = await spawnReadySerialBridge(targetPort, rootDir);
    diag = session.diagnostics;
    report.diagnostics = diag;
    report.stages.processStartup = {
      ok: true,
      pid: session.pid,
      method: diag.startupMethod,
      detail: `Process spawned (PID=${session.pid}) via ${diag.startupMethod}`,
    };
    report.stages.readiness = {
      ok: session.ready,
      detail: "Bridge emitted READY handshake.",
    };

    // Stage 2: Port discovery inside running bridge
    const listResp = await sendSerialWorkerCommand<{ ports?: LocalPortEntry[] }>(
      session,
      { cmd: "LIST_PORTS" },
      6000
    );
    ports = Array.isArray(listResp.ports) ? listResp.ports : [];
    const foundTarget = ports.some((p) => p.device.toUpperCase() === targetPort);
    report.stages.portDiscovery = {
      ok: true,
      ports,
      detail: `Discovered ${ports.length} port(s): ${
        ports.map((p) => p.device).join(", ") || "none"
      }. ${targetPort} ${foundTarget ? "FOUND" : "NOT FOUND"}.`,
    };

    // Stage 3: Independent port open/close/reopen verification (if requested and port exists)
    if (!testOpenPort) {
      report.stages.portAccess = {
        ok: true,
        skipped: true,
        detail: "Port open test skipped by caller.",
      };
    } else if (!foundTarget) {
      report.stages.portAccess = {
        ok: false,
        skipped: true,
        errorCode: "COM_PORT_NOT_FOUND",
        detail: `${targetPort} is not present in Windows port list; skipping open test.`,
      };
    } else {
      try {
        await sendSerialWorkerCommand(
          session,
          { cmd: "OPEN", portName: targetPort, baudRate: 9600, dataBits: 8, parity: "none" },
          6000
        );
        await sendSerialWorkerCommand(session, { cmd: "CLOSE_PORT" }, 4000);
        // Re-open immediately to confirm port was cleanly released and not locked
        await sendSerialWorkerCommand(
          session,
          { cmd: "OPEN", portName: targetPort, baudRate: 9600, dataBits: 8, parity: "none" },
          6000
        );
        await sendSerialWorkerCommand(session, { cmd: "CLOSE_PORT" }, 4000);
        report.stages.portAccess = {
          ok: true,
          detail: `${targetPort} opened, closed, and re-opened cleanly at 9600 8N1 (not locked).`,
        };
      } catch (portErr) {
        const be = portErr as BridgeCodedError;
        report.stages.portAccess = {
          ok: false,
          errorCode: be.errorCode || "COM_PORT_ACCESS_DENIED",
          detail: be.message,
        };
      }
    }
  } catch (err) {
    const be = err as BridgeCodedError;
    diag = be.diagnostics ?? diag;
    report.diagnostics = diag;
    report.stages.processStartup = {
      ok: false,
      detail: be.message,
      pid: diag?.pid ?? null,
      method: diag?.startupMethod,
    };
    report.stages.readiness = {
      ok: false,
      detail: "Bridge failed to become ready.",
    };
  } finally {
    if (session) {
      await closeSerialSession(session);
    }
    report.stages.cleanShutdown = {
      ok: getActiveSerialSessionsCount() === 0,
      remainingSessions: getActiveSerialSessionsCount(),
      detail:
        getActiveSerialSessionsCount() === 0
          ? "Bridge terminated and COM port lock released."
          : `${getActiveSerialSessionsCount()} session(s) still active.`,
    };
  }

  report.ok =
    report.stages.processStartup.ok &&
    report.stages.readiness.ok &&
    report.stages.portDiscovery.ok &&
    (report.stages.portAccess.ok || Boolean(report.stages.portAccess.skipped)) &&
    report.stages.cleanShutdown.ok;

  return report;
}
