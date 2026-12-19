import React, { useMemo, useState } from "react";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { save } from "@tauri-apps/plugin-dialog";
import {
  Check,
  Copy,
  Download,
  ChevronRight,
  Clock,
  Link2,
  Palette,
  AlertTriangle,
  Loader2,
} from "lucide-react";
import { api, formatBytes } from "../api";
import type { NodeDetail } from "../types";

interface InspectorPanelProps {
  docId: string;
  detail: NodeDetail | null;
  loading: boolean;
  onSelectNode: (nodeId: number) => void;
}

function detectSmartInsight(detail: NodeDetail | null): {
  type: "color" | "url" | "timestamp";
  label: string;
  value: string;
} | null {
  if (!detail) return null;
  const raw = detail.rawValue;
  if (detail.kind === "string") {
    const unquoted =
      raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw;
    if (/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(unquoted)) {
      return { type: "color", label: "颜色值", value: unquoted };
    }
    if (/^https?:\/\/\S+$/i.test(unquoted)) {
      return { type: "url", label: "URL 链接", value: unquoted };
    }
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(unquoted)) {
      const d = new Date(unquoted);
      if (!Number.isNaN(d.getTime())) {
        return {
          type: "timestamp",
          label: "ISO 时间戳",
          value: d.toLocaleString(),
        };
      }
    }
  } else if (detail.kind === "number") {
    const num = Number(raw);
    if (Number.isFinite(num)) {
      if (num > 1_000_000_000 && num < 2_500_000_000) {
        return {
          type: "timestamp",
          label: "Unix 秒级时间戳",
          value: new Date(num * 1000).toLocaleString(),
        };
      }
      if (num > 1_000_000_000_000 && num < 2_500_000_000_000) {
        return {
          type: "timestamp",
          label: "Unix 毫秒时间戳",
          value: new Date(num).toLocaleString(),
        };
      }
    }
  }
  return null;
}

function unescapeJsonString(raw: string): string {
  const s = raw.trim();
  if (s.startsWith('"') && s.endsWith('"')) {
    try {
      return JSON.parse(s) as string;
    } catch {
      return raw;
    }
  }
  return raw;
}

