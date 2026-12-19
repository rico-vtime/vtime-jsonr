use crate::engine::document::{truncate_chars, JsonDocument};
use crate::engine::parser::NodeKind;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::Path;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ColumnFilter {
    pub column: String,
    pub op: String, // "contains" | "eq" | "neq" | "gt" | "lt" | "gte" | "lte" | "empty" | "notEmpty"
    pub value: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TableQuery {
    pub node_id: u32,
    pub flatten_depth: u8,
    pub global_filter: Option<String>,
    pub column_filters: Vec<ColumnFilter>,
    pub sort_by: Option<String>,
    pub sort_desc: bool,
    pub offset: usize,
    pub limit: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TableColumnDto {
    pub name: String,
    pub kind: String,
    pub non_null_count: usize,
    pub estimated_width: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TableCellDto {
    pub node_id: u32,
    pub kind: NodeKind,
    pub text: String,
    pub child_count: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TableRowDto {
    pub row_index: usize,
    pub node_id: u32,
    pub cells: Vec<Option<TableCellDto>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TablePageDto {
    pub node_id: u32,
    pub json_path: String,
    pub total_rows: usize,
    pub filtered_rows: usize,
    pub offset: usize,
    pub columns: Vec<TableColumnDto>,
    pub rows: Vec<TableRowDto>,
    pub query_ms: u64,
}

#[derive(Default)]
struct ColAccumulator {
    seen_kinds: u8, // bitmask: 1=str, 2=num, 4=bool, 8=null, 16=obj, 32=arr
    non_null_count: usize,
    max_len: usize,
}

impl ColAccumulator {
    fn record(&mut self, kind: NodeKind, text_len: usize) {
        self.seen_kinds |= match kind {
            NodeKind::String => 1,
            NodeKind::Number => 2,
            NodeKind::Bool => 4,
            NodeKind::Null => 8,
            NodeKind::Object => 16,
            NodeKind::Array => 32,
        };
        if kind != NodeKind::Null {
            self.non_null_count += 1;
        }
        if text_len > self.max_len {
            self.max_len = text_len;
        }
    }

    fn inferred_kind(&self) -> String {
        let non_null = self.seen_kinds & !8;
        match non_null {
            0 => "null".to_string(),
            1 => "string".to_string(),
            2 => "number".to_string(),
            4 => "boolean".to_string(),
            16 => "object".to_string(),
            32 => "array".to_string(),
            _ => "mixed".to_string(),
        }
    }
}

fn collect_row_cells(
    doc: &JsonDocument,
    row_node_id: u32,
    parent_is_object: bool,
    flatten_depth: u8,
    out: &mut Vec<(String, u32)>,
) {
    if parent_is_object {
        if let Some(k) = doc.node_key(row_node_id) {
            out.push(("$key".to_string(), row_node_id));
            let _ = k;
        }
    }
    let Some(n) = doc.node(row_node_id) else {
        return;
    };
    match n.kind {
        NodeKind::Object => {
            if n.child_count == 0 {
                return;
            }
            flatten_object_fields(doc, row_node_id, "", 1, flatten_depth.max(1), out);
        }
        _ => {
            out.push(("$value".to_string(), row_node_id));
        }
    }
}

fn flatten_object_fields(
    doc: &JsonDocument,
    obj_id: u32,
    prefix: &str,
    cur_depth: u8,
    max_depth: u8,
    out: &mut Vec<(String, u32)>,
) {
    for &cid in doc.children_of(obj_id) {
        let Some(key) = doc.node_key(cid) else {
            continue;
        };
        let col_name = if prefix.is_empty() {
            key.into_owned()
        } else {
            format!("{}.{}", prefix, key)
        };
        let child_node = &doc.arena.nodes[cid as usize];
        if child_node.kind == NodeKind::Object
            && cur_depth < max_depth
            && child_node.child_count > 0
        {
            flatten_object_fields(doc, cid, &col_name, cur_depth + 1, max_depth, out);
        } else {
            out.push((col_name, cid));
        }
    }
}

fn find_cell_in_row(
    doc: &JsonDocument,
    row_node_id: u32,
    parent_is_object: bool,
    flatten_depth: u8,
    col_name: &str,
) -> Option<u32> {
    if col_name == "$key" && parent_is_object {
        return Some(row_node_id);
    }
    let n = doc.node(row_node_id)?;
    if n.kind != NodeKind::Object {
        return if col_name == "$value" {
            Some(row_node_id)
        } else {
            None
        };
    }

    let mut cur_id = row_node_id;
    let mut depth_left = flatten_depth.max(1);
    let mut remainder = col_name;

    loop {
        if depth_left == 1 || !remainder.contains('.') {
            // Try direct match first
            for &cid in doc.children_of(cur_id) {
                if let Some(k) = doc.node_key(cid) {
                    if k.as_ref() == remainder {
                        return Some(cid);
                    }
                }
            }
            return None;
        }
        // Could be a dotted key literal OR nested path; check literal match first if no sub-object matches
        let mut matched_nested = None;
        if let Some(dot_pos) = remainder.find('.') {
            let head = &remainder[..dot_pos];
            let tail = &remainder[dot_pos + 1..];
            for &cid in doc.children_of(cur_id) {
                if let Some(k) = doc.node_key(cid) {
                    if k.as_ref() == remainder {
                        return Some(cid);
                    }
                    if k.as_ref() == head && doc.arena.nodes[cid as usize].kind == NodeKind::Object {
                        matched_nested = Some((cid, tail));
                    }
                }
            }
        }
        if let Some((next_id, tail)) = matched_nested {
            cur_id = next_id;
            remainder = tail;
            depth_left -= 1;
        } else {
            return None;
        }
    }
}

fn cell_display_text(doc: &JsonDocument, node_id: u32, is_key_col: bool, max_chars: usize) -> String {
    if is_key_col {
        return doc
            .node_key(node_id)
            .map(|k| truncate_chars(&k, max_chars))
            .unwrap_or_default();
    }
    let n = &doc.arena.nodes[node_id as usize];
    match n.kind {
        NodeKind::String => truncate_chars(&doc.node_str_value(node_id), max_chars),
        NodeKind::Number | NodeKind::Bool | NodeKind::Null => {
            let s = String::from_utf8_lossy(&doc.bytes()[n.val_start as usize..n.val_end as usize]);
            truncate_chars(&s, max_chars)
        }
        NodeKind::Object => {
            if n.child_count == 0 {
                "{}".to_string()
            } else {
                format!("{{ {} keys }}", n.child_count)
            }
        }
        NodeKind::Array => {
            if n.child_count == 0 {
                "[]".to_string()
            } else {
                format!("[ {} items ]", n.child_count)
            }
        }
    }
}

fn infer_columns(
    doc: &JsonDocument,
    row_nodes: &[u32],
    parent_is_object: bool,
    flatten_depth: u8,
) -> Vec<TableColumnDto> {
    let mut col_order: Vec<String> = Vec::new();
    let mut col_stats: HashMap<String, ColAccumulator> = HashMap::new();
    let mut seen: HashSet<String> = HashSet::new();

    let total = row_nodes.len();
    let sample_indices: Vec<usize> = if total <= 5000 {
        (0..total).collect()
    } else {
        // Sample first 4000, evenly spaced 500 from middle, last 500
        let mut idxs: Vec<usize> = (0..4000).collect();
        let step = (total - 4500).max(1) / 500;
        if step > 0 {
            for i in (4000..total - 500).step_by(step) {
                idxs.push(i);
            }
        }
        idxs.extend((total - 500)..total);
        idxs
    };

    let mut scratch = Vec::with_capacity(32);
    for idx in sample_indices {
        let rid = row_nodes[idx];
        scratch.clear();
        collect_row_cells(doc, rid, parent_is_object, flatten_depth, &mut scratch);
        for (col_name, cell_id) in &scratch {
            let is_key_col = col_name == "$key";
            let kind = if is_key_col {
                NodeKind::String
            } else {
                doc.arena.nodes[*cell_id as usize].kind
            };
            let text_len = cell_display_text(doc, *cell_id, is_key_col, 60).chars().count();
            if seen.insert(col_name.clone()) {
                col_order.push(col_name.clone());
            }
            col_stats
                .entry(col_name.clone())
                .or_default()
                .record(kind, text_len);
        }
    }

    col_order
        .into_iter()
        .map(|name| {
            let acc = col_stats.remove(&name).unwrap_or_default();
            let header_len = name.chars().count();
            let est_chars = acc.max_len.max(header_len).clamp(6, 44);
            TableColumnDto {
                name,
                kind: acc.inferred_kind(),
                non_null_count: acc.non_null_count,
                estimated_width: est_chars * 8 + 32,
            }
        })
        .collect()
}

fn matches_filters(
    doc: &JsonDocument,
    row_node_id: u32,
    parent_is_object: bool,
    flatten_depth: u8,
    global_lower: Option<&str>,
    col_filters: &[(&ColumnFilter, String)],
) -> bool {
    if let Some(q) = global_lower {
        let mut cells = Vec::with_capacity(16);
        collect_row_cells(doc, row_node_id, parent_is_object, flatten_depth, &mut cells);
        let hit = cells.iter().any(|(col, cid)| {
            let text = cell_display_text(doc, *cid, col == "$key", 2000);
            text.to_lowercase().contains(q)
        });
        if !hit {
            return false;
        }
    }

    for (cf, val_lower) in col_filters {
        let cid_opt = find_cell_in_row(doc, row_node_id, parent_is_object, flatten_depth, &cf.column);
        match cf.op.as_str() {
            "empty" => {
                let is_empty = match cid_opt {
                    None => true,
                    Some(cid) => {
                        let k = doc.arena.nodes[cid as usize].kind;
                        k == NodeKind::Null
                            || (k == NodeKind::String && doc.node_str_value(cid).is_empty())
                    }
                };
                if !is_empty {
                    return false;
                }
            }
            "notEmpty" => {
                let is_empty = match cid_opt {
                    None => true,
                    Some(cid) => {
                        let k = doc.arena.nodes[cid as usize].kind;
                        k == NodeKind::Null
                            || (k == NodeKind::String && doc.node_str_value(cid).is_empty())
                    }
                };
                if is_empty {
                    return false;
                }
            }
            op => {
                let Some(cid) = cid_opt else {
                    if op == "neq" {
                        continue;
                    }
                    return false;
                };
                let is_key = cf.column == "$key";
                let cell_text = cell_display_text(doc, cid, is_key, 4096);
                let cell_lower = cell_text.to_lowercase();
                let ok = match op {
                    "contains" => cell_lower.contains(val_lower.as_str()),
                    "eq" => cell_lower == *val_lower,
                    "neq" => cell_lower != *val_lower,
                    "gt" | "lt" | "gte" | "lte" => {
                        if let (Ok(a), Ok(b)) = (cell_text.trim().parse::<f64>(), cf.value.trim().parse::<f64>()) {
                            match op {
                                "gt" => a > b,
                                "lt" => a < b,
                                "gte" => a >= b,
                                "lte" => a <= b,
                                _ => false,
                            }
                        } else {
                            match op {
                                "gt" => cell_lower > *val_lower,
                                "lt" => cell_lower < *val_lower,
                                "gte" => cell_lower >= *val_lower,
                                "lte" => cell_lower <= *val_lower,
                                _ => false,
                            }
                        }
                    }
                    _ => cell_lower.contains(val_lower.as_str()),
                };
                if !ok {
                    return false;
                }
            }
        }
    }

    true
}

fn compute_filtered_sorted_indices(
    doc: &JsonDocument,
    row_nodes: &[u32],
    parent_is_object: bool,
    query: &TableQuery,
) -> Vec<usize> {
    let global_lower = query
        .global_filter
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_lowercase);

    let active_filters: Vec<(&ColumnFilter, String)> = query
        .column_filters
        .iter()
        .filter(|f| f.op == "empty" || f.op == "notEmpty" || !f.value.trim().is_empty())
        .map(|f| (f, f.value.trim().to_lowercase()))
        .collect();

    let mut matched: Vec<usize> = if global_lower.is_none() && active_filters.is_empty() {
        (0..row_nodes.len()).collect()
    } else if row_nodes.len() > 2000 {
        (0..row_nodes.len())
            .into_par_iter()
            .filter(|&i| {
                matches_filters(
                    doc,
                    row_nodes[i],
                    parent_is_object,
                    query.flatten_depth,
                    global_lower.as_deref(),
                    &active_filters,
                )
            })
            .collect()
    } else {
        (0..row_nodes.len())
            .filter(|&i| {
                matches_filters(
                    doc,
                    row_nodes[i],
                    parent_is_object,
                    query.flatten_depth,
                    global_lower.as_deref(),
                    &active_filters,
                )
            })
            .collect()
    };

    if let Some(sort_col) = query.sort_by.as_deref().filter(|s| !s.is_empty()) {
        let is_key_col = sort_col == "$key";
        let keys: Vec<(usize, Option<(Option<f64>, String)>)> = matched
            .par_iter()
            .map(|&row_idx| {
                let rid = row_nodes[row_idx];
                let cid_opt =
                    find_cell_in_row(doc, rid, parent_is_object, query.flatten_depth, sort_col);
                let sort_val = cid_opt.and_then(|cid| {
                    let kind = if is_key_col {
                        NodeKind::String
                    } else {
                        doc.arena.nodes[cid as usize].kind
                    };
                    if kind == NodeKind::Null {
                        None
                    } else {
                        let s = cell_display_text(doc, cid, is_key_col, 256);
                        let num = if kind == NodeKind::Number {
                            s.parse::<f64>().ok()
                        } else {
                            None
                        };
                        Some((num, s.to_lowercase()))
                    }
                });
                (row_idx, sort_val)
            })
            .collect();

        let mut sortable = keys;
        sortable.sort_by(|a, b| {
            let ord = match (&a.1, &b.1) {
                (None, None) => std::cmp::Ordering::Equal,
                (None, Some(_)) => std::cmp::Ordering::Greater, // nulls always last
                (Some(_), None) => std::cmp::Ordering::Less,
                (Some((Some(na), _)), Some((Some(nb), _))) => {
                    na.partial_cmp(nb).unwrap_or(std::cmp::Ordering::Equal)
                }
                (Some((_, sa)), Some((_, sb))) => sa.cmp(sb),
            };
            if query.sort_desc {
                match (&a.1, &b.1) {
                    (None, _) | (_, None) => ord,
                    _ => ord.reverse(),
                }
            } else {
                ord
            }
        });
        matched = sortable.into_iter().map(|(idx, _)| idx).collect();
    }

    matched
}

pub fn query_table(doc: &JsonDocument, query: &TableQuery) -> Option<TablePageDto> {
    let t0 = std::time::Instant::now();
    let target = doc.node(query.node_id)?;
    let parent_is_object = target.kind == NodeKind::Object;
    let row_nodes = doc.children_of(query.node_id);
    let total_rows = row_nodes.len();

    let columns = infer_columns(doc, row_nodes, parent_is_object, query.flatten_depth);
    let col_index_map: HashMap<&str, usize> = columns
        .iter()
        .enumerate()
        .map(|(i, c)| (c.name.as_str(), i))
        .collect();

    let matched = compute_filtered_sorted_indices(doc, row_nodes, parent_is_object, query);
    let filtered_rows = matched.len();

    let start = query.offset.min(filtered_rows);
    let end = (start + query.limit).min(filtered_rows);

    let mut rows = Vec::with_capacity(end.saturating_sub(start));
    let mut scratch = Vec::with_capacity(columns.len());

    for &orig_idx in &matched[start..end] {
        let rid = row_nodes[orig_idx];
        scratch.clear();
        collect_row_cells(doc, rid, parent_is_object, query.flatten_depth, &mut scratch);

        let mut cells: Vec<Option<TableCellDto>> = vec![None; columns.len()];
        for (col_name, cid) in &scratch {
            if let Some(&col_i) = col_index_map.get(col_name.as_str()) {
                let is_key_col = col_name == "$key";
                let n = &doc.arena.nodes[*cid as usize];
                let kind = if is_key_col { NodeKind::String } else { n.kind };
                let text = cell_display_text(doc, *cid, is_key_col, 240);
                cells[col_i] = Some(TableCellDto {
                    node_id: *cid,
                    kind,
                    text,
                    child_count: if is_key_col { 0 } else { n.child_count },
                });
            }
        }

        rows.push(TableRowDto {
            row_index: orig_idx,
            node_id: rid,
            cells,
        });
    }

    Some(TablePageDto {
        node_id: query.node_id,
        json_path: doc.json_path(query.node_id),
        total_rows,
        filtered_rows,
        offset: start,
        columns,
        rows,
        query_ms: t0.elapsed().as_millis() as u64,
    })
}

pub fn export_table_csv(
    doc: &JsonDocument,
    query: &TableQuery,
    visible_columns: Option<Vec<String>>,
    out_path: &Path,
) -> Result<usize, String> {
    let target = doc
        .node(query.node_id)
        .ok_or_else(|| "Target node not found".to_string())?;
    let parent_is_object = target.kind == NodeKind::Object;
    let row_nodes = doc.children_of(query.node_id);

    let all_columns = infer_columns(doc, row_nodes, parent_is_object, query.flatten_depth);
    let export_cols: Vec<String> = match visible_columns {
        Some(vis) if !vis.is_empty() => vis,
        _ => all_columns.into_iter().map(|c| c.name).collect(),
    };
    let col_index_map: HashMap<&str, usize> = export_cols
        .iter()
        .enumerate()
        .map(|(i, c)| (c.as_str(), i))
        .collect();

    let matched = compute_filtered_sorted_indices(doc, row_nodes, parent_is_object, query);
    let file = File::create(out_path).map_err(|e| e.to_string())?;
    let mut writer = csv::Writer::from_writer(BufWriter::new(file));

    writer.write_record(&export_cols).map_err(|e| e.to_string())?;

    let mut scratch = Vec::with_capacity(export_cols.len());
    let mut record = vec![String::new(); export_cols.len()];
    for &orig_idx in &matched {
        let rid = row_nodes[orig_idx];
        scratch.clear();
        collect_row_cells(doc, rid, parent_is_object, query.flatten_depth, &mut scratch);
        for slot in &mut record {
            slot.clear();
        }
        for (col_name, cid) in &scratch {
            if let Some(&col_i) = col_index_map.get(col_name.as_str()) {
                let is_key_col = col_name == "$key";
                let n = &doc.arena.nodes[*cid as usize];
                record[col_i] = if is_key_col {
                    doc.node_key(*cid).map(|k| k.into_owned()).unwrap_or_default()
                } else if n.kind == NodeKind::String {
                    doc.node_str_value(*cid).into_owned()
                } else if matches!(n.kind, NodeKind::Number | NodeKind::Bool | NodeKind::Null) {
                    String::from_utf8_lossy(&doc.bytes()[n.val_start as usize..n.val_end as usize])
                        .into_owned()
                } else {
                    String::from_utf8_lossy(doc.node_raw_slice(*cid)).into_owned()
                };
            }
        }
        writer.write_record(&record).map_err(|e| e.to_string())?;
    }

    writer.flush().map_err(|e| e.to_string())?;
    Ok(matched.len())
}

pub fn export_node_json(
    doc: &JsonDocument,
    node_id: u32,
    pretty: bool,
    out_path: &Path,
) -> Result<u64, String> {
    if doc.node(node_id).is_none() {
        return Err("Node not found".to_string());
    }
    let file = File::create(out_path).map_err(|e| e.to_string())?;
    let mut writer = BufWriter::new(file);
    if !pretty {
        let slice = doc.node_raw_slice(node_id);
        writer.write_all(slice).map_err(|e| e.to_string())?;
        writer.flush().map_err(|e| e.to_string())?;
        return Ok(slice.len() as u64);
    }
    // Stream pretty JSON without building giant buffer in RAM
    let written = write_pretty_to_writer(doc, node_id, 0, &mut writer).map_err(|e| e.to_string())?;
    writer.flush().map_err(|e| e.to_string())?;
    Ok(written)
}

fn write_pretty_to_writer<W: Write>(
    doc: &JsonDocument,
    id: u32,
    indent: usize,
    w: &mut W,
) -> std::io::Result<u64> {
    let n = &doc.arena.nodes[id as usize];
    let mut bytes_written = 0u64;
    match n.kind {
        NodeKind::String => {
            let s = doc.node_raw_slice(id);
            w.write_all(s)?;
            bytes_written += s.len() as u64;
        }
        NodeKind::Number | NodeKind::Bool | NodeKind::Null => {
            let s = &doc.bytes()[n.val_start as usize..n.val_end as usize];
            w.write_all(s)?;
            bytes_written += s.len() as u64;
        }
        NodeKind::Object => {
            let children = doc.children_of(id);
            if children.is_empty() {
                w.write_all(b"{}")?;
                return Ok(2);
            }
            w.write_all(b"{\n")?;
            bytes_written += 2;
            for (idx, &cid) in children.iter().enumerate() {
                for _ in 0..(indent + 2) {
                    w.write_all(b" ")?;
                }
                bytes_written += (indent + 2) as u64;
                let cn = &doc.arena.nodes[cid as usize];
                if cn.key_start != u64::MAX {
                    w.write_all(b"\"")?;
                    let key_raw = &doc.bytes()[cn.key_start as usize..cn.key_end as usize];
                    w.write_all(key_raw)?;
                    w.write_all(b"\": ")?;
                    bytes_written += key_raw.len() as u64 + 4;
                }
                bytes_written += write_pretty_to_writer(doc, cid, indent + 2, w)?;
                if idx + 1 < children.len() {
                    w.write_all(b",\n")?;
                    bytes_written += 2;
                } else {
                    w.write_all(b"\n")?;
                    bytes_written += 1;
                }
            }
            for _ in 0..indent {
                w.write_all(b" ")?;
            }
            w.write_all(b"}")?;
            bytes_written += indent as u64 + 1;
        }
        NodeKind::Array => {
            let children = doc.children_of(id);
            if children.is_empty() {
                w.write_all(b"[]")?;
                return Ok(2);
            }
            w.write_all(b"[\n")?;
            bytes_written += 2;
            for (idx, &cid) in children.iter().enumerate() {
                for _ in 0..(indent + 2) {
                    w.write_all(b" ")?;
                }
                bytes_written += (indent + 2) as u64;
                bytes_written += write_pretty_to_writer(doc, cid, indent + 2, w)?;
                if idx + 1 < children.len() {
                    w.write_all(b",\n")?;
                    bytes_written += 2;
                } else {
                    w.write_all(b"\n")?;
                    bytes_written += 1;
                }
            }
            for _ in 0..indent {
                w.write_all(b" ")?;
            }
            w.write_all(b"]")?;
            bytes_written += indent as u64 + 1;
        }
    }
    Ok(bytes_written)
}
