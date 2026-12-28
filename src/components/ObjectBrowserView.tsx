import React, { useMemo, useRef, useState } from "react";
import { Play, RefreshCw, Search, Upload } from "lucide-react";
import { CLASS_NAMES, type CosemObjectEntry } from "../dlms/constants";
import { parseCosemAccessRights } from "../dlms/codec";

interface ObjectBrowserViewProps {
  objects: CosemObjectEntry[];
  busy: boolean;
  connected: boolean;
  resolveLabel: (obis: string) => string;
  onReloadLocalCatalog: () => void;
  onImportCatalog: (objects: CosemObjectEntry[]) => void;
  onReadAttributeDetailed: (
    obj: CosemObjectEntry,
    attrIndex: number
  ) => Promise<{
    outputText: string;
    tone: "success" | "error";
  }>;
}

export const ObjectBrowserView: React.FC<ObjectBrowserViewProps> = ({
  objects,
  busy,
  connected,
  resolveLabel,
  onReloadLocalCatalog,
  onImportCatalog,
  onReadAttributeDetailed,
}) => {
  const [search, setSearch] = useState("");
  const [selectedObj, setSelectedObj] = useState<CosemObjectEntry | null>(null);
  const [attrIndex, setAttrIndex] = useState("2");
  const [resultText, setResultText] = useState(
    "Select an object above, choose an attribute (e.g., 2), and click Read Attribute."
  );
  const [resultTone, setResultTone] = useState<"muted" | "success" | "warning" | "error">("muted");
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return objects;
    return objects.filter((obj) => {
      const cid = String(obj.class_id);
      const cname = (CLASS_NAMES[obj.class_id] || "").toLowerCase();
      const ln = (obj.logical_name || "").toLowerCase();
      const label = resolveLabel(obj.logical_name).toLowerCase();
      return cid.includes(q) || cname.includes(q) || ln.includes(q) || label.includes(q);
    });
  }, [objects, search, resolveLabel]);

  const accessRights = useMemo(
    () => (selectedObj ? parseCosemAccessRights(selectedObj.rights) : { attributes: [], methods: [] }),
    [selectedObj]
  );

  const attributeOptions = useMemo(() => {
    const baseIds = accessRights.attributes.map((a) => a.id);
    const merged = Array.from(new Set([...baseIds, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]));
    merged.sort((a, b) => a - b);
    return merged;
  }, [accessRights.attributes]);

  const selectedShortName =
    selectedObj && "base_name" in selectedObj && typeof (selectedObj as { base_name?: unknown }).base_name === "number"
      ? `0x${((selectedObj as { base_name: number }).base_name & 0xffff).toString(16).toUpperCase().padStart(4, "0")}`
      : null;

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (!Array.isArray(parsed)) {
        throw new Error("Catalog JSON must be an array of COSEM objects.");
      }
      const valid = parsed.filter(
        (item) =>
          item &&
          typeof item === "object" &&
          Number.isFinite(Number(item.class_id)) &&
          typeof item.logical_name === "string"
      );
      onImportCatalog(valid);
      setResultText(`Imported ${valid.length} COSEM objects from ${file.name}.`);
      setResultTone("success");
    } catch (err) {
      setResultText(`Import failed: ${(err as Error).message}`);
      setResultTone("error");
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handleRead = async () => {
    if (!selectedObj) return;
    const attr = Number(attrIndex);
    if (!Number.isInteger(attr) || attr < 1) {
      setResultText("Attribute index must be a positive integer.");
      setResultTone("error");
      return;
    }
    setResultText(`Reading Class ${selectedObj.class_id} / ${selectedObj.logical_name} / Attr ${attr}...`);
    setResultTone("warning");
    const res = await onReadAttributeDetailed(selectedObj, attr);
    setResultText(res.outputText);
    setResultTone(res.tone);
  };

  const toneClass =
    resultTone === "success"
      ? "text-emerald-400"
      : resultTone === "error"
      ? "text-rose-400"
      : resultTone === "warning"
      ? "text-amber-300"
      : "text-slate-300";

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">Object Browser</h1>
        <p className="mt-1 text-sm text-slate-500">
          Browse discovered COSEM objects, inspect attribute and method access rights, and verify data types, raw values, and scalers.
        </p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4">
        <div className="relative flex-1 min-w-[240px]">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by OBIS, human name, Class ID, or class name..."
            className="w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm focus:border-[#087B89] focus:outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-slate-500 tabular-nums">
            Showing {filtered.length} of {objects.length} objects
          </span>
          <button
            type="button"
            onClick={onReloadLocalCatalog}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Reload Local Catalog
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-2 rounded-lg bg-[#087B89] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#066B76] whitespace-nowrap"
          >
            <Upload className="h-3.5 w-3.5" />
            Import JSON Catalog
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            onChange={handleImportFile}
            className="hidden"
          />
        </div>
      </div>

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <div className="max-h-[320px] overflow-auto">
          <table className="w-full border-collapse text-left text-sm">
            <thead className="sticky top-0 bg-slate-50">
              <tr className="border-b border-slate-200 text-xs font-semibold text-slate-600">
                <th className="px-4 py-2.5">Class ID</th>
                <th className="px-4 py-2.5">Class Name</th>
                <th className="px-4 py-2.5 text-center">Ver</th>
                <th className="px-4 py-2.5">OBIS Code</th>
                <th className="px-4 py-2.5">Human Name</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-sm text-slate-500">
                    {objects.length === 0
                      ? 'No objects loaded yet. Click "Refresh Object Catalog" on the Connection page or import an abuview_objects_cache.json file.'
                      : "No COSEM objects match your filter."}
                  </td>
                </tr>
              ) : (
                filtered.map((obj, idx) => {
                  const isSel =
                    selectedObj?.logical_name === obj.logical_name &&
                    selectedObj?.class_id === obj.class_id;
                  return (
                    <tr
                      key={`${obj.class_id}-${obj.logical_name}-${idx}`}
                      onClick={() => setSelectedObj(obj)}
                      className={`cursor-pointer transition-colors ${
                        isSel ? "bg-[#E5F2F3]" : "hover:bg-slate-50"
                      }`}
                    >
                      <td className="px-4 py-2 font-mono text-xs text-slate-700 tabular-nums">
                        {obj.class_id}
                      </td>
                      <td className="px-4 py-2 text-xs font-medium text-slate-700">
                        {CLASS_NAMES[obj.class_id] || `Class ${obj.class_id}`}
                      </td>
                      <td className="px-4 py-2 text-center font-mono text-xs text-slate-500 tabular-nums">
                        {obj.version ?? 0}
                      </td>
                      <td className="px-4 py-2 font-mono text-xs text-slate-800 tabular-nums">
                        {obj.logical_name}
                      </td>
                      <td className="px-4 py-2 text-xs text-slate-700">
                        {resolveLabel(obj.logical_name)}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {selectedObj && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2.5">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-bold uppercase tracking-wide text-slate-600">
                Attributes ({accessRights.attributes.length})
              </h2>
              <span className="text-[11px] text-slate-500">Click an attribute row to select it</span>
            </div>
            {accessRights.attributes.length === 0 ? (
              <p className="text-xs text-slate-500">
                No attribute access descriptors reported in catalog (manual attribute selection 1–10 remains available below).
              </p>
            ) : (
              <div className="max-h-40 overflow-auto rounded-lg border border-slate-200">
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="sticky top-0 bg-slate-50 text-slate-600">
                    <tr className="border-b border-slate-200">
                      <th className="px-3 py-1.5 font-semibold">Attr #</th>
                      <th className="px-3 py-1.5 font-semibold">Access Rights</th>
                      <th className="px-3 py-1.5 font-semibold">Selectors</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {accessRights.attributes.map((attr) => {
                      const activeAttr = Number(attrIndex) === attr.id;
                      return (
                        <tr
                          key={attr.id}
                          onClick={() => setAttrIndex(String(attr.id))}
                          className={`cursor-pointer ${
                            activeAttr ? "bg-[#E5F2F3] font-semibold" : "hover:bg-slate-50"
                          }`}
                        >
                          <td className="px-3 py-1.5 font-mono text-slate-800 tabular-nums">
                            {attr.id}
                          </td>
                          <td
                            className={`px-3 py-1.5 font-mono ${
                              attr.accessMode === 0
                                ? "text-slate-400"
                                : attr.accessMode === 3 || attr.accessMode === 6
                                ? "text-emerald-700"
                                : "text-slate-700"
                            }`}
                          >
                            {attr.accessLabel}
                          </td>
                          <td className="px-3 py-1.5 font-mono text-slate-500 tabular-nums">
                            {attr.selectors.length > 0 ? attr.selectors.join(", ") : "-"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2.5">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-bold uppercase tracking-wide text-slate-600">
                Methods ({accessRights.methods.length})
              </h2>
              {selectedShortName && (
                <span className="font-mono text-[11px] text-slate-500">
                  Base SN: {selectedShortName}
                </span>
              )}
            </div>
            {accessRights.methods.length === 0 ? (
              <p className="text-xs text-slate-500">
                No COSEM methods reported for this object in the Association View.
              </p>
            ) : (
              <div className="max-h-40 overflow-auto rounded-lg border border-slate-200">
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="sticky top-0 bg-slate-50 text-slate-600">
                    <tr className="border-b border-slate-200">
                      <th className="px-3 py-1.5 font-semibold">Method #</th>
                      <th className="px-3 py-1.5 font-semibold">Access Rights</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {accessRights.methods.map((method) => (
                      <tr key={method.id} className="hover:bg-slate-50">
                        <td className="px-3 py-1.5 font-mono text-slate-800 tabular-nums">
                          {method.id}
                        </td>
                        <td
                          className={`px-3 py-1.5 font-mono ${
                            method.accessMode === 0 ? "text-slate-400" : "text-emerald-700"
                          }`}
                        >
                          {method.accessLabel}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-xs font-semibold text-slate-600">Selected Object:</span>
            <span className="font-mono text-xs font-semibold text-slate-900">
              {selectedObj
                ? `Class ${selectedObj.class_id} · ${selectedObj.logical_name} · ${resolveLabel(
                    selectedObj.logical_name
                  )}`
                : "None"}
            </span>
          </div>

          <div className="flex items-center gap-3">
            <label className="text-xs font-semibold text-slate-600">Attribute:</label>
            <select
              value={attrIndex}
              onChange={(e) => setAttrIndex(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs focus:border-[#087B89] focus:outline-none"
            >
              {attributeOptions.map((a) => (
                <option key={a} value={String(a)}>
                  {a}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={busy || !connected || !selectedObj}
              onClick={handleRead}
              className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
            >
              <Play className="h-3.5 w-3.5" />
              Read Attribute (Detailed)
            </button>
          </div>
        </div>

        <pre
          className={`max-h-48 overflow-auto rounded-lg border border-slate-800 bg-slate-900 p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap select-text ${toneClass}`}
        >
          {resultText}
        </pre>
      </div>
    </div>
  );
};
