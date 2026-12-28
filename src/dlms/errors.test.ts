import test from "node:test";
import assert from "node:assert/strict";
import {
  DlmsConnectionError,
  classifyBridgeOrPortErrorMessage,
  classifyOpticalProtocolError,
  isBridgeOrPortErrorCode,
  shouldAllowOpticalFallback,
} from "./errors";
import {
  buildAarqApdu,
  buildGetRequestNormal,
  buildHdlcDisc,
  buildHdlcIFrame,
  buildHdlcSnrm,
  buildWrapperFrame,
  calculateFcs16,
  formatHex,
  formatSanitizedDlmsHex,
  hexToBytes,
  parseAareApdu,
  parseHdlcFrame,
  parsePasswordBytes,
  sanitizeLogMessage,
} from "./codec";
import {
  COMM_EVENTS,
  DlmsSessionClient,
  buildIecModeEAckVariants,
} from "./transport";
import {
  DEFAULT_CONNECTION_CONFIG,
  normalizeAuthMode,
  parseStrictAuthMode,
  type AuthMode,
} from "./constants";

test("bridge, port, TX, and reconfig error codes never allow optical protocol fallback", () => {
  const nonFallbackCodes = [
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
  ] as const;

  for (const code of nonFallbackCodes) {
    assert.equal(isBridgeOrPortErrorCode(code), true, `${code} must be non-fallback`);
    assert.equal(shouldAllowOpticalFallback(code), false);
    const err = new DlmsConnectionError({
      code,
      stage: "BRIDGE_STARTUP",
      message: "test",
    });
    assert.equal(err.allowOpticalFallback, false);
  }
});

test("optical protocol errors allow controlled fallback", () => {
  const fallbackCodes = [
    "IEC_IDENTIFICATION_TIMEOUT",
    "IEC_HANDSHAKE_FAILURE",
    "HDLC_SNRM_TIMEOUT",
    "HDLC_UA_TIMEOUT",
    "HDLC_NEGOTIATION_FAILURE",
  ] as const;

  for (const code of fallbackCodes) {
    assert.equal(isBridgeOrPortErrorCode(code), false);
    assert.equal(shouldAllowOpticalFallback(code), true);
  }
});

test("classifyBridgeOrPortErrorMessage distinguishes spawn, COM, TX, reconfig, and never mislabels HDLC UA timeout", () => {
  assert.equal(
    classifyBridgeOrPortErrorMessage("Local COM Bridge Spawn Error: spawn EPERM"),
    "BRIDGE_PROCESS_START_FAILURE"
  );
  assert.equal(
    classifyBridgeOrPortErrorMessage("Local COM Bridge did not report READY within 7000 ms."),
    "BRIDGE_NOT_READY"
  );
  assert.equal(
    classifyBridgeOrPortErrorMessage("Serial port COM6 not found in available ports."),
    "COM_PORT_NOT_FOUND"
  );
  assert.equal(
    classifyBridgeOrPortErrorMessage("Access to the port 'COM6' is denied."),
    "COM_PORT_ACCESS_DENIED"
  );
  assert.equal(
    classifyBridgeOrPortErrorMessage("Serial port COM6 is already open."),
    "COM_PORT_ALREADY_OPEN"
  );
  assert.equal(
    classifyBridgeOrPortErrorMessage("Serial port is not open for TX."),
    "COM_PORT_OPEN_FAILURE"
  );
  assert.equal(
    classifyBridgeOrPortErrorMessage("Serial Write failed on COM6: WriteTimeout"),
    "SERIAL_TX_FAILURE"
  );
  assert.equal(
    classifyBridgeOrPortErrorMessage("Serial reconfiguration failed on COM6: invalid baud"),
    "SERIAL_RECONFIGURATION_FAILURE"
  );
  assert.equal(
    classifyBridgeOrPortErrorMessage(
      "Timeout (4.00s) waiting for HDLC start flag (0x7E) from Optical Sonda. No bytes received."
    ),
    "HDLC_UA_TIMEOUT"
  );
  assert.equal(
    classifyBridgeOrPortErrorMessage("Timeout (4.00s) waiting for HDLC start flag (0x7E)", "HDLC_UA_TIMEOUT"),
    "HDLC_UA_TIMEOUT"
  );
});

test("classifyOpticalProtocolError classifies IEC, HDLC, and DLMS failures", () => {
  assert.equal(
    classifyOpticalProtocolError("IEC_IDENTIFICATION", "No valid IEC 62056-21 identification received"),
    "IEC_IDENTIFICATION_TIMEOUT"
  );
  assert.equal(
    classifyOpticalProtocolError("HDLC_NEGOTIATION", "Timeout waiting for HDLC UA response"),
    "HDLC_UA_TIMEOUT"
  );
  assert.equal(
    classifyOpticalProtocolError("HDLC_NEGOTIATION", "HDLC frame missing closing 0x7E flag"),
    "HDLC_NEGOTIATION_FAILURE"
  );
  assert.equal(
    classifyOpticalProtocolError("DLMS_ASSOCIATION", "Meter rejected DLMS association (result=1)"),
    "DLMS_AARE_FAILURE"
  );
});

test("IEC 62056-21 Mode E ACK builder emits 6-byte V=2 primary (06 32 35 32 0D 0A), V=0 fallback, and legacy 5-byte", () => {
  const variants = buildIecModeEAckVariants("5");
  assert.equal(variants.length, 3);
  assert.equal(variants[0].id, "mode_e_binary_v2");
  assert.equal(variants[0].hexSpaced, "06 32 35 32 0D 0A");
  assert.equal(variants[1].id, "mode_e_normal_v0");
  assert.equal(variants[1].hexSpaced, "06 30 35 32 0D 0A");
  assert.equal(variants[2].id, "legacy_5byte");
  assert.equal(variants[2].hexSpaced, "06 35 32 0D 0A");
});

