import { invoke } from "@tauri-apps/api/core";
import type {
  ChildrenPage,
  DocumentSummary,
  NodeDetail,
  NodeItem,
  SearchRequest,
  SearchResponse,
  TablePage,
  TableQuery,
} from "./types";

export const api = {
  openJsonFile: (path: string) =>
    invoke<DocumentSummary>("open_json_file", { path }),

  openJsonText: (name: string, text: string) =>
    invoke<DocumentSummary>("open_json_text", { name, text }),

  closeDocument: (docId: string) =>
    invoke<void>("close_document", { docId }),

  getChildrenPage: (docId: string, parentId: number, offset: number, limit: number) =>
    invoke<ChildrenPage>("get_children_page", { docId, parentId, offset, limit }),

  getNodeDetail: (docId: string, nodeId: number, maxPreviewBytes = 262144) =>
    invoke<NodeDetail>("get_node_detail", { docId, nodeId, maxPreviewBytes }),

  getNodesByIds: (docId: string, nodeIds: number[]) =>
    invoke<NodeItem[]>("get_nodes_by_ids", { docId, nodeIds }),

  queryTable: (docId: string, query: TableQuery) =>
    invoke<TablePage>("query_table_cmd", { docId, query }),

  searchNodes: (docId: string, request: SearchRequest) =>
    invoke<SearchResponse>("search_nodes_cmd", { docId, request }),

  exportTableCsv: (
    docId: string,
    query: TableQuery,
    visibleColumns: string[] | null,
    outPath: string
  ) =>
    invoke<number>("export_table_csv_cmd", {
      docId,
      query,
      visibleColumns,
      outPath,
    }),

  exportNodeJson: (
    docId: string,
    nodeId: number,
    pretty: boolean,
    outPath: string
  ) =>
    invoke<number>("export_node_json_cmd", {
      docId,
      nodeId,
      pretty,
      outPath,
    }),

  generateSampleDataset: (rows: number) =>
    invoke<DocumentSummary>("generate_sample_dataset", { rows }),
};

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let val = bytes / 1024;
  let u = 0;
  while (val >= 1024 && u < units.length - 1) {
    val /= 1024;
    u++;
  }
  return `${val.toFixed(val >= 100 ? 0 : 1)} ${units[u]}`;
}
