use crate::engine::parser::{
    decode_json_string, parse_json_bytes, DocumentStats, Node, NodeKind, ParseError, ParsedArena,
    TableCandidate, FLAG_KEY_ESCAPED, FLAG_VAL_ESCAPED, FLAG_VIRTUAL_ROOT,
};
use crate::engine::source::JsonSource;
use serde::Serialize;
use std::borrow::Cow;
use std::collections::HashSet;
use std::path::Path;

pub struct JsonDocument {
    pub id: String,
    pub name: String,
    pub path: Option<String>,
    pub source: JsonSource,
    pub arena: ParsedArena,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeItemDto {
    pub id: u32,
    pub parent: Option<u32>,
    pub depth: u16,
    pub kind: NodeKind,
    pub key: Option<String>,
    pub array_index: Option<usize>,
    pub preview: String,
    pub child_count: u32,
    pub subtree_count: u32,
    pub line: usize,
    pub col: usize,
    pub byte_len: u64,
    pub is_table_friendly: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeDetailDto {
    pub id: u32,
    pub kind: NodeKind,
    pub key: Option<String>,
    pub array_index: Option<usize>,
    pub json_path: String,
    pub json_pointer: String,
    pub line: usize,
    pub col: usize,
    pub byte_start: u64,
    pub byte_end: u64,
    pub byte_len: u64,
    pub child_count: u32,
    pub subtree_count: u32,
    pub raw_value: String,
    pub pretty_value: String,
    pub truncated: bool,
    pub ancestor_ids: Vec<u32>,
    pub breadcrumbs: Vec<BreadcrumbDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BreadcrumbDto {
    pub id: u32,
    pub label: String,
    pub kind: NodeKind,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChildrenPageDto {
    pub parent_id: u32,
    pub total: u32,
    pub offset: u32,
    pub items: Vec<NodeItemDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentSummaryDto {
    pub doc_id: String,
    pub name: String,
    pub path: Option<String>,
    pub stats: DocumentStats,
    pub root: NodeItemDto,
    pub table_candidates: Vec<TableCandidate>,
}

impl JsonDocument {
    pub fn from_file(id: String, path: &Path) -> Result<Self, ParseError> {
        let source = JsonSource::from_file(path)?;
        let arena = parse_json_bytes(source.as_bytes())?;
        let name = path
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| "document.json".to_string());
        Ok(Self {
            id,
            name,
            path: Some(path.to_string_lossy().into_owned()),
            source,
            arena,
        })
    }

    pub fn from_text(id: String, name: String, text: String) -> Result<Self, ParseError> {
        let source = JsonSource::from_bytes(text.into_bytes());
        let arena = parse_json_bytes(source.as_bytes())?;
        Ok(Self {
            id,
            name,
            path: None,
            source,
            arena,
        })
    }

    #[inline]
    pub fn bytes(&self) -> &[u8] {
        self.source.as_bytes()
    }

    #[inline]
    pub fn node(&self, id: u32) -> Option<&Node> {
        self.arena.nodes.get(id as usize)
    }

    #[inline]
    pub fn children_of(&self, id: u32) -> &[u32] {
        let Some(node) = self.node(id) else {
            return &[];
        };
        if node.child_count == 0 {
            return &[];
        }
        let start = node.child_start as usize;
        let end = start + node.child_count as usize;
        &self.arena.children[start..end]
    }

    pub fn node_key(&self, id: u32) -> Option<Cow<'_, str>> {
        let n = self.node(id)?;
        if n.key_start == u64::MAX {
            return None;
        }
        let slice = &self.bytes()[n.key_start as usize..n.key_end as usize];
        Some(decode_json_string(slice, (n.flags & FLAG_KEY_ESCAPED) != 0))
    }

    pub fn node_str_value(&self, id: u32) -> Cow<'_, str> {
        let n = &self.arena.nodes[id as usize];
        let slice = &self.bytes()[n.val_start as usize..n.val_end as usize];
        decode_json_string(slice, (n.flags & FLAG_VAL_ESCAPED) != 0)
    }

    pub fn node_raw_slice(&self, id: u32) -> &[u8] {
        let n = &self.arena.nodes[id as usize];
        match n.kind {
            NodeKind::String => {
                let s = n.val_start.saturating_sub(1) as usize;
                let e = (n.val_end as usize + 1).min(self.bytes().len());
                &self.bytes()[s..e]
            }
            _ => &self.bytes()[n.val_start as usize..n.val_end as usize],
        }
    }

    pub fn node_index_in_parent(&self, id: u32) -> Option<usize> {
        let n = self.node(id)?;
        if n.parent == u32::MAX {
            return None;
        }
        let parent = self.node(n.parent)?;
        if parent.kind != NodeKind::Array {
            return None;
        }
        let siblings = self.children_of(n.parent);
        siblings.binary_search(&id).ok()
    }

    pub fn line_col(&self, offset: u64) -> (usize, usize) {
        let idx = self
            .arena
            .line_offsets
            .partition_point(|&o| o <= offset)
            .saturating_sub(1);
        let line_start = self.arena.line_offsets[idx];
        (idx + 1, (offset.saturating_sub(line_start)) as usize + 1)
    }

    pub fn ancestor_ids(&self, id: u32) -> Vec<u32> {
        let mut chain = Vec::new();
        let mut cur = id;
        while let Some(n) = self.node(cur) {
            chain.push(cur);
            if n.parent == u32::MAX {
                break;
            }
            cur = n.parent;
        }
        chain.reverse();
        chain
    }

    pub fn json_path(&self, id: u32) -> String {
        let chain = self.ancestor_ids(id);
        let mut out = String::from("$");
        for &nid in chain.iter().skip(1) {
            if let Some(key) = self.node_key(nid) {
                if is_simple_ident(&key) {
                    out.push('.');
                    out.push_str(&key);
                } else {
                    out.push_str("[\"");
                    for ch in key.chars() {
                        if ch == '"' || ch == '\\' {
                            out.push('\\');
                        }
                        out.push(ch);
                    }
                    out.push_str("\"]");
                }
            } else if let Some(idx) = self.node_index_in_parent(nid) {
                let mut buf = itoa::Buffer::new();
                out.push('[');
                out.push_str(buf.format(idx));
                out.push(']');
            }
        }
        out
    }

    pub fn json_pointer(&self, id: u32) -> String {
        let chain = self.ancestor_ids(id);
        if chain.len() <= 1 {
            return "/".to_string();
        }
        let mut out = String::new();
        for &nid in chain.iter().skip(1) {
            out.push('/');
            if let Some(key) = self.node_key(nid) {
                for ch in key.chars() {
                    match ch {
                        '~' => out.push_str("~0"),
                        '/' => out.push_str("~1"),
                        _ => out.push(ch),
                    }
                }
            } else if let Some(idx) = self.node_index_in_parent(nid) {
                let mut buf = itoa::Buffer::new();
                out.push_str(buf.format(idx));
            }
        }
        out
    }

    pub fn node_preview(&self, id: u32, max_chars: usize) -> String {
        let Some(n) = self.node(id) else {
            return String::new();
        };
        match n.kind {
            NodeKind::String => {
                let s = self.node_str_value(id);
                truncate_chars(&s, max_chars)
            }
            NodeKind::Number | NodeKind::Bool | NodeKind::Null => {
                let s = String::from_utf8_lossy(&self.bytes()[n.val_start as usize..n.val_end as usize]);
                truncate_chars(&s, max_chars)
            }
            NodeKind::Object => {
                if n.child_count == 0 {
                    return "{}".to_string();
                }
                let children = self.children_of(id);
                let mut preview = String::from("{ ");
                for (i, &cid) in children.iter().take(3).enumerate() {
                    if i > 0 {
                        preview.push_str(", ");
                    }
                    if let Some(k) = self.node_key(cid) {
                        preview.push_str(&truncate_chars(&k, 20));
                    }
                }
                if children.len() > 3 {
                    preview.push_str(", …");
                }
                preview.push_str(" }");
                preview
            }
            NodeKind::Array => {
                if n.child_count == 0 {
                    return "[]".to_string();
                }
                format!("[{} items]", n.child_count)
            }
        }
    }

    pub fn is_table_friendly(&self, id: u32) -> bool {
        let Some(n) = self.node(id) else {
            return false;
        };
        match n.kind {
            NodeKind::Array => n.child_count > 0,
            NodeKind::Object => {
                if n.child_count == 0 {
                    return false;
                }
                let children = self.children_of(id);
                children.iter().take(8).any(|&cid| {
                    matches!(
                        self.node(cid).map(|c| c.kind),
                        Some(NodeKind::Object | NodeKind::Array)
                    )
                }) || n.child_count >= 2
            }
            _ => false,
        }
    }

    pub fn to_item_dto(&self, id: u32) -> NodeItemDto {
        let n = &self.arena.nodes[id as usize];
        let key = self.node_key(id).map(|k| k.into_owned());
        let array_index = if key.is_none() {
            self.node_index_in_parent(id)
        } else {
            None
        };
        let byte_start = if n.kind == NodeKind::String {
            n.val_start.saturating_sub(1)
        } else {
            n.val_start
        };
        let byte_end = if n.kind == NodeKind::String {
            (n.val_end + 1).min(self.bytes().len() as u64)
        } else {
            n.val_end
        };
        let (line, col) = self.line_col(byte_start);
        NodeItemDto {
            id,
            parent: if n.parent == u32::MAX {
                None
            } else {
                Some(n.parent)
            },
            depth: n.depth,
            kind: n.kind,
            key,
            array_index,
            preview: self.node_preview(id, 140),
            child_count: n.child_count,
            subtree_count: n.subtree_count,
            line,
            col,
            byte_len: byte_end.saturating_sub(byte_start),
            is_table_friendly: self.is_table_friendly(id),
        }
    }

    pub fn get_children_page(&self, parent_id: u32, offset: u32, limit: u32) -> ChildrenPageDto {
        let children = self.children_of(parent_id);
        let total = children.len() as u32;
        let start = (offset as usize).min(children.len());
        let end = (start + limit as usize).min(children.len());
        let items = children[start..end]
            .iter()
            .enumerate()
            .map(|(idx, &cid)| {
                let mut dto = self.to_item_dto(cid);
                if dto.key.is_none() && dto.array_index.is_none() {
                    dto.array_index = Some(start + idx);
                }
                dto
            })
            .collect();
        ChildrenPageDto {
            parent_id,
            total,
            offset,
            items,
        }
    }

    pub fn get_node_detail(&self, id: u32, max_preview_bytes: usize) -> Option<NodeDetailDto> {
        let n = self.node(id)?;
        let key = self.node_key(id).map(|k| k.into_owned());
        let array_index = if key.is_none() {
            self.node_index_in_parent(id)
        } else {
            None
        };
        let byte_start = if n.kind == NodeKind::String {
            n.val_start.saturating_sub(1)
        } else {
            n.val_start
        };
        let byte_end = if n.kind == NodeKind::String {
            (n.val_end + 1).min(self.bytes().len() as u64)
        } else {
            n.val_end
        };
        let (line, col) = self.line_col(byte_start);
        let ancestor_ids = self.ancestor_ids(id);
        let breadcrumbs = ancestor_ids
            .iter()
            .map(|&aid| {
                let label = if aid == 0 {
                    "$".to_string()
                } else if let Some(k) = self.node_key(aid) {
                    k.into_owned()
                } else if let Some(idx) = self.node_index_in_parent(aid) {
                    format!("[{}]", idx)
                } else {
                    "$".to_string()
                };
                BreadcrumbDto {
                    id: aid,
                    label,
                    kind: self.arena.nodes[aid as usize].kind,
                }
            })
            .collect();

        let raw_slice = self.node_raw_slice(id);
        let raw_truncated = raw_slice.len() > max_preview_bytes;
        let raw_cap = if raw_truncated {
            let mut end = max_preview_bytes;
            while end > 0 && !std::str::from_utf8(&raw_slice[..end]).is_ok() {
                end -= 1;
            }
            &raw_slice[..end]
        } else {
            raw_slice
        };
        let raw_value = String::from_utf8_lossy(raw_cap).into_owned();
        let (pretty_value, pretty_truncated) = self.pretty_format_node(id, max_preview_bytes);

        Some(NodeDetailDto {
            id,
            kind: n.kind,
            key,
            array_index,
            json_path: self.json_path(id),
            json_pointer: self.json_pointer(id),
            line,
            col,
            byte_start,
            byte_end,
            byte_len: byte_end.saturating_sub(byte_start),
            child_count: n.child_count,
            subtree_count: n.subtree_count,
            raw_value,
            pretty_value,
            truncated: raw_truncated || pretty_truncated,
            ancestor_ids,
            breadcrumbs,
        })
    }

    pub fn pretty_format_node(&self, id: u32, max_bytes: usize) -> (String, bool) {
        let mut out = String::with_capacity(1024.min(max_bytes));
        let mut truncated = false;
        self.write_pretty(id, 0, &mut out, max_bytes, &mut truncated);
        (out, truncated)
    }

    fn write_pretty(
        &self,
        id: u32,
        indent: usize,
        out: &mut String,
        max_bytes: usize,
        truncated: &mut bool,
    ) {
        if out.len() >= max_bytes {
            *truncated = true;
            return;
        }
        let n = &self.arena.nodes[id as usize];
        match n.kind {
            NodeKind::String => {
                let raw = self.node_raw_slice(id);
                let s = String::from_utf8_lossy(raw);
                if out.len() + s.len() > max_bytes {
                    let avail = max_bytes.saturating_sub(out.len());
                    out.push_str(&truncate_chars(&s, avail));
                    *truncated = true;
                } else {
                    out.push_str(&s);
                }
            }
            NodeKind::Number | NodeKind::Bool | NodeKind::Null => {
                let raw = &self.bytes()[n.val_start as usize..n.val_end as usize];
                out.push_str(&String::from_utf8_lossy(raw));
            }
            NodeKind::Object => {
                let children = self.children_of(id);
                if children.is_empty() {
                    out.push_str("{}");
                    return;
                }
                out.push_str("{\n");
                for (idx, &cid) in children.iter().enumerate() {
                    if out.len() >= max_bytes {
                        *truncated = true;
                        break;
                    }
                    push_indent(out, indent + 2);
                    let cn = &self.arena.nodes[cid as usize];
                    if cn.key_start != u64::MAX {
                        out.push('"');
                        let key_raw = &self.bytes()[cn.key_start as usize..cn.key_end as usize];
                        out.push_str(&String::from_utf8_lossy(key_raw));
                        out.push_str("\": ");
                    }
                    self.write_pretty(cid, indent + 2, out, max_bytes, truncated);
                    if idx + 1 < children.len() {
                        out.push(',');
                    }
                    out.push('\n');
                }
                if !*truncated {
                    push_indent(out, indent);
                    out.push('}');
                }
            }
            NodeKind::Array => {
                let children = self.children_of(id);
                if children.is_empty() {
                    out.push_str("[]");
                    return;
                }
                out.push_str("[\n");
                for (idx, &cid) in children.iter().enumerate() {
                    if out.len() >= max_bytes {
                        *truncated = true;
                        break;
                    }
                    push_indent(out, indent + 2);
                    self.write_pretty(cid, indent + 2, out, max_bytes, truncated);
                    if idx + 1 < children.len() {
                        out.push(',');
                    }
                    out.push('\n');
                }
                if !*truncated {
                    push_indent(out, indent);
                    out.push(']');
                }
            }
        }
    }

    pub fn detect_table_candidates(&self) -> Vec<TableCandidate> {
        let mut candidates: Vec<(i64, TableCandidate)> = Vec::new();
        // Scan up to first 50,000 nodes or depth <= 6 so detection is instant even on 1GB files
        let scan_limit = self.arena.nodes.len().min(80_000);
        for id in 0..scan_limit {
            let n = &self.arena.nodes[id];
            if n.depth > 6 || n.child_count == 0 {
                continue;
            }
            if n.kind == NodeKind::Array {
                let children = self.children_of(id as u32);
                let sample_len = children.len().min(10);
                let obj_count = children[..sample_len]
                    .iter()
                    .filter(|&&c| self.arena.nodes[c as usize].kind == NodeKind::Object)
                    .count();
                if obj_count == 0 && n.child_count < 2 && (n.flags & FLAG_VIRTUAL_ROOT) == 0 {
                    continue;
                }
                let mut cols = Vec::new();
                let mut seen = HashSet::new();
                for &cid in children.iter().take(5) {
                    if self.arena.nodes[cid as usize].kind == NodeKind::Object {
                        for &grand in self.children_of(cid).iter().take(12) {
                            if let Some(k) = self.node_key(grand) {
                                let ks = k.into_owned();
                                if seen.insert(ks.clone()) {
                                    cols.push(ks);
                                }
                            }
                        }
                    }
                }
                let score = (obj_count as i64 * 1000) + n.child_count as i64 - (n.depth as i64 * 200);
                let path = self.json_path(id as u32);
                let label = self
                    .node_key(id as u32)
                    .map(|k| k.into_owned())
                    .unwrap_or_else(|| {
                        if id == 0 {
                            if self.arena.is_ndjson {
                                "NDJSON Records".to_string()
                            } else {
                                "Root Array".to_string()
                            }
                        } else {
                            path.clone()
                        }
                    });
                candidates.push((
                    score,
                    TableCandidate {
                        node_id: id as u32,
                        path,
                        label,
                        row_count: n.child_count,
                        kind: n.kind,
                        sample_columns: cols.into_iter().take(8).collect(),
                    },
                ));
            } else if n.kind == NodeKind::Object && n.depth <= 2 && n.child_count >= 2 {
                // Object whose children are mostly objects (map/dict table!)
                let children = self.children_of(id as u32);
                let sample_len = children.len().min(12);
                let obj_count = children[..sample_len]
                    .iter()
                    .filter(|&&c| self.arena.nodes[c as usize].kind == NodeKind::Object)
                    .count();
                if obj_count * 2 >= sample_len {
                    let mut cols = vec!["$key".to_string()];
                    let mut seen = HashSet::new();
                    seen.insert("$key".to_string());
                    for &cid in children.iter().take(5) {
                        for &grand in self.children_of(cid).iter().take(10) {
                            if let Some(k) = self.node_key(grand) {
                                let ks = k.into_owned();
                                if seen.insert(ks.clone()) {
                                    cols.push(ks);
                                }
                            }
                        }
                    }
                    let score = (obj_count as i64 * 400) + n.child_count as i64 - (n.depth as i64 * 200);
                    let path = self.json_path(id as u32);
                    let label = self
                        .node_key(id as u32)
                        .map(|k| k.into_owned())
                        .unwrap_or_else(|| if id == 0 { "Root Object".to_string() } else { path.clone() });
                    candidates.push((
                        score,
                        TableCandidate {
                            node_id: id as u32,
                            path,
                            label,
                            row_count: n.child_count,
                            kind: n.kind,
                            sample_columns: cols.into_iter().take(8).collect(),
                        },
                    ));
                }
            }
        }

        candidates.sort_by(|a, b| b.0.cmp(&a.0));
        candidates.into_iter().take(10).map(|(_, c)| c).collect()
    }

    pub fn summary(&self) -> DocumentSummaryDto {
        DocumentSummaryDto {
            doc_id: self.id.clone(),
            name: self.name.clone(),
            path: self.path.clone(),
            stats: self.arena.stats.clone(),
            root: self.to_item_dto(0),
            table_candidates: self.detect_table_candidates(),
        }
    }
}

#[inline]
fn push_indent(out: &mut String, spaces: usize) {
    for _ in 0..spaces {
        out.push(' ');
    }
}

#[inline]
fn is_simple_ident(s: &str) -> bool {
    !s.is_empty()
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'$')
        && !s.as_bytes()[0].is_ascii_digit()
}

pub fn truncate_chars(s: &str, max_chars: usize) -> String {
    let mut chars = s.chars();
    let mut out = String::new();
    for _ in 0..max_chars {
        match chars.next() {
            Some(c) => out.push(c),
            None => return out,
        }
    }
    if chars.next().is_some() {
        out.push('…');
    }
    out
}
