// server.ts
import express from "express";
import fs2 from "fs";
import net from "net";
import path2 from "path";
import crypto2 from "crypto";
import { execFile as execFile2 } from "child_process";

// src/server/comBridge.ts
import fs from "fs";
import os from "os";
import path from "path";
import crypto from "crypto";
import { execFile, spawn } from "child_process";

// src/dlms/errors.ts
var KNOWN_ERROR_CODES = /* @__PURE__ */ new Set([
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
  "METER_READING_FAILURE"
]);
function classifyBridgeOrPortErrorMessage(message, explicitCode) {
  if (explicitCode && KNOWN_ERROR_CODES.has(explicitCode)) {
    return explicitCode;
  }
  const msg = (message || "").toLowerCase();
  if (msg.includes("waiting for hdlc start flag") || msg.includes("no hdlc ua") || msg.includes("hdlc_ua_timeout")) {
    return "HDLC_UA_TIMEOUT";
  }
  if (msg.includes("hdlc header") || msg.includes("hdlc frame length") || msg.includes("hdlc payload") || msg.includes("missing closing 0x7e") || msg.includes("hdlc_negotiation_failure")) {
    return "HDLC_NEGOTIATION_FAILURE";
  }
  if (msg.includes("not ready") || msg.includes("report ready") || msg.includes("before reporting ready") || msg.includes("readiness") || msg.includes("exited before ready") || msg.includes("session is closed") || msg.includes("session is not active") || msg.includes("exited unexpectedly")) {
    return "BRIDGE_NOT_READY";
  }
  if (msg.includes("not found") || msg.includes("does not exist") || msg.includes("com_port_not_found")) {
    return "COM_PORT_NOT_FOUND";
  }
  if (msg.includes("already open") || msg.includes("com_port_already_open") || msg.includes("port is already locked")) {
    return "COM_PORT_ALREADY_OPEN";
  }
  if (msg.includes("access denied") || msg.includes("access to the port") || msg.includes("com_port_access_denied")) {
    return "COM_PORT_ACCESS_DENIED";
  }
  if (msg.includes("port is not open") || msg.includes("failed to enter open state") || msg.includes("com_port_open_failure")) {
    return "COM_PORT_OPEN_FAILURE";
  }
  if (msg.includes("reconfig") || msg.includes("setcommstate") || msg.includes("serial_reconfiguration_failure")) {
    return "SERIAL_RECONFIGURATION_FAILURE";
  }
  if (msg.includes("iec_ack_tx_failure") || msg.includes("ack") && msg.includes("tx")) {
    return "IEC_ACK_TX_FAILURE";
  }
  if (msg.includes("serial write failed") || msg.includes("tx buffer") || msg.includes("writetimeout") || msg.includes("serial_tx_failure") || msg.includes("bytes accepted")) {
    return "SERIAL_TX_FAILURE";
  }
  if (msg.includes("spawn") || msg.includes("eperm") || msg.includes("eacces") || msg.includes("enoent") || msg.includes("powershell") || msg.includes("unsupported") || msg.includes("script missing") || msg.includes("working directory")) {
    return "BRIDGE_PROCESS_START_FAILURE";
  }
  return "BRIDGE_NOT_READY";
}

