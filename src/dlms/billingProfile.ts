import {
  buildGetRequestNormal,
  buildGetRequestWithEntrySelection,
  buildGetRequestWithRangeSelection,
  decodeAxdrValue,
  decodeDlmsDatetimeBytes,
  describeDlmsValue,
  formatMeterValue,
  logicalNameFromBytes,
  type DecodedDlmsValue,
} from "./codec";
import {
  DLMS_UNIT_LABELS,
  type ConnectionConfig,
  type CosemObjectEntry,
} from "./constants";
import { COMM_EVENTS, type DlmsSessionClient } from "./transport";

export type BillingPeriodType = "daily" | "monthly";
export type BillingReadingMode = "all" | "time" | "entry";

export const DEFAULT_BILLING_PROFILE_OBIS: Record<BillingPeriodType, string> = {
  daily: "1.0.98.2.0.255",
  monthly: "1.0.98.1.0.255",
};

export interface RequiredBillingObisDef {
  obis: string;
  label: string;
}

/**
 * Exact four Billing OBIS codes required by the Billing reader.
 * Mapped dynamically by Logical Name against each meter's capture_objects.
 */
export const REQUIRED_BILLING_OBIS: RequiredBillingObisDef[] = [
  { obis: "1.0.140.129.0.255", label: "Meter remaining balance" },
  { obis: "1.0.0.29.0.255", label: "Consumption amount monthly" },
  { obis: "1.0.1.8.0.255", label: "Active energy import (+A)" },
  { obis: "1.0.3.8.0.255", label: "Reactive energy import (+R)" },
];

const REQUIRED_OBIS_SET = new Set(REQUIRED_BILLING_OBIS.map((o) => o.obis));

const DLMS_DATA_ACCESS_ERRORS: Record<number, string> = {
  1: "hardware-fault",
  2: "temporary-failure",
  3: "read-write-denied",
  4: "object-undefined",
  9: "object-class-inconsistent / object-unavailable",
  11: "object-unavailable",
  12: "type-unmatched",
  13: "scope-of-access-violated",
  14: "data-block-unavailable",
  250: "other-reason",
};

export function describeDlmsErrorCode(code: number): string {
  return DLMS_DATA_ACCESS_ERRORS[code]
    ? `${code} (${DLMS_DATA_ACCESS_ERRORS[code]})`
    : String(code);
}

export interface BillingCaptureObject {
  index: number;
  classId: number;
  logicalName: string;
  attributeIndex: number;
  dataIndex: number;
  scale: number | null;
  unit: string;
  scalerUnitSource: "meter" | "none";
  isClock: boolean;
  isRequiredBillingObis: boolean;
}

export interface BillingTableColumn {
  key: string;
  header: string;
  obis: string;
  unit: string;
  available: boolean;
  isTimestamp: boolean;
  captureIndex: number | null;
}

export interface BillingTableCell {
  formatted: string;
  raw: string;
  dataType: string;
  unit: string;
  available: boolean;
  numericValue: number | null;
}

export interface BillingTableRow {
  entryNumber: number;
  timestamp: string;
  timestampRaw: string;
  cells: Record<string, BillingTableCell>;
}

export interface BillingReadProgress {
  phase: string;
  statusText: string;
  entriesRetrieved: number;
  totalRequested: number | null;
  blocksRead: number;
  percent: number | null;
}

export interface BillingReadResult {
  profileObis: string;
  columns: BillingTableColumn[];
  rows: BillingTableRow[];
  entriesInUse: number | null;
  partial: boolean;
  stoppedByUser: boolean;
  statusMessage: string;
  warningMessage: string | null;
}

/**
 * Passively picks a matching Class 7 Daily/Monthly Billing OBIS if already cached
 * in the local object list (never triggers automatic meter discovery).
 */
export function resolveDefaultBillingObis(
  period: BillingPeriodType,
  cachedObjects: CosemObjectEntry[]
): string {
  const class7 = cachedObjects.filter((o) => Number(o.class_id) === 7 && o.logical_name);
  if (class7.length > 0) {
    const preferred =
      period === "daily"
        ? ["1.0.98.2.0.255", "0.0.98.2.0.255", "1.0.98.1.1.255"]
        : ["1.0.98.1.0.255", "0.0.98.1.0.255"];
    for (const candidate of preferred) {
      if (class7.some((o) => o.logical_name === candidate)) {
        return candidate;
      }
    }
  }
  return DEFAULT_BILLING_PROFILE_OBIS[period];
}

