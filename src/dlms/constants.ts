export const APP_NAME = "ABUView Meter Manager";
export const APP_VERSION = "1.10.0";

export type CommMode = "TCP/IP" | "Optical Sonda";
export type OpticalConnectionMode =
  | "Automatic"
  | "IEC Mode E (300 -> 9600)"
  | "Direct DLMS/HDLC (9600)";
export type AuthMode = "NONE" | "LLS";

export function normalizeAuthMode(value: unknown, fallback: AuthMode = "NONE"): AuthMode {
  if (typeof value !== "string") return fallback;
  const upper = value.trim().toUpperCase();
  if (upper === "NONE") return "NONE";
  if (upper === "LLS" || upper === "LOW" || upper.startsWith("LLS ") || upper.startsWith("LOW ")) {
    return "LLS";
  }
  return fallback;
}

export function parseStrictAuthMode(value: unknown): AuthMode {
  if (typeof value === "string") {
    const upper = value.trim().toUpperCase();
    if (upper === "NONE") return "NONE";
    if (upper === "LLS" || upper === "LOW" || upper.startsWith("LLS ") || upper.startsWith("LOW ")) {
      return "LLS";
    }
  }
  throw new Error(
    `Unsupported DLMS authentication mode "${String(value ?? "")}". Expected NONE or LLS (LOW).`
  );
}
export type ProfileKey = "AUTO" | "QUILL" | "EDMI" | "ISKRA" | "GENERIC";
export type EventLevel = "INFO" | "WARNING" | "ERROR";

export const OPTICAL_MODES: OpticalConnectionMode[] = [
  "Automatic",
  "IEC Mode E (300 -> 9600)",
  "Direct DLMS/HDLC (9600)",
];

export interface CommEvent {
  id: string;
  timestamp: string;
  stage: string;
  level: EventLevel;
  message: string;
}

export interface MeterProfile {
  key: Exclude<ProfileKey, "AUTO">;
  manufacturer: string;
  model: string;
  iecPrefixes: string[];
  defaultStartBaud: number;
  defaultClientAddr: number;
  defaultServerAddr: number;
  defaultAuth: AuthMode;
  notes: string;
}

export interface CosemObjectEntry {
  class_id: number;
  version: number;
  logical_name: string;
  rights?: unknown;
}

export interface BatchConfigItem {
  name: string;
  class_id: number;
  logical_name: string;
  attribute: number;
  scale?: number;
  unit?: string;
}

export interface BatchReadValue {
  raw: string;
  formatted: string;
  status: string;
  dataType?: string;
}

export type ProfileReadMode = "all" | "time" | "entry";

export interface ProfileGenericState {
  obis: string;
  readMode?: ProfileReadMode;
  fromTime?: string;
  toTime?: string;
  fromEntry?: string;
  toEntry?: string;
  limit: string;
  capturePeriodSec?: number | null;
  entriesInUse?: number | null;
  profileEntries?: number | null;
  headers: string[];
  raw_obis: string[];
  rows: string[][];
  status: string;
}

export const DLMS_UNIT_LABELS: Record<number, string> = {
  1: "yr",
  2: "mo",
  3: "wk",
  4: "d",
  5: "h",
  6: "min",
  7: "s",
  27: "W",
  28: "VA",
  29: "var",
  30: "Wh",
  31: "VAh",
  32: "varh",
  33: "A",
  34: "C",
  35: "V",
  44: "Hz",
  56: "%",
  64: "°",
  254: "",
  255: "",
};

export type CommInterfaceType = "WRAPPER" | "HDLC";
export type DlmsStandard = "DLMS";
export type ConfigAuthLevel = "NONE" | "LOW" | "HIGH";

export interface HlsSecurityKeys {
  gak: string;
  guek: string;
  kek: string;
}

export interface ConnectionConfig {
  conn_mode: CommMode;
  ip: string;
  port: number;
  com_port: string;
  optical_mode: OpticalConnectionMode;
  start_baud: number;
  direct_baud: number;
  use_iec_handshake: boolean;
  server_physical_address: number;
  com_delay_ms: number;
  overtime_ms: number;
  post_ack_delay_ms: number;
  client_address: number;
  server_address: number;
  auth_mode: AuthMode;
  interface_type?: CommInterfaceType;
  standard?: DlmsStandard;
  auth_level?: ConfigAuthLevel;
  use_logical_name?: boolean;
  active_comm_profile_id?: string;
  timeout: number;
  retries: number;
  selected_profile_key: ProfileKey;
  last_successful_com_port?: string;
  last_successful_optical_mode?: Exclude<OpticalConnectionMode, "Automatic"> | "";
}

