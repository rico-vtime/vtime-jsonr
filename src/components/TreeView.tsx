import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ChevronRight,
  ChevronDown,
  Table2,
  MoreHorizontal,
  Loader2,
} from "lucide-react";
import { api } from "../api";
import type { NodeItem, NodeKind } from "../types";

interface ChildSliceState {
  startOffset: number;
  total: number;
  items: NodeItem[];
  loading: boolean;
}

type FlatRow =
  | {
      type: "node";
      node: NodeItem;
      depth: number;
    }
  | {
      type: "loadMore";
      parentId: number;
      depth: number;
      direction: "prev" | "next";
      remaining: number;
      nextOffset: number;
    };

interface TreeViewProps {
  docId: string;
  rootNode: NodeItem;
  selectedNodeId: number;
  jumpToRequest: { nodeId: number; ancestorIds: number[]; seq: number } | null;
  onSelectNode: (nodeId: number) => void;
  onOpenAsTable: (nodeId: number, label: string) => void;
}

const PAGE_SIZE = 200;

const KIND_COLOR: Record<NodeKind, string> = {
  object: "text-indigo-400",
  array: "text-sky-400",
  string: "text-emerald-400",
  number: "text-amber-400",
  bool: "text-fuchsia-400",
  null: "text-slate-500 italic",
};

