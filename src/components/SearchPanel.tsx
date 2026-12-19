import React, { useEffect, useRef, useState } from "react";
import {
  Search,
  Regex,
  Target,
  ChevronLeft,
  ChevronRight,
  AlertCircle,
  Loader2,
} from "lucide-react";
import { api } from "../api";
import type { SearchHit, SearchRequest, SearchResponse } from "../types";

interface SearchPanelProps {
  docId: string;
  selectedNodeId: number;
  selectedJsonPath: string | null;
  focusSeq: number;
  onJumpToHit: (hit: SearchHit) => void;
  onMatchCountChange?: (count: number | null) => void;
}

const PAGE_LIMIT = 80;

export const SearchPanel: React.FC<SearchPanelProps> = ({
  docId,
  selectedNodeId,
  selectedJsonPath,
  focusSeq,
  onJumpToHit,
  onMatchCountChange,
}) => {
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<SearchRequest["mode"]>("contains");
  const [target, setTarget] = useState<SearchRequest["target"]>("both");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [scopeToSelected, setScopeToSelected] = useState(false);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<SearchResponse | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setResult(null);
    onMatchCountChange?.(null);
  }, [docId, onMatchCountChange]);

  useEffect(() => {
    if (focusSeq > 0) {
      setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 30);
    }
  }, [focusSeq]);

  const runSearch = async (offset = 0) => {
    if (!query.trim()) {
      setResult(null);
      onMatchCountChange?.(null);
      return;
    }
    setLoading(true);
    try {
      const res = await api.searchNodes(docId, {
        query,
        mode,
        target,
        caseSensitive,
        scopeNodeId: scopeToSelected ? selectedNodeId : null,
        offset,
        limit: PAGE_LIMIT,
      });
      setResult(res);
      onMatchCountChange?.(res.error ? null : res.totalMatches);
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    runSearch(0);
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[#11161f] overflow-hidden">
      <form onSubmit={handleSubmit} className="p-2.5 space-y-2 border-b border-[#222a38] shrink-0">
        {/* Mode pills */}
        <div className="grid grid-cols-4 gap-1 bg-[#0d1117] p-0.5 rounded-lg border border-[#222b3a] text-[11px]">
          {(
            [
              ["contains", "模糊"],
              ["exact", "精确"],
              ["regex", "正则"],
              ["jsonpath", "JSONPath"],
            ] as const
          ).map(([m, label]) => (
            <button
              key={m}
              type="button"
              onClick={() => setMode(m)}
              className={`py-1 rounded-md transition-colors cursor-pointer ${
                mode === m
                  ? "bg-sky-600 text-white font-medium"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Input */}
        <div className="relative">
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              mode === "jsonpath"
                ? '如 $.records[?(@.status == "warning")].id'
                : "输入关键字后按回车搜索..."
            }
            className="w-full pl-2.5 pr-14 py-1.5 text-xs font-mono rounded-lg bg-[#0d1117] border border-[#2a3342] text-slate-100 focus:outline-none focus:border-sky-500"
          />
          <button
            type="submit"
            disabled={loading || !query.trim()}
            className="absolute right-1 top-1 px-2 py-0.5 text-[11px] font-medium rounded-md bg-sky-600 hover:bg-sky-500 text-white disabled:opacity-40 cursor-pointer inline-flex items-center gap-1"
          >
            {loading ? <Loader2 className="w-3 h-3 animate-spin" /> : <Search className="w-3 h-3" />}
            <span>搜索</span>
          </button>
        </div>

        {/* Options */}
        {mode !== "jsonpath" ? (
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <div className="flex items-center gap-1 bg-[#0d1117] p-0.5 rounded-md border border-[#222b3a]">
              {(
                [
                  ["both", "全部"],
                  ["keys", "仅 Key"],
                  ["values", "仅 Value"],
                ] as const
              ).map(([t, label]) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTarget(t)}
                  className={`px-2 py-0.5 rounded cursor-pointer ${
                    target === t
                      ? "bg-slate-700 text-slate-100"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setCaseSensitive((v) => !v)}
              className={`px-2 py-0.5 rounded border font-mono cursor-pointer ${
                caseSensitive
                  ? "bg-amber-500/15 border-amber-500/40 text-amber-300"
                  : "bg-[#0d1117] border-[#222b3a] text-slate-400 hover:text-slate-200"
              }`}
              title="区分大小写"
            >
              Aa
            </button>
          </div>
        ) : (
          <div className="flex flex-wrap gap-1 text-[10px] font-mono">
            {["$..*", "$..id", "$[0:10]", "$.records[?(@.active == true)]"].map((ex) => (
              <button
                key={ex}
                type="button"
                onClick={() => setQuery(ex)}
                className="px-1.5 py-0.5 rounded bg-[#0d1117] hover:bg-slate-800 border border-[#222b3a] text-slate-400 hover:text-sky-300 cursor-pointer"
              >
                {ex}
              </button>
            ))}
          </div>
        )}

        {/* Scope toggle */}
        <button
          type="button"
          onClick={() => setScopeToSelected((v) => !v)}
          className={`w-full flex items-center justify-between px-2.5 py-1 rounded-lg border text-[11px] cursor-pointer ${
            scopeToSelected
              ? "bg-violet-500/15 border-violet-500/40 text-violet-200"
              : "bg-[#0d1117] border-[#222b3a] text-slate-400 hover:text-slate-200"
          }`}
        >
          <span className="flex items-center gap-1.5 truncate">
            <Target className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">
              {scopeToSelected
                ? `限定范围: ${selectedJsonPath || `#${selectedNodeId}`}`
                : "范围: 整个文档"}
            </span>
          </span>
          <span className="text-[10px] font-mono shrink-0 ml-2">
            {scopeToSelected ? "ON" : "OFF"}
          </span>
        </button>
      </form>

      {/* Results Header */}
      {result && (
        <div className="px-3 py-1.5 border-b border-[#222a38] bg-[#0e131b] flex items-center justify-between text-[11px] text-slate-400 shrink-0">
          {result.error ? (
            <span className="flex items-center gap-1 text-rose-400 truncate">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{result.error}</span>
            </span>
          ) : (
            <>
              <span>
                共 <strong className="text-slate-100">{result.totalMatches.toLocaleString()}</strong>{" "}
                条匹配 · {result.searchMs} ms
              </span>
              {result.totalMatches > PAGE_LIMIT && (
                <div className="flex items-center gap-1">
                  <button
                    disabled={result.offset === 0 || loading}
                    onClick={() => runSearch(Math.max(0, result.offset - PAGE_LIMIT))}
                    className="p-0.5 rounded hover:bg-slate-800 disabled:opacity-30 cursor-pointer"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                  </button>
                  <span className="font-mono text-[10px]">
                    {result.offset + 1}-
                    {Math.min(result.offset + PAGE_LIMIT, result.totalMatches)}
                  </span>
                  <button
                    disabled={result.offset + PAGE_LIMIT >= result.totalMatches || loading}
                    onClick={() => runSearch(result.offset + PAGE_LIMIT)}
                    className="p-0.5 rounded hover:bg-slate-800 disabled:opacity-30 cursor-pointer"
                  >
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Result List */}
      <div className="flex-1 min-h-0 overflow-y-auto divide-y divide-[#1a2230]">
        {!result && (
          <div className="p-5 text-center text-xs text-slate-500 space-y-1.5">
            <Regex className="w-5 h-5 mx-auto text-slate-600" />
            <p>支持全树扫描、正则表达式与 JSONPath 过滤查询。</p>
            <p className="text-[11px] text-slate-600">
              点击任意命中项将自动展开路径并定位节点。
            </p>
          </div>
        )}

        {result && !result.error && result.matches.length === 0 && (
          <div className="p-5 text-center text-xs text-slate-500">未找到匹配节点</div>
        )}

        {result?.matches.map((hit) => (
          <button
            key={`${hit.nodeId}-${hit.matchedIn}`}
            onClick={() => onJumpToHit(hit)}
            className="w-full text-left px-3 py-1.5 hover:bg-[#18202c] transition-colors space-y-0.5 cursor-pointer block"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                <span
                  className={`text-[9px] font-mono uppercase px-1 rounded ${
                    hit.matchedIn === "key"
                      ? "bg-sky-500/15 text-sky-300"
                      : hit.matchedIn === "jsonpath"
                      ? "bg-violet-500/15 text-violet-300"
                      : "bg-emerald-500/15 text-emerald-300"
                  }`}
                >
                  {hit.matchedIn}
                </span>
                <span className="font-mono text-[11.5px] text-slate-200 font-medium truncate">
                  {hit.key || "$"}
                </span>
              </div>
              <span className="font-mono text-[10px] text-slate-500 shrink-0">
                L{hit.line}
              </span>
            </div>
            <div className="font-mono text-[11px] text-slate-400 truncate">
              {hit.preview}
            </div>
            <div className="font-mono text-[10px] text-slate-500 truncate">
              {hit.jsonPath}
            </div>
          </button>
        ))}
      </div>
    </div>
  );
};
