import React, { useEffect, useState } from "react";
import { ChevronRight, Table2, MoreHorizontal } from "lucide-react";
import { api } from "../api";
import type { NodeItem, NodeKind } from "../types";

interface ColumnsViewProps {
  docId: string;
  rootNode: NodeItem;
  selectedNodeId: number;
  onSelectNode: (nodeId: number) => void;
  onOpenAsTable: (nodeId: number, label: string) => void;
}

interface ColumnPane {
  parentId: number;
  title: string;
  items: NodeItem[];
  total: number;
  selectedChildId: number | null;
}

const COL_PAGE = 150;

const KIND_DOT: Record<NodeKind, string> = {
  object: "bg-indigo-400",
  array: "bg-sky-400",
  string: "bg-emerald-400",
  number: "bg-amber-400",
  bool: "bg-fuchsia-400",
  null: "bg-slate-500",
};

export const ColumnsView: React.FC<ColumnsViewProps> = ({
  docId,
  rootNode,
  selectedNodeId,
  onSelectNode,
  onOpenAsTable,
}) => {
  const [panes, setPanes] = useState<ColumnPane[]>([]);

  useEffect(() => {
    let cancelled = false;
    const init = async () => {
      if (rootNode.childCount === 0) {
        setPanes([]);
        return;
      }
      const page = await api.getChildrenPage(docId, rootNode.id, 0, COL_PAGE);
      if (cancelled) return;
      setPanes([
        {
          parentId: rootNode.id,
          title: "$",
          items: page.items,
          total: page.total,
          selectedChildId: null,
        },
      ]);
    };
    init();
    return () => {
      cancelled = true;
    };
  }, [docId, rootNode.id, rootNode.childCount]);

  const handleSelectItem = async (paneIdx: number, item: NodeItem) => {
    onSelectNode(item.id);
    const basePanes = panes.slice(0, paneIdx + 1).map((p, idx) =>
      idx === paneIdx ? { ...p, selectedChildId: item.id } : p
    );

    if ((item.kind === "object" || item.kind === "array") && item.childCount > 0) {
      const page = await api.getChildrenPage(docId, item.id, 0, COL_PAGE);
      setPanes([
        ...basePanes,
        {
          parentId: item.id,
          title: item.key ?? `[${item.arrayIndex ?? 0}]`,
          items: page.items,
          total: page.total,
          selectedChildId: null,
        },
      ]);
    } else {
      setPanes(basePanes);
    }
  };

  const loadMorePane = async (paneIdx: number) => {
    const pane = panes[paneIdx];
    const page = await api.getChildrenPage(docId, pane.parentId, pane.items.length, COL_PAGE);
    setPanes((prev) =>
      prev.map((p, idx) =>
        idx === paneIdx ? { ...p, items: [...p.items, ...page.items], total: page.total } : p
      )
    );
  };

  return (
    <div className="flex-1 flex overflow-x-auto bg-[#0d1117] divide-x divide-[#1f2735]">
      {panes.map((pane, paneIdx) => (
        <div
          key={`${pane.parentId}-${paneIdx}`}
          className="w-68 shrink-0 flex flex-col h-full overflow-hidden"
        >
          <div className="px-3 py-2 border-b border-[#1f2735] bg-[#11161f] flex items-center justify-between text-[11px]">
            <span className="font-mono font-semibold text-slate-300 truncate">
              {pane.title}
            </span>
            <span className="text-slate-500 font-mono shrink-0">
              {pane.total.toLocaleString()}
            </span>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-[#151c27] font-mono text-xs">
            {pane.items.map((item) => {
              const active =
                pane.selectedChildId === item.id || selectedNodeId === item.id;
              const isContainer = item.kind === "object" || item.kind === "array";
              return (
                <div
                  key={item.id}
                  onClick={() => handleSelectItem(paneIdx, item)}
                  className={`group flex items-center justify-between gap-2 px-3 py-1.5 cursor-pointer ${
                    active
                      ? "bg-sky-500/20 text-slate-100"
                      : "hover:bg-[#151c27] text-slate-300"
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${KIND_DOT[item.kind]}`} />
                    <div className="min-w-0">
                      <div className="truncate text-[11.5px]">
                        {item.key ?? `[${item.arrayIndex ?? 0}]`}
                      </div>
                      {!isContainer && (
                        <div className="text-[10.5px] text-slate-500 truncate">
                          {item.preview}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    {item.isTableFriendly && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenAsTable(item.id, item.key ?? `[${item.arrayIndex ?? 0}]`);
                        }}
                        className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-sky-500/20 text-sky-400 cursor-pointer"
                        title="在表格视图中打开"
                      >
                        <Table2 className="w-3 h-3" />
                      </button>
                    )}
                    {isContainer && (
                      <ChevronRight className="w-3.5 h-3.5 text-slate-500" />
                    )}
                  </div>
                </div>
              );
            })}

            {pane.items.length < pane.total && (
              <button
                onClick={() => loadMorePane(paneIdx)}
                className="w-full py-2 text-[11px] text-sky-300 hover:bg-slate-800/60 flex items-center justify-center gap-1 cursor-pointer"
              >
                <MoreHorizontal className="w-3.5 h-3.5" />
                <span>
                  加载更多 ({(pane.total - pane.items.length).toLocaleString()} 剩余)
                </span>
              </button>
            )}
          </div>
        </div>
      ))}
    </div>
  );
};