export const TreeView: React.FC<TreeViewProps> = ({
  docId,
  rootNode,
  selectedNodeId,
  jumpToRequest,
  onSelectNode,
  onOpenAsTable,
}) => {
  const [expanded, setExpanded] = useState<Set<number>>(() => new Set([rootNode.id]));
  const [childrenMap, setChildrenMap] = useState<Record<number, ChildSliceState>>({});
  const scrollRef = useRef<HTMLDivElement>(null);

  const loadChildrenWindow = useCallback(
    async (parentId: number, offset: number, mode: "replace" | "append" | "prepend") => {
      setChildrenMap((prev) => ({
        ...prev,
        [parentId]: {
          startOffset: prev[parentId]?.startOffset ?? offset,
          total: prev[parentId]?.total ?? 0,
          items: prev[parentId]?.items ?? [],
          loading: true,
        },
      }));
      try {
        const page = await api.getChildrenPage(docId, parentId, offset, PAGE_SIZE);
        setChildrenMap((prev) => {
          const cur = prev[parentId];
          if (mode === "append" && cur && cur.items.length > 0) {
            return {
              ...prev,
              [parentId]: {
                startOffset: cur.startOffset,
                total: page.total,
                items: [...cur.items, ...page.items],
                loading: false,
              },
            };
          }
          if (mode === "prepend" && cur && cur.items.length > 0) {
            return {
              ...prev,
              [parentId]: {
                startOffset: page.offset,
                total: page.total,
                items: [...page.items, ...cur.items],
                loading: false,
              },
            };
          }
          return {
            ...prev,
            [parentId]: {
              startOffset: page.offset,
              total: page.total,
              items: page.items,
              loading: false,
            },
          };
        });
      } catch {
        setChildrenMap((prev) => ({
          ...prev,
          [parentId]: {
            startOffset: prev[parentId]?.startOffset ?? 0,
            total: prev[parentId]?.total ?? 0,
            items: prev[parentId]?.items ?? [],
            loading: false,
          },
        }));
      }
    },
    [docId]
  );

  // Reset and auto-expand root on document change
  useEffect(() => {
    setExpanded(new Set([rootNode.id]));
    setChildrenMap({});
    if (rootNode.childCount > 0) {
      loadChildrenWindow(rootNode.id, 0, "replace");
    }
  }, [docId, rootNode.id, rootNode.childCount, loadChildrenWindow]);

  // Handle jumping to a search hit (expand ancestors + load window containing target)
  useEffect(() => {
    if (!jumpToRequest) return;
    let cancelled = false;

    const doJump = async () => {
      const { nodeId, ancestorIds } = jumpToRequest;
      if (ancestorIds.length === 0) return;

      // Fetch DTOs for ancestors so we know arrayIndex if any ancestor is inside a huge array
      const ancestorDtos = await api.getNodesByIds(docId, ancestorIds);
      if (cancelled) return;

      const idxMap = new Map<number, NodeItem>();
      for (const dto of ancestorDtos) {
        idxMap.set(dto.id, dto);
      }

      // Ensure every parent along the chain has a loaded window containing its child
      for (let i = 0; i < ancestorIds.length - 1; i++) {
        const pid = ancestorIds[i];
        const cid = ancestorIds[i + 1];
        const childDto = idxMap.get(cid);
        const existing = childrenMap[pid];
        const alreadyLoaded = existing?.items.some((it) => it.id === cid);
        if (!alreadyLoaded) {
          let targetOffset = 0;
          if (childDto?.arrayIndex != null) {
            targetOffset = Math.max(0, childDto.arrayIndex - 40);
          } else {
            // For large object keys beyond page 1, find position or load page 0 first
            targetOffset = 0;
          }
          await loadChildrenWindow(pid, targetOffset, "replace");
          if (cancelled) return;

          // If it's a large object and wasn't in first page, scan pages until found (capped)
          if (childDto?.arrayIndex == null) {
            let offset = PAGE_SIZE;
            for (let step = 0; step < 25; step++) {
              const page = await api.getChildrenPage(docId, pid, offset, PAGE_SIZE);
              if (cancelled) return;
              if (page.items.length === 0) break;
              const hit = page.items.some((it) => it.id === cid);
              setChildrenMap((prev) => ({
                ...prev,
                [pid]: {
                  startOffset: prev[pid]?.startOffset ?? 0,
                  total: page.total,
                  items: [...(prev[pid]?.items ?? []), ...page.items],
                  loading: false,
                },
              }));
              if (hit || offset + PAGE_SIZE >= page.total) break;
              offset += PAGE_SIZE;
            }
          }
        }
      }

      setExpanded((prev) => {
        const next = new Set(prev);
        for (let i = 0; i < ancestorIds.length - 1; i++) {
          next.add(ancestorIds[i]);
        }
        return next;
      });

      onSelectNode(nodeId);
    };

    doJump();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jumpToRequest?.seq]);

  const toggleExpand = useCallback(
    (node: NodeItem) => {
      if (node.childCount === 0) return;
      setExpanded((prev) => {
        const next = new Set(prev);
        if (next.has(node.id)) {
          next.delete(node.id);
        } else {
          next.add(node.id);
          if (!childrenMap[node.id]) {
            loadChildrenWindow(node.id, 0, "replace");
          }
        }
        return next;
      });
    },
    [childrenMap, loadChildrenWindow]
  );

  // Flatten visible tree rows
  const flatRows = useMemo<FlatRow[]>(() => {
    const rows: FlatRow[] = [];
    const visit = (node: NodeItem, depth: number) => {
      rows.push({ type: "node", node, depth });
      if (node.childCount > 0 && expanded.has(node.id)) {
        const slice = childrenMap[node.id];
        if (!slice) return;
        if (slice.startOffset > 0) {
          const step = Math.min(PAGE_SIZE, slice.startOffset);
          rows.push({
            type: "loadMore",
            parentId: node.id,
            depth: depth + 1,
            direction: "prev",
            remaining: slice.startOffset,
            nextOffset: slice.startOffset - step,
          });
        }
        for (const child of slice.items) {
          visit(child, depth + 1);
        }
        const loadedEnd = slice.startOffset + slice.items.length;
        if (loadedEnd < slice.total) {
          rows.push({
            type: "loadMore",
            parentId: node.id,
            depth: depth + 1,
            direction: "next",
            remaining: slice.total - loadedEnd,
            nextOffset: loadedEnd,
          });
        }
      }
    };
    visit(rootNode, 0);
    return rows;
  }, [rootNode, expanded, childrenMap]);

  const virtualizer = useVirtualizer({
    count: flatRows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 22,
    overscan: 20,
  });

  // Scroll selected node into view when jumping
  useEffect(() => {
    if (!jumpToRequest) return;
    const idx = flatRows.findIndex(
      (r) => r.type === "node" && r.node.id === jumpToRequest.nodeId
    );
    if (idx >= 0) {
      virtualizer.scrollToIndex(idx, { align: "center" });
    }
  }, [flatRows, jumpToRequest, virtualizer]);

  return (
    <div
      ref={scrollRef}
      className="flex-1 overflow-auto bg-[#0d1117] font-mono text-[11px] select-none"
    >
      <div
        style={{
          height: `${virtualizer.getTotalSize()}px`,
          width: "100%",
          position: "relative",
        }}
      >
        {virtualizer.getVirtualItems().map((vRow) => {
          const row = flatRows[vRow.index];
          if (row.type === "loadMore") {
            const slice = childrenMap[row.parentId];
            return (
              <div
                key={`more-${row.parentId}-${row.direction}`}
                style={{
                  position: "absolute",
                  top: 0,
                  left: 0,
                  width: "100%",
                  height: `${vRow.size}px`,
                  transform: `translateY(${vRow.start}px)`,
                  paddingLeft: `${row.depth * 18 + 12}px`,
                }}
                className="flex items-center"
              >
                <button
                  onClick={() =>
                    loadChildrenWindow(
                      row.parentId,
                      row.nextOffset,
                      row.direction === "next" ? "append" : "prepend"
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-2.5 py-0.5 text-[11px] rounded bg-slate-800/70 hover:bg-slate-700 text-sky-300 cursor-pointer"
                >
                  {slice?.loading ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <MoreHorizontal className="w-3 h-3" />
                  )}
                  <span>
                    {row.direction === "prev"
                      ? `加载前 ${Math.min(PAGE_SIZE, row.remaining)} 项 (上方还有 ${row.remaining.toLocaleString()} 项)`
                      : `加载更多 (${row.remaining.toLocaleString()} 项未展开)`}
                  </span>
                </button>
              </div>
            );
          }

          const { node, depth } = row;
          const isSelected = node.id === selectedNodeId;
          const isContainer = node.kind === "object" || node.kind === "array";
          const isExpanded = expanded.has(node.id);

          return (
            <div
              key={node.id}
              onClick={() => onSelectNode(node.id)}
              onDoubleClick={() => isContainer && toggleExpand(node)}
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                width: "100%",
                height: `${vRow.size}px`,
                transform: `translateY(${vRow.start}px)`,
                paddingLeft: `${depth * 18 + 8}px`,
              }}
              className={`group flex items-center gap-1.5 pr-3 border-b border-transparent cursor-pointer transition-colors ${
                isSelected
                  ? "bg-sky-500/18 text-slate-100 border-l-2 border-l-sky-400"
                  : "hover:bg-[#161d28] text-slate-300"
              }`}
            >
              {/* Disclosure arrow */}
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  toggleExpand(node);
                }}
                className={`w-4 h-4 flex items-center justify-center rounded hover:bg-slate-700/60 shrink-0 ${
                  node.childCount > 0 ? "text-slate-400" : "opacity-0 pointer-events-none"
                }`}
              >
                {isExpanded ? (
                  <ChevronDown className="w-3.5 h-3.5" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5" />
                )}
              </button>

              {/* Key or Array Index */}
              {node.key !== null ? (
                <span className="text-sky-300 shrink-0 max-w-[240px] truncate">
                  &quot;{node.key}&quot;
                  <span className="text-slate-500">:</span>
                </span>
              ) : node.arrayIndex !== null ? (
                <span className="text-slate-500 text-[11px] shrink-0">
                  [{node.arrayIndex}]
                </span>
              ) : (
                <span className="text-violet-300 font-semibold shrink-0">$</span>
              )}

              {/* Value / Container badge */}
              {isContainer ? (
                <span className="flex items-center gap-1.5 min-w-0">
                  <span
                    className={`text-[10px] px-1.5 py-0 rounded bg-[#1b2331] border border-[#2a3445] ${KIND_COLOR[node.kind]}`}
                  >
                    {node.kind === "object"
                      ? `{${node.childCount}}`
                      : `[${node.childCount.toLocaleString()}]`}
                  </span>
                  <span className="text-slate-400 truncate text-[11.5px]">
                    {node.preview}
                  </span>
                </span>
              ) : (
                <span className={`truncate ${KIND_COLOR[node.kind]}`}>
                  {node.kind === "string" ? `"${node.preview}"` : node.preview}
                </span>
              )}

              {/* Quick Table action on hover */}
              {node.isTableFriendly && (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenAsTable(node.id, node.key || `[${node.arrayIndex ?? "$"}]`);
                  }}
                  className="ml-auto opacity-0 group-hover:opacity-100 inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] rounded bg-sky-500/15 hover:bg-sky-500/30 text-sky-300 border border-sky-500/30 shrink-0 cursor-pointer"
                  title="以表格模式查看此节点"
                >
                  <Table2 className="w-3 h-3" />
                  <span>表格</span>
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
