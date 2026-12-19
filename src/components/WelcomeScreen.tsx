import React, { useState } from "react";
import {
  FileJson,
  FolderOpen,
  ClipboardPaste,
  Zap,
  Table2,
  Columns2,
  Search,
  Layers,
} from "lucide-react";

interface WelcomeScreenProps {
  onOpenFile: () => void;
  onQuickPasteClipboard: () => void;
  onOpenBatchPaste: () => void;
  onDirectPasteText: (text: string) => void;
  onGenerateSample: (rows: number) => void;
  loading: boolean;
}

export const WelcomeScreen: React.FC<WelcomeScreenProps> = ({
  onOpenFile,
  onQuickPasteClipboard,
  onOpenBatchPaste,
  onDirectPasteText,
  onGenerateSample,
  loading,
}) => {
  const [draft, setDraft] = useState("");

  return (
    <div className="flex-1 flex items-center justify-center p-8 bg-[#0d1117] overflow-auto">
      <div className="max-w-3xl w-full space-y-6">
        <div className="text-center space-y-2.5">
          <div className="inline-flex items-center justify-center w-13 h-13 rounded-2xl bg-gradient-to-br from-sky-500/20 to-emerald-500/20 border border-sky-500/30 shadow-lg shadow-sky-950/30">
            <FileJson className="w-6 h-6 text-sky-400" />
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-100">
            VTime Jsonr
          </h1>
          <p className="text-sm text-slate-400 max-w-xl mx-auto leading-relaxed">
            任意位置直接按{" "}
            <kbd className="px-1.5 py-0.5 rounded bg-[#161d28] border border-[#2c3749] font-mono text-xs text-emerald-300">
              ⌘V
            </kbd>{" "}
            秒贴 JSON 并直达表格视图；连续贴入多份 JSON 即可并排查看与逐列差异对比。
          </p>
        </div>

        {/* Instant Drop / Paste Zone */}
        <div className="rounded-xl bg-[#111722] border border-[#273346] p-3 space-y-2">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="text-slate-300 font-medium flex items-center gap-1.5">
              <ClipboardPaste className="w-3.5 h-3.5 text-emerald-400" />
              快速贴入 JSON（贴入自动解析为表格）
            </span>
            <div className="flex items-center gap-2">
              <button
                onClick={onQuickPasteClipboard}
                disabled={loading}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium cursor-pointer disabled:opacity-50"
              >
                <ClipboardPaste className="w-3.5 h-3.5" />
                <span>一键读剪贴板 (⌘V)</span>
              </button>
              <button
                onClick={onOpenBatchPaste}
                disabled={loading}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium cursor-pointer disabled:opacity-50"
              >
                <Columns2 className="w-3.5 h-3.5" />
                <span>一次贴多份对比 (⌘N)</span>
              </button>
            </div>
          </div>

          <textarea
            rows={4}
            value={draft}
            disabled={loading}
            onChange={(e) => setDraft(e.target.value)}
            onPaste={(e) => {
              const pasted = e.clipboardData?.getData("text/plain");
              if (pasted && pasted.trim()) {
                e.preventDefault();
                setDraft("");
                onDirectPasteText(pasted);
              }
            }}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && draft.trim()) {
                e.preventDefault();
                const val = draft;
                setDraft("");
                onDirectPasteText(val);
              }
            }}
            placeholder='直接在此处按 ⌘V 粘贴 JSON（支持自动识别 ```json 代码块与 NDJSON），无需点击确认按钮...'
            className="w-full px-3 py-2 text-xs font-mono rounded-lg bg-[#0a0e14] border border-[#232d3d] text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-emerald-500/60 resize-none"
            spellCheck={false}
          />
          {draft.trim() && (
            <div className="flex justify-end">
              <button
                onClick={() => {
                  const val = draft;
                  setDraft("");
                  onDirectPasteText(val);
                }}
                className="px-3 py-1 rounded-md bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium cursor-pointer"
              >
                解析并打开 (⌘↵)
              </button>
            </div>
          )}
        </div>

        {/* Action Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <button
            onClick={onOpenFile}
            disabled={loading}
            className="group flex flex-col items-start gap-2 p-4 rounded-xl bg-[#131922] hover:bg-[#192230] border border-[#263040] hover:border-sky-500/50 transition-all text-left cursor-pointer disabled:opacity-50"
          >
            <div className="p-2 rounded-lg bg-sky-500/10 text-sky-400 group-hover:bg-sky-500/20">
              <FolderOpen className="w-5 h-5" />
            </div>
            <div>
              <div className="text-sm font-medium text-slate-100">打开本地文件</div>
              <div className="text-xs text-slate-400 mt-0.5">
                支持多选 .json / .jsonl / .ndjson (⌘O)
              </div>
            </div>
          </button>

          <button
            onClick={onOpenBatchPaste}
            disabled={loading}
            className="group flex flex-col items-start gap-2 p-4 rounded-xl bg-[#131922] hover:bg-[#192230] border border-[#263040] hover:border-emerald-500/50 transition-all text-left cursor-pointer disabled:opacity-50"
          >
            <div className="p-2 rounded-lg bg-emerald-500/10 text-emerald-400 group-hover:bg-emerald-500/20">
              <Columns2 className="w-5 h-5" />
            </div>
            <div>
              <div className="text-sm font-medium text-slate-100">多份 JSON 表格对比</div>
              <div className="text-xs text-slate-400 mt-0.5">
                一次贴入 2+ 份 JSON，并排/差异对比 (⌘N)
              </div>
            </div>
          </button>

          <button
            onClick={() => onGenerateSample(25000)}
            disabled={loading}
            className="group flex flex-col items-start gap-2 p-4 rounded-xl bg-[#131922] hover:bg-[#192230] border border-[#263040] hover:border-amber-500/50 transition-all text-left cursor-pointer disabled:opacity-50"
          >
            <div className="p-2 rounded-lg bg-amber-500/10 text-amber-400 group-hover:bg-amber-500/20">
              <Zap className="w-5 h-5" />
            </div>
            <div>
              <div className="text-sm font-medium text-slate-100">25,000 行压测示例</div>
              <div className="text-xs text-slate-400 mt-0.5">
                体验 Rust 零拷贝引擎瞬间表格筛选
              </div>
            </div>
          </button>
        </div>

        <div className="grid grid-cols-3 gap-4 pt-2 border-t border-[#1e2633] text-xs text-slate-400">
          <div className="flex items-start gap-2">
            <Table2 className="w-4 h-4 text-sky-400 shrink-0 mt-0.5" />
            <div>
              <span className="text-slate-200 font-medium block">粘贴即看表格</span>
              自动识别数组与子表候选，多表一键切换，保留每个标签筛选状态
            </div>
          </div>
          <div className="flex items-start gap-2">
            <Layers className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            <div>
              <span className="text-slate-200 font-medium block">多 JSON 并排 & 差异对比</span>
              支持按行号或主键字段对齐，一键只看差异行/差异列与数值差值
            </div>
          </div>
          <div className="flex items-start gap-2">
            <Search className="w-4 h-4 text-violet-400 shrink-0 mt-0.5" />
            <div>
              <span className="text-slate-200 font-medium block">全节点 & JSONPath</span>
              Rust 并行扫描百兆级文件，Tree / Table / 分栏 / 对比毫秒切换
            </div>
          </div>
        </div>

        <div className="text-center text-xs text-slate-500">
          提示：也可以直接将多个 <span className="font-mono text-slate-400">.json</span> /{" "}
          <span className="font-mono text-slate-400">.ndjson</span> 文件拖放到窗口任意位置
        </div>
      </div>
    </div>
  );
};
