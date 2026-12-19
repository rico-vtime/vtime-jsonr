import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  AlertCircle,
  ClipboardPaste,
  Columns2,
  Columns3,
  FileJson,
  FolderOpen,
  GitBranch,
  Loader2,
  Plus,
  Table2,
  X,
  Zap,
} from "lucide-react";
import { api, formatBytes } from "./api";
import type { DocumentSummary, NodeDetail, SearchHit } from "./types";
import { WelcomeScreen } from "./components/WelcomeScreen";
import { PasteModal, type PasteBatchItem } from "./components/PasteModal";
import { TreeView } from "./components/TreeView";
import {
  DEFAULT_TABLE_VIEW_STATE,
  TableView,
  type TableTarget,
  type TableViewState,
} from "./components/TableView";
import { ColumnsView } from "./components/ColumnsView";
import { RightSidebar } from "./components/RightSidebar";
import { TableCompareView } from "./components/TableCompareView";
import {
  cleanPastedJson,
  isEditableElement,
  readClipboardText,
} from "./utils/jsonPaste";

type ViewMode = "tree" | "table" | "columns";
type WorkspaceMode = "single" | "compare";

interface DocSession {
  summary: DocumentSummary;
  customName: string;
  viewMode: ViewMode;
  selectedNodeId: number;
  tableStack: TableTarget[];
  tableState: TableViewState;
}

interface ToastState {
  id: number;
  message: string;
  tone: "info" | "success" | "warn";
  actionLabel?: string;
  onAction?: () => void;
}

const TAB_DOTS = [
  "bg-sky-400",
  "bg-emerald-400",
  "bg-amber-400",
  "bg-violet-400",
  "bg-rose-400",
  "bg-cyan-400",
];

function createDocSession(summary: DocumentSummary, customName?: string): DocSession {
  const firstCand = summary.tableCandidates[0];
  const initialStack: TableTarget[] = firstCand
    ? [{ nodeId: firstCand.nodeId, label: firstCand.label }]
    : summary.root.isTableFriendly
    ? [{ nodeId: summary.root.id, label: "$" }]
    : [];

  // Prefer table view immediately when structured rows are detected
  const defaultView: ViewMode = initialStack.length > 0 ? "table" : "tree";

  let displayName = customName || summary.name;
  if (
    !customName &&
    firstCand &&
    firstCand.label &&
    firstCand.label !== "Root Array" &&
    firstCand.label !== "Root Object" &&
    firstCand.label !== "NDJSON Records" &&
    summary.name.startsWith("JSON #")
  ) {
    displayName = `${summary.name} · ${firstCand.label}`;
  }

  return {
    summary,
    customName: displayName,
    viewMode: defaultView,
    selectedNodeId: summary.root.id,
    tableStack: initialStack,
    tableState: { ...DEFAULT_TABLE_VIEW_STATE },
  };
}

