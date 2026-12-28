import test from "node:test";
import assert from "node:assert/strict";
import {
  getActivePortLockCount,
  getActiveSerialSessionsCount,
  parseBridgeReadyLine,
  resolveBridgePaths,
  resolvePowerShellCandidates,
  runBridgeSelfTest,
  validateBaudRate,
  validateDataBits,
  validateParity,
  validateSerialPortName,
} from "./comBridge";

test("serial parameter validators accept valid values and reject invalid ones", () => {
  assert.equal(validateSerialPortName(" com6 "), "COM6");
  assert.throws(() => validateSerialPortName("COM9999"));
  assert.throws(() => validateSerialPortName("/dev/ttyUSB0"));

  assert.equal(validateBaudRate(300), 300);
  assert.equal(validateBaudRate("9600"), 9600);
  assert.throws(() => validateBaudRate(1234));

  assert.equal(validateDataBits(7), 7);
  assert.equal(validateDataBits(8), 8);
  assert.throws(() => validateDataBits(6));

  assert.equal(validateParity("even"), "Even");
  assert.equal(validateParity("NONE"), "None");
  assert.throws(() => validateParity("mark"));
});

test("resolveBridgePaths locates bridge/serial_bridge.ps1 and bridge/list_ports.ps1", () => {
  const paths = resolveBridgePaths(process.cwd());
  assert.equal(paths.bridgeScriptExists, true);
  assert.equal(paths.bridgeScriptIsFile, true);
  assert.equal(paths.listPortsScriptExists, true);
  assert.equal(paths.workingDirectoryValid, true);
  assert.match(paths.bridgeScriptPath, /serial_bridge\.ps1$/);
});

test("resolvePowerShellCandidates uses -File and never uses -EncodedCommand on win32", () => {
  const candidates = resolvePowerShellCandidates("C:\\app\\bridge\\serial_bridge.ps1", "win32");
  assert.ok(candidates.length >= 2);
  for (const c of candidates) {
    assert.ok(c.args.includes("-File"), `Expected -File in ${c.method}`);
    assert.ok(!c.args.includes("-EncodedCommand"), `Forbidden -EncodedCommand in ${c.method}`);
    assert.ok(c.args.includes("C:\\app\\bridge\\serial_bridge.ps1"));
  }
});

test("parseBridgeReadyLine parses READY handshake and error payloads", () => {
  const ready = parseBridgeReadyLine('{"ok":true,"ready":true,"pid":4321,"psVersion":"5.1.19041"}');
  assert.equal(ready.ready, true);
  assert.equal(ready.pid, 4321);
  assert.equal(ready.psVersion, "5.1.19041");

  const failed = parseBridgeReadyLine('{"ok":false,"error":"Init failed"}');
  assert.equal(failed.ready, false);
  assert.equal(failed.error, "Init failed");
});

test("runBridgeSelfTest leaves zero active sessions and handles current platform cleanly", async () => {
  const report = await runBridgeSelfTest({ portName: "COM6", testOpenPort: true });
  assert.equal(report.targetPort, "COM6");
  assert.equal(getActiveSerialSessionsCount(), 0);
  assert.equal(getActivePortLockCount(), 0);
  assert.equal(report.stages.cleanShutdown.remainingSessions, 0);
  if (process.platform !== "win32") {
    assert.equal(report.platformSupported, false);
    assert.equal(report.ok, false);
  }
});
