import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import {
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardPaste,
  Columns2,
  Diff,
  ExternalLink,
  EyeOff,
  Filter,
  KeyRound,
  Layers,
  LayoutGrid,
  Link2,
  Link2Off,
  Loader2,
  Plus,
  RotateCcw,
  Rows3,
  Search,
  Shuffle,
  Sparkles,
  Target,
  X,
} from "lucide-react";
import { api } from "../api";
import type { DocumentSummary, NodeKind, TableCell, TablePage, TableRow } from "../types";
import type { TableTarget } from "./TableView";
import { InlineSubTable, type ExpandedSubTarget } from "./InlineSubTable";

export interface CompareSessionItem {
  docId: string;
  name: string;
  summary: DocumentSummary;
  tableStack: TableTarget[];
}

interface TableCompareViewProps {
  sessions: CompareSessionItem[];
  selectedDocIds: string[];
  onChangeSelectedDocIds: (ids: string[]) => void;
  onFocusSingleDoc: (docId: string) => void;
  onQuickPasteClipboard: () => void;
  onOpenBatchPaste: () => void;
  onRenameDoc: (docId: string, newName: string) => void;
  onCloseDoc: (docId: string) => void;
}

const COMPARE_ROW_LIMIT = 2000;

const DOC_ACCENTS = [
  {
    dot: "bg-sky-400",
    badge: "bg-sky-500/15 text-sky-300 border-sky-500/40",
    headerBorder: "border-t-sky-500",
    chip: "text-sky-300",
  },
  {
    dot: "bg-emerald-400",
    badge: "bg-emerald-500/15 text-emerald-300 border-emerald-500/40",
    headerBorder: "border-t-emerald-500",
    chip: "text-emerald-300",
  },
  {
    dot: "bg-amber-400",
    badge: "bg-amber-500/15 text-amber-300 border-amber-500/40",
    headerBorder: "border-t-amber-500",
    chip: "text-amber-300",
  },
  {
    dot: "bg-violet-400",
    badge: "bg-violet-500/15 text-violet-300 border-violet-500/40",
    headerBorder: "border-t-violet-500",
    chip: "text-violet-300",
  },
  {
    dot: "bg-rose-400",
    badge: "bg-rose-500/15 text-rose-300 border-rose-500/40",
    headerBorder: "border-t-rose-500",
    chip: "text-rose-300",
  },
  {
    dot: "bg-cyan-400",
    badge: "bg-cyan-500/15 text-cyan-300 border-cyan-500/40",
    headerBorder: "border-t-cyan-500",
    chip: "text-cyan-300",
  },
];

const CELL_STYLE: Record<NodeKind, string> = {
  string: "text-emerald-300",
  number: "text-amber-300 text-right",
  bool: "text-fuchsia-300",
  null: "text-slate-500 italic",
  object: "text-indigo-300",
  array: "text-sky-300",
};

function getCellMap(page: TablePage | undefined, row: TableRow | undefined): Map<string, TableCell | null> {
  const m = new Map<string, TableCell | null>();
  if (!page || !row) return m;
  for (let i = 0; i < page.columns.length; i++) {
    m.set(page.columns[i].name, row.cells[i] ?? null);
  }
  return m;
}

function cellSignature(cell: TableCell | null | undefined): string {
  if (!cell) return "\u0000__MISSING__";
  return `${cell.kind}:${cell.text}`;
}

function tryNumericDelta(base: TableCell | null | undefined, other: TableCell | null | undefined): string | null {
  if (!base || !other) return null;
  if (base.kind !== "number" || other.kind !== "number") return null;
  const a = Number(base.text);
  const b = Number(other.text);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a === b) return null;
  const diff = b - a;
  const formatted = Number.isInteger(diff) ? String(diff) : diff.toFixed(2).replace(/\.?0+$/, "");
  return diff > 0 ? `+${formatted}` : formatted;
}

interface AlignedDiffRow {
  rowKey: string;
  status: "same" | "changed" | "added" | "removed";
  /** docId -> map of colName -> TableCell | null */
  cellsByDoc: Record<string, Map<string, TableCell | null> | null>;
  diffCols: Set<string>;
}