export function App() {
  const [sessions, setSessions] = useState<DocSession[]>([]);
  const [activeDocId, setActiveDocId] = useState<string | null>(null);
  const [workspaceMode, setWorkspaceMode] = useState<WorkspaceMode>("single");
  const [compareDocIds, setCompareDocIds] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Paste modal state
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteInitialText, setPasteInitialText] = useState("");
  const [pasteInitialError, setPasteInitialError] = useState<string | null>(null);
  const [pasteSlotCount, setPasteSlotCount] = useState(2);

  // Tab inline rename
  const [renamingDocId, setRenamingDocId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");

  // Sidebar & Inspector
  const [sidebarCollapsed, setSidebarCollapsed] = useState(true);
  const [searchOpen, setSearchOpen] = useState(true);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [focusSearchSeq, setFocusSearchSeq] = useState(0);
  const [draggingOver, setDraggingOver] = useState(false);

  const [detail, setDetail] = useState<NodeDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [jumpSeq, setJumpSeq] = useState(0);
  const [jumpRequest, setJumpRequest] = useState<{
    nodeId: number;
    ancestorIds: number[];
    seq: number;
  } | null>(null);

  const [toast, setToast] = useState<ToastState | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const pasteSeqRef = useRef(1);
  const lastGlobalPasteAtRef = useRef(0);
  const sessionsRef = useRef<DocSession[]>([]);
  sessionsRef.current = sessions;

  const activeSession = sessions.find((s) => s.summary.docId === activeDocId) ?? null;

  const showToast = useCallback(
    (
      message: string,
      tone: ToastState["tone"] = "success",
      action?: { label: string; onClick: () => void },
      durationMs = 4000
    ) => {
      if (toastTimerRef.current) {
        window.clearTimeout(toastTimerRef.current);
      }
      setToast({
        id: Date.now(),
        message,
        tone,
        actionLabel: action?.label,
        onAction: action?.onClick,
      });
      toastTimerRef.current = window.setTimeout(() => {
        setToast(null);
      }, durationMs);
    },
    []
  );

  const openPasteModal = useCallback(
    (opts?: { initialText?: string; initialError?: string | null; slots?: number }) => {
      setPasteInitialText(opts?.initialText ?? "");
      setPasteInitialError(opts?.initialError ?? null);
      setPasteSlotCount(opts?.slots ?? 2);
      setPasteOpen(true);
    },
    []
  );

  const registerSummaries = useCallback(
    (
      items: Array<{ summary: DocumentSummary; customName?: string }>,
      options?: { openCompare?: boolean; preserveCompareMode?: boolean }
    ) => {
      if (items.length === 0) return;
      const newSessions = items.map(({ summary, customName }) =>
        createDocSession(summary, customName)
      );
      const newDocIds = newSessions.map((s) => s.summary.docId);
      const merged = [...sessionsRef.current, ...newSessions];
      const nextTotal = merged.length;
      const lastAdded = newSessions[newSessions.length - 1];

      setSessions(merged);
      setActiveDocId(newDocIds[newDocIds.length - 1]);
      setErrorMsg(null);

      setCompareDocIds((prevCmp) => {
        const validPrev = prevCmp.filter((id) =>
          merged.some((m) => m.summary.docId === id)
        );
        if (options?.openCompare) {
          if (newDocIds.length >= 2) return newDocIds;
          return [...new Set([...validPrev, ...newDocIds])];
        }
        if (validPrev.length === 0) {
          return merged.slice(0, 4).map((m) => m.summary.docId);
        }
        if (validPrev.length < 6 || workspaceMode === "compare") {
          return [...new Set([...validPrev, ...newDocIds])];
        }
        return validPrev;
      });

      if (options?.openCompare) {
        setWorkspaceMode("compare");
      } else if (!options?.preserveCompareMode) {
        setWorkspaceMode("single");
      }

      if (nextTotal >= 2 && !options?.openCompare && workspaceMode !== "compare") {
        showToast(
          `已打开「${lastAdded.customName}」（共 ${nextTotal} 份 JSON）`,
          "success",
          {
            label: `对比 ${nextTotal} 份表格 (⌘4)`,
            onClick: () => {
              setCompareDocIds(merged.map((m) => m.summary.docId));
              setWorkspaceMode("compare");
              setToast(null);
            },
          },
          5000
        );
      } else {
        showToast(`已打开「${lastAdded.customName}」`, "success", undefined, 2400);
      }
    },
    [workspaceMode, showToast]
  );

  const handleOpenFilePaths = useCallback(
    async (filePaths: string[]) => {
      if (filePaths.length === 0) return;
      setLoading(true);
      setErrorMsg(null);
      try {
        const opened: Array<{ summary: DocumentSummary }> = [];
        for (const fp of filePaths) {
          const summary = await api.openJsonFile(fp);
          opened.push({ summary });
        }
        registerSummaries(opened, {
          preserveCompareMode: workspaceMode === "compare",
        });
      } catch (e) {
        setErrorMsg(String(e));
      } finally {
        setLoading(false);
      }
    },
    [registerSummaries, workspaceMode]
  );

  const handleOpenFileDialog = useCallback(async () => {
    const selected = await open({
      multiple: true,
      filters: [
        { name: "JSON / NDJSON", extensions: ["json", "jsonl", "ndjson", "txt"] },
      ],
    });
    if (typeof selected === "string") {
      await handleOpenFilePaths([selected]);
    } else if (Array.isArray(selected) && selected.length > 0) {
      await handleOpenFilePaths(selected);
    }
  }, [handleOpenFilePaths]);

  const handleQuickPasteRawText = useCallback(
    async (rawText: string, explicitTrigger = false) => {
      const cleaned = cleanPastedJson(rawText);
      if (!cleaned) {
        if (explicitTrigger) {
          showToast("当前系统剪贴板为空，请先复制 JSON 文本", "warn", {
            label: "打开粘贴框",
            onClick: () => {
              setToast(null);
              openPasteModal({ slots: 2 });
            },
          });
        }
        return;
      }

      setLoading(true);
      setErrorMsg(null);
      const seq = pasteSeqRef.current++;
      const baseName = `JSON #${seq}`;
      try {
        const summary = await api.openJsonText(baseName, cleaned);
        registerSummaries([{ summary }], {
          preserveCompareMode: workspaceMode === "compare",
        });
      } catch (e) {
        pasteSeqRef.current = Math.max(1, pasteSeqRef.current - 1);
        const errText = String(e);
        const looksLikeJsonAttempt =
          cleaned.startsWith("{") || cleaned.startsWith("[") || explicitTrigger;
        if (looksLikeJsonAttempt) {
          openPasteModal({
            initialText: cleaned,
            initialError: `解析失败：${errText}`,
            slots: 1,
          });
        } else {
          showToast("剪贴板内容不是有效 JSON", "warn", {
            label: "打开编辑框",
            onClick: () => {
              setToast(null);
              openPasteModal({
                initialText: cleaned,
                initialError: errText,
                slots: 1,
              });
            },
          });
        }
      } finally {
        setLoading(false);
      }
    },
    [registerSummaries, workspaceMode, openPasteModal, showToast]
  );

  const handleQuickPasteClipboard = useCallback(
    async (explicitTrigger = true) => {
      const clip = await readClipboardText();
      await handleQuickPasteRawText(clip, explicitTrigger);
    },
    [handleQuickPasteRawText]
  );

  const handleBatchPasteSubmit = useCallback(
    async (items: PasteBatchItem[], options: { openCompare: boolean }) => {
      if (items.length === 0) return;
      setLoading(true);
      setErrorMsg(null);
      try {
        const opened: Array<{ summary: DocumentSummary; customName: string }> = [];
        for (const item of items) {
          const seq = pasteSeqRef.current++;
          const name = item.name.trim() || `JSON #${seq}`;
          const summary = await api.openJsonText(name, cleanPastedJson(item.text));
          opened.push({ summary, customName: name });
        }
        registerSummaries(opened, {
          openCompare: options.openCompare,
          preserveCompareMode: workspaceMode === "compare",
        });
      } finally {
        setLoading(false);
      }
    },
    [registerSummaries, workspaceMode]
  );

  const handleGenerateSample = useCallback(
    async (rows: number) => {
      setLoading(true);
      setErrorMsg(null);
      try {
        const summary = await api.generateSampleDataset(rows);
        registerSummaries([{ summary }]);
      } catch (e) {
        setErrorMsg(String(e));
      } finally {
        setLoading(false);
      }
    },
    [registerSummaries]
  );

  const closeTab = useCallback(
    async (docId: string, e?: React.MouseEvent) => {
      e?.stopPropagation();
      await api.closeDocument(docId).catch(() => {});
      const remaining = sessionsRef.current.filter((s) => s.summary.docId !== docId);
      setSessions(remaining);
      if (activeDocId === docId) {
        setActiveDocId(remaining[remaining.length - 1]?.summary.docId ?? null);
      }
      if (remaining.length === 0) {
        setWorkspaceMode("single");
      }
      setCompareDocIds((prev) => prev.filter((id) => id !== docId));
    },
    [activeDocId]
  );

  const renameDoc = useCallback((docId: string, newName: string) => {
    const trimmed = newName.trim();
    if (!trimmed) return;
    setSessions((prev) =>
      prev.map((s) =>
        s.summary.docId === docId ? { ...s, customName: trimmed } : s
      )
    );
  }, []);

  const updateActiveSession = useCallback(
    (updater: (s: DocSession) => DocSession) => {
      if (!activeDocId) return;
      setSessions((prev) =>
        prev.map((s) => (s.summary.docId === activeDocId ? updater(s) : s))
      );
    },
    [activeDocId]
  );

  // Fetch inspector detail whenever active doc or selectedNodeId changes
  useEffect(() => {
    if (!activeSession || workspaceMode === "compare") {
      setDetail(null);
      return;
    }
    let cancelled = false;
    setDetailLoading(true);
    api
      .getNodeDetail(activeSession.summary.docId, activeSession.selectedNodeId)
      .then((d) => {
        if (!cancelled) setDetail(d);
      })
      .catch(() => {
        if (!cancelled) setDetail(null);
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeSession?.summary.docId, activeSession?.selectedNodeId, workspaceMode]);

  // Drag & drop multiple files via Tauri v2 window event
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    getCurrentWindow()
      .onDragDropEvent((event) => {
        if (event.payload.type === "enter" || event.payload.type === "over") {
          setDraggingOver(true);
        } else if (event.payload.type === "leave") {
          setDraggingOver(false);
        } else if (event.payload.type === "drop") {
          setDraggingOver(false);
          const paths = event.payload.paths ?? [];
          if (paths.length > 0) {
            void handleOpenFilePaths(paths);
          }
        }
      })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => {
      unlisten?.();
    };
  }, [handleOpenFilePaths]);

  // Global macOS keyboard shortcuts including instant Cmd+V paste & Cmd+4 compare
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      const key = e.key.toLowerCase();

      // Global instant paste when not typing inside an input/textarea/modal
      if (key === "v" && !e.shiftKey) {
        if (pasteOpen || isEditableElement(document.activeElement)) return;
        e.preventDefault();
        lastGlobalPasteAtRef.current = Date.now();
        void handleQuickPasteClipboard(false);
        return;
      }

      if (key === "o") {
        e.preventDefault();
        void handleOpenFileDialog();
      } else if (key === "n") {
        e.preventDefault();
        openPasteModal({ slots: 2 });
      } else if (key === "f" || key === "k") {
        if (workspaceMode === "compare") return;
        e.preventDefault();
        setSidebarCollapsed(false);
        setSearchOpen(true);
        setFocusSearchSeq((v) => v + 1);
      } else if (key === "\\" || key === "b") {
        if (workspaceMode === "compare") return;
        e.preventDefault();
        setSidebarCollapsed((v) => !v);
      } else if (key === "1") {
        e.preventDefault();
        setWorkspaceMode("single");
        updateActiveSession((s) => ({ ...s, viewMode: "tree" }));
      } else if (key === "2") {
        e.preventDefault();
        setWorkspaceMode("single");
        updateActiveSession((s) => ({ ...s, viewMode: "table" }));
      } else if (key === "3") {
        e.preventDefault();
        setWorkspaceMode("single");
        updateActiveSession((s) => ({ ...s, viewMode: "columns" }));
      } else if (key === "4") {
        e.preventDefault();
        if (sessions.length > 0) {
          setCompareDocIds((prev) =>
            prev.length >= 2 ? prev : sessions.map((s) => s.summary.docId)
          );
          setWorkspaceMode("compare");
        }
      } else if ((key === "[" || key === "]") && sessions.length > 1) {
        if (isEditableElement(document.activeElement)) return;
        e.preventDefault();
        const curIdx = sessions.findIndex((s) => s.summary.docId === activeDocId);
        const delta = key === "[" ? -1 : 1;
        const nextIdx = (curIdx + delta + sessions.length) % sessions.length;
        setActiveDocId(sessions[nextIdx].summary.docId);
        setWorkspaceMode("single");
      }
    };

    // Fallback for native Edit -> Paste menu action
    const onPaste = (e: ClipboardEvent) => {
      if (pasteOpen || isEditableElement(document.activeElement)) return;
      if (Date.now() - lastGlobalPasteAtRef.current < 300) return;
      const text = e.clipboardData?.getData("text/plain");
      if (text && text.trim()) {
        e.preventDefault();
        lastGlobalPasteAtRef.current = Date.now();
        void handleQuickPasteRawText(text, false);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("paste", onPaste);
    };
  }, [
    pasteOpen,
    workspaceMode,
    sessions,
    activeDocId,
    handleQuickPasteClipboard,
    handleQuickPasteRawText,
    handleOpenFileDialog,
    openPasteModal,
    updateActiveSession,
  ]);

  const handleOpenAsTable = useCallback(
    (nodeId: number, label: string) => {
      setWorkspaceMode("single");
      updateActiveSession((s) => ({
        ...s,
        viewMode: "table",
        tableStack: [{ nodeId, label }],
        tableState: { ...DEFAULT_TABLE_VIEW_STATE, flattenDepth: s.tableState.flattenDepth },
      }));
    },
    [updateActiveSession]
  );

  const handleJumpToHit = useCallback(
    (hit: SearchHit) => {
      const nextSeq = jumpSeq + 1;
      setJumpSeq(nextSeq);
      setJumpRequest({
        nodeId: hit.nodeId,
        ancestorIds: hit.ancestorIds,
        seq: nextSeq,
      });
      setWorkspaceMode("single");
      updateActiveSession((s) => ({
        ...s,
        viewMode: s.viewMode === "columns" ? "tree" : s.viewMode,
        selectedNodeId: hit.nodeId,
      }));
    },
    [jumpSeq, updateActiveSession]
  );

  const compareSessionItems = useMemo(
    () =>
      sessions.map((s) => ({
        docId: s.summary.docId,
        name: s.customName,
        summary: s.summary,
        tableStack: s.tableStack,
      })),
    [sessions]
  );

  const enterCompareMode = () => {
    setCompareDocIds((prev) => {
      const valid = prev.filter((id) =>
        sessions.some((s) => s.summary.docId === id)
      );
      if (valid.length >= 2) return valid;
      return sessions.map((s) => s.summary.docId);
    });
    setWorkspaceMode("compare");
  };

  return (
    <div className="h-screen w-screen flex flex-col bg-[#0d1117] text-slate-100 overflow-hidden relative">
      {/* macOS Unified Titlebar + Tabs */}
      <header className="h-11 shrink-0 bg-[#11161f] border-b border-[#222a38] flex items-center justify-between pl-[78px] pr-3 gap-2 tauri-drag">
        {/* Left: Tabs & Fast Actions */}
        <div className="flex items-center gap-1.5 min-w-0 flex-1 tauri-no-drag">
          <div className="flex items-center gap-1 overflow-x-auto min-w-0 flex-1 no-scrollbar">
            {sessions.map((sess, idx) => {
              const active =
                workspaceMode === "single" && sess.summary.docId === activeDocId;
              const inCompare =
                workspaceMode === "compare" &&
                compareDocIds.includes(sess.summary.docId);
              const dotClass = TAB_DOTS[idx % TAB_DOTS.length];
              const isRenaming = renamingDocId === sess.summary.docId;

              return (
                <div
                  key={sess.summary.docId}
                  onClick={() => {
                    setActiveDocId(sess.summary.docId);
                    setWorkspaceMode("single");
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    setRenamingDocId(sess.summary.docId);
                    setRenameDraft(sess.customName);
                  }}
                  className={`group flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs cursor-pointer shrink-0 border transition-colors ${
                    active
                      ? "bg-[#1a2230] border-[#334158] text-slate-100 font-medium"
                      : inCompare
                      ? "bg-sky-500/10 border-sky-500/30 text-sky-200"
                      : "bg-transparent border-transparent text-slate-400 hover:bg-[#161d28] hover:text-slate-200"
                  }`}
                  title={`${sess.customName} · 单击查看，双击重命名`}
                >
                  <span className={`w-2 h-2 rounded-full shrink-0 ${dotClass}`} />
                  {isRenaming ? (
                    <input
                      autoFocus
                      value={renameDraft}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onBlur={() => {
                        renameDoc(sess.summary.docId, renameDraft);
                        setRenamingDocId(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          renameDoc(sess.summary.docId, renameDraft);
                          setRenamingDocId(null);
                        } else if (e.key === "Escape") {
                          setRenamingDocId(null);
                        }
                      }}
                      className="w-28 px-1 py-0 text-xs font-mono rounded bg-[#0d1117] border border-sky-500 text-slate-100 focus:outline-none"
                    />
                  ) : (
                    <span className="truncate max-w-[150px] font-mono">
                      {sess.customName}
                    </span>
                  )}
                  <button
                    onClick={(e) => void closeTab(sess.summary.docId, e)}
                    className="p-0.5 rounded hover:bg-slate-700 text-slate-500 hover:text-slate-200 cursor-pointer"
                    title="关闭标签"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              );
            })}
          </div>

          {/* Fast Paste / Batch Paste / Open Actions */}
          <div className="flex items-center gap-1 shrink-0 pl-1 border-l border-[#222a38]">
            <button
              onClick={() => void handleQuickPasteClipboard(true)}
              disabled={loading}
              className="inline-flex items-center gap-1 px-2 py-1 text-xs rounded-md bg-emerald-500/12 hover:bg-emerald-500/22 border border-emerald-500/30 text-emerald-300 cursor-pointer shrink-0"
              title="直接读取系统剪贴板并新建表格标签 (任意位置按 ⌘V)"
            >
              <ClipboardPaste className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">秒贴</span>
            </button>

            <button
              onClick={() => openPasteModal({ slots: 2 })}
              disabled={loading}
              className="inline-flex items-center gap-1 px-2 py-1 text-xs rounded-md hover:bg-[#1c2432] text-slate-300 cursor-pointer shrink-0"
              title="一次贴入多份 JSON 或手动编辑 (⌘N)"
            >
              <Plus className="w-3.5 h-3.5 text-sky-400" />
              <span className="hidden md:inline">多份贴入</span>
            </button>

            <button
              onClick={() => void handleOpenFileDialog()}
              disabled={loading}
              className="inline-flex items-center gap-1 px-2 py-1 text-xs rounded-md hover:bg-[#1c2432] text-slate-300 cursor-pointer shrink-0"
              title="打开本地 JSON 文件，支持多选 (⌘O)"
            >
              <FolderOpen className="w-3.5 h-3.5 text-sky-400" />
              <span className="hidden lg:inline">打开</span>
            </button>

            <button
              onClick={() => void handleGenerateSample(25000)}
              disabled={loading}
              className="inline-flex items-center gap-1 p-1.5 text-xs rounded-md hover:bg-[#1c2432] text-slate-400 hover:text-amber-300 cursor-pointer shrink-0"
              title="生成 25,000 行压测示例"
            >
              <Zap className="w-3.5 h-3.5 text-amber-400" />
            </button>
          </div>
        </div>

        {/* Right: View Switcher + Multi-JSON Compare */}
        {sessions.length > 0 && (
          <div className="flex items-center gap-2 tauri-no-drag shrink-0">
            <div className="flex items-center bg-[#0d1117] p-0.5 rounded-lg border border-[#242e3e] text-xs">
              {(
                [
                  ["tree", "树形", GitBranch, "⌘1"],
                  ["table", "表格", Table2, "⌘2"],
                  ["columns", "分栏", Columns3, "⌘3"],
                ] as const
              ).map(([mode, label, Icon, shortcut]) => {
                const active =
                  workspaceMode === "single" && activeSession?.viewMode === mode;
                return (
                  <button
                    key={mode}
                    onClick={() => {
                      setWorkspaceMode("single");
                      updateActiveSession((s) => ({ ...s, viewMode: mode }));
                    }}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md cursor-pointer transition-colors ${
                      active
                        ? "bg-sky-600 text-white font-medium"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                    title={`${label}视图 (${shortcut})`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    <span>{label}</span>
                  </button>
                );
              })}

              <div className="w-px h-4 bg-[#242e3e] mx-0.5" />

              <button
                onClick={enterCompareMode}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md cursor-pointer transition-colors ${
                  workspaceMode === "compare"
                    ? "bg-emerald-600 text-white font-medium"
                    : sessions.length >= 2
                    ? "text-emerald-300 hover:bg-emerald-500/15"
                    : "text-slate-400 hover:text-slate-200"
                }`}
                title="多 JSON 表格并排查看与差异对比 (⌘4)"
              >
                <Columns2 className="w-3.5 h-3.5" />
                <span>对比</span>
                {sessions.length >= 2 && (
                  <span
                    className={`px-1.5 py-0 rounded-full text-[10px] font-mono ${
                      workspaceMode === "compare"
                        ? "bg-white/20 text-white"
                        : "bg-emerald-500/20 text-emerald-300"
                    }`}
                  >
                    {sessions.length}
                  </span>
                )}
              </button>
            </div>
          </div>
        )}
      </header>

      {/* Error banner */}
      {errorMsg && (
        <div className="px-4 py-2 bg-rose-500/15 border-b border-rose-500/30 text-rose-200 text-xs flex items-center justify-between gap-2 shrink-0">
          <span className="flex items-center gap-2 font-mono">
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
            {errorMsg}
          </span>
          <button
            onClick={() => setErrorMsg(null)}
            className="p-0.5 rounded hover:bg-rose-500/20 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Main Workspace */}
      {sessions.length === 0 ? (
        <WelcomeScreen
          onOpenFile={() => void handleOpenFileDialog()}
          onQuickPasteClipboard={() => void handleQuickPasteClipboard(true)}
          onOpenBatchPaste={() => openPasteModal({ slots: 2 })}
          onDirectPasteText={(text) => void handleQuickPasteRawText(text, true)}
          onGenerateSample={(rows) => void handleGenerateSample(rows)}
          loading={loading}
        />
      ) : workspaceMode === "compare" ? (
        <div className="flex-1 flex min-h-0 overflow-hidden">
          <TableCompareView
            sessions={compareSessionItems}
            selectedDocIds={compareDocIds}
            onChangeSelectedDocIds={setCompareDocIds}
            onFocusSingleDoc={(docId) => {
              setActiveDocId(docId);
              setWorkspaceMode("single");
              setSessions((prev) =>
                prev.map((s) =>
                  s.summary.docId === docId ? { ...s, viewMode: "table" } : s
                )
              );
            }}
            onQuickPasteClipboard={() => void handleQuickPasteClipboard(true)}
            onOpenBatchPaste={() => openPasteModal({ slots: 2 })}
            onRenameDoc={renameDoc}
            onCloseDoc={(docId) => void closeTab(docId)}
          />
        </div>
      ) : activeSession ? (
        <div className="flex-1 flex min-h-0 overflow-hidden">
          <main className="flex-1 flex min-w-0 overflow-hidden">
            {activeSession.viewMode === "tree" && (
              <TreeView
                docId={activeSession.summary.docId}
                rootNode={activeSession.summary.root}
                selectedNodeId={activeSession.selectedNodeId}
                jumpToRequest={jumpRequest}
                onSelectNode={(nodeId) =>
                  updateActiveSession((s) => ({ ...s, selectedNodeId: nodeId }))
                }
                onOpenAsTable={handleOpenAsTable}
              />
            )}

            {activeSession.viewMode === "table" && (
              <TableView
                docId={activeSession.summary.docId}
                rootNode={activeSession.summary.root}
                tableCandidates={activeSession.summary.tableCandidates}
                targetStack={activeSession.tableStack}
                tableState={activeSession.tableState}
                selectedNodeId={activeSession.selectedNodeId}
                onUpdateTableState={(updater) =>
                  updateActiveSession((s) => ({
                    ...s,
                    tableState: updater(s.tableState),
                  }))
                }
                onSwitchCandidate={(target) =>
                  updateActiveSession((s) => ({
                    ...s,
                    tableStack: [target],
                    tableState: {
                      ...DEFAULT_TABLE_VIEW_STATE,
                      flattenDepth: s.tableState.flattenDepth,
                    },
                  }))
                }
                onDrillDown={(target) =>
                  updateActiveSession((s) => ({
                    ...s,
                    tableStack: [...s.tableStack, target],
                    tableState: {
                      ...DEFAULT_TABLE_VIEW_STATE,
                      flattenDepth: s.tableState.flattenDepth,
                    },
                  }))
                }
                onPopToIndex={(idx) =>
                  updateActiveSession((s) => ({
                    ...s,
                    tableStack: s.tableStack.slice(0, idx + 1),
                    tableState: {
                      ...DEFAULT_TABLE_VIEW_STATE,
                      flattenDepth: s.tableState.flattenDepth,
                    },
                  }))
                }
                onSelectNode={(nodeId) =>
                  updateActiveSession((s) => ({ ...s, selectedNodeId: nodeId }))
                }
              />
            )}

            {activeSession.viewMode === "columns" && (
              <ColumnsView
                docId={activeSession.summary.docId}
                rootNode={activeSession.summary.root}
                selectedNodeId={activeSession.selectedNodeId}
                onSelectNode={(nodeId) =>
                  updateActiveSession((s) => ({ ...s, selectedNodeId: nodeId }))
                }
                onOpenAsTable={handleOpenAsTable}
              />
            )}
          </main>

          <RightSidebar
            docId={activeSession.summary.docId}
            selectedNodeId={activeSession.selectedNodeId}
            detail={detail}
            detailLoading={detailLoading}
            collapsed={sidebarCollapsed}
            searchOpen={searchOpen}
            inspectorOpen={inspectorOpen}
            focusSearchSeq={focusSearchSeq}
            onToggleCollapsed={() => setSidebarCollapsed((v) => !v)}
            onToggleSearch={() => setSearchOpen((v) => !v)}
            onToggleInspector={() => setInspectorOpen((v) => !v)}
            onExpandToSearch={() => {
              setSidebarCollapsed(false);
              setSearchOpen(true);
              setFocusSearchSeq((v) => v + 1);
            }}
            onExpandToInspector={() => {
              setSidebarCollapsed(false);
              setInspectorOpen(true);
            }}
            onSelectNode={(nodeId) =>
              updateActiveSession((s) => ({ ...s, selectedNodeId: nodeId }))
            }
            onOpenAsTable={handleOpenAsTable}
            onJumpToHit={handleJumpToHit}
          />
        </div>
      ) : null}

      {/* Bottom Status Bar */}
      {sessions.length > 0 && (
        <footer className="h-7 shrink-0 px-3 bg-[#10151e] border-t border-[#202836] flex items-center justify-between text-[11px] font-mono text-slate-400">
          {workspaceMode === "compare" ? (
            <>
              <div className="flex items-center gap-3 truncate">
                <span className="px-1.5 py-0.2 rounded bg-emerald-500/15 text-emerald-300 font-semibold">
                  COMPARE
                </span>
                <span>
                  已加载 {sessions.length} 份 JSON · 正在对比 {compareDocIds.length} 份
                </span>
                <span className="text-slate-500 hidden md:inline">
                  按 ⌘V 可直接再贴一份 JSON 加入对比
                </span>
              </div>
              <div className="flex items-center gap-3 shrink-0 text-slate-500">
                <span>⌘V 秒贴 · ⌘N 批量贴 · ⌘2 单表 · ⌘4 对比</span>
              </div>
            </>
          ) : activeSession ? (
            <>
              <div className="flex items-center gap-3 truncate">
                <span className="px-1.5 py-0.2 rounded bg-sky-500/15 text-sky-300 font-semibold">
                  {activeSession.summary.stats.format}
                </span>
                <span>大小: {formatBytes(activeSession.summary.stats.byteSize)}</span>
                <span>
                  总节点: {activeSession.summary.stats.totalNodes.toLocaleString()}
                </span>
                <span>最大深度: {activeSession.summary.stats.maxDepth}</span>
                <span>
                  行数: {activeSession.summary.stats.lineCount.toLocaleString()}
                </span>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <span className="text-slate-500 hidden lg:inline">
                  ⌘V 秒贴新 JSON{sessions.length > 1 ? " · ⌘[/] 切标签 · ⌘4 对比" : ""}
                </span>
                <span className="text-emerald-400">
                  索引 {activeSession.summary.stats.parseMs} ms
                </span>
              </div>
            </>
          ) : null}
        </footer>
      )}

      {/* Actionable Toast */}
      {toast && (
        <div className="fixed bottom-9 left-1/2 -translate-x-1/2 z-50">
          <div
            className={`inline-flex items-center gap-2.5 px-3.5 py-2 rounded-xl border shadow-2xl text-xs ${
              toast.tone === "warn"
                ? "bg-[#1e1a14] border-amber-500/40 text-amber-200"
                : "bg-[#141e2b] border-emerald-500/40 text-slate-100"
            }`}
          >
            <span>{toast.message}</span>
            {toast.actionLabel && toast.onAction && (
              <button
                onClick={toast.onAction}
                className="px-2 py-0.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white font-medium cursor-pointer"
              >
                {toast.actionLabel}
              </button>
            )}
            <button
              onClick={() => setToast(null)}
              className="p-0.5 text-slate-400 hover:text-slate-200 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Loading overlay */}
      {loading && (
        <div className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex flex-col items-center justify-center gap-3">
          <Loader2 className="w-8 h-8 animate-spin text-sky-400" />
          <span className="text-sm text-slate-200">
            正在使用 Rust 引擎建立零拷贝节点索引...
          </span>
        </div>
      )}

      {/* Drag-Drop overlay */}
      {draggingOver && (
        <div className="fixed inset-0 z-50 bg-sky-950/70 backdrop-blur-xs border-2 border-dashed border-sky-400 m-3 rounded-2xl flex flex-col items-center justify-center gap-2 pointer-events-none">
          <FileJson className="w-10 h-10 text-sky-300" />
          <span className="text-base font-medium text-sky-100">
            释放以打开一个或多个 JSON / NDJSON 文件
          </span>
        </div>
      )}

      <PasteModal
        open={pasteOpen}
        initialText={pasteInitialText}
        initialError={pasteInitialError}
        initialSlotCount={pasteSlotCount}
        existingDocCount={sessions.length}
        nextDocSeq={pasteSeqRef.current}
        onClose={() => setPasteOpen(false)}
        onSubmitBatch={handleBatchPasteSubmit}
      />
    </div>
  );
}

export default App;
