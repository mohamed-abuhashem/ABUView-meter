import type { BillingTableColumn, BillingTableRow } from "../dlms/billingProfile";

function escapeCsvCell(val: string | number): string {
  const s = String(val ?? "");
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function buildBillingCsvContent(
  columns: BillingTableColumn[],
  rows: BillingTableRow[],
  includeRawColumns = true
): string {
  const headers: string[] = ["Entry #"];
  for (const col of columns) {
    const unitPart = col.unit ? ` (${col.unit})` : "";
    headers.push(`${col.header}${unitPart} [${col.obis}]`);
    if (includeRawColumns && !col.isTimestamp) {
      headers.push(`${col.header} Raw [${col.obis}]`);
    }
  }

  const lines: string[] = [headers.map(escapeCsvCell).join(",")];
  for (const row of rows) {
    const out: Array<string | number> = [row.entryNumber];
    for (const col of columns) {
      const cell = row.cells[col.key];
      out.push(cell?.formatted ?? "Unavailable");
      if (includeRawColumns && !col.isTimestamp) {
        out.push(cell?.raw ?? "");
      }
    }
    lines.push(out.map(escapeCsvCell).join(","));
  }

  return "\uFEFF" + lines.join("\r\n");
}

export function exportBillingCsvFile(
  filename: string,
  columns: BillingTableColumn[],
  rows: BillingTableRow[]
): void {
  const csv = buildBillingCsvContent(columns, rows, true);
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  triggerBrowserDownload(filename, blob);
}

// ============================================================
// ZERO-DEPENDENCY OOXML (.xlsx) WRITER (PKZIP STORE + CRC32)
// ============================================================

export interface XlsxSheetInput {
  name: string;
  rows: Array<Array<string | number>>;
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function sanitizeSheetName(name: string, index: number): string {
  const cleaned = name.replace(/[\\/?*[\]:]/g, " ").trim().slice(0, 31);
  return cleaned || `Sheet${index + 1}`;
}

function columnIndexToLetters(idxZeroBased: number): string {
  let n = idxZeroBased + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function buildWorksheetXml(rows: Array<Array<string | number>>): string {
  const rowXml = rows
    .map((row, rIdx) => {
      const rNum = rIdx + 1;
      const cellsXml = row
        .map((cell, cIdx) => {
          const ref = `${columnIndexToLetters(cIdx)}${rNum}`;
          if (typeof cell === "number" && Number.isFinite(cell)) {
            return `<c r="${ref}"><v>${cell}</v></c>`;
          }
          const str = escapeXml(String(cell ?? ""));
          return `<c r="${ref}" t="inlineStr"><is><t>${str}</t></is></c>`;
        })
        .join("");
      return `<row r="${rNum}">${cellsXml}</row>`;
    })
    .join("");

  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<sheetData>${rowXml}</sheetData>` +
    `</worksheet>`
  );
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = CRC32_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function writeUint16LE(view: DataView, offset: number, val: number): void {
  view.setUint16(offset, val & 0xffff, true);
}

function writeUint32LE(view: DataView, offset: number, val: number): void {
  view.setUint32(offset, val >>> 0, true);
}

function createZipStore(entries: Array<{ name: string; data: Uint8Array }>): Uint8Array {
  const enc = new TextEncoder();
  const localChunks: Uint8Array[] = [];
  const centralChunks: Uint8Array[] = [];
  let localOffset = 0;

  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const crc = crc32(entry.data);
    const size = entry.data.length;

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    writeUint32LE(lv, 0, 0x04034b50); // Local file header signature
    writeUint16LE(lv, 4, 20); // Version needed
    writeUint16LE(lv, 6, 0x0800); // UTF-8 filename flag
    writeUint16LE(lv, 8, 0); // Compression: STORE
    writeUint16LE(lv, 10, 0);
    writeUint16LE(lv, 12, 0);
    writeUint32LE(lv, 14, crc);
    writeUint32LE(lv, 18, size);
    writeUint32LE(lv, 22, size);
    writeUint16LE(lv, 26, nameBytes.length);
    writeUint16LE(lv, 28, 0);
    localHeader.set(nameBytes, 30);

    localChunks.push(localHeader, entry.data);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    writeUint32LE(cv, 0, 0x02014b50); // Central directory signature
    writeUint16LE(cv, 4, 20);
    writeUint16LE(cv, 6, 20);
    writeUint16LE(cv, 8, 0x0800);
    writeUint16LE(cv, 10, 0);
    writeUint16LE(cv, 12, 0);
    writeUint16LE(cv, 14, 0);
    writeUint32LE(cv, 16, crc);
    writeUint32LE(cv, 20, size);
    writeUint32LE(cv, 24, size);
    writeUint16LE(cv, 28, nameBytes.length);
    writeUint16LE(cv, 30, 0);
    writeUint16LE(cv, 32, 0);
    writeUint16LE(cv, 34, 0);
    writeUint16LE(cv, 36, 0);
    writeUint32LE(cv, 38, 0);
    writeUint32LE(cv, 42, localOffset);
    centralHeader.set(nameBytes, 46);

    centralChunks.push(centralHeader);
    localOffset += localHeader.length + entry.data.length;
  }

  const centralSize = centralChunks.reduce((acc, c) => acc + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  writeUint32LE(ev, 0, 0x06054b50); // End of central directory
  writeUint16LE(ev, 4, 0);
  writeUint16LE(ev, 6, 0);
  writeUint16LE(ev, 8, entries.length);
  writeUint16LE(ev, 10, entries.length);
  writeUint32LE(ev, 12, centralSize);
  writeUint32LE(ev, 16, localOffset);
  writeUint16LE(ev, 20, 0);

  const totalLen = localOffset + centralSize + eocd.length;
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const c of localChunks) {
    out.set(c, pos);
    pos += c.length;
  }
  for (const c of centralChunks) {
    out.set(c, pos);
    pos += c.length;
  }
  out.set(eocd, pos);
  return out;
}

export function buildXlsxBytes(sheets: XlsxSheetInput[]): Uint8Array {
  const enc = new TextEncoder();
  const normalizedSheets = sheets.map((s, idx) => ({
    name: sanitizeSheetName(s.name, idx),
    rows: s.rows,
  }));

  const contentTypesXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
    normalizedSheets
      .map(
        (_, i) =>
          `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
      )
      .join("") +
    `</Types>`;

  const rootRelsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
    `</Relationships>`;

  const workbookXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<sheets>` +
    normalizedSheets
      .map(
        (s, i) =>
          `<sheet name="${escapeXml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`
      )
      .join("") +
    `</sheets>` +
    `</workbook>`;

  const workbookRelsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    normalizedSheets
      .map(
        (_, i) =>
          `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
      )
      .join("") +
    `</Relationships>`;

  const zipEntries: Array<{ name: string; data: Uint8Array }> = [
    { name: "[Content_Types].xml", data: enc.encode(contentTypesXml) },
    { name: "_rels/.rels", data: enc.encode(rootRelsXml) },
    { name: "xl/workbook.xml", data: enc.encode(workbookXml) },
    { name: "xl/_rels/workbook.xml.rels", data: enc.encode(workbookRelsXml) },
    ...normalizedSheets.map((s, i) => ({
      name: `xl/worksheets/sheet${i + 1}.xml`,
      data: enc.encode(buildWorksheetXml(s.rows)),
    })),
  ];

  return createZipStore(zipEntries);
}

export function exportBillingXlsxFile(
  filename: string,
  columns: BillingTableColumn[],
  rows: BillingTableRow[],
  metadataRows: Array<Array<string | number>>
): void {
  const dataHeader: Array<string | number> = ["Entry #"];
  for (const col of columns) {
    const unitPart = col.unit ? ` (${col.unit})` : "";
    dataHeader.push(`${col.header}${unitPart}`);
    if (!col.isTimestamp) {
      dataHeader.push(`${col.header} Raw`);
    }
  }

  const obisSubHeader: Array<string | number> = ["OBIS"];
  for (const col of columns) {
    obisSubHeader.push(col.obis);
    if (!col.isTimestamp) {
      obisSubHeader.push(`${col.obis} (raw)`);
    }
  }

  const dataRows: Array<Array<string | number>> = rows.map((row) => {
    const r: Array<string | number> = [row.entryNumber];
    for (const col of columns) {
      const cell = row.cells[col.key];
      if (!cell || !cell.available) {
        r.push("Unavailable");
        if (!col.isTimestamp) r.push("Unavailable");
      } else {
        r.push(cell.numericValue !== null ? cell.numericValue : cell.formatted);
        if (!col.isTimestamp) {
          r.push(cell.raw);
        }
      }
    }
    return r;
  });

  const bytes = buildXlsxBytes([
    {
      name: "Billing Report",
      rows: [dataHeader, obisSubHeader, ...dataRows],
    },
    {
      name: "Profile Metadata",
      rows: metadataRows,
    },
  ]);

  const bufferCopy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(bufferCopy).set(bytes);
  const blob = new Blob([bufferCopy], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  triggerBrowserDownload(filename, blob);
}

function triggerBrowserDownload(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
