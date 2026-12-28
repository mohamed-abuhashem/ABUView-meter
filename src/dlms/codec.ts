import { parseStrictAuthMode, type AuthMode, type CosemObjectEntry } from "./constants";

export function formatHex(data: Uint8Array): string {
  return Array.from(data)
    .map((b) => b.toString(16).toUpperCase().padStart(2, "0"))
    .join(" ");
}

export function hexToBytes(hex: string): Uint8Array {
  const cleaned = hex.replace(/[^0-9a-fA-F]/g, "");
  if (cleaned.length % 2 !== 0) {
    throw new Error("Hex string must have an even number of nibbles.");
  }
  const out = new Uint8Array(cleaned.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(cleaned.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function parsePasswordBytes(passwordText: string): Uint8Array | null {
  const trimmed = (passwordText || "").trim();
  if (!trimmed) return null;
  if (trimmed.toLowerCase().startsWith("hex:")) {
    const rawHex = trimmed.slice(4).trim();
    if (!rawHex) {
      throw new Error(
        "Hex LLS password is empty after 'hex:'. Enter valid hex bytes (e.g. hex:30303030) or clear the password field."
      );
    }
    if (/[^0-9a-fA-F\s:-]/.test(rawHex)) {
      throw new Error(
        "Invalid character in hex LLS password. Use hexadecimal digits (0-9, A-F) after 'hex:'."
      );
    }
    return hexToBytes(rawHex);
  }
  return new TextEncoder().encode(trimmed);
}

export function obisToBytes(obis: string): Uint8Array {
  const parts = obis.trim().split(".");
  if (parts.length !== 6) {
    throw new Error(`Invalid OBIS code "${obis}". Expected 6 dot-separated octets.`);
  }
  const bytes = new Uint8Array(6);
  for (let i = 0; i < 6; i++) {
    const n = Number(parts[i]);
    if (!Number.isInteger(n) || n < 0 || n > 255) {
      throw new Error(`Invalid OBIS octet "${parts[i]}" in "${obis}".`);
    }
    bytes[i] = n;
  }
  return bytes;
}

export function logicalNameFromBytes(bytes: Uint8Array): string {
  if (bytes.length !== 6) {
    return formatHex(bytes);
  }
  return Array.from(bytes).join(".");
}

// ============================================================
// DLMS WRAPPER (TCP/IP)
// ============================================================

export function buildWrapperFrame(
  clientAddr: number,
  serverAddr: number,
  apdu: Uint8Array
): Uint8Array {
  const frame = new Uint8Array(8 + apdu.length);
  frame[0] = 0x00;
  frame[1] = 0x01; // Version 1
  frame[2] = (clientAddr >> 8) & 0xff;
  frame[3] = clientAddr & 0xff;
  frame[4] = (serverAddr >> 8) & 0xff;
  frame[5] = serverAddr & 0xff;
  frame[6] = (apdu.length >> 8) & 0xff;
  frame[7] = apdu.length & 0xff;
  frame.set(apdu, 8);
  return frame;
}

export function parseWrapperFrame(frame: Uint8Array): Uint8Array {
  if (frame.length < 8) {
    throw new Error(`Incomplete DLMS Wrapper frame (${frame.length} bytes).`);
  }
  if (frame[0] !== 0x00 || frame[1] !== 0x01) {
    throw new Error(`Invalid DLMS Wrapper header: ${formatHex(frame.slice(0, 8))}`);
  }
  const len = (frame[6] << 8) | frame[7];
  if (len <= 0) {
    throw new Error(`Invalid DLMS Wrapper payload length (${len}).`);
  }
  if (frame.length < 8 + len) {
    throw new Error(`Truncated DLMS Wrapper frame: expected ${8 + len}, got ${frame.length}.`);
  }
  return frame.slice(8, 8 + len);
}

// ============================================================
// HDLC (IEC 62056-46) FRAMING & FCS-16
// ============================================================

const FCS_TABLE = (() => {
  const table = new Uint16Array(256);
  for (let b = 0; b < 256; b++) {
    let v = b;
    for (let i = 0; i < 8; i++) {
      v = (v & 1) !== 0 ? (v >>> 1) ^ 0x8408 : v >>> 1;
    }
    table[b] = v & 0xffff;
  }
  return table;
})();

export function calculateFcs16(data: Uint8Array): number {
  let fcs = 0xffff;
  for (let i = 0; i < data.length; i++) {
    fcs = ((fcs >>> 8) ^ FCS_TABLE[(fcs ^ data[i]) & 0xff]) & 0xffff;
  }
  return (~fcs) & 0xffff;
}

export function encodeHdlcAddress(
  logical: number,
  physical = 0,
  forceBytes?: 1 | 2 | 4
): Uint8Array {
  if (forceBytes === 1 || (!forceBytes && physical <= 0)) {
    return new Uint8Array([((logical & 0x7f) << 1) | 0x01]);
  }
  if (forceBytes === 2 || (!forceBytes && logical <= 0x7f && physical <= 0x7f)) {
    return new Uint8Array([
      (logical & 0x7f) << 1,
      ((physical & 0x7f) << 1) | 0x01,
    ]);
  }
  return new Uint8Array([
    ((logical >> 7) & 0x7f) << 1,
    (logical & 0x7f) << 1,
    ((physical >> 7) & 0x7f) << 1,
    ((physical & 0x7f) << 1) | 0x01,
  ]);
}

function wrapHdlcFrame(
  destAddr: Uint8Array,
  srcAddr: Uint8Array,
  control: number,
  information?: Uint8Array
): Uint8Array {
  const hasInfo = information && information.length > 0;
  const hcsBodyLen = 2 + destAddr.length + srcAddr.length + 1;
  const totalInnerLen = hcsBodyLen + (hasInfo ? 2 + information.length + 2 : 2);
  const frame = new Uint8Array(1 + totalInnerLen + 1);

  frame[0] = 0x7e;
  frame[1] = 0xa0 | ((totalInnerLen >> 8) & 0x07);
  frame[2] = totalInnerLen & 0xff;

  let p = 3;
  frame.set(destAddr, p);
  p += destAddr.length;
  frame.set(srcAddr, p);
  p += srcAddr.length;
  frame[p++] = control & 0xff;

  if (hasInfo) {
    const hcs = calculateFcs16(frame.slice(1, p));
    frame[p++] = hcs & 0xff;
    frame[p++] = (hcs >> 8) & 0xff;
    frame.set(information, p);
    p += information.length;
  }

  const fcs = calculateFcs16(frame.slice(1, p));
  frame[p++] = fcs & 0xff;
  frame[p++] = (fcs >> 8) & 0xff;
  frame[p++] = 0x7e;
  return frame;
}

export function buildHdlcSnrm(
  clientAddr: number,
  serverAddr: number,
  serverPhysical = 0,
  includeParams = true,
  forceServerBytes?: 1 | 2 | 4
): Uint8Array {
  const dest = encodeHdlcAddress(serverAddr, serverPhysical, forceServerBytes);
  const src = encodeHdlcAddress(clientAddr, 0);
  if (!includeParams) {
    return wrapHdlcFrame(dest, src, 0x93);
  }
  // Standard HDLC SNRM negotiation info (max info TX=128, RX=128, window=1)
  const snrmParams = new Uint8Array([
    0x81, 0x80, 0x12,
    0x05, 0x01, 0x80,
    0x06, 0x01, 0x80,
    0x07, 0x04, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x04, 0x00, 0x00, 0x00, 0x01,
  ]);
  return wrapHdlcFrame(dest, src, 0x93, snrmParams);
}

export function buildHdlcDisc(
  clientAddr: number,
  serverAddr: number,
  serverPhysical = 0,
  forceServerBytes?: 1 | 2 | 4
): Uint8Array {
  const dest = encodeHdlcAddress(serverAddr, serverPhysical, forceServerBytes);
  const src = encodeHdlcAddress(clientAddr, 0);
  return wrapHdlcFrame(dest, src, 0x53);
}

export function buildHdlcIFrame(
  clientAddr: number,
  serverAddr: number,
  serverPhysical: number,
  sss: number,
  rrr: number,
  apdu: Uint8Array,
  forceServerBytes?: 1 | 2 | 4
): Uint8Array {
  const dest = encodeHdlcAddress(serverAddr, serverPhysical, forceServerBytes);
  const src = encodeHdlcAddress(clientAddr, 0);
  const llcPlusApdu = new Uint8Array(3 + apdu.length);
  llcPlusApdu[0] = 0xe6;
  llcPlusApdu[1] = 0xe6;
  llcPlusApdu[2] = 0x00;
  llcPlusApdu.set(apdu, 3);
  const control = ((rrr & 0x07) << 5) | 0x10 | ((sss & 0x07) << 1);
  return wrapHdlcFrame(dest, src, control, llcPlusApdu);
}

export function buildHdlcRr(
  clientAddr: number,
  serverAddr: number,
  serverPhysical: number,
  rrr: number,
  forceServerBytes?: 1 | 2 | 4
): Uint8Array {
  const dest = encodeHdlcAddress(serverAddr, serverPhysical, forceServerBytes);
  const src = encodeHdlcAddress(clientAddr, 0);
  const control = ((rrr & 0x07) << 5) | 0x11;
  return wrapHdlcFrame(dest, src, control);
}

export interface ParsedHdlcFrame {
  segmented: boolean;
  control: number;
  isIFrame: boolean;
  isUa: boolean;
  isDm: boolean;
  sss: number;
  rrr: number;
  apdu: Uint8Array;
}

export function parseHdlcFrame(frame: Uint8Array): ParsedHdlcFrame {
  if (frame.length < 9 || frame[0] !== 0x7e || frame[frame.length - 1] !== 0x7e) {
    throw new Error(`Invalid HDLC frame delimiters: ${formatHex(frame)}`);
  }
  if ((frame[1] & 0xf0) !== 0xa0) {
    throw new Error(`Invalid HDLC Type 3 format nibble: ${formatHex(frame.slice(0, 4))}`);
  }
  const declaredLen = ((frame[1] & 0x07) << 8) | frame[2];
  if (declaredLen !== frame.length - 2) {
    throw new Error(`HDLC length mismatch: declared ${declaredLen}, actual ${frame.length - 2}`);
  }
  const segmented = (frame[1] & 0x08) !== 0;

  // Verify trailing FCS-16
  const expectedFcs = calculateFcs16(frame.slice(1, frame.length - 3));
  const actualFcs = frame[frame.length - 3] | (frame[frame.length - 2] << 8);
  if (expectedFcs !== actualFcs) {
    throw new Error(
      `HDLC FCS-16 mismatch: expected ${expectedFcs.toString(16).toUpperCase()}, got ${actualFcs
        .toString(16)
        .toUpperCase()}`
    );
  }

  let p = 3;
  // Skip destination address (LSB bit 0 == 1 terminates address)
  while (p < frame.length - 3 && (frame[p] & 0x01) === 0) p++;
  p++;
  // Skip source address
  while (p < frame.length - 3 && (frame[p] & 0x01) === 0) p++;
  p++;

  const control = frame[p++];
  const isIFrame = (control & 0x01) === 0;
  const isUa = (control & 0xef) === 0x63;
  const isDm = (control & 0xef) === 0x0f;
  const sss = (control >> 1) & 0x07;
  const rrr = (control >> 5) & 0x07;

  let apdu = new Uint8Array(0);
  if (p + 2 < frame.length - 2) {
    // Information field present (skip 2-byte HCS after control)
    const info = frame.slice(p + 2, frame.length - 3);
    if (info.length >= 3 && info[0] === 0xe6 && info[1] === 0xe7 && info[2] === 0x00) {
      apdu = info.slice(3);
    } else {
      apdu = info;
    }
  }

  return { segmented, control, isIFrame, isUa, isDm, sss, rrr, apdu };
}

// ============================================================
// DLMS APDU BUILDERS (AARQ, GET-REQUEST)
// ============================================================

function encodeBerLength(len: number): number[] {
  if (len < 0x80) return [len];
  if (len <= 0xff) return [0x81, len];
  return [0x82, (len >> 8) & 0xff, len & 0xff];
}

export function buildAarqApdu(
  authMode: AuthMode | string,
  passwordBytes: Uint8Array | null,
  options?: { useLogicalName?: boolean }
): Uint8Array {
  const effectiveAuthMode = parseStrictAuthMode(authMode);
  const useLogicalName = options?.useLogicalName !== false;

  // Application-context-name: LN_NO_CIPHERING (2.16.756.5.8.1.1) or SN_NO_CIPHERING (2.16.756.5.8.1.2)
  const appCtx = [
    0xa1,
    0x09,
    0x06,
    0x07,
    0x60,
    0x85,
    0x74,
    0x05,
    0x08,
    0x01,
    useLogicalName ? 0x01 : 0x02,
  ];

  // xDLMS InitiateRequest (tag 0x01, dedicated key=0, response-allowed=1, quality=0, dlms-version=6,
  // LN conformance=[0x00, 0x7e, 0x1f], SN conformance=[0x1c, 0x12, 0x20], max-pdu=0xffff)
  const conformance = useLogicalName ? [0x00, 0x7e, 0x1f] : [0x1c, 0x12, 0x20];
  const initReq = [
    0x01,
    0x00,
    0x00,
    0x00,
    0x06,
    0x5f,
    0x1f,
    0x04,
    0x00,
    ...conformance,
    0xff,
    0xff,
  ];
  const userInfo = [0xbe, initReq.length + 2, 0x04, initReq.length, ...initReq];

  const authFields: number[] = [];
  if (effectiveAuthMode === "LLS") {
    const pw = passwordBytes ?? new Uint8Array(0);
    // sender-acse-requirements (0x8A): bit 7 = authentication
    authFields.push(0x8a, 0x02, 0x07, 0x80);
    // mechanism-name (0x8B): 2.16.756.5.8.2.1 (LLS)
    authFields.push(0x8b, 0x07, 0x60, 0x85, 0x74, 0x05, 0x08, 0x02, 0x01);
    // calling-authentication-value (0xAC) -> GraphicString (0x80)
    const authVal = [0x80, ...encodeBerLength(pw.length), ...pw];
    authFields.push(0xac, ...encodeBerLength(authVal.length), ...authVal);
  }

  const body = [...appCtx, ...authFields, ...userInfo];
  return new Uint8Array([0x60, ...encodeBerLength(body.length), ...body]);
}

export type AareDiagnosticSource =
  | "acse-service-user"
  | "acse-service-provider"
  | "missing"
  | "malformed";

export interface ParsedAareResult {
  accepted: boolean;
  result: number | null;
  resultLabel: string;
  diagnosticSource: AareDiagnosticSource;
  diagnosticCode: number | null;
  diagnosticName: string | null;
  diagnostic: string;
}

const ACSE_SERVICE_USER_DIAGNOSTICS: Record<number, string> = {
  0: "null",
  1: "no-reason-given",
  2: "application-context-name-not-supported",
  3: "calling-AP-title-not-recognized",
  4: "calling-AP-invocation-identifier-not-recognized",
  5: "calling-AE-qualifier-not-recognized",
  6: "calling-AE-invocation-identifier-not-recognized",
  7: "called-AP-title-not-recognized",
  8: "called-AP-invocation-identifier-not-recognized",
  9: "called-AE-qualifier-not-recognized",
  10: "called-AE-invocation-identifier-not-recognized",
  11: "authentication-mechanism-name-not-recognised",
  12: "authentication-mechanism-name-required",
  13: "authentication-failure",
  14: "authentication-required",
};

const ACSE_SERVICE_PROVIDER_DIAGNOSTICS: Record<number, string> = {
  0: "null",
  1: "no-reason-given",
  2: "no-common-acse-version",
};

function readBerIntegerValue(bytes: Uint8Array, start: number, end: number): number | null {
  if (start >= end || end > bytes.length) return null;
  let val = 0;
  for (let i = start; i < end; i++) {
    val = (val << 8) | bytes[i];
  }
  return val;
}

function parseAareSourceDiagnostic(
  bytes: Uint8Array,
  tlvHeaderEnd: number,
  tlvContentEnd: number
): {
  diagnosticSource: AareDiagnosticSource;
  diagnosticCode: number | null;
  diagnosticName: string | null;
} {
  if (tlvContentEnd > bytes.length || tlvHeaderEnd >= tlvContentEnd) {
    return {
      diagnosticSource: "malformed",
      diagnosticCode: null,
      diagnosticName: "malformed 0xA3 result-source-diagnostic",
    };
  }

  const choice = readBerHeader(bytes, tlvHeaderEnd);
  if (!choice || choice.contentEnd > tlvContentEnd) {
    return {
      diagnosticSource: "malformed",
      diagnosticCode: null,
      diagnosticName: "malformed 0xA3 result-source-diagnostic",
    };
  }

  if (choice.tag !== 0xa1 && choice.tag !== 0xa2) {
    return {
      diagnosticSource: "malformed",
      diagnosticCode: null,
      diagnosticName: "malformed 0xA3 result-source-diagnostic",
    };
  }

  const intHdr = readBerHeader(bytes, choice.headerEnd);
  if (
    !intHdr ||
    intHdr.tag !== 0x02 ||
    intHdr.length < 1 ||
    intHdr.contentEnd > choice.contentEnd
  ) {
    return {
      diagnosticSource: "malformed",
      diagnosticCode: null,
      diagnosticName: "malformed 0xA3 result-source-diagnostic",
    };
  }

  const code = readBerIntegerValue(bytes, intHdr.headerEnd, intHdr.contentEnd);
  if (code === null) {
    return {
      diagnosticSource: "malformed",
      diagnosticCode: null,
      diagnosticName: "malformed 0xA3 result-source-diagnostic",
    };
  }

  if (choice.tag === 0xa1) {
    return {
      diagnosticSource: "acse-service-user",
      diagnosticCode: code,
      diagnosticName:
        ACSE_SERVICE_USER_DIAGNOSTICS[code] ?? `unknown-service-user-diagnostic(${code})`,
    };
  }

  return {
    diagnosticSource: "acse-service-provider",
    diagnosticCode: code,
    diagnosticName:
      ACSE_SERVICE_PROVIDER_DIAGNOSTICS[code] ?? `unknown-service-provider-diagnostic(${code})`,
  };
}

export function parseAareApdu(apdu: Uint8Array): ParsedAareResult {
  if (apdu.length < 4 || apdu[0] !== 0x61) {
    throw new Error(
      `Invalid AARE response APDU: ${formatSanitizedDlmsHex(apdu, {
        spaced: true,
        stageHint: "AARE_RX",
      })}`
    );
  }

  const outer = readBerHeader(apdu, 0);
  const scanLimit = outer ? Math.min(apdu.length, outer.contentEnd) : apdu.length;
  let p = outer ? outer.headerEnd : 2;

  let result: number | null = null;
  let diagnosticSource: AareDiagnosticSource = "missing";
  let diagnosticCode: number | null = null;
  let diagnosticName: string | null = null;

  while (p < scanLimit) {
    const tlv = readBerHeader(apdu, p);
    if (!tlv) {
      // Truncated TLV inside AARE; if this starts at 0xA3, record malformed 0xA3
      if (apdu[p] === 0xa3) {
        diagnosticSource = "malformed";
        diagnosticCode = null;
        diagnosticName = "malformed 0xA3 result-source-diagnostic";
      }
      break;
    }

    if (tlv.contentEnd > scanLimit) {
      if (tlv.tag === 0xa3) {
        diagnosticSource = "malformed";
        diagnosticCode = null;
        diagnosticName = "malformed 0xA3 result-source-diagnostic";
      }
      break;
    }

    if (tlv.tag === 0xa2 && result === null) {
      const intHdr = readBerHeader(apdu, tlv.headerEnd);
      if (intHdr && intHdr.tag === 0x02 && intHdr.length >= 1 && intHdr.contentEnd <= tlv.contentEnd) {
        result = readBerIntegerValue(apdu, intHdr.headerEnd, intHdr.contentEnd);
      }
    } else if (tlv.tag === 0xa3 && diagnosticSource === "missing") {
      const parsedDiag = parseAareSourceDiagnostic(apdu, tlv.headerEnd, tlv.contentEnd);
      diagnosticSource = parsedDiag.diagnosticSource;
      diagnosticCode = parsedDiag.diagnosticCode;
      diagnosticName = parsedDiag.diagnosticName;
    }

    p = tlv.contentEnd;
  }

  if (result === null) {
    return {
      accepted: true,
      result: null,
      resultLabel: "unknown",
      diagnosticSource,
      diagnosticCode,
      diagnosticName,
      diagnostic: "Association response received",
    };
  }

  const resultLabel =
    result === 0
      ? "accepted"
      : result === 1
      ? "rejected-permanent"
      : result === 2
      ? "rejected-transient"
      : `result-${result}`;

  if (result === 0) {
    return {
      accepted: true,
      result: 0,
      resultLabel,
      diagnosticSource,
      diagnosticCode,
      diagnosticName,
      diagnostic: "Association accepted",
    };
  }

  let diagSummary: string;
  if (
    (diagnosticSource === "acse-service-user" || diagnosticSource === "acse-service-provider") &&
    diagnosticCode !== null
  ) {
    diagSummary = `source=${diagnosticSource}, diagnostic=${diagnosticCode} (${diagnosticName})`;
  } else if (diagnosticSource === "malformed") {
    diagSummary = "source=malformed, diagnostic=malformed 0xA3 result-source-diagnostic";
  } else {
    diagSummary = "source=missing, diagnostic=missing 0xA3 result-source-diagnostic";
  }

  let hint = "";
  if (diagnosticSource === "acse-service-user") {
    if (diagnosticCode === 2) {
      hint =
        " The meter does not support the requested Application Context (verify 'Use Logical Name Instead of Short Name').";
    } else if (diagnosticCode === 11) {
      hint =
        " The requested authentication mechanism is not recognized or not permitted on this Client Address.";
    } else if (diagnosticCode === 12) {
      hint = " This Client Address requires an authentication mechanism name.";
    } else if (diagnosticCode === 13) {
      hint =
        " Authentication failed (verify Client/Server Address SAP compatibility and LLS credentials).";
    } else if (diagnosticCode === 14) {
      hint = " Authentication credentials are required for this Client Address.";
    }
  } else if (diagnosticSource === "acse-service-provider") {
    hint = " ACSE service provider rejected the association.";
  }

  return {
    accepted: false,
    result,
    resultLabel,
    diagnosticSource,
    diagnosticCode,
    diagnosticName,
    diagnostic: `Meter rejected DLMS association (result=${result} ${resultLabel}, ${diagSummary}).${hint}`,
  };
}

export function buildGetRequestNormal(
  classId: number,
  obis: string,
  attrIndex: number,
  invokeId = 0xc1
): Uint8Array {
  const ln = obisToBytes(obis);
  return new Uint8Array([
    0xc0, // GET-request
    0x01, // get-request-normal
    invokeId & 0xff,
    (classId >> 8) & 0xff,
    classId & 0xff,
    ...ln,
    attrIndex & 0xff,
    0x00, // no selective access
  ]);
}

export function buildGetRequestWithEntrySelection(
  classId: number,
  obis: string,
  attrIndex: number,
  fromEntry: number,
  toEntry: number,
  invokeId = 0xc1
): Uint8Array {
  const ln = obisToBytes(obis);
  const f = fromEntry >>> 0;
  const t = toEntry >>> 0;
  return new Uint8Array([
    0xc0,
    0x01, // get-request-normal with selective access
    invokeId & 0xff,
    (classId >> 8) & 0xff,
    classId & 0xff,
    ...ln,
    attrIndex & 0xff,
    0x01, // selective access present
    0x02, // entry_descriptor (access-selector = 2)
    0x02, 0x04, // structure(4)
    0x06, (f >> 24) & 0xff, (f >> 16) & 0xff, (f >> 8) & 0xff, f & 0xff, // from_entry (uint32)
    0x06, (t >> 24) & 0xff, (t >> 16) & 0xff, (t >> 8) & 0xff, t & 0xff, // to_entry (uint32)
    0x12, 0x00, 0x01, // from_selected_value (uint16 = 1)
    0x12, 0x00, 0x00, // to_selected_value (uint16 = 0 => all)
  ]);
}

export function encodeDlmsDateTimeBytes(isoLocal: string): Uint8Array {
  // Expected formats: "YYYY-MM-DDTHH:mm" or "YYYY-MM-DD HH:mm:ss"
  const m = isoLocal
    .trim()
    .match(/^(\d{4})-(\d{2})-(\d{2})[T\s](\d{2}):(\d{2})(?::(\d{2}))?/);
  const d = m
    ? {
        year: Number(m[1]),
        month: Number(m[2]),
        day: Number(m[3]),
        hour: Number(m[4]),
        min: Number(m[5]),
        sec: Number(m[6] ?? "0"),
      }
    : (() => {
        const now = new Date();
        return {
          year: now.getFullYear(),
          month: now.getMonth() + 1,
          day: now.getDate(),
          hour: now.getHours(),
          min: now.getMinutes(),
          sec: 0,
        };
      })();
  return new Uint8Array([
    (d.year >> 8) & 0xff,
    d.year & 0xff,
    d.month & 0xff,
    d.day & 0xff,
    0xff, // day of week unspecified
    d.hour & 0xff,
    d.min & 0xff,
    d.sec & 0xff,
    0x00, // hundredths
    0x80,
    0x00, // deviation unspecified
    0x00, // clock status
  ]);
}

export function buildGetRequestWithRangeSelection(
  classId: number,
  obis: string,
  attrIndex: number,
  fromIso: string,
  toIso: string,
  clockObis = "0.0.1.0.0.255",
  invokeId = 0xc1
): Uint8Array {
  const ln = obisToBytes(obis);
  const clk = obisToBytes(clockObis);
  const fromBytes = encodeDlmsDateTimeBytes(fromIso);
  const toBytes = encodeDlmsDateTimeBytes(toIso);
  return new Uint8Array([
    0xc0,
    0x01, // get-request-normal with selective access
    invokeId & 0xff,
    (classId >> 8) & 0xff,
    classId & 0xff,
    ...ln,
    attrIndex & 0xff,
    0x01, // selective access present
    0x01, // range_descriptor (access-selector = 1)
    0x02, 0x04, // structure(4)
    // 1. restricting_object (Clock Class 8, 0.0.1.0.0.255, attr 2, data_index 0)
    0x02, 0x04,
    0x12, 0x00, 0x08,
    0x09, 0x06, ...clk,
    0x0f, 0x02,
    0x12, 0x00, 0x00,
    // 2. from_value (octet-string(12))
    0x09, 0x0c, ...fromBytes,
    // 3. to_value (octet-string(12))
    0x09, 0x0c, ...toBytes,
    // 4. selected_values = array(0) (all columns)
    0x01, 0x00,
  ]);
}

export function buildGetRequestNext(blockNumber: number, invokeId = 0xc1): Uint8Array {
  const b = blockNumber >>> 0;
  return new Uint8Array([
    0xc0,
    0x02, // get-request-next
    invokeId & 0xff,
    (b >> 24) & 0xff,
    (b >> 16) & 0xff,
    (b >> 8) & 0xff,
    b & 0xff,
  ]);
}

export function buildReadRequestNormal(shortName: number): Uint8Array {
  const sn = shortName & 0xffff;
  return new Uint8Array([
    0x05, // readRequest
    0x01, // 1 item
    0x02, // variable-name
    (sn >> 8) & 0xff,
    sn & 0xff,
  ]);
}

export function buildReadRequestNextBlock(blockNumber: number): Uint8Array {
  const b = blockNumber & 0xffff;
  return new Uint8Array([
    0x05, // readRequest
    0x01, // 1 item
    0x04, // block-number-access
    (b >> 8) & 0xff,
    b & 0xff,
  ]);
}

export interface ParsedGetResponse {
  isBlock: boolean;
  lastBlock: boolean;
  blockNumber: number;
  errorCode: number;
  rawDataBytes: Uint8Array;
}

export function parseReadResponse(apdu: Uint8Array): ParsedGetResponse {
  if (apdu.length < 4 || apdu[0] !== 0x0c) {
    throw new Error(`Expected ReadResponse (0x0C), got ${formatHex(apdu.slice(0, 12))}`);
  }
  const choice = apdu[2];
  if (choice === 0x00) {
    return {
      isBlock: false,
      lastBlock: true,
      blockNumber: 0,
      errorCode: 0,
      rawDataBytes: apdu.slice(3),
    };
  }
  if (choice === 0x01) {
    return {
      isBlock: false,
      lastBlock: true,
      blockNumber: 0,
      errorCode: apdu[3] ?? 255,
      rawDataBytes: new Uint8Array(0),
    };
  }
  if (choice === 0x02 && apdu.length >= 7) {
    const lastBlock = apdu[3] !== 0;
    const blockNumber = (apdu[4] << 8) | apdu[5];
    const { length, nextOffset } = readAxdrLength(apdu, 6);
    return {
      isBlock: true,
      lastBlock,
      blockNumber,
      errorCode: 0,
      rawDataBytes: apdu.slice(nextOffset, nextOffset + length),
    };
  }
  throw new Error(`Unsupported ReadResponse choice: ${choice}`);
}

function readAxdrLength(bytes: Uint8Array, offset: number): { length: number; nextOffset: number } {
  const first = bytes[offset];
  if ((first & 0x80) === 0) {
    return { length: first, nextOffset: offset + 1 };
  }
  const numBytes = first & 0x7f;
  let len = 0;
  for (let i = 0; i < numBytes; i++) {
    len = (len << 8) | bytes[offset + 1 + i];
  }
  return { length: len, nextOffset: offset + 1 + numBytes };
}

export function parseGetResponse(apdu: Uint8Array): ParsedGetResponse {
  if (apdu.length < 4 || apdu[0] !== 0xc4) {
    throw new Error(`Expected GET-response (0xC4), got ${formatHex(apdu.slice(0, 12))}`);
  }
  const respType = apdu[1];
  if (respType === 0x01) {
    // get-response-normal: [C4 01 invoke_id choice ...]
    const choice = apdu[3];
    if (choice === 0x00) {
      return {
        isBlock: false,
        lastBlock: true,
        blockNumber: 0,
        errorCode: 0,
        rawDataBytes: apdu.slice(4),
      };
    }
    if (choice === 0x01) {
      return {
        isBlock: false,
        lastBlock: true,
        blockNumber: 0,
        errorCode: apdu[4] ?? 255,
        rawDataBytes: new Uint8Array(0),
      };
    }
    throw new Error(`Unsupported get-response-normal choice: ${choice}`);
  }

  if (respType === 0x02) {
    // get-response-with-datablock: [C4 02 invoke_id last_block block_num(4) result_choice ...]
    const lastBlock = apdu[3] !== 0;
    const blockNumber =
      ((apdu[4] << 24) | (apdu[5] << 16) | (apdu[6] << 8) | apdu[7]) >>> 0;
    const resultChoice = apdu[8];
    if (resultChoice === 0x00) {
      const { length, nextOffset } = readAxdrLength(apdu, 9);
      return {
        isBlock: true,
        lastBlock,
        blockNumber,
        errorCode: 0,
        rawDataBytes: apdu.slice(nextOffset, nextOffset + length),
      };
    }
    return {
      isBlock: true,
      lastBlock: true,
      blockNumber,
      errorCode: apdu[9] ?? 255,
      rawDataBytes: new Uint8Array(0),
    };
  }

  throw new Error(`Unsupported GET-response type 0x${respType.toString(16)}`);
}

// ============================================================
// A-XDR VALUE DECODER & FORMATTING (v1.10.0 RULES)
// ============================================================

export type DecodedDlmsValue =
  | null
  | boolean
  | number
  | bigint
  | string
  | Uint8Array
  | { kind: "enum"; value: number }
  | { kind: "bitstring"; bits: string }
  | { kind: "structure" | "array"; items: DecodedDlmsValue[] };

export function decodeAxdrValue(
  bytes: Uint8Array,
  offset = 0
): { value: DecodedDlmsValue; nextOffset: number } {
  if (offset >= bytes.length) {
    return { value: null, nextOffset: offset };
  }
  const tag = bytes[offset];
  let p = offset + 1;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  switch (tag) {
    case 0:
      return { value: null, nextOffset: p };
    case 1:
    case 2: {
      const { length, nextOffset } = readAxdrLength(bytes, p);
      p = nextOffset;
      const items: DecodedDlmsValue[] = [];
      for (let i = 0; i < length; i++) {
        const res = decodeAxdrValue(bytes, p);
        items.push(res.value);
        p = res.nextOffset;
      }
      return { value: { kind: tag === 1 ? "array" : "structure", items }, nextOffset: p };
    }
    case 3:
      return { value: bytes[p] !== 0, nextOffset: p + 1 };
    case 4: {
      const { length: bitCount, nextOffset } = readAxdrLength(bytes, p);
      p = nextOffset;
      const byteCount = Math.ceil(bitCount / 8);
      let bits = "";
      for (let i = 0; i < bitCount; i++) {
        const byteVal = bytes[p + (i >> 3)] ?? 0;
        const bit = (byteVal >> (7 - (i & 7))) & 1;
        bits += String(bit);
      }
      return { value: { kind: "bitstring", bits }, nextOffset: p + byteCount };
    }
    case 5:
      return { value: view.getInt32(p, false), nextOffset: p + 4 };
    case 6:
      return { value: view.getUint32(p, false), nextOffset: p + 4 };
    case 9:
    case 10:
    case 12: {
      const { length, nextOffset } = readAxdrLength(bytes, p);
      const slice = bytes.slice(nextOffset, nextOffset + length);
      if (tag === 9) {
        return { value: slice, nextOffset: nextOffset + length };
      }
      return {
        value: new TextDecoder().decode(slice).replace(/\0+$/, "").trim(),
        nextOffset: nextOffset + length,
      };
    }
    case 15:
      return { value: view.getInt8(p), nextOffset: p + 1 };
    case 16:
      return { value: view.getInt16(p, false), nextOffset: p + 2 };
    case 17:
      return { value: view.getUint8(p), nextOffset: p + 1 };
    case 18:
      return { value: view.getUint16(p, false), nextOffset: p + 2 };
    case 20:
      return { value: view.getBigInt64(p, false), nextOffset: p + 8 };
    case 21:
      return { value: view.getBigUint64(p, false), nextOffset: p + 8 };
    case 22:
      return { value: { kind: "enum", value: bytes[p] }, nextOffset: p + 1 };
    case 23:
      return { value: view.getFloat32(p, false), nextOffset: p + 4 };
    case 24:
      return { value: view.getFloat64(p, false), nextOffset: p + 8 };
    case 25:
      return { value: bytes.slice(p, p + 12), nextOffset: p + 12 };
    case 26:
      return { value: bytes.slice(p, p + 5), nextOffset: p + 5 };
    case 27:
      return { value: bytes.slice(p, p + 4), nextOffset: p + 4 };
    default:
      return { value: bytes.slice(offset), nextOffset: bytes.length };
  }
}

export function decodeDlmsDatetimeBytes(rawBytes: Uint8Array): string | null {
  if (rawBytes.length === 12) {
    const year = (rawBytes[0] << 8) | rawBytes[1];
    const month = rawBytes[2];
    const day = rawBytes[3];
    const hour = rawBytes[5];
    const minute = rawBytes[6];
    const second = rawBytes[7];
    if (year === 0xffff || year < 1970 || year > 2100) return null;
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    if (hour > 23 || minute > 59 || second > 59) return null;
    return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(
      2,
      "0"
    )} ${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:${String(second).padStart(
      2,
      "0"
    )}`;
  }

  if (rawBytes.length === 5) {
    const year = (rawBytes[0] << 8) | rawBytes[1];
    const month = rawBytes[2];
    const day = rawBytes[3];
    if (year >= 1970 && year <= 2100 && month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(
        day
      ).padStart(2, "0")}`;
    }
  }

  if (rawBytes.length === 4) {
    const hour = rawBytes[0];
    const minute = rawBytes[1];
    const second = rawBytes[2];
    if (hour <= 23 && minute <= 59 && second <= 59) {
      return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:${String(
        second
      ).padStart(2, "0")}`;
    }
  }

  return null;
}

export function describeDlmsValue(value: DecodedDlmsValue): {
  formatted: string;
  raw: string;
  dataType: string;
} {
  if (value === null || value === undefined) {
    return { formatted: "None", raw: "None", dataType: "Null" };
  }
  if (typeof value === "boolean") {
    const s = value ? "True" : "False";
    return { formatted: s, raw: s, dataType: "Boolean" };
  }
  if (typeof value === "number") {
    const s = String(value);
    return {
      formatted: s,
      raw: s,
      dataType: Number.isInteger(value) ? "Integer" : "Float",
    };
  }
  if (typeof value === "bigint") {
    const s = value.toString();
    return { formatted: s, raw: s, dataType: "Integer64" };
  }
  if (typeof value === "string") {
    return { formatted: value, raw: value, dataType: "String" };
  }
  if (value instanceof Uint8Array) {
    const hex = formatHex(value);
    const dt = decodeDlmsDatetimeBytes(value);
    if (dt) {
      return { formatted: dt, raw: hex, dataType: "Date/Time OctetString" };
    }
    const isAscii = value.length > 0 && value.every((b) => b === 0 || (b >= 32 && b <= 126));
    if (isAscii) {
      const ascii = new TextDecoder().decode(value).replace(/\0+$/g, "").trim();
      if (ascii) {
        return { formatted: ascii, raw: hex, dataType: "OctetString (ASCII)" };
      }
    }
    return { formatted: hex, raw: hex, dataType: "OctetString (Hex)" };
  }
  if (value.kind === "enum") {
    const s = String(value.value);
    return { formatted: s, raw: s, dataType: "Enum" };
  }
  if (value.kind === "bitstring") {
    return { formatted: value.bits, raw: value.bits, dataType: "BitString" };
  }
  const items = value.items.map((item) => formatMeterValue(item));
  const joined = `[${items.join(", ")}]`;
  return {
    formatted: joined,
    raw: joined,
    dataType: `${value.kind === "structure" ? "Structure" : "Array"} (${value.items.length})`,
  };
}

export function formatMeterValue(value: DecodedDlmsValue): string {
  return describeDlmsValue(value).formatted;
}

export function formatBalanceValue(value: DecodedDlmsValue): string {
  if (value === null || typeof value === "boolean") {
    return formatMeterValue(value);
  }
  const raw = formatMeterValue(value);
  const num = Number(raw);
  if (!Number.isFinite(num) || raw === "") return raw;
  if (Number.isInteger(num)) {
    const sign = num < 0 ? "-" : "";
    const digits = String(Math.abs(num)).padStart(3, "0");
    return `${sign}${digits.slice(0, -2)}.${digits.slice(-2)}`;
  }
  return num.toFixed(2);
}

export function formatScaledValue(
  value: DecodedDlmsValue,
  scale = 1.0,
  unit = ""
): string {
  if (value === null || typeof value === "boolean") {
    return formatMeterValue(value);
  }
  const raw = formatMeterValue(value);
  const num = Number(raw);
  if (!Number.isFinite(num) || raw === "") {
    return raw;
  }
  const scaled = num * scale;
  let formatted = scaled.toFixed(4).replace(/\.?0+$/, "");
  if (formatted === "" || formatted === "-0") formatted = "0";
  return `${formatted}${unit ? ` ${unit}` : ""}`.trim();
}

export function parseAssociationView(decoded: DecodedDlmsValue): CosemObjectEntry[] {
  if (!decoded || typeof decoded !== "object" || !("items" in decoded)) {
    return [];
  }
  const parsed: CosemObjectEntry[] = [];
  for (const entry of decoded.items) {
    if (!entry || typeof entry !== "object" || !("items" in entry)) continue;
    const parts = entry.items;
    if (parts.length < 3) continue;
    const classId = Number(parts[0]);
    const version = Number(parts[1]);
    const lnRaw = parts[2];
    const logicalName =
      lnRaw instanceof Uint8Array ? logicalNameFromBytes(lnRaw) : formatMeterValue(lnRaw);
    if (!Number.isFinite(classId) || !logicalName) continue;
    parsed.push({
      class_id: classId,
      version: Number.isFinite(version) ? version : 0,
      logical_name: logicalName,
      rights: parts[3] ?? [[], []],
    });
  }
  return parsed;
}

export interface ShortNameObjectEntry extends CosemObjectEntry {
  base_name: number;
}

export interface CosemAttributeRight {
  id: number;
  accessMode: number;
  accessLabel: string;
  selectors: number[];
}

export interface CosemMethodRight {
  id: number;
  accessMode: number;
  accessLabel: string;
}

export interface ParsedCosemAccessRights {
  attributes: CosemAttributeRight[];
  methods: CosemMethodRight[];
}

const ATTRIBUTE_ACCESS_LABELS: Record<number, string> = {
  0: "no-access",
  1: "read-only",
  2: "write-only",
  3: "read/write",
  4: "authenticated-read-only",
  5: "authenticated-write-only",
  6: "authenticated-read/write",
};

const METHOD_ACCESS_LABELS: Record<number, string> = {
  0: "no-access",
  1: "access",
  2: "authenticated-access",
};

function unwrapAxdrItems(node: unknown): unknown[] | null {
  if (Array.isArray(node)) return node;
  if (node && typeof node === "object" && "items" in node) {
    const items = (node as { items?: unknown }).items;
    if (Array.isArray(items)) return items;
  }
  return null;
}

function unwrapAxdrNumber(node: unknown): number | null {
  if (typeof node === "number" && Number.isFinite(node)) return node;
  if (typeof node === "bigint") return Number(node);
  if (node && typeof node === "object" && "value" in node) {
    const v = Number((node as { value?: unknown }).value);
    if (Number.isFinite(v)) return v;
  }
  return null;
}

export function parseCosemAccessRights(rights: unknown): ParsedCosemAccessRights {
  if (!rights || typeof rights !== "object") {
    return { attributes: [], methods: [] };
  }

  let attrListRaw: unknown[] | null = null;
  let methodListRaw: unknown[] | null = null;

  if (!Array.isArray(rights) && "attributes" in rights && "methods" in rights) {
    attrListRaw = unwrapAxdrItems((rights as { attributes?: unknown }).attributes);
    methodListRaw = unwrapAxdrItems((rights as { methods?: unknown }).methods);
  } else {
    const topItems = unwrapAxdrItems(rights);
    if (topItems) {
      attrListRaw = unwrapAxdrItems(topItems[0]);
      methodListRaw = unwrapAxdrItems(topItems[1]);
    }
  }

  const attributes: CosemAttributeRight[] = [];
  if (attrListRaw) {
    for (const rawEntry of attrListRaw) {
      if (
        rawEntry &&
        typeof rawEntry === "object" &&
        !Array.isArray(rawEntry) &&
        "id" in rawEntry
      ) {
        const obj = rawEntry as Record<string, unknown>;
        const id = unwrapAxdrNumber(obj.id);
        const mode = unwrapAxdrNumber(obj.accessMode ?? obj.access ?? 0) ?? 0;
        if (id !== null && Number.isInteger(id) && id >= 1) {
          const selectors = Array.isArray(obj.selectors)
            ? obj.selectors
                .map((s) => unwrapAxdrNumber(s))
                .filter((n): n is number => n !== null && Number.isInteger(n))
            : [];
          attributes.push({
            id,
            accessMode: mode,
            accessLabel: ATTRIBUTE_ACCESS_LABELS[mode] ?? `mode-${mode}`,
            selectors,
          });
        }
        continue;
      }

      const parts = unwrapAxdrItems(rawEntry);
      if (!parts || parts.length < 2) continue;
      const id = unwrapAxdrNumber(parts[0]);
      const mode = unwrapAxdrNumber(parts[1]);
      if (id === null || !Number.isInteger(id) || id < 1 || mode === null) continue;
      const selItems = unwrapAxdrItems(parts[2]) ?? [];
      const selectors = selItems
        .map((s) => unwrapAxdrNumber(s))
        .filter((n): n is number => n !== null && Number.isInteger(n));
      attributes.push({
        id,
        accessMode: mode,
        accessLabel: ATTRIBUTE_ACCESS_LABELS[mode] ?? `mode-${mode}`,
        selectors,
      });
    }
  }

  const methods: CosemMethodRight[] = [];
  if (methodListRaw) {
    for (const rawEntry of methodListRaw) {
      if (
        rawEntry &&
        typeof rawEntry === "object" &&
        !Array.isArray(rawEntry) &&
        "id" in rawEntry
      ) {
        const obj = rawEntry as Record<string, unknown>;
        const id = unwrapAxdrNumber(obj.id);
        const mode = unwrapAxdrNumber(obj.accessMode ?? obj.access ?? 0) ?? 0;
        if (id !== null && Number.isInteger(id) && id >= 1) {
          methods.push({
            id,
            accessMode: mode,
            accessLabel: METHOD_ACCESS_LABELS[mode] ?? `mode-${mode}`,
          });
        }
        continue;
      }

      const parts = unwrapAxdrItems(rawEntry);
      if (!parts || parts.length < 2) continue;
      const id = unwrapAxdrNumber(parts[0]);
      const mode = unwrapAxdrNumber(parts[1]);
      if (id === null || !Number.isInteger(id) || id < 1 || mode === null) continue;
      methods.push({
        id,
        accessMode: mode,
        accessLabel: METHOD_ACCESS_LABELS[mode] ?? `mode-${mode}`,
      });
    }
  }

  attributes.sort((a, b) => a.id - b.id);
  methods.sort((a, b) => a.id - b.id);
  return { attributes, methods };
}

export function parseAssociationSnView(decoded: DecodedDlmsValue): ShortNameObjectEntry[] {
  if (!decoded || typeof decoded !== "object" || !("items" in decoded)) {
    return [];
  }
  const parsed: ShortNameObjectEntry[] = [];
  for (const entry of decoded.items) {
    if (!entry || typeof entry !== "object" || !("items" in entry)) continue;
    const parts = entry.items;
    if (parts.length < 4) continue;
    const baseNameRaw = Number(parts[0]);
    const classId = Number(parts[1]);
    const version = Number(parts[2]);
    const lnRaw = parts[3];
    const logicalName =
      lnRaw instanceof Uint8Array ? logicalNameFromBytes(lnRaw) : formatMeterValue(lnRaw);
    if (!Number.isFinite(baseNameRaw) || !Number.isFinite(classId) || !logicalName) continue;
    parsed.push({
      base_name: baseNameRaw & 0xffff,
      class_id: classId,
      version: Number.isFinite(version) ? version : 0,
      logical_name: logicalName,
    });
  }
  return parsed;
}

// ============================================================
// LOGGING SANITIZATION HELPERS (READ-ONLY; NEVER ALTERS WIRE BYTES)
// ============================================================

const DLMS_APP_CONTEXT_OID_PREFIX = [0x60, 0x85, 0x74, 0x05, 0x08, 0x01];
const DLMS_LLS_MECHANISM_OID = [0x60, 0x85, 0x74, 0x05, 0x08, 0x02, 0x01];

interface BerHeaderInfo {
  tag: number;
  headerEnd: number;
  length: number;
  contentEnd: number;
}

function readBerHeader(bytes: Uint8Array, offset: number): BerHeaderInfo | null {
  if (offset < 0 || offset >= bytes.length) return null;
  const firstTag = bytes[offset];
  let p = offset + 1;
  if ((firstTag & 0x1f) === 0x1f) {
    while (p < bytes.length && (bytes[p] & 0x80) !== 0) p++;
    if (p >= bytes.length) return null;
    p++;
  }
  if (p >= bytes.length) return null;
  const lenByte = bytes[p++];
  let length = 0;
  if ((lenByte & 0x80) === 0) {
    length = lenByte;
  } else {
    const numOctets = lenByte & 0x7f;
    if (numOctets === 0 || numOctets > 4 || p + numOctets > bytes.length) {
      return null;
    }
    for (let i = 0; i < numOctets; i++) {
      length = (length << 8) | bytes[p++];
    }
  }
  return {
    tag: firstTag,
    headerEnd: p,
    length,
    contentEnd: p + length,
  };
}

function bytesContainSubsequence(haystack: Uint8Array, needle: number[]): boolean {
  if (haystack.length < needle.length) return false;
  outer: for (let i = 0; i <= haystack.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return true;
  }
  return false;
}

function isDlmsAppContextContent(bytes: Uint8Array, start: number, end: number): boolean {
  if (end - start < 8 || bytes[start] !== 0x06) return false;
  const oidHdr = readBerHeader(bytes, start);
  if (!oidHdr || oidHdr.contentEnd > end || oidHdr.length < DLMS_APP_CONTEXT_OID_PREFIX.length) {
    return false;
  }
  for (let i = 0; i < DLMS_APP_CONTEXT_OID_PREFIX.length; i++) {
    if (bytes[oidHdr.headerEnd + i] !== DLMS_APP_CONTEXT_OID_PREFIX[i]) return false;
  }
  return true;
}

function isDlmsLlsMechanismContent(bytes: Uint8Array, start: number, end: number): boolean {
  if (end - start !== DLMS_LLS_MECHANISM_OID.length) return false;
  for (let i = 0; i < DLMS_LLS_MECHANISM_OID.length; i++) {
    if (bytes[start + i] !== DLMS_LLS_MECHANISM_OID[i]) return false;
  }
  return true;
}

function formatBytesChunk(bytes: Uint8Array, spaced: boolean): string {
  if (bytes.length === 0) return "";
  return spaced
    ? formatHex(bytes)
    : Array.from(bytes)
        .map((b) => b.toString(16).toUpperCase().padStart(2, "0"))
        .join("");
}

function joinFormattedSegments(segments: string[], spaced: boolean): string {
  const nonEmpty = segments.filter((s) => s.length > 0);
  return spaced ? nonEmpty.join(" ") : nonEmpty.join("");
}

type AarqInspectResult =
  | {
      kind: "aarq";
      redacted: boolean;
      text: string;
      consumedEnd: number;
    }
  | { kind: "not_aarq" }
  | { kind: "unparseable_aarq" };

function inspectAndRedactAarqApdu(apdu: Uint8Array, spaced: boolean): AarqInspectResult {
  if (apdu.length === 0 || apdu[0] !== 0x60) {
    return { kind: "not_aarq" };
  }

  const outer = readBerHeader(apdu, 0);
  if (!outer) {
    if (
      bytesContainSubsequence(apdu, DLMS_APP_CONTEXT_OID_PREFIX) ||
      bytesContainSubsequence(apdu, DLMS_LLS_MECHANISM_OID)
    ) {
      return { kind: "unparseable_aarq" };
    }
    return { kind: "not_aarq" };
  }

  const scanLimit = Math.min(apdu.length, outer.contentEnd);
  let p = outer.headerEnd;
  let sawDlmsAppCtx = false;
  let sawLlsMechanism = false;
  let acSpan: { start: number; end: number } | null = null;
  let truncatedAt: number | null = null;

  while (p < scanLimit) {
    const tlv = readBerHeader(apdu, p);
    if (!tlv) {
      if (sawDlmsAppCtx || sawLlsMechanism) {
        truncatedAt = p;
        break;
      }
      return { kind: "not_aarq" };
    }

    if (tlv.contentEnd > scanLimit) {
      if (sawDlmsAppCtx || sawLlsMechanism) {
        truncatedAt = p;
        break;
      }
      return { kind: "not_aarq" };
    }

    if (tlv.tag === 0xa1 && isDlmsAppContextContent(apdu, tlv.headerEnd, tlv.contentEnd)) {
      sawDlmsAppCtx = true;
    } else if (
      tlv.tag === 0x8b &&
      isDlmsLlsMechanismContent(apdu, tlv.headerEnd, tlv.contentEnd)
    ) {
      sawLlsMechanism = true;
    } else if (tlv.tag === 0xac && (sawDlmsAppCtx || sawLlsMechanism)) {
      if (!acSpan) {
        acSpan = { start: p, end: tlv.contentEnd };
      }
    }

    p = tlv.contentEnd;
  }

  if (!sawDlmsAppCtx && !sawLlsMechanism) {
    if (
      bytesContainSubsequence(apdu, DLMS_APP_CONTEXT_OID_PREFIX) ||
      bytesContainSubsequence(apdu, DLMS_LLS_MECHANISM_OID)
    ) {
      return { kind: "unparseable_aarq" };
    }
    return { kind: "not_aarq" };
  }

  // Partial / truncated AARQ (e.g. cut off inside 0xAC or before AARQ body completed)
  if (truncatedAt !== null || outer.contentEnd > apdu.length) {
    const cutPoint =
      acSpan && (truncatedAt === null || acSpan.start <= truncatedAt)
        ? acSpan.start
        : truncatedAt ?? p;
    const prefix = formatBytesChunk(apdu.slice(0, cutPoint), spaced);
    return {
      kind: "aarq",
      redacted: true,
      text: joinFormattedSegments([prefix, "[REDACTED_PARTIAL_AARQ]"], spaced),
      consumedEnd: apdu.length,
    };
  }

  // Complete AARQ with ACSE 0xAC calling-authentication-value
  if (acSpan) {
    const before = formatBytesChunk(apdu.slice(0, acSpan.start), spaced);
    const after = formatBytesChunk(apdu.slice(acSpan.end, outer.contentEnd), spaced);
    return {
      kind: "aarq",
      redacted: true,
      text: joinFormattedSegments([before, "[REDACTED_0xAC]", after], spaced),
      consumedEnd: outer.contentEnd,
    };
  }

  // Valid AARQ with NONE authentication (no 0xAC field) -> keep unchanged
  return {
    kind: "aarq",
    redacted: false,
    text: formatBytesChunk(apdu.slice(0, outer.contentEnd), spaced),
    consumedEnd: outer.contentEnd,
  };
}

interface HdlcSliceInfo {
  complete: boolean;
  isIFrame: boolean;
  payloadStart: number;
  payloadEnd: number;
  frameEnd: number;
}

function inspectHdlcSlice(bytes: Uint8Array): HdlcSliceInfo | null {
  if (bytes.length < 7 || bytes[0] !== 0x7e || (bytes[1] & 0xf0) !== 0xa0) {
    return null;
  }
  const declaredLen = ((bytes[1] & 0x07) << 8) | bytes[2];
  if (declaredLen < 5) return null;

  let p = 3;
  // Destination address (LSB == 1 terminates)
  while (p < bytes.length && (bytes[p] & 0x01) === 0) p++;
  if (p >= bytes.length) return null;
  p++;

  // Source address
  while (p < bytes.length && (bytes[p] & 0x01) === 0) p++;
  if (p >= bytes.length) return null;
  p++;

  const control = bytes[p++];
  const isIFrame = (control & 0x01) === 0;
  if (!isIFrame) {
    const complete = bytes.length >= 2 + declaredLen && bytes[1 + declaredLen] === 0x7e;
    return {
      complete,
      isIFrame: false,
      payloadStart: p,
      payloadEnd: p,
      frameEnd: complete ? 2 + declaredLen : bytes.length,
    };
  }

  // I-frame has 2-byte HCS after control
  if (p + 2 > bytes.length) return null;
  p += 2;

  // Optional 3-byte LLC (E6 E6 00 or E6 E7 00)
  if (
    p + 3 <= bytes.length &&
    bytes[p] === 0xe6 &&
    (bytes[p + 1] === 0xe6 || bytes[p + 1] === 0xe7) &&
    bytes[p + 2] === 0x00
  ) {
    p += 3;
  }

  const complete = bytes.length >= 2 + declaredLen && bytes[1 + declaredLen] === 0x7e;
  const payloadEnd = complete ? Math.max(p, 1 + declaredLen - 2) : bytes.length;
  return {
    complete,
    isIFrame: true,
    payloadStart: p,
    payloadEnd,
    frameEnd: complete ? 2 + declaredLen : bytes.length,
  };
}

function tryRedactFrameAtOffset(
  bytes: Uint8Array,
  spaced: boolean
): { matched: boolean; redacted: boolean; text: string; consumedEnd: number } {
  // 1. DLMS TCP/IP Wrapper frame (00 01 <client:2> <server:2> <len:2> <APDU...>)
  if (bytes.length >= 8 && bytes[0] === 0x00 && bytes[1] === 0x01) {
    const payloadLen = (bytes[6] << 8) | bytes[7];
    if (payloadLen > 0 && bytes.length > 8) {
      const end = Math.min(bytes.length, 8 + payloadLen);
      const apdu = bytes.slice(8, end);
      if (apdu[0] === 0x60) {
        const res = inspectAndRedactAarqApdu(apdu, spaced);
        if (res.kind === "aarq") {
          const hdr = formatBytesChunk(bytes.slice(0, 8), spaced);
          return {
            matched: true,
            redacted: res.redacted,
            text: res.redacted
              ? joinFormattedSegments([hdr, res.text], spaced)
              : formatBytesChunk(bytes.slice(0, end), spaced),
            consumedEnd: end,
          };
        }
        if (res.kind === "unparseable_aarq") {
          const hdr = formatBytesChunk(bytes.slice(0, 8), spaced);
          return {
            matched: true,
            redacted: true,
            text: joinFormattedSegments(
              [hdr, `[REDACTED_UNPARSEABLE_AARQ (${apdu.length}B)]`],
              spaced
            ),
            consumedEnd: end,
          };
        }
      } else if (apdu[0] === 0x61) {
        return {
          matched: true,
          redacted: false,
          text: formatBytesChunk(bytes.slice(0, end), spaced),
          consumedEnd: end,
        };
      }
    }
  }

  // 2. HDLC Type 3 frame (7E A0..A7 ...)
  const hdlc = inspectHdlcSlice(bytes);
  if (hdlc) {
    if (!hdlc.isIFrame) {
      return {
        matched: true,
        redacted: false,
        text: formatBytesChunk(bytes.slice(0, hdlc.frameEnd), spaced),
        consumedEnd: hdlc.frameEnd,
      };
    }
    const apdu = bytes.slice(hdlc.payloadStart, hdlc.payloadEnd);
    if (apdu.length > 0 && apdu[0] === 0x60) {
      const res = inspectAndRedactAarqApdu(apdu, spaced);
      if (res.kind === "aarq") {
        if (!res.redacted) {
          return {
            matched: true,
            redacted: false,
            text: formatBytesChunk(bytes.slice(0, hdlc.frameEnd), spaced),
            consumedEnd: hdlc.frameEnd,
          };
        }
        const prefix = formatBytesChunk(bytes.slice(0, hdlc.payloadStart), spaced);
        const suffix = formatBytesChunk(bytes.slice(hdlc.payloadEnd, hdlc.frameEnd), spaced);
        return {
          matched: true,
          redacted: true,
          text: joinFormattedSegments([prefix, res.text, suffix], spaced),
          consumedEnd: hdlc.frameEnd,
        };
      }
      if (res.kind === "unparseable_aarq") {
        const prefix = formatBytesChunk(bytes.slice(0, hdlc.payloadStart), spaced);
        const suffix = formatBytesChunk(bytes.slice(hdlc.payloadEnd, hdlc.frameEnd), spaced);
        return {
          matched: true,
          redacted: true,
          text: joinFormattedSegments(
            [prefix, `[REDACTED_UNPARSEABLE_AARQ (${apdu.length}B)]`, suffix],
            spaced
          ),
          consumedEnd: hdlc.frameEnd,
        };
      }
    } else if (apdu.length > 0 && apdu[0] === 0x61) {
      return {
        matched: true,
        redacted: false,
        text: formatBytesChunk(bytes.slice(0, hdlc.frameEnd), spaced),
        consumedEnd: hdlc.frameEnd,
      };
    }
  }

  // 3. Raw AARQ APDU (0x60 ...)
  if (bytes[0] === 0x60) {
    const res = inspectAndRedactAarqApdu(bytes, spaced);
    if (res.kind === "aarq") {
      return {
        matched: true,
        redacted: res.redacted,
        text: res.text,
        consumedEnd: res.consumedEnd,
      };
    }
    if (res.kind === "unparseable_aarq") {
      return {
        matched: true,
        redacted: true,
        text: `[REDACTED_UNPARSEABLE_AARQ (${bytes.length}B)]`,
        consumedEnd: bytes.length,
      };
    }
  }

  // 4. Raw AARE APDU (0x61 ...)
  if (bytes[0] === 0x61) {
    const outer = readBerHeader(bytes, 0);
    if (outer && outer.contentEnd <= bytes.length) {
      return {
        matched: true,
        redacted: false,
        text: formatBytesChunk(bytes.slice(0, outer.contentEnd), spaced),
        consumedEnd: outer.contentEnd,
      };
    }
  }

  return { matched: false, redacted: false, text: "", consumedEnd: 0 };
}

function isAuthSensitiveContext(stageHint?: string, messageHint?: string): boolean {
  const s = (stageHint || "").toUpperCase();
  if (
    s === "AARQ" ||
    s === "AARE" ||
    s === "AARE_TX" ||
    s === "AARE_RX" ||
    s === "AARE I-FRAME"
  ) {
    return true;
  }
  const m = (messageHint || "").toUpperCase();
  if (
    m.includes("[AARE I-FRAME]") ||
    m.includes("[AARE_TX]") ||
    m.includes("[AARE_RX]") ||
    m.includes("SENDING AARQ")
  ) {
    return true;
  }
  return false;
}

export function formatSanitizedDlmsHex(
  data: Uint8Array,
  options?: { spaced?: boolean; stageHint?: string; messageHint?: string }
): string {
  const spaced = options?.spaced ?? true;
  if (data.length === 0) return "";

  const direct = tryRedactFrameAtOffset(data, spaced);
  if (direct.matched && direct.consumedEnd === data.length) {
    return direct.text;
  }

  // Scan for embedded frames (e.g. optical half-duplex RX echo after preamble bytes, or clipped LLC+AARQ)
  const segments: string[] = [];
  let plainStart = 0;
  let i = 0;
  let anyRedacted = false;
  let allParsedCleanly = true;

  while (i < data.length) {
    let handled = false;

    if (
      (data[i] === 0x7e && i + 1 < data.length && (data[i + 1] & 0xf0) === 0xa0) ||
      (data[i] === 0x00 && i + 1 < data.length && data[i + 1] === 0x01) ||
      data[i] === 0x60 ||
      data[i] === 0x61
    ) {
      const sub = tryRedactFrameAtOffset(data.subarray(i), spaced);
      if (sub.matched) {
        if (sub.redacted) {
          if (i > plainStart) {
            segments.push(formatBytesChunk(data.slice(plainStart, i), spaced));
          }
          segments.push(sub.text);
          plainStart = i + Math.max(1, sub.consumedEnd);
          anyRedacted = true;
        }
        i += Math.max(1, sub.consumedEnd);
        handled = true;
      }
    } else if (
      i + 3 < data.length &&
      data[i] === 0xe6 &&
      data[i + 1] === 0xe6 &&
      data[i + 2] === 0x00 &&
      data[i + 3] === 0x60
    ) {
      const sub = inspectAndRedactAarqApdu(data.subarray(i + 3), spaced);
      if (sub.kind === "aarq") {
        if (sub.redacted) {
          if (i + 3 > plainStart) {
            segments.push(formatBytesChunk(data.slice(plainStart, i + 3), spaced));
          }
          segments.push(sub.text);
          plainStart = i + 3 + Math.max(1, sub.consumedEnd);
          anyRedacted = true;
        }
        i = i + 3 + Math.max(1, sub.consumedEnd);
        handled = true;
      } else if (sub.kind === "unparseable_aarq") {
        if (i + 3 > plainStart) {
          segments.push(formatBytesChunk(data.slice(plainStart, i + 3), spaced));
        }
        segments.push(`[REDACTED_UNPARSEABLE_AARQ (${data.length - (i + 3)}B)]`);
        i = data.length;
        plainStart = data.length;
        anyRedacted = true;
        handled = true;
      }
    }

    if (!handled) {
      allParsedCleanly = false;
      i++;
    }
  }

  if (anyRedacted) {
    if (plainStart < data.length) {
      segments.push(formatBytesChunk(data.slice(plainStart), spaced));
    }
    return joinFormattedSegments(segments, spaced);
  }

  // Fail-safe: if in an authentication stage and the frame was not validated as a safe non-secret frame
  // (e.g. truncated/corrupted auth frame or echo), suppress raw bytes rather than risking credential leakage.
  if (isAuthSensitiveContext(options?.stageHint, options?.messageHint) && !allParsedCleanly) {
    return `[SAFE_DIAGNOSTIC: unparseable ${data.length}B auth frame suppressed]`;
  }

  return formatBytesChunk(data, spaced);
}

export function sanitizeLogMessage(message: string, stageHint?: string): string {
  if (!message) return message;

  const spacedHexRegex = /(?:[0-9A-Fa-f]{2}[ \t]+){5,}[0-9A-Fa-f]{2}/g;
  const unspacedHexRegex = /\b[0-9A-Fa-f]{12,}\b/g;
  const alreadyRedactedSuffix = /^\s*\[REDACTED_(?:0xAC|PARTIAL_AARQ|UNPARSEABLE_AARQ)\b/;
  const alreadyRedactedPrefix = /\[REDACTED_(?:0xAC|PARTIAL_AARQ|UNPARSEABLE_AARQ)[^\]]*\]\s*$/;

  const isTrailingSafeSegment = (fullStr: string, offset: number, bytes: Uint8Array): boolean => {
    if (!alreadyRedactedPrefix.test(fullStr.slice(0, offset))) return false;
    // Only skip re-parsing if this trailing segment does not itself start a new AARQ/frame
    return (
      bytes[0] !== 0x60 &&
      !(bytes.length >= 2 && bytes[0] === 0x00 && bytes[1] === 0x01) &&
      !(bytes.length >= 2 && bytes[0] === 0x7e && (bytes[1] & 0xf0) === 0xa0)
    );
  };

  let out = message.replace(spacedHexRegex, (match, offset: number, fullStr: string) => {
    if (alreadyRedactedSuffix.test(fullStr.slice(offset + match.length))) {
      return match;
    }
    try {
      const bytes = hexToBytes(match);
      if (isTrailingSafeSegment(fullStr, offset, bytes)) {
        return match;
      }
      return formatSanitizedDlmsHex(bytes, {
        spaced: true,
        stageHint,
        messageHint: message,
      });
    } catch {
      return isAuthSensitiveContext(stageHint, message)
        ? "[SAFE_DIAGNOSTIC: unparseable hex payload suppressed]"
        : match;
    }
  });

  out = out.replace(unspacedHexRegex, (match, offset: number, fullStr: string) => {
    if (match.length % 2 !== 0) return match;
    if (alreadyRedactedSuffix.test(fullStr.slice(offset + match.length))) {
      return match;
    }
    try {
      const bytes = hexToBytes(match);
      if (isTrailingSafeSegment(fullStr, offset, bytes)) {
        return match;
      }
      return formatSanitizedDlmsHex(bytes, {
        spaced: false,
        stageHint,
        messageHint: message,
      });
    } catch {
      return isAuthSensitiveContext(stageHint, message)
        ? "[SAFE_DIAGNOSTIC: unparseable hex payload suppressed]"
        : match;
    }
  });

  return out;
}