export const InspectorPanel: React.FC<InspectorPanelProps> = ({
  docId,
  detail,
  loading,
  onSelectNode,
}) => {
  const [formatMode, setFormatMode] = useState<"pretty" | "raw">("pretty");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [exportMsg, setExportMsg] = useState<string | null>(null);

  const insight = useMemo(() => detectSmartInsight(detail), [detail]);

  const copyWithFeedback = async (label: string, text: string) => {
    try {
      await writeText(text);
    } catch {
      await navigator.clipboard.writeText(text);
    }
    setCopiedKey(label);
    setTimeout(() => setCopiedKey(null), 1400);
  };

  const handleExportNode = async () => {
    if (!detail) return;
    const outPath = await save({
      defaultPath: `${detail.key || "node"}.json`,
      filters: [{ name: "JSON", extensions: ["json"] }],
    });
    if (!outPath) return;
    const bytes = await api.exportNodeJson(
      docId,
      detail.id,
      formatMode === "pretty",
      outPath
    );
    setExportMsg(`已导出 ${formatBytes(bytes)}`);
    setTimeout(() => setExportMsg(null), 2400);
  };

  if (loading && !detail) {
    return (
      <div className="flex-1 flex items-center justify-center p-6 text-xs text-slate-500">
        <Loader2 className="w-4 h-4 animate-spin text-sky-400 mr-2" />
        加载节点详情...
      </div>
    );
  }

  if (!detail) {
    return (
      <div className="flex-1 flex items-center justify-center p-6 text-xs text-slate-500">
        选择一个节点以查看路径、元数据与格式化预览
      </div>
    );
  }

  return (
    <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-2.5 bg-[#11161f]">
      {/* Breadcrumbs */}
      <div className="flex flex-wrap items-center gap-1 text-[11px] font-mono bg-[#0d1117] px-2.5 py-1.5 rounded-lg border border-[#202836]">
        {detail.breadcrumbs.map((b, idx) => (
          <React.Fragment key={b.id}>
            {idx > 0 && <ChevronRight className="w-3 h-3 text-slate-600 shrink-0" />}
            <button
              onClick={() => onSelectNode(b.id)}
              className={`px-1 py-0.5 rounded hover:bg-slate-800 cursor-pointer truncate max-w-[140px] ${
                idx === detail.breadcrumbs.length - 1
                  ? "text-sky-300 font-semibold"
                  : "text-slate-400"
              }`}
            >
              {b.label}
            </button>
          </React.Fragment>
        ))}
      </div>

      {/* Paths & Quick Copy */}
      <div className="space-y-1.5 text-xs">
        <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[#0d1117] border border-[#202836]">
          <div className="min-w-0">
            <span className="text-[10px] text-slate-500 block">JSONPath</span>
            <span className="font-mono text-[11px] text-slate-200 truncate block">
              {detail.jsonPath}
            </span>
          </div>
          <button
            onClick={() => copyWithFeedback("path", detail.jsonPath)}
            className="p-1.5 rounded hover:bg-slate-800 text-slate-400 hover:text-slate-100 cursor-pointer shrink-0"
            title="复制 JSONPath"
          >
            {copiedKey === "path" ? (
              <Check className="w-3.5 h-3.5 text-emerald-400" />
            ) : (
              <Copy className="w-3.5 h-3.5" />
            )}
          </button>
        </div>

        <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[#0d1117] border border-[#202836]">
          <div className="min-w-0">
            <span className="text-[10px] text-slate-500 block">JSON Pointer</span>
            <span className="font-mono text-[11px] text-slate-200 truncate block">
              {detail.jsonPointer}
            </span>
          </div>
          <button
            onClick={() => copyWithFeedback("ptr", detail.jsonPointer)}
            className="p-1.5 rounded hover:bg-slate-800 text-slate-400 hover:text-slate-100 cursor-pointer shrink-0"
            title="复制 JSON Pointer"
          >
            {copiedKey === "ptr" ? (
              <Check className="w-3.5 h-3.5 text-emerald-400" />
            ) : (
              <Copy className="w-3.5 h-3.5" />
            )}
          </button>
        </div>
      </div>

      {/* Stats grid */}
      <div className="grid grid-cols-3 gap-1.5 text-[11px]">
        <div className="px-2 py-1.5 rounded-lg bg-[#0d1117] border border-[#202836]">
          <span className="text-slate-500 block text-[10px]">位置 (行:列)</span>
          <span className="font-mono text-slate-200">
            {detail.line}:{detail.col}
          </span>
        </div>
        <div className="px-2 py-1.5 rounded-lg bg-[#0d1117] border border-[#202836]">
          <span className="text-slate-500 block text-[10px]">直接 / 后代</span>
          <span className="font-mono text-slate-200">
            {detail.childCount.toLocaleString()} / {detail.subtreeCount.toLocaleString()}
          </span>
        </div>
        <div className="px-2 py-1.5 rounded-lg bg-[#0d1117] border border-[#202836]">
          <span className="text-slate-500 block text-[10px]">字节大小</span>
          <span className="font-mono text-slate-200">{formatBytes(detail.byteLen)}</span>
        </div>
      </div>

      {/* Smart Value Insight */}
      {insight && (
        <div className="flex items-center gap-2.5 px-3 py-2 rounded-lg bg-sky-500/10 border border-sky-500/25 text-xs">
          {insight.type === "color" && (
            <>
              <Palette className="w-4 h-4 text-sky-400 shrink-0" />
              <span
                className="w-4 h-4 rounded border border-white/20 shrink-0"
                style={{ backgroundColor: insight.value }}
              />
            </>
          )}
          {insight.type === "url" && <Link2 className="w-4 h-4 text-sky-400 shrink-0" />}
          {insight.type === "timestamp" && (
            <Clock className="w-4 h-4 text-sky-400 shrink-0" />
          )}
          <div className="min-w-0">
            <span className="text-[10px] text-sky-300/80 block">{insight.label}</span>
            <span className="font-mono text-[11px] text-slate-100 break-all">
              {insight.value}
            </span>
          </div>
        </div>
      )}

      {/* Value Preview */}
      <div className="rounded-lg border border-[#222b3a] bg-[#0d1117] overflow-hidden flex flex-col">
        <div className="flex items-center justify-between px-2.5 py-1.5 border-b border-[#202836] bg-[#131922]">
          <div className="flex items-center gap-1">
            <button
              onClick={() => setFormatMode("pretty")}
              className={`px-2 py-0.5 text-[11px] rounded cursor-pointer ${
                formatMode === "pretty"
                  ? "bg-slate-700 text-slate-100 font-medium"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              格式化
            </button>
            <button
              onClick={() => setFormatMode("raw")}
              className={`px-2 py-0.5 text-[11px] rounded cursor-pointer ${
                formatMode === "raw"
                  ? "bg-slate-700 text-slate-100 font-medium"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              原始切片
            </button>
          </div>
          <div className="flex items-center gap-1">
            <button
              onClick={() => {
                const raw = formatMode === "pretty" ? detail.prettyValue : detail.rawValue;
                const text = detail.kind === "string" ? unescapeJsonString(raw) : raw;
                copyWithFeedback("val", text);
              }}
              className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] rounded hover:bg-slate-800 text-slate-300 cursor-pointer"
            >
              {copiedKey === "val" ? (
                <Check className="w-3 h-3 text-emerald-400" />
              ) : (
                <Copy className="w-3 h-3" />
              )}
              <span>{detail.kind === "string" ? "复制值" : "复制"}</span>
            </button>
            <button
              onClick={handleExportNode}
              className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] rounded hover:bg-slate-800 text-slate-300 cursor-pointer"
              title="导出当前节点为独立 JSON 文件"
            >
              <Download className="w-3 h-3" />
              <span>{exportMsg || "导出"}</span>
            </button>
          </div>
        </div>

        {detail.truncated && (
          <div className="flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] text-amber-300 bg-amber-500/10 border-b border-amber-500/20">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>节点体积超过 256 KB，仅展示前段预览；点击「导出」可完整保存。</span>
          </div>
        )}

        <pre className="p-3 text-[11.5px] leading-relaxed font-mono text-slate-200 overflow-auto max-h-[380px] whitespace-pre-wrap break-all select-text">
          {formatMode === "pretty" ? detail.prettyValue : detail.rawValue}
        </pre>
      </div>
    </div>
  );
};
