/**
 * RichTreeTable — JSONt-style recursive inline table
 *
 * Layout: 2-column (key | value). Value cells can expand inline to show
 * nested objects as sub-tables, arrays as column-grids or pills.
 */
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from "react";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { Check, Copy, Loader2 } from "lucide-react";
import { api } from "../api";
import type { NodeItem, NodeKind } from "../types";
import { InlineSubTable } from "./InlineSubTable";

// ─── constants ────────────────────────────────────────────────────────────────

const CHILD_PAGE = 60;

// ─── types ────────────────────────────────────────────────────────────────────

interface LoadedSlice {
  items: NodeItem[];
  total: number;
}

interface RichCtxValue {
  docId: string;
  selectedNodeId: number;
  onSelectNode: (id: number) => void;
  expanded: Set<number>;
  cache: Record<number, LoadedSlice>;
  loading: Set<number>;
  toggle: (node: NodeItem) => void;
  loadMore: (nodeId: number, currentCount: number) => void;
  setCache: React.Dispatch<React.SetStateAction<Record<number, LoadedSlice>>>;
  setLoading: React.Dispatch<React.SetStateAction<Set<number>>>;
}

const RichCtx = createContext<RichCtxValue>({} as RichCtxValue);

// ─── value colors ─────────────────────────────────────────────────────────────

const VALUE_COLOR: Record<NodeKind, string> = {
  string: "text-emerald-400",
  number: "text-sky-400",
  bool: "text-orange-400",
  null: "text-slate-500 italic",
  object: "text-slate-400",
  array: "text-slate-400",
};

// ─── helpers ──────────────────────────────────────────────────────────────────

function typeLabel(node: NodeItem): string {
  if (node.kind === "object") return `Object{ ${node.childCount} }`;
  if (node.kind === "array") return `Array[ ${node.childCount} ]`;
  return node.kind;
}

function isScalar(kind: NodeKind) {
  return kind !== "object" && kind !== "array";
}

function displayValue(node: NodeItem): string {
  if (node.kind === "string") return node.preview;
  return node.preview;
}

// ─── copy hook ────────────────────────────────────────────────────────────────

function useCopy(docId: string) {
  const [copiedId, setCopiedId] = useState<number | null>(null);

  const copy = useCallback(
    async (e: React.MouseEvent, node: NodeItem) => {
      e.stopPropagation();
      try {
        const detail = await api.getNodeDetail(docId, node.id);
        let text = detail?.rawValue ?? node.preview;
        if (node.kind === "string") {
          const s = text.trim();
          if (s.startsWith('"') && s.endsWith('"')) {
            try { text = JSON.parse(s) as string; } catch { /* keep raw */ }
          }
        }
        try { await writeText(text); } catch { await navigator.clipboard.writeText(text); }
        setCopiedId(node.id);
        setTimeout(() => setCopiedId(null), 1200);
      } catch { /* ignore */ }
    },
    [docId]
  );

  return { copiedId, copy };
}

// ─── CopyButton ───────────────────────────────────────────────────────────────

function CopyButton({ node }: { node: NodeItem }) {
  const { docId } = useContext(RichCtx);
  const { copiedId, copy } = useCopy(docId);
  return (
    <button
      onClick={(e) => void copy(e, node)}
      className="opacity-0 group-hover:opacity-100 shrink-0 p-0.5 rounded hover:bg-slate-700 text-slate-500 hover:text-slate-200 cursor-pointer ml-1"
      title="复制完整值"
    >
      {copiedId === node.id ? (
        <Check className="w-3 h-3 text-emerald-400" />
      ) : (
        <Copy className="w-3 h-3" />
      )}
    </button>
  );
}

// ─── ToggleBtn ────────────────────────────────────────────────────────────────

