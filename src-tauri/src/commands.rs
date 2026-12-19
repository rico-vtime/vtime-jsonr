use crate::engine::document::{
    ChildrenPageDto, DocumentSummaryDto, JsonDocument, NodeDetailDto, NodeItemDto,
};
use crate::engine::search::{execute_search, SearchRequest, SearchResponseDto};
use crate::engine::table::{export_node_json, export_table_csv, query_table, TablePageDto, TableQuery};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, RwLock};
use tauri::State;

pub struct AppState {
    pub documents: RwLock<HashMap<String, Arc<JsonDocument>>>,
    pub next_id: AtomicU64,
}

impl Default for AppState {
    fn default() -> Self {
        Self {
            documents: RwLock::new(HashMap::new()),
            next_id: AtomicU64::new(1),
        }
    }
}

impl AppState {
    fn alloc_doc_id(&self) -> String {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        format!("doc-{}", id)
    }

    fn get_doc(&self, doc_id: &str) -> Result<Arc<JsonDocument>, String> {
        let guard = self
            .documents
            .read()
            .map_err(|_| "Document store lock poisoned".to_string())?;
        guard
            .get(doc_id)
            .cloned()
            .ok_or_else(|| format!("Document '{}' not found", doc_id))
    }

    fn insert_doc(&self, doc: JsonDocument) -> Result<DocumentSummaryDto, String> {
        let summary = doc.summary();
        let mut guard = self
            .documents
            .write()
            .map_err(|_| "Document store lock poisoned".to_string())?;
        guard.insert(doc.id.clone(), Arc::new(doc));
        Ok(summary)
    }
}

#[tauri::command]
pub async fn open_json_file(
    path: String,
    state: State<'_, AppState>,
) -> Result<DocumentSummaryDto, String> {
    let doc_id = state.alloc_doc_id();
    let path_buf = PathBuf::from(&path);
    let doc = tauri::async_runtime::spawn_blocking(move || JsonDocument::from_file(doc_id, &path_buf))
        .await
        .map_err(|e| format!("Task join error: {}", e))?
        .map_err(|e| e.to_string())?;
    state.insert_doc(doc)
}

#[tauri::command]
pub async fn open_json_text(
    name: String,
    text: String,
    state: State<'_, AppState>,
) -> Result<DocumentSummaryDto, String> {
    let doc_id = state.alloc_doc_id();
    let doc =
        tauri::async_runtime::spawn_blocking(move || JsonDocument::from_text(doc_id, name, text))
            .await
            .map_err(|e| format!("Task join error: {}", e))?
            .map_err(|e| e.to_string())?;
    state.insert_doc(doc)
}

#[tauri::command]
pub fn close_document(doc_id: String, state: State<'_, AppState>) -> Result<(), String> {
    let mut guard = state
        .documents
        .write()
        .map_err(|_| "Document store lock poisoned".to_string())?;
    guard.remove(&doc_id);
    Ok(())
}

#[tauri::command]
pub fn get_children_page(
    doc_id: String,
    parent_id: u32,
    offset: u32,
    limit: u32,
    state: State<'_, AppState>,
) -> Result<ChildrenPageDto, String> {
    let doc = state.get_doc(&doc_id)?;
    Ok(doc.get_children_page(parent_id, offset, limit))
}

#[tauri::command]
pub fn get_node_detail(
    doc_id: String,
    node_id: u32,
    max_preview_bytes: Option<usize>,
    state: State<'_, AppState>,
) -> Result<NodeDetailDto, String> {
    let doc = state.get_doc(&doc_id)?;
    doc.get_node_detail(node_id, max_preview_bytes.unwrap_or(262_144))
        .ok_or_else(|| format!("Node {} not found", node_id))
}

#[tauri::command]
pub fn get_nodes_by_ids(
    doc_id: String,
    node_ids: Vec<u32>,
    state: State<'_, AppState>,
) -> Result<Vec<NodeItemDto>, String> {
    let doc = state.get_doc(&doc_id)?;
    Ok(node_ids
        .into_iter()
        .filter_map(|id| doc.node(id).map(|_| doc.to_item_dto(id)))
        .collect())
}