export interface MeterInventoryRecord {
  serial_number: string;
  manufacturer: string;
  comm_type: CommMode;
  endpoint: string;
  last_connected_at: string | null;
  last_reading_at: string | null;
  updated_at: string;
}

export const DEFAULT_CONNECTION_CONFIG: ConnectionConfig = {
  conn_mode: "TCP/IP",
  ip: "",
  port: 4059,
  com_port: "COM6",
  optical_mode: "Automatic",
  start_baud: 300,
  direct_baud: 9600,
  use_iec_handshake: true,
  server_physical_address: 0,
  com_delay_ms: 300,
  overtime_ms: 2000,
  post_ack_delay_ms: 250,
  client_address: 16,
  server_address: 1,
  auth_mode: "NONE",
  interface_type: "WRAPPER",
  standard: "DLMS",
  auth_level: "NONE",
  use_logical_name: true,
  active_comm_profile_id: "preset-abuview-default",
  timeout: 20,
  retries: 1,
  selected_profile_key: "AUTO",
  last_successful_com_port: "",
  last_successful_optical_mode: "",
};

export const IEC_BAUD_MAP: Record<string, number> = {
  "0": 300,
  "1": 600,
  "2": 1200,
  "3": 2400,
  "4": 4800,
  "5": 9600,
  "6": 19200,
};

export const CLASS_NAMES: Record<number, string> = {
  1: "Data",
  3: "Register",
  4: "Extended Register",
  5: "Demand Register",
  7: "Profile Generic",
  8: "Clock",
  9: "Script Table",
  11: "Special Days",
  15: "Association LN",
  17: "SAP Assignment",
  18: "Image Transfer",
  20: "Activity Calendar",
  21: "Register Monitor",
  22: "Single Action Schedule",
  23: "IEC HDLC Setup",
  29: "Auto Connect",
  40: "Push Setup",
  41: "TCP-UDP Setup",
  42: "IPv4 Setup",
  45: "GPRS Modem Setup",
  64: "Security Setup",
  70: "Disconnect Control",
  71: "Limiter",
};

export const METER_PROFILES: Record<Exclude<ProfileKey, "AUTO">, MeterProfile> = {
  QUILL: {
    key: "QUILL",
    manufacturer: "QUILL / Holley",
    model: "Three-Phase Prepaid Smart Meter",
    iecPrefixes: ["/HLY", "/QUL"],
    defaultStartBaud: 300,
    defaultClientAddr: 16,
    defaultServerAddr: 1,
    defaultAuth: "NONE",
    notes: "Primary profile: IEC Mode E 300 7E1 -> 9600 8N1 HDLC / TCP Wrapper.",
  },
  EDMI: {
    key: "EDMI",
    manufacturer: "EDMI",
    model: "DLMS Smart Meter (Phase 2 Template)",
    iecPrefixes: ["/EDM"],
    defaultStartBaud: 300,
    defaultClientAddr: 16,
    defaultServerAddr: 1,
    defaultAuth: "NONE",
    notes: "Template profile for EDMI-specific OBIS & scaling verification.",
  },
  ISKRA: {
    key: "ISKRA",
    manufacturer: "Iskraemeco",
    model: "DLMS Smart Meter (Phase 2 Template)",
    iecPrefixes: ["/ISK"],
    defaultStartBaud: 300,
    defaultClientAddr: 16,
    defaultServerAddr: 1,
    defaultAuth: "NONE",
    notes: "Template profile for Iskra-specific OBIS & scaling verification.",
  },
  GENERIC: {
    key: "GENERIC",
    manufacturer: "Generic DLMS/COSEM",
    model: "Standard IEC 62056 / DLMS",
    iecPrefixes: [],
    defaultStartBaud: 300,
    defaultClientAddr: 16,
    defaultServerAddr: 1,
    defaultAuth: "NONE",
    notes: "Generic read-only DLMS profile.",
  },
};

export function identifyMeterProfileFromBanner(
  bannerText: string
): Exclude<ProfileKey, "AUTO"> | null {
  const upper = (bannerText || "").trim().toUpperCase();
  if (!upper) return null;
  for (const profile of Object.values(METER_PROFILES)) {
    for (const prefix of profile.iecPrefixes) {
      if (upper.startsWith(prefix.toUpperCase())) {
        return profile.key;
      }
    }
  }
  return null;
}

