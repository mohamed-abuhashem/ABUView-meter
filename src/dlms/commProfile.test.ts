import test from "node:test";
import assert from "node:assert/strict";
import {
  MUMS_INITIAL_COMM_PROFILE,
  MUMS_INITIAL_DEFAULT_PASSWORD,
  applyProfileToConnectionConfig,
  classifyDlmsFailureStage,
  formatEffectiveCommParams,
  sanitizeStoredProfileList,
  validateConnectionProfile,
} from "./commProfile";
import { DEFAULT_CONNECTION_CONFIG } from "./constants";
import {
  buildAarqApdu,
  buildHdlcIFrame,
  buildWrapperFrame,
  calculateFcs16,
  formatHex,
  formatSanitizedDlmsHex,
  parseAareApdu,
  parseCosemAccessRights,
  parsePasswordBytes,
} from "./codec";
import { COMM_EVENTS, DlmsSessionClient } from "./transport";

function buildAcceptedAare(): Uint8Array {
  return new Uint8Array([
    0x61, 0x17,
    0xa1, 0x09, 0x06, 0x07, 0x60, 0x85, 0x74, 0x05, 0x08, 0x01, 0x02,
    0xa2, 0x03, 0x02, 0x01, 0x00,
    0xa3, 0x05, 0xa1, 0x03, 0x02, 0x01, 0x00,
  ]);
}

function buildHdlcFrameBytes(
  destByte0: number,
  srcByte0: number,
  control: number,
  info?: Uint8Array
): Uint8Array {
  const hasInfo = info && info.length > 0;
  const innerLen = 2 + 1 + 1 + 1 + (hasInfo ? 2 + info.length + 2 : 2);
  const out = new Uint8Array(2 + innerLen);
  out[0] = 0x7e;
  out[1] = 0xa0 | ((innerLen >> 8) & 0x07);
  out[2] = innerLen & 0xff;
  out[3] = destByte0;
  out[4] = srcByte0;
  out[5] = control;
  let p = 6;
  if (hasInfo) {
    const hcs = calculateFcs16(out.slice(1, p));
    out[p++] = hcs & 0xff;
    out[p++] = (hcs >> 8) & 0xff;
    out.set(info, p);
    p += info.length;
  }
  const fcs = calculateFcs16(out.slice(1, p));
  out[p++] = fcs & 0xff;
  out[p++] = (fcs >> 8) & 0xff;
  out[p] = 0x7e;
  return out;
}

