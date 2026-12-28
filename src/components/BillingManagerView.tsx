import React, { useMemo, useState } from "react";
import {
  AlertCircle,
  ArrowDownUp,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileSpreadsheet,
  Info,
  Play,
  Square,
} from "lucide-react";
import {
  validateBillingReadRequest,
  type BillingPeriodType,
  type BillingReadProgress,
  type BillingReadingMode,
  type BillingTableColumn,
  type BillingTableRow,
} from "../dlms/billingProfile";

interface BillingManagerViewProps {
  connected: boolean;
  busy: boolean;
  readingActive: boolean;
  dailyObis: string;
  monthlyObis: string;
  selectedPeriod: BillingPeriodType;
  readingMode: BillingReadingMode;
  fromTime: string;
  toTime: string;
  startEntry: string;
  endEntry: string;
  entriesInUse: number | null;
  progress: BillingReadProgress | null;
  columns: BillingTableColumn[];
  rows: BillingTableRow[];
  lastStatusText: string;
  lastStatusTone: "muted" | "success" | "warning" | "error";
  lastWarningText: string | null;
  onSelectPeriod: (period: BillingPeriodType) => void;
  onChangeProfileObis: (period: BillingPeriodType, obis: string) => void;
  onChangeReadingMode: (mode: BillingReadingMode) => void;
  onChangeFromTime: (val: string) => void;
  onChangeToTime: (val: string) => void;
  onChangeStartEntry: (val: string) => void;
  onChangeEndEntry: (val: string) => void;
  onStartReading: () => void;
  onStopReading: () => void;
  onExportCsv: (columnsToExport: BillingTableColumn[], rowsToExport: BillingTableRow[]) => void;
  onExportExcel: (columnsToExport: BillingTableColumn[], rowsToExport: BillingTableRow[]) => void;
}

type DateSortDirection = "asc" | "desc";

function parseDateForSort(ts: string, entryNumber: number): number {
  const normalized = ts.trim().replace(" ", "T");
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : entryNumber;
}

