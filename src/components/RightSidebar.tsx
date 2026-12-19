import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Braces,
  ChevronDown,
  ChevronRight,
  PanelRightClose,
  PanelRightOpen,
  Search,
  Table2,
} from "lucide-react";
import type { NodeDetail, NodeKind, SearchHit } from "../types";
import { SearchPanel } from "./SearchPanel";
import { InspectorPanel } from "./InspectorPanel";

interface RightSidebarProps {
  docId: string;
  selectedNodeId: number;
  detail: NodeDetail | null;
  detailLoading: boolean;
  collapsed: boolean;
  searchOpen: boolean;
  inspectorOpen: boolean;
  focusSearchSeq: number;
  onToggleCollapsed: () => void;
  onToggleSearch: () => void;
  onToggleInspector: () => void;
  onExpandToSearch: () => void;
  onExpandToInspector: () => void;
  onSelectNode: (nodeId: number) => void;
  onOpenAsTable: (nodeId: number, label: string) => void;
  onJumpToHit: (hit: SearchHit) => void;
}

const KIND_BADGE: Record<NodeKind, string> = {
  object: "bg-indigo-500/15 text-indigo-300 border-indigo-500/30",
  array: "bg-sky-500/15 text-sky-300 border-sky-500/30",
  string: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  number: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  bool: "bg-fuchsia-500/15 text-fuchsia-300 border-fuchsia-500/30",
  null: "bg-slate-500/15 text-slate-400 border-slate-500/30",
};

