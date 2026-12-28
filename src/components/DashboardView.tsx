import React from "react";
import { ArrowRight, Download, RefreshCw, Trash2 } from "lucide-react";
import type {
  BatchReadValue,
  CommEvent,
  ConnectionConfig,
  MeterProfile,
} from "../dlms/constants";

export type WorkspacePage =
  | "Dashboard"
  | "Connection"
  | "Meter Information"
  | "Billing"
  | "Billing & Balance"
  | "Measurements"
  | "Load Profile"
  | "Events & Logs"
  | "Object Browser"
  | "OBIS Labels";

interface DashboardViewProps {
  connected: boolean;
  connectionStatusText: string;
  config: ConnectionConfig;
  endpointLabel: string;
  activeProfile: MeterProfile;
  lastConnectionTime: string;
  lastReadingTime: string;
  objectsCount: number;
  labelsCount: number;
  meterInfoValues: Record<string, BatchReadValue>;
  billingValues: Record<string, BatchReadValue>;
  measurementValues: Record<string, BatchReadValue>;
  events: CommEvent[];
  onNavigate: (page: WorkspacePage) => void;
  onExportCsv: () => void;
  onClearEvents: () => void;
}

function realOrNa(store: Record<string, BatchReadValue>, obis: string): string {
  const entry = store[obis];
  if (!entry || entry.status !== "OK") return "N/A";
  const val = entry.formatted?.trim();
  if (!val || val === "None" || val === "-" || val === "Error") return "N/A";
  return val;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  connected,
  connectionStatusText,
  config,
  endpointLabel,
  activeProfile,
  lastConnectionTime,
  lastReadingTime,
  objectsCount,
  labelsCount,
  meterInfoValues,
  billingValues,
  measurementValues,
  events,
  onNavigate,
  onExportCsv,
  onClearEvents,
}) => {
  const serialVal = realOrNa(meterInfoValues, "0.0.96.1.0.255");
  const balanceVal = realOrNa(billingValues, "1.0.140.129.0.255");

  const v1 = realOrNa(measurementValues, "1.0.32.7.0.255");
  const v2 = realOrNa(measurementValues, "1.0.52.7.0.255");
  const v3 = realOrNa(measurementValues, "1.0.72.7.0.255");
  const voltSummary = v1 === "N/A" && v2 === "N/A" && v3 === "N/A" ? "N/A" : `${v1} / ${v2} / ${v3}`;

  const i1 = realOrNa(measurementValues, "1.0.31.7.0.255");
  const i2 = realOrNa(measurementValues, "1.0.51.7.0.255");
  const i3 = realOrNa(measurementValues, "1.0.71.7.0.255");
  const currSummary = i1 === "N/A" && i2 === "N/A" && i3 === "N/A" ? "N/A" : `${i1} / ${i2} / ${i3}`;

  const powerVal = realOrNa(measurementValues, "1.0.1.7.0.255");
  const pfVal = realOrNa(measurementValues, "1.0.13.7.0.255");

  const cards = [
    {
      label: "Connection Status",
      value: connectionStatusText,
      sub: `${config.conn_mode} · ${endpointLabel}`,
      valueColor: connected ? "text-emerald-700" : "text-rose-700",
    },
    {
      label: "Meter Serial Number",
      value: serialVal,
      sub: `Profile: ${activeProfile.manufacturer}`,
      valueColor: "text-slate-900",
    },
    {
      label: "Remaining Balance",
      value: balanceVal,
      sub: "OBIS 1.0.140.129.0.255",
      valueColor: "text-slate-900",
    },
    {
      label: "Last Successful Reading",
      value: lastReadingTime,
      sub: `Connected at: ${lastConnectionTime}`,
      valueColor: "text-slate-900",
    },
    {
      label: "Voltage L1 / L2 / L3",
      value: voltSummary,
      sub: "1.0.32.7 / 52.7 / 72.7",
      valueColor: "text-slate-900",
    },
    {
      label: "Current L1 / L2 / L3",
      value: currSummary,
      sub: "1.0.31.7 / 51.7 / 71.7",
      valueColor: "text-slate-900",
    },
    {
      label: "Active Power (+P)",
      value: powerVal,
      sub: "OBIS 1.0.1.7.0.255",
      valueColor: "text-slate-900",
    },
    {
      label: "Power Factor Total",
      value: pfVal,
      sub: "OBIS 1.0.13.7.0.255",
      valueColor: "text-slate-900",
    },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">Dashboard</h1>
        <p className="mt-1 text-sm text-slate-500">
          Live overview of meter communication, readings, and recent diagnostics (N/A = not yet read).
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {cards.map((card) => (
          <div
            key={card.label}
            className="rounded-xl border border-slate-200 bg-white p-5 flex flex-col justify-between"
          >
            <div className="text-xs font-semibold text-slate-500">{card.label}</div>
            <div
              className={`mt-2 font-mono text-lg font-bold tracking-tight tabular-nums break-words ${card.valueColor}`}
            >
              {card.value}
            </div>
            <div className="mt-2 text-xs text-slate-500 truncate">{card.sub}</div>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white p-5 flex flex-col justify-between space-y-5">
          <div>
            <h2 className="text-base font-bold text-slate-900">Session & Quick Actions</h2>
            <dl className="mt-4 space-y-2.5 text-xs">
              <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-2">
                <dt className="text-slate-500">Interface</dt>
                <dd className="font-medium text-slate-800">{config.conn_mode}</dd>
              </div>
              <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-2">
                <dt className="text-slate-500">Endpoint</dt>
                <dd className="font-mono font-medium text-slate-800 truncate max-w-[190px]">
                  {endpointLabel}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-2">
                <dt className="text-slate-500">Meter Profile</dt>
                <dd className="font-medium text-slate-800">
                  {activeProfile.key} · {activeProfile.manufacturer}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-2">
                <dt className="text-slate-500">Last Connection</dt>
                <dd className="font-mono text-slate-700 tabular-nums">{lastConnectionTime}</dd>
              </div>
              <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-2">
                <dt className="text-slate-500">Saved Meter Objects</dt>
                <dd className="font-mono font-semibold text-slate-800 tabular-nums">
                  {objectsCount}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-slate-500">OBIS Labels</dt>
                <dd className="font-mono font-semibold text-slate-800 tabular-nums">
                  {labelsCount}
                </dd>
              </div>
            </dl>
          </div>

          <div className="space-y-2.5 pt-2 border-t border-slate-100">
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => onNavigate("Connection")}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#087B89] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#066B76] whitespace-nowrap"
              >
                Open Connection
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={onExportCsv}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5" />
                Export CSV
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  "Meter Information",
                  "Billing",
                  "Billing & Balance",
                  "Measurements",
                  "Load Profile",
                  "Events & Logs",
                  "Object Browser",
                ] as WorkspacePage[]
              ).map((page) => (
                <button
                  key={page}
                  type="button"
                  onClick={() => onNavigate(page)}
                  className="rounded-lg bg-[#E5F2F3] px-2.5 py-1.5 text-xs font-semibold text-[#087B89] hover:bg-[#D5ECEE] whitespace-nowrap"
                >
                  {page}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="lg:col-span-2 rounded-xl border border-slate-200 bg-white p-5 flex flex-col">
          <div className="flex items-center justify-between gap-3 mb-3">
            <h2 className="text-base font-bold text-slate-900">
              Recent Communication Events & Errors
            </h2>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClearEvents}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Clear
              </button>
              <button
                type="button"
                onClick={() => onNavigate("Connection")}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#E5F2F3] px-2.5 py-1.5 text-xs font-semibold text-[#087B89] hover:bg-[#D5ECEE]"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Full Trace
              </button>
            </div>
          </div>

          <div className="flex-1 min-h-[240px] max-h-[320px] overflow-auto rounded-lg border border-slate-800 bg-slate-900 p-4 font-mono text-xs leading-relaxed select-text">
            {events.length === 0 ? (
              <div className="text-slate-400">No communication events recorded yet.</div>
            ) : (
              events.slice(-20).map((ev) => {
                const color =
                  ev.level === "ERROR"
                    ? "text-rose-400"
                    : ev.level === "WARNING"
                    ? "text-amber-300"
                    : "text-slate-200";
                return (
                  <div key={ev.id} className={`${color} break-all`}>
                    <span className="text-slate-500">[{ev.timestamp}]</span>{" "}
                    <span className="text-teal-400">[{ev.stage}]</span> {ev.message}
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
