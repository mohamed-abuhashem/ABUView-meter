import React from "react";
import { Cable, RefreshCw, Usb, X } from "lucide-react";
import type { LocalSerialPortInfo } from "../dlms/transport";

interface ComPortModalProps {
  open: boolean;
  ports: LocalSerialPortInfo[];
  selectedPort: string;
  loading: boolean;
  webSerialAvailable: boolean;
  onSelectPort: (portDevice: string) => void;
  onRefresh: () => void;
  onConfirmLocalPort: () => void;
  onUseWebSerial: () => void;
  onCancel: () => void;
}

export const ComPortModal: React.FC<ComPortModalProps> = ({
  open,
  ports,
  selectedPort,
  loading,
  webSerialAvailable,
  onSelectPort,
  onRefresh,
  onConfirmLocalPort,
  onUseWebSerial,
  onCancel,
}) => {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="com-port-modal-title"
    >
      <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#E5F2F3] text-[#087B89]">
              <Usb className="h-4 w-4" />
            </div>
            <div>
              <h2 id="com-port-modal-title" className="text-sm font-bold text-slate-900">
                Select Optical Sonda COM Port
              </h2>
              <p className="text-xs text-slate-500">
                Choose your Iskra Sonda 5 / USB optical probe port (in-place 300 → 9600 baud switching).
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-600">
              Detected Serial Ports ({ports.length})
            </span>
            <button
              type="button"
              disabled={loading}
              onClick={onRefresh}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              Refresh
            </button>
          </div>

          {ports.length === 0 ? (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-800">
              {loading
                ? "Scanning local COM ports..."
                : "No local COM ports were detected. Plug in your Optical Sonda USB probe and click Refresh, or use Browser Web Serial."}
            </div>
          ) : (
            <div className="max-h-56 overflow-y-auto divide-y divide-slate-100 rounded-lg border border-slate-200">
              {ports.map((p) => {
                const active = selectedPort === p.device;
                return (
                  <button
                    key={p.device}
                    type="button"
                    onClick={() => onSelectPort(p.device)}
                    className={`w-full px-3.5 py-2.5 text-left transition flex items-start justify-between gap-3 ${
                      active ? "bg-[#E5F2F3]/70" : "hover:bg-slate-50"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs font-bold text-[#087B89]">
                          {p.device}
                        </span>
                        <span className="truncate text-xs font-semibold text-slate-800">
                          {p.description || p.device}
                        </span>
                      </div>
                      {(p.manufacturer || p.hwid) && (
                        <div className="mt-0.5 truncate font-mono text-[11px] text-slate-500">
                          {[p.manufacturer, p.hwid].filter(Boolean).join(" · ")}
                        </div>
                      )}
                    </div>
                    <input
                      type="radio"
                      name="com_port_choice"
                      checked={active}
                      readOnly
                      className="mt-1 accent-[#087B89]"
                    />
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 px-5 py-3.5 bg-slate-50 rounded-b-xl">
          <div>
            {webSerialAvailable && (
              <button
                type="button"
                onClick={onUseWebSerial}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
              >
                <Cable className="h-3.5 w-3.5" />
                Use Browser Web Serial
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!selectedPort || ports.length === 0 || loading}
              onClick={onConfirmLocalPort}
              className="rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              Connect
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
