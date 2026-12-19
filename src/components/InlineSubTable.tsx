import React, { useCallback, useEffect, useMemo, useState } from "react";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  CornerDownRight,
  Layers,
  Loader2,
  Minimize2,
  Maximize2,
  X,
} from "lucide-react";
import { api } from "../api";
import type { NodeItem, NodeKind, TableCell, TablePage } from "../types";

export interface ExpandedSubTarget {
  nodeId: number;
  label: string;
  kind: NodeKind;
  childCount: number;
}

interface InlineSubTableProps {
  docId: string;
  nodeId: number;
  label: string;
  kind: NodeKind;
  depth?: number;
  initialFlattenDepth?: number;
  selectedNodeId?: number;
  onSelectNode?: (nodeId: number) => void;
  onDrillDown?: (target: { nodeId: number; label: string }) => void;
  onClose?: () => void;
}

const SUB_PAGE_SIZE = 100;

const DEPTH_ACCENTS = [
  {
    border: "border-l-sky-500/80",
    headerBg: "bg-sky-500/8",
    badge: "bg-sky-500/20 text-sky-300 border-sky-500/35",
  },
  {
    border: "border-l-emerald-500/80",
    headerBg: "bg-emerald-500/8",
    badge: "bg-emerald-500/20 text-emerald-300 border-emerald-500/35",
  },
  {
    border: "border-l-violet-500/80",
    headerBg: "bg-violet-500/8",
    badge: "bg-violet-500/20 text-violet-300 border-violet-500/35",
  },
  {
    border: "border-l-amber-500/80",
    headerBg: "bg-amber-500/8",
    badge: "bg-amber-500/20 text-amber-300 border-amber-500/35",
  },
  {
    border: "border-l-cyan-500/80",
    headerBg: "bg-cyan-500/8",
    badge: "bg-cyan-500/20 text-cyan-300 border-cyan-500/35",
  },
];

const CELL_STYLE: Record<NodeKind, string> = {
  string: "text-emerald-300",
  number: "text-amber-300",
  bool: "text-fuchsia-300",
  null: "text-slate-500 italic",
  object: "text-indigo-300",
  array: "text-sky-300",
};

function unescapeJsonString(text: string): string {
  const s = text.trim();
  if (s.startsWith('"') && s.endsWith('"')) {
    try {
      return JSON.parse(s) as string;
    } catch {
      /* fall through */
    }
  }
  return text;
}

function isNestedContainer(kind: NodeKind, childCount: number): boolean {
  return (kind === "object" || kind === "array") && childCount > 0;
}

