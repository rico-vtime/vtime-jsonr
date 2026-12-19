export type NodeKind = "object" | "array" | "string" | "number" | "bool" | "null";

export interface DocumentStats {
  byteSize: number;
  totalNodes: number;
  maxDepth: number;
  objectCount: number;
  arrayCount: number;
  stringCount: number;
  numberCount: number;
  boolCount: number;
  nullCount: number;
  lineCount: number;
  parseMs: number;
  format: string;
}

export interface NodeItem {
  id: number;
  parent: number | null;
  depth: number;
  kind: NodeKind;
  key: string | null;
  arrayIndex: number | null;
  preview: string;
  childCount: number;
  subtreeCount: number;
  line: number;
  col: number;
  byteLen: number;
  isTableFriendly: boolean;
}

export interface Breadcrumb {
  id: number;
  label: string;
  kind: NodeKind;
}

export interface NodeDetail {
  id: number;
  kind: NodeKind;
  key: string | null;
  arrayIndex: number | null;
  jsonPath: string;
  jsonPointer: string;
  line: number;
  col: number;
  byteStart: number;
  byteEnd: number;
  byteLen: number;
  childCount: number;
  subtreeCount: number;
  rawValue: string;
  prettyValue: string;
  truncated: boolean;
  ancestorIds: number[];
  breadcrumbs: Breadcrumb[];
}

export interface ChildrenPage {
  parentId: number;
  total: number;
  offset: number;
  items: NodeItem[];
}

export interface TableCandidate {
  nodeId: number;
  path: string;
  label: string;
  rowCount: number;
  kind: NodeKind;
  sampleColumns: string[];
}

export interface DocumentSummary {
  docId: string;
  name: string;
  path: string | null;
  stats: DocumentStats;
  root: NodeItem;
  tableCandidates: TableCandidate[];
}

export interface ColumnFilter {
  column: string;
  op: "contains" | "eq" | "neq" | "gt" | "lt" | "gte" | "lte" | "empty" | "notEmpty";
  value: string;
}

export interface TableQuery {
  nodeId: number;
  flattenDepth: number;
  globalFilter: string | null;
  columnFilters: ColumnFilter[];
  sortBy: string | null;
  sortDesc: boolean;
  offset: number;
  limit: number;
}

export interface TableColumn {
  name: string;
  kind: string;
  nonNullCount: number;
  estimatedWidth: number;
}

export interface TableCell {
  nodeId: number;
  kind: NodeKind;
  text: string;
  childCount: number;
}

export interface TableRow {
  rowIndex: number;
  nodeId: number;
  cells: (TableCell | null)[];
}

export interface TablePage {
  nodeId: number;
  jsonPath: string;
  totalRows: number;
  filteredRows: number;
  offset: number;
  columns: TableColumn[];
  rows: TableRow[];
  queryMs: number;
}

export interface SearchRequest {
  query: string;
  mode: "contains" | "exact" | "regex" | "jsonpath";
  target: "both" | "keys" | "values";
  caseSensitive: boolean;
  scopeNodeId: number | null;
  offset: number;
  limit: number;
}

export interface SearchHit {
  nodeId: number;
  kind: NodeKind;
  matchedIn: "key" | "value" | "jsonpath";
  key: string | null;
  preview: string;
  jsonPath: string;
  line: number;
  col: number;
  ancestorIds: number[];
}

export interface SearchResponse {
  totalMatches: number;
  offset: number;
  matches: SearchHit[];
  searchMs: number;
  error: string | null;
}