function parseLogicalNameNode(node: DecodedDlmsValue | undefined): string {
  if (node instanceof Uint8Array) {
    return logicalNameFromBytes(node);
  }
  return formatMeterValue(node ?? null).trim();
}

export function parseCaptureObjectsAttr(decoded: DecodedDlmsValue): BillingCaptureObject[] {
  if (!decoded || typeof decoded !== "object" || !("items" in decoded)) {
    return [];
  }
  const out: BillingCaptureObject[] = [];
  decoded.items.forEach((entry, idx) => {
    if (!entry || typeof entry !== "object" || !("items" in entry)) return;
    const parts = entry.items;
    if (parts.length < 2) return;
    const classId = Number(parts[0]);
    const logicalName = parseLogicalNameNode(parts[1]);
    if (!Number.isFinite(classId) || !logicalName) return;
    const attributeIndex = parts.length >= 3 ? Number(parts[2]) : 2;
    const dataIndex = parts.length >= 4 ? Number(parts[3]) : 0;

    const isClock =
      classId === 8 ||
      logicalName === "0.0.1.0.0.255" ||
      logicalName.startsWith("0.0.1.");

    out.push({
      index: idx,
      classId,
      logicalName,
      attributeIndex: Number.isFinite(attributeIndex) ? attributeIndex : 2,
      dataIndex: Number.isFinite(dataIndex) ? dataIndex : 0,
      scale: null,
      unit: "",
      scalerUnitSource: "none",
      isClock,
      isRequiredBillingObis: REQUIRED_OBIS_SET.has(logicalName),
    });
  });
  return out;
}

/**
 * Builds ONLY the Billing Date/Time column plus the four required Billing OBIS columns,
 * dynamically mapped to each OBIS code's true capture_objects index.
 * Never includes unrelated capture objects or assumes a fixed column order.
 */
export function buildBillingColumns(captureObjects: BillingCaptureObject[]): BillingTableColumn[] {
  const columns: BillingTableColumn[] = [];
  const usedCaptureIndices = new Set<number>();

  // 1. Billing Date / Time column (matched dynamically by Clock class/OBIS)
  const clockCapture = captureObjects.find((c) => c.isClock);
  if (clockCapture) {
    usedCaptureIndices.add(clockCapture.index);
    columns.push({
      key: `ts:${clockCapture.logicalName}:${clockCapture.index}`,
      header: "Billing Date / Time",
      obis: clockCapture.logicalName,
      unit: "",
      available: true,
      isTimestamp: true,
      captureIndex: clockCapture.index,
    });
  } else {
    columns.push({
      key: "ts:missing",
      header: "Billing Date / Time",
      obis: "0.0.1.0.0.255",
      unit: "",
      available: false,
      isTimestamp: true,
      captureIndex: null,
    });
  }

  // 2. Match ONLY the four required Billing OBIS codes by exact Logical Name
  for (const req of REQUIRED_BILLING_OBIS) {
    const match = captureObjects.find(
      (c) => c.logicalName === req.obis && !usedCaptureIndices.has(c.index)
    );
    if (match) {
      usedCaptureIndices.add(match.index);
      columns.push({
        key: `req:${req.obis}:${match.index}`,
        header: req.label,
        obis: req.obis,
        unit: match.unit,
        available: true,
        isTimestamp: false,
        captureIndex: match.index,
      });
    } else {
      columns.push({
        key: `req:missing:${req.obis}`,
        header: req.label,
        obis: req.obis,
        unit: "",
        available: false,
        isTimestamp: false,
        captureIndex: null,
      });
    }
  }

  return columns;
}

function formatScaledNumeric(num: number, scale: number, unit: string): string {
  const scaled = num * scale;
  let numStr = scaled.toFixed(4).replace(/\.?0+$/, "");
  if (numStr === "" || numStr === "-0") numStr = "0";
  return unit ? `${numStr} ${unit}` : numStr;
}