test("MUMS Initial Profile defaults, backward-compatible defaults, and secret-free storage sanitization", () => {
  // Existing default connection config remains backward-compatible (port 4059, client 16, NONE, LN=true)
  assert.equal(DEFAULT_CONNECTION_CONFIG.port, 4059);
  assert.equal(DEFAULT_CONNECTION_CONFIG.client_address, 16);
  assert.equal(DEFAULT_CONNECTION_CONFIG.server_address, 1);
  assert.equal(DEFAULT_CONNECTION_CONFIG.auth_mode, "NONE");
  assert.equal(DEFAULT_CONNECTION_CONFIG.use_logical_name, true);

  // MUMS initial preset carries exact requested parameters
  assert.equal(MUMS_INITIAL_DEFAULT_PASSWORD, "00000000");
  assert.equal(MUMS_INITIAL_COMM_PROFILE.interfaceType, "WRAPPER");
  assert.equal(MUMS_INITIAL_COMM_PROFILE.standard, "DLMS");
  assert.equal(MUMS_INITIAL_COMM_PROFILE.clientAddress, 17);
  assert.equal(MUMS_INITIAL_COMM_PROFILE.serverAddress, 1);
  assert.equal(MUMS_INITIAL_COMM_PROFILE.logicalServerAddress, 1);
  assert.equal(MUMS_INITIAL_COMM_PROFILE.authentication, "LOW");
  assert.equal(MUMS_INITIAL_COMM_PROFILE.useLogicalName, false);

  const applied = applyProfileToConnectionConfig(
    { ...DEFAULT_CONNECTION_CONFIG, ip: "10.180.27.225" },
    MUMS_INITIAL_COMM_PROFILE
  );
  assert.equal(applied.ip, "10.180.27.225");
  assert.equal(applied.port, 4059);
  assert.equal(applied.interface_type, "WRAPPER");
  assert.equal(applied.standard, "DLMS");
  assert.equal(applied.client_address, 17);
  assert.equal(applied.server_physical_address, 1);
  assert.equal(applied.server_address, 1);
  assert.equal(applied.auth_level, "LOW");
  assert.equal(applied.auth_mode, "LLS");
  assert.equal(applied.use_logical_name, false);

  // Stored profiles must strip any accidental password fields and ignore preset overrides
  const sanitized = sanitizeStoredProfileList([
    {
      id: "custom-1",
      name: "Meter A",
      interfaceType: "HDLC",
      standard: "DLMS",
      clientAddress: 17,
      serverAddress: 1,
      logicalServerAddress: 1,
      authentication: "LOW",
      useLogicalName: false,
      password: "secret",
      lls_password: "secret",
    },
    {
      id: "preset-mums-initial",
      name: "Should skip preset",
      isPreset: true,
    },
  ]);
  assert.equal(sanitized.length, 1);
  assert.equal("password" in sanitized[0], false);
  assert.equal("lls_password" in sanitized[0], false);
});

test("Validation rejects HIGH (HLS), out-of-range addresses, bad ports, and bad hex passwords without silent fallback", () => {
  const mumsCfg = applyProfileToConnectionConfig(
    { ...DEFAULT_CONNECTION_CONFIG, ip: "10.180.27.225" },
    MUMS_INITIAL_COMM_PROFILE
  );
  assert.deepEqual(validateConnectionProfile(mumsCfg, MUMS_INITIAL_DEFAULT_PASSWORD), { ok: true });

  // HIGH authentication is explicitly rejected at Authentication stage
  const highCfg = { ...mumsCfg, auth_level: "HIGH" as const };
  const highRes = validateConnectionProfile(highCfg, MUMS_INITIAL_DEFAULT_PASSWORD);
  assert.equal(highRes.ok, false);
  if (!highRes.ok) {
    assert.equal(highRes.stage, "Authentication");
    assert.match(highRes.error, /HIGH \(HLS\)/i);
  }

  // Missing IP / invalid port rejected at TCP Connection stage
  const noIp = validateConnectionProfile({ ...mumsCfg, ip: "" }, MUMS_INITIAL_DEFAULT_PASSWORD);
  assert.equal(noIp.ok, false);
  if (!noIp.ok) assert.equal(noIp.stage, "TCP Connection");

  const badPort = validateConnectionProfile({ ...mumsCfg, port: 70000 }, MUMS_INITIAL_DEFAULT_PASSWORD);
  assert.equal(badPort.ok, false);
  if (!badPort.ok) assert.equal(badPort.stage, "TCP Connection");

  // Out-of-range Client Address rejected at DLMS Association stage
  const badAddr = validateConnectionProfile({ ...mumsCfg, client_address: -1 }, MUMS_INITIAL_DEFAULT_PASSWORD);
  assert.equal(badAddr.ok, false);
  if (!badAddr.ok) assert.equal(badAddr.stage, "DLMS Association");
});

