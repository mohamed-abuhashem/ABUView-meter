import React, { useEffect, useState } from "react";
import {
  Activity,
  Copy,
  Eye,
  EyeOff,
  FolderOpen,
  Plug,
  PlugZap,
  RefreshCw,
  Save,
  Terminal,
  Trash2,
} from "lucide-react";
import {
  OPTICAL_MODES,
  type CommInterfaceType,
  type ConfigAuthLevel,
  type ConnectionConfig,
  type DlmsStandard,
  type OpticalConnectionMode,
  type ProfileKey,
} from "../dlms/constants";
import {
  BUILTIN_COMM_PROFILES,
  MUMS_INITIAL_COMM_PROFILE,
  resolveEffectiveAuthLevel,
  resolveEffectiveUseLogicalName,
  type MeterCommProfile,
} from "../dlms/commProfile";
import { isWebSerialSupported, type LocalSerialPortInfo } from "../dlms/transport";

interface ConnectionViewProps {
  config: ConnectionConfig;
  llsPassword: string;
  savedProfiles: MeterCommProfile[];
  connected: boolean;
  busy: boolean;
  localBridgeSupported?: boolean;
  localPorts?: LocalSerialPortInfo[];
  scanningPorts?: boolean;
  outputText: string;
  outputTone: "muted" | "success" | "warning" | "error";
  onUpdateConfig: (partial: Partial<ConnectionConfig>) => void;
  onUpdatePassword: (pw: string) => void;
  onLoadCommProfile: (profileId: string) => void;
  onLoadMumsPreset: () => void;
  onSaveCommProfile: (profileName: string) => void;
  onDeleteCommProfile: (profileId: string) => void;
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

export const ConnectionView: React.FC<ConnectionViewProps> = ({
  config,
  llsPassword,
  savedProfiles,
  connected,
  busy,
  localBridgeSupported = false,
  localPorts = [],
  scanningPorts = false,
  outputText,
  outputTone,
  onUpdateConfig,
  onUpdatePassword,
  onLoadCommProfile,
  onLoadMumsPreset,
  onSaveCommProfile,
  onDeleteCommProfile,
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
  const allProfiles = [...BUILTIN_COMM_PROFILES, ...savedProfiles];

  const [selectedProfileId, setSelectedProfileId] = useState<string>(
    config.active_comm_profile_id || MUMS_INITIAL_COMM_PROFILE.id
  );
  const [profileNameInput, setProfileNameInput] = useState<string>("");
  const [showPassword, setShowPassword] = useState(false);

  useEffect(() => {
    if (config.active_comm_profile_id) {
      setSelectedProfileId(config.active_comm_profile_id);
      const found = allProfiles.find((p) => p.id === config.active_comm_profile_id);
      if (found && !found.isPreset) {
        setProfileNameInput(found.name);
      }
    }
  }, [config.active_comm_profile_id]);

  const effectiveAuth = resolveEffectiveAuthLevel(config);
  const useLogicalName = resolveEffectiveUseLogicalName(config);
  const effectiveInterface: CommInterfaceType = config.interface_type ?? "WRAPPER";
  const effectiveStandard: DlmsStandard = config.standard ?? "DLMS";
  const selectedProfileObj = allProfiles.find((p) => p.id === selectedProfileId);
  const canDeleteSelected = Boolean(selectedProfileObj && !selectedProfileObj.isPreset);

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

  const handleSaveClick = () => {
    const trimmed = profileNameInput.trim();
    if (!trimmed) return;
    onSaveCommProfile(trimmed);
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
          Connect via TCP/IP (DLMS Wrapper or HDLC) or Optical Sonda (IEC 62056-21 Mode E + HDLC).
        </p>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-6">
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
                    className={`rounded-md px-3.5 py-1.5 text-xs font-semibold transition whitespace-nowrap shrink-0 ${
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

          <div className="flex items-center gap-2.5">
            <label className="text-xs font-semibold text-slate-600 whitespace-nowrap">
              Meter Profile:
            </label>
            <select
              disabled={connected}
              value={config.selected_profile_key}
              onChange={(e) =>
                onUpdateConfig({ selected_profile_key: e.target.value as ProfileKey })
              }
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 focus:border-[#087B89] focus:outline-none disabled:opacity-60"
            >
              <option value="AUTO">AUTO (Detect IEC Banner)</option>
              <option value="QUILL">QUILL (/HLY / /QUL)</option>
              <option value="EDMI">EDMI (Template)</option>
              <option value="ISKRA">ISKRA (Template)</option>
              <option value="GENERIC">GENERIC DLMS</option>
            </select>
          </div>
        </div>

        {isSerial && !localBridgeSupported && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900 space-y-1">
            <div className="font-semibold">
              Optical Sonda — Phase-1 Configuration Mode
            </div>
            <div>
              {webSerialAvailable
                ? "Local COM Bridge is unavailable on this server host, so direct COM port bridging awaits Phase-2 Local Agent integration. Browser Web Serial API is available in this browser if your USB optical probe supports Web Serial."
                : "Local COM Bridge and Browser Web Serial API are unavailable in this environment. Optical Sonda settings and COM port selection are preserved here; physical USB/Sonda integration will be enabled via the Phase-2 Local Agent or Chrome/Edge Web Serial."}
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 gap-8 lg:grid-cols-2">
          {/* Transport-specific column */}
          <div className="space-y-4">
            <h2 className="text-sm font-bold text-slate-800">
              {isSerial ? "Optical Sonda Serial & IEC Mode E" : "TCP/IP Endpoint"}
            </h2>

            {isSerial ? (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-600">
                    COM Port / Optical Probe Port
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
                        Refresh Ports
                      </button>
                    )}
                  </div>
                  <p className="mt-1 text-[11px] text-slate-500">
                    {localBridgeSupported
                      ? `${localPorts.length} local COM port(s) detected. You can also choose a port when pressing Connect.`
                      : "COM port preference is saved for Phase-2 Local Agent / Windows COM Bridge."}
                  </p>
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-600">
                    Optical Communication Mode
                  </label>
                  <select
                    disabled={connected}
                    value={config.optical_mode || "Automatic"}
                    onChange={(e) => {
                      const mode = e.target.value as OpticalConnectionMode;
                      onUpdateConfig({
                        optical_mode: mode,
                        use_iec_handshake: mode !== "Direct DLMS/HDLC (9600)",
                      });
                    }}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium focus:border-[#087B89] focus:outline-none disabled:bg-slate-50"
                  >
                    {OPTICAL_MODES.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                  <p className="mt-1 text-[11px] text-slate-500">
                    {config.last_successful_com_port
                      ? `Last verified port: ${config.last_successful_com_port}. `
                      : ""}
                    {config.last_successful_optical_mode
                      ? `Learned mode: ${config.last_successful_optical_mode}.`
                      : "Automatic tries IEC Mode E (300 -> 9600) with fallback to Direct HDLC (9600)."}
                  </p>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-600">
                    IEC Start Baud Rate
                  </label>
                  <select
                    disabled={connected}
                    value={String(config.start_baud)}
                    onChange={(e) => onUpdateConfig({ start_baud: Number(e.target.value) })}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm focus:border-[#087B89] focus:outline-none disabled:bg-slate-50"
                  >
                    {[300, 600, 1200, 2400, 4800, 9600, 19200].map((b) => (
                      <option key={b} value={String(b)}>
                        {b}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-600">
                    Direct HDLC Baud Rate
                  </label>
                  <select
                    disabled={connected}
                    value={String(config.direct_baud || 9600)}
                    onChange={(e) => onUpdateConfig({ direct_baud: Number(e.target.value) })}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm focus:border-[#087B89] focus:outline-none disabled:bg-slate-50"
                  >
                    {[9600, 19200, 4800, 2400, 1200, 300].map((b) => (
                      <option key={b} value={String(b)}>
                        {b}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-600">
                    COM Delay (ms)
                  </label>
                  <input
                    type="number"
                    min={0}
                    disabled={connected}
                    value={config.com_delay_ms}
                    onChange={(e) =>
                      onUpdateConfig({ com_delay_ms: Number(e.target.value) || 0 })
                    }
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm tabular-nums focus:border-[#087B89] focus:outline-none disabled:bg-slate-50"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-600">
                    Byte Overtime (ms)
                  </label>
                  <input
                    type="number"
                    min={200}
                    disabled={connected}
                    value={config.overtime_ms}
                    onChange={(e) =>
                      onUpdateConfig({ overtime_ms: Number(e.target.value) || 2000 })
                    }
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm tabular-nums focus:border-[#087B89] focus:outline-none disabled:bg-slate-50"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-600">
                    Post-ACK Settle (ms)
                  </label>
                  <input
                    type="number"
                    min={50}
                    disabled={connected}
                    value={config.post_ack_delay_ms}
                    onChange={(e) =>
                      onUpdateConfig({ post_ack_delay_ms: Number(e.target.value) || 250 })
                    }
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm tabular-nums focus:border-[#087B89] focus:outline-none disabled:bg-slate-50"
                  />
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-semibold text-slate-600">
                    Meter IP Address / Host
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
                  <label className="block text-xs font-semibold text-slate-600">TCP Port</label>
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

                <div>
                  <label className="block text-xs font-semibold text-slate-600">Timeout (sec)</label>
                  <input
                    type="number"
                    min={1}
                    max={60}
                    disabled={connected}
                    value={config.timeout}
                    onChange={(e) => onUpdateConfig({ timeout: Number(e.target.value) || 20 })}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm tabular-nums focus:border-[#087B89] focus:outline-none disabled:bg-slate-50"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-600">Connect Retries</label>
                  <input
                    type="number"
                    min={0}
                    max={10}
                    disabled={connected}
                    value={config.retries}
                    onChange={(e) => onUpdateConfig({ retries: Number(e.target.value) || 0 })}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm tabular-nums focus:border-[#087B89] focus:outline-none disabled:bg-slate-50"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Dedicated Meter Communication Configuration Section */}
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-slate-800">
                Meter Communication Configuration
              </h2>
              <button
                type="button"
                disabled={connected}
                onClick={() => {
                  setSelectedProfileId(MUMS_INITIAL_COMM_PROFILE.id);
                  onLoadMumsPreset();
                }}
                className="rounded-md border border-[#087B89] bg-[#E5F2F3] px-2.5 py-1 text-xs font-semibold text-[#087B89] hover:bg-[#D5ECEE] disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                Load MUMS Initial Preset
              </button>
            </div>

            {/* Saved Profile Load / Save Controls */}
            <div className="grid grid-cols-1 gap-2.5 border-b border-slate-100 pb-3 sm:grid-cols-12">
              <div className="sm:col-span-5">
                <label className="block text-[11px] font-semibold text-slate-500">
                  Load Saved Profile
                </label>
                <div className="mt-1 flex gap-1.5">
                  <select
                    disabled={connected}
                    value={selectedProfileId}
                    onChange={(e) => {
                      const id = e.target.value;
                      setSelectedProfileId(id);
                      const found = allProfiles.find((p) => p.id === id);
                      if (found && !found.isPreset) {
                        setProfileNameInput(found.name);
                      }
                      onLoadCommProfile(id);
                    }}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 focus:border-[#087B89] focus:outline-none disabled:bg-slate-50"
                  >
                    {allProfiles.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.isPreset ? `[Preset] ${p.name}` : p.name}
                      </option>
                    ))}
                  </select>
                  {canDeleteSelected && (
                    <button
                      type="button"
                      disabled={connected}
                      title="Delete selected custom profile"
                      onClick={() => onDeleteCommProfile(selectedProfileId)}
                      className="inline-flex items-center justify-center rounded-lg border border-slate-300 px-2 py-1.5 text-rose-600 hover:bg-rose-50 disabled:opacity-50 shrink-0"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>

              <div className="sm:col-span-7">
                <label className="block text-[11px] font-semibold text-slate-500">
                  Save Configuration Profile
                </label>
                <div className="mt-1 flex gap-1.5">
                  <input
                    type="text"
                    disabled={connected}
                    value={profileNameInput}
                    onChange={(e) => setProfileNameInput(e.target.value)}
                    placeholder="e.g. QUILL DTSY541 TCP"
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs focus:border-[#087B89] focus:outline-none disabled:bg-slate-50"
                  />
                  <button
                    type="button"
                    disabled={connected || !profileNameInput.trim()}
                    onClick={handleSaveClick}
                    className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-900 disabled:opacity-40 whitespace-nowrap shrink-0"
                  >
                    <Save className="h-3.5 w-3.5" />
                    Save Profile
                  </button>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-semibold text-slate-600">
                  Interface Type
                </label>
                <select
                  disabled={connected}
                  value={effectiveInterface}
                  onChange={(e) =>
                    onUpdateConfig({ interface_type: e.target.value as CommInterfaceType })
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium focus:border-[#087B89] focus:outline-none disabled:bg-slate-50"
                >
                  <option value="WRAPPER">WRAPPER</option>
                  <option value="HDLC">HDLC</option>
                </select>
                {isSerial && (
                  <p className="mt-1 text-[11px] text-slate-500">
                    Optical Sonda always uses serial HDLC framing.
                  </p>
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600">Standard</label>
                <select
                  disabled={connected}
                  value={effectiveStandard}
                  onChange={(e) =>
                    onUpdateConfig({ standard: e.target.value as DlmsStandard })
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium focus:border-[#087B89] focus:outline-none disabled:bg-slate-50"
                >
                  <option value="DLMS">DLMS</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600">
                  Client Address
                </label>
                <input
                  type="number"
                  min={0}
                  max={65535}
                  disabled={connected}
                  value={config.client_address}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    onUpdateConfig({
                      client_address: Number.isFinite(val) ? Math.max(0, Math.trunc(val)) : 16,
                    });
                  }}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm tabular-nums focus:border-[#087B89] focus:outline-none disabled:bg-slate-50"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600">
                  Server Address (Physical)
                </label>
                <input
                  type="number"
                  min={0}
                  max={16383}
                  disabled={connected}
                  value={config.server_physical_address}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    onUpdateConfig({
                      server_physical_address: Number.isFinite(val)
                        ? Math.max(0, Math.trunc(val))
                        : 0,
                    });
                  }}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm tabular-nums focus:border-[#087B89] focus:outline-none disabled:bg-slate-50"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600">
                  Logical Server Address
                </label>
                <input
                  type="number"
                  min={0}
                  max={65535}
                  disabled={connected}
                  value={config.server_address}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    onUpdateConfig({
                      server_address: Number.isFinite(val) ? Math.max(0, Math.trunc(val)) : 1,
                    });
                  }}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm tabular-nums focus:border-[#087B89] focus:outline-none disabled:bg-slate-50"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600">Authentication</label>
                <select
                  disabled={connected}
                  value={effectiveAuth}
                  onChange={(e) => {
                    const level = e.target.value as ConfigAuthLevel;
                    onUpdateConfig({
                      auth_level: level,
                      auth_mode: level === "LOW" ? "LLS" : "NONE",
                    });
                  }}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-[#087B89] focus:outline-none disabled:bg-slate-50"
                >
                  <option value="NONE">NONE</option>
                  <option value="LOW">LOW (LLS)</option>
                  <option value="HIGH">HIGH (HLS)</option>
                </select>
              </div>

              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-600">
                  Password (memory only)
                </label>
                <div className="relative mt-1">
                  <input
                    type={showPassword ? "text" : "password"}
                    autoComplete="off"
                    disabled={connected || effectiveAuth === "NONE"}
                    value={llsPassword}
                    onChange={(e) => onUpdatePassword(e.target.value)}
                    placeholder="ASCII or hex:..."
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 pr-10 font-mono text-sm focus:border-[#087B89] focus:outline-none disabled:bg-slate-50"
                  />
                  <button
                    type="button"
                    tabIndex={-1}
                    disabled={effectiveAuth === "NONE"}
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    className="absolute inset-y-0 right-0 flex items-center px-3 text-slate-400 hover:text-slate-600 disabled:opacity-40"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                {effectiveAuth === "LOW" && !llsPassword.trim() && (
                  <p className="mt-1 text-[11px] text-amber-700">
                    Password is empty — connecting will transmit a LOW/LLS AARQ with an empty
                    calling-authentication-value (0xAC).
                  </p>
                )}
              </div>

              <div className="sm:col-span-2 pt-1">
                <label className="inline-flex cursor-pointer items-center gap-2.5 select-none">
                  <input
                    type="checkbox"
                    disabled={connected}
                    checked={useLogicalName}
                    onChange={(e) =>
                      onUpdateConfig({ use_logical_name: e.target.checked })
                    }
                    className="h-4 w-4 rounded border-slate-300 text-[#087B89] focus:ring-[#087B89] disabled:opacity-60"
                  />
                  <span className="text-xs font-semibold text-slate-700">
                    Use Logical Name Instead of Short Name
                  </span>
                </label>
                <p className="mt-1 text-[11px] text-slate-500">
                  {useLogicalName
                    ? "Enabled: Uses Logical Name (LN) Application Context (2.16.756.5.8.1.1)."
                    : "Unchecked: Uses Short Name (SN) Application Context (2.16.756.5.8.1.2) and SN Read requests."}
                </p>
              </div>
            </div>

            {effectiveAuth === "HIGH" && (
              <div
                role="alert"
                className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-900"
              >
                <span className="font-semibold">HIGH (HLS) Not Supported:</span> Challenge-response
                HLS security keys are not configured on this client. Connecting will fail
                validation at the Authentication stage rather than downgrading to LOW or NONE.
              </div>
            )}

            {effectiveAuth === "LOW" && Number(config.client_address) === 16 && (
              <div
                role="alert"
                className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900"
              >
                <span className="font-semibold">Public Client SAP Warning:</span> Client Address{" "}
                <span className="font-mono font-semibold">16</span> (0x10) is commonly the Public
                Client SAP and may not support LOW/LLS. Enter the custom Client Address configured
                for LOW/LLS on your meter above if the association is rejected.
              </div>
            )}
          </div>
        </div>

        {/* Action Bar */}
        <div className="flex flex-wrap items-center gap-2.5 pt-2 border-t border-slate-100">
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