test("HDLC SNRM full and compact frames match Gurux DLMS byte-for-byte with valid HCS/FCS-16 and parse compact & extended UA", () => {
  const fullSnrm = buildHdlcSnrm(16, 1, 0, true);
  assert.equal(
    formatHex(fullSnrm),
    "7E A0 1E 03 21 93 CD 3B 81 80 12 05 01 80 06 01 80 07 04 00 00 00 01 08 04 00 00 00 01 53 3B 7E"
  );
  // Independently verify HCS-16 (over A0 1E 03 21 93) = CD 3B (LSB first -> 0x3BCD)
  assert.equal(calculateFcs16(fullSnrm.slice(1, 6)), 0x3bcd);
  // Independently verify FCS-16 (over inner bytes 1..28) = 53 3B (LSB first -> 0x3B53)
  assert.equal(calculateFcs16(fullSnrm.slice(1, 29)), 0x3b53);

  const compactSnrm = buildHdlcSnrm(16, 1, 0, false);
  assert.equal(formatHex(compactSnrm), "7E A0 07 03 21 93 0F 01 7E");
  assert.equal(calculateFcs16(compactSnrm.slice(1, 6)), 0x010f);

  // Compact 9-byte UA parsing (Client=16 -> 0x21, Server=1 -> 0x03, Ctrl=0x73)
  const uaInner = new Uint8Array([0xa0, 0x07, 0x21, 0x03, 0x73]);
  const uaFcs = calculateFcs16(uaInner);
  const compactUa = new Uint8Array([0x7e, ...uaInner, uaFcs & 0xff, (uaFcs >> 8) & 0xff, 0x7e]);
  const parsedCompactUa = parseHdlcFrame(compactUa);
  assert.equal(parsedCompactUa.isUa, true);
  assert.equal(parsedCompactUa.apdu.length, 0);
});