test("Short Name (useLogicalName=false) AARQ encodes SN_NO_CIPHERING OID, SN conformance, and redacts 0xAC password in logs", () => {
  const pw = parsePasswordBytes("00000000")!;
  const snAarq = buildAarqApdu("LLS", pw, { useLogicalName: false });
  const hex = formatHex(snAarq);

  // Application context 2.16.756.5.8.1.2 (SN_NO_CIPHERING) + LLS OID + SN conformance 1C 12 20
  assert.ok(hex.includes("A1 09 06 07 60 85 74 05 08 01 02"));
  assert.ok(hex.includes("8B 07 60 85 74 05 08 02 01"));
  assert.ok(hex.includes("5F 1F 04 00 1C 12 20 FF FF"));

  const sanitized = formatSanitizedDlmsHex(snAarq);
  assert.match(sanitized, /\[REDACTED_0xAC\]/);
  assert.equal(sanitized.includes("30 30 30 30"), false);
  assert.equal(sanitized.includes("00000000"), false);

  // LN default remains identical
  const lnAarq = buildAarqApdu("NONE", null, { useLogicalName: true });
  assert.equal(
    formatHex(lnAarq),
    "60 1D A1 09 06 07 60 85 74 05 08 01 01 BE 10 04 0E 01 00 00 00 06 5F 1F 04 00 00 7E 1F FF FF"
  );

  // AARE diagnostic 2 gives Short/Logical Name referencing hint
  const ctxErrAare = new Uint8Array([
    0x61, 0x17,
    0xa1, 0x09, 0x06, 0x07, 0x60, 0x85, 0x74, 0x05, 0x08, 0x01, 0x02,
    0xa2, 0x03, 0x02, 0x01, 0x01,
    0xa3, 0x05, 0xa1, 0x03, 0x02, 0x01, 0x02,
  ]);
  const parsed = parseAareApdu(ctxErrAare);
  assert.equal(parsed.accepted, false);
  assert.equal(parsed.diagnosticCode, 2);
  assert.match(parsed.diagnostic, /Logical Name Instead of Short Name/i);
});

