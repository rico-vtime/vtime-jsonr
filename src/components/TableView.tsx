import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { save } from "@tauri-apps/plugin-dialog";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Copy,
  Check,
  Download,
  Filter,
  Layers,
  Loader2,
  Maximize2,
  Minimize2,
  Plus,
  Search,
  Table2,
  Trash2,
  GitBranch,
  X,
  CornerDownRight,
} from "lucide-react";
import { api } from "../api";
import type {
  ColumnFilter,
  NodeItem,
  NodeKind,
  TableCandidate,
  TablePage,
} from "../types";
import { isEditableElement } from "../utils/jsonPaste";
import { RichTreeTable as TreeTable } from "./TreeTable";
import { InlineSubTable, type ExpandedSubTarget } from "./InlineSubTable";

function unescapeJsonString(text: string): string {
  const s = text.trim();
  if (s.startsWith('"') && s.endsWith('"')) {
    try { return JSON.parse(s) as string; } catch { /* fall through */ }
  }
  return text;
}

function cellCopyText(text: string, kind: NodeKind): string {
  return kind === "string" ? unescapeJsonString(text) : text;
}

export interface TableTarget {
  nodeId: number;
  label: string;
}

export interface TableViewState {
  viewStyle: "flat" | "tree";
  flattenDepth: number;
  globalFilter: string;
  columnFilters: ColumnFilter[];
  showFilterBar: boolean;
  sortBy: string | null;
  sortDesc: boolean;
  offset: number;
  hiddenCols: string[];
}

export const DEFAULT_TABLE_VIEW_STATE: TableViewState = {
  viewStyle: "flat",
  flattenDepth: 1,
  globalFilter: "",
  columnFilters: [],
  showFilterBar: false,
  sortBy: null,
  sortDesc: false,
  offset: 0,
  hiddenCols: [],
};

interface TableViewProps {
  docId: string;
  rootNode: NodeItem;
  tableCandidates: TableCandidate[];
  targetStack: TableTarget[];
  tableState: TableViewState;
  selectedNodeId: number;
  onUpdateTableState: (updater: (prev: TableViewState) => TableViewState) => void;
  onSwitchCandidate: (target: TableTarget) => void;
  onDrillDown: (target: TableTarget) => void;
  onPopToIndex: (index: number) => void;
  onSelectNode: (nodeId: number) => void;
}

const PAGE_SIZE = 300;

const CELL_STYLE: Record<NodeKind, string> = {
  string: "text-emerald-300",
  number: "text-amber-300 text-right",
  bool: "text-fuchsia-300",
  null: "text-slate-500 italic",
  object: "text-indigo-300",
  array: "text-sky-300",
};