test("DlmsSessionClient aborts immediately without protocol fallback when bridge spawn EPERM occurs", async () => {
  const originalFetch = globalThis.fetch;
  let openCalls = 0;

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/api/serial/open")) {
      openCalls++;
      return new Response(
        JSON.stringify({
          ok: false,
          errorCode: "BRIDGE_PROCESS_START_FAILURE",
          error: "Local COM Bridge Spawn Error: spawn EPERM (code: EPERM)",
          diagnostics: { attemptId: "test-1", executablePath: "powershell.exe" },
        }),
        { status: 502, headers: { "Content-Type": "application/json" } }
      );
    }
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;

  try {
    COMM_EVENTS.clear();
    const client = new DlmsSessionClient();
    const cfg = {
      ...DEFAULT_CONNECTION_CONFIG,
      conn_mode: "Optical Sonda" as const,
      com_port: "COM6",
      optical_mode: "Automatic" as const,
    };

    await assert.rejects(
      () => client.connect(cfg, ""),
      (err: unknown) => {
        assert.ok(err instanceof DlmsConnectionError);
        assert.equal(err.code, "BRIDGE_PROCESS_START_FAILURE");
        assert.equal(err.allowOpticalFallback, false);
        assert.match(err.message, /spawn EPERM/);
        return true;
      }
    );

    assert.equal(openCalls, 1);
    const trace = COMM_EVENTS.recent(20).map((e) => e.message).join("\n");
    assert.match(trace, /protocol fallback disabled/i);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("IEC Mode E sends 06 32 35 32 0D 0A primary ACK, retries V=0, skips spurious DISC on HDLC_UA_TIMEOUT, and logs RX telemetry", async () => {
  const originalFetch = globalThis.fetch;
  const writes: Array<{ hex: string; waitWireDrain: boolean; tMs: number }> = [];
  const configs: Array<{ baudRate: number; dataBits: number; parity: string; tMs: number }> = [];
  let openCount = 0;
  let closeCount = 0;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : {};

    if (url.endsWith("/api/serial/open")) {
      openCount++;
      return new Response(
        JSON.stringify({
          ok: true,
          sessionId: `sess-${openCount}`,
          portName: "COM6",
          pid: 1234,
          startupMethod: "win-ps5-file-bypass",
          portConfig: {
            baudRate: body.baudRate,
            dataBits: body.dataBits,
            parity: body.parity,
            stopBits: "One",
            handshake: "None",
            dtrEnable: true,
            rtsEnable: true,
            isOpen: true,
          },
        }),
        { status: 200 }
      );
    }

    if (url.endsWith("/api/serial/state")) {
      return new Response(
        JSON.stringify({
          ok: true,
          checkedAt: new Date().toISOString(),
          portState: {
            portName: "COM6",
            baudRate: 9600,
            dataBits: 8,
            parity: "None",
            stopBits: "One",
            handshake: "None",
            dtrEnable: true,
            rtsEnable: true,
            ctsHolding: false,
            dsrHolding: false,
            isOpen: true,
            bytesToRead: 0,
            bytesToWrite: 0,
          },
        }),
        { status: 200 }
      );
    }

    if (url.endsWith("/api/serial/drain")) {
      return new Response(JSON.stringify({ ok: true, drainedHex: "" }), { status: 200 });
    }

    if (url.endsWith("/api/serial/write")) {
      const len = String(body.hex || "").length / 2;
      writes.push({
        hex: String(body.hex),
        waitWireDrain: Boolean(body.waitWireDrain),
        tMs: Date.now(),
      });
      return new Response(
        JSON.stringify({
          ok: true,
          portName: "COM6",
          txRequestedAt: new Date().toISOString(),
          txStartedAt: new Date().toISOString(),
          txCompletedAt: new Date().toISOString(),
          txFlushedAt: new Date().toISOString(),
          bytesRequested: len,
          bytesAccepted: len,
          bytesToWriteBefore: 0,
          bytesToWriteAfter: 0,
          bytesToReadAfter: 0,
          flushed: true,
          wireTimeMs: len <= 6 ? 200 : 34,
          elapsedMs: len <= 6 ? 215 : 49,
          baudRate: 9600,
          dataBits: 8,
          parity: "None",
          dtrEnable: true,
          rtsEnable: true,
        }),
        { status: 200 }
      );
    }

    if (url.endsWith("/api/serial/read-line")) {
      const bannerHex = formatHex(new TextEncoder().encode("/HLY5\\2EX518\r\n")).replace(/\s+/g, "");
      return new Response(JSON.stringify({ ok: true, hex: bannerHex }), { status: 200 });
    }

    if (url.endsWith("/api/serial/config")) {
      configs.push({
        baudRate: Number(body.baudRate),
        dataBits: Number(body.dataBits),
        parity: String(body.parity),
        tMs: Date.now(),
      });
      return new Response(
        JSON.stringify({
          ok: true,
          drainedHex: "",
          appliedBaudRate: body.baudRate,
          appliedDataBits: body.dataBits,
          appliedParity: "None",
          appliedStopBits: "One",
          handshake: "None",
          dtrEnable: true,
          rtsEnable: true,
          isOpen: true,
        }),
        { status: 200 }
      );
    }

    if (url.endsWith("/api/serial/read-hdlc")) {
      return new Response(
        JSON.stringify({
          ok: false,
          errorCode: "HDLC_UA_TIMEOUT",
          error: "Timeout (4.00s) waiting for HDLC start flag (0x7E) from Optical Sonda. No bytes received.",
          rawRxHex: "",
          preambleHex: "",
          bytesReceived: 0,
          rxBufferBytesAtStart: 0,
          elapsedMs: 1002,
          activePortSettings: {
            baudRate: 9600,
            dataBits: 8,
            parity: "None",
            handshake: "None",
            dtrEnable: true,
            rtsEnable: true,
            isOpen: true,
          },
        }),
        { status: 502 }
      );
    }

    if (url.endsWith("/api/serial/close")) {
      closeCount++;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }

    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;

  try {
    COMM_EVENTS.clear();
    const client = new DlmsSessionClient();
    const cfg = {
      ...DEFAULT_CONNECTION_CONFIG,
      conn_mode: "Optical Sonda" as const,
      com_port: "COM6",
      optical_mode: "IEC Mode E (300 -> 9600)" as const,
      com_delay_ms: 200,
      post_ack_delay_ms: 120,
      overtime_ms: 500,
      timeout: 1,
    };

    await assert.rejects(
      () => client.connect(cfg, ""),
      (err: unknown) => {
        const msg = (err as Error).message;
        assert.match(msg, /HDLC_UA_TIMEOUT/);
        assert.doesNotMatch(msg, /BRIDGE_STARTUP_FAILURE/);
        return true;
      }
    );

    // Three Mode E ACK attempts (V=2, V=0, legacy-5B), cleanly closed
    assert.equal(openCount, 3);
    assert.equal(closeCount, 3);

    for (const w of writes) {
      assert.equal(w.waitWireDrain, true, `write ${w.hex} should wait for wire drain`);
    }

    // Must NOT transmit spurious DISC when no UA was ever received
    const discHex = formatHex(buildHdlcDisc(16, 1, 0)).replace(/\s+/g, "");
    assert.equal(
      writes.some((w) => w.hex === discHex),
      false,
      "Must NOT send DISC when no HDLC UA was received"
    );

    // Verify primary V='2' ACK was sent first, followed by V='0' fallback after HDLC_UA_TIMEOUT
    const ackWrites = writes.filter((w) => w.hex.startsWith("06"));
    assert.deepEqual(
      ackWrites.map((w) => w.hex),
      ["063235320D0A", "063035320D0A", "0635320D0A"]
    );

    assert.equal(configs[0].baudRate, 9600);
    assert.ok(configs[0].tMs >= ackWrites[0].tMs + 35);

    const stages = new Set(COMM_EVENTS.recent(100).map((e) => e.stage));
    assert.ok(stages.has("TX_REQUESTED"));
    assert.ok(stages.has("TX_FLUSH_COMPLETED"));
    assert.ok(stages.has("RX_MONITOR"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("runOpticalTxRxDiagnostic uses shared 7-stage Mode E (06 32 35 32 0D 0A) + SNRM, sends DISC only after UA, and always closes COM port", async () => {
  const originalFetch = globalThis.fetch;
  const writes: string[] = [];
  let closed = false;

  const uaInner = new Uint8Array([0xa0, 0x07, 0x21, 0x03, 0x73]);
  const uaFcs = calculateFcs16(uaInner);
  const uaBytes = new Uint8Array([0x7e, ...uaInner, uaFcs & 0xff, (uaFcs >> 8) & 0xff, 0x7e]);
  const uaHex = formatHex(uaBytes).replace(/\s+/g, "");

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : {};

    if (url.endsWith("/api/serial/open")) {
      return new Response(
        JSON.stringify({ ok: true, sessionId: "diag-1", portName: "COM6", pid: 777 }),
        { status: 200 }
      );
    }
    if (url.endsWith("/api/serial/state")) {
      return new Response(
        JSON.stringify({
          ok: true,
          portState: {
            portName: "COM6",
            baudRate: 9600,
            dataBits: 8,
            parity: "None",
            stopBits: "One",
            handshake: "None",
            dtrEnable: true,
            rtsEnable: true,
            isOpen: true,
            bytesToRead: 0,
          },
        }),
        { status: 200 }
      );
    }
    if (url.endsWith("/api/serial/drain")) {
      return new Response(JSON.stringify({ ok: true, drainedHex: "" }), { status: 200 });
    }
    if (url.endsWith("/api/serial/write")) {
      writes.push(String(body.hex));
      return new Response(
        JSON.stringify({
          ok: true,
          bytesRequested: String(body.hex).length / 2,
          bytesAccepted: String(body.hex).length / 2,
          flushed: true,
          wireTimeMs: 34,
          elapsedMs: 49,
        }),
        { status: 200 }
      );
    }
    if (url.endsWith("/api/serial/read-line")) {
      const bannerHex = formatHex(new TextEncoder().encode("/HLY5\\2EX518\r\n")).replace(/\s+/g, "");
      return new Response(JSON.stringify({ ok: true, hex: bannerHex }), { status: 200 });
    }
    if (url.endsWith("/api/serial/config")) {
      return new Response(
        JSON.stringify({
          ok: true,
          drainedHex: "",
          appliedBaudRate: 9600,
          appliedDataBits: 8,
          appliedParity: "None",
          dtrEnable: true,
          rtsEnable: true,
          isOpen: true,
        }),
        { status: 200 }
      );
    }
    if (url.endsWith("/api/serial/read-hdlc")) {
      return new Response(
        JSON.stringify({
          ok: true,
          frameHex: uaHex,
          preambleHex: "",
          rawRxHex: uaHex,
          bytesReceived: uaBytes.length,
          rxBufferBytesAtStart: 0,
          elapsedMs: 45,
          activePortSettings: {
            baudRate: 9600,
            dataBits: 8,
            parity: "None",
            isOpen: true,
          },
        }),
        { status: 200 }
      );
    }
    if (url.endsWith("/api/serial/close")) {
      closed = true;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;

  try {
    COMM_EVENTS.clear();
    const client = new DlmsSessionClient();
    const res = await client.runOpticalTxRxDiagnostic({
      ...DEFAULT_CONNECTION_CONFIG,
      conn_mode: "Optical Sonda",
      com_port: "COM6",
      com_delay_ms: 100,
      post_ack_delay_ms: 120,
    });

    assert.equal(res.ok, true);
    assert.equal(res.banner, "/HLY5\\2EX518");
    assert.equal(res.uaReceived, true);
    assert.equal(closed, true);
    assert.ok(res.stages);
    assert.equal(res.stages.stage1_iecId.ok, true);
    assert.equal(res.stages.stage2_iecAck.ok, true);
    assert.equal(res.stages.stage3_serialConfig.ok, true);
    assert.equal(res.stages.stage4_postAckSettling.ok, true);
    assert.equal(res.stages.stage5_snrmTx.ok, true);
    assert.equal(res.stages.stage6_hdlcRxMonitor.ok, true);
    assert.equal(res.stages.stage7_uaValidation.ok, true);

    const expectedSnrm = formatHex(buildHdlcSnrm(16, 1, 0, true)).replace(/\s+/g, "");
    const expectedDisc = formatHex(hexToBytes("7E A0 07 03 21 53 03 C7 7E")).replace(/\s+/g, "");
    assert.deepEqual(writes, ["2F3F210D0A", "063235320D0A", expectedSnrm, expectedDisc]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("runOpticalTxRxDiagnostic does NOT transmit DISC when UA times out", async () => {
  const originalFetch = globalThis.fetch;
  const writes: string[] = [];
  let closed = false;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : {};

    if (url.endsWith("/api/serial/open")) {
      return new Response(JSON.stringify({ ok: true, sessionId: "diag-2", portName: "COM6" }), { status: 200 });
    }
    if (url.endsWith("/api/serial/state")) {
      return new Response(
        JSON.stringify({ ok: true, portState: { baudRate: 9600, dataBits: 8, parity: "None", isOpen: true } }),
        { status: 200 }
      );
    }
    if (url.endsWith("/api/serial/drain")) {
      return new Response(JSON.stringify({ ok: true, drainedHex: "" }), { status: 200 });
    }
    if (url.endsWith("/api/serial/write")) {
      writes.push(String(body.hex));
      return new Response(JSON.stringify({ ok: true, flushed: true, bytesAccepted: String(body.hex).length / 2, bytesRequested: String(body.hex).length / 2 }), { status: 200 });
    }
    if (url.endsWith("/api/serial/read-line")) {
      const bannerHex = formatHex(new TextEncoder().encode("/HLY5\\2EX518\r\n")).replace(/\s+/g, "");
      return new Response(JSON.stringify({ ok: true, hex: bannerHex }), { status: 200 });
    }
    if (url.endsWith("/api/serial/config")) {
      return new Response(JSON.stringify({ ok: true, appliedBaudRate: 9600, appliedDataBits: 8, appliedParity: "None", isOpen: true }), { status: 200 });
    }
    if (url.endsWith("/api/serial/read-hdlc")) {
      return new Response(
        JSON.stringify({
          ok: false,
          errorCode: "HDLC_UA_TIMEOUT",
          error: "Timeout (4.00s) waiting for HDLC start flag (0x7E). No bytes received.",
          rawRxHex: "",
          bytesReceived: 0,
          elapsedMs: 1000,
        }),
        { status: 502 }
      );
    }
    if (url.endsWith("/api/serial/close")) {
      closed = true;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;

  try {
    COMM_EVENTS.clear();
    const client = new DlmsSessionClient();
    const res = await client.runOpticalTxRxDiagnostic({
      ...DEFAULT_CONNECTION_CONFIG,
      conn_mode: "Optical Sonda",
      com_port: "COM6",
      com_delay_ms: 100,
      post_ack_delay_ms: 120,
      overtime_ms: 500,
      timeout: 1,
    });

    assert.equal(res.ok, false);
    assert.equal(res.uaReceived, false);
    assert.equal(res.errorCode, "HDLC_UA_TIMEOUT");
    assert.equal(closed, true);

    const discHex = formatHex(buildHdlcDisc(16, 1, 0)).replace(/\s+/g, "");
    assert.equal(writes.includes(discHex), false, "Diagnostic must NOT send DISC when no UA was received");
    assert.match(res.summaryText, /no DISC sent/i);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

function buildSampleAareApdu(): Uint8Array {
  // Minimal valid DLMS AARE (0x61) with result=0 (accepted)
  return new Uint8Array([
    0x61, 0x16,
    0xa1, 0x09, 0x06, 0x07, 0x60, 0x85, 0x74, 0x05, 0x08, 0x01, 0x01,
    0xa2, 0x03, 0x02, 0x01, 0x00,
    0xa3, 0x04, 0x02, 0x02, 0x00, 0x00,
  ]);
}

function assertSecretAbsentFromLogs(
  logsText: string,
  asciiPassword: string,
  passwordBytes: Uint8Array
): void {
  const spacedHex = formatHex(passwordBytes);
  const unspacedHex = spacedHex.replace(/\s+/g, "");
  assert.equal(logsText.includes(asciiPassword), false, "Logs must NOT contain ASCII LLS password");
  assert.equal(
    logsText.toUpperCase().includes(spacedHex),
    false,
    "Logs must NOT contain spaced hex LLS password"
  );
  assert.equal(
    logsText.toUpperCase().includes(unspacedHex),
    false,
    "Logs must NOT contain unspaced hex LLS password"
  );
}

test("Security: formatSanitizedDlmsHex redacts 0xAC in raw AARQ, Wrapper, HDLC, partial frames, and RX echoes while preserving NONE & non-AARQ 0xAC bytes", () => {
  const secret = "QuillLls#2026";
  const pwBytes = parsePasswordBytes(secret)!;

  // 1. NONE authentication AARQ must remain completely unchanged
  const noneAarq = buildAarqApdu("NONE", null);
  assert.equal(formatSanitizedDlmsHex(noneAarq), formatHex(noneAarq));
  const noneWrapper = buildWrapperFrame(16, 1, noneAarq);
  assert.equal(formatSanitizedDlmsHex(noneWrapper), formatHex(noneWrapper));

  // 2. LLS raw AARQ, Wrapper, and HDLC I-frame must redact 0xAC without modifying original buffers
  const llsAarq = buildAarqApdu("LLS", pwBytes);
  const originalSnapshot = formatHex(llsAarq);
  const sanitizedRaw = formatSanitizedDlmsHex(llsAarq);
  assert.match(sanitizedRaw, /\[REDACTED_0xAC\]/);
  assertSecretAbsentFromLogs(sanitizedRaw, secret, pwBytes);
  assert.equal(formatHex(llsAarq), originalSnapshot, "Original AARQ buffer must never be mutated");

  const llsWrapper = buildWrapperFrame(16, 1, llsAarq);
  const sanitizedWrapper = formatSanitizedDlmsHex(llsWrapper);
  assert.ok(sanitizedWrapper.startsWith("00 01 00 10 00 01"));
  assert.match(sanitizedWrapper, /\[REDACTED_0xAC\]/);
  assertSecretAbsentFromLogs(sanitizedWrapper, secret, pwBytes);

  const llsHdlc = buildHdlcIFrame(16, 1, 0, 0, 0, llsAarq);
  const sanitizedHdlc = formatSanitizedDlmsHex(llsHdlc);
  assert.ok(sanitizedHdlc.startsWith("7E A0"));
  assert.ok(sanitizedHdlc.endsWith("7E"));
  assert.match(sanitizedHdlc, /\[REDACTED_0xAC\]/);
  assertSecretAbsentFromLogs(sanitizedHdlc, secret, pwBytes);

  // 3. Partial / truncated HDLC frame cut inside 0xAC password must redact partial tail
  const partialHdlc = llsHdlc.slice(0, llsHdlc.length - 22);
  const sanitizedPartial = formatSanitizedDlmsHex(partialHdlc, { stageHint: "AARE_RX" });
  assert.match(sanitizedPartial, /\[REDACTED_PARTIAL_AARQ\]/);
  assertSecretAbsentFromLogs(sanitizedPartial, secret, pwBytes);

  // 4. Optical half-duplex RX echo with preamble noise bytes before echoed HDLC AARQ
  const echoedWithPreamble = new Uint8Array([0xff, 0x00, ...llsHdlc]);
  const sanitizedEcho = formatSanitizedDlmsHex(echoedWithPreamble, {
    spaced: false,
    stageHint: "AARE_RX",
  });
  assert.match(sanitizedEcho, /\[REDACTED_0xAC\]/);
  assertSecretAbsentFromLogs(sanitizedEcho, secret, pwBytes);

  // 5. Unparseable auth-stage bytes must be suppressed with safe diagnostic message
  const corruptedAuth = new Uint8Array([0x12, 0x34, 0x56, ...pwBytes, 0x78, 0x9a]);
  const suppressed = formatSanitizedDlmsHex(corruptedAuth, { stageHint: "AARE_TX" });
  assert.match(suppressed, /SAFE_DIAGNOSTIC/);
  assertSecretAbsentFromLogs(suppressed, secret, pwBytes);

  // 6. Non-AARQ frame containing 0xAC byte (e.g. GET-request with OBIS octet 172 = 0xAC) must NOT be redacted
  const getReqWithAc = buildGetRequestNormal(3, "1.0.172.7.0.255", 2);
  assert.equal(formatSanitizedDlmsHex(getReqWithAc), formatHex(getReqWithAc));
  const wrappedGet = buildWrapperFrame(16, 1, getReqWithAc);
  assert.equal(formatSanitizedDlmsHex(wrappedGet), formatHex(wrappedGet));

  // 7. sanitizeLogMessage must be idempotent
  const once = sanitizeLogMessage(`TX Wrapper: ${formatHex(llsWrapper)}`, "AARE_TX");
  const twice = sanitizeLogMessage(once, "AARE_TX");
  assert.equal(twice, once);
});

test("Security: TCP/IP LLS connect transmits exact unmodified AARQ payload while redacting all COMM_EVENTS traces", async () => {
  const originalFetch = globalThis.fetch;
  const transmittedFrames: string[] = [];
  const secret = "TcpMeterSecret#99";
  const pwBytes = parsePasswordBytes(secret)!;
  const expectedAarq = buildAarqApdu("LLS", pwBytes);
  const expectedWrapperHex = formatHex(buildWrapperFrame(16, 1, expectedAarq)).replace(/\s+/g, "");
  const aareWrapperHex = formatHex(buildWrapperFrame(1, 16, buildSampleAareApdu())).replace(/\s+/g, "");

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (url.endsWith("/api/dlms/connect")) {
      return new Response(JSON.stringify({ ok: true, sessionId: "tcp-sec-1" }), { status: 200 });
    }
    if (url.endsWith("/api/dlms/exchange")) {
      transmittedFrames.push(String(body.frameHex));
      return new Response(JSON.stringify({ ok: true, frameHex: aareWrapperHex }), { status: 200 });
    }
    if (url.endsWith("/api/dlms/disconnect")) {
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;

  try {
    COMM_EVENTS.clear();
    const client = new DlmsSessionClient();
    const cfg = {
      ...DEFAULT_CONNECTION_CONFIG,
      conn_mode: "TCP/IP" as const,
      ip: "127.0.0.1",
      port: 4059,
      auth_mode: "LLS" as const,
    };

    await client.connect(cfg, secret);
    assert.equal(client.connected, true);
    assert.equal(transmittedFrames.length, 1);
    assert.equal(
      transmittedFrames[0],
      expectedWrapperHex,
      "Transmitted TCP Wrapper AARQ must be byte-for-byte identical to original"
    );

    const exportedTrace = COMM_EVENTS.recent(0)
      .map((e) => `[${e.timestamp}] [${e.level}] [${e.stage}] ${e.message}`)
      .join("\n");
    assert.match(exportedTrace, /\[REDACTED_0xAC\]/);
    assertSecretAbsentFromLogs(exportedTrace, secret, pwBytes);

    await client.disconnect(cfg);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Security: Optical Sonda LLS connect transmits exact unmodified HDLC AARQ and redacts TX logs and half-duplex RX echo", async () => {
  const originalFetch = globalThis.fetch;
  const writes: string[] = [];
  const secret = "SondaKey!42";
  const pwBytes = parsePasswordBytes(secret)!;
  const expectedAarq = buildAarqApdu("LLS", pwBytes);
  const expectedAarqIFrameHex = formatHex(
    buildHdlcIFrame(16, 1, 0, 0, 0, expectedAarq)
  ).replace(/\s+/g, "");

  const uaInner = new Uint8Array([0xa0, 0x07, 0x21, 0x03, 0x73]);
  const uaFcs = calculateFcs16(uaInner);
  const uaHex = formatHex(
    new Uint8Array([0x7e, ...uaInner, uaFcs & 0xff, (uaFcs >> 8) & 0xff, 0x7e])
  ).replace(/\s+/g, "");

  const aareIFrame = buildHdlcIFrame(1, 16, 0, 0, 1, buildSampleAareApdu());
  // Note: meter responses use LLC E6 E7 00; adjust LLC byte 1 to E7 and recompute HCS/FCS or use parser-valid frame
  const aareFixed = new Uint8Array(aareIFrame);
  // In single-byte addresses: [0]=7E [1]=A0 [2]=len [3]=dest [4]=src [5]=ctrl [6..7]=HCS [8..10]=E6 E7 00
  aareFixed[9] = 0xe7;
  const hcs = calculateFcs16(aareFixed.slice(1, 6));
  aareFixed[6] = hcs & 0xff;
  aareFixed[7] = (hcs >> 8) & 0xff;
  const fcs = calculateFcs16(aareFixed.slice(1, aareFixed.length - 3));
  aareFixed[aareFixed.length - 3] = fcs & 0xff;
  aareFixed[aareFixed.length - 2] = (fcs >> 8) & 0xff;
  const aareHex = formatHex(aareFixed).replace(/\s+/g, "");

  let hdlcReadCount = 0;
  let simulateEcho = true;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : {};

    if (url.endsWith("/api/serial/open")) {
      return new Response(
        JSON.stringify({ ok: true, sessionId: "sonda-sec-1", portName: "COM6", pid: 888 }),
        { status: 200 }
      );
    }
    if (url.endsWith("/api/serial/state")) {
      return new Response(
        JSON.stringify({
          ok: true,
          portState: { baudRate: 9600, dataBits: 8, parity: "None", isOpen: true },
        }),
        { status: 200 }
      );
    }
    if (url.endsWith("/api/serial/drain")) {
      return new Response(JSON.stringify({ ok: true, drainedHex: "" }), { status: 200 });
    }
    if (url.endsWith("/api/serial/read-line")) {
      const bannerHex = formatHex(new TextEncoder().encode("/HLY5\\2EX518\r\n")).replace(/\s+/g, "");
      return new Response(JSON.stringify({ ok: true, hex: bannerHex }), { status: 200 });
    }
    if (url.endsWith("/api/serial/config")) {
      return new Response(
        JSON.stringify({
          ok: true,
          drainedHex: "",
          appliedBaudRate: 9600,
          appliedDataBits: 8,
          appliedParity: "None",
          isOpen: true,
        }),
        { status: 200 }
      );
    }
    if (url.endsWith("/api/serial/write")) {
      writes.push(String(body.hex));
      return new Response(
        JSON.stringify({
          ok: true,
          bytesRequested: String(body.hex).length / 2,
          bytesAccepted: String(body.hex).length / 2,
          flushed: true,
          wireTimeMs: 25,
          elapsedMs: 30,
        }),
        { status: 200 }
      );
    }
    if (url.endsWith("/api/serial/read-hdlc")) {
      hdlcReadCount++;
      if (hdlcReadCount === 1) {
        return new Response(
          JSON.stringify({ ok: true, frameHex: uaHex, rawRxHex: uaHex, bytesReceived: uaHex.length / 2 }),
          { status: 200 }
        );
      }
      if (simulateEcho && hdlcReadCount === 2) {
        // Simulate half-duplex RX echo of the AARE I-frame containing the LLS password!
        return new Response(
          JSON.stringify({
            ok: true,
            frameHex: expectedAarqIFrameHex,
            rawRxHex: `FF00${expectedAarqIFrameHex}`,
            bytesReceived: expectedAarqIFrameHex.length / 2 + 2,
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          ok: true,
          frameHex: aareHex,
          rawRxHex: aareHex,
          bytesReceived: aareFixed.length,
        }),
        { status: 200 }
      );
    }
    if (url.endsWith("/api/serial/close")) {
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;

  try {
    COMM_EVENTS.clear();
    const client = new DlmsSessionClient();
    const cfg = {
      ...DEFAULT_CONNECTION_CONFIG,
      conn_mode: "Optical Sonda" as const,
      com_port: "COM6",
      optical_mode: "IEC Mode E (300 -> 9600)" as const,
      auth_mode: "LLS" as const,
      com_delay_ms: 50,
      post_ack_delay_ms: 50,
    };

    await client.connect(cfg, secret);
    assert.equal(client.connected, true);
    assert.ok(
      writes.includes(expectedAarqIFrameHex),
      "Transmitted Optical Sonda HDLC AARQ I-Frame must be byte-for-byte identical to original"
    );

    const allEvents = COMM_EVENTS.recent(0);
    const exportedTrace = allEvents
      .map((e) => `[${e.timestamp}] [${e.level}] [${e.stage}] ${e.message}`)
      .join("\n");
    assert.match(exportedTrace, /\[REDACTED_0xAC\]/);
    assertSecretAbsentFromLogs(exportedTrace, secret, pwBytes);

    // Ensure NONE connection still logs AARQ hex normally
    COMM_EVENTS.clear();
    hdlcReadCount = 0;
    simulateEcho = false;
    await client.disconnect(cfg);
    const noneCfg = { ...cfg, auth_mode: "NONE" as const };
    await client.connect(noneCfg, "");
    const noneTrace = COMM_EVENTS.recent(0).map((e) => e.message).join("\n");
    assert.doesNotMatch(noneTrace, /REDACTED/);
    assert.ok(noneTrace.includes(formatHex(buildAarqApdu("NONE", null))));

    await client.disconnect(noneCfg);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("AARQ structure for NONE vs LOW/LLS (empty, ASCII, and hex passwords) never silently downgrades to NONE", () => {
  // 1. NONE authentication AARQ starts with 60 1D, has A1 + BE, and omits 8A/8B/AC
  const noneAarq = buildAarqApdu("NONE", null);
  assert.equal(
    formatHex(noneAarq),
    "60 1D A1 09 06 07 60 85 74 05 08 01 01 BE 10 04 0E 01 00 00 00 06 5F 1F 04 00 00 7E 1F FF FF"
  );
  // Even if password bytes are passed, NONE stays NONE
  assert.equal(formatHex(buildAarqApdu("NONE", parsePasswordBytes("ignored"))), formatHex(noneAarq));

  // 2. LOW alias normalizes to LLS
  assert.equal(normalizeAuthMode("LOW"), "LLS");
  assert.equal(normalizeAuthMode("low"), "LLS");
  assert.equal(normalizeAuthMode("LLS"), "LLS");
  assert.equal(parseStrictAuthMode("LOW"), "LLS");

  // 3. LLS / LOW with non-empty ASCII or hex password emits 8A, 8B (LLS OID), and AC
  const pw = parsePasswordBytes("12345678")!;
  const llsAarq = buildAarqApdu("LLS", pw);
  const lowAliasAarq = buildAarqApdu("LOW" as AuthMode, pw);
  assert.equal(formatHex(lowAliasAarq), formatHex(llsAarq));
  assert.equal(
    formatHex(llsAarq),
    "60 36 A1 09 06 07 60 85 74 05 08 01 01 8A 02 07 80 8B 07 60 85 74 05 08 02 01 AC 0A 80 08 31 32 33 34 35 36 37 38 BE 10 04 0E 01 00 00 00 06 5F 1F 04 00 00 7E 1F FF FF"
  );

  // 4. LLS / LOW with empty password (null or 0 bytes) still emits valid LLS AARQ (AC 02 80 00), never 60 1D NONE
  const expectedEmptyLlsHex =
    "60 2E A1 09 06 07 60 85 74 05 08 01 01 8A 02 07 80 8B 07 60 85 74 05 08 02 01 AC 02 80 00 BE 10 04 0E 01 00 00 00 06 5F 1F 04 00 00 7E 1F FF FF";
  assert.equal(formatHex(buildAarqApdu("LLS", null)), expectedEmptyLlsHex);
  assert.equal(formatHex(buildAarqApdu("LLS", new Uint8Array(0))), expectedEmptyLlsHex);
  assert.equal(formatHex(buildAarqApdu("LOW" as AuthMode, null)), expectedEmptyLlsHex);
  assert.notEqual(formatHex(buildAarqApdu("LOW" as AuthMode, null)), formatHex(noneAarq));

  // 5. Invalid hex password inputs and unsupported auth modes throw clear validation errors instead of downgrading
  assert.throws(() => parsePasswordBytes("hex:"), /empty after 'hex:'/i);
  assert.throws(() => parsePasswordBytes("hex:123"), /even number/i);
  assert.throws(() => parsePasswordBytes("hex:ZZZZ"), /Invalid character/i);
  assert.throws(() => buildAarqApdu("UNKNOWN_MODE" as AuthMode, null), /Unsupported DLMS authentication mode/i);
});

test("DlmsSessionClient.connect sends LLS AARQ even with LOW alias or empty password, rejects invalid hex password, and never logs secrets", async () => {
  const originalFetch = globalThis.fetch;
  const transmittedFrames: string[] = [];
  const aareWrapperHex = formatHex(buildWrapperFrame(1, 16, buildSampleAareApdu())).replace(/\s+/g, "");

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (url.endsWith("/api/dlms/connect")) {
      return new Response(JSON.stringify({ ok: true, sessionId: "tcp-low-1" }), { status: 200 });
    }
    if (url.endsWith("/api/dlms/exchange")) {
      transmittedFrames.push(String(body.frameHex));
      return new Response(JSON.stringify({ ok: true, frameHex: aareWrapperHex }), { status: 200 });
    }
    if (url.endsWith("/api/dlms/disconnect")) {
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;

  try {
    COMM_EVENTS.clear();
    const client = new DlmsSessionClient();
    const lowCfg = {
      ...DEFAULT_CONNECTION_CONFIG,
      conn_mode: "TCP/IP" as const,
      ip: "127.0.0.1",
      port: 4059,
      auth_mode: "LOW" as unknown as AuthMode,
    };

    // Empty password with LOW still sends LLS AARQ (AC 02 80 00), never NONE (60 1D)
    await client.connect(lowCfg, "");
    assert.equal(client.connected, true);
    const expectedEmptyLlsWrapper = formatHex(
      buildWrapperFrame(16, 1, buildAarqApdu("LLS", null))
    ).replace(/\s+/g, "");
    assert.equal(transmittedFrames[0], expectedEmptyLlsWrapper);
    assert.equal(transmittedFrames[0].includes("601D"), false);
    assert.match(COMM_EVENTS.recent(0).map((e) => e.message).join("\n"), /\[REDACTED_0xAC\]/);

    await client.disconnect(lowCfg);

    // Invalid hex password throws validation error before transmitting
    const beforeRejectCount = transmittedFrames.length;
    await assert.rejects(() => client.connect(lowCfg, "hex:"), /empty after 'hex:'/i);
    assert.equal(transmittedFrames.length, beforeRejectCount);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("parseAareApdu decodes ACSE service-user diagnostics (11, 12, 13, 14), distinguishes service-provider, and handles missing/malformed 0xA3", () => {
  const buildRejectedAare = (diagTlv: number[]): Uint8Array => {
    const appCtx = [0xa1, 0x09, 0x06, 0x07, 0x60, 0x85, 0x74, 0x05, 0x08, 0x01, 0x01];
    const res = [0xa2, 0x03, 0x02, 0x01, 0x01]; // result = 1 (rejected-permanent)
    const body = [...appCtx, ...res, ...diagTlv];
    return new Uint8Array([0x61, body.length, ...body]);
  };

  // 1. ACSE service-user diagnostics 11, 12, 13, 14
  const userCases: Array<[number, string]> = [
    [11, "authentication-mechanism-name-not-recognised"],
    [12, "authentication-mechanism-name-required"],
    [13, "authentication-failure"],
    [14, "authentication-required"],
  ];

  for (const [code, expectedName] of userCases) {
    const aare = buildRejectedAare([0xa3, 0x05, 0xa1, 0x03, 0x02, 0x01, code]);
    const parsed = parseAareApdu(aare);
    assert.equal(parsed.accepted, false);
    assert.equal(parsed.result, 1);
    assert.equal(parsed.resultLabel, "rejected-permanent");
    assert.equal(parsed.diagnosticSource, "acse-service-user");
    assert.equal(parsed.diagnosticCode, code);
    assert.equal(parsed.diagnosticName, expectedName);
    assert.match(parsed.diagnostic, /source=acse-service-user/);
    assert.ok(parsed.diagnostic.includes(`diagnostic=${code} (${expectedName})`));
    assert.equal(classifyOpticalProtocolError("DLMS_ASSOCIATION", parsed.diagnostic), "DLMS_AARE_FAILURE");
  }

  // 2. ACSE service-provider diagnostics (0xA2) must be distinguished from service-user
  const providerCases: Array<[number, string]> = [
    [0, "null"],
    [1, "no-reason-given"],
    [2, "no-common-acse-version"],
  ];

  for (const [code, expectedName] of providerCases) {
    const aare = buildRejectedAare([0xa3, 0x05, 0xa2, 0x03, 0x02, 0x01, code]);
    const parsed = parseAareApdu(aare);
    assert.equal(parsed.accepted, false);
    assert.equal(parsed.result, 1);
    assert.equal(parsed.diagnosticSource, "acse-service-provider");
    assert.equal(parsed.diagnosticCode, code);
    assert.equal(parsed.diagnosticName, expectedName);
    assert.match(parsed.diagnostic, /source=acse-service-provider/);
    assert.ok(parsed.diagnostic.includes(`diagnostic=${code} (${expectedName})`));
  }

  // 3. Missing 0xA3 result-source-diagnostic
  const missingA3 = parseAareApdu(buildRejectedAare([]));
  assert.equal(missingA3.accepted, false);
  assert.equal(missingA3.result, 1);
  assert.equal(missingA3.diagnosticSource, "missing");
  assert.equal(missingA3.diagnosticCode, null);
  assert.match(missingA3.diagnostic, /source=missing/);

  // 4. Malformed 0xA3 variants (must not crash and must flag malformed)
  const malformedVariants: Uint8Array[] = [
    // Unexpected choice tag inside 0xA3 (raw 0x02 instead of 0xA1/0xA2)
    buildRejectedAare([0xa3, 0x03, 0x02, 0x01, 0x0d]),
    // 0xA1 choice missing INTEGER 0x02 tag
    buildRejectedAare([0xa3, 0x05, 0xa1, 0x03, 0x04, 0x01, 0x0d]),
    // Zero-length INTEGER inside 0xA1
    buildRejectedAare([0xa3, 0x04, 0xa1, 0x02, 0x02, 0x00]),
    // Truncated 0xA3 declared length exceeding AARE bounds
    new Uint8Array([
      0x61, 0x16,
      0xa1, 0x09, 0x06, 0x07, 0x60, 0x85, 0x74, 0x05, 0x08, 0x01, 0x01,
      0xa2, 0x03, 0x02, 0x01, 0x01,
      0xa3, 0x0a, 0xa1, 0x03, 0x02, 0x01,
    ]),
  ];

  for (const malformed of malformedVariants) {
    const parsed = parseAareApdu(malformed);
    assert.equal(parsed.accepted, false);
    assert.equal(parsed.result, 1);
    assert.equal(parsed.diagnosticSource, "malformed");
    assert.equal(parsed.diagnosticCode, null);
    assert.match(parsed.diagnostic, /source=malformed/);
  }

  // 5. Accepted AARE (result=0) still returns accepted=true
  const acceptedAare = new Uint8Array([
    0x61, 0x17,
    0xa1, 0x09, 0x06, 0x07, 0x60, 0x85, 0x74, 0x05, 0x08, 0x01, 0x01,
    0xa2, 0x03, 0x02, 0x01, 0x00,
    0xa3, 0x05, 0xa1, 0x03, 0x02, 0x01, 0x00,
  ]);
  const accepted = parseAareApdu(acceptedAare);
  assert.equal(accepted.accepted, true);
  assert.equal(accepted.result, 0);
  assert.equal(accepted.diagnosticSource, "acse-service-user");
  assert.equal(accepted.diagnosticCode, 0);
});