export const RightSidebar: React.FC<RightSidebarProps> = ({
  docId,
  selectedNodeId,
  detail,
  detailLoading,
  collapsed,
  searchOpen,
  inspectorOpen,
  focusSearchSeq,
  onToggleCollapsed,
  onToggleSearch,
  onToggleInspector,
  onExpandToSearch,
  onExpandToInspector,
  onSelectNode,
  onOpenAsTable,
  onJumpToHit,
}) => {
  const [width, setWidth] = useState(380);
  const [searchRatio, setSearchRatio] = useState(0.45);
  const [matchCount, setMatchCount] = useState<number | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const handleMatchCountChange = useCallback((count: number | null) => {
    setMatchCount(count);
  }, []);

  // Horizontal resize (sidebar width)
  const startWidthDrag = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = width;
    const onMove = (ev: MouseEvent) => {
      const delta = startX - ev.clientX;
      setWidth(Math.max(280, Math.min(680, startW + delta)));
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  // Vertical splitter resize between Search & Inspector
  const startSplitDrag = (e: React.MouseEvent) => {
    e.preventDefault();
    const container = containerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const onMove = (ev: MouseEvent) => {
      const rel = (ev.clientY - rect.top) / Math.max(200, rect.height);
      setSearchRatio(Math.max(0.22, Math.min(0.78, rel)));
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  useEffect(() => {
    setMatchCount(null);
  }, [docId]);

  const bothOpen = searchOpen && inspectorOpen;

  return (
    <>
      {/* Slim icon rail when collapsed */}
      {collapsed && (
        <aside className="w-9 shrink-0 h-full bg-[#11161f] border-l border-[#222a38] flex flex-col items-center py-2 gap-1.5 select-none">
          <button
            onClick={onToggleCollapsed}
            className="p-1.5 rounded-md text-slate-400 hover:text-slate-100 hover:bg-[#1c2432] cursor-pointer"
            title="展开侧边栏 (⌘\)"
          >
            <PanelRightOpen className="w-4 h-4" />
          </button>

          <div className="w-5 h-px bg-[#222a38] my-0.5" />

          <button
            onClick={onExpandToSearch}
            className="relative p-1.5 rounded-md text-slate-400 hover:text-sky-300 hover:bg-[#1c2432] cursor-pointer"
            title="展开并搜索节点 (⌘F)"
          >
            <Search className="w-4 h-4" />
            {matchCount !== null && matchCount > 0 && (
              <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-sky-400" />
            )}
          </button>

          <button
            onClick={onExpandToInspector}
            className="p-1.5 rounded-md text-slate-400 hover:text-indigo-300 hover:bg-[#1c2432] cursor-pointer"
            title="展开节点详情"
          >
            <Braces className="w-4 h-4" />
          </button>
        </aside>
      )}

      {/* Expanded unified sidebar (hidden via CSS when collapsed so Search state is preserved) */}
      <aside
        style={{ width: `${width}px` }}
        className={`relative shrink-0 h-full flex flex-col bg-[#11161f] border-l border-[#222a38] overflow-hidden ${
          collapsed ? "hidden" : ""
        }`}
      >
        {/* Left drag resize handle */}
        <div
          onMouseDown={startWidthDrag}
          className="absolute left-0 top-0 bottom-0 w-1 cursor-col-resize hover:bg-sky-500/60 transition-colors z-20"
          title="拖拽调整侧边栏宽度"
        />

        {/* Sidebar Top Header */}
        <div className="h-9 shrink-0 px-3 border-b border-[#222a38] bg-[#0f141c] flex items-center justify-between select-none">
          <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
            搜索与节点详情
          </span>
          <button
            onClick={onToggleCollapsed}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] text-slate-400 hover:text-slate-100 hover:bg-[#1c2432] cursor-pointer"
            title="收起侧边栏以扩大可视区 (⌘\)"
          >
            <PanelRightClose className="w-3.5 h-3.5" />
            <span>收起</span>
          </button>
        </div>

        {/* Accordion Sections Container */}
        <div ref={containerRef} className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {/* Section 1: Search & JSONPath */}
          <section
            style={
              bothOpen
                ? { height: `${Math.round(searchRatio * 100)}%` }
                : undefined
            }
            className={`flex flex-col min-h-0 overflow-hidden ${
              searchOpen && !inspectorOpen ? "flex-1" : !searchOpen ? "shrink-0" : ""
            }`}
          >
            <button
              type="button"
              onClick={onToggleSearch}
              className="h-9 shrink-0 w-full px-3 bg-[#131922] hover:bg-[#18202c] border-b border-[#222a38] flex items-center justify-between gap-2 cursor-pointer select-none"
            >
              <div className="flex items-center gap-1.5 min-w-0">
                {searchOpen ? (
                  <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                )}
                <Search className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                <span className="text-xs font-semibold text-slate-200 truncate">
                  节点检索 & JSONPath
                </span>
              </div>
              {matchCount !== null && (
                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30 shrink-0">
                  {matchCount.toLocaleString()}
                </span>
              )}
            </button>

            <div className={`flex-1 min-h-0 flex flex-col ${searchOpen ? "" : "hidden"}`}>
              <SearchPanel
                docId={docId}
                selectedNodeId={selectedNodeId}
                selectedJsonPath={detail?.jsonPath ?? null}
                focusSeq={focusSearchSeq}
                onJumpToHit={onJumpToHit}
                onMatchCountChange={handleMatchCountChange}
              />
            </div>
          </section>

          {/* Horizontal splitter between Search and Inspector */}
          {bothOpen && (
            <div
              onMouseDown={startSplitDrag}
              className="h-1.5 shrink-0 bg-[#0d1117] border-y border-[#222a38] hover:bg-sky-500/40 cursor-row-resize transition-colors flex items-center justify-center"
              title="拖拽调整搜索与详情高度比例"
            >
              <div className="w-8 h-0.5 rounded-full bg-slate-600" />
            </div>
          )}

          {/* Section 2: Node Inspector */}
          <section
            className={`flex flex-col min-h-0 overflow-hidden ${
              inspectorOpen ? "flex-1" : "shrink-0"
            }`}
          >
            <div
              onClick={onToggleInspector}
              className={`h-9 shrink-0 w-full px-3 bg-[#131922] hover:bg-[#18202c] flex items-center justify-between gap-2 cursor-pointer select-none ${
                inspectorOpen || !bothOpen ? "border-b border-[#222a38]" : ""
              } ${!bothOpen && !searchOpen ? "" : "border-t border-[#222a38]"}`}
            >
              <div className="flex items-center gap-1.5 min-w-0">
                {inspectorOpen ? (
                  <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                )}
                <Braces className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                <span className="text-xs font-semibold text-slate-200 truncate">
                  节点详情
                </span>
                {detail && (
                  <span
                    className={`text-[10px] font-mono px-1.5 py-0 rounded border ${KIND_BADGE[detail.kind]}`}
                  >
                    {detail.kind}
                  </span>
                )}
              </div>

              {detail &&
                (detail.kind === "array" || detail.kind === "object") &&
                detail.childCount > 0 && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenAsTable(detail.id, detail.key || detail.jsonPath);
                    }}
                    className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 border border-sky-500/30 cursor-pointer shrink-0"
                    title="在表格视图中打开此节点"
                  >
                    <Table2 className="w-3 h-3" />
                    <span>表格</span>
                  </button>
                )}
            </div>

            {inspectorOpen && (
              <InspectorPanel
                docId={docId}
                detail={detail}
                loading={detailLoading}
                onSelectNode={onSelectNode}
              />
            )}
          </section>
        </div>
      </aside>
    </>
  );
};