export const TableView: React.FC<TableViewProps> = ({
  docId,
  rootNode,
  tableCandidates,
  targetStack,
  tableState,
  selectedNodeId,
  onUpdateTableState,
  onSwitchCandidate,
  onDrillDown,
  onPopToIndex,
  onSelectNode,
}) => {
  const currentTarget = targetStack[targetStack.length - 1];
  const {
    viewStyle,
    flattenDepth,
    globalFilter,
    columnFilters,
    showFilterBar,
    sortBy,
    sortDesc,
    offset,
    hiddenCols: hiddenColsList,
  } = tableState;

  const hiddenCols = useMemo(() => new Set(hiddenColsList), [hiddenColsList]);

  const [debouncedGlobal, setDebouncedGlobal] = useState(globalFilter);
  const [page, setPage] = useState<TablePage | null>(null);
  const [loading, setLoading] = useState(false);
  const [showColPicker, setShowColPicker] = useState(false);
  const [colSearch, setColSearch] = useState("");
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [colOverrideWidths, setColOverrideWidths] = useState<Record<string, number>>({});
  const [selectedRows, setSelectedRows] = useState<Set<number>>(new Set());
  const [expandedSubTables, setExpandedSubTables] = useState<
    Record<number, ExpandedSubTarget[]>
  >({});
  const [viewportWidth, setViewportWidth] = useState(0);
  const [copiedCellKey, setCopiedCellKey] = useState<string | null>(null);
  const [copyToast, setCopyToast] = useState<string | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);

  // Track visible scroll container width so inline sub-tables stay aligned in viewport
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const updateWidth = () => setViewportWidth(el.clientWidth);
    updateWidth();
    const ro = new ResizeObserver(updateWidth);
    ro.observe(el);
    return () => ro.disconnect();
  }, [viewStyle, currentTarget?.nodeId]);

  const setViewStyle = (next: "flat" | "tree") =>
    onUpdateTableState((s) => ({ ...s, viewStyle: next }));
  const setFlattenDepth = (next: number) =>
    onUpdateTableState((s) => ({ ...s, flattenDepth: next, offset: 0 }));
  const setGlobalFilter = (next: string) =>
    onUpdateTableState((s) => ({ ...s, globalFilter: next, offset: 0 }));
  const setColumnFilters = (updater: (prev: ColumnFilter[]) => ColumnFilter[]) =>
    onUpdateTableState((s) => ({
      ...s,
      columnFilters: updater(s.columnFilters),
      offset: 0,
    }));
  const setShowFilterBar = (updater: boolean | ((prev: boolean) => boolean)) =>
    onUpdateTableState((s) => ({
      ...s,
      showFilterBar:
        typeof updater === "function" ? updater(s.showFilterBar) : updater,
    }));
  const setOffset = (next: number) =>
    onUpdateTableState((s) => ({ ...s, offset: next }));
  const setHiddenCols = (updater: (prev: Set<string>) => Set<string>) =>
    onUpdateTableState((s) => ({
      ...s,
      hiddenCols: [...updater(new Set(s.hiddenCols))],
    }));

  // Debounce global filter (only trigger when typing; sync immediately on doc switch)
  const prevDocRef = useRef(`${docId}:${currentTarget?.nodeId}`);
  useEffect(() => {
    const key = `${docId}:${currentTarget?.nodeId}`;
    if (prevDocRef.current !== key) {
      prevDocRef.current = key;
      setDebouncedGlobal(globalFilter);
      setColOverrideWidths({});
      setSelectedRows(new Set());
      setExpandedSubTables({});
      return;
    }
    const t = setTimeout(() => {
      setDebouncedGlobal(globalFilter);
    }, 180);
    return () => clearTimeout(t);
  }, [globalFilter, docId, currentTarget?.nodeId]);

  const fetchTable = useCallback(async () => {
    if (!currentTarget) return;
    setLoading(true);
    try {
      const res = await api.queryTable(docId, {
        nodeId: currentTarget.nodeId,
        flattenDepth,
        globalFilter: debouncedGlobal || null,
        columnFilters,
        sortBy,
        sortDesc,
        offset,
        limit: PAGE_SIZE,
      });
      setPage(res);
    } finally {
      setLoading(false);
    }
  }, [
    docId,
    currentTarget,
    flattenDepth,
    debouncedGlobal,
    columnFilters,
    sortBy,
    sortDesc,
    offset,
  ]);

  useEffect(() => {
    fetchTable();
  }, [fetchTable]);

  const visibleColumns = useMemo(() => {
    if (!page) return [];
    return page.columns
      .map((col, idx) => ({ col, idx }))
      .filter(({ col }) => !hiddenCols.has(col.name));
  }, [page, hiddenCols]);

  const totalWidth = useMemo(() => {
    return (
      44 +
      visibleColumns.reduce(
        (acc, { col }) => acc + (colOverrideWidths[col.name] ?? Math.max(100, col.estimatedWidth)),
        0
      )
    );
  }, [visibleColumns, colOverrideWidths]);

  const colWidth = useCallback(
    (colName: string, estimated: number) =>
      colOverrideWidths[colName] ?? Math.max(100, estimated),
    [colOverrideWidths]
  );

  const handleHeaderDoubleClick = useCallback(
    (colName: string, colIdx: number) => {
      if (!page) return;
      if (colOverrideWidths[colName]) {
        setColOverrideWidths((prev) => { const n = { ...prev }; delete n[colName]; return n; });
        return;
      }
      let maxLen = colName.length;
      for (const row of page.rows) {
        const cell = row.cells[colIdx];
        if (cell?.text) maxLen = Math.max(maxLen, cell.text.length);
      }
      const width = Math.min(Math.max(maxLen * 7 + 36, 100), 900);
      setColOverrideWidths((prev) => ({ ...prev, [colName]: width }));
    },
    [page, colOverrideWidths]
  );

  const copyRowsAsTsv = useCallback(
    async (rowIndices: number[]) => {
      if (!page || rowIndices.length === 0) return;
      const header = visibleColumns.map(({ col }) => col.name).join("\t");

      // Collect all cell nodeIds to fetch in bulk (flatten then unique)
      const sortedIndices = [...rowIndices].sort((a, b) => a - b);
      const allNodeIds: number[] = [];
      for (const i of sortedIndices) {
        const row = page.rows[i];
        if (!row) continue;
        for (const { idx } of visibleColumns) {
          const cell = row.cells[idx];
          if (cell && (cell.kind === "string" || cell.kind === "number" || cell.kind === "bool" || cell.kind === "null")) {
            allNodeIds.push(cell.nodeId);
          }
        }
      }

      // Fetch full values for all scalar cells (batch via Promise.all, capped concurrency)
      const detailMap = new Map<number, string>();
      const CONCURRENCY = 20;
      for (let i = 0; i < allNodeIds.length; i += CONCURRENCY) {
        const batch = allNodeIds.slice(i, i + CONCURRENCY);
        const results = await Promise.allSettled(
          batch.map((nid) => api.getNodeDetail(docId, nid))
        );
        for (let j = 0; j < batch.length; j++) {
          const r = results[j];
          if (r.status === "fulfilled" && r.value) {
            detailMap.set(batch[j], r.value.rawValue);
          }
        }
      }

      const lines = sortedIndices.map((i) => {
        const row = page.rows[i];
        if (!row) return "";
        return visibleColumns
          .map(({ idx }) => {
            const cell = row.cells[idx];
            if (!cell) return "";
            const rawValue = detailMap.get(cell.nodeId);
            if (rawValue !== undefined) {
              return cell.kind === "string" ? unescapeJsonString(rawValue) : rawValue;
            }
            return cellCopyText(cell.text, cell.kind);
          })
          .join("\t");
      });
      const tsv = [header, ...lines].join("\n");
      try { await writeText(tsv); } catch { await navigator.clipboard.writeText(tsv); }
      setCopyToast(`已复制 ${rowIndices.length} 行`);
      setTimeout(() => setCopyToast(null), 3000);
    },
    [page, visibleColumns, docId]
  );

  // Keyboard shortcuts: Ctrl+A = select all, Ctrl+C = copy selected rows as TSV
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (!page || isEditableElement(document.activeElement)) return;
      if (
        !scrollRef.current?.contains(document.activeElement) &&
        document.activeElement !== document.body
      ) {
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
        const gridEl = scrollRef.current;
        if (!gridEl) return;
        e.preventDefault();
        setSelectedRows(new Set(page.rows.map((_, i) => i)));
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c") {
        if (selectedRows.size === 0) return;
        e.preventDefault();
        void copyRowsAsTsv([...selectedRows]);
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [page, selectedRows, copyRowsAsTsv]);

  // Reset expanded sub-tables when page query dimensions change
  useEffect(() => {
    setExpandedSubTables({});
  }, [flattenDepth, offset, sortBy, sortDesc]);

  const toggleSubTable = useCallback(
    (rowNodeId: number, target: ExpandedSubTarget) => {
      setExpandedSubTables((prev) => {
        const list = prev[rowNodeId] ?? [];
        const exists = list.some((t) => t.nodeId === target.nodeId);
        const nextList = exists
          ? list.filter((t) => t.nodeId !== target.nodeId)
          : [...list, target];
        if (nextList.length === 0) {
          const copy = { ...prev };
          delete copy[rowNodeId];
          return copy;
        }
        return { ...prev, [rowNodeId]: nextList };
      });
    },
    []
  );

  const closeSubTable = useCallback((rowNodeId: number, targetNodeId: number) => {
    setExpandedSubTables((prev) => {
      const list = prev[rowNodeId] ?? [];
      const nextList = list.filter((t) => t.nodeId !== targetNodeId);
      if (nextList.length === 0) {
        const copy = { ...prev };
        delete copy[rowNodeId];
        return copy;
      }
      return { ...prev, [rowNodeId]: nextList };
    });
  }, []);

  const totalExpandedSubTables = useMemo(
    () =>
      Object.values(expandedSubTables).reduce((acc, list) => acc + list.length, 0),
    [expandedSubTables]
  );

  const hasExpandableNestedCells = useMemo(() => {
    if (!page) return false;
    return page.rows.some((r) =>
      r.cells.some(
        (c) => c && (c.kind === "object" || c.kind === "array") && c.childCount > 0
      )
    );
  }, [page]);

  const expandVisiblePageSubTables = useCallback(() => {
    if (!page) return;
    const next: Record<number, ExpandedSubTarget[]> = {};
    for (const row of page.rows.slice(0, 15)) {
      const targets: ExpandedSubTarget[] = [];
      for (const { col, idx } of visibleColumns) {
        const cell = row.cells[idx];
        if (
          cell &&
          (cell.kind === "object" || cell.kind === "array") &&
          cell.childCount > 0
        ) {
          targets.push({
            nodeId: cell.nodeId,
            label: `[${row.rowIndex}].${col.name}`,
            kind: cell.kind,
            childCount: cell.childCount,
          });
        }
      }
      if (targets.length > 0) {
        next[row.nodeId] = targets;
      }
    }
    setExpandedSubTables(next);
  }, [page, visibleColumns]);

  const hasAnyExpandedSubTables = totalExpandedSubTables > 0;

  const rowVirtualizer = useVirtualizer({
    count: page?.rows.length ?? 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 26,
    overscan: 14,
  });

  useEffect(() => {
    if (!hasAnyExpandedSubTables) {
      rowVirtualizer.measure();
    }
  }, [hasAnyExpandedSubTables, rowVirtualizer]);

  const handleSort = (colName: string) => {
    onUpdateTableState((s) => {
      if (s.sortBy !== colName) {
        return { ...s, offset: 0, sortBy: colName, sortDesc: false };
      }
      if (!s.sortDesc) {
        return { ...s, offset: 0, sortDesc: true };
      }
      return { ...s, offset: 0, sortBy: null, sortDesc: false };
    });
  };

  const addColumnFilter = () => {
    const firstCol = page?.columns[0]?.name;
    if (!firstCol) return;
    setShowFilterBar(true);
    setColumnFilters((prev) => [
      ...prev,
      { column: firstCol, op: "contains", value: "" },
    ]);
  };

  const handleExportCsv = async () => {
    if (!currentTarget) return;
    const outPath = await save({
      defaultPath: `${currentTarget.label.replace(/[^a-zA-Z0-9._-]/g, "_")}.csv`,
      filters: [{ name: "CSV", extensions: ["csv"] }],
    });
    if (!outPath) return;
    setExportStatus("导出中...");
    try {
      const exported = await api.exportTableCsv(
        docId,
        {
          nodeId: currentTarget.nodeId,
          flattenDepth,
          globalFilter: debouncedGlobal || null,
          columnFilters,
          sortBy,
          sortDesc,
          offset: 0,
          limit: 0,
        },
        visibleColumns.map((v) => v.col.name),
        outPath
      );
      setExportStatus(`已导出 ${exported.toLocaleString()} 行`);
      setTimeout(() => setExportStatus(null), 2600);
    } catch (e) {
      setExportStatus(`导出失败: ${String(e)}`);
    }
  };

  // No standard array target → fall back to full tree-table on the root node
  if (!currentTarget) {
    return (
      <div className="flex-1 flex flex-col h-full bg-[#0d1117] overflow-hidden relative">
        <div className="px-3 py-1 border-b border-[#202836] bg-[#10151e] flex items-center gap-2 text-[11px] text-slate-500 select-none shrink-0">
          <GitBranch className="w-3.5 h-3.5" />
          <span className="font-mono">逐级展开模式 — 文档根节点</span>
        </div>
        <TreeTable
          docId={docId}
          rootNode={rootNode}
          selectedNodeId={selectedNodeId}
          onSelectNode={onSelectNode}
        />
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col h-full bg-[#0d1117] overflow-hidden relative">
      {/* Candidate Switcher + Drill-Down Breadcrumb (only rendered when useful) */}
      {(tableCandidates.length > 1 || targetStack.length > 1) && (
        <div className="px-3 py-1.5 border-b border-[#202836] bg-[#10151e] flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
            {tableCandidates.length > 1 && (
              <div className="flex items-center gap-1 overflow-x-auto max-w-full no-scrollbar">
                <span className="text-[11px] text-slate-500 mr-1 shrink-0">数据表:</span>
                {tableCandidates.map((cand) => {
                  const isCurrent =
                    targetStack.length === 1 && currentTarget.nodeId === cand.nodeId;
                  return (
                    <button
                      key={cand.nodeId}
                      onClick={() =>
                        onSwitchCandidate({
                          nodeId: cand.nodeId,
                          label: cand.label,
                        })
                      }
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-mono border cursor-pointer shrink-0 transition-colors ${
                        isCurrent
                          ? "bg-sky-500/20 border-sky-500/50 text-sky-200 font-medium"
                          : "bg-[#0d1117] border-[#253042] text-slate-400 hover:text-slate-200 hover:border-[#34435c]"
                      }`}
                      title={`${cand.path} (${cand.rowCount} 行)`}
                    >
                      <span className="truncate max-w-[140px]">{cand.label}</span>
                      <span className="text-[10px] text-slate-500">
                        ({cand.rowCount})
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {targetStack.length > 1 && (
              <div className="flex items-center gap-1 text-[11px] font-mono bg-[#0d1117] px-2 py-0.5 rounded border border-[#253042]">
                {targetStack.map((t, idx) => (
                  <React.Fragment key={`${t.nodeId}-${idx}`}>
                    {idx > 0 && <ChevronRight className="w-3 h-3 text-slate-600" />}
                    <button
                      onClick={() => onPopToIndex(idx)}
                      className={`hover:underline cursor-pointer ${
                        idx === targetStack.length - 1
                          ? "text-sky-300 font-semibold"
                          : "text-slate-400"
                      }`}
                    >
                      {t.label}
                    </button>
                  </React.Fragment>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Controls Toolbar */}
      <div className={`px-3 py-2 bg-[#121822] flex items-center justify-between gap-2 flex-wrap ${showFilterBar && page && viewStyle === "flat" ? "" : "border-b border-[#202836]"}`}>
        <div className="flex items-center gap-2 flex-wrap">
          {/* View style toggle */}
          <div className="flex items-center bg-[#0d1117] p-0.5 rounded-lg border border-[#263142] text-[11px]">
            <button
              onClick={() => setViewStyle("flat")}
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded cursor-pointer transition-colors ${viewStyle === "flat" ? "bg-sky-600 text-white" : "text-slate-400 hover:text-slate-200"}`}
              title="标准列表格"
            >
              <Table2 className="w-3 h-3" />
              <span>列表</span>
            </button>
            <button
              onClick={() => setViewStyle("tree")}
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded cursor-pointer transition-colors ${viewStyle === "tree" ? "bg-sky-600 text-white" : "text-slate-400 hover:text-slate-200"}`}
              title="逐级展开树形表格"
            >
              <GitBranch className="w-3 h-3" />
              <span>展开</span>
            </button>
          </div>

          {/* Global filter — only for flat mode */}
          {viewStyle === "flat" && (
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-2" />
            <input
              type="text"
              value={globalFilter}
              onChange={(e) => setGlobalFilter(e.target.value)}
              placeholder="全列快速过滤..."
              className="pl-8 pr-7 py-1 text-xs rounded-lg bg-[#0d1117] border border-[#263142] text-slate-100 w-52 focus:outline-none focus:border-sky-500"
            />
            {globalFilter && (
              <button
                onClick={() => setGlobalFilter("")}
                className="absolute right-2 top-1.5 text-slate-500 hover:text-slate-200 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          )}

          {/* Flatten Depth — flat mode only */}
          {viewStyle === "flat" && (
          <div className="flex items-center gap-1 bg-[#0d1117] px-2 py-1 rounded-lg border border-[#263142] text-[11px]">
            <Layers className="w-3.5 h-3.5 text-slate-400 mr-0.5" />
            <span className="text-slate-400 mr-1">扁平</span>
            {[1, 2, 3, 4].map((d) => (
              <button
                key={d}
                onClick={() => {
                  setFlattenDepth(d);
                }}
                className={`px-1.5 py-0.5 rounded font-mono cursor-pointer ${
                  flattenDepth === d
                    ? "bg-sky-600 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {d}x
              </button>
            ))}
          </div>
          )}

          {/* Expand/Collapse inline sub-tables button */}
          {viewStyle === "flat" && hasExpandableNestedCells && (
            totalExpandedSubTables > 0 ? (
              <button
                onClick={() => setExpandedSubTables({})}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded-lg bg-sky-500/15 border border-sky-500/40 text-sky-200 hover:bg-sky-500/25 cursor-pointer"
                title="收起当前表中所有已展开的内联子表"
              >
                <Minimize2 className="w-3.5 h-3.5" />
                <span>收起子表 ({totalExpandedSubTables})</span>
              </button>
            ) : (
              <button
                onClick={expandVisiblePageSubTables}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded-lg bg-[#0d1117] border border-[#263142] text-sky-300 hover:bg-slate-800 cursor-pointer"
                title="一键在当前表格内展开前 15 行的嵌套子表"
              >
                <Maximize2 className="w-3.5 h-3.5" />
                <span>展开子表</span>
              </button>
            )
          )}

          {/* Add Column Filter */}
          <button
            onClick={() =>
              columnFilters.length === 0
                ? addColumnFilter()
                : setShowFilterBar((v) => !v)
            }
            className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded-lg border cursor-pointer ${
              columnFilters.length > 0
                ? "bg-violet-500/15 border-violet-500/40 text-violet-200"
                : "bg-[#0d1117] border-[#263142] text-slate-300 hover:bg-slate-800"
            }`}
          >
            <Filter className="w-3.5 h-3.5" />
            <span>
              条件筛选
              {columnFilters.length > 0 ? ` (${columnFilters.length})` : ""}
            </span>
          </button>

          {/* Column Picker */}
          <div className="relative">
            <button
              onClick={() => setShowColPicker((v) => !v)}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded-lg bg-[#0d1117] border border-[#263142] text-slate-300 hover:bg-slate-800 cursor-pointer"
            >
              <Columns2 className="w-3.5 h-3.5" />
              <span>列显示</span>
            </button>
            {showColPicker && page && (
              <div className="absolute left-0 top-9 z-30 w-68 rounded-xl bg-[#161d28] border border-[#2e3a4e] shadow-2xl p-2 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <input
                    type="text"
                    value={colSearch}
                    onChange={(e) => setColSearch(e.target.value)}
                    placeholder="筛选列名..."
                    className="flex-1 px-2 py-1 text-xs rounded bg-[#0d1117] border border-[#263142] text-slate-100 focus:outline-none"
                  />
                  <button
                    onClick={() => setHiddenCols(() => new Set())}
                    className="text-[11px] text-sky-400 hover:underline cursor-pointer shrink-0"
                  >
                    全选
                  </button>
                </div>
                <div className="max-h-60 overflow-y-auto space-y-0.5 text-xs">
                  {page.columns
                    .filter((c) =>
                      c.name.toLowerCase().includes(colSearch.toLowerCase())
                    )
                    .map((c) => {
                      const visible = !hiddenCols.has(c.name);
                      return (
                        <label
                          key={c.name}
                          className="flex items-center justify-between gap-2 px-2 py-1 rounded hover:bg-slate-800/70 cursor-pointer"
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            <input
                              type="checkbox"
                              checked={visible}
                              onChange={() =>
                                setHiddenCols((prev) => {
                                  const next = new Set(prev);
                                  if (next.has(c.name)) next.delete(c.name);
                                  else next.add(c.name);
                                  return next;
                                })
                              }
                            />
                            <span className="font-mono text-[11px] text-slate-200 truncate">
                              {c.name}
                            </span>
                          </span>
                        </label>
                      );
                    })}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Export & Pagination */}
        <div className="flex items-center gap-2">
          <button
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs rounded-lg bg-[#0d1117] border border-[#263142] text-slate-200 hover:bg-slate-800 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-emerald-400" />
            <span>{exportStatus || "导出 CSV"}</span>
          </button>

          {page && page.filteredRows > PAGE_SIZE && (
            <div className="flex items-center gap-1 bg-[#0d1117] px-2 py-0.5 rounded-lg border border-[#263142] text-xs">
              <button
                disabled={offset === 0 || loading}
                onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                className="p-1 rounded hover:bg-slate-800 disabled:opacity-30 cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <span className="font-mono text-[11px] text-slate-300 px-1">
                {offset + 1}-{Math.min(offset + PAGE_SIZE, page.filteredRows)} /{" "}
                {page.filteredRows.toLocaleString()}
              </span>
              <button
                disabled={offset + PAGE_SIZE >= page.filteredRows || loading}
                onClick={() => setOffset(offset + PAGE_SIZE)}
                className="p-1 rounded hover:bg-slate-800 disabled:opacity-30 cursor-pointer"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Column Filter Builder */}
      {showFilterBar && page && (
        <div className="px-3 py-2 border-b border-[#202836] bg-[#121822] space-y-1.5">
          {columnFilters.map((cf, idx) => (
            <div key={idx} className="flex items-center gap-2 text-xs">
              <select
                value={cf.column}
                onChange={(e) => {
                  setOffset(0);
                  setColumnFilters((prev) =>
                    prev.map((item, i) =>
                      i === idx ? { ...item, column: e.target.value } : item
                    )
                  );
                }}
                className="px-2 py-1 rounded bg-[#0d1117] border border-[#2a3445] font-mono text-slate-200"
              >
                {page.columns.map((c) => (
                  <option key={c.name} value={c.name}>
                    {c.name}
                  </option>
                ))}
              </select>

              <select
                value={cf.op}
                onChange={(e) => {
                  setOffset(0);
                  setColumnFilters((prev) =>
                    prev.map((item, i) =>
                      i === idx
                        ? { ...item, op: e.target.value as ColumnFilter["op"] }
                        : item
                    )
                  );
                }}
                className="px-2 py-1 rounded bg-[#0d1117] border border-[#2a3445] font-mono text-slate-200"
              >
                <option value="contains">包含 (contains)</option>
                <option value="eq">等于 (=)</option>
                <option value="neq">不等于 (!=)</option>
                <option value="gt">大于 (&gt;)</option>
                <option value="gte">大于等于 (&gt;=)</option>
                <option value="lt">小于 (&lt;)</option>
                <option value="lte">小于等于 (&lt;=)</option>
                <option value="empty">为空</option>
                <option value="notEmpty">非空</option>
              </select>

              {cf.op !== "empty" && cf.op !== "notEmpty" && (
                <input
                  type="text"
                  value={cf.value}
                  onChange={(e) => {
                    setOffset(0);
                    setColumnFilters((prev) =>
                      prev.map((item, i) =>
                        i === idx ? { ...item, value: e.target.value } : item
                      )
                    );
                  }}
                  placeholder="输入匹配值..."
                  className="px-2.5 py-1 rounded bg-[#0d1117] border border-[#2a3445] font-mono text-slate-100 w-52 focus:outline-none focus:border-sky-500"
                />
              )}

              <button
                onClick={() => {
                  setOffset(0);
                  setColumnFilters((prev) => prev.filter((_, i) => i !== idx));
                }}
                className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-rose-400 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
          <button
            onClick={addColumnFilter}
            className="inline-flex items-center gap-1 text-[11px] text-sky-400 hover:underline cursor-pointer"
          >
            <Plus className="w-3 h-3" />
            <span>添加筛选条件</span>
          </button>
        </div>
      )}

      {/* Virtualized Data Grid OR Tree-Table */}
      {viewStyle === "tree" ? (
        <TreeTable
          docId={docId}
          rootNode={rootNode}
          selectedNodeId={selectedNodeId}
          onSelectNode={onSelectNode}
        />
      ) : (
      <div
        ref={scrollRef}
        className="flex-1 overflow-auto overscroll-none relative select-text"
        style={{ overflowAnchor: "none" }}
      >
        {loading && !page && (
          <div className="absolute inset-0 flex items-center justify-center bg-[#0d1117]/70 z-20">
            <Loader2 className="w-6 h-6 animate-spin text-sky-400" />
          </div>
        )}

        {page && (
          <div style={{ width: `${Math.max(totalWidth, 600)}px`, minWidth: "100%" }}>
            {/* Sticky Header */}
            <div className="sticky top-0 z-10 flex items-center bg-[#151c27] border-b border-[#283345] text-[11px] font-medium text-slate-300 select-none">
              <div className="w-[44px] shrink-0 px-2 py-1 border-r border-[#232c3c] text-slate-500 font-mono text-right">
                #
              </div>
              {visibleColumns.map(({ col, idx }) => {
                const width = colWidth(col.name, col.estimatedWidth);
                const sorted = sortBy === col.name;
                const isExpanded = !!colOverrideWidths[col.name];
                return (
                  <button
                    key={col.name}
                    onClick={() => handleSort(col.name)}
                    onDoubleClick={() => handleHeaderDoubleClick(col.name, idx)}
                    style={{ width: `${width}px` }}
                    className={`shrink-0 px-2 py-1 border-r border-[#232c3c] flex items-center justify-between gap-1 hover:bg-[#1b2432] text-left cursor-pointer ${isExpanded ? "bg-indigo-500/10" : ""}`}
                    title={`${col.name} (${col.kind}) · 单击排序 · 双击自适应宽度${isExpanded ? "（已展开，双击还原）" : ""}`}
                  >
                    <span className="flex items-center gap-1 min-w-0">
                      <span className={`font-mono truncate ${isExpanded ? "text-indigo-200" : "text-slate-200"}`}>{col.name}</span>
                    </span>
                    {sorted ? (
                      sortDesc ? (
                        <ArrowDown className="w-3 h-3 text-sky-400 shrink-0" />
                      ) : (
                        <ArrowUp className="w-3 h-3 text-sky-400 shrink-0" />
                      )
                    ) : (
                      <ArrowUpDown className="w-3 h-3 text-slate-600 shrink-0" />
                    )}
                  </button>
                );
              })}
            </div>

            {/* Virtualized Rows */}
            <div
              style={{
                height: `${rowVirtualizer.getTotalSize()}px`,
                position: "relative",
              }}
            >
              {rowVirtualizer.getVirtualItems().map((vRow) => {
                const row = page.rows[vRow.index];
                const isNodeSelected = row.nodeId === selectedNodeId;
                const isRowChecked = selectedRows.has(vRow.index);
                const rowExpandedList = expandedSubTables[row.nodeId] ?? [];
                const hasExpanded = rowExpandedList.length > 0;

                return (
                  <div
                    key={row.nodeId}
                    data-index={vRow.index}
                    ref={hasAnyExpandedSubTables ? rowVirtualizer.measureElement : undefined}
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: "100%",
                      height: hasAnyExpandedSubTables ? undefined : "26px",
                      transform: `translateY(${vRow.start}px)`,
                      willChange: "transform",
                    }}
                  >
                    <div
                      className={`box-border h-[26px] flex items-center border-b border-[#19212e] font-mono text-[11px] transition-colors ${
                        isRowChecked
                          ? "bg-violet-500/12 border-b-violet-500/20"
                          : hasExpanded
                          ? "bg-sky-500/10 border-b-sky-500/30"
                          : isNodeSelected
                          ? "bg-sky-500/15"
                          : vRow.index % 2 === 1
                          ? "bg-[#0f141c] hover:bg-[#171f2c]"
                          : "bg-[#0d1117] hover:bg-[#171f2c]"
                      }`}
                    >
                      {/* Row number — click to toggle row selection, right-click selects node */}
                      <button
                        onClick={(e) => {
                          if (e.shiftKey && selectedRows.size > 0) {
                            // Range select
                            const last = Math.max(...selectedRows);
                            const [lo, hi] = [Math.min(last, vRow.index), Math.max(last, vRow.index)];
                            setSelectedRows((prev) => {
                              const next = new Set(prev);
                              for (let r = lo; r <= hi; r++) next.add(r);
                              return next;
                            });
                          } else {
                            setSelectedRows((prev) => {
                              const next = new Set(prev);
                              if (next.has(vRow.index)) next.delete(vRow.index);
                              else next.add(vRow.index);
                              return next;
                            });
                          }
                        }}
                        onContextMenu={(e) => { e.preventDefault(); onSelectNode(row.nodeId); }}
                        className={`w-[44px] shrink-0 h-full px-2 border-r border-[#1c2432] text-right cursor-pointer truncate transition-colors ${
                          isRowChecked ? "text-violet-300 bg-violet-500/10" : "text-slate-500 hover:text-sky-300"
                        }`}
                        title="单击选行（Shift 范围选）· 右键选中节点"
                      >
                        {isRowChecked ? "✓" : row.rowIndex}
                      </button>

                      {visibleColumns.map(({ col, idx }) => {
                        const width = colWidth(col.name, col.estimatedWidth);
                        const cell = row.cells[idx];
                        const cellKey = `${vRow.index}:${idx}`;
                        if (!cell) {
                          return (
                            <div
                              key={col.name}
                              style={{ width: `${width}px` }}
                              className="shrink-0 h-full px-2 flex items-center border-r border-[#1c2432] text-slate-600"
                            >
                              —
                            </div>
                          );
                        }

                        const isCellSelected = cell.nodeId === selectedNodeId;
                        const isNested = cell.kind === "object" || cell.kind === "array";
                        const canExpand = isNested && cell.childCount > 0;
                        const isCellExpanded = rowExpandedList.some(
                          (t) => t.nodeId === cell.nodeId
                        );

                        return (
                          <div
                            key={col.name}
                            onClick={() => onSelectNode(cell.nodeId)}
                            onDoubleClick={() => {
                              if (canExpand) {
                                onDrillDown({
                                  nodeId: cell.nodeId,
                                  label: `[${row.rowIndex}].${col.name}`,
                                });
                              }
                            }}
                            style={{ width: `${width}px` }}
                            className={`group shrink-0 h-full px-2 flex items-center justify-between gap-1 border-r border-[#1c2432] cursor-pointer overflow-hidden ${
                              isCellSelected ? "ring-1 ring-inset ring-sky-400 bg-sky-500/10" : ""
                            }`}
                          >
                            {isNested ? (
                              <>
                                {canExpand ? (
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onSelectNode(cell.nodeId);
                                      toggleSubTable(row.nodeId, {
                                        nodeId: cell.nodeId,
                                        label: `[${row.rowIndex}].${col.name}`,
                                        kind: cell.kind,
                                        childCount: cell.childCount,
                                      });
                                    }}
                                    className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10.5px] border truncate cursor-pointer transition-colors ${
                                      isCellExpanded
                                        ? "bg-sky-500/20 border-sky-500/50 text-sky-200"
                                        : "bg-[#17202e] border-[#28364a] hover:border-sky-500/50"
                                    } ${CELL_STYLE[cell.kind]}`}
                                    title={
                                      isCellExpanded
                                        ? "点击收起内联子表（双击全屏下钻）"
                                        : "点击在当前表格内展开子表（双击全屏下钻）"
                                    }
                                  >
                                    {isCellExpanded ? (
                                      <ChevronDown className="w-3 h-3 shrink-0" />
                                    ) : (
                                      <ChevronRight className="w-3 h-3 shrink-0" />
                                    )}
                                    <span className="truncate">{cell.text}</span>
                                  </button>
                                ) : (
                                  <span
                                    className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10.5px] bg-[#17202e] border border-[#28364a] truncate ${CELL_STYLE[cell.kind]}`}
                                  >
                                    {cell.text}
                                  </span>
                                )}
                                {canExpand && (
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onDrillDown({
                                        nodeId: cell.nodeId,
                                        label: `[${row.rowIndex}].${col.name}`,
                                      });
                                    }}
                                    className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-sky-500/20 text-sky-400 shrink-0 cursor-pointer"
                                    title="全屏下钻为独立表格"
                                  >
                                    <CornerDownRight className="w-3 h-3" />
                                  </button>
                                )}
                              </>
                            ) : (
                              <>
                                <span className={`truncate flex-1 min-w-0 ${CELL_STYLE[cell.kind]}`}>
                                  {cell.text}
                                </span>
                                <button
                                  onClick={async (e) => {
                                    e.stopPropagation();
                                    setCopiedCellKey(cellKey);
                                    try {
                                      const detail = await api.getNodeDetail(docId, cell.nodeId);
                                      const text = detail
                                        ? (cell.kind === "string"
                                            ? unescapeJsonString(detail.rawValue)
                                            : detail.rawValue)
                                        : cellCopyText(cell.text, cell.kind);
                                      try { await writeText(text); } catch { await navigator.clipboard.writeText(text); }
                                    } catch {
                                      const text = cellCopyText(cell.text, cell.kind);
                                      try { await writeText(text); } catch { await navigator.clipboard.writeText(text); }
                                    }
                                    setTimeout(() => setCopiedCellKey(null), 1200);
                                  }}
                                  className="opacity-0 group-hover:opacity-100 shrink-0 p-0.5 rounded hover:bg-slate-700 text-slate-400 hover:text-slate-100 cursor-pointer"
                                  title="复制完整值"
                                >
                                  {copiedCellKey === cellKey
                                    ? <Check className="w-3 h-3 text-emerald-400" />
                                    : <Copy className="w-3 h-3" />
                                  }
                                </button>
                              </>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    {/* Inline Multi-Level Nested Sub-Tables Drawer */}
                    {hasExpanded && (
                      <div
                        className="sticky left-0 px-3 py-2 pl-6 bg-[#080c12] border-b border-[#223044] space-y-2"
                        style={{
                          width: viewportWidth > 0 ? `${viewportWidth}px` : "100%",
                        }}
                      >
                        {rowExpandedList.map((sub) => (
                          <InlineSubTable
                            key={sub.nodeId}
                            docId={docId}
                            nodeId={sub.nodeId}
                            label={sub.label}
                            kind={sub.kind}
                            depth={1}
                            initialFlattenDepth={Math.min(flattenDepth, 2)}
                            selectedNodeId={selectedNodeId}
                            onSelectNode={onSelectNode}
                            onDrillDown={onDrillDown}
                            onClose={() => closeSubTable(row.nodeId, sub.nodeId)}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {page.rows.length === 0 && !loading && (
              <div className="p-12 text-center text-xs text-slate-500">
                当前筛选条件下无匹配数据
              </div>
            )}
          </div>
        )}
      </div>
      )}

      {/* Bottom Status Bar — flat mode only */}
      {viewStyle === "flat" && page && (
        <div className="shrink-0 px-3 py-1 border-t border-[#202836] bg-[#10151e] flex items-center justify-between text-[11px] font-mono text-slate-500 select-none">
          <span>
            {page.filteredRows.toLocaleString()}
            {page.filteredRows !== page.totalRows
              ? ` / ${page.totalRows.toLocaleString()}`
              : ""}{" "}
            行 · {visibleColumns.length}/{page.columns.length} 列
          </span>
          <span>{page.queryMs}ms</span>
        </div>
      )}

      {/* Copy Toast */}
      {copyToast && (
        <div className="absolute bottom-10 left-1/2 -translate-x-1/2 z-50 pointer-events-none">
          <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[#1e2a3a] border border-emerald-500/30 text-emerald-300 text-xs font-mono shadow-lg animate-fade-in">
            <Check className="w-3.5 h-3.5" />
            <span>{copyToast}</span>
          </div>
        </div>
      )}
    </div>
  );
};
