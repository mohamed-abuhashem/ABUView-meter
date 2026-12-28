import React, { useState } from "react";
import { Download, Pencil, Play, Plus, RefreshCw, Trash2, X } from "lucide-react";
import type { BatchConfigItem, BatchReadValue } from "../dlms/constants";

interface BatchTableViewProps {
  title: string;
  description: string;
  topBannerLabel?: string;
  topBannerValue?: string;
  topBannerTone?: "muted" | "success" | "warning" | "error";
  topBannerActionLabel?: string;
  onTopBannerRead?: () => void;
  items: BatchConfigItem[];
  defaultItems?: BatchConfigItem[];
  values: Record<string, BatchReadValue>;
  busy: boolean;
  connected: boolean;
  useScale: boolean;
  resolveLabel: (obis: string) => string;
  onReadItems: (items: BatchConfigItem[]) => void;
  onSaveConfig: (items: BatchConfigItem[]) => void;
  onExportCsv: () => void;
}

export const BatchTableView: React.FC<BatchTableViewProps> = ({
  title,
  description,
  topBannerLabel,
  topBannerValue = "N/A",
  topBannerTone = "muted",
  topBannerActionLabel,
  onTopBannerRead,
  items,
  defaultItems,
  values,
  busy,
  connected,
  useScale,
  resolveLabel,
  onReadItems,
  onSaveConfig,
  onExportCsv,
}) => {
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [draftItems, setDraftItems] = useState<BatchConfigItem[]>([]);
  const [editIdx, setEditIdx] = useState<number | null>(null);
  const [formName, setFormName] = useState("");
  const [formClass, setFormClass] = useState("3");
  const [formObis, setFormObis] = useState("");
  const [formAttr, setFormAttr] = useState("2");
  const [formScale, setFormScale] = useState("1");
  const [formUnit, setFormUnit] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  const openEditor = () => {
    setDraftItems(items.map((item) => ({ ...item })));
    setEditIdx(null);
    setFormName("");
    setFormClass(useScale ? "3" : "1");
    setFormObis("");
    setFormAttr("2");
    setFormScale("1");
    setFormUnit("");
    setFormError(null);
    setEditorOpen(true);
  };

  const selectDraftRow = (idx: number) => {
    const row = draftItems[idx];
    setEditIdx(idx);
    setFormName(row.name || "");
    setFormClass(String(row.class_id ?? 1));
    setFormObis(row.logical_name || "");
    setFormAttr(String(row.attribute ?? 2));
    setFormScale(String(row.scale ?? 1));
    setFormUnit(row.unit || "");
    setFormError(null);
  };

  const handleUpsertDraft = () => {
    const obis = formObis.trim();
    if (!obis) {
      setFormError("OBIS code is required.");
      return;
    }
    const cid = Number(formClass.trim());
    const attr = Number(formAttr.trim());
    const scale = Number(formScale.trim() || "1");
    if (!Number.isInteger(cid) || cid < 1 || !Number.isInteger(attr) || attr < 1) {
      setFormError("Class ID and Attribute must be positive integers.");
      return;
    }
    if (useScale && !Number.isFinite(scale)) {
      setFormError("Scale must be a valid number.");
      return;
    }

    const nextItem: BatchConfigItem = {
      name: formName.trim() || resolveLabel(obis),
      class_id: cid,
      logical_name: obis,
      attribute: attr,
      ...(useScale ? { scale, unit: formUnit.trim() } : {}),
    };

    if (editIdx !== null) {
      const copy = [...draftItems];
      copy[editIdx] = nextItem;
      setDraftItems(copy);
    } else {
      setDraftItems([...draftItems, nextItem]);
    }
    setEditIdx(null);
    setFormName("");
    setFormObis("");
    setFormError(null);
  };

  const handleDeleteDraft = (idx: number) => {
    const copy = draftItems.filter((_, i) => i !== idx);
    setDraftItems(copy);
    if (editIdx === idx) {
      setEditIdx(null);
      setFormName("");
      setFormObis("");
    }
  };

  const handleReadSelected = () => {
    if (selectedIndex === null || !items[selectedIndex]) return;
    onReadItems([items[selectedIndex]]);
  };

  const topColorClass =
    topBannerTone === "success"
      ? "text-emerald-400"
      : topBannerTone === "error"
      ? "text-rose-400"
      : topBannerTone === "warning"
      ? "text-amber-300"
      : "text-slate-200";

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">{title}</h1>
        <p className="mt-1 text-sm text-slate-500">{description}</p>
      </div>

      {topBannerLabel && onTopBannerRead && (
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white px-5 py-4">
          <div className="flex flex-1 flex-wrap items-center gap-4 min-w-[260px]">
            <span className="text-sm font-semibold text-slate-700 whitespace-nowrap">
              {topBannerLabel}
            </span>
            <div className="flex-1 min-w-[200px] rounded-lg border border-slate-800 bg-slate-900 px-4 py-2 font-mono text-sm font-semibold tabular-nums">
              <span className={topColorClass}>{topBannerValue}</span>
            </div>
          </div>
          <button
            type="button"
            disabled={busy || !connected}
            onClick={onTopBannerRead}
            className="inline-flex items-center gap-2 rounded-lg bg-[#087B89] px-4 py-2 text-sm font-semibold text-white transition hover:bg-[#066B76] disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Play className="h-4 w-4" />
            {topBannerActionLabel}
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy || !connected || selectedIndex === null}
            onClick={handleReadSelected}
            className="inline-flex items-center gap-2 rounded-lg bg-[#087B89] px-4 py-2 text-sm font-semibold text-white transition hover:bg-[#066B76] disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Play className="h-4 w-4" />
            Read Selected
          </button>
          <button
            type="button"
            disabled={busy || !connected || items.length === 0}
            onClick={() => onReadItems(items)}
            className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-4 w-4 ${busy ? "animate-spin" : ""}`} />
            Read All
          </button>
          <button
            type="button"
            onClick={openEditor}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            <Pencil className="h-4 w-4" />
            Edit / Add OBIS
          </button>
        </div>

        <button
          type="button"
          onClick={onExportCsv}
          className="inline-flex items-center gap-2 rounded-lg bg-slate-800 px-4 py-2 text-sm font-semibold text-white transition hover:bg-slate-900 whitespace-nowrap shrink-0"
        >
          <Download className="h-4 w-4" />
          Export CSV
        </button>
      </div>

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                <th className="px-4 py-3">Parameter</th>
                <th className="px-4 py-3">OBIS Code</th>
                <th className="px-4 py-3 text-center">Class / Attr</th>
                <th className="px-4 py-3 text-right">Raw Value</th>
                <th className="px-4 py-3 text-right">Value</th>
                <th className="px-4 py-3">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-sm text-slate-500">
                    No OBIS parameters configured. Click "Edit / Add OBIS" to add entries.
                  </td>
                </tr>
              ) : (
                items.map((cfg, idx) => {
                  const val = values[cfg.logical_name];
                  const isSelected = selectedIndex === idx;
                  const statusText = val?.status || "Not Read";
                  const statusColor =
                    statusText === "OK"
                      ? "text-emerald-700 font-medium"
                      : statusText === "Reading..."
                      ? "text-amber-600 font-medium"
                      : statusText === "Not Read"
                      ? "text-slate-400"
                      : "text-rose-600 font-medium";

                  return (
                    <tr
                      key={`${cfg.logical_name}-${idx}`}
                      onClick={() => setSelectedIndex(idx)}
                      className={`cursor-pointer transition-colors ${
                        isSelected ? "bg-[#E5F2F3]" : "hover:bg-slate-50"
                      }`}
                    >
                      <td className="px-4 py-2.5 font-medium text-slate-800">
                        {cfg.name || resolveLabel(cfg.logical_name)}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-xs text-slate-600 tabular-nums">
                        {cfg.logical_name}
                      </td>
                      <td className="px-4 py-2.5 text-center font-mono text-xs text-slate-600 tabular-nums">
                        {cfg.class_id} / {cfg.attribute}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono text-xs text-slate-500 tabular-nums">
                        {val?.raw ?? "-"}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono text-sm font-semibold text-slate-900 tabular-nums">
                        {val?.formatted ?? "-"}
                      </td>
                      <td className={`px-4 py-2.5 text-xs ${statusColor}`}>{statusText}</td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {editorOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-4xl rounded-xl border border-slate-200 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <h2 className="text-base font-bold text-slate-900">Edit {title} OBIS List</h2>
              <button
                type="button"
                onClick={() => setEditorOpen(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="max-h-[320px] overflow-y-auto border-b border-slate-200">
              <table className="w-full border-collapse text-left text-xs">
                <thead className="sticky top-0 bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-4 py-2.5">Parameter</th>
                    <th className="px-4 py-2.5">Class</th>
                    <th className="px-4 py-2.5">OBIS</th>
                    <th className="px-4 py-2.5">Attr</th>
                    {useScale && <th className="px-4 py-2.5">Scale</th>}
                    {useScale && <th className="px-4 py-2.5">Unit</th>}
                    <th className="px-4 py-2.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {draftItems.map((row, idx) => (
                    <tr
                      key={`${row.logical_name}-${idx}`}
                      onClick={() => selectDraftRow(idx)}
                      className={`cursor-pointer ${
                        editIdx === idx ? "bg-[#E5F2F3]" : "hover:bg-slate-50"
                      }`}
                    >
                      <td className="px-4 py-2 font-medium text-slate-800">{row.name}</td>
                      <td className="px-4 py-2 font-mono">{row.class_id}</td>
                      <td className="px-4 py-2 font-mono">{row.logical_name}</td>
                      <td className="px-4 py-2 font-mono">{row.attribute}</td>
                      {useScale && <td className="px-4 py-2 font-mono">{row.scale ?? 1}</td>}
                      {useScale && <td className="px-4 py-2">{row.unit || "-"}</td>}
                      <td className="px-4 py-2 text-right">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDeleteDraft(idx);
                          }}
                          className="rounded p-1 text-rose-600 hover:bg-rose-50"
                          title="Delete row"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="space-y-3 p-6">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-6">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-600">Parameter Name</label>
                  <input
                    value={formName}
                    onChange={(e) => setFormName(e.target.value)}
                    placeholder="Auto from OBIS if empty"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm focus:border-[#087B89] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600">Class ID</label>
                  <input
                    value={formClass}
                    onChange={(e) => setFormClass(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-sm focus:border-[#087B89] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600">OBIS Code</label>
                  <input
                    value={formObis}
                    onChange={(e) => setFormObis(e.target.value)}
                    placeholder="1.0.32.7.0.255"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-sm focus:border-[#087B89] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600">Attr</label>
                  <input
                    value={formAttr}
                    onChange={(e) => setFormAttr(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-sm focus:border-[#087B89] focus:outline-none"
                  />
                </div>
                {useScale && (
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-xs font-semibold text-slate-600">Scale</label>
                      <input
                        value={formScale}
                        onChange={(e) => setFormScale(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 font-mono text-sm focus:border-[#087B89] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-600">Unit</label>
                      <input
                        value={formUnit}
                        onChange={(e) => setFormUnit(e.target.value)}
                        placeholder="V"
                        className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm focus:border-[#087B89] focus:outline-none"
                      />
                    </div>
                  </div>
                )}
              </div>

              {formError && <p className="text-xs font-medium text-rose-600">{formError}</p>}

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleUpsertDraft}
                    className="inline-flex items-center gap-2 rounded-lg bg-[#087B89] px-4 py-2 text-sm font-semibold text-white hover:bg-[#066B76]"
                  >
                    <Plus className="h-4 w-4" />
                    {editIdx !== null ? "Update Row" : "Add Row"}
                  </button>
                  {defaultItems && defaultItems.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setDraftItems(defaultItems.map((d) => ({ ...d })));
                        setEditIdx(null);
                        setFormError(null);
                      }}
                      className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      Restore Defaults
                    </button>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setEditorOpen(false)}
                    className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onSaveConfig(draftItems);
                      setEditorOpen(false);
                    }}
                    className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700"
                  >
                    Save & Close
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