export const InlineSubTable: React.FC<InlineSubTableProps> = ({
  docId,
  nodeId,
  label,
  kind,
  depth = 1,
  initialFlattenDepth = 1,
  selectedNodeId,
  onSelectNode,
  onDrillDown,
  onClose,
}) => {
  const accent = DEPTH_ACCENTS[(depth - 1) % DEPTH_ACCENTS.length];
  const [flattenDepth, setFlattenDepth] = useState(initialFlattenDepth);
  const [renderMode, setRenderMode] = useState<"loading" | "grid" | "kv" | "pills">("loading");
  const [page, setPage] = useState<TablePage | null>(null);
  const [rows, setRows] = useState<TablePage["rows"]>([]);
  const [kvItems, setKvItems] = useState<NodeItem[]>([]);
  const [kvTotal, setKvTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);

  // Expanded nested sub-tables per row key (rowKey -> list of expanded child targets)
  const [expandedByRow, setExpandedByRow] = useState<Record<string, ExpandedSubTarget[]>>({});
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const loadInitial = useCallback(async () => {
    setLoading(true);
    setExpandedByRow({});
    try {
      if (kind === "object") {
        const childPage = await api.getChildrenPage(docId, nodeId, 0, SUB_PAGE_SIZE);
        const objCount = childPage.items.filter((it) => it.kind === "object").length;
        const isMapOfObjects =
          childPage.items.length >= 2 && objCount * 2 >= childPage.items.length;

        if (isMapOfObjects) {
          const tablePage = await api.queryTable(docId, {
            nodeId,
            flattenDepth,
            globalFilter: null,
            columnFilters: [],
            sortBy: null,
            sortDesc: false,
            offset: 0,
            limit: SUB_PAGE_SIZE,
          });
          setPage(tablePage);
          setRows(tablePage.rows);
          setRenderMode("grid");
        } else {
          setKvItems(childPage.items);
          setKvTotal(childPage.total);
          setPage(null);
          setRows([]);
          setRenderMode("kv");
        }
      } else {
        const tablePage = await api.queryTable(docId, {
          nodeId,
          flattenDepth,
          globalFilter: null,
          columnFilters: [],
          sortBy: null,
          sortDesc: false,
          offset: 0,
          limit: SUB_PAGE_SIZE,
        });
        setPage(tablePage);
        setRows(tablePage.rows);

        const isSingleValueCol =
          tablePage.columns.length === 1 && tablePage.columns[0].name === "$value";
        const allScalars =
          isSingleValueCol &&
          tablePage.rows.every((r) => {
            const c = r.cells[0];
            return !c || (c.kind !== "object" && c.kind !== "array");
          });
        setRenderMode(allScalars && tablePage.rows.length > 0 ? "pills" : "grid");
      }
    } catch {
      setPage(null);
      setRows([]);
      setKvItems([]);
    } finally {
      setLoading(false);
    }
  }, [docId, nodeId, kind, flattenDepth]);

  useEffect(() => {
    void loadInitial();
  }, [loadInitial]);

  const handleLoadMore = async () => {
    if (loadingMore) return;
    setLoadingMore(true);
    try {
      if (renderMode === "kv") {
        const nextPage = await api.getChildrenPage(
          docId,
          nodeId,
          kvItems.length,
          SUB_PAGE_SIZE
        );
        setKvItems((prev) => [...prev, ...nextPage.items]);
        setKvTotal(nextPage.total);
      } else if (page) {
        const nextPage = await api.queryTable(docId, {
          nodeId,
          flattenDepth,
          globalFilter: null,
          columnFilters: [],
          sortBy: null,
          sortDesc: false,
          offset: rows.length,
          limit: SUB_PAGE_SIZE,
        });
        setRows((prev) => [...prev, ...nextPage.rows]);
      }
    } finally {
      setLoadingMore(false);
    }
  };

  const toggleRowSubTarget = (rowKey: string, target: ExpandedSubTarget) => {
    setExpandedByRow((prev) => {
      const current = prev[rowKey] ?? [];
      const exists = current.some((t) => t.nodeId === target.nodeId);
      const nextList = exists
        ? current.filter((t) => t.nodeId !== target.nodeId)
        : [...current, target];
      if (nextList.length === 0) {
        const copy = { ...prev };
        delete copy[rowKey];
        return copy;
      }
      return { ...prev, [rowKey]: nextList };
    });
  };

  const closeRowSubTarget = (rowKey: string, targetNodeId: number) => {
    setExpandedByRow((prev) => {
      const current = prev[rowKey] ?? [];
      const nextList = current.filter((t) => t.nodeId !== targetNodeId);
      if (nextList.length === 0) {
        const copy = { ...prev };
        delete copy[rowKey];
        return copy;
      }
      return { ...prev, [rowKey]: nextList };
    });
  };

  const totalExpandedCount = useMemo(
    () => Object.values(expandedByRow).reduce((sum, list) => sum + list.length, 0),
    [expandedByRow]
  );

  // Check if current level has any expandable nested cells
  const hasNestedChildren = useMemo(() => {
    if (renderMode === "kv") {
      return kvItems.some((it) => isNestedContainer(it.kind, it.childCount));
    }
    if (renderMode === "grid") {
      return rows.some((r) =>
        r.cells.some((c) => c && isNestedContainer(c.kind, c.childCount))
      );
    }
    return false;
  }, [renderMode, kvItems, rows]);

  const expandFirstLevelChildren = () => {
    const next: Record<string, ExpandedSubTarget[]> = {};
    if (renderMode === "kv") {
      for (const item of kvItems.slice(0, 20)) {
        if (isNestedContainer(item.kind, item.childCount)) {
          const rKey = `kv-${item.id}`;
          next[rKey] = [
            {
              nodeId: item.id,
              label: item.key ?? `[${item.arrayIndex ?? 0}]`,
              kind: item.kind,
              childCount: item.childCount,
            },
          ];
        }
      }
    } else if (renderMode === "grid" && page) {
      for (const row of rows.slice(0, 15)) {
        const targets: ExpandedSubTarget[] = [];
        page.columns.forEach((col, ci) => {
          const cell = row.cells[ci];
          if (cell && isNestedContainer(cell.kind, cell.childCount)) {
            targets.push({
              nodeId: cell.nodeId,
              label: `[${row.rowIndex}].${col.name}`,
              kind: cell.kind,
              childCount: cell.childCount,
            });
          }
        });
        if (targets.length > 0) {
          next[`row-${row.nodeId}`] = targets;
        }
      }
    }
    setExpandedByRow(next);
  };

  const handleCopyCell = async (
    e: React.MouseEvent,
    cellKey: string,
    cellNodeId: number,
    cellKind: NodeKind,
    fallbackText: string
  ) => {
    e.stopPropagation();
    setCopiedKey(cellKey);
    try {
      const detail = await api.getNodeDetail(docId, cellNodeId);
      const raw = detail
        ? cellKind === "string"
          ? unescapeJsonString(detail.rawValue)
          : detail.rawValue
        : fallbackText;
      try {
        await writeText(raw);
      } catch {
        await navigator.clipboard.writeText(raw);
      }
    } catch {
      try {
        await writeText(fallbackText);
      } catch {
        await navigator.clipboard.writeText(fallbackText).catch(() => {});
      }
    }
    setTimeout(() => setCopiedKey(null), 1200);
  };

  const countLabel =
    renderMode === "kv"
      ? `${kvTotal} 个字段`
      : page
      ? `${page.totalRows} 行 · ${page.columns.length} 列`
      : "";

  return (
    <div
      className={`rounded-lg border border-[#263245] border-l-[3px] ${accent.border} bg-[#0b1017] overflow-hidden shadow-md`}
    >
      {/* Sub-table Header */}
      <div
        className={`px-2.5 py-1 border-b border-[#1f2939] ${accent.headerBg} flex items-center justify-between gap-2 flex-wrap select-none`}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className={`px-1.5 py-0 rounded text-[10px] font-mono font-semibold border shrink-0 ${accent.badge}`}
          >
            L{depth}
          </span>
          <span
            className="text-[11px] font-mono font-semibold text-slate-200 truncate"
            title={label}
          >
            {label}
          </span>
          {countLabel && (
            <span className="text-[10.5px] font-mono text-slate-400 shrink-0">
              ({countLabel})
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {/* Flatten depth switch for grid mode */}
          {renderMode === "grid" && (
            <div className="flex items-center gap-0.5 bg-[#0d1117] px-1.5 py-0.5 rounded border border-[#253042] text-[10px] font-mono">
              <Layers className="w-2.5 h-2.5 text-slate-500 mr-0.5" />
              {[1, 2, 3].map((d) => (
                <button
                  key={d}
                  onClick={() => setFlattenDepth(d)}
                  className={`px-1 rounded cursor-pointer ${
                    flattenDepth === d
                      ? "bg-sky-600 text-white"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                  title={`此子表扁平深度 ${d} 层`}
                >
                  {d}x
                </button>
              ))}
            </div>
          )}

          {/* Expand / Collapse all nested sub-tables at this level */}
          {hasNestedChildren &&
            (totalExpandedCount > 0 ? (
              <button
                onClick={() => setExpandedByRow({})}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] bg-[#141c28] hover:bg-[#1e2a3b] border border-[#29364a] text-slate-300 cursor-pointer"
                title="收起本层所有已展开的子表"
              >
                <Minimize2 className="w-2.5 h-2.5" />
                <span>收起({totalExpandedCount})</span>
              </button>
            ) : (
              <button
                onClick={expandFirstLevelChildren}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] bg-[#141c28] hover:bg-[#1e2a3b] border border-[#29364a] text-sky-300 cursor-pointer"
                title="展开本层包含子表的行"
              >
                <Maximize2 className="w-2.5 h-2.5" />
                <span>展开下级</span>
              </button>
            ))}

          {onDrillDown && (
            <button
              onClick={() => onDrillDown({ nodeId, label })}
              className="p-0.5 rounded hover:bg-sky-500/20 text-slate-400 hover:text-sky-300 cursor-pointer"
              title="全屏下钻查看此子表（支持筛选与导出 CSV）"
            >
              <CornerDownRight className="w-3.5 h-3.5" />
            </button>
          )}

          {onClose && (
            <button
              onClick={onClose}
              className="p-0.5 rounded hover:bg-slate-700/70 text-slate-400 hover:text-slate-100 cursor-pointer"
              title="收起此子表"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Body */}
      {loading ? (
        <div className="px-3 py-3 flex items-center gap-2 text-[11px] text-slate-400">
          <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-400" />
          <span>加载子表数据...</span>
        </div>
      ) : renderMode === "pills" ? (
        <div className="p-2 flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
          {rows.map((row) => {
            const cell = row.cells[0];
            if (!cell) return null;
            const cKey = `pill-${row.nodeId}`;
            return (
              <button
                key={row.nodeId}
                onClick={(e) => {
                  onSelectNode?.(cell.nodeId);
                  void handleCopyCell(e, cKey, cell.nodeId, cell.kind, cell.text);
                }}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#121924] hover:bg-[#192334] border border-[#253246] cursor-pointer transition-colors"
                title="点击复制"
              >
                <span className="text-[10px] text-slate-500">{row.rowIndex}:</span>
                <span className={CELL_STYLE[cell.kind]}>{cell.text}</span>
                {copiedKey === cKey && (
                  <Check className="w-3 h-3 text-emerald-400 shrink-0" />
                )}
              </button>
            );
          })}
          {page && rows.length < page.filteredRows && (
            <button
              onClick={() => void handleLoadMore()}
              disabled={loadingMore}
              className="px-2 py-0.5 rounded text-[11px] text-sky-400 hover:underline cursor-pointer"
            >
              {loadingMore
                ? "加载中..."
                : `加载更多 (+${page.filteredRows - rows.length})`}
            </button>
          )}
        </div>
      ) : renderMode === "kv" ? (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-[11px] font-mono">
            <thead>
              <tr className="bg-[#121924] text-slate-400 select-none">
                <th className="px-2.5 py-1 text-left border-b border-r border-[#1f2939] font-medium w-[180px]">
                  Key
                </th>
                <th className="px-2.5 py-1 text-left border-b border-[#1f2939] font-medium">
                  Value
                </th>
              </tr>
            </thead>
            <tbody>
              {kvItems.map((item, idx) => {
                const rowKey = `kv-${item.id}`;
                const nested = isNestedContainer(item.kind, item.childCount);
                const expandedList = expandedByRow[rowKey] ?? [];
                const isExpanded = expandedList.some((t) => t.nodeId === item.id);
                const isSel = selectedNodeId === item.id;
                const keyName = item.key ?? `[${item.arrayIndex ?? idx}]`;

                return (
                  <React.Fragment key={item.id}>
                    <tr
                      onClick={() => onSelectNode?.(item.id)}
                      className={`border-b border-[#18212f] ${
                        isSel
                          ? "bg-sky-500/15"
                          : idx % 2 === 1
                          ? "bg-[#0e141d] hover:bg-[#151e2c]"
                          : "bg-[#0b1017] hover:bg-[#151e2c]"
                      }`}
                    >
                      <td className="px-2.5 py-1 border-r border-[#1c2636] text-slate-300 align-top whitespace-nowrap">
                        {keyName}
                      </td>
                      <td className="px-2.5 py-1 align-top">
                        {nested ? (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectNode?.(item.id);
                              toggleRowSubTarget(rowKey, {
                                nodeId: item.id,
                                label: `${label}.${keyName}`,
                                kind: item.kind,
                                childCount: item.childCount,
                              });
                            }}
                            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10.5px] border cursor-pointer transition-colors ${
                              isExpanded
                                ? "bg-sky-500/20 border-sky-500/50 text-sky-200"
                                : "bg-[#151e2c] border-[#29384e] hover:border-sky-500/50"
                            } ${CELL_STYLE[item.kind]}`}
                          >
                            {isExpanded ? (
                              <ChevronDown className="w-3 h-3 shrink-0" />
                            ) : (
                              <ChevronRight className="w-3 h-3 shrink-0" />
                            )}
                            <span>
                              {item.kind === "array"
                                ? `[ ${item.childCount} items ]`
                                : `{ ${item.childCount} keys }`}
                            </span>
                          </button>
                        ) : (
                          <div className="group flex items-center justify-between gap-2">
                            <span className={`break-all ${CELL_STYLE[item.kind]}`}>
                              {item.preview}
                            </span>
                            <button
                              onClick={(e) =>
                                void handleCopyCell(
                                  e,
                                  rowKey,
                                  item.id,
                                  item.kind,
                                  item.preview
                                )
                              }
                              className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-slate-700 text-slate-400 hover:text-slate-100 cursor-pointer shrink-0"
                              title="复制完整值"
                            >
                              {copiedKey === rowKey ? (
                                <Check className="w-3 h-3 text-emerald-400" />
                              ) : (
                                <Copy className="w-3 h-3" />
                              )}
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                    {expandedList.length > 0 && (
                      <tr className="bg-[#090d13]">
                        <td colSpan={2} className="p-2 pl-4 border-b border-[#1c2636]">
                          <div className="space-y-2">
                            {expandedList.map((sub) => (
                              <InlineSubTable
                                key={sub.nodeId}
                                docId={docId}
                                nodeId={sub.nodeId}
                                label={sub.label}
                                kind={sub.kind}
                                depth={depth + 1}
                                initialFlattenDepth={flattenDepth}
                                selectedNodeId={selectedNodeId}
                                onSelectNode={onSelectNode}
                                onDrillDown={onDrillDown}
                                onClose={() => closeRowSubTarget(rowKey, sub.nodeId)}
                              />
                            ))}
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
          {kvItems.length < kvTotal && (
            <div className="px-3 py-1.5 border-t border-[#1c2636] bg-[#0e141d]">
              <button
                onClick={() => void handleLoadMore()}
                disabled={loadingMore}
                className="text-[11px] font-mono text-sky-400 hover:underline cursor-pointer"
              >
                {loadingMore
                  ? "加载中..."
                  : `加载更多字段 (剩余 ${kvTotal - kvItems.length})`}
              </button>
            </div>
          )}
        </div>
      ) : page ? (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-[11px] font-mono">
            <thead>
              <tr className="bg-[#131b26] text-slate-300 select-none">
                <th className="px-2 py-1 text-right border-b border-r border-[#212c3d] text-slate-500 font-normal w-9">
                  #
                </th>
                {page.columns.map((col) => (
                  <th
                    key={col.name}
                    className="px-2 py-1 text-left border-b border-r border-[#212c3d] font-medium whitespace-nowrap"
                  >
                    {col.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, ri) => {
                const rowKey = `row-${row.nodeId}`;
                const expandedList = expandedByRow[rowKey] ?? [];
                const isRowSel = selectedNodeId === row.nodeId;

                return (
                  <React.Fragment key={row.nodeId}>
                    <tr
                      onClick={() => onSelectNode?.(row.nodeId)}
                      className={`border-b border-[#18212f] ${
                        isRowSel
                          ? "bg-sky-500/15"
                          : ri % 2 === 1
                          ? "bg-[#0e141d] hover:bg-[#151f2e]"
                          : "bg-[#0b1017] hover:bg-[#151f2e]"
                      }`}
                    >
                      <td className="px-2 py-1 text-right border-r border-[#1c2636] text-slate-500 select-none">
                        {row.rowIndex}
                      </td>
                      {page.columns.map((col, ci) => {
                        const cell: TableCell | null | undefined = row.cells[ci];
                        if (!cell) {
                          return (
                            <td
                              key={col.name}
                              className="px-2 py-1 border-r border-[#1c2636] text-slate-600"
                            >
                              —
                            </td>
                          );
                        }
                        const nested = isNestedContainer(cell.kind, cell.childCount);
                        const isCellExpanded = expandedList.some(
                          (t) => t.nodeId === cell.nodeId
                        );
                        const isCellSel = selectedNodeId === cell.nodeId;
                        const cKey = `${row.nodeId}:${ci}`;

                        return (
                          <td
                            key={col.name}
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectNode?.(cell.nodeId);
                            }}
                            className={`px-2 py-1 border-r border-[#1c2636] max-w-[320px] ${
                              isCellSel
                                ? "ring-1 ring-inset ring-sky-400 bg-sky-500/10"
                                : ""
                            }`}
                          >
                            {nested ? (
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onSelectNode?.(cell.nodeId);
                                  toggleRowSubTarget(rowKey, {
                                    nodeId: cell.nodeId,
                                    label: `[${row.rowIndex}].${col.name}`,
                                    kind: cell.kind,
                                    childCount: cell.childCount,
                                  });
                                }}
                                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10.5px] border cursor-pointer transition-colors whitespace-nowrap ${
                                  isCellExpanded
                                    ? "bg-sky-500/20 border-sky-500/50 text-sky-200"
                                    : "bg-[#151e2c] border-[#28364a] hover:border-sky-500/50"
                                } ${CELL_STYLE[cell.kind]}`}
                                title={
                                  isCellExpanded
                                    ? "点击收起内联子表"
                                    : "点击在当前表格内展开子表"
                                }
                              >
                                {isCellExpanded ? (
                                  <ChevronDown className="w-3 h-3 shrink-0" />
                                ) : (
                                  <ChevronRight className="w-3 h-3 shrink-0" />
                                )}
                                <span>{cell.text}</span>
                              </button>
                            ) : (
                              <div className="group flex items-center justify-between gap-1.5 min-w-0">
                                <span
                                  className={`truncate ${CELL_STYLE[cell.kind]}`}
                                  title={cell.text}
                                >
                                  {cell.text}
                                </span>
                                <button
                                  onClick={(e) =>
                                    void handleCopyCell(
                                      e,
                                      cKey,
                                      cell.nodeId,
                                      cell.kind,
                                      cell.text
                                    )
                                  }
                                  className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-slate-700 text-slate-400 hover:text-slate-100 cursor-pointer shrink-0"
                                  title="复制完整值"
                                >
                                  {copiedKey === cKey ? (
                                    <Check className="w-3 h-3 text-emerald-400" />
                                  ) : (
                                    <Copy className="w-3 h-3" />
                                  )}
                                </button>
                              </div>
                            )}
                          </td>
                        );
                      })}
                    </tr>

                    {/* Nested sub-table row (recursive!) */}
                    {expandedList.length > 0 && (
                      <tr className="bg-[#080c12]">
                        <td
                          colSpan={page.columns.length + 1}
                          className="p-2 pl-5 border-b border-[#1c2636]"
                        >
                          <div className="space-y-2">
                            {expandedList.map((sub) => (
                              <InlineSubTable
                                key={sub.nodeId}
                                docId={docId}
                                nodeId={sub.nodeId}
                                label={sub.label}
                                kind={sub.kind}
                                depth={depth + 1}
                                initialFlattenDepth={flattenDepth}
                                selectedNodeId={selectedNodeId}
                                onSelectNode={onSelectNode}
                                onDrillDown={onDrillDown}
                                onClose={() => closeRowSubTarget(rowKey, sub.nodeId)}
                              />
                            ))}
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>

          {rows.length === 0 && (
            <div className="px-3 py-4 text-center text-[11px] text-slate-500">
              空集合
            </div>
          )}

          {rows.length < page.filteredRows && (
            <div className="px-3 py-1.5 border-t border-[#1c2636] bg-[#0e141d]">
              <button
                onClick={() => void handleLoadMore()}
                disabled={loadingMore}
                className="text-[11px] font-mono text-sky-400 hover:underline cursor-pointer"
              >
                {loadingMore
                  ? "加载中..."
                  : `加载更多行 (当前 ${rows.length} / ${page.filteredRows.toLocaleString()})`}
              </button>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
};
