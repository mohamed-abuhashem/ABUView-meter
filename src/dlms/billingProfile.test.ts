import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_BILLING_PROFILE_OBIS,
  REQUIRED_BILLING_OBIS,
  buildBillingColumns,
  decodeBillingBufferRows,
  readBillingProfileData,
  resolveDefaultBillingObis,
  validateBillingReadRequest,
} from "./billingProfile";
import { buildAarqApdu, buildWrapperFrame, formatHex, obisToBytes } from "./codec";
import { DEFAULT_CONNECTION_CONFIG } from "./constants";
import { COMM_EVENTS, DlmsSessionClient } from "./transport";
import { buildBillingCsvContent, buildXlsxBytes } from "../utils/billingExport";

function encodeAxdrInt8(v: number): number[] {
  return [0x0f, v & 0xff];
}
function encodeAxdrUint16(v: number): number[] {
  return [0x12, (v >> 8) & 0xff, v & 0xff];
}
function encodeAxdrUint32(v: number): number[] {
  const u = v >>> 0;
  return [0x06, (u >> 24) & 0xff, (u >> 16) & 0xff, (u >> 8) & 0xff, u & 0xff];
}
function encodeAxdrEnum(v: number): number[] {
  return [0x16, v & 0xff];
}
function encodeAxdrOctetString(bytes: number[]): number[] {
  if (bytes.length < 0x80) return [0x09, bytes.length, ...bytes];
  if (bytes.length <= 0xff) return [0x09, 0x81, bytes.length, ...bytes];
  return [0x09, 0x82, (bytes.length >> 8) & 0xff, bytes.length & 0xff, ...bytes];
}
function encodeAxdrLen(len: number): number[] {
  if (len < 0x80) return [len];
  if (len <= 0xff) return [0x81, len];
  return [0x82, (len >> 8) & 0xff, len & 0xff];
}
function encodeAxdrArray(items: number[][]): number[] {
  return [0x01, ...encodeAxdrLen(items.length), ...items.flat()];
}
function encodeAxdrStructure(items: number[][]): number[] {
  return [0x02, ...encodeAxdrLen(items.length), ...items.flat()];
}
function encodeDlmsClockBytes(
  year: number,
  month: number,
  day: number,
  hour: number,
  min: number,
  sec: number
): number[] {
  return [
    (year >> 8) & 0xff,
    year & 0xff,
    month & 0xff,
    day & 0xff,
    0xff,
    hour & 0xff,
    min & 0xff,
    sec & 0xff,
    0x00,
    0x80,
    0x00,
    0x00,
  ];
}

function buildGetResponseNormalOk(dataBytes: number[], invokeId = 0xc1): Uint8Array {
  return new Uint8Array([0xc4, 0x01, invokeId, 0x00, ...dataBytes]);
}

function buildGetResponseNormalError(errorCode: number, invokeId = 0xc1): Uint8Array {
  return new Uint8Array([0xc4, 0x01, invokeId, 0x01, errorCode & 0xff]);
}

function buildGetResponseDataBlockOk(
  blockNumber: number,
  lastBlock: boolean,
  chunk: Uint8Array,
  invokeId = 0xc1
): Uint8Array {
  const b = blockNumber >>> 0;
  const lenBytes = encodeAxdrLen(chunk.length);
  return new Uint8Array([
    0xc4,
    0x02,
    invokeId,
    lastBlock ? 0x01 : 0x00,
    (b >> 24) & 0xff,
    (b >> 16) & 0xff,
    (b >> 8) & 0xff,
    b & 0xff,
    0x00,
    ...lenBytes,
    ...chunk,
  ]);
}

function buildSampleAareWrapperHex(): string {
  const aare = new Uint8Array([
    0x61, 0x16,
    0xa1, 0x09, 0x06, 0x07, 0x60, 0x85, 0x74, 0x05, 0x08, 0x01, 0x01,
    0xa2, 0x03, 0x02, 0x01, 0x00,
    0xa3, 0x04, 0x02, 0x02, 0x00, 0x00,
  ]);
  return formatHex(buildWrapperFrame(1, 16, aare)).replace(/\s+/g, "");
}