export const BillingManagerView: React.FC<BillingManagerViewProps> = ({
  connected,
  busy,
  readingActive,
  dailyObis,
  monthlyObis,
  selectedPeriod,
  readingMode,
  fromTime,
  toTime,
  startEntry,
  endEntry,
  entriesInUse,
  progress,
  columns,
  rows,
  lastStatusText,
  lastStatusTone,
  lastWarningText,
  onSelectPeriod,
  onChangeProfileObis,
  onChangeReadingMode,
  onChangeFromTime,
  onChangeToTime,
  onChangeStartEntry,
  onChangeEndEntry,
  onStartReading,
  onStopReading,
  onExportCsv,
  onExportExcel,
}) => {
  const [dateSortDir, setDateSortDir] = useState<DateSortDirection>("asc");
  const [page, setPage] = useState(1);
  const [copiedCellId, setCopiedCellId] = useState<string | null>(null);
  const pageSize = 50;

  const activeObis = selectedPeriod === "daily" ? dailyObis : monthlyObis;

  const validation = useMemo(
    () =>
      validateBillingReadRequest(
        readingMode,
        { fromTime, toTime, startEntry, endEntry },
        entriesInUse
      ),
    [readingMode, fromTime, toTime, startEntry, endEntry, entriesInUse]
  );

  const sortedRows = useMemo(() => {
    const copy = [...rows];
    copy.sort((a, b) => {
      const ta = parseDateForSort(a.timestamp, a.entryNumber);
      const tb = parseDateForSort(b.timestamp, b.entryNumber);
      const cmp = ta !== tb ? ta - tb : a.entryNumber - b.entryNumber;
      return dateSortDir === "asc" ? cmp : -cmp;
    });
    return copy;
  }, [rows, dateSortDir]);

  const totalPages = Math.max(1, Math.ceil(sortedRows.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pagedRows = useMemo(
    () => sortedRows.slice((safePage - 1) * pageSize, safePage * pageSize),
    [sortedRows, safePage]
  );

  const handleCopyCell = async (cellId: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedCellId(cellId);
      setTimeout(() => {
        setCopiedCellId((prev) => (prev === cellId ? null : prev));
      }, 1400);
    } catch {
      // ignore clipboard errors
    }
  };

  const statusToneBox =
    lastStatusTone === "success"
      ? "border-emerald-200 bg-emerald-50 text-emerald-900"
      : lastStatusTone === "error"
      ? "border-rose-200 bg-rose-50 text-rose-900"
      : lastStatusTone === "warning"
      ? "border-amber-200 bg-amber-50 text-amber-900"
      : "border-slate-200 bg-slate-50 text-slate-700";

  return (
    <div className="space-y-5">
      {/* Page Title */}
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">Billing</h1>
        <p className="mt-1 text-sm text-slate-500">
          Read Daily or Monthly billing history for Remaining Balance, Monthly Consumption, Active Energy (+A), and Reactive Energy (+R).
        </p>
      </div>

      {/* Reading Configuration & Controls */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-5">
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* 1. Billing Type: Daily / Monthly */}
          <div className="lg:col-span-5 space-y-3">
            <div className="text-xs font-bold text-slate-700">1. Billing Type</div>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={readingActive}
                onClick={() => onSelectPeriod("daily")}
                className={`rounded-lg border px-4 py-3 text-left transition ${
                  selectedPeriod === "daily"
                    ? "border-[#087B89] bg-[#E5F2F3] text-[#087B89]"
                    : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                } disabled:opacity-60`}
              >
                <div className="text-sm font-bold whitespace-nowrap">Daily Billing</div>
                <div className="mt-0.5 font-mono text-xs truncate">{dailyObis}</div>
              </button>

              <button
                type="button"
                disabled={readingActive}
                onClick={() => onSelectPeriod("monthly")}
                className={`rounded-lg border px-4 py-3 text-left transition ${
                  selectedPeriod === "monthly"
                    ? "border-[#087B89] bg-[#E5F2F3] text-[#087B89]"
                    : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                } disabled:opacity-60`}
              >
                <div className="text-sm font-bold whitespace-nowrap">Monthly Billing</div>
                <div className="mt-0.5 font-mono text-xs truncate">{monthlyObis}</div>
              </button>
            </div>

            <div className="flex items-center gap-2 pt-0.5">
              <label className="text-xs font-medium text-slate-500 whitespace-nowrap">
                Profile OBIS:
              </label>
              <input
                disabled={readingActive}
                value={activeObis}
                onChange={(e) => onChangeProfileObis(selectedPeriod, e.target.value)}
                aria-label="Billing Profile OBIS"
                className="w-44 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-800 focus:border-[#087B89] focus:outline-none disabled:bg-slate-50"
              />
              {entriesInUse !== null && (
                <span className="text-xs text-slate-500 font-mono tabular-nums whitespace-nowrap">
                  · Entries: {entriesInUse}
                </span>
              )}
            </div>
          </div>

          {/* 2. Reading Mode & 3. Dynamic Input Fields */}
          <div className="lg:col-span-7 space-y-3">
            <div className="text-xs font-bold text-slate-700">2. Reading Mode</div>
            <div className="inline-flex flex-wrap rounded-lg border border-slate-200 bg-slate-100 p-1">
              {(
                [
                  { id: "all", label: "Read All Data" },
                  { id: "entry", label: "Read Specific Entries" },
                  { id: "time", label: "Read From Date To Date" },
                ] as Array<{ id: BillingReadingMode; label: string }>
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  disabled={readingActive}
                  onClick={() => onChangeReadingMode(m.id)}
                  className={`rounded-md px-3.5 py-1.5 text-xs font-semibold transition whitespace-nowrap shrink-0 ${
                    readingMode === m.id
                      ? "bg-white text-[#087B89] shadow-sm"
                      : "text-slate-600 hover:text-slate-900"
                  } disabled:opacity-60`}
                >
                  {m.label}
                </button>
              ))}
            </div>

            {/* Dynamic Inputs for Selected Mode */}
            {readingMode === "all" && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600">
                Reads all available entries from the selected{" "}
                <span className="font-semibold text-slate-800">
                  {selectedPeriod === "daily" ? "Daily Billing" : "Monthly Billing"}
                </span>{" "}
                profile (<span className="font-mono">{activeObis}</span>).
              </div>
            )}

            {readingMode === "entry" && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5">
                <div className="flex flex-wrap items-end gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-600">
                      Start Entry
                    </label>
                    <input
                      type="number"
                      min={1}
                      disabled={readingActive}
                      value={startEntry}
                      onChange={(e) => onChangeStartEntry(e.target.value)}
                      className="mt-1 w-28 rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs tabular-nums focus:border-[#087B89] focus:outline-none disabled:bg-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-600">
                      End Entry
                    </label>
                    <input
                      type="number"
                      min={1}
                      disabled={readingActive}
                      value={endEntry}
                      onChange={(e) => onChangeEndEntry(e.target.value)}
                      className="mt-1 w-28 rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs tabular-nums focus:border-[#087B89] focus:outline-none disabled:bg-slate-100"
                    />
                  </div>
                  {entriesInUse !== null && entriesInUse > 0 && (
                    <button
                      type="button"
                      disabled={readingActive}
                      onClick={() => {
                        onChangeStartEntry("1");
                        onChangeEndEntry(String(entriesInUse));
                      }}
                      className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50 whitespace-nowrap"
                    >
                      Use 1–{entriesInUse}
                    </button>
                  )}
                </div>
              </div>
            )}

            {readingMode === "time" && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5">
                <div className="flex flex-wrap items-center gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-600">
                      From Date
                    </label>
                    <input
                      type="datetime-local"
                      disabled={readingActive}
                      value={fromTime}
                      onChange={(e) => onChangeFromTime(e.target.value)}
                      className="mt-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs focus:border-[#087B89] focus:outline-none disabled:bg-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-600">
                      To Date
                    </label>
                    <input
                      type="datetime-local"
                      disabled={readingActive}
                      value={toTime}
                      onChange={(e) => onChangeToTime(e.target.value)}
                      className="mt-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs focus:border-[#087B89] focus:outline-none disabled:bg-slate-100"
                    />
                  </div>
                </div>
              </div>
            )}

            {!validation.ok && (
              <div className="flex items-center gap-2 text-xs font-semibold text-rose-700">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{validation.error}</span>
              </div>
            )}
          </div>
        </div>

        {/* 4. Start Reading & 5. Reading Progress / Status */}
        <div className="border-t border-slate-100 pt-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                disabled={
                  !connected ||
                  busy ||
                  readingActive ||
                  !activeObis.trim() ||
                  !validation.ok
                }
                onClick={() => {
                  setPage(1);
                  onStartReading();
                }}
                className="inline-flex items-center gap-2 rounded-lg bg-[#087B89] px-4 py-2 text-xs font-semibold text-white transition hover:bg-[#066B76] disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Play className="h-4 w-4" />
                Start Reading
              </button>

              {readingActive && (
                <button
                  type="button"
                  onClick={onStopReading}
                  className="inline-flex items-center gap-2 rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-rose-700 whitespace-nowrap shrink-0"
                >
                  <Square className="h-3.5 w-3.5" />
                  Stop Reading
                </button>
              )}

              {!connected && (
                <span className="text-xs font-medium text-amber-700">
                  Connect to a meter in Connection before reading billing data.
                </span>
              )}
            </div>

            {progress && (
              <div className="flex flex-wrap items-center gap-2.5 text-xs text-slate-600 font-mono tabular-nums">
                <span>
                  Retrieved: <strong className="text-slate-900">{progress.entriesRetrieved}</strong>
                  {progress.totalRequested !== null ? ` / ${progress.totalRequested}` : ""}
                </span>
                <span aria-hidden="true">·</span>
                <span>Blocks: {progress.blocksRead}</span>
                {progress.percent !== null && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-bold text-[#087B89]">{progress.percent}%</span>
                  </>
                )}
              </div>
            )}
          </div>

          {readingActive && (
            <div className="w-full h-2 rounded-full bg-slate-100 overflow-hidden">
              <div
                className="h-full bg-[#087B89] transition-[width] duration-200"
                style={{
                  width: `${
                    progress?.percent !== null && progress?.percent !== undefined
                      ? Math.max(4, progress.percent)
                      : 30
                  }%`,
                }}
              />
            </div>
          )}

          <div className={`flex items-start gap-2 rounded-lg border px-3.5 py-2.5 text-xs ${statusToneBox}`}>
            {lastStatusTone === "success" ? (
              <CheckCircle2 className="h-4 w-4 mt-0.5 shrink-0 text-emerald-600" />
            ) : lastStatusTone === "error" ? (
              <AlertCircle className="h-4 w-4 mt-0.5 shrink-0 text-rose-600" />
            ) : (
              <Info className="h-4 w-4 mt-0.5 shrink-0 text-slate-500" />
            )}
            <div className="space-y-0.5">
              <div className="font-medium">
                {readingActive && progress ? progress.statusText : lastStatusText}
              </div>
              {lastWarningText && <div className="text-amber-800">{lastWarningText}</div>}
            </div>
          </div>
        </div>
      </div>

      {/* 6. Results Table & 7. Export CSV / Excel */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="border-b border-slate-200 bg-slate-50 px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-xs font-bold text-slate-800">
              Billing Results ({sortedRows.length})
            </span>
            <button
              type="button"
              disabled={rows.length === 0}
              onClick={() => setDateSortDir((d) => (d === "asc" ? "desc" : "asc"))}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              <ArrowDownUp className="h-3.5 w-3.5" />
              Sort by Billing Date ({dateSortDir === "asc" ? "Oldest first" : "Newest first"})
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={rows.length === 0}
              onClick={() => onExportCsv(columns, sortedRows)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5" />
              Export CSV
            </button>
            <button
              type="button"
              disabled={rows.length === 0}
              onClick={() => onExportExcel(columns, sortedRows)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#087B89] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#066B76] disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              <FileSpreadsheet className="h-3.5 w-3.5" />
              Export Excel (.xlsx)
            </button>
          </div>
        </div>

        <div className="max-h-[500px] overflow-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="sticky top-0 z-10 bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="px-3 py-3 whitespace-nowrap border-r border-slate-200 font-bold">
                  Entry #
                </th>
                {columns.map((col) =>
                  col.isTimestamp ? (
                    <th
                      key={col.key}
                      onClick={() => setDateSortDir((d) => (d === "asc" ? "desc" : "asc"))}
                      title="Click to sort by Billing Date"
                      className="cursor-pointer select-none px-4 py-2.5 whitespace-nowrap border-r border-slate-200 hover:bg-slate-100"
                    >
                      <div className="inline-flex items-center gap-1.5 font-bold text-slate-800">
                        <span>{col.header}</span>
                        <ArrowDownUp className="h-3 w-3 text-slate-400" />
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] font-normal text-slate-500">
                        {col.obis}
                      </div>
                    </th>
                  ) : (
                    <th
                      key={col.key}
                      title={`OBIS: ${col.obis}${col.unit ? ` | Unit: ${col.unit}` : ""}`}
                      className="px-4 py-2.5 whitespace-nowrap border-r border-slate-200 last:border-r-0"
                    >
                      <div className="font-bold text-slate-800">
                        {col.header}
                        {col.unit ? ` (${col.unit})` : ""}
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] font-normal text-slate-500">
                        {col.obis}
                        {!col.available ? " · Unavailable" : ""}
                      </div>
                    </th>
                  )
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {pagedRows.length === 0 ? (
                <tr>
                  <td
                    colSpan={columns.length + 1}
                    className="px-4 py-12 text-center text-sm text-slate-500"
                  >
                    {readingActive
                      ? "Reading billing entries from meter..."
                      : 'No billing records loaded yet. Select Daily or Monthly Billing, choose a reading mode, and click "Start Reading".'}
                  </td>
                </tr>
              ) : (
                pagedRows.map((row) => (
                  <tr key={row.entryNumber} className="hover:bg-slate-50">
                    <td className="px-3 py-2 font-mono text-slate-500 tabular-nums whitespace-nowrap border-r border-slate-100">
                      {row.entryNumber}
                    </td>
                    {columns.map((col) => {
                      const cell = row.cells[col.key];
                      const cellId = `${row.entryNumber}:${col.key}`;
                      const copied = copiedCellId === cellId;
                      const displayVal = cell?.formatted ?? "Unavailable";
                      const isMissing = !cell || !cell.available;
                      return (
                        <td
                          key={col.key}
                          title={`OBIS ${col.obis} | Click to copy`}
                          onClick={() => handleCopyCell(cellId, displayVal)}
                          className={`group cursor-pointer px-4 py-2 font-mono tabular-nums whitespace-nowrap border-r border-slate-100 last:border-r-0 ${
                            col.isTimestamp
                              ? "font-semibold text-slate-900"
                              : isMissing
                              ? "text-amber-700"
                              : "text-right text-slate-800"
                          }`}
                        >
                          <div className="inline-flex items-center gap-1.5">
                            <span>{displayVal}</span>
                            {copied ? (
                              <Check className="h-3 w-3 text-emerald-600 shrink-0" />
                            ) : (
                              <Copy className="h-3 w-3 text-slate-300 opacity-0 group-hover:opacity-100 shrink-0" />
                            )}
                          </div>
                        </td>
                      );
                    })}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {sortedRows.length > 0 && (
          <div className="border-t border-slate-200 bg-slate-50 px-5 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
            <span className="font-mono tabular-nums">
              Showing {(safePage - 1) * pageSize + 1}–
              {Math.min(safePage * pageSize, sortedRows.length)} of {sortedRows.length} entries (click any cell to copy)
            </span>
            {totalPages > 1 && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="rounded-md border border-slate-300 bg-white px-2.5 py-1 font-semibold hover:bg-slate-100 disabled:opacity-40"
                >
                  Previous
                </button>
                <span className="font-mono tabular-nums">
                  Page {safePage} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="rounded-md border border-slate-300 bg-white px-2.5 py-1 font-semibold hover:bg-slate-100 disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