export const DEFAULT_OBIS_LABELS: Record<string, string> = {
  "0.0.1.0.0.255": "Clock",
  "0.0.20.0.0.255": "IEC Local Port Setup",
  "0.0.22.0.0.255": "IEC HDLC Setup",
  "0.0.96.1.0.255": "Serial Number",
  "0.0.96.1.1.255": "Device ID 2",
  "0.0.96.10.1.255": "Energy profile status",
  "0.0.96.10.2.255": "Power quality profile status",
  "0.0.96.10.6.255": "Meter Account State",
  "0.0.96.10.7.255": "Energy profile status",
  "0.0.133.139.0.255": "Complete LCD Test",
  "1.0.0.2.0.255": "Firmware Version",
  "1.0.0.9.1.255": "Local Time",
  "1.0.0.9.2.255": "Local Date",
  "1.0.128.152.0.255": "Meter Constant",
  "1.0.135.129.12.255": "Meter Mode",
  "1.0.136.100.0.255": "Current Tariff Type",

  "1.0.98.1.0.255": "Monthly Billing Profile",
  "1.0.98.2.0.255": "Daily Billing Profile",
  "0.0.98.1.0.255": "Billing Profile 1",
  "0.0.98.2.0.255": "Billing Profile 2",
  "1.0.98.1.1.255": "Daily Billing Profile (Alt)",
  "1.0.99.1.0.255": "Load Profile 1 (Energy Profile)",
  "1.0.99.2.0.255": "Load Profile 2 (Power Quality Profile)",
  "1.0.99.3.0.255": "Daily Billing Load Profile",
  "0.0.99.1.0.255": "Load Profile 1 (Standard)",
  "0.0.99.98.0.255": "Standard Event Log",
  "0.0.99.98.1.255": "Fraud / Tamper Event Log",
  "0.0.99.98.2.255": "Power Quality Event Log",

  "1.0.15.24.0.255": "Average active power",
  "1.0.1.24.0.255": "Average active import power",
  "1.0.2.24.0.255": "Average active export power",
  "1.0.16.24.0.255": "Average reactive power",
  "1.0.3.24.0.255": "Average reactive import power",
  "1.0.4.24.0.255": "Average reactive export power",
  "1.0.9.24.0.255": "Average apparent import power",
  "1.0.10.24.0.255": "Average apparent export power",
  "1.0.32.24.0.255": "Average voltage L1",
  "1.0.52.24.0.255": "Average voltage L2 (PP)",
  "1.0.72.24.0.255": "Average voltage L3 (PP)",
  "1.0.32.26.0.255": "Max voltage L1",
  "1.0.52.26.0.255": "Max voltage L2 (PP)",
  "1.0.72.26.0.255": "Max voltage L3 (PP)",
  "1.0.32.23.0.255": "Min voltage L1",
  "1.0.52.23.0.255": "Min voltage L2 (PP)",
  "1.0.72.23.0.255": "Min voltage L3 (PP)",
  "1.0.31.24.0.255": "Average current L1",
  "1.0.51.24.0.255": "Average current L2 (PP)",
  "1.0.71.24.0.255": "Average current L3 (PP)",
  "1.0.91.24.0.255": "Average current N",
  "1.0.13.24.0.255": "Average power factor all phase",
  "1.0.33.24.0.255": "Average power factor L1",
  "1.0.53.24.0.255": "Average power factor L2",
  "1.0.73.24.0.255": "Average power factor L3",

  "1.0.15.8.0.255": "Active Energy (A1) Total",
  "1.0.15.8.1.255": "Active Energy (A1) T1",
  "1.0.15.8.2.255": "Active Energy (A1) T2",
  "1.0.15.8.3.255": "Active Energy (A1) T3",
  "1.0.15.8.4.255": "Active Energy (A1) T4",
  "1.0.1.8.0.255": "Active energy import (+A)",
  "1.0.1.8.1.255": "Active Energy Import (+A) T1",
  "1.0.1.8.2.255": "Active Energy Import (+A) T2",
  "1.0.1.8.3.255": "Active Energy Import (+A) T3",
  "1.0.2.8.0.255": "Active energy export (-A)",
  "1.0.3.8.0.255": "Reactive energy import (+R)",
  "1.0.4.8.0.255": "Reactive energy export (-R)",
  "1.0.9.8.0.255": "Apparent Energy Import (+E)",
  "1.0.10.8.0.255": "Apparent Energy Export (-E)",
  "1.0.1.5.0.255": "Active demand import (+P)",
  "1.0.2.5.0.255": "Active demand export (-P)",
  "1.0.1.4.0.255": "Active demand import (+P)",
  "1.0.21.8.0.255": "Active Energy Import (+A) L1",
  "1.0.41.8.0.255": "Active Energy Import (+A) L2",
  "1.0.61.8.0.255": "Active Energy Import (+A) L3",
  "1.0.22.8.0.255": "Active Energy Export (-A) L1",
  "1.0.42.8.0.255": "Active Energy Export (-A) L2",
  "1.0.62.8.0.255": "Active Energy Export (-A) L3",

  "1.0.32.7.0.255": "Instantaneous Voltage L1",
  "1.0.52.7.0.255": "Instantaneous Voltage L2",
  "1.0.72.7.0.255": "Instantaneous Voltage L3",
  "1.0.31.7.0.255": "Instantaneous Current L1",
  "1.0.51.7.0.255": "Instantaneous Current L2",
  "1.0.71.7.0.255": "Instantaneous Current L3",
  "1.0.91.7.0.255": "Current N",
  "1.0.1.7.0.255": "Active Import Power (+P)",
  "1.0.2.7.0.255": "Active Export Power (-P)",
  "1.0.3.7.0.255": "Reactive Import Power (+Q)",
  "1.0.4.7.0.255": "Reactive Export Power (-Q)",
  "1.0.9.7.0.255": "Apparent Import Power (+S)",
  "1.0.10.7.0.255": "Apparent Export Power (-S)",
  "1.0.21.7.0.255": "Active Import Power (+P) L1",
  "1.0.41.7.0.255": "Active Import Power (+P) L2",
  "1.0.61.7.0.255": "Active Import Power (+P) L3",
  "1.0.33.7.0.255": "Power Factor L1",
  "1.0.53.7.0.255": "Power Factor L2",
  "1.0.73.7.0.255": "Power Factor L3",
  "1.0.13.7.0.255": "Power Factor Total",
  "1.0.14.7.0.255": "Frequency",
  "1.0.81.7.10.255": "Voltage Angle L1-L2",
  "1.0.81.7.21.255": "Voltage Angle L2-L3",
  "1.0.81.7.20.255": "Voltage Angle L3-L1",
  "1.0.81.7.40.255": "Voltage and current angle of L1",
  "1.0.81.7.51.255": "Voltage and current angle of L2",
  "1.0.81.7.62.255": "Voltage and current angle of L3",

  "1.0.32.32.0.255": "Voltage Sags L1",
  "1.0.32.36.0.255": "Voltage Swells L1",
  "1.0.52.32.0.255": "Voltage Sags L2",
  "1.0.52.36.0.255": "Voltage Swells L2",
  "1.0.72.32.0.255": "Voltage Sags L3",
  "1.0.72.36.0.255": "Voltage Swells L3",

  "1.0.1.6.0.255": "Max Demand Active Import (+P)",
  "1.0.136.100.1.255": "Max Tariff Levels (kWh)",
  "1.0.136.100.2.255": "Max Tariff Levels (EGP)",
  "1.0.140.129.0.255": "Remaining Balance",
  "1.0.140.129.3.255": "Remaining Energy",
  "1.0.0.29.0.255": "Money Used (Current Period)",
  "1.0.1.29.0.255": "kWh Used (Current Period)",
  "1.0.2.29.0.255": "kVAh Used (Current Period)",
  "1.0.0.29.1.255": "Money Used (Last Period)",
  "1.0.1.29.1.255": "kWh Used (Last Period)",
  "1.0.1.35.0.255": "Power Limit",
  "1.0.1.35.1.255": "Money Limit",
  "1.0.129.129.7.255": "Charging Times Count",
  "1.0.129.129.6.255": "Total Charging Lifespan",
  "1.0.129.129.8.255": "Last Charging Date",
  "1.0.136.100.6.255": "Card Acceptance Count",
  "1.0.136.100.7.255": "Card Rejection Count",
  "1.0.134.129.4.255": "Emergency Credit Limit",
  "1.0.136.100.8.255": "Friendly Max Limit",
  "1.0.136.100.9.255": "Friendly Used Count",
};

