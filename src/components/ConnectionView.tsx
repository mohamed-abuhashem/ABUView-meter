import React, { useState } from "react";
import {
  Activity,
  Copy,
  Eye,
  EyeOff,
  FolderOpen,
  Plug,
  PlugZap,
  RefreshCw,
  Terminal,
} from "lucide-react";
import type {
  ConfigAuthLevel,
  ConnectionConfig,
  HlsSecurityKeys,
} from "../dlms/constants";
import {
  resolveEffectiveAuthLevel,
} from "../dlms/commProfile";
import { isWebSerialSupported, type LocalSerialPortInfo } from "../dlms/transport";

interface ConnectionViewProps {
  config: ConnectionConfig;
  llsPassword: string;
  hlsKeys: HlsSecurityKeys;
  connected: boolean;
  busy: boolean;
  localBridgeSupported?: boolean;
  localPorts?: LocalSerialPortInfo[];
  scanningPorts?: boolean;
  outputText: string;
  outputTone: "muted" | "success" | "warning" | "error";
  onUpdateConfig: (partial: Partial<ConnectionConfig>) => void;
  onUpdatePassword: (pw: string) => void;
  onUpdateHlsKeys: (keys: HlsSecurityKeys) => void;
  onLoadMumsPreset: () => void;
  onRefreshPorts?: () => void;
  onTestTcpPing: () => void;
  onTestComBridge: () => void;
  onTestOpticalTxRx: () => void;
  onConnect: () => void;
  onDisconnect: () => void;
  onRefreshCatalog: () => void;
  onLoadLocalCatalog: () => void;
  onShowCommTrace: () => void;
}

const AUTH_OPTIONS: Array<{
  value: ConfigAuthLevel;
  label: string;
  description: string;
}> = [
  { value: "NONE", label: "NLS", description: "No Authentication" },
  { value: "LOW", label: "LLS", description: "Low Level Security" },
  { value: "HIGH", label: "HLS", description: "High Level Security" },
];

const START_BAUD_OPTIONS = [300, 600, 1200, 2400, 4800, 9600, 19200];
const BAUD_RATE_OPTIONS = [300, 600, 1200, 2400, 4800, 9600, 19200];

const HLS_KEY_FIELDS: Array<{
  key: keyof HlsSecurityKeys;
  label: string;
  placeholder: string;
}> = [
  { key: "gak", label: "GAK", placeholder: "Global Authentication Key (hex)" },
  { key: "guek", label: "GUEK", placeholder: "Global Unicast Encryption Key (hex)" },
  { key: "kek", label: "KEK", placeholder: "Key Encryption Key (hex)" },
];

