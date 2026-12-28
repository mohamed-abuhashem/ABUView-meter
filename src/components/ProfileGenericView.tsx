import React from "react";
import { Download, Play } from "lucide-react";
import type {
  CosemObjectEntry,
  ProfileGenericState,
  ProfileReadMode,
} from "../dlms/constants";

interface ProfileGenericViewProps {
  sectionName: "Load Profile" | "Events & Logs";
  state: ProfileGenericState;
  discoveredObjects: CosemObjectEntry[];
  busy: boolean;
  connected: boolean;
  resolveLabel: (obis: string) => string;
  onUpdateState: (partial: Partial<ProfileGenericState>) => void;
  onReadProfile: () => void;
  onExportCsv: () => void;
}

function formatCapturePeriod(sec?: number | null): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return "N/A";
  if (sec > 0 && sec % 60 === 0) return `${sec / 60} min`;
  return `${sec} s`;
}

export const ProfileGenericView: React.FC<ProfileGenericViewProps> = ({
  sectionName,
  state,
  discoveredObjects,
  busy,
  connected,
  resolveLabel,
  onUpdateState,
  onReadProfile,
  onExportCsv,
}) => {
  const isEvents = sectionName === "Events & Logs";
  const defaults = isEvents
    ? ["0.0.99.98.0.255", "0.0.99.98.1.255", "0.0.99.98.2.255"]
    : ["1.0.99.1.0.255", "1.0.99.2.0.255", "0.0.99.1.0.255"];

  const discoveredClass7 = discoveredObjects
    .filter((o) => Number(o.class_id) === 7 && o.logical_name)
    .map((o) => o.logical_name);

  const options = Array.from(new Set([...discoveredClass7, ...defaults]));
  const readMode: ProfileReadMode = state.readMode ?? "entry";

  const headers =
    state.headers && state.headers.length > 0
      ? state.headers
      : state.raw_obis.map((code, idx) =>
          code ? resolveLabel(code) : `Column ${idx + 1}`
        );

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">{sectionName}</h1>
        <p className="mt-1 text-sm text-slate-500">
          Read DLMS Profile Generic (Class 7) buffer records with capture period, entry/time selection, and scaled units.
        </p>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
        {/* Row 1: OBIS + Actions */}
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-wrap items-end gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-600">Profile OBIS</label>
              <select
                value={options.includes(state.obis) ? state.obis : "__custom"}
                onChange={(e) => {
                  if (e.target.value !== "__custom") onUpdateState({ obis: e.target.value });
                }}
                className="mt-1 rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm focus:border-[#087B89] focus:outline-none"
              >
                {options.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt} — {resolveLabel(opt)}
                  </option>
                ))}
                {!options.includes(state.obis) && (
                  <option value="__custom">{state.obis}</option>
                )}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600">
                Custom OBIS Override
              </label>
              <input
                value={state.obis}
                onChange={(e) => onUpdateState({ obis: e.target.value })}
                className="mt-1 w-44 rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm focus:border-[#087B89] focus:outline-none"
              />
            </div>

            <button
              type="button"
              disabled={busy || !connected}
              onClick={onReadProfile}
              className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Play className="h-4 w-4" />
              Read Profile Buffer
            </button>
          </div>

          <button
            type="button"
            disabled={state.rows.length === 0}
            onClick={onExportCsv}
            className="inline-flex items-center gap-2 rounded-lg bg-slate-800 px-4 py-2 text-sm font-semibold text-white transition hover:bg-slate-900 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Download className="h-4 w-4" />
            Export Table CSV
          </button>
        </div>

        {/* Row 2: Selection Mode + Profile Metadata matching meter software layout */}
        <div className="grid grid-cols-1 gap-4 border-t border-slate-100 pt-4 lg:grid-cols-12">
          <div className="space-y-2.5 lg:col-span-8">
            <label className="flex items-center gap-2.5 text-sm text-slate-700">
              <input
                type="radio"
                name={`read-mode-${sectionName}`}
                checked={readMode === "all"}
                onChange={() => onUpdateState({ readMode: "all" })}
                className="h-4 w-4 text-[#087B89] focus:ring-[#087B89]"
              />
              <span className="font-medium">Read all data</span>
            </label>

            <div className="flex flex-wrap items-center gap-2.5 text-sm text-slate-700">
              <label className="flex items-center gap-2.5">
                <input
                  type="radio"
                  name={`read-mode-${sectionName}`}
                  checked={readMode === "time"}
                  onChange={() => onUpdateState({ readMode: "time" })}
                  className="h-4 w-4 text-[#087B89] focus:ring-[#087B89]"
                />
                <span className="font-medium w-28">Read from time</span>
              </label>
              <input
                type="datetime-local"
                disabled={readMode !== "time"}
                value={state.fromTime ?? ""}
                onChange={(e) => onUpdateState({ fromTime: e.target.value })}
                className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs focus:border-[#087B89] focus:outline-none disabled:bg-slate-50 disabled:text-slate-400"
              />
              <span className="text-xs font-semibold text-slate-500">to</span>
              <input
                type="datetime-local"
                disabled={readMode !== "time"}
                value={state.toTime ?? ""}
                onChange={(e) => onUpdateState({ toTime: e.target.value })}
                className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs focus:border-[#087B89] focus:outline-none disabled:bg-slate-50 disabled:text-slate-400"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2.5 text-sm text-slate-700">
              <label className="flex items-center gap-2.5">
                <input
                  type="radio"
                  name={`read-mode-${sectionName}`}
                  checked={readMode === "entry"}
                  onChange={() => onUpdateState({ readMode: "entry" })}
                  className="h-4 w-4 text-[#087B89] focus:ring-[#087B89]"
                />
                <span className="font-medium w-28">Read entry from</span>
              </label>
              <input
                type="number"
                min={1}
                disabled={readMode !== "entry"}
                value={state.fromEntry ?? "1"}
                onChange={(e) => onUpdateState({ fromEntry: e.target.value })}
                className="w-24 rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs tabular-nums focus:border-[#087B89] focus:outline-none disabled:bg-slate-50 disabled:text-slate-400"
              />
              <span className="text-xs font-semibold text-slate-500">to</span>
              <input
                type="number"
                min={1}
                disabled={readMode !== "entry"}
                value={state.toEntry ?? "50"}
                onChange={(e) => onUpdateState({ toEntry: e.target.value })}
                className="w-24 rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs tabular-nums focus:border-[#087B89] focus:outline-none disabled:bg-slate-50 disabled:text-slate-400"
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2 rounded-lg bg-slate-50 p-3 lg:col-span-4 lg:grid-cols-1 lg:gap-2">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-slate-500">Capture period</span>
              <span className="rounded bg-white px-2.5 py-1 font-mono font-semibold text-slate-800 border border-slate-200 tabular-nums">
                {formatCapturePeriod(state.capturePeriodSec)}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-slate-500">Entries in use</span>
              <span className="rounded bg-white px-2.5 py-1 font-mono font-semibold text-slate-800 border border-slate-200 tabular-nums">
                {state.entriesInUse ?? "N/A"}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-slate-500">Profile entries</span>
              <span className="rounded bg-white px-2.5 py-1 font-mono font-semibold text-slate-800 border border-slate-200 tabular-nums">
                {state.profileEntries ?? "N/A"}
              </span>
            </div>
          </div>
        </div>

        <p className="text-xs font-medium text-slate-600">{state.status}</p>
      </div>

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <div className="max-h-[480px] overflow-auto">
          <table className="w-full border-collapse text-left text-sm">
            <thead className="sticky top-0 bg-slate-50">
              <tr className="border-b border-slate-200 text-xs font-semibold text-slate-600">
                <th className="px-3 py-3 whitespace-nowrap border-r border-slate-200">NO.</th>
                {headers.map((header, idx) => (
                  <th
                    key={`${header}-${idx}`}
                    className="px-4 py-3 whitespace-nowrap border-r border-slate-100 last:border-r-0"
                  >
                    {header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {state.rows.length === 0 ? (
                <tr>
                  <td
                    colSpan={Math.max(2, headers.length + 1)}
                    className="px-4 py-10 text-center text-sm text-slate-500"
                  >
                    No profile rows loaded. Connect to a meter and click &quot;Read Profile Buffer&quot;.
                  </td>
                </tr>
              ) : (
                state.rows.map((row, rIdx) => (
                  <tr key={rIdx} className="hover:bg-slate-50">
                    <td className="px-3 py-2 font-mono text-xs text-slate-500 tabular-nums whitespace-nowrap border-r border-slate-100">
                      {rIdx + 1}
                    </td>
                    {row.map((cell, cIdx) => (
                      <td
                        key={cIdx}
                        className="px-4 py-2 font-mono text-xs text-slate-700 tabular-nums whitespace-nowrap border-r border-slate-100 last:border-r-0"
                      >
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
