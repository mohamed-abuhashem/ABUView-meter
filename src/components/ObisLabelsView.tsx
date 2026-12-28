import React, { useMemo, useState } from "react";
import { Plus, Search, Trash2 } from "lucide-react";
import type { MeterInventoryRecord } from "../dlms/constants";

interface ObisLabelsViewProps {
  labels: Record<string, string>;
  inventory: MeterInventoryRecord[];
  onSaveLabels: (next: Record<string, string>) => void;
}

export const ObisLabelsView: React.FC<ObisLabelsViewProps> = ({
  labels,
  inventory,
  onSaveLabels,
}) => {
  const [search, setSearch] = useState("");
  const [obisInput, setObisInput] = useState("");
  const [labelInput, setLabelInput] = useState("");
  const [error, setError] = useState<string | null>(null);

  const entries = useMemo(() => {
    const q = search.trim().toLowerCase();
    return Object.entries(labels)
      .sort(([a], [b]) => a.localeCompare(b))
      .filter(([code, desc]) => {
        if (!q) return true;
        return code.toLowerCase().includes(q) || desc.toLowerCase().includes(q);
      });
  }, [labels, search]);

  const handleSaveEntry = () => {
    const code = obisInput.trim();
    const desc = labelInput.trim();
    if (!code || !desc) {
      setError("Both OBIS Code and Human-Readable Label are required.");
      return;
    }
    setError(null);
    onSaveLabels({ ...labels, [code]: desc });
    setObisInput("");
    setLabelInput("");
  };

  const handleDeleteEntry = (code: string) => {
    const next = { ...labels };
    delete next[code];
    onSaveLabels(next);
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          OBIS Labels & Meter Inventory
        </h1>
        <p className="mt-1 text-sm text-slate-500">
          Manage human-readable OBIS descriptions and inspect meters logged in the local repository.
        </p>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-wrap items-end gap-3 flex-1">
            <div>
              <label className="block text-xs font-semibold text-slate-600">OBIS Code</label>
              <input
                value={obisInput}
                onChange={(e) => setObisInput(e.target.value)}
                placeholder="1.0.32.7.0.255"
                className="mt-1 w-44 rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm focus:border-[#087B89] focus:outline-none"
              />
            </div>
            <div className="flex-1 min-w-[220px]">
              <label className="block text-xs font-semibold text-slate-600">
                Human-Readable Label
              </label>
              <input
                value={labelInput}
                onChange={(e) => setLabelInput(e.target.value)}
                placeholder="Instantaneous Voltage L1"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#087B89] focus:outline-none"
              />
            </div>
            <button
              type="button"
              onClick={handleSaveEntry}
              className="inline-flex items-center gap-2 rounded-lg bg-[#087B89] px-4 py-2 text-sm font-semibold text-white hover:bg-[#066B76] whitespace-nowrap"
            >
              <Plus className="h-4 w-4" />
              Add / Update Label
            </button>
          </div>

          <div className="relative w-64">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter labels..."
              className="w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm focus:border-[#087B89] focus:outline-none"
            />
          </div>
        </div>

        {error && <p className="text-xs font-medium text-rose-600">{error}</p>}

        <div className="max-h-[300px] overflow-auto rounded-lg border border-slate-200">
          <table className="w-full border-collapse text-left text-sm">
            <thead className="sticky top-0 bg-slate-50">
              <tr className="border-b border-slate-200 text-xs font-semibold text-slate-600">
                <th className="px-4 py-2.5">OBIS Code</th>
                <th className="px-4 py-2.5">Human-Readable Name</th>
                <th className="px-4 py-2.5 text-right">Remove</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {entries.map(([code, desc]) => (
                <tr
                  key={code}
                  onClick={() => {
                    setObisInput(code);
                    setLabelInput(desc);
                  }}
                  className="cursor-pointer hover:bg-slate-50"
                >
                  <td className="px-4 py-2 font-mono text-xs text-slate-700 tabular-nums">
                    {code}
                  </td>
                  <td className="px-4 py-2 text-xs font-medium text-slate-800">{desc}</td>
                  <td className="px-4 py-2 text-right">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDeleteEntry(code);
                      }}
                      className="rounded p-1 text-rose-600 hover:bg-rose-50"
                      title="Delete OBIS label"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              Meter Inventory (Phase 3 Foundation)
            </h2>
            <p className="text-xs text-slate-500">
              Automatically logs connected meter serial numbers and endpoints (never stores passwords).
            </p>
          </div>
          <span className="text-xs font-medium text-slate-500 tabular-nums">
            {inventory.length} recorded meter(s)
          </span>
        </div>

        <div className="overflow-x-auto rounded-lg border border-slate-200">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr className="border-b border-slate-200">
                <th className="px-4 py-2.5">Serial Number</th>
                <th className="px-4 py-2.5">Profile / Manufacturer</th>
                <th className="px-4 py-2.5">Interface</th>
                <th className="px-4 py-2.5">Endpoint</th>
                <th className="px-4 py-2.5">Last Connected</th>
                <th className="px-4 py-2.5">Last Reading</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {inventory.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                    No meters recorded yet. Connect and read a meter serial number to populate inventory.
                  </td>
                </tr>
              ) : (
                inventory.map((m) => (
                  <tr key={m.serial_number} className="hover:bg-slate-50">
                    <td className="px-4 py-2 font-mono font-semibold text-slate-900 tabular-nums">
                      {m.serial_number}
                    </td>
                    <td className="px-4 py-2 text-slate-700">{m.manufacturer}</td>
                    <td className="px-4 py-2 text-slate-700">{m.comm_type}</td>
                    <td className="px-4 py-2 font-mono text-slate-600">{m.endpoint}</td>
                    <td className="px-4 py-2 font-mono text-slate-600 tabular-nums">
                      {m.last_connected_at || "N/A"}
                    </td>
                    <td className="px-4 py-2 font-mono text-slate-600 tabular-nums">
                      {m.last_reading_at || "N/A"}
                    </td>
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