export const DEFAULT_METER_INFO: BatchConfigItem[] = [
  { name: "Device ID 1: Serial Number", class_id: 1, logical_name: "0.0.96.1.0.255", attribute: 2 },
  { name: "Local Date", class_id: 1, logical_name: "1.0.0.9.2.255", attribute: 2 },
  { name: "Local Time", class_id: 1, logical_name: "1.0.0.9.1.255", attribute: 2 },
  { name: "Meter Constant", class_id: 1, logical_name: "1.0.128.152.0.255", attribute: 2 },
  { name: "Meter Account State", class_id: 1, logical_name: "0.0.96.10.6.255", attribute: 2 },
  { name: "Meter Mode", class_id: 1, logical_name: "1.0.135.129.12.255", attribute: 2 },
  { name: "Current Tariff Type", class_id: 1, logical_name: "1.0.136.100.0.255", attribute: 2 },
];

export const DEFAULT_BILLING_ITEMS: BatchConfigItem[] = [
  { name: "Active Energy Import (+A)", class_id: 3, logical_name: "1.0.1.8.0.255", attribute: 2, scale: 0.01, unit: "kWh" },
  { name: "Active Energy Export (-A)", class_id: 3, logical_name: "1.0.2.8.0.255", attribute: 2, scale: 0.01, unit: "kWh" },
  { name: "Reactive Energy Import (+R)", class_id: 3, logical_name: "1.0.3.8.0.255", attribute: 2, scale: 0.01, unit: "kvarh" },
  { name: "Reactive Energy Export (-R)", class_id: 3, logical_name: "1.0.4.8.0.255", attribute: 2, scale: 0.01, unit: "kvarh" },
  { name: "Meter Remaining Energy", class_id: 3, logical_name: "1.0.140.129.3.255", attribute: 2, scale: 0.01, unit: "kWh" },
  { name: "Money Used (Current Period)", class_id: 3, logical_name: "1.0.0.29.0.255", attribute: 2, scale: 0.01, unit: "EGP" },
  { name: "kWh Used (Current Period)", class_id: 3, logical_name: "1.0.1.29.0.255", attribute: 2, scale: 0.01, unit: "kWh" },
  { name: "Money Used (Last Period)", class_id: 3, logical_name: "1.0.0.29.1.255", attribute: 2, scale: 0.01, unit: "EGP" },
  { name: "kWh Used (Last Period)", class_id: 3, logical_name: "1.0.1.29.1.255", attribute: 2, scale: 0.01, unit: "kWh" },
  { name: "Number of Charging Times", class_id: 1, logical_name: "1.0.129.129.7.255", attribute: 2, scale: 1.0, unit: "" },
  { name: "Last Charging Date", class_id: 1, logical_name: "1.0.129.129.8.255", attribute: 2, scale: 1.0, unit: "" },
  { name: "Emergency Credit Limit", class_id: 3, logical_name: "1.0.134.129.4.255", attribute: 2, scale: 0.01, unit: "EGP" },
];

