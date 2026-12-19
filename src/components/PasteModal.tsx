import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  ClipboardPaste,
  Columns2,
  FileCode2,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import {
  cleanPastedJson,
  quickInspectJson,
  readClipboardText,
} from "../utils/jsonPaste";

export interface PasteBatchItem {
  name: string;
  text: string;
}

interface PasteModalProps {
  open: boolean;
  initialText?: string;
  initialError?: string | null;
  initialSlotCount?: number;
  existingDocCount: number;
  nextDocSeq: number;
  onClose: () => void;
  onSubmitBatch: (
    items: PasteBatchItem[],
    options: { openCompare: boolean }
  ) => Promise<void> | void;
}

interface PasteSlot {
  id: number;
  name: string;
  text: string;
}

export const PasteModal: React.FC<PasteModalProps> = ({
  open,
  initialText = "",
  initialError = null,
  initialSlotCount = 2,
  existingDocCount,
  nextDocSeq,
  onClose,
  onSubmitBatch,
}) => {
  const [slots, setSlots] = useState<PasteSlot[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const slotIdRef = useRef(1);
  const firstTextareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!open) return;
    setSubmitError(initialError || null);
    const count = initialText ? 1 : Math.max(1, initialSlotCount);
    const created: PasteSlot[] = [];
    for (let i = 0; i < count; i++) {
      created.push({
        id: slotIdRef.current++,
        name: `JSON #${nextDocSeq + i}`,
        text: i === 0 ? initialText : "",
      });
    }
    setSlots(created);
    setTimeout(() => {
      firstTextareaRef.current?.focus();
    }, 20);
  }, [open, initialText, initialError, initialSlotCount, nextDocSeq]);

  const inspectedSlots = useMemo(
    () =>
      slots.map((slot) => ({
        slot,
        inspect: quickInspectJson(slot.text),
      })),
    [slots]
  );

  const nonEmptySlots = useMemo(
    () => inspectedSlots.filter((s) => !s.inspect.empty),
    [inspectedSlots]
  );

  const hasInvalid = useMemo(
    () => nonEmptySlots.some((s) => !s.inspect.looksValid),
    [nonEmptySlots]
  );

  const totalAfterSubmit = existingDocCount + nonEmptySlots.length;
  const canCompare = nonEmptySlots.length > 0 && totalAfterSubmit >= 2;

  const handleConfirm = async (openCompare: boolean) => {
    if (nonEmptySlots.length === 0 || submitting) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const payload: PasteBatchItem[] = nonEmptySlots.map((item, idx) => ({
        name: item.slot.name.trim() || `JSON #${nextDocSeq + idx}`,
        text: item.inspect.cleaned,
      }));
      await onSubmitBatch(payload, { openCompare });
      onClose();
    } catch (e) {
      setSubmitError(String(e));
    } finally {
      setSubmitting(false);
    }
  };

  // Esc to close, Cmd/Ctrl + Enter to submit
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        void handleConfirm(nonEmptySlots.length >= 2);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose, nonEmptySlots.length, submitting]);

  if (!open) return null;

  const updateSlot = (id: number, patch: Partial<PasteSlot>) => {
    setSlots((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  };

  const addSlot = () => {
    setSlots((prev) => [
      ...prev,
      {
        id: slotIdRef.current++,
        name: `JSON #${nextDocSeq + prev.length}`,
        text: "",
      },
    ]);
  };

  const removeSlot = (id: number) => {
    setSlots((prev) => (prev.length <= 1 ? prev : prev.filter((s) => s.id !== id)));
  };

  const fillFromClipboard = async (id: number) => {
    const clip = await readClipboardText();
    if (!clip.trim()) {
      setSubmitError("当前系统剪贴板为空，请先复制 JSON 文本");
      return;
    }
    setSubmitError(null);
    updateSlot(id, { text: cleanPastedJson(clip) });
  };

  const isMultiGrid = slots.length >= 2;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-5"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={`w-full ${
          isMultiGrid ? "max-w-5xl" : "max-w-2xl"
        } max-h-[88vh] rounded-xl bg-[#131922] border border-[#303a4b] shadow-2xl overflow-hidden flex flex-col`}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-[#242c3a] shrink-0">
          <div className="flex items-center gap-2.5">
            <FileCode2 className="w-4 h-4 text-sky-400" />
            <span className="text-sm font-medium text-slate-100">
              粘贴 JSON / NDJSON（支持一次贴入多份并直接对比）
            </span>
            <span className="hidden sm:inline text-[11px] text-slate-500 font-mono">
              提示：主界面直接按 ⌘V 即可秒贴新建标签
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={addSlot}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded-md bg-[#1a2230] hover:bg-[#232e40] border border-[#2d3a4f] text-sky-300 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>再加一份</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1 rounded-md text-slate-400 hover:text-slate-100 hover:bg-slate-800 cursor-pointer"
              title="关闭 (Esc)"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Error banner if any */}
        {submitError && (
          <div className="px-4 py-2 bg-rose-500/15 border-b border-rose-500/30 text-rose-200 text-xs flex items-center gap-2 font-mono shrink-0">
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
            <span className="truncate flex-1">{submitError}</span>
          </div>
        )}

        {/* Slots Grid */}
        <div className="p-4 overflow-y-auto flex-1">
          <div
            className={`grid gap-3 ${
              slots.length === 1
                ? "grid-cols-1"
                : slots.length === 2
                ? "grid-cols-1 md:grid-cols-2"
                : "grid-cols-1 md:grid-cols-2 xl:grid-cols-3"
            }`}
          >
            {inspectedSlots.map(({ slot, inspect }, idx) => (
              <div
                key={slot.id}
                className="flex flex-col rounded-xl bg-[#0e131b] border border-[#253042] overflow-hidden"
              >
                {/* Slot top bar */}
                <div className="px-2.5 py-2 bg-[#111722] border-b border-[#202938] flex items-center justify-between gap-2">
                  <input
                    type="text"
                    value={slot.name}
                    onChange={(e) => updateSlot(slot.id, { name: e.target.value })}
                    className="flex-1 min-w-0 px-2 py-0.5 text-xs font-mono rounded bg-[#0b1017] border border-[#263142] text-slate-100 focus:outline-none focus:border-sky-500"
                    placeholder={`JSON #${nextDocSeq + idx}`}
                  />
                  <button
                    type="button"
                    onClick={() => void fillFromClipboard(slot.id)}
                    className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] rounded bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 cursor-pointer shrink-0"
                    title="一键读取系统剪贴板填入此框"
                  >
                    <ClipboardPaste className="w-3 h-3" />
                    <span>贴剪贴板</span>
                  </button>
                  {slot.text && (
                    <button
                      type="button"
                      onClick={() => updateSlot(slot.id, { text: "" })}
                      className="p-1 rounded text-slate-500 hover:text-slate-200 hover:bg-slate-800 cursor-pointer"
                      title="清空内容"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                  {slots.length > 1 && (
                    <button
                      type="button"
                      onClick={() => removeSlot(slot.id)}
                      className="p-1 rounded text-slate-500 hover:text-rose-400 hover:bg-slate-800 cursor-pointer"
                      title="移除此槽位"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                {/* Textarea */}
                <textarea
                  ref={idx === 0 ? firstTextareaRef : undefined}
                  rows={isMultiGrid ? 11 : 13}
                  value={slot.text}
                  onChange={(e) => updateSlot(slot.id, { text: e.target.value })}
                  placeholder={
                    idx === 0
                      ? '在此粘贴第一份 JSON（支持自动剥离 ```json 代码块）...'
                      : `在此粘贴第 ${idx + 1} 份 JSON（留空则忽略）...`
                  }
                  className="w-full flex-1 px-3 py-2 text-xs font-mono bg-[#0b0f16] text-slate-100 placeholder:text-slate-600 focus:outline-none resize-y"
                  spellCheck={false}
                />

                {/* Validation status footer */}
                <div className="px-3 py-1.5 bg-[#101620] border-t border-[#1e2736] text-[11px] font-mono flex items-center justify-between gap-2 min-h-[28px]">
                  {inspect.empty ? (
                    <span className="text-slate-500">等待贴入...</span>
                  ) : inspect.looksValid ? (
                    <span className="inline-flex items-center gap-1.5 text-emerald-400 truncate">
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{inspect.hint}</span>
                    </span>
                  ) : (
                    <span
                      className="inline-flex items-center gap-1.5 text-rose-400 truncate"
                      title={inspect.error}
                    >
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">
                        {inspect.error || "非合法 JSON 格式"}
                      </span>
                    </span>
                  )}
                  {!inspect.empty && (
                    <span className="text-slate-500 shrink-0">
                      {(slot.text.length / 1024).toFixed(1)} KB
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-3 px-4 py-3 border-t border-[#242c3a] bg-[#0f141c] shrink-0 flex-wrap">
          <div className="text-[11px] text-slate-400 font-mono">
            已填入{" "}
            <span className="text-sky-300 font-semibold">
              {nonEmptySlots.length}
            </span>{" "}
            份 JSON
            {hasInvalid && (
              <span className="text-amber-400 ml-2">
                （部分格式疑似有误，提交时将由 Rust 严格校验）
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 text-xs rounded-lg text-slate-300 hover:bg-slate-800 cursor-pointer"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => void handleConfirm(false)}
              disabled={nonEmptySlots.length === 0 || submitting}
              className="px-3.5 py-1.5 text-xs font-medium rounded-lg bg-[#1d283a] hover:bg-[#26344b] border border-[#32435e] text-slate-100 disabled:opacity-40 cursor-pointer"
            >
              {submitting
                ? "解析中..."
                : nonEmptySlots.length > 1
                ? `打开 ${nonEmptySlots.length} 个标签`
                : "解析并查看表格 (⌘↵)"}
            </button>
            {canCompare && (
              <button
                type="button"
                onClick={() => void handleConfirm(true)}
                disabled={nonEmptySlots.length === 0 || submitting}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-medium rounded-lg bg-sky-600 hover:bg-sky-500 text-white disabled:opacity-40 cursor-pointer"
              >
                <Columns2 className="w-3.5 h-3.5" />
                <span>
                  {submitting
                    ? "解析中..."
                    : `解析并对比表格 (${totalAfterSubmit} 份)`}
                </span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
