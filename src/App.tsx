import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Cable,
  CalendarRange,
  Database,
  Download,
  FileSpreadsheet,
  FolderSearch,
  Gauge,
  LayoutDashboard,
  ListChecks,
  Menu,
  Receipt,
  X,
  Zap,
} from "lucide-react";
import {
  APP_VERSION,
  DEFAULT_BILLING_ITEMS,
  DEFAULT_CONNECTION_CONFIG,
  DEFAULT_MEASUREMENTS,
  DEFAULT_METER_INFO,
  DEFAULT_OBIS_LABELS,
  METER_PROFILES,
  normalizeAuthMode,
  type BatchConfigItem,
  type BatchReadValue,
  type CommEvent,
  type ConnectionConfig,
  type CosemObjectEntry,
  type HlsSecurityKeys,
  type MeterInventoryRecord,
  type ProfileGenericState,
} from "./dlms/constants";
import {
  describeDlmsValue,
  formatBalanceValue,
  formatMeterValue,
  formatScaledValue,
} from "./dlms/codec";
import {
  BUILTIN_COMM_PROFILES,
  MUMS_INITIAL_COMM_PROFILE,
  MUMS_INITIAL_DEFAULT_PASSWORD,
  applyProfileToConnectionConfig,
  classifyDlmsFailureStage,
  extractProfileFromConnectionConfig,
  formatStagedErrorMessage,
  normalizeConfigAuthLevel,
  sanitizeStoredProfileList,
  validateConnectionProfile,
  type MeterCommProfile,
} from "./dlms/commProfile";
import {
  COMM_EVENTS,
  DlmsSessionClient,
  fetchLocalSerialPorts,
  isWebSerialSupported,
  runLocalBridgeSelfTest,
  type LocalSerialPortInfo,
} from "./dlms/transport";
import { DlmsConnectionError } from "./dlms/errors";
import { DashboardView, type WorkspacePage } from "./components/DashboardView";
import { ConnectionView } from "./components/ConnectionView";
import { ComPortModal } from "./components/ComPortModal";
import { BatchTableView } from "./components/BatchTableView";
import { ProfileGenericView } from "./components/ProfileGenericView";
import { ObjectBrowserView } from "./components/ObjectBrowserView";
import { ObisLabelsView } from "./components/ObisLabelsView";
import { BillingManagerView } from "./components/BillingManagerView";
import {
  DEFAULT_BILLING_PROFILE_OBIS,
  buildBillingColumns,
  readBillingProfileData,
  resolveDefaultBillingObis,
  type BillingPeriodType,
  type BillingReadProgress,
  type BillingReadingMode,
  type BillingTableColumn,
  type BillingTableRow,
} from "./dlms/billingProfile";
import { exportBillingCsvFile, exportBillingXlsxFile } from "./utils/billingExport";

function nowFormatted(): string {
  const d = new Date();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}`;
}

function escapeCsvCell(val: string | number): string {
  const s = String(val ?? "");
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function downloadCsvFile(filename: string, headers: string[], rows: Array<Array<string | number>>) {
  const lines = [
    headers.map(escapeCsvCell).join(","),
    ...rows.map((r) => r.map(escapeCsvCell).join(",")),
  ];
  const blob = new Blob(["\uFEFF" + lines.join("\r\n")], {
    type: "text/csv;charset=utf-8;",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

async function fetchStore<T>(store: string): Promise<T | null> {
  try {
    const resp = await fetch(`/api/config/${store}`);
    const body = await resp.json();
    return body.ok ? (body.data as T | null) : null;
  } catch {
    return null;
  }
}

async function saveStore(store: string, data: unknown): Promise<void> {
  try {
    await fetch(`/api/config/${store}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data }),
    });
  } catch {
    // ignore transient save error
  }
}