export function decodeBillingBufferRows(
  fullData: Uint8Array,
  captureObjects: BillingCaptureObject[],
  columns: BillingTableColumn[],
  startEntryNumber = 1
): BillingTableRow[] {
  if (fullData.length === 0) return [];
  const { value: decoded } = decodeAxdrValue(fullData, 0);
  if (!decoded || typeof decoded !== "object" || !("items" in decoded)) {
    return [];
  }

  const rows: BillingTableRow[] = [];
  decoded.items.forEach((rowNode, rIdx) => {
    const entryItems: DecodedDlmsValue[] =
      rowNode && typeof rowNode === "object" && "items" in rowNode
        ? rowNode.items
        : [rowNode];

    const cells: Record<string, BillingTableCell> = {};
    let primaryTs = "";
    let primaryTsRaw = "";

    for (const col of columns) {
      if (!col.available || col.captureIndex === null) {
        cells[col.key] = {
          formatted: "Unavailable",
          raw: "Not in meter capture objects",
          dataType: "Unavailable",
          unit: "",
          available: false,
          numericValue: null,
        };
        continue;
      }

      if (col.captureIndex >= entryItems.length) {
        cells[col.key] = {
          formatted: "Unavailable",
          raw: "Missing from entry payload",
          dataType: "Missing",
          unit: col.unit,
          available: false,
          numericValue: null,
        };
        continue;
      }

      const rawVal = entryItems[col.captureIndex];
      const cap = captureObjects.find((c) => c.index === col.captureIndex);

      if (col.isTimestamp) {
        let tsText = "N/A";
        let tsRaw = "";
        if (rawVal instanceof Uint8Array) {
          tsRaw = describeDlmsValue(rawVal).raw;
          tsText = decodeDlmsDatetimeBytes(rawVal) ?? describeDlmsValue(rawVal).formatted;
        } else {
          const desc = describeDlmsValue(rawVal);
          tsRaw = desc.raw;
          tsText = desc.formatted;
        }
        primaryTs = tsText;
        primaryTsRaw = tsRaw;
        cells[col.key] = {
          formatted: tsText,
          raw: tsRaw,
          dataType: "DateTime",
          unit: "",
          available: true,
          numericValue: null,
        };
        continue;
      }

      const desc = describeDlmsValue(rawVal);
      if (rawVal === null || rawVal === undefined) {
        cells[col.key] = {
          formatted: "null",
          raw: "null",
          dataType: "Null",
          unit: cap?.unit ?? col.unit,
          available: true,
          numericValue: null,
        };
        continue;
      }

      const numeric =
        typeof rawVal === "number"
          ? rawVal
          : typeof rawVal === "bigint"
          ? Number(rawVal)
          : null;

      if (
        cap &&
        cap.scalerUnitSource === "meter" &&
        cap.scale !== null &&
        numeric !== null &&
        Number.isFinite(numeric)
      ) {
        const formatted = formatScaledNumeric(numeric, cap.scale, cap.unit);
        cells[col.key] = {
          formatted,
          raw: desc.raw,
          dataType: desc.dataType,
          unit: cap.unit,
          available: true,
          numericValue: numeric * cap.scale,
        };
      } else {
        const unit = cap?.unit ?? col.unit;
        const formatted =
          unit && desc.formatted && desc.formatted !== "None"
            ? `${desc.formatted} ${unit}`
            : desc.formatted;
        cells[col.key] = {
          formatted,
          raw: desc.raw,
          dataType: desc.dataType,
          unit,
          available: true,
          numericValue: numeric,
        };
      }
    }

    rows.push({
      entryNumber: startEntryNumber + rIdx,
      timestamp: primaryTs || `Entry #${startEntryNumber + rIdx}`,
      timestampRaw: primaryTsRaw,
      cells,
    });
  });

  return rows;
}

function normalizeDateInput(raw: string, bound: "start" | "end"): string {
  const s = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return bound === "start" ? `${s}T00:00:00` : `${s}T23:59:59`;
  }
  return s;
}