function ToggleBtn({ node }: { node: NodeItem }) {
  const { expanded, toggle } = useContext(RichCtx);
  const open = expanded.has(node.id);
  return (
    <button
      onClick={(e) => { e.stopPropagation(); toggle(node); }}
      className="inline-flex items-center justify-center w-4 h-4 text-[10px] font-bold leading-none rounded border border-slate-600 text-slate-400 hover:border-sky-500 hover:text-sky-300 cursor-pointer ml-1 shrink-0"
      title={open ? "收起" : "展开"}
    >
      {open ? "−" : "+"}
    </button>
  );
}

// ─── ScalarCell ───────────────────────────────────────────────────────────────

function ScalarCell({ node }: { node: NodeItem }) {
  return (
    <span className={`group inline-flex items-center gap-0.5 ${VALUE_COLOR[node.kind]}`}>
      <span className="break-all">{displayValue(node)}</span>
      <CopyButton node={node} />
    </span>
  );
}

// ─── ArrayPills ───────────────────────────────────────────────────────────────

function ArrayPills({ items, total, nodeId }: { items: NodeItem[]; total: number; nodeId: number }) {
  const { loadMore } = useContext(RichCtx);
  return (
    <span className="inline-flex flex-wrap gap-1 items-center">
      {items.map((item) => (
        <span
          key={item.id}
          className={`inline-block px-1.5 py-px rounded border border-slate-700 text-[10px] ${VALUE_COLOR[item.kind]}`}
        >
          {displayValue(item)}
        </span>
      ))}
      {items.length < total && (
        <button
          onClick={() => loadMore(nodeId, items.length)}
          className="text-sky-400 text-[10px] hover:underline cursor-pointer"
        >
          +{total - items.length}
        </button>
      )}
    </span>
  );
}

// ─── ObjectRows ───────────────────────────────────────────────────────────────

function ObjectRows({ node }: { node: NodeItem }) {
  const { cache, loadMore, loading } = useContext(RichCtx);
  const slice = cache[node.id];
  const isLoading = loading.has(node.id);

  if (isLoading && !slice) {
    return (
      <tr>
        <td colSpan={2} className="px-3 py-1">
          <Loader2 className="w-3 h-3 animate-spin text-slate-500 inline" />
        </td>
      </tr>
    );
  }
  if (!slice) return null;

  return (
    <>
      {slice.items.map((child, idx) => (
        <NodeRow key={child.id} node={child} isEven={idx % 2 === 0} />
      ))}
      {slice.items.length < slice.total && (
        <tr>
          <td colSpan={2} className="px-3 py-1">
            <button
              onClick={() => loadMore(node.id, slice.items.length)}
              className="text-sky-400 text-[10px] hover:underline cursor-pointer"
            >
              {isLoading
                ? "加载中…"
                : `加载更多 (${slice.total - slice.items.length} 项)`}
            </button>
          </td>
        </tr>
      )}
    </>
  );
}

// ─── InlineGrid (array of objects — recursive multi-level sub-table) ─────────

function InlineGrid({ node }: { node: NodeItem }) {
  const { docId, selectedNodeId, onSelectNode } = useContext(RichCtx);
  const label =
    node.key !== null
      ? node.key
      : node.arrayIndex !== null
      ? `[${node.arrayIndex}]`
      : "items";
  return (
    <div className="my-1">
      <InlineSubTable
        docId={docId}
        nodeId={node.id}
        label={label}
        kind={node.kind}
        depth={1}
        initialFlattenDepth={1}
        selectedNodeId={selectedNodeId}
        onSelectNode={onSelectNode}
      />
    </div>
  );
}

// ─── ArrayRows (mixed/unknown array) ─────────────────────────────────────────