function parseObisFromGetRequest(apdu: Uint8Array): {
  reqType: number;
  classId: number;
  obis: string;
  attrIndex: number;
  selective: boolean;
  accessSelector: number | null;
  blockNumber: number | null;
} {
  const reqType = apdu[1];
  if (reqType === 0x02) {
    const blockNumber =
      ((apdu[3] << 24) | (apdu[4] << 16) | (apdu[5] << 8) | apdu[6]) >>> 0;
    return {
      reqType,
      classId: 0,
      obis: "",
      attrIndex: 0,
      selective: false,
      accessSelector: null,
      blockNumber,
    };
  }
  const classId = (apdu[3] << 8) | apdu[4];
  const obis = Array.from(apdu.slice(5, 11)).join(".");
  const attrIndex = apdu[11];
  const selective = apdu[12] === 0x01;
  const accessSelector = selective ? apdu[13] : null;
  return {
    reqType,
    classId,
    obis,
    attrIndex,
    selective,
    accessSelector,
    blockNumber: null,
  };
}

function unwrapTcpWrapper(frameHex: string): Uint8Array {
  const bytes = new Uint8Array(frameHex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(frameHex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes.slice(8);
}

test("Billing defaults & validation handle Daily/Monthly OBIS, date strings, and entry ranges", () => {
  assert.equal(DEFAULT_BILLING_PROFILE_OBIS.daily, "1.0.98.2.0.255");
  assert.equal(DEFAULT_BILLING_PROFILE_OBIS.monthly, "1.0.98.1.0.255");
  assert.equal(
    resolveDefaultBillingObis("daily", [{ class_id: 7, version: 0, logical_name: "0.0.98.2.0.255" }]),
    "0.0.98.2.0.255"
  );
  assert.equal(resolveDefaultBillingObis("monthly", []), "1.0.98.1.0.255");

  assert.equal(validateBillingReadRequest("all", {}, 0).ok, true);

  const missingTime = validateBillingReadRequest("time", { fromTime: "", toTime: "2026-01-02" }, 10);
  assert.equal(missingTime.ok, false);

  const invertedTime = validateBillingReadRequest(
    "time",
    { fromTime: "2026-01-10", toTime: "2026-01-05" },
    10
  );
  assert.equal(invertedTime.ok, false);
  if (!invertedTime.ok) assert.match(invertedTime.error, /earlier than or equal/i);

  assert.equal(
    validateBillingReadRequest("time", { fromTime: "2026-01-01", toTime: "2026-01-31" }, 10).ok,
    true
  );

  const emptyBufEntry = validateBillingReadRequest("entry", { startEntry: 1, endEntry: 1 }, 0);
  assert.equal(emptyBufEntry.ok, false);
  if (!emptyBufEntry.ok) assert.match(emptyBufEntry.error, /empty buffer/i);

  const overEntry = validateBillingReadRequest("entry", { startEntry: 1, endEntry: 12 }, 10);
  assert.equal(overEntry.ok, false);
  if (!overEntry.ok) assert.match(overEntry.error, /exceeds available Entries in Use \(10\)/);

  assert.deepEqual(
    validateBillingReadRequest("entry", { startEntry: 2, endEntry: 5 }, 10),
    { ok: true, startEntry: 2, endEntry: 5 }
  );
});

test("buildBillingColumns includes ONLY Billing Date/Time + 4 requested OBIS codes regardless of capture order or extra parameters", () => {
  // Shuffled order + extra unrelated OBIS (1.0.1.6.0.255) + missing 1.0.140.129.0.255 & 1.0.0.29.0.255
  const captureObjects = [
    {
      index: 0,
      classId: 3,
      logicalName: "1.0.3.8.0.255",
      attributeIndex: 2,
      dataIndex: 0,
      scale: 0.01,
      unit: "kvarh",
      scalerUnitSource: "meter" as const,
      isClock: false,
      isRequiredBillingObis: true,
    },
    {
      index: 1,
      classId: 4,
      logicalName: "1.0.1.6.0.255", // unrelated max demand — MUST be excluded
      attributeIndex: 2,
      dataIndex: 0,
      scale: 0.001,
      unit: "kW",
      scalerUnitSource: "meter" as const,
      isClock: false,
      isRequiredBillingObis: false,
    },
    {
      index: 2,
      classId: 8,
      logicalName: "0.0.1.0.0.255",
      attributeIndex: 2,
      dataIndex: 0,
      scale: null,
      unit: "",
      scalerUnitSource: "none" as const,
      isClock: true,
      isRequiredBillingObis: false,
    },
    {
      index: 3,
      classId: 3,
      logicalName: "1.0.1.8.0.255",
      attributeIndex: 2,
      dataIndex: 0,
      scale: 0.001,
      unit: "kWh",
      scalerUnitSource: "meter" as const,
      isClock: false,
      isRequiredBillingObis: true,
    },
  ];

  const columns = buildBillingColumns(captureObjects);
  assert.equal(columns.length, 5, "Must return ONLY Timestamp + 4 required Billing OBIS columns");
  assert.equal(columns.some((c) => c.obis === "1.0.1.6.0.255"), false);

  const tsCol = columns[0];
  assert.equal(tsCol.isTimestamp, true);
  assert.equal(tsCol.captureIndex, 2);

  const balanceCol = columns.find((c) => c.obis === "1.0.140.129.0.255")!;
  assert.equal(balanceCol.available, false);

  const monthlyAmtCol = columns.find((c) => c.obis === "1.0.0.29.0.255")!;
  assert.equal(monthlyAmtCol.available, false);

  const activeCol = columns.find((c) => c.obis === "1.0.1.8.0.255")!;
  assert.equal(activeCol.available, true);
  assert.equal(activeCol.captureIndex, 3);

  const reactiveCol = columns.find((c) => c.obis === "1.0.3.8.0.255")!;
  assert.equal(reactiveCol.available, true);
  assert.equal(reactiveCol.captureIndex, 0);

  const bufferBytes = new Uint8Array(
    encodeAxdrArray([
      encodeAxdrStructure([
        encodeAxdrUint32(450), // col 0: Reactive +R => 4.5 kvarh
        encodeAxdrUint32(9999), // col 1: Unrelated 1.0.1.6.0.255 => ignored
        encodeAxdrOctetString(encodeDlmsClockBytes(2026, 3, 1, 0, 0, 0)), // col 2: Clock
        encodeAxdrUint32(12500), // col 3: Active +A => 12.5 kWh
      ]),
    ])
  );

  const rows = decodeBillingBufferRows(bufferBytes, captureObjects, columns, 7);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].entryNumber, 7);
  assert.equal(rows[0].timestamp, "2026-03-01 00:00:00");
  assert.equal(rows[0].cells[reactiveCol.key].formatted, "4.5 kvarh");
  assert.equal(rows[0].cells[activeCol.key].formatted, "12.5 kWh");
  assert.equal(rows[0].cells[balanceCol.key].formatted, "Unavailable");
  assert.equal(rows[0].cells[monthlyAmtCol.key].available, false);
});