export const DEFAULT_MEASUREMENTS: BatchConfigItem[] = [
  { name: "Instantaneous Voltage L1", class_id: 3, logical_name: "1.0.32.7.0.255", attribute: 2, scale: 0.1, unit: "V" },
  { name: "Instantaneous Voltage L2", class_id: 3, logical_name: "1.0.52.7.0.255", attribute: 2, scale: 0.1, unit: "V" },
  { name: "Instantaneous Voltage L3", class_id: 3, logical_name: "1.0.72.7.0.255", attribute: 2, scale: 0.1, unit: "V" },
  { name: "Instantaneous Current L1", class_id: 3, logical_name: "1.0.31.7.0.255", attribute: 2, scale: 0.01, unit: "A" },
  { name: "Instantaneous Current L2", class_id: 3, logical_name: "1.0.51.7.0.255", attribute: 2, scale: 0.01, unit: "A" },
  { name: "Instantaneous Current L3", class_id: 3, logical_name: "1.0.71.7.0.255", attribute: 2, scale: 0.01, unit: "A" },
  { name: "Current N", class_id: 3, logical_name: "1.0.91.7.0.255", attribute: 2, scale: 0.01, unit: "A" },
  { name: "Instantaneous Active Import Power (+P)", class_id: 3, logical_name: "1.0.1.7.0.255", attribute: 2, scale: 1.0, unit: "W" },
  { name: "Instantaneous Reactive Import Power (+Q)", class_id: 3, logical_name: "1.0.3.7.0.255", attribute: 2, scale: 1.0, unit: "var" },
  { name: "Instantaneous Apparent Import Power (+S)", class_id: 3, logical_name: "1.0.9.7.0.255", attribute: 2, scale: 1.0, unit: "VA" },
  { name: "Instantaneous Power Factor Total", class_id: 3, logical_name: "1.0.13.7.0.255", attribute: 2, scale: 0.001, unit: "" },
  { name: "Frequency", class_id: 3, logical_name: "1.0.14.7.0.255", attribute: 2, scale: 0.01, unit: "Hz" },
  { name: "Voltage Sags L1", class_id: 3, logical_name: "1.0.32.32.0.255", attribute: 2, scale: 1.0, unit: "" },
  { name: "Voltage Swells L1", class_id: 3, logical_name: "1.0.32.36.0.255", attribute: 2, scale: 1.0, unit: "" },
];