export default function App() {
  const clientRef = useRef<DlmsSessionClient>(new DlmsSessionClient());
  const dirtyConfigKeysRef = useRef<Set<keyof ConnectionConfig>>(new Set());

  const [activePage, setActivePage] = useState<WorkspacePage>("Dashboard");
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [config, setConfig] = useState<ConnectionConfig>(DEFAULT_CONNECTION_CONFIG);
  const [llsPassword, setLlsPassword] = useState("");
  const [hlsKeys, setHlsKeys] = useState<HlsSecurityKeys>({ gak: "", guek: "", kek: "" });
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);

  const [localBridgeSupported, setLocalBridgeSupported] = useState(false);
  const [comModalOpen, setComModalOpen] = useState(false);
  const [comModalPurpose, setComModalPurpose] = useState<"connect" | "txrx_diag">("connect");
  const [localPorts, setLocalPorts] = useState<LocalSerialPortInfo[]>([]);
  const [selectedComPort, setSelectedComPort] = useState("COM6");
  const [scanningPorts, setScanningPorts] = useState(false);

  const [connOutputText, setConnOutputText] = useState("No connection test performed.");
  const [connOutputTone, setConnOutputTone] = useState<
    "muted" | "success" | "warning" | "error"
  >("muted");

  const [lastConnectionTime, setLastConnectionTime] = useState("N/A");
  const [lastReadingTime, setLastReadingTime] = useState("N/A");

  const [obisLabels, setObisLabels] = useState<Record<string, string>>(DEFAULT_OBIS_LABELS);
  const [objects, setObjects] = useState<CosemObjectEntry[]>([]);
  const [meterInfoConfig, setMeterInfoConfig] = useState<BatchConfigItem[]>(DEFAULT_METER_INFO);
  const [billingConfig, setBillingConfig] = useState<BatchConfigItem[]>(DEFAULT_BILLING_ITEMS);
  const [measurementsConfig, setMeasurementsConfig] =
    useState<BatchConfigItem[]>(DEFAULT_MEASUREMENTS);
  const [inventory, setInventory] = useState<MeterInventoryRecord[]>([]);
  const [savedCommProfiles, setSavedCommProfiles] = useState<MeterCommProfile[]>([]);
  const profilePasswordsRef = useRef<Record<string, string>>({
    [MUMS_INITIAL_COMM_PROFILE.id]: MUMS_INITIAL_DEFAULT_PASSWORD,
  });
  const profileHlsKeysRef = useRef<Record<string, HlsSecurityKeys>>({});

  const [meterInfoValues, setMeterInfoValues] = useState<Record<string, BatchReadValue>>({});
  const [billingValues, setBillingValues] = useState<Record<string, BatchReadValue>>({});
  const [measurementValues, setMeasurementValues] = useState<Record<string, BatchReadValue>>({});

  const [loadProfileState, setLoadProfileState] = useState<ProfileGenericState>(() => {
    const now = new Date();
    const earlier = new Date(now.getTime() - 48 * 3600 * 1000);
    const fmtLocal = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
        d.getDate()
      ).padStart(2, "0")}T${String(d.getHours()).padStart(2, "0")}:${String(
        d.getMinutes()
      ).padStart(2, "0")}`;
    return {
      obis: "1.0.99.1.0.255",
      readMode: "entry",
      fromTime: fmtLocal(earlier),
      toTime: fmtLocal(now),
      fromEntry: "1",
      toEntry: "50",
      limit: "50",
      capturePeriodSec: null,
      entriesInUse: null,
      profileEntries: null,
      headers: [
        "Clock",
        "Energy profile status",
        "Cum. active energy import (+A) Inc (kWh)",
        "Cum. active energy export (-A) Inc (kWh)",
      ],
      raw_obis: ["0.0.1.0.0.255", "0.0.96.10.1.255", "", ""],
      rows: [],
      status: "Select a Profile Generic OBIS and click Read Profile Buffer.",
    };
  });

  const [eventsLogState, setEventsLogState] = useState<ProfileGenericState>(() => {
    const now = new Date();
    const earlier = new Date(now.getTime() - 48 * 3600 * 1000);
    const fmtLocal = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
        d.getDate()
      ).padStart(2, "0")}T${String(d.getHours()).padStart(2, "0")}:${String(
        d.getMinutes()
      ).padStart(2, "0")}`;
    return {
      obis: "0.0.99.98.0.255",
      readMode: "entry",
      fromTime: fmtLocal(earlier),
      toTime: fmtLocal(now),
      fromEntry: "1",
      toEntry: "50",
      limit: "50",
      capturePeriodSec: null,
      entriesInUse: null,
      profileEntries: null,
      headers: ["Clock", "Event Code", "Details"],
      raw_obis: ["0.0.1.0.0.255", "", ""],
      rows: [],
      status: "Select an Event Log OBIS and click Read Profile Buffer.",
    };
  });

  const [events, setEvents] = useState<CommEvent[]>(() => COMM_EVENTS.recent(40));

  // Billing Reader State
  const billingAbortRef = useRef<AbortController | null>(null);
  const billingObisEditedRef = useRef<{ daily: boolean; monthly: boolean }>({
    daily: false,
    monthly: false,
  });
  const [billingDailyObis, setBillingDailyObis] = useState(DEFAULT_BILLING_PROFILE_OBIS.daily);
  const [billingMonthlyObis, setBillingMonthlyObis] = useState(DEFAULT_BILLING_PROFILE_OBIS.monthly);
  const [billingSelectedPeriod, setBillingSelectedPeriod] = useState<BillingPeriodType>("monthly");
  const [billingReadingMode, setBillingReadingMode] = useState<BillingReadingMode>("all");
  const [billingFromTime, setBillingFromTime] = useState(() => {
    const d = new Date(Date.now() - 30 * 24 * 3600 * 1000);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
      d.getDate()
    ).padStart(2, "0")}T00:00`;
  });
  const [billingToTime, setBillingToTime] = useState(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
      d.getDate()
    ).padStart(2, "0")}T23:59`;
  });
  const [billingStartEntry, setBillingStartEntry] = useState("1");
  const [billingEndEntry, setBillingEndEntry] = useState("12");
  const [billingEntriesInUse, setBillingEntriesInUse] = useState<number | null>(null);
  const [billingReadingActive, setBillingReadingActive] = useState(false);
  const [billingProgress, setBillingProgress] = useState<BillingReadProgress | null>(null);
  const [billingColumns, setBillingColumns] = useState<BillingTableColumn[]>(() =>
    buildBillingColumns([])
  );
  const [billingRows, setBillingRows] = useState<BillingTableRow[]>([]);
  const [billingStatusText, setBillingStatusText] = useState(
    'Select Daily or Monthly Billing, choose a reading mode, and click "Start Reading".'
  );
  const [billingStatusTone, setBillingStatusTone] = useState<
    "muted" | "success" | "warning" | "error"
  >("muted");
  const [billingWarningText, setBillingWarningText] = useState<string | null>(null);

  useEffect(() => {
    COMM_EVENTS.record("APP", `ABUView Meter Manager v${APP_VERSION} initialized.`, "INFO");
    const unsub = COMM_EVENTS.subscribe(() => {
      setEvents(COMM_EVENTS.recent(50));
    });

    (async () => {
      const [
        savedConn,
        savedCommProfilesRaw,
        savedLabels,
        savedObjects,
        savedInfo,
        savedBilling,
        savedMeas,
        savedInv,
      ] = await Promise.all([
        fetchStore<Partial<ConnectionConfig>>("connection_config"),
        fetchStore<unknown>("comm_profiles"),
        fetchStore<Record<string, string>>("obis_labels"),
        fetchStore<CosemObjectEntry[]>("objects_cache"),
        fetchStore<BatchConfigItem[]>("meter_info_config"),
        fetchStore<BatchConfigItem[]>("billing_config"),
        fetchStore<BatchConfigItem[]>("measurements_config"),
        fetchStore<MeterInventoryRecord[]>("meters_inventory"),
      ]);

      if (savedConn) {
        setConfig((prev) => {
          const merged: ConnectionConfig = { ...prev };
          for (const key of Object.keys(savedConn) as Array<keyof ConnectionConfig>) {
            if (!dirtyConfigKeysRef.current.has(key) && savedConn[key] !== undefined) {
              (merged as unknown as Record<string, unknown>)[key] = savedConn[key];
            }
          }
          const authLevel = merged.auth_level
            ? normalizeConfigAuthLevel(merged.auth_level, "NONE")
            : normalizeAuthMode(merged.auth_mode, prev.auth_mode) === "LLS"
            ? "LOW"
            : "NONE";
          merged.auth_level = authLevel;
          merged.auth_mode = authLevel === "LOW" ? "LLS" : "NONE";
          return merged;
        });
      }
      if (savedCommProfilesRaw) {
        setSavedCommProfiles(sanitizeStoredProfileList(savedCommProfilesRaw));
      }
      if (savedLabels && typeof savedLabels === "object") {
        setObisLabels({ ...DEFAULT_OBIS_LABELS, ...savedLabels });
      }
      if (Array.isArray(savedObjects)) {
        setObjects(savedObjects);
        if (!billingObisEditedRef.current.daily) {
          setBillingDailyObis(resolveDefaultBillingObis("daily", savedObjects));
        }
        if (!billingObisEditedRef.current.monthly) {
          setBillingMonthlyObis(resolveDefaultBillingObis("monthly", savedObjects));
        }
      }
      if (Array.isArray(savedInfo) && savedInfo.length > 0) {
        setMeterInfoConfig(savedInfo);
      }
      if (Array.isArray(savedBilling) && savedBilling.length > 0) {
        setBillingConfig(savedBilling);
      }
      if (Array.isArray(savedMeas) && savedMeas.length > 0) {
        setMeasurementsConfig(savedMeas);
      }
      if (Array.isArray(savedInv)) {
        setInventory(savedInv);
      }

      const serialProbe = await fetchLocalSerialPorts();
      setLocalBridgeSupported(serialProbe.localBridgeSupported);
    })();

    return unsub;
  }, []);

  const resolveLabel = useCallback(
    (obis: string) => {
      const code = (obis || "").trim();
      if (!code) return "";
      return obisLabels[code] || code;
    },
    [obisLabels]
  );

  const activeProfile = useMemo(() => {
    const key =
      config.selected_profile_key === "AUTO"
        ? clientRef.current.detectedProfileKey
        : config.selected_profile_key;
    return METER_PROFILES[key] || METER_PROFILES.GENERIC;
  }, [config.selected_profile_key, connected]);

  const updateConfig = useCallback((partial: Partial<ConnectionConfig>) => {
    for (const key of Object.keys(partial) as Array<keyof ConnectionConfig>) {
      dirtyConfigKeysRef.current.add(key);
    }
    const normalizedPartial: Partial<ConnectionConfig> = { ...partial };
    if (partial.auth_level !== undefined) {
      const level = normalizeConfigAuthLevel(partial.auth_level, "NONE");
      normalizedPartial.auth_level = level;
      normalizedPartial.auth_mode = level === "LOW" ? "LLS" : "NONE";
    } else if (partial.auth_mode !== undefined) {
      const mode = normalizeAuthMode(partial.auth_mode);
      normalizedPartial.auth_mode = mode;
      normalizedPartial.auth_level = mode === "LLS" ? "LOW" : "NONE";
    }
    setConfig((prev) => {
      const next = { ...prev, ...normalizedPartial };
      saveStore("connection_config", next);
      return next;
    });
  }, []);

  const handleLoadCommProfile = useCallback(
    (profileId: string) => {
      if (connected) return;
      const allProfiles = [...BUILTIN_COMM_PROFILES, ...savedCommProfiles];
      const target = allProfiles.find((p) => p.id === profileId);
      if (!target) return;

      if (config.active_comm_profile_id) {
        profilePasswordsRef.current[config.active_comm_profile_id] = llsPassword;
        profileHlsKeysRef.current[config.active_comm_profile_id] = hlsKeys;
      }

      const nextCfg = applyProfileToConnectionConfig(config, target);
      dirtyConfigKeysRef.current.add("interface_type");
      dirtyConfigKeysRef.current.add("standard");
      dirtyConfigKeysRef.current.add("client_address");
      dirtyConfigKeysRef.current.add("server_physical_address");
      dirtyConfigKeysRef.current.add("server_address");
      dirtyConfigKeysRef.current.add("auth_level");
      dirtyConfigKeysRef.current.add("auth_mode");
      dirtyConfigKeysRef.current.add("use_logical_name");
      dirtyConfigKeysRef.current.add("active_comm_profile_id");

      setConfig(nextCfg);
      saveStore("connection_config", nextCfg);

      const rememberedPw =
        profilePasswordsRef.current[target.id] ??
        (target.id === MUMS_INITIAL_COMM_PROFILE.id ? MUMS_INITIAL_DEFAULT_PASSWORD : "");
      setLlsPassword(rememberedPw);

      const rememberedKeys = profileHlsKeysRef.current[target.id] ?? {
        gak: "",
        guek: "",
        kek: "",
      };
      setHlsKeys(rememberedKeys);

      COMM_EVENTS.record(
        "PROFILE",
        `Loaded communication profile "${target.name}" (${target.interfaceType}, ${target.standard}, client=${target.clientAddress}, serverPhysical=${target.serverAddress}, logicalServer=${target.logicalServerAddress}, auth=${target.authentication}, referencing=${target.useLogicalName ? "LN" : "SN"}).`,
        "INFO"
      );
      setConnOutputText(
        `Loaded profile "${target.name}" (${target.interfaceType} / ${target.standard}, ` +
          `Client=${target.clientAddress}, Server=${target.serverAddress}, Logical=${target.logicalServerAddress}, ` +
          `Auth=${target.authentication}, Referencing=${target.useLogicalName ? "LN" : "SN"}).`
      );
      setConnOutputTone("muted");
    },
    [config, connected, hlsKeys, llsPassword, savedCommProfiles]
  );

  const handleLoadMumsPreset = useCallback(() => {
    profilePasswordsRef.current[MUMS_INITIAL_COMM_PROFILE.id] = MUMS_INITIAL_DEFAULT_PASSWORD;
    handleLoadCommProfile(MUMS_INITIAL_COMM_PROFILE.id);
  }, [handleLoadCommProfile]);

  const handleSaveCommProfile = useCallback(
    (profileName: string) => {
      if (connected) return;
      const cleanName = profileName.trim();
      if (!cleanName) return;

      const existing = savedCommProfiles.find(
        (p) => p.name.toLowerCase() === cleanName.toLowerCase()
      );
      const id = existing ? existing.id : `custom-${Date.now()}`;
      const profile = extractProfileFromConnectionConfig(config, cleanName, id);
      profile.updatedAt = new Date().toISOString();

      profilePasswordsRef.current[id] = llsPassword;
      profileHlsKeysRef.current[id] = hlsKeys;

      const nextList = sanitizeStoredProfileList(
        existing
          ? savedCommProfiles.map((p) => (p.id === id ? profile : p))
          : [profile, ...savedCommProfiles]
      );
      setSavedCommProfiles(nextList);
      saveStore("comm_profiles", nextList);
      updateConfig({ active_comm_profile_id: id });

      COMM_EVENTS.record(
        "PROFILE",
        `Saved communication profile "${profile.name}" (credentials kept in memory only).`,
        "INFO"
      );
      setConnOutputText(`Saved communication profile "${profile.name}".`);
      setConnOutputTone("success");
    },
    [config, connected, hlsKeys, llsPassword, savedCommProfiles, updateConfig]
  );

  const handleDeleteCommProfile = useCallback(
    (profileId: string) => {
      if (connected) return;
      const target = savedCommProfiles.find((p) => p.id === profileId);
      if (!target) return;
      const nextList = savedCommProfiles.filter((p) => p.id !== profileId);
      delete profilePasswordsRef.current[profileId];
      delete profileHlsKeysRef.current[profileId];
      setSavedCommProfiles(nextList);
      saveStore("comm_profiles", nextList);
      if (config.active_comm_profile_id === profileId) {
        updateConfig({ active_comm_profile_id: MUMS_INITIAL_COMM_PROFILE.id });
      }
      COMM_EVENTS.record("PROFILE", `Deleted communication profile "${target.name}".`, "INFO");
      setConnOutputText(`Deleted communication profile "${target.name}".`);
      setConnOutputTone("warning");
    },
    [config.active_comm_profile_id, connected, savedCommProfiles, updateConfig]
  );

  const recordInventory = useCallback(
    async (serial: string, connAt: string | null, readAt: string | null) => {
      if (!serial || serial === "N/A" || serial === "None" || serial === "Error") return;
      try {
        const resp = await fetch("/api/inventory/upsert", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            serial_number: serial,
            manufacturer: activeProfile.manufacturer,
            comm_type: config.conn_mode,
            endpoint: clientRef.current.endpointLabel(config),
            last_connected_at: connAt,
            last_reading_at: readAt,
          }),
        });
        const body = await resp.json();
        if (body.ok && Array.isArray(body.items)) {
          setInventory(body.items);
        }
      } catch {
        // ignore
      }
    },
    [activeProfile.manufacturer, config]
  );

  const handleTestTcpPing = async () => {
    if (busy || config.conn_mode !== "TCP/IP") return;
    setBusy(true);
    const label = clientRef.current.endpointLabel(config);
    setConnOutputText(`Running TEST TCP / PING to ${label}...`);
    setConnOutputTone("warning");
    try {
      const res = await clientRef.current.testTcpPing(config);
      setConnOutputText(res.message);
      setConnOutputTone(res.tcpOk ? "success" : "warning");
    } catch (err) {
      setConnOutputText((err as Error).message);
      setConnOutputTone("error");
    } finally {
      setBusy(false);
    }
  };

  const handleTestComBridge = async () => {
    if (busy || config.conn_mode !== "Optical Sonda") return;
    setBusy(true);
    const targetPort =
      /^COM\d{1,3}$/i.test(config.com_port || "")
        ? config.com_port.toUpperCase()
        : selectedComPort || "COM6";
    setConnOutputText(`Running independent Local COM Bridge self-test (${targetPort})...`);
    setConnOutputTone("warning");
    try {
      const res = await runLocalBridgeSelfTest(targetPort, true);
      setConnOutputText(res.summaryText);
      setConnOutputTone(res.ok ? "success" : res.report.platformSupported ? "error" : "warning");
    } catch (err) {
      setConnOutputText((err as Error).message);
      setConnOutputTone("error");
    } finally {
      setBusy(false);
    }
  };

  const executeOpticalTxRxDiagnostic = async (effectiveCfg: ConnectionConfig) => {
    if (busy || connected || effectiveCfg.conn_mode !== "Optical Sonda") return;
    setBusy(true);
    const label = clientRef.current.endpointLabel(effectiveCfg);
    setConnOutputText(`Running safe read-only Optical TX/RX test (${label})...`);
    setConnOutputTone("warning");
    try {
      if (effectiveCfg.com_port !== config.com_port) {
        updateConfig({ com_port: effectiveCfg.com_port });
      }
      const res = await clientRef.current.runOpticalTxRxDiagnostic(effectiveCfg);
      setConnOutputText(res.summaryText);
      setConnOutputTone(res.ok ? "success" : res.banner ? "warning" : "error");
    } catch (err) {
      const trace = COMM_EVENTS.recent(25)
        .map((e) => `[${e.timestamp}] [${e.level}] [${e.stage}] ${e.message}`)
        .join("\n");
      setConnOutputText(
        `Optical TX/RX test failed:\n${(err as Error).message}` +
          (trace ? `\n\nRecent TX/RX Trace:\n${trace}` : "")
      );
      setConnOutputTone("error");
    } finally {
      setBusy(false);
    }
  };

  const handleTestOpticalTxRx = async () => {
    if (busy || connected || config.conn_mode !== "Optical Sonda") return;
    const probe = await refreshLocalPorts();
    if (probe.localBridgeSupported) {
      if (/^COM\d{1,3}$/i.test(config.com_port || "")) {
        await executeOpticalTxRxDiagnostic({
          ...config,
          com_port: config.com_port.toUpperCase(),
        });
      } else {
        setComModalPurpose("txrx_diag");
        setComModalOpen(true);
      }
      return;
    }
    await executeOpticalTxRxDiagnostic({ ...config, com_port: "Web Serial" });
  };

  const refreshLocalPorts = async (preferredHint?: string) => {
    setScanningPorts(true);
    try {
      const probe = await fetchLocalSerialPorts();
      setLocalBridgeSupported(probe.localBridgeSupported);
      setLocalPorts(probe.ports);
      const preferred = (preferredHint || config.last_successful_com_port || config.com_port || "").toUpperCase();
      if (probe.ports.some((p) => p.device.toUpperCase() === preferred)) {
        setSelectedComPort(preferred);
      } else if (probe.ports.length > 0) {
        setSelectedComPort(probe.ports[0].device);
      } else {
        setSelectedComPort("");
      }
      return probe;
    } finally {
      setScanningPorts(false);
    }
  };

  const executeConnect = async (effectiveCfg: ConnectionConfig) => {
    if (busy || connected) return;
    setBusy(true);
    const label = clientRef.current.endpointLabel(effectiveCfg);
    setConnOutputText(`Connecting via ${label} and establishing DLMS association...`);
    setConnOutputTone("warning");

    try {
      await clientRef.current.connect(effectiveCfg, llsPassword);
      setConnected(true);
      const connTs = nowFormatted();
      setLastConnectionTime(connTs);

      let serialFmt: string | null = null;
      let balanceFmt: string | null = null;
      const errors: string[] = [];

      try {
        const rawSerial = await clientRef.current.readAttributeRaw(effectiveCfg, 1, "0.0.96.1.0.255", 2);
        serialFmt = formatMeterValue(rawSerial);
        setMeterInfoValues((prev) => ({
          ...prev,
          "0.0.96.1.0.255": { raw: serialFmt!, formatted: serialFmt!, status: "OK" },
        }));
      } catch (err) {
        const msg = (err as Error).message;
        const stage = classifyDlmsFailureStage(msg, "Data Reading");
        errors.push(`Serial read failed (${stage}): ${msg}`);
      }

      try {
        const rawBal = await clientRef.current.readAttributeRaw(effectiveCfg, 1, "1.0.140.129.0.255", 2);
        const rawStr = formatMeterValue(rawBal);
        balanceFmt = formatBalanceValue(rawBal);
        setBillingValues((prev) => ({
          ...prev,
          "1.0.140.129.0.255": { raw: rawStr, formatted: balanceFmt!, status: "OK" },
        }));
      } catch (err) {
        const msg = (err as Error).message;
        const stage = classifyDlmsFailureStage(msg, "Data Reading");
        errors.push(`Balance read failed (${stage}): ${msg}`);
      }

      if (
        effectiveCfg.conn_mode === "Optical Sonda" &&
        serialFmt &&
        errors.length === 0 &&
        clientRef.current.lastOpticalModeUsed
      ) {
        clientRef.current.recordVerifiedOpticalMode(clientRef.current.lastOpticalModeUsed);
        updateConfig({
          com_port: effectiveCfg.com_port,
          last_successful_com_port:
            effectiveCfg.com_port && effectiveCfg.com_port !== "Web Serial"
              ? effectiveCfg.com_port
              : config.last_successful_com_port,
          last_successful_optical_mode: clientRef.current.lastOpticalModeUsed,
        });
      } else if (effectiveCfg.com_port !== config.com_port) {
        updateConfig({ com_port: effectiveCfg.com_port });
      }

      if (serialFmt || balanceFmt) {
        const readTs = nowFormatted();
        setLastReadingTime(readTs);
        if (serialFmt) {
          recordInventory(serialFmt, connTs, readTs);
        }
      }

      const banner = clientRef.current.meterIdBanner
        ? ` (${clientRef.current.meterIdBanner})`
        : "";
      const modeUsedNote =
        effectiveCfg.conn_mode === "Optical Sonda" && clientRef.current.lastOpticalModeUsed
          ? `\nOptical Mode Used: ${clientRef.current.lastOpticalModeUsed}`
          : "";
      if (errors.length === 0) {
        setConnOutputText(
          `DLMS association established via ${label}${banner}.${modeUsedNote}\n` +
            `Meter Serial Number: ${serialFmt ?? "N/A"}\n` +
            `Meter Balance: ${balanceFmt ?? "N/A"}`
        );
        setConnOutputTone("success");
      } else {
        setConnOutputText(
          `DLMS connected via ${label}${banner} with partial read warnings:${modeUsedNote}\n` +
            `Meter Serial Number: ${serialFmt ?? "N/A"}\n` +
            `Meter Balance: ${balanceFmt ?? "N/A"}\n\n` +
            errors.join("\n")
        );
        setConnOutputTone("warning");
      }
    } catch (err) {
      setConnected(false);
      const rawMsg = (err as Error).message || String(err);
      const failureStage = classifyDlmsFailureStage(rawMsg, "DLMS Association");
      const stagedMsg = formatStagedErrorMessage(failureStage, rawMsg);
      const trace = COMM_EVENTS.recent(25)
        .map((e) => `[${e.timestamp}] [${e.level}] [${e.stage}] ${e.message}`)
        .join("\n");
      const diagBlock =
        err instanceof DlmsConnectionError && err.diagnostics
          ? `\n\nBridge Startup Diagnostics:\n${JSON.stringify(err.diagnostics, null, 2)}`
          : "";
      setConnOutputText(
        `Connection failed (Stage: ${failureStage}):\n${stagedMsg}` +
          diagBlock +
          (trace ? `\n\nRecent Communication Trace:\n${trace}` : "")
      );
      setConnOutputTone("error");
    } finally {
      setBusy(false);
    }
  };

  const handleConnect = async () => {
    if (busy || connected) return;

    const normalizedAuth = normalizeAuthMode(config.auth_mode);
    const normalizedCfg: ConnectionConfig = {
      ...config,
      auth_mode: normalizedAuth,
      auth_level: config.auth_level ?? (normalizedAuth === "LLS" ? "LOW" : "NONE"),
    };

    if (normalizedCfg.auth_level === "HIGH") {
      const missing: string[] = [];
      if (!hlsKeys.gak.trim()) missing.push("GAK");
      if (!hlsKeys.guek.trim()) missing.push("GUEK");
      if (!hlsKeys.kek.trim()) missing.push("KEK");
      if (missing.length > 0) {
        const msg = `HLS requires GAK, GUEK, and KEK keys. Missing: ${missing.join(", ")}.`;
        const staged = formatStagedErrorMessage("Authentication", msg);
        COMM_EVENTS.record("CONFIG", staged, "ERROR");
        setConnOutputText(`Validation error (Stage: Authentication): ${msg}`);
        setConnOutputTone("error");
        return;
      }
    }

    const validation = validateConnectionProfile(normalizedCfg, llsPassword);
    if (!validation.ok) {
      const staged = formatStagedErrorMessage(validation.stage, validation.error);
      COMM_EVENTS.record("CONFIG", staged, "ERROR");
      setConnOutputText(`Validation error (Stage: ${validation.stage}): ${validation.error}`);
      setConnOutputTone("error");
      return;
    }

    if (normalizedCfg.conn_mode === "Optical Sonda") {
      const probe = await refreshLocalPorts();
      if (probe.localBridgeSupported) {
        setComModalPurpose("connect");
        setComModalOpen(true);
        return;
      }
      await executeConnect({ ...normalizedCfg, com_port: "Web Serial" });
      return;
    }

    await executeConnect(normalizedCfg);
  };

  const handleDisconnect = async () => {
    if (billingAbortRef.current) {
      billingAbortRef.current.abort();
      billingAbortRef.current = null;
    }
    if (busy) return;
    setBusy(true);
    try {
      await clientRef.current.disconnect(config);
      setConnected(false);
      setConnOutputText("DLMS session disconnected.");
      setConnOutputTone("warning");
    } finally {
      setBusy(false);
    }
  };

  const handleRefreshCatalog = async () => {
    if (busy || !connected) return;
    setBusy(true);
    setConnOutputText("Loading Association View from meter...");
    setConnOutputTone("warning");
    try {
      const list = await clientRef.current.loadAssociationView(config);
      setObjects(list);
      await saveStore("objects_cache", list);
      setConnOutputText(`Loaded ${list.length} COSEM objects successfully.`);
      setConnOutputTone("success");
    } catch (err) {
      const rawMsg = (err as Error).message || String(err);
      const stage = classifyDlmsFailureStage(rawMsg, "Association View");
      setConnOutputText(`Catalog refresh failed (Stage: ${stage}):\n${formatStagedErrorMessage(stage, rawMsg)}`);
      setConnOutputTone("error");
    } finally {
      setBusy(false);
    }
  };

  const handleLoadLocalCatalog = async () => {
    const cached = await fetchStore<CosemObjectEntry[]>("objects_cache");
    if (Array.isArray(cached) && cached.length > 0) {
      setObjects(cached);
      setConnOutputText(`Loaded ${cached.length} objects from local catalog.`);
      setConnOutputTone("success");
      COMM_EVENTS.record("CATALOG", `Reloaded ${cached.length} objects from local store.`, "INFO");
    } else {
      setConnOutputText("No saved local catalog found yet.");
      setConnOutputTone("warning");
    }
  };

  const handleShowCommTrace = () => {
    const recent = COMM_EVENTS.recent(80);
    if (recent.length === 0) {
      setConnOutputText("No communication diagnostics recorded yet.");
    } else {
      setConnOutputText(
        recent.map((e) => `[${e.timestamp}] [${e.level}] [${e.stage}] ${e.message}`).join("\n")
      );
    }
    setConnOutputTone("muted");
  };

  const runBatchRead = async (
    domain: "meter_info" | "billing" | "measurements",
    items: BatchConfigItem[]
  ) => {
    if (busy || !connected) return;
    setBusy(true);
    const setter =
      domain === "meter_info"
        ? setMeterInfoValues
        : domain === "billing"
        ? setBillingValues
        : setMeasurementValues;
    const useScale = domain !== "meter_info";

    setter((prev) => {
      const next = { ...prev };
      for (const cfg of items) {
        const cur = next[cfg.logical_name];
        next[cfg.logical_name] = {
          raw: cur?.raw ?? "-",
          formatted: cur?.formatted ?? "-",
          status: "Reading...",
        };
      }
      return next;
    });

    try {
      for (const cfg of items) {
        try {
          const rawVal = await clientRef.current.readAttributeRaw(
            config,
            cfg.class_id,
            cfg.logical_name,
            cfg.attribute
          );
          const rawStr = formatMeterValue(rawVal);
          const formatted =
            useScale && (cfg.scale !== undefined || cfg.unit !== undefined)
              ? formatScaledValue(rawVal, cfg.scale ?? 1.0, cfg.unit ?? "")
              : rawStr;

          setter((prev) => ({
            ...prev,
            [cfg.logical_name]: { raw: rawStr, formatted, status: "OK" },
          }));

          const readTs = nowFormatted();
          setLastReadingTime(readTs);
          if (domain === "meter_info" && cfg.logical_name === "0.0.96.1.0.255") {
            recordInventory(formatted, null, readTs);
          }
        } catch (err) {
          setter((prev) => ({
            ...prev,
            [cfg.logical_name]: {
              raw: "-",
              formatted: "Error",
              status: (err as Error).message.slice(0, 48),
            },
          }));
        }
      }
    } finally {
      setBusy(false);
    }
  };

  const handleReadSingleTop = async (domain: "meter_info" | "billing", obis: string) => {
    if (busy || !connected) return;
    setBusy(true);
    const setter = domain === "meter_info" ? setMeterInfoValues : setBillingValues;
    try {
      const rawVal = await clientRef.current.readAttributeRaw(config, 1, obis, 2);
      const rawStr = formatMeterValue(rawVal);
      const formatted =
        domain === "billing" && obis === "1.0.140.129.0.255"
          ? formatBalanceValue(rawVal)
          : rawStr;
      setter((prev) => ({
        ...prev,
        [obis]: { raw: rawStr, formatted, status: "OK" },
      }));
      const readTs = nowFormatted();
      setLastReadingTime(readTs);
      if (domain === "meter_info" && obis === "0.0.96.1.0.255") {
        recordInventory(formatted, null, readTs);
      }
    } catch (err) {
      setter((prev) => ({
        ...prev,
        [obis]: { raw: "-", formatted: "Error", status: (err as Error).message.slice(0, 48) },
      }));
    } finally {
      setBusy(false);
    }
  };

  const handleReadProfile = async (section: "Load Profile" | "Events & Logs") => {
    if (busy || !connected) return;
    const state = section === "Load Profile" ? loadProfileState : eventsLogState;
    const setState = section === "Load Profile" ? setLoadProfileState : setEventsLogState;

    const fromEntryNum = Math.max(1, Number(state.fromEntry) || 1);
    const toEntryNum = Math.max(fromEntryNum, Number(state.toEntry) || 50);
    const limitVal = Math.max(0, Number(state.limit) || 0);
    setBusy(true);
    setState((prev) => ({
      ...prev,
      status: `Reading ${resolveLabel(prev.obis)} (${prev.obis})...`,
    }));

    try {
      const result = await clientRef.current.readProfileGeneric(
        config,
        state.obis,
        {
          readMode: state.readMode ?? "entry",
          fromTime: state.fromTime,
          toTime: state.toTime,
          fromEntry: fromEntryNum,
          toEntry: toEntryNum,
          entryLimit: limitVal,
        },
        resolveLabel
      );
      setState((prev) => ({
        ...prev,
        headers: result.headers,
        raw_obis: result.rawColObis,
        rows: result.rows,
        capturePeriodSec: result.capturePeriodSec,
        entriesInUse: result.entriesInUse,
        profileEntries: result.profileEntries,
        status: `Loaded ${result.rows.length} row(s) from ${resolveLabel(prev.obis)}.`,
      }));
      setLastReadingTime(nowFormatted());
    } catch (err) {
      setState((prev) => ({
        ...prev,
        status: `Failed: ${(err as Error).message}`,
      }));
    } finally {
      setBusy(false);
    }
  };

  const handleExportAllCsv = () => {
    const ts = nowFormatted();
    const endpoint = clientRef.current.endpointLabel(config);
    const rows: Array<Array<string | number>> = [];

    const sections: Array<[string, BatchConfigItem[], Record<string, BatchReadValue>]> = [
      ["Meter Information", meterInfoConfig, meterInfoValues],
      ["Billing & Balance", billingConfig, billingValues],
      ["Measurements", measurementsConfig, measurementValues],
    ];

    for (const [secName, cfgList, valMap] of sections) {
      for (const cfg of cfgList) {
        const val = valMap[cfg.logical_name];
        rows.push([
          ts,
          endpoint,
          secName,
          cfg.name || resolveLabel(cfg.logical_name),
          cfg.class_id,
          cfg.logical_name,
          cfg.attribute,
          val?.raw ?? "",
          val?.formatted ?? "",
          val?.status ?? "Not Read",
        ]);
      }
    }

    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    downloadCsvFile(
      `abuview_readings_${stamp}.csv`,
      [
        "Timestamp",
        "Endpoint",
        "Section",
        "Parameter",
        "Class ID",
        "OBIS",
        "Attribute",
        "Raw Value",
        "Value",
        "Status",
      ],
      rows
    );
    COMM_EVENTS.record("EXPORT", `Exported ${rows.length} reading rows to CSV.`, "INFO");
  };

  const handleExportProfileCsv = (section: "Load Profile" | "Events & Logs") => {
    const state = section === "Load Profile" ? loadProfileState : eventsLogState;
    if (state.rows.length === 0) return;
    const colHeaders =
      state.headers.length > 0
        ? state.headers
        : state.raw_obis.map((c, idx) => (c ? resolveLabel(c) : `Column ${idx + 1}`));
    const headers = ["NO.", ...colHeaders];
    const numberedRows = state.rows.map((r, idx) => [idx + 1, ...r]);
    const slug = section.toLowerCase().replace(/[^a-z0-9]+/g, "_");
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    downloadCsvFile(`${slug}_${stamp}.csv`, headers, numberedRows);
  };

  const handleReadAttributeDetailed = async (
    obj: CosemObjectEntry,
    attrIndex: number
  ): Promise<{ outputText: string; tone: "success" | "error" }> => {
    if (!connected) {
      return {
        outputText: "Connect to a meter first before reading attributes.",
        tone: "error",
      };
    }
    setBusy(true);
    try {
      const rawVal = await clientRef.current.readAttributeRaw(
        config,
        obj.class_id,
        obj.logical_name,
        attrIndex
      );
      const desc = describeDlmsValue(rawVal);
      const lines = [
        `OBIS: ${obj.logical_name} (${resolveLabel(obj.logical_name)}) | Class ${obj.class_id} Attr ${attrIndex}`,
        `Data Type: ${desc.dataType}`,
        `Raw Value: ${desc.raw}`,
        `Formatted Value: ${desc.formatted}`,
      ];

      if ([3, 4, 5].includes(Number(obj.class_id)) && attrIndex === 2) {
        try {
          const su = await clientRef.current.readAttributeRaw(
            config,
            obj.class_id,
            obj.logical_name,
            3
          );
          if (su && typeof su === "object" && "items" in su && su.items.length >= 2) {
            const exp = Number(su.items[0]);
            const scale = Number.isFinite(exp) ? Math.pow(10, exp) : 1;
            const unitCode = formatMeterValue(su.items[1]);
            lines.push(
              `Scaler: 10^${exp} (${scale}) | Unit Enum: ${unitCode} | Scaled: ${formatScaledValue(
                rawVal,
                scale,
                ""
              )}`
            );
          }
        } catch {
          // scaler optional
        }
      }

      setLastReadingTime(nowFormatted());
      return { outputText: lines.join("\n"), tone: "success" };
    } catch (err) {
      return { outputText: `Read failed: ${(err as Error).message}`, tone: "error" };
    } finally {
      setBusy(false);
    }
  };

  const handleStartBillingRead = async () => {
    if (!connected || busy || billingReadingActive) return;
    const obis = (
      billingSelectedPeriod === "daily" ? billingDailyObis : billingMonthlyObis
    ).trim();
    if (!obis) {
      setBillingStatusText("Enter a valid Billing Profile OBIS before reading.");
      setBillingStatusTone("error");
      return;
    }

    const controller = new AbortController();
    billingAbortRef.current = controller;
    setBillingReadingActive(true);
    setBusy(true);
    setBillingWarningText(null);
    setBillingStatusTone("warning");
    setBillingStatusText(`Reading ${billingSelectedPeriod} billing profile (${obis})...`);
    setBillingProgress({
      phase: "Starting",
      statusText: `Preparing ${obis}...`,
      entriesRetrieved: 0,
      totalRequested: null,
      blocksRead: 0,
      percent: null,
    });

    try {
      const result = await readBillingProfileData(
        clientRef.current,
        config,
        obis,
        billingReadingMode,
        {
          fromTime: billingFromTime,
          toTime: billingToTime,
          startEntry: Number(billingStartEntry) || 1,
          endEntry: Number(billingEndEntry) || 1,
        },
        {
          signal: controller.signal,
          onProgress: (prog) => setBillingProgress(prog),
          onPartialRows: (partialRows, cols) => {
            setBillingColumns(cols);
            setBillingRows(partialRows);
          },
        }
      );

      setBillingColumns(result.columns);
      setBillingRows(result.rows);
      setBillingEntriesInUse(result.entriesInUse);
      setBillingWarningText(result.warningMessage);
      setBillingStatusText(result.statusMessage);
      setBillingStatusTone(
        result.stoppedByUser || result.partial ? "warning" : "success"
      );
      setLastReadingTime(nowFormatted());
    } catch (err) {
      setBillingStatusText(`Billing read failed: ${(err as Error).message}`);
      setBillingStatusTone("error");
    } finally {
      billingAbortRef.current = null;
      setBillingReadingActive(false);
      setBusy(false);
    }
  };

  const handleStopBillingRead = () => {
    if (billingAbortRef.current) {
      billingAbortRef.current.abort();
      setBillingStatusText("Stopping after current DLMS block completes...");
      setBillingStatusTone("warning");
    }
  };

  const handleExportBillingCsv = (cols: BillingTableColumn[], exportRows: BillingTableRow[]) => {
    if (exportRows.length === 0) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    exportBillingCsvFile(`billing_${billingSelectedPeriod}_${stamp}.csv`, cols, exportRows);
    COMM_EVENTS.record(
      "EXPORT",
      `Exported ${exportRows.length} ${billingSelectedPeriod} billing row(s) to CSV.`,
      "INFO"
    );
  };

  const handleExportBillingExcel = (
    cols: BillingTableColumn[],
    exportRows: BillingTableRow[]
  ) => {
    if (exportRows.length === 0) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const activeObis =
      billingSelectedPeriod === "daily" ? billingDailyObis : billingMonthlyObis;
    const metaRows: Array<Array<string | number>> = [
      ["Field", "Value"],
      ["Meter Serial", meterInfoValues["0.0.96.1.0.255"]?.formatted || "N/A"],
      ["Endpoint", clientRef.current.endpointLabel(config)],
      ["Billing Type", billingSelectedPeriod === "daily" ? "Daily Billing" : "Monthly Billing"],
      ["Profile OBIS", activeObis],
      ["Entries in Use", billingEntriesInUse ?? "N/A"],
      ["Exported At", nowFormatted()],
    ];
    exportBillingXlsxFile(
      `billing_${billingSelectedPeriod}_${stamp}.xlsx`,
      cols,
      exportRows,
      metaRows
    );
    COMM_EVENTS.record(
      "EXPORT",
      `Exported ${exportRows.length} ${billingSelectedPeriod} billing row(s) to Excel (.xlsx).`,
      "INFO"
    );
  };

  const connectionStatusText = connected
    ? `DLMS Connected (${config.conn_mode})`
    : "Disconnected";

  const navItems: Array<{ page: WorkspacePage; icon: React.ComponentType<{ className?: string }> }> = [
    { page: "Dashboard", icon: LayoutDashboard },
    { page: "Connection", icon: Cable },
    { page: "Meter Information", icon: Gauge },
    { page: "Billing", icon: CalendarRange },
    { page: "Billing & Balance", icon: Receipt },
    { page: "Measurements", icon: Activity },
    { page: "Load Profile", icon: FileSpreadsheet },
    { page: "Events & Logs", icon: ListChecks },
    { page: "Object Browser", icon: FolderSearch },
    { page: "OBIS Labels", icon: Database },
  ];

  const serialTop = meterInfoValues["0.0.96.1.0.255"];
  const balanceTop = billingValues["1.0.140.129.0.255"];

  return (
    <div className="min-h-screen bg-[#F4F7F8] text-slate-900 flex flex-col">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 h-16 border-b border-slate-200 bg-white px-4 lg:px-6 flex items-center justify-between gap-4 lg:gap-8">
        <div className="flex items-center gap-3 whitespace-nowrap shrink-0">
          <button
            type="button"
            onClick={() => setMobileNavOpen((prev) => !prev)}
            aria-label="Toggle navigation menu"
            className="inline-flex lg:hidden h-9 w-9 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50"
          >
            {mobileNavOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#087B89] text-white">
            <Zap className="h-5 w-5" />
          </div>
          <span className="text-base sm:text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap">
            ABUView Meter Manager
          </span>
        </div>

        <div className="hidden md:flex items-center gap-3 text-xs text-slate-500 whitespace-nowrap">
          <span>{activePage}</span>
          <span aria-hidden="true">·</span>
          <span className="font-mono">{clientRef.current.endpointLabel(config)}</span>
          <span aria-hidden="true">·</span>
          <span
            className={`font-semibold ${
              connected ? "text-emerald-700" : "text-rose-700"
            }`}
          >
            {connectionStatusText}
          </span>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={handleExportAllCsv}
            className="inline-flex items-center gap-2 rounded-lg bg-[#087B89] px-3.5 sm:px-4 py-2 text-xs font-semibold text-white transition hover:bg-[#066B76] whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </button>
        </div>
      </header>

      <div className="relative flex flex-1 min-h-0">
        {mobileNavOpen && (
          <div
            onClick={() => setMobileNavOpen(false)}
            className="fixed inset-0 z-30 bg-slate-900/40 lg:hidden"
          />
        )}

        {/* Sidebar */}
        <aside
          className={`${
            mobileNavOpen ? "fixed inset-y-0 left-0 z-40 flex pt-16" : "hidden"
          } lg:static lg:flex lg:pt-0 w-60 shrink-0 border-r border-slate-200 bg-white flex-col justify-between`}
        >
          <nav className="p-3 space-y-1 overflow-y-auto">
            {navItems.map(({ page, icon: Icon }) => {
              const active = activePage === page;
              return (
                <button
                  key={page}
                  type="button"
                  onClick={() => {
                    setActivePage(page);
                    setMobileNavOpen(false);
                  }}
                  className={`w-full flex items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition whitespace-nowrap ${
                    active
                      ? "bg-[#E5F2F3] font-semibold text-[#087B89]"
                      : "font-medium text-slate-700 hover:bg-slate-50 hover:text-slate-900"
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="truncate">{page}</span>
                </button>
              );
            })}
          </nav>

          <div className="border-t border-slate-200 px-4 py-4 text-xs text-slate-500">
            <div className="px-1">
              <div className="font-semibold text-slate-700">ABUView Meter Manager</div>
              <div className="mt-0.5 font-mono">Version {APP_VERSION}</div>
            </div>
          </div>
        </aside>

        {/* Main Workspace */}
        <main className="flex-1 min-w-0 p-4 sm:p-6 lg:p-8 overflow-y-auto">
          <div className="mx-auto max-w-[1200px]">
            {activePage === "Dashboard" && (
              <DashboardView
                connected={connected}
                connectionStatusText={connectionStatusText}
                config={config}
                endpointLabel={clientRef.current.endpointLabel(config)}
                activeProfile={activeProfile}
                lastConnectionTime={lastConnectionTime}
                lastReadingTime={lastReadingTime}
                objectsCount={objects.length}
                labelsCount={Object.keys(obisLabels).length}
                meterInfoValues={meterInfoValues}
                billingValues={billingValues}
                measurementValues={measurementValues}
                events={events}
                onNavigate={setActivePage}
                onExportCsv={handleExportAllCsv}
                onClearEvents={() => COMM_EVENTS.clear()}
              />
            )}

            {activePage === "Connection" && (
              <ConnectionView
                config={config}
                llsPassword={llsPassword}
                hlsKeys={hlsKeys}
                connected={connected}
                busy={busy}
                localBridgeSupported={localBridgeSupported}
                localPorts={localPorts}
                scanningPorts={scanningPorts}
                outputText={connOutputText}
                outputTone={connOutputTone}
                onUpdateConfig={updateConfig}
                onUpdatePassword={setLlsPassword}
                onUpdateHlsKeys={setHlsKeys}
                onLoadMumsPreset={handleLoadMumsPreset}
                onRefreshPorts={() => void refreshLocalPorts(config.com_port)}
                onTestTcpPing={handleTestTcpPing}
                onTestComBridge={handleTestComBridge}
                onTestOpticalTxRx={handleTestOpticalTxRx}
                onConnect={handleConnect}
                onDisconnect={handleDisconnect}
                onRefreshCatalog={handleRefreshCatalog}
                onLoadLocalCatalog={handleLoadLocalCatalog}
                onShowCommTrace={handleShowCommTrace}
              />
            )}

            {activePage === "Meter Information" && (
              <BatchTableView
                title="Meter Information"
                description="Read meter serial number, local date/time, constant, account state, and tariff type."
                topBannerLabel="Device ID 1 (Serial):"
                topBannerValue={serialTop ? serialTop.formatted : "N/A"}
                topBannerTone={
                  serialTop?.status === "OK"
                    ? "success"
                    : serialTop?.status === "Reading..."
                    ? "warning"
                    : serialTop
                    ? "error"
                    : "muted"
                }
                topBannerActionLabel="Read Serial"
                onTopBannerRead={() => handleReadSingleTop("meter_info", "0.0.96.1.0.255")}
                items={meterInfoConfig}
                defaultItems={DEFAULT_METER_INFO}
                values={meterInfoValues}
                busy={busy}
                connected={connected}
                useScale={false}
                resolveLabel={resolveLabel}
                onReadItems={(items) => runBatchRead("meter_info", items)}
                onSaveConfig={(items) => {
                  setMeterInfoConfig(items);
                  saveStore("meter_info_config", items);
                }}
                onExportCsv={handleExportAllCsv}
              />
            )}

            {activePage === "Billing" && (
              <BillingManagerView
                connected={connected}
                busy={busy}
                readingActive={billingReadingActive}
                dailyObis={billingDailyObis}
                monthlyObis={billingMonthlyObis}
                selectedPeriod={billingSelectedPeriod}
                readingMode={billingReadingMode}
                fromTime={billingFromTime}
                toTime={billingToTime}
                startEntry={billingStartEntry}
                endEntry={billingEndEntry}
                entriesInUse={billingEntriesInUse}
                progress={billingProgress}
                columns={billingColumns}
                rows={billingRows}
                lastStatusText={billingStatusText}
                lastStatusTone={billingStatusTone}
                lastWarningText={billingWarningText}
                onSelectPeriod={(period) => {
                  setBillingSelectedPeriod(period);
                  setBillingEntriesInUse(null);
                }}
                onChangeProfileObis={(period, obis) => {
                  billingObisEditedRef.current[period] = true;
                  if (period === "daily") setBillingDailyObis(obis);
                  else setBillingMonthlyObis(obis);
                }}
                onChangeReadingMode={setBillingReadingMode}
                onChangeFromTime={setBillingFromTime}
                onChangeToTime={setBillingToTime}
                onChangeStartEntry={setBillingStartEntry}
                onChangeEndEntry={setBillingEndEntry}
                onStartReading={handleStartBillingRead}
                onStopReading={handleStopBillingRead}
                onExportCsv={handleExportBillingCsv}
                onExportExcel={handleExportBillingExcel}
              />
            )}

            {activePage === "Billing & Balance" && (
              <BatchTableView
                title="Billing & Balance"
                description="Read remaining balance, remaining energy, billing period usage, and charging history."
                topBannerLabel="Remaining Balance:"
                topBannerValue={balanceTop ? balanceTop.formatted : "N/A"}
                topBannerTone={
                  balanceTop?.status === "OK"
                    ? "success"
                    : balanceTop?.status === "Reading..."
                    ? "warning"
                    : balanceTop
                    ? "error"
                    : "muted"
                }
                topBannerActionLabel="Read Balance"
                onTopBannerRead={() => handleReadSingleTop("billing", "1.0.140.129.0.255")}
                items={billingConfig}
                defaultItems={DEFAULT_BILLING_ITEMS}
                values={billingValues}
                busy={busy}
                connected={connected}
                useScale={true}
                resolveLabel={resolveLabel}
                onReadItems={(items) => runBatchRead("billing", items)}
                onSaveConfig={(items) => {
                  setBillingConfig(items);
                  saveStore("billing_config", items);
                }}
                onExportCsv={handleExportAllCsv}
              />
            )}

            {activePage === "Measurements" && (
              <BatchTableView
                title="Measurements"
                description="Instantaneous 3-phase voltages, currents, neutral current, powers, power factor, frequency, and power quality."
                items={measurementsConfig}
                defaultItems={DEFAULT_MEASUREMENTS}
                values={measurementValues}
                busy={busy}
                connected={connected}
                useScale={true}
                resolveLabel={resolveLabel}
                onReadItems={(items) => runBatchRead("measurements", items)}
                onSaveConfig={(items) => {
                  setMeasurementsConfig(items);
                  saveStore("measurements_config", items);
                }}
                onExportCsv={handleExportAllCsv}
              />
            )}

            {activePage === "Load Profile" && (
              <ProfileGenericView
                sectionName="Load Profile"
                state={loadProfileState}
                discoveredObjects={objects}
                busy={busy}
                connected={connected}
                resolveLabel={resolveLabel}
                onUpdateState={(partial) =>
                  setLoadProfileState((prev) => ({ ...prev, ...partial }))
                }
                onReadProfile={() => handleReadProfile("Load Profile")}
                onExportCsv={() => handleExportProfileCsv("Load Profile")}
              />
            )}

            {activePage === "Events & Logs" && (
              <ProfileGenericView
                sectionName="Events & Logs"
                state={eventsLogState}
                discoveredObjects={objects}
                busy={busy}
                connected={connected}
                resolveLabel={resolveLabel}
                onUpdateState={(partial) =>
                  setEventsLogState((prev) => ({ ...prev, ...partial }))
                }
                onReadProfile={() => handleReadProfile("Events & Logs")}
                onExportCsv={() => handleExportProfileCsv("Events & Logs")}
              />
            )}

            {activePage === "Object Browser" && (
              <ObjectBrowserView
                objects={objects}
                busy={busy}
                connected={connected}
                resolveLabel={resolveLabel}
                onReloadLocalCatalog={handleLoadLocalCatalog}
                onImportCatalog={(imported) => {
                  setObjects(imported);
                  saveStore("objects_cache", imported);
                }}
                onReadAttributeDetailed={handleReadAttributeDetailed}
              />
            )}

            {activePage === "OBIS Labels" && (
              <ObisLabelsView
                labels={obisLabels}
                inventory={inventory}
                onSaveLabels={(next) => {
                  setObisLabels(next);
                  saveStore("obis_labels", next);
                }}
              />
            )}
          </div>
        </main>
      </div>

      <ComPortModal
        open={comModalOpen}
        ports={localPorts}
        selectedPort={selectedComPort}
        loading={scanningPorts}
        webSerialAvailable={isWebSerialSupported()}
        onSelectPort={setSelectedComPort}
        onRefresh={() => refreshLocalPorts(selectedComPort)}
        onConfirmLocalPort={() => {
          setComModalOpen(false);
          if (selectedComPort) {
            const nextCfg = {
              ...config,
              auth_mode: normalizeAuthMode(config.auth_mode),
              com_port: selectedComPort,
            };
            if (comModalPurpose === "txrx_diag") {
              void executeOpticalTxRxDiagnostic(nextCfg);
            } else {
              void executeConnect(nextCfg);
            }
          }
        }}
        onUseWebSerial={() => {
          setComModalOpen(false);
          const nextCfg = {
            ...config,
            auth_mode: normalizeAuthMode(config.auth_mode),
            com_port: "Web Serial",
          };
          if (comModalPurpose === "txrx_diag") {
            void executeOpticalTxRxDiagnostic(nextCfg);
          } else {
            void executeConnect(nextCfg);
          }
        }}
        onCancel={() => setComModalOpen(false)}
      />
    </div>
  );
}