test("readBillingProfileData never runs Association View discovery, reads only the 4 OBIS scalers, supports Daily/Monthly/All/Entry/Date/Stop/Fallback/Export", async () => {
  const originalFetch = globalThis.fetch;

  const capObjDef = (classId: number, obis: string, attr = 2, dataIdx = 0) =>
    encodeAxdrStructure([
      encodeAxdrUint16(classId),
      encodeAxdrOctetString(Array.from(obisToBytes(obis))),
      encodeAxdrInt8(attr),
      encodeAxdrUint16(dataIdx),
    ]);

  // Meter's Monthly buffer deliberately puts an unrelated register at index 1 and shuffles the 4 requested OBIS
  // Order: [0]=Clock, [1]=Unrelated(1.0.1.6.0.255), [2]=Reactive(+R), [3]=Balance, [4]=Active(+A), [5]=MonthlyAmt
  const makeEntry = (month: number, bal: number, cons: number, act: number, react: number) =>
    encodeAxdrStructure([
      encodeAxdrOctetString(encodeDlmsClockBytes(2026, month, 1, 0, 0, 0)),
      encodeAxdrUint32(777), // unrelated parameter
      encodeAxdrUint32(react),
      encodeAxdrUint32(bal),
      encodeAxdrUint32(act),
      encodeAxdrUint32(cons),
    ]);

  const monthlyEntries = [
    makeEntry(1, 5000, 1200, 100000, 20000),
    makeEntry(2, 4200, 800, 150000, 30000),
    makeEntry(3, 3500, 700, 210000, 40000),
  ];

  let rejectEntrySelector = false;
  let rejectRangeSelector = false;
  let forceBlockErrorOnEntry3 = false;
  let pendingBlocks: Uint8Array[] = [];
  let onExchangeCount = 0;
  let abortControllerForTest: AbortController | null = null;
  let abortAfterExchanges = 0;
  const requestedAttributes: Array<{ classId: number; obis: string; attrIndex: number }> = [];

  const aarqHex = formatHex(buildWrapperFrame(16, 1, buildAarqApdu("NONE", null))).replace(/\s+/g, "");
  const aareHex = buildSampleAareWrapperHex();

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (url.endsWith("/api/dlms/connect")) {
      return new Response(JSON.stringify({ ok: true, sessionId: "billing-simple-1" }), { status: 200 });
    }
    if (url.endsWith("/api/dlms/disconnect")) {
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    if (url.endsWith("/api/dlms/exchange")) {
      const reqHex = String(body.frameHex);
      if (reqHex === aarqHex) {
        return new Response(JSON.stringify({ ok: true, frameHex: aareHex }), { status: 200 });
      }
      onExchangeCount++;
      if (abortControllerForTest && abortAfterExchanges > 0 && onExchangeCount >= abortAfterExchanges) {
        abortControllerForTest.abort();
      }

      const apdu = unwrapTcpWrapper(reqHex);
      const parsed = parseObisFromGetRequest(apdu);
      if (parsed.reqType === 0x01) {
        requestedAttributes.push({
          classId: parsed.classId,
          obis: parsed.obis,
          attrIndex: parsed.attrIndex,
        });
      }

      let respApdu: Uint8Array;
      if (parsed.reqType === 0x02) {
        const nextIdx = parsed.blockNumber ?? 1;
        const chunk = pendingBlocks[nextIdx] ?? new Uint8Array(0);
        const isLast = nextIdx >= pendingBlocks.length - 1;
        respApdu = buildGetResponseDataBlockOk(nextIdx + 1, isLast, chunk);
      } else if (parsed.classId === 3 && parsed.attrIndex === 3) {
        if (parsed.obis === "1.0.1.8.0.255") {
          respApdu = buildGetResponseNormalOk(encodeAxdrStructure([encodeAxdrInt8(0), encodeAxdrEnum(30)])); // kWh (*0.001)
        } else if (parsed.obis === "1.0.3.8.0.255") {
          respApdu = buildGetResponseNormalOk(encodeAxdrStructure([encodeAxdrInt8(0), encodeAxdrEnum(32)])); // kvarh (*0.001)
        } else {
          respApdu = buildGetResponseNormalOk(encodeAxdrStructure([encodeAxdrInt8(-2), encodeAxdrEnum(255)])); // x0.01
        }
      } else if (parsed.classId === 7 && parsed.obis === "1.0.98.1.0.255") {
        if (parsed.attrIndex === 3) {
          respApdu = buildGetResponseNormalOk(
            encodeAxdrArray([
              capObjDef(8, "0.0.1.0.0.255"),
              capObjDef(3, "1.0.1.6.0.255"), // unrelated object at col 1
              capObjDef(3, "1.0.3.8.0.255"),
              capObjDef(3, "1.0.140.129.0.255"),
              capObjDef(3, "1.0.1.8.0.255"),
              capObjDef(3, "1.0.0.29.0.255"),
            ])
          );
        } else if (parsed.attrIndex === 7) {
          respApdu = buildGetResponseNormalOk(encodeAxdrUint32(3));
        } else if (parsed.attrIndex === 2) {
          if (parsed.accessSelector === 2) {
            if (rejectEntrySelector) {
              respApdu = buildGetResponseNormalError(13);
            } else {
              const view = new DataView(apdu.buffer, apdu.byteOffset, apdu.byteLength);
              const fromEntry = view.getUint32(17, false);
              const toEntry = view.getUint32(22, false);
              if (forceBlockErrorOnEntry3 && toEntry >= 3) {
                respApdu = buildGetResponseNormalError(2);
              } else {
                const slice = monthlyEntries.slice(fromEntry - 1, toEntry);
                const fullPayload = new Uint8Array(encodeAxdrArray(slice));
                const splitAt = Math.floor(fullPayload.length / 2);
                pendingBlocks = [fullPayload.slice(0, splitAt), fullPayload.slice(splitAt)];
                respApdu = buildGetResponseDataBlockOk(1, false, pendingBlocks[0]);
              }
            }
          } else if (parsed.accessSelector === 1) {
            if (rejectRangeSelector) {
              respApdu = buildGetResponseNormalError(9);
            } else {
              respApdu = buildGetResponseNormalOk(encodeAxdrArray([monthlyEntries[1]]));
            }
          } else {
            const fullPayload = new Uint8Array(encodeAxdrArray(monthlyEntries));
            const splitAt = Math.floor(fullPayload.length / 2);
            pendingBlocks = [fullPayload.slice(0, splitAt), fullPayload.slice(splitAt)];
            respApdu = buildGetResponseDataBlockOk(1, false, pendingBlocks[0]);
          }
        } else {
          respApdu = buildGetResponseNormalError(4);
        }
      } else if (parsed.classId === 7 && parsed.obis === "1.0.98.2.0.255") {
        // Daily Billing Profile (empty)
        if (parsed.attrIndex === 3) {
          respApdu = buildGetResponseNormalOk(
            encodeAxdrArray([
              capObjDef(8, "0.0.1.0.0.255"),
              capObjDef(3, "1.0.1.8.0.255"),
            ])
          );
        } else if (parsed.attrIndex === 7) {
          respApdu = buildGetResponseNormalOk(encodeAxdrUint32(0));
        } else {
          respApdu = buildGetResponseNormalError(4);
        }
      } else {
        respApdu = buildGetResponseNormalError(4);
      }

      const wrapperHex = formatHex(buildWrapperFrame(1, 16, respApdu)).replace(/\s+/g, "");
      return new Response(JSON.stringify({ ok: true, frameHex: wrapperHex }), { status: 200 });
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
      auth_mode: "NONE" as const,
    };
    await client.connect(cfg, "");

    // 1. Read All Data on Monthly Profile
    const allRes = await readBillingProfileData(
      client,
      cfg,
      DEFAULT_BILLING_PROFILE_OBIS.monthly,
      "all",
      { chunkSize: 10 }
    );

    // Must NEVER trigger Association View (Class 15) or scaler_unit on unrelated 1.0.1.6.0.255
    assert.equal(requestedAttributes.some((r) => r.classId === 15), false);
    assert.equal(requestedAttributes.some((r) => r.obis === "1.0.1.6.0.255"), false);

    assert.equal(allRes.columns.length, 5);
    assert.deepEqual(
      allRes.columns.slice(1).map((c) => c.obis),
      REQUIRED_BILLING_OBIS.map((o) => o.obis)
    );
    assert.equal(allRes.rows.length, 3);
    assert.equal(allRes.rows[0].timestamp, "2026-01-01 00:00:00");
    assert.equal(allRes.rows[0].cells[allRes.columns[1].key].formatted, "50"); // Balance
    assert.equal(allRes.rows[0].cells[allRes.columns[2].key].formatted, "12"); // Monthly consumption
    assert.equal(allRes.rows[0].cells[allRes.columns[3].key].formatted, "100 kWh"); // Active +A
    assert.equal(allRes.rows[0].cells[allRes.columns[4].key].formatted, "20 kvarh"); // Reactive +R

    // 2. Fallback when entry selective access returns DLMS error 13
    rejectEntrySelector = true;
    const fallbackAll = await readBillingProfileData(
      client,
      cfg,
      DEFAULT_BILLING_PROFILE_OBIS.monthly,
      "all",
      { chunkSize: 10 }
    );
    assert.equal(fallbackAll.rows.length, 3);
    assert.match(fallbackAll.warningMessage ?? "", /unsupported/i);
    rejectEntrySelector = false;

    // 3. Specific Entries (2..3)
    const entryRes = await readBillingProfileData(
      client,
      cfg,
      DEFAULT_BILLING_PROFILE_OBIS.monthly,
      "entry",
      { startEntry: 2, endEntry: 3, chunkSize: 5 }
    );
    assert.equal(entryRes.rows.length, 2);
    assert.equal(entryRes.rows[0].entryNumber, 2);
    assert.equal(entryRes.rows[1].entryNumber, 3);
    assert.equal(entryRes.rows[1].cells[entryRes.columns[3].key].formatted, "210 kWh");

    // 4. Date Range (plain YYYY-MM-DD dates + fallback local filter)
    const timeRes = await readBillingProfileData(
      client,
      cfg,
      DEFAULT_BILLING_PROFILE_OBIS.monthly,
      "time",
      { fromTime: "2026-01-15", toTime: "2026-02-15" }
    );
    assert.equal(timeRes.rows.length, 1);
    assert.equal(timeRes.rows[0].timestamp, "2026-02-01 00:00:00");

    rejectRangeSelector = true;
    const timeFallbackRes = await readBillingProfileData(
      client,
      cfg,
      DEFAULT_BILLING_PROFILE_OBIS.monthly,
      "time",
      { fromTime: "2026-01-15", toTime: "2026-02-15" }
    );
    assert.equal(timeFallbackRes.rows.length, 1);
    assert.equal(timeFallbackRes.rows[0].timestamp, "2026-02-01 00:00:00");
    assert.match(timeFallbackRes.warningMessage ?? "", /filtered locally/i);
    rejectRangeSelector = false;

    // 5. Daily Billing empty buffer handling
    const emptyDailyRes = await readBillingProfileData(
      client,
      cfg,
      DEFAULT_BILLING_PROFILE_OBIS.daily,
      "all",
      {}
    );
    assert.equal(emptyDailyRes.rows.length, 0);
    assert.equal(emptyDailyRes.entriesInUse, 0);
    assert.match(emptyDailyRes.statusMessage, /empty/i);
    assert.equal(emptyDailyRes.columns.find((c) => c.obis === "1.0.140.129.0.255")?.available, false);

    // 6. Stop Reading preserves partial rows
    const ac = new AbortController();
    abortControllerForTest = ac;
    onExchangeCount = 0;
    abortAfterExchanges = 9; // after Attr 3 + 4 scalers + Attr 7 + batch 1 blocks
    const stoppedRes = await readBillingProfileData(
      client,
      cfg,
      DEFAULT_BILLING_PROFILE_OBIS.monthly,
      "all",
      { chunkSize: 1 },
      { signal: ac.signal }
    );
    assert.equal(stoppedRes.stoppedByUser, true);
    assert.equal(stoppedRes.partial, true);
    assert.ok(stoppedRes.rows.length >= 1 && stoppedRes.rows.length < 3);
    abortControllerForTest = null;
    abortAfterExchanges = 0;

    // 7. Partial failure mid-read preserves earlier entries
    forceBlockErrorOnEntry3 = true;
    const partialErrRes = await readBillingProfileData(
      client,
      cfg,
      DEFAULT_BILLING_PROFILE_OBIS.monthly,
      "all",
      { chunkSize: 2 }
    );
    assert.equal(partialErrRes.partial, true);
    assert.equal(partialErrRes.rows.length, 2);
    assert.match(partialErrRes.warningMessage ?? "", /temporary-failure/i);
    forceBlockErrorOnEntry3 = false;

    // 8. CSV and Excel (.xlsx) exports contain only the 4 OBIS columns + timestamp
    const csv = buildBillingCsvContent(allRes.columns, allRes.rows, true);
    assert.ok(csv.startsWith("\uFEFFEntry #,"));
    assert.ok(csv.includes("1.0.1.8.0.255"));
    assert.equal(csv.includes("1.0.1.6.0.255"), false);

    const xlsxBytes = buildXlsxBytes([
      {
        name: "Billing Report",
        rows: [
          ["Entry #", "Billing Date / Time", "Active energy import (+A) (kWh)"],
          [1, "2026-01-01 00:00:00", 100],
        ],
      },
      {
        name: "Profile Metadata",
        rows: [
          ["Field", "Value"],
          ["Profile OBIS", "1.0.98.1.0.255"],
        ],
      },
    ]);
    assert.equal(xlsxBytes[0], 0x50);
    assert.equal(xlsxBytes[1], 0x4b);
    const asciiView = new TextDecoder().decode(xlsxBytes);
    assert.ok(asciiView.includes("xl/worksheets/sheet1.xml"));
    assert.ok(asciiView.includes("1.0.98.1.0.255"));

    await client.disconnect(cfg);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