export const ConnectionView: React.FC<ConnectionViewProps> = ({
  config,
  llsPassword,
  hlsKeys,
  connected,
  busy,
  localBridgeSupported = false,
  localPorts = [],
  scanningPorts = false,
  outputText,
  outputTone,
  onUpdateConfig,
  onUpdatePassword,
  onUpdateHlsKeys,
  onLoadMumsPreset,
  onRefreshPorts,
  onTestTcpPing,
  onTestComBridge,
  onTestOpticalTxRx,
  onConnect,
  onDisconnect,
  onRefreshCatalog,
  onLoadLocalCatalog,
  onShowCommTrace,
}) => {
  const webSerialAvailable = isWebSerialSupported();
  const isSerial = config.conn_mode === "Optical Sonda";

  const [showPassword, setShowPassword] = useState(false);
  const [showHlsKeys, setShowHlsKeys] = useState<Record<keyof HlsSecurityKeys, boolean>>({
    gak: false,
    guek: false,
    kek: false,
  });

  const effectiveAuth = resolveEffectiveAuthLevel(config);

  const toneClass =
    outputTone === "success"
      ? "text-emerald-400"
      : outputTone === "error"
      ? "text-rose-400"
      : outputTone === "warning"
      ? "text-amber-300"
      : "text-slate-200";

  const copyOutput = async () => {
    try {
      await navigator.clipboard.writeText(outputText);
    } catch {
      // ignore clipboard errors
    }
  };

  const comPortPresets = Array.from(
    new Set([
      ...localPorts.map((p) => p.device),
      ...(webSerialAvailable ? ["Web Serial"] : []),
      ...(config.com_port ? [config.com_port] : []),
      "COM1",
      "COM3",
      "COM4",
      "COM5",
      "COM6",
      "COM7",
      "COM8",
    ])
  );

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">Connection</h1>
        <p className="mt-1 text-sm text-slate-500">
          Select a communication interface and authentication type to connect to a meter.
        </p>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-6">
        {/* Communication Interface & MUMS Preset */}
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-4">
          <div className="flex flex-wrap items-center gap-4">
            <span className="text-sm font-semibold text-slate-700">Communication Interface:</span>
            <div className="inline-flex rounded-lg bg-slate-100 p-1">
              {(["TCP/IP", "Optical Sonda"] as const).map((mode) => {
                const active = config.conn_mode === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    disabled={connected}
                    onClick={() => onUpdateConfig({ conn_mode: mode })}
                    className={`rounded-md px-4 py-1.5 text-xs font-semibold transition whitespace-nowrap shrink-0 ${
                      active
                        ? "bg-white text-[#087B89] shadow-sm"
                        : "text-slate-600 hover:text-slate-900"
                    } disabled:opacity-60`}
                  >
                    {mode}
                  </button>
                );
              })}
            </div>
          </div>

          <button
            type="button"
            disabled={connected}
            onClick={onLoadMumsPreset}
            className="rounded-md border border-[#087B89] bg-[#E5F2F3] px-3 py-1.5 text-xs font-semibold text-[#087B89] hover:bg-[#D5ECEE] disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            Load MUMS Initial Preset
          </button>
        </div>

        {/* Main 2-column minimal configuration */}
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-2">
          {/* Column 1: Interface-specific settings */}
          <div className="space-y-4">
            <h2 className="text-sm font-bold text-slate-800">
              {isSerial ? "Optical Sonda" : "TCP/IP"}
            </h2>

            {isSerial ? (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-600">
                    COM Port
                  </label>
                  <div className="mt-1 flex gap-2">
                    <select
                      disabled={connected}
                      value={comPortPresets.includes(config.com_port) ? config.com_port : "__custom"}
                      onChange={(e) => {
                        if (e.target.value !== "__custom") {
                          onUpdateConfig({ com_port: e.target.value });
                        }
                      }}
                      className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm focus:border-[#087B89] focus:outline-none disabled:bg-slate-50"
                    >
                      {comPortPresets.map((port) => {
                        const detected = localPorts.find((p) => p.device === port);
                        return (
                          <option key={port} value={port}>
                            {detected
                              ? `${port} — ${detected.description || detected.manufacturer || "Detected"}`
                              : port}
                          </option>
                        );
                      })}
                      {!comPortPresets.includes(config.com_port) && config.com_port && (
                        <option value="__custom">{config.com_port}</option>
                      )}
                    </select>
                    {onRefreshPorts && (
                      <button
                        type="button"
                        disabled={connected || scanningPorts}
                        onClick={onRefreshPorts}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
                      >
                        <RefreshCw className={`h-3.5 w-3.5 ${scanningPorts ? "animate-spin" : ""}`} />
                        Refresh
                      </button>
                    )}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-600">
                    Baud Rate
                  </label>
                  <select
                    disabled={connected}
                    value={String(config.direct_baud || 9600)}
                    onChange={(e) => onUpdateConfig({ direct_baud: Number(e.target.value) })}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm focus:border-[#087B89] focus:outline-none disabled:bg-slate-50"
                  >
                    {BAUD_RATE_OPTIONS.map((b) => (
                      <option key={b} value={String(b)}>
                        {b}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-600">
                    Start Baud Rate
                  </label>
                  <select
                    disabled={connected}
                    value={String(config.start_baud || 300)}
                    onChange={(e) => onUpdateConfig({ start_baud: Number(e.target.value) })}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm focus:border-[#087B89] focus:outline-none disabled:bg-slate-50"
                  >
                    {START_BAUD_OPTIONS.map((b) => (
                      <option key={b} value={String(b)}>
                        {b}
                      </option>
                    ))}
                  </select>
                </div>

                {!localBridgeSupported && (
                  <p className="sm:col-span-2 text-[11px] text-amber-700">
                    {webSerialAvailable
                      ? "Local COM Bridge is unavailable on this host; Connect will use Browser Web Serial."
                      : "Local COM Bridge and Web Serial are unavailable in this environment; port selection is saved for Windows."}
                  </p>
                )}
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-semibold text-slate-600">
                    IP Address
                  </label>
                  <input
                    disabled={connected}
                    value={config.ip}
                    onChange={(e) => onUpdateConfig({ ip: e.target.value })}
                    placeholder="192.168.1.100"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm focus:border-[#087B89] focus:outline-none disabled:bg-slate-50"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-600">
                    Port
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={65535}
                    disabled={connected}
                    value={config.port}
                    onChange={(e) => onUpdateConfig({ port: Number(e.target.value) || 4059 })}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm tabular-nums focus:border-[#087B89] focus:outline-none disabled:bg-slate-50"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Column 2: Shared Connection Type (Authentication) */}
          <div className="space-y-4">
            <h2 className="text-sm font-bold text-slate-800">
              Connection Type (Authentication)
            </h2>

            <div className="grid grid-cols-3 gap-2">
              {AUTH_OPTIONS.map((opt) => {
                const active = effectiveAuth === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    disabled={connected}
                    onClick={() =>
                      onUpdateConfig({
                        auth_level: opt.value,
                        auth_mode: opt.value === "LOW" ? "LLS" : "NONE",
                      })
                    }
                    className={`rounded-lg border px-3 py-2.5 text-left transition disabled:opacity-60 ${
                      active
                        ? "border-[#087B89] bg-[#E5F2F3] text-[#087B89]"
                        : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    <div className="text-sm font-bold leading-tight">{opt.label}</div>
                    <div
                      className={`mt-0.5 text-[11px] leading-tight ${
                        active ? "text-[#066B76]" : "text-slate-500"
                      }`}
                    >
                      {opt.description}
                    </div>
                  </button>
                );
              })}
            </div>

            {effectiveAuth === "NONE" && (
              <p className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-600">
                No password or security keys required.
              </p>
            )}

            {effectiveAuth === "LOW" && (
              <div className="space-y-2.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-600">
                    Password
                  </label>
                  <div className="relative mt-1">
                    <input
                      type={showPassword ? "text" : "password"}
                      autoComplete="off"
                      disabled={connected}
                      value={llsPassword}
                      onChange={(e) => onUpdatePassword(e.target.value)}
                      placeholder="Enter LLS password (ASCII or hex:...)"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 pr-10 font-mono text-sm focus:border-[#087B89] focus:outline-none disabled:bg-slate-50"
                    />
                    <button
                      type="button"
                      tabIndex={-1}
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? "Hide password" : "Show password"}
                      className="absolute inset-y-0 right-0 flex items-center px-3 text-slate-400 hover:text-slate-600"
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                {!llsPassword.trim() && (
                  <p className="text-[11px] text-amber-700">
                    Password is empty — connecting will transmit an empty LLS authentication value.
                  </p>
                )}

                {Number(config.client_address) === 16 && (
                  <div
                    role="alert"
                    className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2 text-[11px] text-amber-900"
                  >
                    Active profile uses public Client Address <span className="font-mono font-semibold">16</span>.
                    Load the MUMS Initial Preset or a custom LLS profile if the meter rejects authentication.
                  </div>
                )}
              </div>
            )}

            {effectiveAuth === "HIGH" && (
              <div className="space-y-3">
                {HLS_KEY_FIELDS.map(({ key, label, placeholder }) => {
                  const visible = showHlsKeys[key];
                  return (
                    <div key={key}>
                      <label className="block text-xs font-semibold text-slate-600">
                        {label}
                      </label>
                      <div className="relative mt-1">
                        <input
                          type={visible ? "text" : "password"}
                          autoComplete="off"
                          disabled={connected}
                          value={hlsKeys[key]}
                          onChange={(e) =>
                            onUpdateHlsKeys({
                              ...hlsKeys,
                              [key]: e.target.value,
                            })
                          }
                          placeholder={placeholder}
                          className="w-full rounded-lg border border-slate-300 px-3 py-2 pr-10 font-mono text-sm focus:border-[#087B89] focus:outline-none disabled:bg-slate-50"
                        />
                        <button
                          type="button"
                          tabIndex={-1}
                          onClick={() =>
                            setShowHlsKeys((prev) => ({
                              ...prev,
                              [key]: !prev[key],
                            }))
                          }
                          aria-label={visible ? `Hide ${label}` : `Show ${label}`}
                          className="absolute inset-y-0 right-0 flex items-center px-3 text-slate-400 hover:text-slate-600"
                        >
                          {visible ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                        </button>
                      </div>
                    </div>
                  );
                })}

                <div
                  role="alert"
                  className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2 text-[11px] text-rose-900"
                >
                  <span className="font-semibold">HLS Engine Note:</span> Keys are kept in memory
                  only. Challenge-response HLS handshake is not yet implemented in the DLMS engine,
                  so Connect will stop at Authentication validation instead of downgrading.
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Action Bar */}
        <div className="flex flex-wrap items-center gap-2.5 border-t border-slate-100 pt-4">
          <button
            type="button"
            disabled={busy || connected}
            onClick={onConnect}
            className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <PlugZap className="h-4 w-4" />
            Connect
          </button>

          {isSerial ? (
            <>
              <button
                type="button"
                disabled={busy || connected}
                onClick={onTestComBridge}
                className="inline-flex items-center gap-2 rounded-lg bg-[#087B89] px-4 py-2 text-sm font-semibold text-white hover:bg-[#066B76] disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Activity className="h-4 w-4" />
                Test COM Bridge
              </button>
              <button
                type="button"
                disabled={busy || connected}
                onClick={onTestOpticalTxRx}
                className="inline-flex items-center gap-2 rounded-lg border border-[#087B89] bg-[#E5F2F3] px-4 py-2 text-sm font-semibold text-[#087B89] hover:bg-[#D5ECEE] disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Activity className="h-4 w-4" />
                Optical TX/RX Test
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={busy || connected}
              onClick={onTestTcpPing}
              className="inline-flex items-center gap-2 rounded-lg bg-[#087B89] px-4 py-2 text-sm font-semibold text-white hover:bg-[#066B76] disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Activity className="h-4 w-4" />
              TEST TCP / PING
            </button>
          )}

          <button
            type="button"
            disabled={busy || !connected}
            onClick={onDisconnect}
            className="inline-flex items-center gap-2 rounded-lg bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-700 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Plug className="h-4 w-4" />
            Disconnect
          </button>

          <button
            type="button"
            disabled={busy || !connected}
            onClick={onRefreshCatalog}
            className="inline-flex items-center gap-2 rounded-lg bg-slate-700 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <RefreshCw className="h-4 w-4" />
            Refresh Object Catalog
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={onLoadLocalCatalog}
            className="inline-flex items-center gap-2 rounded-lg bg-[#E5F2F3] px-4 py-2 text-sm font-semibold text-[#087B89] hover:bg-[#D5ECEE] disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <FolderOpen className="h-4 w-4" />
            Load Local Catalog
          </button>

          <button
            type="button"
            onClick={onShowCommTrace}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            <Terminal className="h-4 w-4" />
            Show Comm Trace
          </button>
        </div>

        {/* Diagnostic Output Console */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-700">
              Connection / Diagnostic Output
            </span>
            <button
              type="button"
              onClick={copyOutput}
              className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold text-slate-600 hover:bg-slate-100"
            >
              <Copy className="h-3.5 w-3.5" />
              Copy
            </button>
          </div>
          <pre
            className={`max-h-60 min-h-[140px] overflow-auto rounded-lg border border-slate-800 bg-slate-900 p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap select-text ${toneClass}`}
          >
            {outputText}
          </pre>
        </div>
      </div>
    </div>
  );
};