export function validateBillingReadRequest(
  mode: BillingReadingMode,
  options: {
    fromTime?: string;
    toTime?: string;
    startEntry?: string | number;
    endEntry?: string | number;
  },
  entriesInUse: number | null
): { ok: true; startEntry?: number; endEntry?: number } | { ok: false; error: string } {
  if (mode === "all") {
    return { ok: true };
  }

  if (mode === "time") {
    const fromStr = normalizeDateInput(options.fromTime || "", "start");
    const toStr = normalizeDateInput(options.toTime || "", "end");
    if (!fromStr || !toStr) {
      return { ok: false, error: "Select both From Date and To Date values." };
    }
    const fromMs = Date.parse(fromStr);
    const toMs = Date.parse(toStr);
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) {
      return { ok: false, error: "Enter valid From Date and To Date values." };
    }
    if (fromMs > toMs) {
      return { ok: false, error: "From Date must be earlier than or equal to To Date." };
    }
    return { ok: true };
  }

  // mode === "entry"
  const startNum = Number(options.startEntry);
  const endNum = Number(options.endEntry);
  if (!Number.isInteger(startNum) || startNum < 1) {
    return { ok: false, error: "Start Entry must be a positive integer (>= 1)." };
  }
  if (!Number.isInteger(endNum) || endNum < startNum) {
    return { ok: false, error: "End Entry must be an integer >= Start Entry." };
  }
  if (entriesInUse !== null) {
    if (entriesInUse === 0) {
      return {
        ok: false,
        error: "Cannot read entry range because Entries in Use on the meter is 0 (empty buffer).",
      };
    }
    if (startNum > entriesInUse || endNum > entriesInUse) {
      return {
        ok: false,
        error: `Requested entry range (${startNum}..${endNum}) exceeds available Entries in Use (${entriesInUse}).`,
      };
    }
  }
  return { ok: true, startEntry: startNum, endEntry: endNum };
}

async function resolveCaptureObjectScalerUnit(
  client: DlmsSessionClient,
  cfg: ConnectionConfig,
  cap: BillingCaptureObject,
  signal?: AbortSignal
): Promise<{ scale: number | null; unit: string; source: "meter" | "none" }> {
  if (!cap.isRequiredBillingObis || ![3, 4, 5].includes(cap.classId)) {
    return { scale: null, unit: "", source: "none" };
  }
  if (signal?.aborted) {
    return { scale: null, unit: "", source: "none" };
  }
  try {
    const suVal = await client.readAttributeRaw(cfg, cap.classId, cap.logicalName, 3);
    if (suVal && typeof suVal === "object" && "items" in suVal && suVal.items.length >= 2) {
      const exp = Number(suVal.items[0]);
      const unitNode = suVal.items[1];
      const unitEnum =
        unitNode && typeof unitNode === "object" && "value" in unitNode
          ? Number(unitNode.value)
          : Number(unitNode);
      const baseUnit = DLMS_UNIT_LABELS[unitEnum] ?? "";
      if (Number.isFinite(exp)) {
        if ((baseUnit === "Wh" || baseUnit === "varh" || baseUnit === "W") && exp >= -3) {
          return {
            scale: Math.pow(10, exp - 3),
            unit: `k${baseUnit}`,
            source: "meter",
          };
        }
        return {
          scale: Math.pow(10, exp),
          unit: baseUnit,
          source: "meter",
        };
      }
      return { scale: 1, unit: baseUnit, source: "meter" };
    }
  } catch {
    // scaler_unit optional or unavailable on this object
  }
  return { scale: null, unit: "", source: "none" };
}