// src/server/comBridge.ts
var ALLOWED_BAUD_RATES = /* @__PURE__ */ new Set([
  300,
  600,
  1200,
  2400,
  4800,
  9600,
  19200,
  38400,
  57600,
  115200
]);
function validateSerialPortName(raw) {
  if (typeof raw !== "string") {
    throw new Error("COM port name must be a string.");
  }
  const trimmed = raw.trim().toUpperCase();
  if (!/^COM\d{1,3}$/.test(trimmed)) {
    throw new Error(`Invalid Windows COM port name "${raw}". Expected e.g. COM6.`);
  }
  return trimmed;
}
function validateBaudRate(raw) {
  const n = Number(raw);
  if (!Number.isInteger(n) || !ALLOWED_BAUD_RATES.has(n)) {
    throw new Error(`Unsupported baud rate: ${raw}`);
  }
  return n;
}
function validateDataBits(raw) {
  const n = Number(raw);
  if (n !== 7 && n !== 8) {
    throw new Error(`Unsupported data bits: ${raw}`);
  }
  return n;
}
function validateParity(raw) {
  const s = String(raw || "none").trim().toLowerCase();
  if (s === "even") return "Even";
  if (s === "odd") return "Odd";
  if (s === "none") return "None";
  throw new Error(`Unsupported parity: ${raw}`);
}
function resolveBridgePaths(rootDir = process.cwd()) {
  const resourcesPath = process.resourcesPath;
  const candidateRoots = [
    rootDir,
    path.resolve(rootDir, ".."),
    ...resourcesPath ? [resourcesPath, path.join(resourcesPath, "app.asar.unpacked")] : []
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
  }
  let listPortsScriptExists = false;
  try {
    listPortsScriptExists = fs.statSync(listPortsScriptPath).isFile();
  } catch {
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
    workingDirectoryValid
  };
}
function findExecutableOnPath(exeName) {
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
    }
  }
  return null;
}
function resolvePowerShellCandidates(bridgeScriptPath, platform = process.platform) {
  const candidates = [];
  const winPs = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
  const pwsh7 = "C:\\Program Files\\PowerShell\\7\\pwsh.exe";
  const addIfAvailable = (method, exePath, args, requireExists = false) => {
    let exists = false;
    let isFile = false;
    try {
      const st = fs.statSync(exePath);
      exists = true;
      isFile = st.isFile();
    } catch {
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
function parseBridgeReadyLine(line) {
  const trimmed = line.trim();
  if (!trimmed) {
    return { ready: false };
  }
  const parsed = JSON.parse(trimmed);
  if (parsed.ok === false) {
    return { ready: false, error: parsed.error || "Bridge reported startup error." };
  }
  return {
    ready: Boolean(parsed.ready),
    pid: parsed.pid,
    psVersion: parsed.psVersion
  };
}
function safeUserContext() {
  try {
    return os.userInfo().username || process.env.USERNAME || process.env.USER || "unknown";
  } catch {
    return process.env.USERNAME || process.env.USER || "unknown";
  }
}
var BridgeCodedError = class extends Error {
  constructor(message, errorCode, diagnostics, responseData) {
    super(message);
    this.name = "BridgeCodedError";
    this.errorCode = errorCode;
    this.diagnostics = diagnostics;
    this.responseData = responseData;
  }
};
var serialSessions = /* @__PURE__ */ new Map();
var portSessionMap = /* @__PURE__ */ new Map();
var portOperationLocks = /* @__PURE__ */ new Map();
var recentDiagnostics = [];
function recordDiagnostic(diag) {
  recentDiagnostics.push(diag);
  if (recentDiagnostics.length > 50) {
    recentDiagnostics.splice(0, recentDiagnostics.length - 50);
  }
  const level = diag.errorObject ? "ERROR" : diag.ready ? "INFO" : "WARN";
  console.log(
    `[LocalCOMBridge] [${diag.timestamp}] [${level}] [attempt=${diag.attemptId}] port=${diag.comPort} method=${diag.startupMethod} exe="${diag.executablePath}" exists=${diag.executableExists} isFile=${diag.executableIsFile} script="${diag.scriptPath}" scriptExists=${diag.scriptExists} cwd="${diag.workingDirectory}" pid=${diag.pid ?? "null"} ready=${diag.ready}` + (diag.errorObject ? ` error=${diag.errorObject.message} code=${diag.errorObject.code ?? "N/A"} errno=${diag.errorObject.errno ?? "N/A"}` : "")
  );
}
function getRecentBridgeDiagnostics() {
  return [...recentDiagnostics];
}
function getActiveSerialSessionsCount() {
  return serialSessions.size;
}
async function withPortLock(portKey, fn) {
  const prev = portOperationLocks.get(portKey) ?? Promise.resolve();
  let release;
  const next = new Promise((resolve) => {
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
async function closeSerialSession(session) {
  if (session.closed) return;
  session.closed = true;
  serialSessions.delete(session.id);
  if (portSessionMap.get(session.portName) === session.id) {
    portSessionMap.delete(session.portName);
  }
  await new Promise((resolve) => {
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
    }
    const killTimer = setTimeout(() => {
      try {
        if (!session.worker.killed && session.worker.exitCode === null) {
          session.worker.kill();
        }
      } catch {
      }
      done();
    }, 600);
    killTimer.unref();
  });
}
async function closeSerialSessionsForPort(portName) {
  const normalized = portName.trim().toUpperCase();
  const toClose = [];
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
async function closeAllSerialSessions() {
  const all = Array.from(serialSessions.values());
  await Promise.all(all.map((s) => closeSerialSession(s)));
  portSessionMap.clear();
}
function getSerialSession(sessionId) {
  return serialSessions.get(sessionId);
}
setInterval(() => {
  const now = Date.now();
  for (const session of serialSessions.values()) {
    if (now - session.lastUsed > 10 * 60 * 1e3 || session.closed) {
      void closeSerialSession(session);
    }
  }
}, 60 * 1e3).unref();
async function spawnAndAwaitReadyCandidate(portName, candidate, paths, attemptId, timeoutMs = 6e3) {
  const diag = {
    attemptId,
    timestamp: (/* @__PURE__ */ new Date()).toISOString(),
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
    errorObject: null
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
  let worker;
  try {
    worker = spawn(candidate.executablePath, candidate.args, {
      cwd: paths.workingDirectory,
      windowsHide: true,
      shell: false,
      stdio: ["pipe", "pipe", "pipe"]
    });
  } catch (syncErr) {
    const e = syncErr;
    diag.errorObject = {
      message: e.message || String(syncErr),
      code: e.code,
      errno: e.errno,
      syscall: e.syscall,
      path: e.path || candidate.executablePath,
      spawnargs: e.spawnargs || candidate.args,
      stack: e.stack
    };
    recordDiagnostic(diag);
    throw new BridgeCodedError(
      `Local COM Bridge Spawn Error (${candidate.method}): ${diag.errorObject.message}${e.code ? ` (code: ${e.code})` : ""}`,
      "BRIDGE_PROCESS_START_FAILURE",
      diag
    );
  }
  const session = {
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
    spawnError: null
  };
  return new Promise((resolve, reject) => {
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
    const fail = (errCode, message, rawErr) => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      if (rawErr) {
        const e = rawErr;
        diag.errorObject = {
          message: e.message || message,
          code: e.code,
          errno: e.errno,
          syscall: e.syscall,
          path: e.path || candidate.executablePath,
          spawnargs: e.spawnargs || candidate.args,
          stack: e.stack
        };
      } else if (!diag.errorObject) {
        diag.errorObject = { message };
      }
      recordDiagnostic(diag);
      session.closed = true;
      try {
        if (!worker.killed && worker.exitCode === null) worker.kill();
      } catch {
      }
      reject(new BridgeCodedError(message, errCode, diag));
    };
    const onSpawn = () => {
      diag.pid = worker.pid ?? null;
      session.pid = diag.pid;
    };
    const onStderr = (chunk) => {
      stderrBuf += chunk.toString("utf8");
    };
    const onStdout = (chunk) => {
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
                worker.on("error", (err) => {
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
              `Invalid readiness output from Local COM Bridge: "${line}" (${parseErr.message})`
            );
            return;
          }
        }
        nlIdx = session.lineBuffer.indexOf("\n");
      }
    };
    const onError = (err) => {
      session.spawnError = err;
      const codeSuffix = err.code ? ` (code: ${err.code})` : "";
      fail(
        "BRIDGE_PROCESS_START_FAILURE",
        `Local COM Bridge Spawn Error [${candidate.method}]: ${err.message}${codeSuffix}`,
        err
      );
    };
    const onExit = (code, signal) => {
      diag.exitCode = code;
      diag.signal = signal;
      const detail = stderrBuf.trim() ? `: ${stderrBuf.trim()}` : "";
      fail(
        "BRIDGE_NOT_READY",
        `Local COM Bridge exited before reporting ready (code=${code ?? "null"}, signal=${signal ?? "none"})${detail}`
      );
    };
    const onClose = (code, signal) => {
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
async function spawnReadySerialBridge(portName, rootDir = process.cwd()) {
  const attemptId = crypto.randomUUID().slice(0, 8);
  const paths = resolveBridgePaths(rootDir);
  const candidates = resolvePowerShellCandidates(paths.bridgeScriptPath, process.platform);
  if (candidates.length === 0) {
    const diag = {
      attemptId,
      timestamp: (/* @__PURE__ */ new Date()).toISOString(),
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
        code: "UNSUPPORTED_PLATFORM"
      }
    };
    recordDiagnostic(diag);
    throw new BridgeCodedError(
      `Local COM Bridge is only available on Windows hosts (current OS: ${process.platform}/${process.arch}).`,
      "BRIDGE_PROCESS_START_FAILURE",
      diag
    );
  }
  let lastErr = null;
  for (const candidate of candidates) {
    try {
      return await spawnAndAwaitReadyCandidate(portName, candidate, paths, attemptId, 7e3);
    } catch (err) {
      lastErr = err instanceof BridgeCodedError ? err : new BridgeCodedError(err.message, "BRIDGE_PROCESS_START_FAILURE");
    }
  }
  throw lastErr ?? new BridgeCodedError("Failed to start Local COM Bridge.", "BRIDGE_PROCESS_START_FAILURE");
}
function sendSerialWorkerCommand(session, payload, timeoutMs = 15e3) {
  const run = session.queue.then(
    () => new Promise((resolve, reject) => {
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
      const onData = (chunk) => {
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
                const parsed = JSON.parse(line);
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
                    `Invalid serial worker response: ${err.message}`,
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
      const onErr = (chunk) => {
        stderrBuf += chunk.toString("utf8");
      };
      const onError = (err) => {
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
      const onExit = (code) => {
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
      const onClose = (code) => {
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
              `Failed writing to serial bridge stdin: ${err.message}`,
              "BRIDGE_PROCESS_START_FAILURE",
              session.diagnostics
            )
          );
        }
      }
    })
  );
  session.queue = run.catch(() => void 0);
  return run;
}
async function openManagedSerialPort(options) {
  const portName = validateSerialPortName(options.portName);
  const baudRate = validateBaudRate(options.baudRate ?? 300);
  const dataBits = validateDataBits(options.dataBits ?? 7);
  const parity = validateParity(options.parity ?? "even");
  return withPortLock(portName, async () => {
    await closeSerialSessionsForPort(portName);
    const session = await spawnReadySerialBridge(portName, options.rootDir);
    try {
      const openResp = await sendSerialWorkerCommand(
        session,
        { cmd: "OPEN", portName, baudRate, dataBits, parity },
        8e3
      );
      portSessionMap.set(portName, session.id);
      return { session, portName, portConfig: openResp };
    } catch (err) {
      await closeSerialSession(session);
      throw err;
    }
  });
}
async function listLocalSerialPorts(rootDir = process.cwd()) {
  if (process.platform !== "win32") {
    return { localBridgeSupported: false, ports: [] };
  }
  const paths = resolveBridgePaths(rootDir);
  if (!paths.listPortsScriptExists) {
    return {
      localBridgeSupported: true,
      ports: [],
      warning: `Port discovery script missing at "${paths.listPortsScriptPath}".`
    };
  }
  const winPs = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
  const exe = fs.existsSync(winPs) ? winPs : "powershell.exe";
  return new Promise((resolve) => {
    execFile(
      exe,
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", paths.listPortsScriptPath],
      { timeout: 6e3, windowsHide: true, cwd: paths.workingDirectory },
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
async function runBridgeSelfTest(options = {}) {
  const targetPort = options.portName ? validateSerialPortName(options.portName) : "COM6";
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
          detail: `Windows COM bridge cannot execute on ${process.platform}/${process.arch} (requires Windows host with PowerShell/.NET SerialPort). Bridge script found=${paths.bridgeScriptExists} at ${paths.bridgeScriptPath}.`
        },
        readiness: { ok: false, detail: "Skipped (non-Windows host)." },
        portDiscovery: { ok: false, detail: "Skipped (non-Windows host).", ports: [] },
        portAccess: {
          ok: false,
          skipped: true,
          detail: "Skipped (requires physical Windows COM port)."
        },
        cleanShutdown: {
          ok: true,
          detail: "No active bridge sessions.",
          remainingSessions: getActiveSerialSessionsCount()
        }
      },
      diagnostics: null
    };
  }
  let session = null;
  let ports = [];
  let diag = null;
  const report = {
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
      cleanShutdown: { ok: false, detail: "Not started", remainingSessions: 0 }
    },
    diagnostics: null
  };
  try {
    session = await spawnReadySerialBridge(targetPort, rootDir);
    diag = session.diagnostics;
    report.diagnostics = diag;
    report.stages.processStartup = {
      ok: true,
      pid: session.pid,
      method: diag.startupMethod,
      detail: `Process spawned (PID=${session.pid}) via ${diag.startupMethod}`
    };
    report.stages.readiness = {
      ok: session.ready,
      detail: "Bridge emitted READY handshake."
    };
    const listResp = await sendSerialWorkerCommand(
      session,
      { cmd: "LIST_PORTS" },
      6e3
    );
    ports = Array.isArray(listResp.ports) ? listResp.ports : [];
    const foundTarget = ports.some((p) => p.device.toUpperCase() === targetPort);
    report.stages.portDiscovery = {
      ok: true,
      ports,
      detail: `Discovered ${ports.length} port(s): ${ports.map((p) => p.device).join(", ") || "none"}. ${targetPort} ${foundTarget ? "FOUND" : "NOT FOUND"}.`
    };
    if (!testOpenPort) {
      report.stages.portAccess = {
        ok: true,
        skipped: true,
        detail: "Port open test skipped by caller."
      };
    } else if (!foundTarget) {
      report.stages.portAccess = {
        ok: false,
        skipped: true,
        errorCode: "COM_PORT_NOT_FOUND",
        detail: `${targetPort} is not present in Windows port list; skipping open test.`
      };
    } else {
      try {
        await sendSerialWorkerCommand(
          session,
          { cmd: "OPEN", portName: targetPort, baudRate: 9600, dataBits: 8, parity: "none" },
          6e3
        );
        await sendSerialWorkerCommand(session, { cmd: "CLOSE_PORT" }, 4e3);
        await sendSerialWorkerCommand(
          session,
          { cmd: "OPEN", portName: targetPort, baudRate: 9600, dataBits: 8, parity: "none" },
          6e3
        );
        await sendSerialWorkerCommand(session, { cmd: "CLOSE_PORT" }, 4e3);
        report.stages.portAccess = {
          ok: true,
          detail: `${targetPort} opened, closed, and re-opened cleanly at 9600 8N1 (not locked).`
        };
      } catch (portErr) {
        const be = portErr;
        report.stages.portAccess = {
          ok: false,
          errorCode: be.errorCode || "COM_PORT_ACCESS_DENIED",
          detail: be.message
        };
      }
    }
  } catch (err) {
    const be = err;
    diag = be.diagnostics ?? diag;
    report.diagnostics = diag;
    report.stages.processStartup = {
      ok: false,
      detail: be.message,
      pid: diag?.pid ?? null,
      method: diag?.startupMethod
    };
    report.stages.readiness = {
      ok: false,
      detail: "Bridge failed to become ready."
    };
  } finally {
    if (session) {
      await closeSerialSession(session);
    }
    report.stages.cleanShutdown = {
      ok: getActiveSerialSessionsCount() === 0,
      remainingSessions: getActiveSerialSessionsCount(),
      detail: getActiveSerialSessionsCount() === 0 ? "Bridge terminated and COM port lock released." : `${getActiveSerialSessionsCount()} session(s) still active.`
    };
  }
  report.ok = report.stages.processStartup.ok && report.stages.readiness.ok && report.stages.portDiscovery.ok && (report.stages.portAccess.ok || Boolean(report.stages.portAccess.skipped)) && report.stages.cleanShutdown.ok;
  return report;
}

// src/dlms/constants.ts
function normalizeAuthMode(value, fallback = "NONE") {
  if (typeof value !== "string") return fallback;
  const upper = value.trim().toUpperCase();
  if (upper === "NONE") return "NONE";
  if (upper === "LLS" || upper === "LOW" || upper.startsWith("LLS ") || upper.startsWith("LOW ")) {
    return "LLS";
  }
  return fallback;
}
var DEFAULT_MEASUREMENTS = [
  { name: "Instantaneous Voltage L1", class_id: 3, logical_name: "1.0.32.7.0.255", attribute: 2, scale: 0.1, unit: "V" },
  { name: "Instantaneous Voltage L2", class_id: 3, logical_name: "1.0.52.7.0.255", attribute: 2, scale: 0.1, unit: "V" },
  { name: "Instantaneous Voltage L3", class_id: 3, logical_name: "1.0.72.7.0.255", attribute: 2, scale: 0.1, unit: "V" },
  { name: "Instantaneous Current L1", class_id: 3, logical_name: "1.0.31.7.0.255", attribute: 2, scale: 0.01, unit: "A" },
  { name: "Instantaneous Current L2", class_id: 3, logical_name: "1.0.51.7.0.255", attribute: 2, scale: 0.01, unit: "A" },
  { name: "Instantaneous Current L3", class_id: 3, logical_name: "1.0.71.7.0.255", attribute: 2, scale: 0.01, unit: "A" },
  { name: "Current N", class_id: 3, logical_name: "1.0.91.7.0.255", attribute: 2, scale: 0.01, unit: "A" },
  { name: "Instantaneous Active Import Power (+P)", class_id: 3, logical_name: "1.0.1.7.0.255", attribute: 2, scale: 1, unit: "W" },
  { name: "Instantaneous Reactive Import Power (+Q)", class_id: 3, logical_name: "1.0.3.7.0.255", attribute: 2, scale: 1, unit: "var" },
  { name: "Instantaneous Apparent Import Power (+S)", class_id: 3, logical_name: "1.0.9.7.0.255", attribute: 2, scale: 1, unit: "VA" },
  { name: "Instantaneous Power Factor Total", class_id: 3, logical_name: "1.0.13.7.0.255", attribute: 2, scale: 1e-3, unit: "" },
  { name: "Frequency", class_id: 3, logical_name: "1.0.14.7.0.255", attribute: 2, scale: 0.01, unit: "Hz" },
  { name: "Voltage Sags L1", class_id: 3, logical_name: "1.0.32.32.0.255", attribute: 2, scale: 1, unit: "" },
  { name: "Voltage Swells L1", class_id: 3, logical_name: "1.0.32.36.0.255", attribute: 2, scale: 1, unit: "" }
];

// src/dlms/codec.ts
var FCS_TABLE = (() => {
  const table = new Uint16Array(256);
  for (let b = 0; b < 256; b++) {
    let v = b;
    for (let i = 0; i < 8; i++) {
      v = (v & 1) !== 0 ? v >>> 1 ^ 33800 : v >>> 1;
    }
    table[b] = v & 65535;
  }
  return table;
})();

// src/dlms/commProfile.ts
function normalizeInterfaceType(value, fallback = "WRAPPER") {
  if (typeof value !== "string") return fallback;
  const upper = value.trim().toUpperCase();
  if (upper === "HDLC") return "HDLC";
  if (upper === "WRAPPER") return "WRAPPER";
  return fallback;
}
function normalizeDlmsStandard(value, fallback = "DLMS") {
  if (typeof value !== "string") return fallback;
  const upper = value.trim().toUpperCase();
  if (upper === "DLMS") return "DLMS";
  return fallback;
}
function normalizeConfigAuthLevel(value, fallback = "NONE") {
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
function sanitizeStoredProfile(raw) {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw;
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
    logicalServerAddress: Number.isInteger(logicalServerAddress) && logicalServerAddress >= 0 ? logicalServerAddress : 1,
    authentication: normalizeConfigAuthLevel(obj.authentication, "NONE"),
    useLogicalName: typeof obj.useLogicalName === "boolean" ? obj.useLogicalName : true,
    isPreset: Boolean(obj.isPreset),
    updatedAt: typeof obj.updatedAt === "string" ? obj.updatedAt : void 0
  };
}
function sanitizeStoredProfileList(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  for (const item of raw) {
    const clean = sanitizeStoredProfile(item);
    if (!clean || clean.isPreset || seen.has(clean.id)) continue;
    seen.add(clean.id);
    out.push(clean);
  }
  return out.slice(0, 100);
}

// server.ts
var PORT = Number(process.env.PORT) || 3e3;
var ROOT_DIR = process.env.ABUVIEW_ROOT_DIR ? path2.resolve(process.env.ABUVIEW_ROOT_DIR) : process.cwd();
var DATA_DIR = path2.resolve(ROOT_DIR, "data");
if (!fs2.existsSync(DATA_DIR)) {
  fs2.mkdirSync(DATA_DIR, { recursive: true });
}
var DEFAULT_MEASUREMENTS_FILE = path2.resolve(DATA_DIR, "measurements_config.json");
if (!fs2.existsSync(DEFAULT_MEASUREMENTS_FILE)) {
  fs2.writeFileSync(
    DEFAULT_MEASUREMENTS_FILE,
    JSON.stringify(DEFAULT_MEASUREMENTS, null, 2),
    "utf-8"
  );
}
var ALLOWED_STORES = /* @__PURE__ */ new Set([
  "connection_config",
  "comm_profiles",
  "obis_labels",
  "objects_cache",
  "meter_info_config",
  "billing_config",
  "measurements_config",
  "meters_inventory"
]);
function resolveSafeStorePath(storeName) {
  if (!ALLOWED_STORES.has(storeName)) {
    throw new Error("Unsupported configuration store.");
  }
  const target = path2.resolve(DATA_DIR, `${storeName}.json`);
  if (!target.startsWith(DATA_DIR + path2.sep)) {
    throw new Error("Invalid store path.");
  }
  return target;
}
function readJsonStore(storeName, fallback) {
  const filePath = resolveSafeStorePath(storeName);
  if (!fs2.existsSync(filePath)) return fallback;
  try {
    const raw = fs2.readFileSync(filePath, "utf-8");
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}
function writeJsonStore(storeName, data) {
  const filePath = resolveSafeStorePath(storeName);
  fs2.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf-8");
}
function validateMeterEndpoint(hostRaw, portRaw) {
  if (typeof hostRaw !== "string") {
    throw new Error("Meter IP/host must be a string.");
  }
  const host = hostRaw.trim();
  if (!host || host.length > 255 || /[\s\r\n\0\/\\]/.test(host)) {
    throw new Error("Invalid meter IP or hostname.");
  }
  const lower = host.toLowerCase();
  if (lower === "169.254.169.254" || lower === "metadata.google.internal" || lower === "metadata" || lower.startsWith("169.254.")) {
    throw new Error("Link-local metadata addresses are blocked.");
  }
  const port = Number(portRaw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("TCP port must be an integer between 1 and 65535.");
  }
  return { host, port };
}
var tcpSessions = /* @__PURE__ */ new Map();
setInterval(() => {
  const now = Date.now();
  for (const [id, session] of tcpSessions.entries()) {
    if (now - session.lastUsed > 10 * 60 * 1e3 || session.socket.destroyed) {
      try {
        session.socket.destroy();
      } catch {
      }
      tcpSessions.delete(id);
    }
  }
}, 60 * 1e3).unref();
function openTcpSocket(host, port, timeoutMs) {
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
function readWrapperFrameFromSession(session, timeoutMs) {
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
      if (session.buffer[0] !== 0 || session.buffer[1] !== 1) {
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
    const onData = (chunk) => {
      session.buffer = Buffer.concat([session.buffer, chunk]);
      tryParse();
    };
    const onError = (err) => {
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
function readHdlcFrameFromTcpSession(session, timeoutMs) {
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
        const startIdx = session.buffer.indexOf(126);
        if (startIdx < 0) {
          session.buffer = Buffer.alloc(0);
          return false;
        }
        if (startIdx > 0) {
          session.buffer = Buffer.from(session.buffer.subarray(startIdx));
        }
        if (session.buffer.length >= 2 && session.buffer[1] === 126) {
          session.buffer = Buffer.from(session.buffer.subarray(1));
          continue;
        }
        if (session.buffer.length < 3) return false;
        if ((session.buffer[1] & 240) !== 160) {
          session.buffer = Buffer.from(session.buffer.subarray(1));
          continue;
        }
        const declaredLen = (session.buffer[1] & 7) << 8 | session.buffer[2];
        if (declaredLen < 5) {
          settled = true;
          cleanup();
          reject(new Error(`Invalid HDLC over TCP frame length (${declaredLen}).`));
          return true;
        }
        const totalLen = 2 + declaredLen;
        if (session.buffer.length < totalLen) return false;
        if (session.buffer[totalLen - 1] !== 126) {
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
    const onData = (chunk) => {
      session.buffer = Buffer.concat([session.buffer, chunk]);
      tryParse();
    };
    const onError = (err) => {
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
  app.get("/api/optical/status", async (_req, res) => {
    const result = await listLocalSerialPorts(ROOT_DIR);
    res.json({
      ok: true,
      phase: "phase-1",
      platform: process.platform,
      localBridgeSupported: result.localBridgeSupported,
      ports: result.ports,
      futureAgentIntegration: "Planned for Phase 2 (browser-to-USB / Local Agent)",
      message: result.localBridgeSupported ? "Windows Local COM Bridge is available for Optical Sonda." : "Local COM Bridge is unavailable on this host; browser Web Serial or Phase-2 Local Agent is required for physical Optical Sonda USB probes."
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
        rootDir: ROOT_DIR
      });
      res.json(report);
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });
  app.post("/api/serial/open", async (req, res) => {
    try {
      const { session, portName, portConfig } = await openManagedSerialPort({
        portName: req.body?.portName,
        baudRate: req.body?.baudRate ?? 300,
        dataBits: req.body?.dataBits ?? 7,
        parity: req.body?.parity ?? "even",
        rootDir: ROOT_DIR
      });
      res.json({
        ok: true,
        sessionId: session.id,
        portName,
        pid: session.pid,
        startupMethod: session.diagnostics.startupMethod,
        portConfig
      });
    } catch (err) {
      if (err instanceof BridgeCodedError) {
        res.status(err.errorCode === "COM_PORT_NOT_FOUND" ? 404 : 502).json({
          ok: false,
          errorCode: err.errorCode,
          error: err.message,
          diagnostics: err.diagnostics ?? null
        });
        return;
      }
      const e = err;
      const errMsg = e.message || String(e);
      res.status(502).json({
        ok: false,
        errorCode: "BRIDGE_PROCESS_START_FAILURE",
        error: `Local COM Bridge Spawn Error: ${errMsg}${e.code ? ` (code: ${e.code})` : ""}`
      });
    }
  });
  app.post("/api/serial/state", async (req, res) => {
    const session = getSerialSession(String(req.body?.sessionId || ""));
    if (!session || session.closed) {
      res.status(404).json({
        ok: false,
        errorCode: "BRIDGE_NOT_READY",
        error: "Serial session is not active."
      });
      return;
    }
    try {
      const resp = await sendSerialWorkerCommand(session, { cmd: "GET_PORT_STATE" }, 4e3);
      res.json({
        ok: true,
        checkedAt: resp.checkedAt,
        portState: resp.portState ?? null
      });
    } catch (err) {
      const code = err instanceof BridgeCodedError ? err.errorCode : "COM_PORT_OPEN_FAILURE";
      res.status(502).json({ ok: false, errorCode: code, error: err.message });
    }
  });
  app.post("/api/serial/config", async (req, res) => {
    const session = getSerialSession(String(req.body?.sessionId || ""));
    if (!session || session.closed) {
      res.status(404).json({
        ok: false,
        errorCode: "BRIDGE_NOT_READY",
        error: "Serial session is not active."
      });
      return;
    }
    try {
      const baudRate = validateBaudRate(req.body?.baudRate ?? 9600);
      const dataBits = validateDataBits(req.body?.dataBits ?? 8);
      const parity = validateParity(req.body?.parity ?? "none");
      const drainBefore = Boolean(req.body?.drainBefore);
      const drainAfter = Boolean(req.body?.drainAfter);
      const resp = await sendSerialWorkerCommand(
        session,
        { cmd: "CONFIG", baudRate, dataBits, parity, drainBefore, drainAfter },
        6e3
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
        portState: resp.portState ?? null
      });
    } catch (err) {
      const code = err instanceof BridgeCodedError ? err.errorCode : "SERIAL_RECONFIGURATION_FAILURE";
      res.status(502).json({ ok: false, errorCode: code, error: err.message });
    }
  });
  app.post("/api/serial/drain", async (req, res) => {
    const session = getSerialSession(String(req.body?.sessionId || ""));
    if (!session || session.closed) {
      res.status(404).json({
        ok: false,
        errorCode: "BRIDGE_NOT_READY",
        error: "Serial session is not active."
      });
      return;
    }
    try {
      const resp = await sendSerialWorkerCommand(
        session,
        { cmd: "DRAIN" },
        4e3
      );
      res.json({ ok: true, drainedHex: resp.drainedHex || "" });
    } catch (err) {
      const code = err instanceof BridgeCodedError ? err.errorCode : "BRIDGE_NOT_READY";
      res.status(502).json({ ok: false, errorCode: code, error: err.message });
    }
  });
  app.post("/api/serial/write", async (req, res) => {
    const session = getSerialSession(String(req.body?.sessionId || ""));
    if (!session || session.closed) {
      res.status(404).json({
        ok: false,
        errorCode: "BRIDGE_NOT_READY",
        error: "Serial session is not active."
      });
      return;
    }
    try {
      const hex = String(req.body?.hex || "").replace(/[^0-9a-fA-F]/g, "");
      if (!hex || hex.length % 2 !== 0 || hex.length > 65536) {
        res.status(400).json({ ok: false, errorCode: "SERIAL_TX_FAILURE", error: "Invalid serial write hex payload." });
        return;
      }
      const waitWireDrain = Boolean(req.body?.waitWireDrain);
      const resp = await sendSerialWorkerCommand(
        session,
        { cmd: "WRITE", hex, waitWireDrain },
        8e3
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
        isOpen: resp.isOpen
      });
    } catch (err) {
      const code = err instanceof BridgeCodedError ? err.errorCode : "SERIAL_TX_FAILURE";
      res.status(502).json({ ok: false, errorCode: code, error: err.message });
    }
  });
  app.post("/api/serial/read-line", async (req, res) => {
    const session = getSerialSession(String(req.body?.sessionId || ""));
    if (!session || session.closed) {
      res.status(404).json({
        ok: false,
        errorCode: "BRIDGE_NOT_READY",
        error: "Serial session is not active."
      });
      return;
    }
    try {
      const timeoutMs = Math.min(1e4, Math.max(100, Number(req.body?.timeoutMs) || 2e3));
      const resp = await sendSerialWorkerCommand(
        session,
        { cmd: "READ_LINE", timeoutMs },
        timeoutMs + 3e3
      );
      res.json({ ok: true, hex: resp.hex || "" });
    } catch (err) {
      const code = err instanceof BridgeCodedError ? err.errorCode : "BRIDGE_NOT_READY";
      res.status(502).json({ ok: false, errorCode: code, error: err.message });
    }
  });
  app.post("/api/serial/read-hdlc", async (req, res) => {
    const session = getSerialSession(String(req.body?.sessionId || ""));
    if (!session || session.closed) {
      res.status(404).json({
        ok: false,
        errorCode: "BRIDGE_NOT_READY",
        error: "Serial session is not active."
      });
      return;
    }
    try {
      const timeoutMs = Math.min(6e4, Math.max(500, Number(req.body?.timeoutMs) || 4e3));
      const overtimeMs = Math.min(15e3, Math.max(500, Number(req.body?.overtimeMs) || 2e3));
      const resp = await sendSerialWorkerCommand(
        session,
        { cmd: "READ_HDLC", timeoutMs, overtimeMs },
        timeoutMs + overtimeMs + 3e3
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
        activePortSettings: resp.activePortSettings ?? null
      });
    } catch (err) {
      const code = err instanceof BridgeCodedError ? err.errorCode : "HDLC_UA_TIMEOUT";
      const data = err instanceof BridgeCodedError ? err.responseData : void 0;
      res.status(502).json({
        ok: false,
        errorCode: code,
        error: err.message,
        preambleHex: data?.preambleHex ?? "",
        rawRxHex: data?.rawRxHex ?? "",
        bytesReceived: data?.bytesReceived ?? 0,
        rxStartedAt: data?.rxStartedAt ?? null,
        firstByteAt: data?.firstByteAt ?? null,
        rxCompletedAt: data?.rxCompletedAt ?? null,
        elapsedMs: data?.elapsedMs ?? 0,
        rxBufferBytesAtStart: data?.rxBufferBytesAtStart ?? 0,
        activePortSettings: data?.activePortSettings ?? null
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
  app.get("/api/config/:store", (req, res) => {
    try {
      const store = req.params.store;
      const data = readJsonStore(store, null);
      if (store === "connection_config" && data && typeof data === "object") {
        const sanitized = { ...data };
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
      res.status(400).json({ ok: false, error: err.message });
    }
  });
  app.put("/api/config/:store", (req, res) => {
    try {
      const store = req.params.store;
      const payload = req.body?.data;
      if (store === "connection_config" && payload && typeof payload === "object") {
        const sanitized = { ...payload };
        sanitized.auth_mode = normalizeAuthMode(sanitized.auth_mode, "NONE");
        delete sanitized.lls_password;
        delete sanitized.password;
        writeJsonStore(store, sanitized);
      } else if (store === "comm_profiles") {
        writeJsonStore(store, sanitizeStoredProfileList(payload));
      } else {
        writeJsonStore(store, payload);
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });
  app.post("/api/inventory/upsert", (req, res) => {
    try {
      const record = req.body;
      if (!record || typeof record.serial_number !== "string" || !record.serial_number.trim()) {
        res.status(400).json({ ok: false, error: "serial_number is required" });
        return;
      }
      const list = readJsonStore("meters_inventory", []);
      const idx = list.findIndex((m) => m.serial_number === record.serial_number);
      const next = {
        serial_number: String(record.serial_number).trim(),
        manufacturer: String(record.manufacturer || "Unknown"),
        comm_type: String(record.comm_type || "TCP/IP"),
        endpoint: String(record.endpoint || ""),
        last_connected_at: record.last_connected_at || (idx >= 0 ? list[idx].last_connected_at : null),
        last_reading_at: record.last_reading_at || (idx >= 0 ? list[idx].last_reading_at : null),
        updated_at: (/* @__PURE__ */ new Date()).toISOString()
      };
      if (idx >= 0) {
        list[idx] = next;
      } else {
        list.unshift(next);
      }
      writeJsonStore("meters_inventory", list.slice(0, 500));
      res.json({ ok: true, items: list.slice(0, 500) });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });
  app.post("/api/dlms/test", async (req, res) => {
    try {
      const { host, port } = validateMeterEndpoint(req.body?.host, req.body?.port);
      const timeoutMs = Math.min(15e3, Math.max(1e3, Number(req.body?.timeoutMs) || 5e3));
      const pingResult = await new Promise((resolve) => {
        const t0 = performance.now();
        const isWin = process.platform === "win32";
        const isMac = process.platform === "darwin";
        const args = isWin ? ["-n", "1", "-w", String(Math.min(3e3, timeoutMs)), host] : isMac ? ["-c", "1", "-t", String(Math.max(1, Math.min(3, Math.round(timeoutMs / 1e3)))), host] : ["-c", "1", "-W", String(Math.max(1, Math.min(3, Math.round(timeoutMs / 1e3)))), host];
        execFile2("ping", args, { timeout: Math.min(5e3, timeoutMs + 1e3) }, (err, stdout, stderr) => {
          const elapsed = Math.round((performance.now() - t0) * 10) / 10;
          if (!err) {
            const match = String(stdout || "").match(/time[=<]\s*([\d.]+)\s*ms/i);
            const rtt = match ? `${match[1]} ms` : `${elapsed.toFixed(1)} ms`;
            resolve({
              status: "PASS",
              latencyMs: elapsed,
              detail: `Reply received (RTT ${rtt})`
            });
            return;
          }
          const code = err.code;
          if (code === "ENOENT" || code === "EACCES" || code === "EPERM") {
            resolve({
              status: "UNSUPPORTED",
              latencyMs: null,
              detail: `ICMP ping not supported in server environment (${code}).`
            });
            return;
          }
          const output = `${stdout || ""} ${stderr || ""}`.trim();
          resolve({
            status: "FAIL",
            latencyMs: elapsed,
            detail: output ? output.split(/\r?\n/).pop() : err.message
          });
        });
      });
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
        tcpDetail = err.message;
      }
      const lines = [
        `TCP / Ping Diagnostic`,
        `Target IP / Host : ${host}`,
        `Target TCP Port  : ${port}`,
        `ICMP Ping Result : ${pingResult.status} \u2014 ${pingResult.detail}`,
        `TCP Port Result  : ${tcpOk ? "OPEN" : "FAILED"} (${tcpLatencyMs.toFixed(1)} ms) \u2014 ${tcpDetail}`,
        "",
        "Note: Ping success does not guarantee the TCP port is open, and an open TCP port",
        "      does not guarantee DLMS association will succeed. Press Connect for full DLMS login."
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
        message: lines.join("\n")
      });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });
  app.post("/api/dlms/connect", async (req, res) => {
    try {
      const { host, port } = validateMeterEndpoint(req.body?.host, req.body?.port);
      const timeoutMs = Math.min(6e4, Math.max(1e3, Number(req.body?.timeoutMs) || 2e4));
      const socket = await openTcpSocket(host, port, timeoutMs);
      const sessionId = crypto2.randomUUID();
      const session = {
        id: sessionId,
        socket,
        host,
        port,
        buffer: Buffer.alloc(0),
        lastUsed: Date.now()
      };
      tcpSessions.set(sessionId, session);
      res.json({ ok: true, sessionId });
    } catch (err) {
      res.status(502).json({ ok: false, error: err.message });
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
      const timeoutMs = Math.min(6e4, Math.max(1e3, Number(req.body?.timeoutMs) || 2e4));
      const txBuf = Buffer.from(frameHex, "hex");
      session.lastUsed = Date.now();
      await new Promise((resolve, reject) => {
        session.socket.write(txBuf, (err) => err ? reject(err) : resolve());
      });
      const rxBuf = framing === "HDLC" ? await readHdlcFrameFromTcpSession(session, timeoutMs) : await readWrapperFrameFromSession(session, timeoutMs);
      session.lastUsed = Date.now();
      res.json({ ok: true, frameHex: rxBuf.toString("hex").toUpperCase() });
    } catch (err) {
      try {
        session.socket.destroy();
      } catch {
      }
      tcpSessions.delete(sessionId);
      res.status(502).json({ ok: false, error: err.message });
    }
  });
  app.post("/api/dlms/disconnect", (req, res) => {
    const sessionId = String(req.body?.sessionId || "");
    const session = tcpSessions.get(sessionId);
    if (session) {
      try {
        session.socket.destroy();
      } catch {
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
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path2.resolve(ROOT_DIR, "dist");
    if (!fs2.existsSync(path2.resolve(distDir, "index.html"))) {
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
  server.on("error", (err) => {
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
