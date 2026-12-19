import { readText } from "@tauri-apps/plugin-clipboard-manager";

/**
 * Reads plain text from the system clipboard using Tauri's clipboard plugin,
 * falling back to the browser Clipboard API when running outside Tauri.
 */
export async function readClipboardText(): Promise<string> {
  try {
    const text = await readText();
    if (typeof text === "string") return text;
  } catch {
    // Fall back to navigator.clipboard
  }
  try {
    if (navigator.clipboard && typeof navigator.clipboard.readText === "function") {
      return await navigator.clipboard.readText();
    }
  } catch {
    // Ignore permission errors
  }
  return "";
}

/**
 * Strips UTF-8 BOM, surrounding whitespace, and optional Markdown code fences
 * (e.g. ```json ... ```) commonly copied from chats or docs.
 */
export function cleanPastedJson(raw: string): string {
  let s = raw.replace(/^\uFEFF/, "").trim();
  const fenceMatch = s.match(/^```(?:json|jsonl|ndjson|javascript|js|txt)?\s*\r?\n([\s\S]*?)\r?\n```\s*$/i);
  if (fenceMatch) {
    s = fenceMatch[1].trim();
  }
  return s;
}

export interface QuickInspectResult {
  empty: boolean;
  cleaned: string;
  looksValid: boolean;
  isLarge: boolean;
  hint: string;
  error?: string;
}

/**
 * Lightweight preview check for paste UX. Skips JS JSON.parse for large payloads
 * (> 1.5MB) so the UI thread never stalls — Rust will parse them asynchronously.
 */
export function quickInspectJson(raw: string): QuickInspectResult {
  const cleaned = cleanPastedJson(raw);
  if (!cleaned) {
    return { empty: true, cleaned: "", looksValid: false, isLarge: false, hint: "" };
  }

  const byteLen = cleaned.length;
  if (byteLen > 1_500_000) {
    const first = cleaned[0];
    const looksLikeJson = first === "{" || first === "[";
    return {
      empty: false,
      cleaned,
      looksValid: looksLikeJson,
      isLarge: true,
      hint: `大文本 (${(byteLen / (1024 * 1024)).toFixed(1)} MB)，将交由 Rust 引擎极速解析`,
    };
  }

  try {
    const parsed = JSON.parse(cleaned);
    if (Array.isArray(parsed)) {
      return {
        empty: false,
        cleaned,
        looksValid: true,
        isLarge: false,
        hint: `有效 JSON 数组 · ${parsed.length} 项`,
      };
    }
    if (parsed !== null && typeof parsed === "object") {
      const keys = Object.keys(parsed);
      return {
        empty: false,
        cleaned,
        looksValid: true,
        isLarge: false,
        hint: `有效 JSON 对象 · ${keys.length} 个字段`,
      };
    }
    return {
      empty: false,
      cleaned,
      looksValid: true,
      isLarge: false,
      hint: `有效 JSON (${typeof parsed})`,
    };
  } catch (e) {
    // Check if it looks like NDJSON (multiple lines each valid JSON)
    const lines = cleaned.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length >= 2) {
      let allValid = true;
      const sampleCount = Math.min(lines.length, 5);
      for (let i = 0; i < sampleCount; i++) {
        try {
          JSON.parse(lines[i]);
        } catch {
          allValid = false;
          break;
        }
      }
      if (allValid) {
        return {
          empty: false,
          cleaned,
          looksValid: true,
          isLarge: false,
          hint: `检测到 NDJSON · ${lines.length} 行记录`,
        };
      }
    }

    return {
      empty: false,
      cleaned,
      looksValid: false,
      isLarge: false,
      hint: "",
      error: e instanceof Error ? e.message : "JSON 语法错误",
    };
  }
}

/**
 * Checks whether an element is an editable text control where native paste/shortcuts
 * should not be intercepted globally.
 */
export function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select") return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest("[contenteditable='true']"));
}