function ArrayRows({ node }: { node: NodeItem }) {
  const { cache, loadMore, loading } = useContext(RichCtx);
  const slice = cache[node.id];
  const isLoading = loading.has(node.id);

  if (isLoading && !slice) {
    return (
      <div className="px-2 py-1 text-slate-500 text-[10px] flex items-center gap-1">
        <Loader2 className="w-3 h-3 animate-spin" /> 加载中…
      </div>
    );
  }
  if (!slice) return null;

  return (
    <table className="border-collapse text-[11px] font-mono w-full">
      <tbody>
        {slice.items.map((item, idx) => (
          <NodeRow key={item.id} node={item} isEven={idx % 2 === 0} />
        ))}
        {slice.items.length < slice.total && (
          <tr>
            <td colSpan={2} className="px-3 py-1">
              <button
                onClick={() => loadMore(node.id, slice.items.length)}
                className="text-sky-400 text-[10px] hover:underline cursor-pointer"
              >
                {isLoading ? "加载中…" : `加载更多 (${slice.total - slice.items.length} 项)`}
              </button>
            </td>
          </tr>
        )}
      </tbody>
    </table>
  );
}

// ─── ContainerValue ───────────────────────────────────────────────────────────

function ContainerValue({ node }: { node: NodeItem }) {
  const { expanded, cache, loading } = useContext(RichCtx);
  const open = expanded.has(node.id);
  const slice = cache[node.id];

  // Determine array render mode from loaded children
  let arrayMode: "unknown" | "pills" | "grid" | "rows" = "unknown";
  if (node.kind === "array" && slice) {
    if (slice.items.length === 0) {
      arrayMode = "pills";
    } else if (slice.items.every((it) => isScalar(it.kind))) {
      arrayMode = "pills";
    } else if (slice.items.every((it) => it.kind === "object")) {
      arrayMode = "grid";
    } else {
      arrayMode = "rows";
    }
  }

  return (
    <span className="inline-block w-full">
      {/* Header line */}
      <span className="inline-flex items-center gap-0.5 select-none">
        <span className="text-slate-400 text-[11px]">{typeLabel(node)}</span>
        <ToggleBtn node={node} />
        {loading.has(node.id) && (
          <Loader2 className="w-3 h-3 animate-spin text-slate-500 ml-1 inline" />
        )}
      </span>

      {/* Expanded content */}
      {open && (
        <span className="block mt-0.5 ml-2 border-l border-[#2a3a52] pl-2">
          {node.kind === "object" && (
            <table className="border-collapse w-full">
              <tbody>
                <ObjectRows node={node} />
              </tbody>
            </table>
          )}

          {node.kind === "array" && slice && arrayMode === "pills" && (
            <ArrayPills items={slice.items} total={slice.total} nodeId={node.id} />
          )}

          {node.kind === "array" && arrayMode === "grid" && (
            <InlineGrid node={node} />
          )}

          {node.kind === "array" && arrayMode === "rows" && (
            <ArrayRows node={node} />
          )}

          {node.kind === "array" && arrayMode === "unknown" && (
            <span className="text-slate-500 text-[10px]">加载中…</span>
          )}
        </span>
      )}
    </span>
  );
}

// ─── NodeRow ──────────────────────────────────────────────────────────────────

function NodeRow({ node, isEven }: { node: NodeItem; isEven: boolean }) {
  const { selectedNodeId, onSelectNode } = useContext(RichCtx);
  const isSel = node.id === selectedNodeId;

  const keyLabel =
    node.key !== null
      ? `"${node.key}"`
      : node.arrayIndex !== null
      ? String(node.arrayIndex)
      : "$";

  const isContainer = node.kind === "object" || node.kind === "array";

  return (
    <tr
      onClick={() => onSelectNode(node.id)}
      className={`group border-b border-[#1a2234] cursor-pointer transition-colors ${
        isSel
          ? "bg-sky-500/12"
          : isEven
          ? "bg-[#0d1117] hover:bg-[#131922]"
          : "bg-[#0f141c] hover:bg-[#131922]"
      }`}
    >
      {/* Key col */}
      <td
        className="align-top px-3 py-1 whitespace-nowrap border-r border-[#1a2234] text-slate-400 select-none"
        style={{ width: "1px", minWidth: "120px", maxWidth: "240px" }}
      >
        {node.arrayIndex !== null ? (
          <span className="text-slate-500">{node.arrayIndex}</span>
        ) : (
          <span>{keyLabel}</span>
        )}
      </td>

      {/* Value col */}
      <td className="px-3 py-1 align-top">
        {isContainer ? (
          <ContainerValue node={node} />
        ) : (
          <ScalarCell node={node} />
        )}
      </td>
    </tr>
  );
}