function yieldToUi(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function parseTimestampToMs(text: string): number | null {
  const normalized = text.trim().replace(" ", "T");
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Reads ONLY the selected Billing Profile buffer (Daily or Monthly) and extracts ONLY:
 * - Billing Date / Time (Clock)
 * - 1.0.140.129.0.255 (Meter remaining balance)
 * - 1.0.0.29.0.255 (Consumption amount monthly)
 * - 1.0.1.8.0.255 (Active energy import (+A))
 * - 1.0.3.8.0.255 (Reactive energy import (+R))
 *
 * Column positions are resolved dynamically from the profile's capture_objects (Attr 3)
 * without performing Association View discovery or querying unrelated parameters.
 */
export async function readBillingProfileData(
  client: DlmsSessionClient,
  cfg: ConnectionConfig,
  profileObis: string,
  mode: BillingReadingMode,
  options: {
    fromTime?: string;
    toTime?: string;
    startEntry?: number;
    endEntry?: number;
    chunkSize?: number;
  },
  callbacks?: {
    signal?: AbortSignal;
    onProgress?: (progress: BillingReadProgress) => void;
    onPartialRows?: (rows: BillingTableRow[], columns: BillingTableColumn[]) => void;
  }
): Promise<BillingReadResult> {
  const signal = callbacks?.signal;
  const chunkSize = Math.max(1, options.chunkSize ?? 15);
  const obis = profileObis.trim();

  if (!obis) {
    throw new Error("Billing Profile OBIS is required.");
  }

  // Validate date/entry syntax upfront before talking to the meter
  const preValidation = validateBillingReadRequest(
    mode,
    {
      fromTime: options.fromTime,
      toTime: options.toTime,
      startEntry: options.startEntry,
      endEntry: options.endEntry,
    },
    null
  );
  if (!preValidation.ok) {
    throw new Error(preValidation.error);
  }

  callbacks?.onProgress?.({
    phase: "Mapping OBIS",
    statusText: `Reading capture_objects on ${obis} to locate the 4 billing OBIS positions...`,
    entriesRetrieved: 0,
    totalRequested: null,
    blocksRead: 0,
    percent: null,
  });

  // 1. Read Attr 3 (capture_objects) to map Clock & the 4 required OBIS positions dynamically
  const capVal = await client.readAttributeRaw(cfg, 7, obis, 3);
  const captureObjects = parseCaptureObjectsAttr(capVal);

  // Resolve scaler_unit ONLY for the 4 required Billing OBIS objects (never unrelated objects)
  for (let i = 0; i < captureObjects.length; i++) {
    if (signal?.aborted) break;
    if (!captureObjects[i].isRequiredBillingObis) continue;
    const su = await resolveCaptureObjectScalerUnit(client, cfg, captureObjects[i], signal);
    captureObjects[i] = {
      ...captureObjects[i],
      scale: su.scale,
      unit: su.unit,
      scalerUnitSource: su.source,
    };
  }

  // 2. Read Attr 7 (entries_in_use)
  let entriesInUse: number | null = null;
  try {
    const eiu = await client.readAttributeRaw(cfg, 7, obis, 7);
    const n = Number(eiu);
    if (Number.isFinite(n)) entriesInUse = n;
  } catch {
    // Some meters omit or restrict Attr 7; continue cleanly
  }

  const columns = buildBillingColumns(captureObjects);
  const missingReq = columns.filter((c) => !c.isTimestamp && !c.available);

  const validation = validateBillingReadRequest(
    mode,
    {
      fromTime: options.fromTime,
      toTime: options.toTime,
      startEntry: options.startEntry,
      endEntry: options.endEntry,
    },
    entriesInUse
  );
  if (!validation.ok) {
    throw new Error(validation.error);
  }

  // Handle empty meter buffer cleanly
  if (entriesInUse === 0) {
    return {
      profileObis: obis,
      columns,
      rows: [],
      entriesInUse: 0,
      partial: false,
      stoppedByUser: false,
      statusMessage: `Billing profile ${obis} buffer is empty (0 entries in use).`,
      warningMessage:
        missingReq.length > 0
          ? `Missing from meter capture objects: ${missingReq.map((m) => m.obis).join(", ")}.`
          : null,
    };
  }

  const collectedRows: BillingTableRow[] = [];
  let totalBlocksRead = 0;
  let partial = false;
  let stoppedByUser = false;
  let warningMessage: string | null =
    missingReq.length > 0
      ? `Missing from meter capture objects (marked Unavailable): ${missingReq
          .map((m) => m.obis)
          .join(", ")}.`
      : null;

  const appendWarning = (msg: string) => {
    warningMessage = warningMessage ? `${warningMessage} ${msg}` : msg;
  };

  const emitProgress = (
    phase: string,
    statusText: string,
    totalRequested: number | null
  ) => {
    const percent =
      totalRequested && totalRequested > 0
        ? Math.min(100, Math.round((collectedRows.length / totalRequested) * 100))
        : null;
    callbacks?.onProgress?.({
      phase,
      statusText,
      entriesRetrieved: collectedRows.length,
      totalRequested,
      blocksRead: totalBlocksRead,
      percent,
    });
  };

  const readEntryRangeChunked = async (
    rangeStart: number,
    rangeEnd: number
  ): Promise<{ unsupportedEntryAccess: boolean }> => {
    const totalRequested = rangeEnd - rangeStart + 1;
    let cursor = rangeStart;

    while (cursor <= rangeEnd) {
      if (signal?.aborted) {
        stoppedByUser = true;
        partial = collectedRows.length > 0;
        break;
      }

      const batchEnd = Math.min(rangeEnd, cursor + chunkSize - 1);
      emitProgress(
        "Reading Entries",
        `Reading entries ${cursor}–${batchEnd} of ${rangeEnd}...`,
        totalRequested
      );

      const req = buildGetRequestWithEntrySelection(7, obis, 2, cursor, batchEnd);
      try {
        const res = await client.executeGetRequestWithBlocks(cfg, req, "BILLING_GET", {
          signal,
          onBlock: ({ blockNumber }) => {
            totalBlocksRead++;
            emitProgress(
              "Reading Entries",
              `Reading entries ${cursor}–${batchEnd} (block ${blockNumber})...`,
              totalRequested
            );
          },
        });

        if (res.errorCode !== 0) {
          if (cursor === rangeStart && collectedRows.length === 0) {
            return { unsupportedEntryAccess: true };
          }
          throw new Error(
            `Meter returned DLMS error ${describeDlmsErrorCode(res.errorCode)} at entries ${cursor}–${batchEnd}.`
          );
        }

        const batchRows = decodeBillingBufferRows(
          res.fullData,
          captureObjects,
          columns,
          cursor
        );
        collectedRows.push(...batchRows);
        callbacks?.onPartialRows?.([...collectedRows], columns);
        emitProgress(
          "Reading Entries",
          `Retrieved ${collectedRows.length} of ${totalRequested} entries...`,
          totalRequested
        );
      } catch (err) {
        if (signal?.aborted || (err as Error).message === "Reading stopped by user.") {
          stoppedByUser = true;
          partial = collectedRows.length > 0;
          break;
        }
        if (collectedRows.length > 0) {
          partial = true;
          appendWarning(
            `Communication interrupted after ${collectedRows.length} entries: ${(err as Error).message}`
          );
          break;
        }
        throw err;
      }

      cursor = batchEnd + 1;
      await yieldToUi();
    }

    return { unsupportedEntryAccess: false };
  };

  const readUnselectiveBuffer = async (
    totalRequestedHint: number | null
  ): Promise<BillingTableRow[]> => {
    emitProgress(
      "Reading Buffer",
      `Reading Billing Profile ${obis} buffer...`,
      totalRequestedHint
    );
    const req = buildGetRequestNormal(7, obis, 2);
    const res = await client.executeGetRequestWithBlocks(cfg, req, "BILLING_GET", {
      signal,
      onBlock: ({ blockNumber, bytesLoaded }) => {
        totalBlocksRead++;
        emitProgress(
          "Reading Buffer",
          `Transferring block ${blockNumber} (${bytesLoaded} bytes)...`,
          totalRequestedHint
        );
      },
    });
    if (res.errorCode !== 0) {
      throw new Error(
        `Billing profile buffer read failed with DLMS error ${describeDlmsErrorCode(res.errorCode)}.`
      );
    }
    return decodeBillingBufferRows(res.fullData, captureObjects, columns, 1);
  };

  if (mode === "all") {
    if (entriesInUse !== null && entriesInUse > 0) {
      const { unsupportedEntryAccess } = await readEntryRangeChunked(1, entriesInUse);
      if (unsupportedEntryAccess) {
        appendWarning(
          "Entry selective access is unsupported by this meter; fell back to full buffer block transfer."
        );
        COMM_EVENTS.record("BILLING", warningMessage!, "WARNING");
        const fullRows = await readUnselectiveBuffer(entriesInUse);
        collectedRows.push(...fullRows);
      }
    } else {
      try {
        const fullRows = await readUnselectiveBuffer(entriesInUse);
        collectedRows.push(...fullRows);
      } catch (err) {
        if (signal?.aborted || (err as Error).message === "Reading stopped by user.") {
          stoppedByUser = true;
          partial = collectedRows.length > 0;
        } else {
          throw err;
        }
      }
    }
  } else if (mode === "entry") {
    const startEntry = validation.startEntry!;
    const endEntry = validation.endEntry!;
    const { unsupportedEntryAccess } = await readEntryRangeChunked(startEntry, endEntry);
    if (unsupportedEntryAccess) {
      if (endEntry <= 120) {
        appendWarning(
          "Entry selective access is unsupported by this meter; read buffer and sliced requested entry range."
        );
        COMM_EVENTS.record("BILLING", warningMessage!, "WARNING");
        const fullRows = await readUnselectiveBuffer(entriesInUse);
        collectedRows.push(...fullRows.slice(startEntry - 1, endEntry));
      } else {
        throw new Error(
          `Meter does not support DLMS entry selective access on ${obis} (for >120 entries, use Read All Data).`
        );
      }
    }
  } else if (mode === "time") {
    const fromTime = normalizeDateInput(options.fromTime!, "start");
    const toTime = normalizeDateInput(options.toTime!, "end");
    const clockCapture = captureObjects.find((c) => c.isClock);
    const clockObis = clockCapture?.logicalName ?? "0.0.1.0.0.255";

    if (!clockCapture) {
      appendWarning(
        "No Clock (Class 8) object found in capture_objects; attempted date range selection with 0.0.1.0.0.255."
      );
    }

    emitProgress(
      "Reading Date Range",
      `Requesting entries from ${fromTime.replace("T", " ")} to ${toTime.replace("T", " ")}...`,
      entriesInUse
    );

    try {
      const req = buildGetRequestWithRangeSelection(
        7,
        obis,
        2,
        fromTime,
        toTime,
        clockObis
      );
      const res = await client.executeGetRequestWithBlocks(cfg, req, "BILLING_GET", {
        signal,
        onBlock: ({ blockNumber, bytesLoaded }) => {
          totalBlocksRead++;
          emitProgress(
            "Reading Date Range",
            `Transferring range block ${blockNumber} (${bytesLoaded} bytes)...`,
            entriesInUse
          );
        },
      });

      if (res.errorCode !== 0) {
        const errDesc = describeDlmsErrorCode(res.errorCode);
        if (entriesInUse !== null && entriesInUse > 0 && entriesInUse <= 120) {
          appendWarning(
            `Meter rejected date-range selective access (DLMS error ${errDesc}); retrieved ${entriesInUse} entries and filtered locally by date.`
          );
          COMM_EVENTS.record("BILLING", warningMessage!, "WARNING");
          const fallbackRes = await readEntryRangeChunked(1, entriesInUse);
          const candidateRows = fallbackRes.unsupportedEntryAccess
            ? await readUnselectiveBuffer(entriesInUse)
            : [...collectedRows];
          collectedRows.length = 0;
          const fromMs = Date.parse(fromTime);
          const toMs = Date.parse(toTime);
          const filtered = candidateRows.filter((r) => {
            const tsMs = parseTimestampToMs(r.timestamp);
            if (tsMs === null) return false;
            return tsMs >= fromMs && tsMs <= toMs;
          });
          collectedRows.push(...filtered);
        } else {
          throw new Error(
            `Date-range selective access is unsupported or rejected by this meter (DLMS error ${errDesc}). Use Entry Range or Read All Data instead.`
          );
        }
      } else {
        const decoded = decodeBillingBufferRows(res.fullData, captureObjects, columns, 1);
        collectedRows.push(...decoded);
      }
    } catch (err) {
      if (signal?.aborted || (err as Error).message === "Reading stopped by user.") {
        stoppedByUser = true;
        partial = collectedRows.length > 0;
      } else {
        throw err;
      }
    }
  }

  const finalStatus = stoppedByUser
    ? `Stopped by user. Retained ${collectedRows.length} retrieved billing row(s).`
    : partial
    ? `Partially completed with ${collectedRows.length} row(s).`
    : collectedRows.length === 0
    ? `Completed: 0 billing entries matched in ${obis}.`
    : `Successfully retrieved ${collectedRows.length} billing row(s) from ${obis}.`;

  emitProgress(
    stoppedByUser ? "Stopped" : partial ? "Partial" : "Complete",
    finalStatus,
    mode === "entry" && validation.startEntry && validation.endEntry
      ? validation.endEntry - validation.startEntry + 1
      : entriesInUse
  );

  COMM_EVENTS.record("BILLING", finalStatus, stoppedByUser || partial ? "WARNING" : "INFO");

  return {
    profileObis: obis,
    columns,
    rows: collectedRows,
    entriesInUse,
    partial,
    stoppedByUser,
    statusMessage: finalStatus,
    warningMessage,
  };
}