export const TableCompareView: React.FC<TableCompareViewProps> = ({
  sessions,
  selectedDocIds,
  onChangeSelectedDocIds,
  onFocusSingleDoc,
  onQuickPasteClipboard,
  onOpenBatchPaste,
  onRenameDoc,
  onCloseDoc,
}) => {
  const [compareMode, setCompareMode] = useState<"sideBySide" | "diff">("sideBySide");
  const [splitLayout, setSplitLayout] = useState<"columns" | "rows">("columns");
  const [flattenDepth, setFlattenDepth] = useState(1);
  const [globalFilter, setGlobalFilter] = useState("");
  const [debouncedGlobal, setDebouncedGlobal] = useState("");
  const [syncScroll, setSyncScroll] = useState(true);
  const [highlightDiff, setHighlightDiff] = useState(true);
  const [commonColsOnly, setCommonColsOnly] = useState(false);

  // Diff-mode options
  const [alignBy, setAlignBy] = useState<string>("__index__");
  const [onlyDiffRows, setOnlyDiffRows] = useState(false);
  const [onlyDiffCols, setOnlyDiffCols] = useState(false);
  const [statusFilter, setStatusFilter] = useState<"all" | "changed" | "added" | "removed" | "same">("all");
  const [excludedCols, setExcludedCols] = useState<Set<string>>(() => new Set());
  const [showExcludePicker, setShowExcludePicker] = useState(false);
  const [excludeSearch, setExcludeSearch] = useState("");
  const [colMenu, setColMenu] = useState<{ col: string; x: number; y: number } | null>(null);

  // Per-doc selected table nodeId override
  const [targetNodeByDoc, setTargetNodeByDoc] = useState<Record<string, number>>({});
  const [pagesByDoc, setPagesByDoc] = useState<Record<string, TablePage | null>>({});
  const [loadingByDoc, setLoadingByDoc] = useState<Record<string, boolean>>({});
  const [editingNameDocId, setEditingNameDocId] = useState<string | null>(null);
  const [editingNameDraft, setEditingNameDraft] = useState("");
  const [copyToast, setCopyToast] = useState<string | null>(null);

  const scrollRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const scrollLeaderRef = useRef<{ docId: string | null; timer: number | null }>({
    docId: null,
    timer: null,
  });
  const diffScrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    return () => {
      if (scrollLeaderRef.current.timer !== null) {
        window.clearTimeout(scrollLeaderRef.current.timer);
      }
    };
  }, []);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedGlobal(globalFilter), 180);
    return () => clearTimeout(t);
  }, [globalFilter]);

  const activeDocs = useMemo(() => {
    const map = new Map(sessions.map((s) => [s.docId, s]));
    const resolved = selectedDocIds
      .map((id) => map.get(id))
      .filter((s): s is CompareSessionItem => Boolean(s));
    if (resolved.length > 0) return resolved;
    return sessions.slice(0, 4);
  }, [sessions, selectedDocIds]);

  const baseDoc = activeDocs[0] ?? null;

  const getTargetNodeId = useCallback(
    (item: CompareSessionItem): number => {
      if (targetNodeByDoc[item.docId] !== undefined) {
        return targetNodeByDoc[item.docId];
      }
      const stackTop = item.tableStack[item.tableStack.length - 1];
      if (stackTop) return stackTop.nodeId;
      if (item.summary.tableCandidates[0]) return item.summary.tableCandidates[0].nodeId;
      return item.summary.root.id;
    },
    [targetNodeByDoc]
  );

  // Fetch table pages for all active compared docs in parallel
  useEffect(() => {
    if (activeDocs.length === 0) return;
    let cancelled = false;

    const nextLoading: Record<string, boolean> = {};
    for (const d of activeDocs) nextLoading[d.docId] = true;
    setLoadingByDoc(nextLoading);

    Promise.all(
      activeDocs.map(async (item) => {
        const nodeId = getTargetNodeId(item);
        try {
          const page = await api.queryTable(item.docId, {
            nodeId,
            flattenDepth,
            globalFilter: debouncedGlobal || null,
            columnFilters: [],
            sortBy: null,
            sortDesc: false,
            offset: 0,
            limit: COMPARE_ROW_LIMIT,
          });
          return [item.docId, page] as const;
        } catch {
          return [item.docId, null] as const;
        }
      })
    ).then((results) => {
      if (cancelled) return;
      const nextPages: Record<string, TablePage | null> = {};
      const doneLoading: Record<string, boolean> = {};
      for (const [docId, page] of results) {
        nextPages[docId] = page;
        doneLoading[docId] = false;
      }
      setPagesByDoc(nextPages);
      setLoadingByDoc(doneLoading);
    });

    return () => {
      cancelled = true;
    };
  }, [activeDocs, getTargetNodeId, flattenDepth, debouncedGlobal]);

  // Compute column union, intersection, and recommended join keys
  const { allColumns, commonColumns, colWidthMap, keyColumnCandidates } = useMemo(() => {
    const union: string[] = [];
    const seen = new Set<string>();
    const colCounts = new Map<string, number>();
    const widths = new Map<string, number>();

    const loadedDocs = activeDocs.filter((d) => pagesByDoc[d.docId]);
    for (const doc of loadedDocs) {
      const page = pagesByDoc[doc.docId];
      if (!page) continue;
      const docSeen = new Set<string>();
      for (const col of page.columns) {
        if (!seen.has(col.name)) {
          seen.add(col.name);
          union.push(col.name);
        }
        if (!docSeen.has(col.name)) {
          docSeen.add(col.name);
          colCounts.set(col.name, (colCounts.get(col.name) ?? 0) + 1);
        }
        const curW = widths.get(col.name) ?? 110;
        widths.set(col.name, Math.max(curW, Math.min(280, Math.max(110, col.estimatedWidth))));
      }
    }

    const common =
      loadedDocs.length > 0
        ? union.filter((c) => colCounts.get(c) === loadedDocs.length)
        : [];

    // Rank good primary-key candidates from common columns
    const keyPriority = ["id", "$key", "key", "code", "uuid", "traceId", "orderId", "flightNo", "name"];
    const rankedKeys = [...common].sort((a, b) => {
      const ia = keyPriority.findIndex((p) => p.toLowerCase() === a.toLowerCase());
      const ib = keyPriority.findIndex((p) => p.toLowerCase() === b.toLowerCase());
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.localeCompare(b);
    });

    return {
      allColumns: union,
      commonColumns: common,
      colWidthMap: widths,
      keyColumnCandidates: rankedKeys,
    };
  }, [activeDocs, pagesByDoc]);

  // Reset alignBy if the selected key column disappeared
  useEffect(() => {
    if (alignBy !== "__index__" && !commonColumns.includes(alignBy)) {
      setAlignBy("__index__");
    }
  }, [alignBy, commonColumns]);

  // Dismiss column header context menu on outside click or Escape
  useEffect(() => {
    if (!colMenu) return;
    const onDown = () => setColMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setColMenu(null);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [colMenu]);

  // Active columns that exist in current tables and are actually excluded
  const activeExcludedList = useMemo(
    () => allColumns.filter((c) => excludedCols.has(c)),
    [allColumns, excludedCols]
  );

  // Columns participating in diff calculation (excluded columns NEVER count toward diff!)
  const diffColumnsToCheck = useMemo(() => {
    const scope = commonColsOnly ? commonColumns : allColumns;
    return scope.filter((c) => !excludedCols.has(c));
  }, [allColumns, commonColumns, commonColsOnly, excludedCols]);

  const excludeColumn = useCallback((col: string) => {
    setExcludedCols((prev) => {
      const next = new Set(prev);
      next.add(col);
      return next;
    });
  }, []);

  const includeColumn = useCallback((col: string) => {
    setExcludedCols((prev) => {
      if (!prev.has(col)) return prev;
      const next = new Set(prev);
      next.delete(col);
      return next;
    });
  }, []);

  const toggleExcludeColumn = useCallback((col: string) => {
    setExcludedCols((prev) => {
      const next = new Set(prev);
      if (next.has(col)) next.delete(col);
      else next.add(col);
      return next;
    });
  }, []);

  const excludeAllExceptColumn = useCallback(
    (col: string) => {
      setExcludedCols((prev) => {
        const otherCols = allColumns.filter((c) => c !== col);
        const alreadyOnlyThis =
          !prev.has(col) && otherCols.length > 0 && otherCols.every((c) => prev.has(c));
        if (alreadyOnlyThis) {
          return new Set();
        }
        return new Set(otherCols);
      });
    },
    [allColumns]
  );

  const invertExcludedColumns = useCallback(() => {
    setExcludedCols((prev) => {
      const next = new Set<string>();
      for (const col of allColumns) {
        if (!prev.has(col)) next.add(col);
      }
      return next;
    });
  }, [allColumns]);

  const clearExcludedColumns = useCallback(() => {
    setExcludedCols(new Set());
  }, []);

  const openColContextMenu = useCallback((col: string, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const menuW = 240;
    const menuH = 165;
    const x = Math.min(e.clientX, window.innerWidth - menuW - 8);
    const y = Math.min(e.clientY, window.innerHeight - menuH - 8);
    setColMenu({ col, x: Math.max(8, x), y: Math.max(8, y) });
  }, []);

  // Compute row-aligned diff model across all active docs (strictly ignoring excludedCols)
  const diffModel = useMemo(() => {
    if (activeDocs.length === 0) {
      return {
        rows: [] as AlignedDiffRow[],
        changedCols: new Set<string>(),
        counts: { total: 0, changed: 0, added: 0, removed: 0, same: 0 },
      };
    }

    const baseId = activeDocs[0].docId;
    const rows: AlignedDiffRow[] = [];
    const changedCols = new Set<string>();
    const counts = { total: 0, changed: 0, added: 0, removed: 0, same: 0 };

    if (alignBy === "__index__") {
      const maxLen = Math.max(
        0,
        ...activeDocs.map((d) => pagesByDoc[d.docId]?.rows.length ?? 0)
      );

      for (let r = 0; r < maxLen; r++) {
        const cellsByDoc: Record<string, Map<string, TableCell | null> | null> = {};
        for (const doc of activeDocs) {
          const page = pagesByDoc[doc.docId];
          const row = page?.rows[r];
          cellsByDoc[doc.docId] = row ? getCellMap(page, row) : null;
        }
        const baseMap = cellsByDoc[baseId];
        const otherDocs = activeDocs.slice(1);
        const anyOtherPresent = otherDocs.some((d) => cellsByDoc[d.docId] !== null);
        const allOthersMissing = otherDocs.length > 0 && !anyOtherPresent;

        const diffCols = new Set<string>();
        let status: AlignedDiffRow["status"] = "same";

        if (!baseMap && anyOtherPresent) {
          status = "added";
          for (const c of diffColumnsToCheck) {
            if (otherDocs.some((d) => cellsByDoc[d.docId]?.get(c))) {
              diffCols.add(c);
              changedCols.add(c);
            }
          }
        } else if (baseMap && allOthersMissing) {
          status = "removed";
          for (const c of diffColumnsToCheck) {
            if (baseMap.get(c)) {
              diffCols.add(c);
              changedCols.add(c);
            }
          }
        } else if (baseMap) {
          for (const col of diffColumnsToCheck) {
            const baseSig = cellSignature(baseMap.get(col));
            for (const other of otherDocs) {
              const otherMap = cellsByDoc[other.docId];
              if (!otherMap) {
                diffCols.add(col);
                changedCols.add(col);
                break;
              }
              if (cellSignature(otherMap.get(col)) !== baseSig) {
                diffCols.add(col);
                changedCols.add(col);
                break;
              }
            }
          }
          if (diffCols.size > 0 || otherDocs.some((d) => cellsByDoc[d.docId] === null)) {
            status = "changed";
          }
        }

        counts.total++;
        counts[status]++;
        rows.push({
          rowKey: `#${r}`,
          status,
          cellsByDoc,
          diffCols,
        });
      }
    } else {
      // Align by key column value (preserving insertion order starting from base)
      const orderedKeys: string[] = [];
      const seenKeys = new Set<string>();
      const docKeyMaps: Record<string, Map<string, Map<string, TableCell | null>>> = {};

      for (const doc of activeDocs) {
        const page = pagesByDoc[doc.docId];
        const kMap = new Map<string, Map<string, TableCell | null>>();
        const dupCounter = new Map<string, number>();
        if (page) {
          const keyColIdx = page.columns.findIndex((c) => c.name === alignBy);
          for (let r = 0; r < page.rows.length; r++) {
            const row = page.rows[r];
            const rawKey =
              keyColIdx >= 0 && row.cells[keyColIdx]
                ? row.cells[keyColIdx]!.text
                : `(空 #${r})`;
            const dup = dupCounter.get(rawKey) ?? 0;
            dupCounter.set(rawKey, dup + 1);
            const uniqueKey = dup === 0 ? rawKey : `${rawKey} [${dup + 1}]`;
            if (!seenKeys.has(uniqueKey)) {
              seenKeys.add(uniqueKey);
              orderedKeys.push(uniqueKey);
            }
            kMap.set(uniqueKey, getCellMap(page, row));
          }
        }
        docKeyMaps[doc.docId] = kMap;
      }

      for (const key of orderedKeys) {
        const cellsByDoc: Record<string, Map<string, TableCell | null> | null> = {};
        for (const doc of activeDocs) {
          cellsByDoc[doc.docId] = docKeyMaps[doc.docId]?.get(key) ?? null;
        }
        const baseMap = cellsByDoc[baseId];
        const otherDocs = activeDocs.slice(1);
        const anyOtherPresent = otherDocs.some((d) => cellsByDoc[d.docId] !== null);
        const allOthersMissing = otherDocs.length > 0 && !anyOtherPresent;

        const diffCols = new Set<string>();
        let status: AlignedDiffRow["status"] = "same";

        if (!baseMap && anyOtherPresent) {
          status = "added";
          for (const c of diffColumnsToCheck) {
            if (otherDocs.some((d) => cellsByDoc[d.docId]?.get(c))) {
              diffCols.add(c);
              changedCols.add(c);
            }
          }
        } else if (baseMap && allOthersMissing) {
          status = "removed";
          for (const c of diffColumnsToCheck) {
            if (baseMap.get(c)) {
              diffCols.add(c);
              changedCols.add(c);
            }
          }
        } else if (baseMap) {
          for (const col of diffColumnsToCheck) {
            const baseSig = cellSignature(baseMap.get(col));
            for (const other of otherDocs) {
              const otherMap = cellsByDoc[other.docId];
              if (!otherMap) {
                diffCols.add(col);
                changedCols.add(col);
                break;
              }
              if (cellSignature(otherMap.get(col)) !== baseSig) {
                diffCols.add(col);
                changedCols.add(col);
                break;
              }
            }
          }
          if (diffCols.size > 0 || otherDocs.some((d) => cellsByDoc[d.docId] === null)) {
            status = "changed";
          }
        }

        counts.total++;
        counts[status]++;
        rows.push({
          rowKey: key,
          status,
          cellsByDoc,
          diffCols,
        });
      }
    }

    return { rows, changedCols, counts };
  }, [activeDocs, pagesByDoc, diffColumnsToCheck, alignBy]);

  // Filtered diff rows & columns
  const visibleDiffRows = useMemo(() => {
    return diffModel.rows.filter((r) => {
      if (onlyDiffRows && r.status === "same") return false;
      if (statusFilter !== "all" && r.status !== statusFilter) return false;
      return true;
    });
  }, [diffModel.rows, onlyDiffRows, statusFilter]);

  const visibleDiffCols = useMemo(() => {
    if (!onlyDiffCols) return diffColumnsToCheck;
    return diffColumnsToCheck.filter((c) => diffModel.changedCols.has(c));
  }, [diffColumnsToCheck, onlyDiffCols, diffModel.changedCols]);

  const diffRowHeight = activeDocs.length > 2 ? 46 : 36;
  const diffRowVirtualizer = useVirtualizer({
    count: visibleDiffRows.length,
    getScrollElement: () => diffScrollRef.current,
    estimateSize: () => diffRowHeight,
    overscan: 12,
  });

  useEffect(() => {
    diffRowVirtualizer.measure();
  }, [diffRowHeight, diffRowVirtualizer]);

  // Lookup map for side-by-side cell diff highlighting (rowIdx -> colName -> baseCell)
  const basePage = baseDoc ? pagesByDoc[baseDoc.docId] : null;
  const baseColSet = useMemo(
    () => new Set(basePage?.columns.map((c) => c.name) ?? []),
    [basePage]
  );
  const baseRowCellMaps = useMemo(() => {
    if (!basePage) return [];
    return basePage.rows.map((r) => getCellMap(basePage, r));
  }, [basePage]);

  const activeDocsRef = useRef(activeDocs);
  activeDocsRef.current = activeDocs;
  const syncScrollRef = useRef(syncScroll);
  syncScrollRef.current = syncScroll;

  const registerScrollEl = useCallback((docId: string, el: HTMLDivElement | null) => {
    if (el) {
      scrollRefs.current[docId] = el;
    } else {
      delete scrollRefs.current[docId];
    }
  }, []);

  const claimScrollLeader = useCallback((docId: string) => {
    scrollLeaderRef.current.docId = docId;
    if (scrollLeaderRef.current.timer !== null) {
      window.clearTimeout(scrollLeaderRef.current.timer);
    }
    scrollLeaderRef.current.timer = window.setTimeout(() => {
      scrollLeaderRef.current.docId = null;
      scrollLeaderRef.current.timer = null;
    }, 180);
  }, []);

  const handleSyncedScroll = useCallback(
    (sourceDocId: string) => {
      if (!syncScrollRef.current) return;
      const leader = scrollLeaderRef.current.docId;
      // Ignore programmatic scroll echoes triggered on follower panes
      if (leader !== null && leader !== sourceDocId) return;

      claimScrollLeader(sourceDocId);
      const srcEl = scrollRefs.current[sourceDocId];
      if (!srcEl) return;

      const targetTop = srcEl.scrollTop;
      const targetLeft = srcEl.scrollLeft;

      for (const doc of activeDocsRef.current) {
        if (doc.docId === sourceDocId) continue;
        const el = scrollRefs.current[doc.docId];
        if (!el) continue;

        const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
        const maxLeft = Math.max(0, el.scrollWidth - el.clientWidth);
        const clampedTop = Math.min(targetTop, maxTop);
        const clampedLeft = Math.min(targetLeft, maxLeft);

        if (Math.abs(el.scrollTop - clampedTop) >= 1) {
          el.scrollTop = clampedTop;
        }
        if (Math.abs(el.scrollLeft - clampedLeft) >= 1) {
          el.scrollLeft = clampedLeft;
        }
      }
    },
    [claimScrollLeader]
  );

  const toggleDocSelected = (docId: string) => {
    const exists = selectedDocIds.includes(docId);
    if (exists) {
      if (selectedDocIds.length <= 1) return;
      onChangeSelectedDocIds(selectedDocIds.filter((id) => id !== docId));
    } else {
      onChangeSelectedDocIds([...selectedDocIds, docId]);
    }
  };

  const makeBaseDoc = (docId: string) => {
    const rest = selectedDocIds.filter((id) => id !== docId);
    onChangeSelectedDocIds([docId, ...rest]);
  };

  const syncTableByPath = (sourcePath: string) => {
    const next: Record<string, number> = { ...targetNodeByDoc };
    for (const doc of activeDocs) {
      const match = doc.summary.tableCandidates.find(
        (c) => c.path === sourcePath || c.label === sourcePath
      );
      if (match) {
        next[doc.docId] = match.nodeId;
      }
    }
    setTargetNodeByDoc(next);
  };

  const copyText = async (text: string) => {
    try {
      await writeText(text);
    } catch {
      await navigator.clipboard.writeText(text).catch(() => {});
    }
    setCopyToast("已复制单元格内容");
    setTimeout(() => setCopyToast(null), 1600);
  };

  const commitRename = (docId: string) => {
    const trimmed = editingNameDraft.trim();
    if (trimmed) onRenameDoc(docId, trimmed);
    setEditingNameDocId(null);
  };

  if (sessions.length === 0) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-4 bg-[#0d1117] text-slate-400 p-8">
        <Columns2 className="w-10 h-10 text-sky-400/70" />
        <div className="text-sm text-slate-200 font-medium">
          还没有可对比的 JSON 文档
        </div>
        <div className="text-xs text-slate-500">
          直接按 <kbd className="px-1.5 py-0.5 rounded bg-[#161d28] border border-[#2a3446] font-mono text-slate-300">⌘V</kbd> 连续粘贴多份 JSON，或一次批量贴入多份 JSON 开始对比
        </div>
        <div className="flex items-center gap-2 mt-1">
          <button
            onClick={onQuickPasteClipboard}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer"
          >
            <ClipboardPaste className="w-3.5 h-3.5" />
            <span>从剪贴板粘贴 (⌘V)</span>
          </button>
          <button
            onClick={onOpenBatchPaste}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg bg-sky-600 hover:bg-sky-500 text-white cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>一次贴入多份 JSON</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col h-full bg-[#0d1117] overflow-hidden relative">
      {/* Row 1: Document Picker Bar */}
      <div className="px-3 py-2 border-b border-[#202836] bg-[#10151e] flex items-center justify-between gap-2 flex-wrap shrink-0">
        <div className="flex items-center gap-1.5 flex-wrap min-w-0">
          <span className="text-[11px] text-slate-400 font-medium mr-1">
            参与对比 ({activeDocs.length}/{sessions.length}):
          </span>
          {sessions.map((sess, idx) => {
            const accent = DOC_ACCENTS[idx % DOC_ACCENTS.length];
            const isSelected = activeDocs.some((d) => d.docId === sess.docId);
            const isBase = baseDoc?.docId === sess.docId;
            const page = pagesByDoc[sess.docId];
            return (
              <div
                key={sess.docId}
                className={`inline-flex items-center gap-1.5 pl-2 pr-1.5 py-0.5 rounded-lg text-xs border transition-colors ${
                  isSelected
                    ? accent.badge
                    : "bg-[#0d1117] border-[#242e3e] text-slate-500 hover:text-slate-300"
                }`}
              >
                <button
                  onClick={() => toggleDocSelected(sess.docId)}
                  className="inline-flex items-center gap-1.5 cursor-pointer"
                  title={isSelected ? "点击取消勾选此 JSON" : "点击加入对比"}
                >
                  <span className={`w-2 h-2 rounded-full ${isSelected ? accent.dot : "bg-slate-600"}`} />
                  <span className="font-mono max-w-[140px] truncate">{sess.name}</span>
                  {page && (
                    <span className="text-[10px] opacity-75 font-mono">
                      ({page.filteredRows}行)
                    </span>
                  )}
                </button>
                {isSelected && (
                  isBase ? (
                    <span className="px-1 py-0 text-[9.5px] rounded bg-white/10 font-semibold">
                      基准
                    </span>
                  ) : (
                    <button
                      onClick={() => makeBaseDoc(sess.docId)}
                      className="px-1 py-0 text-[9.5px] rounded hover:bg-white/10 opacity-70 hover:opacity-100 cursor-pointer"
                      title="设为对比基准表"
                    >
                      设基准
                    </button>
                  )
                )}
              </div>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            onClick={onQuickPasteClipboard}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-300 cursor-pointer"
            title="直接读取剪贴板新增一份 JSON 并加入对比 (⌘V)"
          >
            <ClipboardPaste className="w-3.5 h-3.5" />
            <span>秒贴一份</span>
          </button>
          <button
            onClick={onOpenBatchPaste}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded-lg bg-[#161e2b] hover:bg-[#1e293b] border border-[#2b374b] text-slate-200 cursor-pointer"
            title="打开多份粘贴弹窗 (⌘N)"
          >
            <Plus className="w-3.5 h-3.5 text-sky-400" />
            <span>批量贴入</span>
          </button>
        </div>
      </div>

      {/* Row 2: Unified Compare Toolbar */}
      <div className="px-3 py-2 border-b border-[#202836] bg-[#121822] flex items-center justify-between gap-2 flex-wrap shrink-0">
        <div className="flex items-center gap-2 flex-wrap">
          {/* Compare Mode Switcher */}
          <div className="flex items-center bg-[#0d1117] p-0.5 rounded-lg border border-[#263142] text-xs">
            <button
              onClick={() => setCompareMode("sideBySide")}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md cursor-pointer transition-colors ${
                compareMode === "sideBySide"
                  ? "bg-sky-600 text-white font-medium"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Columns2 className="w-3.5 h-3.5" />
              <span>并排多表</span>
            </button>
            <button
              onClick={() => setCompareMode("diff")}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md cursor-pointer transition-colors ${
                compareMode === "diff"
                  ? "bg-sky-600 text-white font-medium"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Diff className="w-3.5 h-3.5" />
              <span>差异对比</span>
              {activeDocs.length >= 2 && diffModel.counts.changed + diffModel.counts.added + diffModel.counts.removed > 0 && (
                <span className="ml-0.5 px-1.5 py-0 rounded-full text-[10px] font-mono bg-amber-500/25 text-amber-200">
                  {diffModel.counts.changed + diffModel.counts.added + diffModel.counts.removed}
                </span>
              )}
            </button>
          </div>

          {/* Shared Global Filter */}
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-2" />
            <input
              type="text"
              value={globalFilter}
              onChange={(e) => setGlobalFilter(e.target.value)}
              placeholder="同步过滤所有表格..."
              className="pl-8 pr-7 py-1 text-xs rounded-lg bg-[#0d1117] border border-[#263142] text-slate-100 w-48 focus:outline-none focus:border-sky-500"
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

          {/* Unified Flatten Depth */}
          <div className="flex items-center gap-1 bg-[#0d1117] px-2 py-1 rounded-lg border border-[#263142] text-[11px]">
            <Layers className="w-3.5 h-3.5 text-slate-400 mr-0.5" />
            <span className="text-slate-400 mr-0.5">扁平</span>
            {[1, 2, 3, 4].map((d) => (
              <button
                key={d}
                onClick={() => setFlattenDepth(d)}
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

          {/* Mode-specific controls */}
          {compareMode === "sideBySide" ? (
            <>
              <div className="flex items-center bg-[#0d1117] p-0.5 rounded-lg border border-[#263142] text-[11px]">
                <button
                  onClick={() => setSplitLayout("columns")}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded cursor-pointer ${
                    splitLayout === "columns"
                      ? "bg-[#1d283a] text-sky-300"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                  title="左右分栏并排"
                >
                  <LayoutGrid className="w-3 h-3" />
                  <span>左右</span>
                </button>
                <button
                  onClick={() => setSplitLayout("rows")}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded cursor-pointer ${
                    splitLayout === "rows"
                      ? "bg-[#1d283a] text-sky-300"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                  title="上下堆叠（适合宽表）"
                >
                  <Rows3 className="w-3 h-3" />
                  <span>上下</span>
                </button>
              </div>

              <button
                onClick={() => setSyncScroll((v) => !v)}
                className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded-lg border cursor-pointer ${
                  syncScroll
                    ? "bg-sky-500/15 border-sky-500/40 text-sky-300"
                    : "bg-[#0d1117] border-[#263142] text-slate-400 hover:text-slate-200"
                }`}
                title="同步所有并排表格的滚动位置"
              >
                {syncScroll ? <Link2 className="w-3.5 h-3.5" /> : <Link2Off className="w-3.5 h-3.5" />}
                <span>同步滚动</span>
              </button>

              <button
                onClick={() => setHighlightDiff((v) => !v)}
                className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded-lg border cursor-pointer ${
                  highlightDiff
                    ? "bg-amber-500/15 border-amber-500/40 text-amber-300"
                    : "bg-[#0d1117] border-[#263142] text-slate-400 hover:text-slate-200"
                }`}
                title="高亮与基准表值不同的单元格"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>标出差异</span>
              </button>
            </>
          ) : (
            <>
              {/* Key Column Alignment Selector */}
              <div className="inline-flex items-center gap-1.5 bg-[#0d1117] px-2 py-1 rounded-lg border border-[#263142] text-xs">
                <KeyRound className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                <span className="text-slate-400 text-[11px]">行对齐:</span>
                <select
                  value={alignBy}
                  onChange={(e) => setAlignBy(e.target.value)}
                  className="bg-transparent text-slate-100 font-mono text-[11px] focus:outline-none cursor-pointer"
                >
                  <option value="__index__" className="bg-[#131922]">
                    按行号 (#0, #1...)
                  </option>
                  {keyColumnCandidates.map((col) => (
                    <option key={col} value={col} className="bg-[#131922]">
                      按字段: {col}
                    </option>
                  ))}
                </select>
              </div>

              <button
                onClick={() => setOnlyDiffRows((v) => !v)}
                className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded-lg border cursor-pointer ${
                  onlyDiffRows
                    ? "bg-amber-500/15 border-amber-500/40 text-amber-300"
                    : "bg-[#0d1117] border-[#263142] text-slate-300 hover:bg-slate-800"
                }`}
              >
                <Filter className="w-3.5 h-3.5" />
                <span>仅看差异行</span>
              </button>

              <button
                onClick={() => setOnlyDiffCols((v) => !v)}
                className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded-lg border cursor-pointer ${
                  onlyDiffCols
                    ? "bg-violet-500/15 border-violet-500/40 text-violet-300"
                    : "bg-[#0d1117] border-[#263142] text-slate-300 hover:bg-slate-800"
                }`}
              >
                <Columns2 className="w-3.5 h-3.5" />
                <span>仅看差异列</span>
              </button>
            </>
          )}

          <button
            onClick={() => setCommonColsOnly((v) => !v)}
            className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] rounded-lg border cursor-pointer ${
              commonColsOnly
                ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300"
                : "bg-[#0d1117] border-[#263142] text-slate-400 hover:text-slate-200"
            }`}
            title="只显示所有对比表格都存在的公共列"
          >
            <span>公共列 ({commonColumns.length}/{allColumns.length})</span>
          </button>

          {/* Excluded Columns Manager Popover */}
          <div className="relative">
            <button
              onClick={() => setShowExcludePicker((v) => !v)}
              className={`inline-flex items-center gap-1 px-2.5 py-1 text-[11px] rounded-lg border cursor-pointer ${
                activeExcludedList.length > 0
                  ? "bg-rose-500/15 border-rose-500/40 text-rose-200"
                  : "bg-[#0d1117] border-[#263142] text-slate-400 hover:text-slate-200"
              }`}
              title="管理参与/排除 Diff 的列（也可直接在列头悬停或右键排除/反排除）"
            >
              <EyeOff className="w-3.5 h-3.5" />
              <span>
                排除列
                {activeExcludedList.length > 0 ? ` (${activeExcludedList.length})` : ""}
              </span>
            </button>

            {showExcludePicker && (
              <div className="absolute left-0 top-9 z-40 w-80 rounded-xl bg-[#161d28] border border-[#2e3a4e] shadow-2xl p-2.5 space-y-2">
                <div className="flex items-center justify-between gap-1.5">
                  <input
                    type="text"
                    value={excludeSearch}
                    onChange={(e) => setExcludeSearch(e.target.value)}
                    placeholder="搜索列名（取消勾选即排除出 Diff）..."
                    className="flex-1 px-2 py-1 text-xs rounded bg-[#0d1117] border border-[#263142] text-slate-100 focus:outline-none focus:border-sky-500"
                  />
                  <button
                    onClick={() => setShowExcludePicker(false)}
                    className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-slate-200 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="flex items-center justify-between gap-1 text-[11px] pb-1 border-b border-[#242e3e]">
                  <span className="text-slate-400 font-mono">
                    参与 {allColumns.length - activeExcludedList.length}/{allColumns.length}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={invertExcludedColumns}
                      className="inline-flex items-center gap-1 text-sky-400 hover:underline cursor-pointer"
                      title="把当前参与列与已排除列全部反转"
                    >
                      <Shuffle className="w-3 h-3" />
                      <span>反选排除</span>
                    </button>
                    <button
                      onClick={clearExcludedColumns}
                      className="inline-flex items-center gap-1 text-emerald-400 hover:underline cursor-pointer"
                      title="恢复全部列参与 Diff"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>全部恢复</span>
                    </button>
                  </div>
                </div>

                <div className="max-h-64 overflow-y-auto space-y-0.5 text-xs">
                  {allColumns
                    .filter((col) =>
                      col.toLowerCase().includes(excludeSearch.toLowerCase())
                    )
                    .map((col) => {
                      const excluded = excludedCols.has(col);
                      const hasDiff = diffModel.changedCols.has(col);
                      return (
                        <div
                          key={col}
                          className="group flex items-center justify-between gap-2 px-2 py-1 rounded hover:bg-slate-800/70"
                        >
                          <label className="flex items-center gap-2 min-w-0 flex-1 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={!excluded}
                              onChange={() => toggleExcludeColumn(col)}
                            />
                            <span
                              className={`font-mono text-[11px] truncate ${
                                excluded
                                  ? "text-slate-500 line-through"
                                  : hasDiff
                                  ? "text-amber-200"
                                  : "text-slate-200"
                              }`}
                              title={col}
                            >
                              {col}
                            </span>
                          </label>
                          <button
                            onClick={() => excludeAllExceptColumn(col)}
                            className="opacity-0 group-hover:opacity-100 px-1.5 py-0.5 text-[10px] rounded bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 cursor-pointer shrink-0"
                            title="反排除：仅保留此列参与对比"
                          >
                            仅留此列
                          </button>
                        </div>
                      );
                    })}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Summary pills on right */}
        {activeDocs.length >= 2 && (
          <div className="flex items-center gap-1.5 text-[11px] font-mono">
            <button
              onClick={() => setStatusFilter("all")}
              className={`px-2 py-0.5 rounded border cursor-pointer ${
                statusFilter === "all" && compareMode === "diff"
                  ? "bg-slate-700/60 border-slate-500 text-slate-100"
                  : "bg-[#0d1117] border-[#242e3e] text-slate-400"
              }`}
            >
              共 {diffModel.counts.total}
            </button>
            <button
              onClick={() => {
                setCompareMode("diff");
                setStatusFilter(statusFilter === "changed" ? "all" : "changed");
              }}
              className={`px-2 py-0.5 rounded border cursor-pointer ${
                statusFilter === "changed" && compareMode === "diff"
                  ? "bg-amber-500/25 border-amber-400 text-amber-200"
                  : "bg-amber-500/10 border-amber-500/30 text-amber-300"
              }`}
            >
              变更 {diffModel.counts.changed}
            </button>
            {diffModel.counts.added > 0 && (
              <button
                onClick={() => {
                  setCompareMode("diff");
                  setStatusFilter(statusFilter === "added" ? "all" : "added");
                }}
                className={`px-2 py-0.5 rounded border cursor-pointer ${
                  statusFilter === "added" && compareMode === "diff"
                    ? "bg-emerald-500/25 border-emerald-400 text-emerald-200"
                    : "bg-emerald-500/10 border-emerald-500/30 text-emerald-300"
                }`}
              >
                新增 {diffModel.counts.added}
              </button>
            )}
            {diffModel.counts.removed > 0 && (
              <button
                onClick={() => {
                  setCompareMode("diff");
                  setStatusFilter(statusFilter === "removed" ? "all" : "removed");
                }}
                className={`px-2 py-0.5 rounded border cursor-pointer ${
                  statusFilter === "removed" && compareMode === "diff"
                    ? "bg-rose-500/25 border-rose-400 text-rose-200"
                    : "bg-rose-500/10 border-rose-500/30 text-rose-300"
                }`}
              >
                缺失 {diffModel.counts.removed}
              </button>
            )}
            <button
              onClick={() => {
                setCompareMode("diff");
                setStatusFilter(statusFilter === "same" ? "all" : "same");
              }}
              className={`px-2 py-0.5 rounded border cursor-pointer ${
                statusFilter === "same" && compareMode === "diff"
                  ? "bg-slate-600/40 border-slate-400 text-slate-200"
                  : "bg-[#0d1117] border-[#242e3e] text-slate-500"
              }`}
            >
              一致 {diffModel.counts.same}
            </button>
          </div>
        )}
      </div>

      {/* Active Excluded Columns Strip (one-click restore / invert) */}
      {activeExcludedList.length > 0 && (
        <div className="px-3 py-1.5 bg-rose-950/20 border-b border-rose-500/25 flex items-center justify-between gap-2 flex-wrap shrink-0">
          <div className="flex items-center gap-1.5 flex-wrap min-w-0">
            <span className="inline-flex items-center gap-1 text-[11px] text-rose-300 font-medium shrink-0">
              <EyeOff className="w-3 h-3" />
              已排除 ({activeExcludedList.length} 列，不计入 Diff):
            </span>
            {activeExcludedList.slice(0, 14).map((col) => (
              <button
                key={col}
                onClick={() => includeColumn(col)}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-rose-500/12 hover:bg-rose-500/25 border border-rose-500/30 text-[10.5px] font-mono text-rose-200 cursor-pointer transition-colors"
                title={`点击恢复「${col}」参与对比`}
              >
                <span className="max-w-[140px] truncate">{col}</span>
                <X className="w-2.5 h-2.5 text-rose-300 shrink-0" />
              </button>
            ))}
            {activeExcludedList.length > 14 && (
              <button
                onClick={() => setShowExcludePicker(true)}
                className="text-[11px] font-mono text-rose-300 hover:underline cursor-pointer"
              >
                +{activeExcludedList.length - 14} 更多...
              </button>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0 text-[11px]">
            <button
              onClick={invertExcludedColumns}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#182130] hover:bg-[#223045] border border-[#2c3b52] text-sky-300 cursor-pointer"
              title="反选当前排除列与参与列"
            >
              <Shuffle className="w-3 h-3" />
              <span>反选</span>
            </button>
            <button
              onClick={clearExcludedColumns}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#182130] hover:bg-[#223045] border border-[#2c3b52] text-emerald-300 cursor-pointer"
              title="恢复所有列参与对比"
            >
              <RotateCcw className="w-3 h-3" />
              <span>全部恢复</span>
            </button>
          </div>
        </div>
      )}

      {/* Hint banner if only 1 JSON loaded */}
      {sessions.length === 1 && (
        <div className="px-3 py-1.5 bg-sky-500/10 border-b border-sky-500/25 text-xs text-sky-200 flex items-center justify-between gap-2 shrink-0">
          <span>
            当前只有 1 份 JSON。复制另一份 JSON 后直接按{" "}
            <kbd className="px-1.5 py-0.5 rounded bg-[#0d1117] border border-sky-500/30 font-mono text-[11px]">
              ⌘V
            </kbd>{" "}
            即可立即加入并排/差异对比！
          </span>
          <button
            onClick={onQuickPasteClipboard}
            className="px-2 py-0.5 rounded bg-sky-600 hover:bg-sky-500 text-white text-[11px] cursor-pointer shrink-0"
          >
            立即粘贴第 2 份
          </button>
        </div>
      )}

      {/* Main Content Area */}
      {compareMode === "sideBySide" ? (
        <div
          className={`flex-1 min-h-0 p-2 gap-2 grid overflow-hidden ${
            splitLayout === "rows"
              ? "grid-cols-1 auto-rows-fr overflow-y-auto"
              : activeDocs.length === 1
              ? "grid-cols-1"
              : activeDocs.length === 2
              ? "grid-cols-2"
              : activeDocs.length === 3
              ? "grid-cols-3"
              : "grid-cols-2 auto-rows-fr"
          }`}
        >
          {activeDocs.map((doc) => {
            const globalIdx = sessions.findIndex((s) => s.docId === doc.docId);
            const accent = DOC_ACCENTS[(globalIdx >= 0 ? globalIdx : 0) % DOC_ACCENTS.length];
            const isBase = baseDoc?.docId === doc.docId;
            const page = pagesByDoc[doc.docId] ?? null;
            const isLoading = loadingByDoc[doc.docId] ?? false;
            const curNodeId = getTargetNodeId(doc);
            const displayCols = page
              ? (commonColsOnly
                  ? page.columns.filter((c) => commonColumns.includes(c.name))
                  : page.columns
                ).filter((c) => !excludedCols.has(c.name))
              : [];

            return (
              <SideBySidePane
                key={doc.docId}
                doc={doc}
                accent={accent}
                isBase={isBase}
                page={page}
                loading={isLoading}
                currentNodeId={curNodeId}
                displayCols={displayCols}
                colWidthMap={colWidthMap}
                baseColSet={baseColSet}
                baseRowCellMaps={baseRowCellMaps}
                highlightDiff={highlightDiff && !isBase && activeDocs.length >= 2}
                editingName={editingNameDocId === doc.docId}
                editingDraft={editingNameDraft}
                onStartEditName={() => {
                  setEditingNameDocId(doc.docId);
                  setEditingNameDraft(doc.name);
                }}
                onChangeEditDraft={setEditingNameDraft}
                onCommitRename={() => commitRename(doc.docId)}
                onCancelRename={() => setEditingNameDocId(null)}
                onChangeTargetNode={(nid, path) => {
                  setTargetNodeByDoc((prev) => ({ ...prev, [doc.docId]: nid }));
                  if (isBase && path) {
                    // Optional: user can also click sync button
                  }
                }}
                onSyncPathToAll={syncTableByPath}
                onFocusSingle={() => onFocusSingleDoc(doc.docId)}
                onCloseDoc={() => onCloseDoc(doc.docId)}
                onCopyCell={copyText}
                onExcludeCol={excludeColumn}
                onExcludeOthersCol={excludeAllExceptColumn}
                onOpenColMenu={openColContextMenu}
                registerScrollEl={registerScrollEl}
                onClaimLeader={claimScrollLeader}
                onSyncedScroll={handleSyncedScroll}
              />
            );
          })}
        </div>
      ) : (
        /* Diff Table Mode */
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {activeDocs.length < 2 ? (
            <div className="flex-1 flex flex-col items-center justify-center gap-2 text-xs text-slate-400">
              <Diff className="w-8 h-8 text-slate-600" />
              <span>至少需要选择 2 份 JSON 才能展示逐单元格差异对比</span>
            </div>
          ) : (
            <div
              ref={diffScrollRef}
              className="flex-1 overflow-auto overscroll-none relative select-text"
              style={{ overflowAnchor: "none" }}
            >
              {visibleDiffCols.length === 0 ? (
                <div className="p-12 text-center text-xs text-slate-400 space-y-2">
                  <div>
                    {diffColumnsToCheck.length === 0 && activeExcludedList.length > 0
                      ? "当前已排除全部列，暂无参与对比的列"
                      : onlyDiffCols
                      ? activeExcludedList.length > 0
                        ? `参与对比的列完全一致（已排除 ${activeExcludedList.length} 列，不计入 Diff）🎉`
                        : "所有列的值完全一致，没有差异列 🎉（关闭「仅看差异列」可查看全部列）"
                      : "没有可显示的列"}
                  </div>
                  {diffColumnsToCheck.length === 0 && activeExcludedList.length > 0 && (
                    <button
                      onClick={clearExcludedColumns}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-xs cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>恢复全部列</span>
                    </button>
                  )}
                </div>
              ) : (
                <div
                  style={{
                    width: `${
                      130 +
                      visibleDiffCols.reduce(
                        (acc, col) => acc + Math.max(150, colWidthMap.get(col) ?? 150),
                        0
                      )
                    }px`,
                    minWidth: "100%",
                  }}
                >
                  {/* Sticky Header */}
                  <div className="sticky top-0 z-10 flex items-center bg-[#151c27] border-b border-[#283345] text-[11px] font-medium text-slate-300 select-none">
                    <div className="w-[130px] shrink-0 px-2.5 py-1.5 border-r border-[#232c3c] font-mono text-slate-400 truncate">
                      {alignBy === "__index__" ? "行 / 状态" : `${alignBy} / 状态`}
                    </div>
                    {visibleDiffCols.map((col) => {
                      const width = Math.max(150, colWidthMap.get(col) ?? 150);
                      const hasColDiff = diffModel.changedCols.has(col);
                      const isCommon = commonColumns.includes(col);
                      return (
                        <div
                          key={col}
                          style={{ width: `${width}px` }}
                          onContextMenu={(e) => openColContextMenu(col, e)}
                          className={`group shrink-0 px-2 py-1.5 border-r border-[#232c3c] flex items-center justify-between gap-1 font-mono ${
                            hasColDiff ? "bg-amber-500/8 text-amber-200" : "text-slate-200"
                          }`}
                          title={`${col} · 右键或悬停可排除/反排除当前列`}
                        >
                          <div className="flex items-center gap-1 min-w-0">
                            <span className="truncate">{col}</span>
                            {!isCommon && (
                              <span className="text-[9.5px] px-1 rounded bg-violet-500/20 text-violet-300 shrink-0">
                                非共有
                              </span>
                            )}
                          </div>
                          <div className="opacity-0 group-hover:opacity-100 flex items-center gap-0.5 shrink-0 transition-opacity">
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                excludeAllExceptColumn(col);
                              }}
                              className="p-0.5 rounded hover:bg-sky-500/25 text-slate-400 hover:text-sky-300 cursor-pointer"
                              title="反排除：仅保留当前列参与 Diff"
                            >
                              <Target className="w-3 h-3" />
                            </button>
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                excludeColumn(col);
                              }}
                              className="p-0.5 rounded hover:bg-rose-500/25 text-slate-400 hover:text-rose-300 cursor-pointer"
                              title="排除当前列（不计入 Diff）"
                            >
                              <EyeOff className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Virtualized Diff Rows */}
                  <div
                    style={{
                      height: `${diffRowVirtualizer.getTotalSize()}px`,
                      position: "relative",
                    }}
                  >
                    {diffRowVirtualizer.getVirtualItems().map((vRow) => {
                      const row = visibleDiffRows[vRow.index];
                      const statusStyle =
                        row.status === "changed"
                          ? "bg-amber-500/5 border-b-amber-500/15"
                          : row.status === "added"
                          ? "bg-emerald-500/7 border-b-emerald-500/20"
                          : row.status === "removed"
                          ? "bg-rose-500/7 border-b-rose-500/20"
                          : vRow.index % 2 === 1
                          ? "bg-[#0f141c] border-b-[#19212e]"
                          : "bg-[#0d1117] border-b-[#19212e]";

                      const statusBadge =
                        row.status === "changed"
                          ? { text: "变更", cls: "bg-amber-500/20 text-amber-300" }
                          : row.status === "added"
                          ? { text: "新增", cls: "bg-emerald-500/20 text-emerald-300" }
                          : row.status === "removed"
                          ? { text: "缺失", cls: "bg-rose-500/20 text-rose-300" }
                          : { text: "一致", cls: "bg-slate-700/40 text-slate-500" };

                      return (
                        <div
                          key={`${row.rowKey}-${vRow.index}`}
                          style={{
                            position: "absolute",
                            top: 0,
                            left: 0,
                            width: "100%",
                            height: `${vRow.size}px`,
                            transform: `translateY(${vRow.start}px)`,
                          }}
                          className={`flex items-stretch border-b font-mono text-[11px] ${statusStyle}`}
                        >
                          {/* Row Key & Status */}
                          <div className="w-[130px] shrink-0 px-2.5 border-r border-[#1e2736] flex items-center justify-between gap-1.5 overflow-hidden">
                            <span className="truncate text-slate-300" title={row.rowKey}>
                              {row.rowKey}
                            </span>
                            <span className={`px-1.5 py-0 rounded text-[9.5px] shrink-0 ${statusBadge.cls}`}>
                              {statusBadge.text}
                            </span>
                          </div>

                          {/* Columns */}
                          {visibleDiffCols.map((col) => {
                            const width = Math.max(150, colWidthMap.get(col) ?? 150);
                            const isDiff = row.diffCols.has(col);
                            const baseCell = baseDoc
                              ? row.cellsByDoc[baseDoc.docId]?.get(col) ?? null
                              : null;

                            if (!isDiff) {
                              return (
                                <div
                                  key={col}
                                  style={{ width: `${width}px` }}
                                  onClick={() => baseCell && void copyText(baseCell.text)}
                                  className="shrink-0 px-2.5 border-r border-[#1c2432] flex items-center overflow-hidden cursor-pointer hover:bg-white/5"
                                  title={baseCell ? `${baseCell.text} (点击复制)` : "无此字段"}
                                >
                                  {baseCell ? (
                                    <span className={`truncate ${CELL_STYLE[baseCell.kind]} opacity-85`}>
                                      {baseCell.text}
                                    </span>
                                  ) : (
                                    <span className="text-slate-600">—</span>
                                  )}
                                </div>
                              );
                            }

                            // Diff cell: show Base vs each differing doc compactly
                            return (
                              <div
                                key={col}
                                style={{ width: `${width}px` }}
                                className="shrink-0 px-2 py-0.5 border-r border-amber-500/25 bg-amber-500/10 flex flex-col justify-center overflow-hidden gap-0.5"
                              >
                                {activeDocs.map((doc) => {
                                  const gIdx = sessions.findIndex((s) => s.docId === doc.docId);
                                  const accent =
                                    DOC_ACCENTS[(gIdx >= 0 ? gIdx : 0) % DOC_ACCENTS.length];
                                  const cell = row.cellsByDoc[doc.docId]?.get(col) ?? null;
                                  const isBase = doc.docId === baseDoc?.docId;
                                  const delta = !isBase ? tryNumericDelta(baseCell, cell) : null;
                                  return (
                                    <div
                                      key={doc.docId}
                                      onClick={() => cell && void copyText(cell.text)}
                                      className="flex items-center gap-1 min-w-0 leading-tight cursor-pointer hover:bg-white/5 rounded px-0.5"
                                      title={`${doc.name}: ${cell ? cell.text : "缺失"} (点击复制)`}
                                    >
                                      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${accent.dot}`} />
                                      <span
                                        className={`truncate text-[10.5px] ${
                                          cell
                                            ? isBase
                                              ? "text-slate-300"
                                              : CELL_STYLE[cell.kind]
                                            : "text-rose-400/70 italic"
                                        }`}
                                      >
                                        {cell ? cell.text : "∅"}
                                      </span>
                                      {delta && (
                                        <span
                                          className={`text-[9.5px] shrink-0 px-1 rounded ${
                                            delta.startsWith("+")
                                              ? "bg-emerald-500/20 text-emerald-300"
                                              : "bg-rose-500/20 text-rose-300"
                                          }`}
                                        >
                                          {delta}
                                        </span>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            );
                          })}
                        </div>
                      );
                    })}
                  </div>

                  {visibleDiffRows.length === 0 && (
                    <div className="p-12 text-center text-xs text-slate-400">
                      当前筛选条件下无匹配行（所有行均完全一致 🎉）
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Column Header Context Menu */}
      {colMenu && (
        <div
          style={{ left: `${colMenu.x}px`, top: `${colMenu.y}px` }}
          onMouseDown={(e) => e.stopPropagation()}
          className="fixed z-50 w-60 rounded-xl bg-[#161e2b] border border-[#304057] shadow-2xl py-1.5 text-xs select-none"
        >
          <div className="px-3 py-1 border-b border-[#253143] font-mono text-[11px] text-slate-400 truncate">
            列: <span className="text-slate-100">{colMenu.col}</span>
          </div>
          <button
            onClick={() => {
              excludeColumn(colMenu.col);
              setColMenu(null);
            }}
            className="w-full px-3 py-1.5 text-left flex items-center gap-2 text-rose-200 hover:bg-rose-500/15 cursor-pointer"
          >
            <EyeOff className="w-3.5 h-3.5 text-rose-400 shrink-0" />
            <span>排除当前列（不计入 Diff）</span>
          </button>
          <button
            onClick={() => {
              excludeAllExceptColumn(colMenu.col);
              setColMenu(null);
            }}
            className="w-full px-3 py-1.5 text-left flex items-center gap-2 text-sky-200 hover:bg-sky-500/15 cursor-pointer"
          >
            <Target className="w-3.5 h-3.5 text-sky-400 shrink-0" />
            <span>反排除：仅对比当前列</span>
          </button>
          <div className="my-1 border-t border-[#253143]" />
          <button
            onClick={() => {
              invertExcludedColumns();
              setColMenu(null);
            }}
            className="w-full px-3 py-1.5 text-left flex items-center gap-2 text-slate-200 hover:bg-slate-700/50 cursor-pointer"
          >
            <Shuffle className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <span>反选全部排除列</span>
          </button>
          {activeExcludedList.length > 0 && (
            <button
              onClick={() => {
                clearExcludedColumns();
                setColMenu(null);
              }}
              className="w-full px-3 py-1.5 text-left flex items-center gap-2 text-emerald-300 hover:bg-emerald-500/15 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span>恢复全部已排除列 ({activeExcludedList.length})</span>
            </button>
          )}
        </div>
      )}

      {/* Copy Toast */}
      {copyToast && (
        <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-50 pointer-events-none">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-[#1e2a3a] border border-emerald-500/35 text-emerald-300 text-xs font-mono shadow-lg">
            <Check className="w-3.5 h-3.5" />
            <span>{copyToast}</span>
          </div>
        </div>
      )}
    </div>
  );
};

/* ──────────────────────────────────────────────────────────────────────────────
 * Side-by-Side Single Pane (Virtualized)
 * ────────────────────────────────────────────────────────────────────────────── */

interface SideBySidePaneProps {
  doc: CompareSessionItem;
  accent: (typeof DOC_ACCENTS)[number];
  isBase: boolean;
  page: TablePage | null;
  loading: boolean;
  currentNodeId: number;
  displayCols: TablePage["columns"];
  colWidthMap: Map<string, number>;
  baseColSet: Set<string>;
  baseRowCellMaps: Map<string, TableCell | null>[];
  highlightDiff: boolean;
  editingName: boolean;
  editingDraft: string;
  onStartEditName: () => void;
  onChangeEditDraft: (v: string) => void;
  onCommitRename: () => void;
  onCancelRename: () => void;
  onChangeTargetNode: (nodeId: number, path?: string) => void;
  onSyncPathToAll: (path: string) => void;
  onFocusSingle: () => void;
  onCloseDoc: () => void;
  onCopyCell: (text: string) => void;
  onExcludeCol: (col: string) => void;
  onExcludeOthersCol: (col: string) => void;
  onOpenColMenu: (col: string, e: React.MouseEvent) => void;
  registerScrollEl: (docId: string, el: HTMLDivElement | null) => void;
  onClaimLeader: (docId: string) => void;
  onSyncedScroll: (docId: string) => void;
}

const SideBySidePane: React.FC<SideBySidePaneProps> = React.memo(({
  doc,
  accent,
  isBase,
  page,
  loading,
  currentNodeId,
  displayCols,
  colWidthMap,
  baseColSet,
  baseRowCellMaps,
  highlightDiff,
  editingName,
  editingDraft,
  onStartEditName,
  onChangeEditDraft,
  onCommitRename,
  onCancelRename,
  onChangeTargetNode,
  onSyncPathToAll,
  onFocusSingle,
  onCloseDoc,
  onCopyCell,
  onExcludeCol,
  onExcludeOthersCol,
  onOpenColMenu,
  registerScrollEl,
  onClaimLeader,
  onSyncedScroll,
}) => {
  const localScrollRef = useRef<HTMLDivElement | null>(null);
  const [expandedSubTables, setExpandedSubTables] = useState<
    Record<number, ExpandedSubTarget[]>
  >({});
  const [paneViewportWidth, setPaneViewportWidth] = useState(0);

  useEffect(() => {
    registerScrollEl(doc.docId, localScrollRef.current);
    return () => registerScrollEl(doc.docId, null);
  }, [doc.docId, registerScrollEl]);

  useEffect(() => {
    setExpandedSubTables({});
  }, [doc.docId, currentNodeId]);

  useEffect(() => {
    const el = localScrollRef.current;
    if (!el) return;
    const update = () => setPaneViewportWidth(el.clientWidth);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [page]);

  const toggleSubTable = (rowNodeId: number, target: ExpandedSubTarget) => {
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
  };

  const closeSubTable = (rowNodeId: number, targetNodeId: number) => {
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
  };

  const colIndexByName = useMemo(() => {
    const m = new Map<string, number>();
    if (!page) return m;
    page.columns.forEach((c, i) => m.set(c.name, i));
    return m;
  }, [page]);

  const totalWidth = useMemo(() => {
    return (
      42 +
      displayCols.reduce(
        (acc, c) => acc + Math.max(100, colWidthMap.get(c.name) ?? c.estimatedWidth),
        0
      )
    );
  }, [displayCols, colWidthMap]);

  const hasAnyExpanded = useMemo(
    () => Object.keys(expandedSubTables).length > 0,
    [expandedSubTables]
  );

  const rowVirtualizer = useVirtualizer({
    count: page?.rows.length ?? 0,
    getScrollElement: () => localScrollRef.current,
    estimateSize: () => 26,
    overscan: 14,
  });

  useEffect(() => {
    if (!hasAnyExpanded) {
      rowVirtualizer.measure();
    }
  }, [hasAnyExpanded, rowVirtualizer]);

  const candidates = doc.summary.tableCandidates;
  const currentCand = candidates.find((c) => c.nodeId === currentNodeId);

  return (
    <div
      className={`flex flex-col min-h-0 min-w-0 rounded-lg bg-[#0f141c] border border-[#242e3e] border-t-2 ${accent.headerBorder} overflow-hidden`}
    >
      {/* Pane Header */}
      <div className="px-2.5 py-1.5 bg-[#121822] border-b border-[#202836] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className={`w-2 h-2 rounded-full shrink-0 ${accent.dot}`} />
          {editingName ? (
            <input
              autoFocus
              value={editingDraft}
              onChange={(e) => onChangeEditDraft(e.target.value)}
              onBlur={onCommitRename}
              onKeyDown={(e) => {
                if (e.key === "Enter") onCommitRename();
                if (e.key === "Escape") onCancelRename();
              }}
              className="px-1.5 py-0.5 text-xs font-mono rounded bg-[#0d1117] border border-sky-500 text-slate-100 w-36 focus:outline-none"
            />
          ) : (
            <span
              onDoubleClick={onStartEditName}
              className="text-xs font-medium font-mono text-slate-100 truncate cursor-text"
              title="双击重命名此 JSON"
            >
              {doc.name}
            </span>
          )}
          {isBase && (
            <span className="px-1.5 py-0 text-[10px] rounded bg-sky-500/20 text-sky-300 border border-sky-500/30 shrink-0">
              基准
            </span>
          )}

          {/* Candidate table selector for this JSON */}
          {candidates.length > 1 && (
            <select
              value={currentNodeId}
              onChange={(e) => {
                const nid = Number(e.target.value);
                const found = candidates.find((c) => c.nodeId === nid);
                onChangeTargetNode(nid, found?.path);
              }}
              className="ml-1 px-1.5 py-0.5 text-[11px] font-mono rounded bg-[#0d1117] border border-[#2a3446] text-slate-300 max-w-[130px] focus:outline-none cursor-pointer"
              title="切换此 JSON 内的数据表"
            >
              {candidates.map((c) => (
                <option key={c.nodeId} value={c.nodeId} className="bg-[#131922]">
                  {c.label} ({c.rowCount})
                </option>
              ))}
            </select>
          )}
          {candidates.length > 1 && currentCand && (
            <button
              onClick={() => onSyncPathToAll(currentCand.path)}
              className="text-[10px] px-1.5 py-0.5 rounded bg-[#182130] hover:bg-[#222f44] text-slate-400 hover:text-sky-300 cursor-pointer shrink-0"
              title={`将所有对比 JSON 切换到同名表 ${currentCand.path}`}
            >
              同步表
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {page && (
            <span className="text-[10.5px] font-mono text-slate-400">
              {page.filteredRows.toLocaleString()}
              {page.filteredRows > COMPARE_ROW_LIMIT ? ` (前${COMPARE_ROW_LIMIT})` : ""}行 ·{" "}
              {displayCols.length}列
            </span>
          )}
          <button
            onClick={onFocusSingle}
            className="p-1 rounded hover:bg-[#1e2736] text-slate-400 hover:text-sky-300 cursor-pointer"
            title="单独展开完整表格视图"
          >
            <ExternalLink className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={onCloseDoc}
            className="p-1 rounded hover:bg-[#1e2736] text-slate-500 hover:text-rose-400 cursor-pointer"
            title="关闭此 JSON"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Virtualized Table Body */}
      <div
        ref={localScrollRef}
        onWheel={() => onClaimLeader(doc.docId)}
        onPointerDown={() => onClaimLeader(doc.docId)}
        onTouchStart={() => onClaimLeader(doc.docId)}
        onScroll={() => onSyncedScroll(doc.docId)}
        className="flex-1 overflow-auto overscroll-none relative select-text bg-[#0d1117]"
        style={{ overflowAnchor: "none" }}
      >
        {loading && !page && (
          <div className="absolute inset-0 flex items-center justify-center bg-[#0d1117]/70 z-20">
            <Loader2 className="w-5 h-5 animate-spin text-sky-400" />
          </div>
        )}

        {page && (
          <div style={{ width: `${Math.max(totalWidth, 360)}px`, minWidth: "100%" }}>
            {/* Sticky Header */}
            <div className="sticky top-0 z-10 flex items-center bg-[#151c27] border-b border-[#283345] text-[11px] font-medium text-slate-300 select-none">
              <div className="w-[42px] shrink-0 px-1.5 py-1 border-r border-[#232c3c] text-slate-500 font-mono text-right">
                #
              </div>
              {displayCols.map((col) => {
                const width = Math.max(100, colWidthMap.get(col.name) ?? col.estimatedWidth);
                const isExtraCol = highlightDiff && !baseColSet.has(col.name);
                return (
                  <div
                    key={col.name}
                    style={{ width: `${width}px` }}
                    onContextMenu={(e) => onOpenColMenu(col.name, e)}
                    className={`group shrink-0 px-2 py-1 border-r border-[#232c3c] font-mono flex items-center justify-between gap-1 ${
                      isExtraCol ? "bg-emerald-500/12 text-emerald-300" : "text-slate-200"
                    }`}
                    title={
                      isExtraCol
                        ? `${col.name}（基准表无此列 · 右键或悬停可排除/反排除）`
                        : `${col.name} · 右键或悬停可排除/反排除当前列`
                    }
                  >
                    <span className="truncate">{col.name}</span>
                    <div className="opacity-0 group-hover:opacity-100 flex items-center gap-0.5 shrink-0 transition-opacity">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onExcludeOthersCol(col.name);
                        }}
                        className="p-0.5 rounded hover:bg-sky-500/25 text-slate-400 hover:text-sky-300 cursor-pointer"
                        title="反排除：仅保留当前列参与对比"
                      >
                        <Target className="w-3 h-3" />
                      </button>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onExcludeCol(col.name);
                        }}
                        className="p-0.5 rounded hover:bg-rose-500/25 text-slate-400 hover:text-rose-300 cursor-pointer"
                        title="排除当前列（不计入 Diff）"
                      >
                        <EyeOff className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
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
                const baseRowMap = highlightDiff ? baseRowCellMaps[vRow.index] : undefined;
                const isExtraRow = highlightDiff && !baseRowMap;
                const rowExpandedList = expandedSubTables[row.nodeId] ?? [];
                const hasExpanded = rowExpandedList.length > 0;

                return (
                  <div
                    key={row.nodeId}
                    data-index={vRow.index}
                    ref={hasAnyExpanded ? rowVirtualizer.measureElement : undefined}
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: "100%",
                      height: hasAnyExpanded ? undefined : "26px",
                      transform: `translateY(${vRow.start}px)`,
                      willChange: "transform",
                    }}
                  >
                    <div
                      className={`box-border h-[26px] flex items-center border-b border-[#19212e] font-mono text-[11px] ${
                        hasExpanded
                          ? "bg-sky-500/10 border-b-sky-500/30"
                          : isExtraRow
                          ? "bg-emerald-500/8"
                          : vRow.index % 2 === 1
                          ? "bg-[#0f141c]"
                          : "bg-[#0d1117]"
                      }`}
                    >
                      <div className="w-[42px] shrink-0 h-full px-1.5 flex items-center justify-end border-r border-[#1c2432] text-slate-500">
                        {row.rowIndex}
                      </div>
                      {displayCols.map((col) => {
                        const width = Math.max(100, colWidthMap.get(col.name) ?? col.estimatedWidth);
                        const colIdx = colIndexByName.get(col.name) ?? -1;
                        const cell = colIdx >= 0 ? row.cells[colIdx] : null;
                        const baseCell = baseRowMap ? baseRowMap.get(col.name) ?? null : undefined;
                        const isCellDiff =
                          highlightDiff &&
                          baseRowMap !== undefined &&
                          cellSignature(cell) !== cellSignature(baseCell);
                        const canExpand =
                          cell !== null &&
                          (cell.kind === "object" || cell.kind === "array") &&
                          cell.childCount > 0;
                        const isCellExpanded =
                          cell !== null &&
                          rowExpandedList.some((t) => t.nodeId === cell.nodeId);

                        return (
                          <div
                            key={col.name}
                            style={{ width: `${width}px` }}
                            onClick={() => {
                              if (!cell) return;
                              if (canExpand) {
                                toggleSubTable(row.nodeId, {
                                  nodeId: cell.nodeId,
                                  label: `[${row.rowIndex}].${col.name}`,
                                  kind: cell.kind,
                                  childCount: cell.childCount,
                                });
                              } else {
                                onCopyCell(cell.text);
                              }
                            }}
                            className={`shrink-0 h-full px-2 flex items-center border-r border-[#1c2432] overflow-hidden cursor-pointer hover:bg-white/5 ${
                              isCellDiff
                                ? "bg-amber-500/18 ring-1 ring-inset ring-amber-400/50"
                                : ""
                            }`}
                            title={
                              canExpand
                                ? `${cell.text} · 点击在当前表展开子表`
                                : isCellDiff
                                ? `当前: ${cell ? cell.text : "∅"}\n基准: ${baseCell ? baseCell.text : "∅"}\n(点击复制)`
                                : cell
                                ? `${cell.text} (点击复制)`
                                : ""
                            }
                          >
                            {cell ? (
                              canExpand ? (
                                <span
                                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] border truncate ${
                                    isCellExpanded
                                      ? "bg-sky-500/20 border-sky-500/50 text-sky-200"
                                      : "bg-[#17202e] border-[#28364a]"
                                  } ${CELL_STYLE[cell.kind]}`}
                                >
                                  {isCellExpanded ? (
                                    <ChevronDown className="w-3 h-3 shrink-0" />
                                  ) : (
                                    <ChevronRight className="w-3 h-3 shrink-0" />
                                  )}
                                  <span className="truncate">{cell.text}</span>
                                </span>
                              ) : (
                                <span className={`truncate ${CELL_STYLE[cell.kind]}`}>
                                  {cell.text}
                                </span>
                              )
                            ) : (
                              <span className="text-slate-600">—</span>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    {hasExpanded && (
                      <div
                        className="sticky left-0 px-2.5 py-2 pl-5 bg-[#080c12] border-b border-[#223044] space-y-2"
                        style={{
                          width: paneViewportWidth > 0 ? `${paneViewportWidth}px` : "100%",
                        }}
                      >
                        {rowExpandedList.map((sub) => (
                          <InlineSubTable
                            key={sub.nodeId}
                            docId={doc.docId}
                            nodeId={sub.nodeId}
                            label={sub.label}
                            kind={sub.kind}
                            depth={1}
                            initialFlattenDepth={1}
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
              <div className="p-8 text-center text-xs text-slate-500">无匹配数据</div>
            )}
          </div>
        )}
      </div>
    </div>
  );
});