// ─── RichTreeTable (exported) ──────────────────────────────────────────────────

interface RichTreeTableProps {
  docId: string;
  rootNode: NodeItem;
  selectedNodeId: number;
  onSelectNode: (id: number) => void;
}

export function RichTreeTable({
  docId,
  rootNode,
  selectedNodeId,
  onSelectNode,
}: RichTreeTableProps) {
  const [expanded, setExpanded] = useState<Set<number>>(
    () => new Set([rootNode.id])
  );
  const [cache, setCache] = useState<Record<number, LoadedSlice>>({});
  const [loading, setLoading] = useState<Set<number>>(new Set());

  const fetchChildren = useCallback(
    async (nodeId: number, offset: number, mode: "replace" | "append" = "replace") => {
      setLoading((prev) => new Set([...prev, nodeId]));
      try {
        const page = await api.getChildrenPage(docId, nodeId, offset, CHILD_PAGE);
        setCache((prev) => {
          if (mode === "append") {
            const ex = prev[nodeId];
            return {
              ...prev,
              [nodeId]: {
                items: [...(ex?.items ?? []), ...page.items],
                total: page.total,
              },
            };
          }
          return {
            ...prev,
            [nodeId]: { items: page.items, total: page.total },
          };
        });
      } finally {
        setLoading((prev) => {
          const next = new Set(prev);
          next.delete(nodeId);
          return next;
        });
      }
    },
    [docId]
  );

  // Reset when doc/root changes
  useEffect(() => {
    setExpanded(new Set([rootNode.id]));
    setCache({});
    if (rootNode.childCount > 0) {
      void fetchChildren(rootNode.id, 0);
    }
  }, [docId, rootNode.id, rootNode.childCount, fetchChildren]);

  const toggle = useCallback(
    (node: NodeItem) => {
      if (node.childCount === 0) return;
      setExpanded((prev) => {
        const next = new Set(prev);
        if (next.has(node.id)) {
          next.delete(node.id);
        } else {
          next.add(node.id);
          if (!cache[node.id]) {
            void fetchChildren(node.id, 0);
          }
        }
        return next;
      });
    },
    [cache, fetchChildren]
  );

  const loadMore = useCallback(
    (nodeId: number, currentCount: number) => {
      void fetchChildren(nodeId, currentCount, "append");
    },
    [fetchChildren]
  );

  const rootSlice = cache[rootNode.id];
  const isRootLoading = loading.has(rootNode.id);

  return (
    <RichCtx.Provider
      value={{
        docId,
        selectedNodeId,
        onSelectNode,
        expanded,
        cache,
        loading,
        toggle,
        loadMore,
        setCache,
        setLoading,
      }}
    >
      <div className="flex-1 overflow-auto bg-[#0d1117] text-[11px] font-mono">
        {isRootLoading && !rootSlice ? (
          <div className="flex items-center justify-center p-8 text-slate-500 gap-2">
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>加载中…</span>
          </div>
        ) : rootSlice ? (
          <table className="border-collapse w-full">
            <tbody>
              {rootSlice.items.map((child, idx) => (
                <NodeRow key={child.id} node={child} isEven={idx % 2 === 0} />
              ))}
              {rootSlice.items.length < rootSlice.total && (
                <tr>
                  <td colSpan={2} className="px-3 py-1">
                    <button
                      onClick={() => loadMore(rootNode.id, rootSlice.items.length)}
                      className="text-sky-400 text-[10px] hover:underline cursor-pointer"
                    >
                      {isRootLoading
                        ? "加载中…"
                        : `加载更多 (${rootSlice.total - rootSlice.items.length} 项)`}
                    </button>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        ) : null}
      </div>
    </RichCtx.Provider>
  );
}