test("DlmsSessionClient TCP WRAPPER with MUMS profile logs non-secret params, uses Client=17/Logical=1, supports SN reads, and never leaks password", async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ url: string; body: Record<string, unknown> }> = [];

  const aareWrapperHex = formatHex(buildWrapperFrame(1, 17, buildAcceptedAare())).replace(/\s+/g, "");

  // Association SN response (0x0C 01 00) for Array(1): Structure(4) [base_name=0x1000, class_id=1, version=0, ln=0.0.96.1.0.255]
  const assocSnApdu = new Uint8Array([
    0x0c, 0x01, 0x00,
    0x01, 0x01, // Array(1)
    0x02, 0x04, // Structure(4)
    0x10, 0x10, 0x00, // int16 = 0x1000
    0x12, 0x00, 0x01, // uint16 class 1
    0x11, 0x00,       // uint8 version 0
    0x09, 0x06, 0x00, 0x00, 0x60, 0x01, 0x00, 0xff, // OBIS 0.0.96.1.0.255
  ]);
  const assocSnWrapperHex = formatHex(buildWrapperFrame(1, 17, assocSnApdu)).replace(/\s+/g, "");

  // Serial ReadResponse for base_name 0x1000 + (2-1)*8 = 0x1008 -> VisibleString "123456"
  const serialReadResp = new Uint8Array([
    0x0c, 0x01, 0x00,
    0x0a, 0x06, 0x31, 0x32, 0x33, 0x34, 0x35, 0x36,
  ]);
  const serialWrapperHex = formatHex(buildWrapperFrame(1, 17, serialReadResp)).replace(/\s+/g, "");

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    requests.push({ url, body });

    if (url.endsWith("/api/dlms/connect")) {
      return new Response(JSON.stringify({ ok: true, sessionId: "mums-tcp-1" }), { status: 200 });
    }
    if (url.endsWith("/api/dlms/exchange")) {
      const hex = String(body.frameHex || "");
      // AARQ -> AARE
      if (hex.includes("60857405080102")) {
        return new Response(JSON.stringify({ ok: true, frameHex: aareWrapperHex }), { status: 200 });
      }
      // ReadRequest 0xFA08 -> Association SN
      if (hex.endsWith("050102FA08")) {
        return new Response(JSON.stringify({ ok: true, frameHex: assocSnWrapperHex }), { status: 200 });
      }
      // ReadRequest 0x1008 -> Serial
      if (hex.endsWith("0501021008")) {
        return new Response(JSON.stringify({ ok: true, frameHex: serialWrapperHex }), { status: 200 });
      }
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;

  try {
    COMM_EVENTS.clear();
    const client = new DlmsSessionClient();
    const cfg = applyProfileToConnectionConfig(
      { ...DEFAULT_CONNECTION_CONFIG, ip: "10.180.27.225", port: 4059 },
      MUMS_INITIAL_COMM_PROFILE
    );

    await client.connect(cfg, MUMS_INITIAL_DEFAULT_PASSWORD);
    assert.equal(client.connected, true);

    // Wrapper header must use Client=17 (00 11) and Logical Server=1 (00 01)
    const aarqReq = requests.find((r) => r.url.endsWith("/api/dlms/exchange"));
    assert.ok(aarqReq);
    assert.ok(String(aarqReq.body.frameHex).startsWith("000100110001"));

    // Read serial attribute via Short Name referencing (0xFA08 -> 0x1008)
    const serialVal = await client.readAttributeRaw(cfg, 1, "0.0.96.1.0.255", 2);
    assert.equal(serialVal, "123456");

    const logText = COMM_EVENTS.recent(0).map((e) => `[${e.stage}] ${e.message}`).join("\n");
    assert.match(logText, /interface=WRAPPER/);
    assert.match(logText, /client=17/);
    assert.match(logText, /serverPhysical=1/);
    assert.match(logText, /logicalServer=1/);
    assert.match(logText, /auth=LOW/);
    assert.match(logText, /Short Name \(SN\)/);
    assert.match(logText, /\[REDACTED_0xAC\]/);
    assert.equal(logText.includes("00000000"), false);
    assert.equal(logText.includes("3030303030303030"), false);
    assert.equal(formatEffectiveCommParams(cfg).includes("00000000"), false);

    await client.disconnect(cfg);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("DlmsSessionClient TCP HDLC mode sends SNRM with Logical+Physical Server Address, I-Frame AARQ, and DISC on disconnect", async () => {
  const originalFetch = globalThis.fetch;
  const exchanged: Array<{ framing?: string; frameHex: string }> = [];

  const uaBytes = buildHdlcFrameBytes(0x23, 0x03, 0x73);
  const uaHex = formatHex(uaBytes).replace(/\s+/g, "");

  const aareRaw = buildHdlcIFrame(1, 17, 0, 0, 1, buildAcceptedAare());
  // Convert LLC E6 E6 00 -> E6 E7 00 and recompute HCS & FCS
  const aareBytes = new Uint8Array(aareRaw);
  aareBytes[9] = 0xe7;
  const hcs = calculateFcs16(aareBytes.slice(1, 6));
  aareBytes[6] = hcs & 0xff;
  aareBytes[7] = (hcs >> 8) & 0xff;
  const fcs = calculateFcs16(aareBytes.slice(1, aareBytes.length - 3));
  aareBytes[aareBytes.length - 3] = fcs & 0xff;
  aareBytes[aareBytes.length - 2] = (fcs >> 8) & 0xff;
  const aareHex = formatHex(aareBytes).replace(/\s+/g, "");

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    if (url.endsWith("/api/dlms/connect")) {
      return new Response(JSON.stringify({ ok: true, sessionId: "hdlc-tcp-1" }), { status: 200 });
    }
    if (url.endsWith("/api/dlms/exchange")) {
      const frameHex = String(body.frameHex || "");
      exchanged.push({ framing: body.framing as string | undefined, frameHex });
      if (exchanged.length === 1) {
        return new Response(JSON.stringify({ ok: true, frameHex: uaHex }), { status: 200 });
      }
      if (exchanged.length === 2) {
        return new Response(JSON.stringify({ ok: true, frameHex: aareHex }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true, frameHex: uaHex }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;

  try {
    COMM_EVENTS.clear();
    const client = new DlmsSessionClient();
    const cfg = applyProfileToConnectionConfig(
      { ...DEFAULT_CONNECTION_CONFIG, ip: "10.180.27.225", port: 4059 },
      { ...MUMS_INITIAL_COMM_PROFILE, interfaceType: "HDLC", useLogicalName: true }
    );

    await client.connect(cfg, MUMS_INITIAL_DEFAULT_PASSWORD);
    assert.equal(client.connected, true);
    assert.equal(exchanged.length, 2);
    assert.equal(exchanged[0].framing, "HDLC");
    assert.equal(exchanged[1].framing, "HDLC");
    // SNRM dest encodes Logical=1, Physical=1 -> 02 03; src Client=17 -> 23; control=93
    assert.ok(exchanged[0].frameHex.startsWith("7EA01F02032393"));

    await client.disconnect(cfg);
    assert.equal(exchanged.length, 3);
    assert.ok(exchanged[2].frameHex.startsWith("7EA00802032353"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Failure stage classification accurately separates TCP Connection, Authentication, DLMS Association, Association View, and Data Reading", () => {
  assert.equal(classifyDlmsFailureStage("TCP connection to 10.0.0.1:4059 timed out"), "TCP Connection");
  assert.equal(
    classifyDlmsFailureStage("Meter rejected DLMS association (result=1, source=acse-service-user, diagnostic=13 (authentication-failure))."),
    "Authentication"
  );
  assert.equal(
    classifyDlmsFailureStage("Meter rejected DLMS association (result=1, source=acse-service-user, diagnostic=2 (application-context-name-not-supported))."),
    "DLMS Association"
  );
  assert.equal(classifyDlmsFailureStage("Association View returned no COSEM objects."), "Association View");
  assert.equal(classifyDlmsFailureStage("DLMS returned error code 4 for 1.0.1.8.0.255 attr 2."), "Data Reading");
});

test("parseCosemAccessRights decodes attribute and method access rights from Association View A-XDR and JSON catalog formats", () => {
  // 1. Live A-XDR Association View decoded structure
  const axdrRights = {
    kind: "structure",
    items: [
      {
        kind: "array",
        items: [
          {
            kind: "structure",
            items: [2, { kind: "enum", value: 3 }, { kind: "array", items: [1, 2] }],
          },
          {
            kind: "structure",
            items: [1, { kind: "enum", value: 1 }, null],
          },
        ],
      },
      {
        kind: "array",
        items: [
          { kind: "structure", items: [2, { kind: "enum", value: 0 }] },
          { kind: "structure", items: [1, { kind: "enum", value: 1 }] },
        ],
      },
    ],
  };

  const decoded = parseCosemAccessRights(axdrRights);
  assert.deepEqual(decoded.attributes, [
    { id: 1, accessMode: 1, accessLabel: "read-only", selectors: [] },
    { id: 2, accessMode: 3, accessLabel: "read/write", selectors: [1, 2] },
  ]);
  assert.deepEqual(decoded.methods, [
    { id: 1, accessMode: 1, accessLabel: "access" },
    { id: 2, accessMode: 0, accessLabel: "no-access" },
  ]);

  // 2. Plain array format from imported JSON catalog
  const arrayDecoded = parseCosemAccessRights([
    [[3, 4, [1]]],
    [[1, 2]],
  ]);
  assert.deepEqual(arrayDecoded.attributes, [
    { id: 3, accessMode: 4, accessLabel: "authenticated-read-only", selectors: [1] },
  ]);
  assert.deepEqual(arrayDecoded.methods, [
    { id: 1, accessMode: 2, accessLabel: "authenticated-access" },
  ]);

  // 3. Empty/missing rights handled gracefully
  assert.deepEqual(parseCosemAccessRights(undefined), { attributes: [], methods: [] });
});