#[tauri::command]
pub async fn query_table_cmd(
    doc_id: String,
    query: TableQuery,
    state: State<'_, AppState>,
) -> Result<TablePageDto, String> {
    let doc = state.get_doc(&doc_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        query_table(&doc, &query).ok_or_else(|| "Target node not found".to_string())
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub async fn search_nodes_cmd(
    doc_id: String,
    request: SearchRequest,
    state: State<'_, AppState>,
) -> Result<SearchResponseDto, String> {
    let doc = state.get_doc(&doc_id)?;
    tauri::async_runtime::spawn_blocking(move || execute_search(&doc, &request))
        .await
        .map_err(|e| format!("Task join error: {}", e))
}

#[tauri::command]
pub async fn export_table_csv_cmd(
    doc_id: String,
    query: TableQuery,
    visible_columns: Option<Vec<String>>,
    out_path: String,
    state: State<'_, AppState>,
) -> Result<usize, String> {
    let doc = state.get_doc(&doc_id)?;
    let path_buf = PathBuf::from(out_path);
    tauri::async_runtime::spawn_blocking(move || {
        export_table_csv(&doc, &query, visible_columns, &path_buf)
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub async fn export_node_json_cmd(
    doc_id: String,
    node_id: u32,
    pretty: bool,
    out_path: String,
    state: State<'_, AppState>,
) -> Result<u64, String> {
    let doc = state.get_doc(&doc_id)?;
    let path_buf = PathBuf::from(out_path);
    tauri::async_runtime::spawn_blocking(move || export_node_json(&doc, node_id, pretty, &path_buf))
        .await
        .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub async fn generate_sample_dataset(
    rows: usize,
    state: State<'_, AppState>,
) -> Result<DocumentSummaryDto, String> {
    let doc_id = state.alloc_doc_id();
    let count = rows.clamp(10, 100_000);
    let doc = tauri::async_runtime::spawn_blocking(move || {
        use std::fmt::Write;
        let mut buf = String::with_capacity(count * 260);
        buf.push_str("{\n  \"meta\": {\"source\": \"VTime Benchmark Generator\", \"version\": \"2.4\", \"region\": \"ap-southeast-1\"},\n  \"records\": [\n");
        let statuses = ["active", "pending", "warning", "archived", "verified"];
        let regions = ["us-east", "eu-west", "ap-east", "cn-north", "sg-1"];
        let tiers = ["enterprise", "pro", "starter"];
        for i in 0..count {
            let status = statuses[i % statuses.len()];
            let region = regions[(i * 7) % regions.len()];
            let tier = tiers[(i * 3) % tiers.len()];
            let score = ((i * 37) % 1000) as f64 / 10.0;
            let latency = 12 + (i * 19) % 480;
            let active = i % 4 != 0;
            let _ = write!(
                buf,
                "    {{\"id\": {}, \"traceId\": \"tr-{:06x}\", \"service\": \"svc-{}\", \"status\": \"{}\", \"active\": {}, \"metrics\": {{\"latencyMs\": {}, \"score\": {:.1}, \"cpuPct\": {:.2}}}, \"geo\": {{\"region\": \"{}\", \"zone\": \"az-{}\"}}, \"tier\": \"{}\", \"tags\": [\"{}\", \"{}\"]}}{}",
                i + 1,
                i * 7919 + 42,
                (i % 24) + 1,
                status,
                active,
                latency,
                score,
                ((i * 13) % 95) as f64 + 1.25,
                region,
                (i % 3) + 1,
                tier,
                region,
                tier,
                if i + 1 < count { ",\n" } else { "\n" }
            );
        }
        buf.push_str("  ]\n}");
        JsonDocument::from_text(doc_id, format!("benchmark-{}.json", count), buf)
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
    .map_err(|e| e.to_string())?;
    state.insert_doc(doc)
}
