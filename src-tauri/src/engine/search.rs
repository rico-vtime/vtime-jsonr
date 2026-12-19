use crate::engine::document::{truncate_chars, JsonDocument};
use crate::engine::parser::NodeKind;
use rayon::prelude::*;
use regex::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchRequest {
    pub query: String,
    pub mode: String,   // "contains" | "exact" | "regex" | "jsonpath"
    pub target: String, // "both" | "keys" | "values"
    pub case_sensitive: bool,
    pub scope_node_id: Option<u32>,
    pub offset: usize,
    pub limit: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHitDto {
    pub node_id: u32,
    pub kind: NodeKind,
    pub matched_in: String, // "key" | "value" | "jsonpath"
    pub key: Option<String>,
    pub preview: String,
    pub json_path: String,
    pub line: usize,
    pub col: usize,
    pub ancestor_ids: Vec<u32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResponseDto {
    pub total_matches: usize,
    pub offset: usize,
    pub matches: Vec<SearchHitDto>,
    pub search_ms: u64,
    pub error: Option<String>,
}

pub fn execute_search(doc: &JsonDocument, req: &SearchRequest) -> SearchResponseDto {
    let t0 = std::time::Instant::now();
    let q = req.query.trim();
    if q.is_empty() {
        return SearchResponseDto {
            total_matches: 0,
            offset: 0,
            matches: Vec::new(),
            search_ms: 0,
            error: None,
        };
    }

    if req.mode == "jsonpath" {
        return execute_jsonpath_search(doc, req, t0);
    }

    let regex_opt: Option<Regex> = if req.mode == "regex" {
        match RegexBuilder::new(q)
            .case_insensitive(!req.case_sensitive)
            .build()
        {
            Ok(r) => Some(r),
            Err(e) => {
                return SearchResponseDto {
                    total_matches: 0,
                    offset: 0,
                    matches: Vec::new(),
                    search_ms: t0.elapsed().as_millis() as u64,
                    error: Some(format!("Invalid regex: {}", e)),
                };
            }
        }
    } else {
        None
    };

    let q_lower = if !req.case_sensitive && req.mode != "regex" {
        Some(q.to_lowercase())
    } else {
        None
    };

    let (range_start, range_end) = match req.scope_node_id {
        Some(sid) => {
            if let Some(sn) = doc.node(sid) {
                let s = sid as usize;
                let e = (s + sn.subtree_count as usize).min(doc.arena.nodes.len());
                (s, e)
            } else {
                (0, 0)
            }
        }
        None => (0, doc.arena.nodes.len()),
    };

    let check_keys = req.target == "both" || req.target == "keys";
    let check_vals = req.target == "both" || req.target == "values";

    let match_text = |text: &str| -> bool {
        if let Some(ref re) = regex_opt {
            return re.is_match(text);
        }
        match req.mode.as_str() {
            "exact" => {
                if req.case_sensitive {
                    text == q
                } else {
                    text.to_lowercase() == *q_lower.as_ref().unwrap()
                }
            }
            _ => {
                if req.case_sensitive {
                    text.contains(q)
                } else {
                    text.to_lowercase().contains(q_lower.as_ref().unwrap().as_str())
                }
            }
        }
    };

    let check_node = |id: u32| -> Option<&'static str> {
        let n = &doc.arena.nodes[id as usize];
        if check_keys {
            if let Some(k) = doc.node_key(id) {
                if match_text(&k) {
                    return Some("key");
                }
            }
        }
        if check_vals {
            match n.kind {
                NodeKind::String => {
                    let v = doc.node_str_value(id);
                    if match_text(&v) {
                        return Some("value");
                    }
                }
                NodeKind::Number | NodeKind::Bool | NodeKind::Null => {
                    let v = String::from_utf8_lossy(
                        &doc.bytes()[n.val_start as usize..n.val_end as usize],
                    );
                    if match_text(&v) {
                        return Some("value");
                    }
                }
                NodeKind::Object | NodeKind::Array => {}
            }
        }
        None
    };

    let raw_hits: Vec<(u32, &'static str)> = if range_end.saturating_sub(range_start) > 4000 {
        (range_start..range_end)
            .into_par_iter()
            .filter_map(|idx| check_node(idx as u32).map(|m| (idx as u32, m)))
            .collect()
    } else {
        (range_start..range_end)
            .filter_map(|idx| check_node(idx as u32).map(|m| (idx as u32, m)))
            .collect()
    };

    let total_matches = raw_hits.len();
    let start = req.offset.min(total_matches);
    let end = (start + req.limit).min(total_matches);

    let matches = raw_hits[start..end]
        .iter()
        .map(|&(nid, matched_in)| build_hit_dto(doc, nid, matched_in))
        .collect();

    SearchResponseDto {
        total_matches,
        offset: start,
        matches,
        search_ms: t0.elapsed().as_millis() as u64,
        error: None,
    }
}

fn build_hit_dto(doc: &JsonDocument, nid: u32, matched_in: &str) -> SearchHitDto {
    let n = &doc.arena.nodes[nid as usize];
    let byte_start = if n.kind == NodeKind::String {
        n.val_start.saturating_sub(1)
    } else {
        n.val_start
    };
    let (line, col) = doc.line_col(byte_start);
    let key = doc
        .node_key(nid)
        .map(|k| truncate_chars(&k, 60))
        .or_else(|| doc.node_index_in_parent(nid).map(|i| format!("[{}]", i)));

    SearchHitDto {
        node_id: nid,
        kind: n.kind,
        matched_in: matched_in.to_string(),
        key,
        preview: doc.node_preview(nid, 120),
        json_path: doc.json_path(nid),
        line,
        col,
        ancestor_ids: doc.ancestor_ids(nid),
    }
}

// ---------------- JSONPath Evaluator ----------------

#[derive(Debug, Clone)]
enum JpSegment {
    Field(String),
    Index(isize),
    Slice(Option<isize>, Option<isize>),
    Wildcard,
    RecursiveWildcard,
    RecursiveField(String),
    Filter(String),
}

fn parse_jsonpath(input: &str) -> Result<Vec<JpSegment>, String> {
    let s = input.trim();
    if s.is_empty() {
        return Err("Empty JSONPath".to_string());
    }
    let bytes = s.as_bytes();
    let mut i = 0;
    if bytes[0] == b'$' {
        i = 1;
    } else if bytes[0] != b'.' && bytes[0] != b'[' {
        // Convenience: allow `users[*].name` without leading `$.`
        return parse_jsonpath(&format!("$.{}", s));
    }

    let mut segs = Vec::new();
    while i < bytes.len() {
        if bytes[i] == b'.' {
            if i + 1 < bytes.len() && bytes[i + 1] == b'.' {
                i += 2;
                if i >= bytes.len() {
                    return Err("Trailing '..' in JSONPath".to_string());
                }
                if bytes[i] == b'*' {
                    i += 1;
                    segs.push(JpSegment::RecursiveWildcard);
                } else if bytes[i] == b'[' {
                    // `..[...]` -> recursive wildcard + bracket segment
                    segs.push(JpSegment::RecursiveWildcard);
                } else {
                    let start = i;
                    while i < bytes.len() && bytes[i] != b'.' && bytes[i] != b'[' {
                        i += 1;
                    }
                    let name = &s[start..i];
                    if name.is_empty() {
                        return Err("Empty recursive field name".to_string());
                    }
                    segs.push(JpSegment::RecursiveField(name.to_string()));
                }
            } else {
                i += 1;
                if i >= bytes.len() {
                    return Err("Trailing '.' in JSONPath".to_string());
                }
                if bytes[i] == b'*' {
                    i += 1;
                    segs.push(JpSegment::Wildcard);
                } else {
                    let start = i;
                    while i < bytes.len() && bytes[i] != b'.' && bytes[i] != b'[' {
                        i += 1;
                    }
                    let name = &s[start..i];
                    if name.is_empty() {
                        return Err("Empty field name after '.'".to_string());
                    }
                    segs.push(JpSegment::Field(name.to_string()));
                }
            }
        } else if bytes[i] == b'[' {
            i += 1;
            let mut depth = 1usize;
            let mut in_quote: Option<u8> = None;
            let content_start = i;
            while i < bytes.len() {
                let b = bytes[i];
                if let Some(q) = in_quote {
                    if b == b'\\' {
                        i += 2;
                        continue;
                    }
                    if b == q {
                        in_quote = None;
                    }
                } else {
                    match b {
                        b'\'' | b'"' => in_quote = Some(b),
                        b'[' => depth += 1,
                        b']' => {
                            depth -= 1;
                            if depth == 0 {
                                break;
                            }
                        }
                        _ => {}
                    }
                }
                i += 1;
            }
            if depth != 0 {
                return Err("Unclosed '[' in JSONPath".to_string());
            }
            let inner = s[content_start..i].trim();
            i += 1; // skip ']'

            if inner == "*" {
                segs.push(JpSegment::Wildcard);
            } else if inner.starts_with("?(") && inner.ends_with(')') {
                let expr = inner[2..inner.len() - 1].trim().to_string();
                segs.push(JpSegment::Filter(expr));
            } else if (inner.starts_with('\'') && inner.ends_with('\'') && inner.len() >= 2)
                || (inner.starts_with('"') && inner.ends_with('"') && inner.len() >= 2)
            {
                let name = &inner[1..inner.len() - 1];
                segs.push(JpSegment::Field(name.to_string()));
            } else if let Some(colon_pos) = inner.find(':') {
                let left = inner[..colon_pos].trim();
                let right = inner[colon_pos + 1..].trim();
                let start_idx = if left.is_empty() {
                    None
                } else {
                    Some(
                        left.parse::<isize>()
                            .map_err(|_| format!("Invalid slice start '{}'", left))?,
                    )
                };
                let end_idx = if right.is_empty() {
                    None
                } else {
                    Some(
                        right
                            .parse::<isize>()
                            .map_err(|_| format!("Invalid slice end '{}'", right))?,
                    )
                };
                segs.push(JpSegment::Slice(start_idx, end_idx));
            } else {
                let idx = inner
                    .parse::<isize>()
                    .map_err(|_| format!("Unsupported bracket expression '[{}]'", inner))?;
                segs.push(JpSegment::Index(idx));
            }
        } else {
            return Err(format!("Unexpected character '{}' in JSONPath", s[i..].chars().next().unwrap_or(' ')));
        }
    }

    Ok(segs)
}

fn execute_jsonpath_search(
    doc: &JsonDocument,
    req: &SearchRequest,
    t0: std::time::Instant,
) -> SearchResponseDto {
    let segs = match parse_jsonpath(&req.query) {
        Ok(s) => s,
        Err(e) => {
            return SearchResponseDto {
                total_matches: 0,
                offset: 0,
                matches: Vec::new(),
                search_ms: t0.elapsed().as_millis() as u64,
                error: Some(e),
            };
        }
    };

    let start_node = req.scope_node_id.unwrap_or(0);
    let mut current: Vec<u32> = vec![start_node];

    for seg in &segs {
        let mut next: Vec<u32> = Vec::new();
        for &nid in &current {
            let Some(n) = doc.node(nid) else {
                continue;
            };
            match seg {
                JpSegment::Field(name) => {
                    if n.kind == NodeKind::Object {
                        for &cid in doc.children_of(nid) {
                            if let Some(k) = doc.node_key(cid) {
                                if k.as_ref() == name {
                                    next.push(cid);
                                }
                            }
                        }
                    }
                }
                JpSegment::Index(idx) => {
                    if n.kind == NodeKind::Array {
                        let children = doc.children_of(nid);
                        let len = children.len() as isize;
                        let pos = if *idx < 0 { len + *idx } else { *idx };
                        if pos >= 0 && (pos as usize) < children.len() {
                            next.push(children[pos as usize]);
                        }
                    }
                }
                JpSegment::Slice(start_opt, end_opt) => {
                    if n.kind == NodeKind::Array {
                        let children = doc.children_of(nid);
                        let len = children.len() as isize;
                        let s = start_opt
                            .map(|v| if v < 0 { (len + v).max(0) } else { v.min(len) })
                            .unwrap_or(0) as usize;
                        let e = end_opt
                            .map(|v| if v < 0 { (len + v).max(0) } else { v.min(len) })
                            .unwrap_or(len) as usize;
                        if s < e {
                            next.extend_from_slice(&children[s..e]);
                        }
                    }
                }
                JpSegment::Wildcard => {
                    if matches!(n.kind, NodeKind::Object | NodeKind::Array) {
                        next.extend_from_slice(doc.children_of(nid));
                    }
                }
                JpSegment::RecursiveWildcard => {
                    let s = nid as usize;
                    let e = (s + n.subtree_count as usize).min(doc.arena.nodes.len());
                    for desc in s..e {
                        next.push(desc as u32);
                    }
                }
                JpSegment::RecursiveField(name) => {
                    let s = nid as usize;
                    let e = (s + n.subtree_count as usize).min(doc.arena.nodes.len());
                    for desc in (s + 1)..e {
                        if let Some(k) = doc.node_key(desc as u32) {
                            if k.as_ref() == name {
                                next.push(desc as u32);
                            }
                        }
                    }
                }
                JpSegment::Filter(expr) => {
                    if matches!(n.kind, NodeKind::Array | NodeKind::Object) {
                        let children = doc.children_of(nid);
                        for &cid in children {
                            if eval_filter_expr(doc, cid, expr) {
                                next.push(cid);
                            }
                        }
                    }
                }
            }
        }
        current = next;
        if current.is_empty() {
            break;
        }
    }

    let total_matches = current.len();
    let start = req.offset.min(total_matches);
    let end = (start + req.limit).min(total_matches);
    let matches = current[start..end]
        .iter()
        .map(|&nid| build_hit_dto(doc, nid, "jsonpath"))
        .collect();

    SearchResponseDto {
        total_matches,
        offset: start,
        matches,
        search_ms: t0.elapsed().as_millis() as u64,
        error: None,
    }
}

fn eval_filter_expr(doc: &JsonDocument, item_id: u32, expr: &str) -> bool {
    // Support logical OR (`||`) and AND (`&&`) outside quotes
    if let Some((lhs, rhs)) = split_logical(expr, "||") {
        return eval_filter_expr(doc, item_id, lhs) || eval_filter_expr(doc, item_id, rhs);
    }
    if let Some((lhs, rhs)) = split_logical(expr, "&&") {
        return eval_filter_expr(doc, item_id, lhs) && eval_filter_expr(doc, item_id, rhs);
    }

    let trimmed = expr.trim();
    if trimmed.starts_with('!') {
        return !eval_filter_expr(doc, item_id, &trimmed[1..]);
    }

    // Check binary comparison operators
    for op in ["==", "!=", ">=", "<=", "=~", ">", "<"] {
        if let Some((left, right)) = split_operator(trimmed, op) {
            let Some(val_id) = resolve_relative_path(doc, item_id, left.trim()) else {
                return op == "!=";
            };
            return compare_node_to_literal(doc, val_id, op, right.trim());
        }
    }

    // Existence check: `@.foo.bar`
    if trimmed.starts_with('@') {
        if let Some(val_id) = resolve_relative_path(doc, item_id, trimmed) {
            let n = &doc.arena.nodes[val_id as usize];
            return match n.kind {
                NodeKind::Null => false,
                NodeKind::Bool => &doc.bytes()[n.val_start as usize..n.val_end as usize] == b"true",
                _ => true,
            };
        }
        return false;
    }

    false
}

fn split_logical<'a>(s: &'a str, sep: &str) -> Option<(&'a str, &'a str)> {
    let bytes = s.as_bytes();
    let sep_b = sep.as_bytes();
    let mut in_quote: Option<u8> = None;
    let mut i = 0;
    while i + sep_b.len() <= bytes.len() {
        let b = bytes[i];
        if let Some(q) = in_quote {
            if b == b'\\' {
                i += 2;
                continue;
            }
            if b == q {
                in_quote = None;
            }
        } else if b == b'\'' || b == b'"' {
            in_quote = Some(b);
        } else if &bytes[i..i + sep_b.len()] == sep_b {
            return Some((&s[..i], &s[i + sep_b.len()..]));
        }
        i += 1;
    }
    None
}

fn split_operator<'a>(s: &'a str, op: &str) -> Option<(&'a str, &'a str)> {
    let bytes = s.as_bytes();
    let op_b = op.as_bytes();
    let mut in_quote: Option<u8> = None;
    let mut i = 0;
    while i + op_b.len() <= bytes.len() {
        let b = bytes[i];
        if let Some(q) = in_quote {
            if b == b'\\' {
                i += 2;
                continue;
            }
            if b == q {
                in_quote = None;
            }
        } else if b == b'\'' || b == b'"' {
            in_quote = Some(b);
        } else if &bytes[i..i + op_b.len()] == op_b {
            return Some((&s[..i], &s[i + op_b.len()..]));
        }
        i += 1;
    }
    None
}

fn resolve_relative_path(doc: &JsonDocument, base_id: u32, path: &str) -> Option<u32> {
    let p = path.trim();
    if p == "@" {
        return Some(base_id);
    }
    let rest = p.strip_prefix('@')?;
    let mut cur = base_id;
    let mut rem = rest;
    while !rem.is_empty() {
        if let Some(after_dot) = rem.strip_prefix('.') {
            let end = after_dot.find(['.', '[']).unwrap_or(after_dot.len());
            let key = &after_dot[..end];
            rem = &after_dot[end..];
            let n = doc.node(cur)?;
            if n.kind != NodeKind::Object {
                return None;
            }
            let mut found = None;
            for &cid in doc.children_of(cur) {
                if let Some(k) = doc.node_key(cid) {
                    if k.as_ref() == key {
                        found = Some(cid);
                        break;
                    }
                }
            }
            cur = found?;
        } else if let Some(after_br) = rem.strip_prefix('[') {
            let close = after_br.find(']')?;
            let inner = after_br[..close].trim();
            rem = &after_br[close + 1..];
            if (inner.starts_with('\'') && inner.ends_with('\''))
                || (inner.starts_with('"') && inner.ends_with('"'))
            {
                let key = &inner[1..inner.len() - 1];
                let mut found = None;
                for &cid in doc.children_of(cur) {
                    if let Some(k) = doc.node_key(cid) {
                        if k.as_ref() == key {
                            found = Some(cid);
                            break;
                        }
                    }
                }
                cur = found?;
            } else {
                let idx = inner.parse::<usize>().ok()?;
                let children = doc.children_of(cur);
                cur = *children.get(idx)?;
            }
        } else {
            return None;
        }
    }
    Some(cur)
}

fn compare_node_to_literal(doc: &JsonDocument, val_id: u32, op: &str, rhs: &str) -> bool {
    let n = &doc.arena.nodes[val_id as usize];
    if op == "=~" {
        // Regex literal `/pattern/i`
        let (pattern, ci) = if let Some(stripped) = rhs.strip_prefix('/') {
            if let Some(last_slash) = stripped.rfind('/') {
                let pat = &stripped[..last_slash];
                let flags = &stripped[last_slash + 1..];
                (pat, flags.contains('i'))
            } else {
                (rhs, false)
            }
        } else {
            (rhs, false)
        };
        let Ok(re) = RegexBuilder::new(pattern).case_insensitive(ci).build() else {
            return false;
        };
        let text = match n.kind {
            NodeKind::String => doc.node_str_value(val_id).into_owned(),
            _ => String::from_utf8_lossy(&doc.bytes()[n.val_start as usize..n.val_end as usize])
                .into_owned(),
        };
        return re.is_match(&text);
    }

    let unquoted_rhs = if (rhs.starts_with('"') && rhs.ends_with('"') && rhs.len() >= 2)
        || (rhs.starts_with('\'') && rhs.ends_with('\'') && rhs.len() >= 2)
    {
        Some(&rhs[1..rhs.len() - 1])
    } else {
        None
    };

    match n.kind {
        NodeKind::Number => {
            let s = String::from_utf8_lossy(&doc.bytes()[n.val_start as usize..n.val_end as usize]);
            let Ok(a) = s.parse::<f64>() else {
                return false;
            };
            let Ok(b) = unquoted_rhs.unwrap_or(rhs).parse::<f64>() else {
                return op == "!=";
            };
            match op {
                "==" => (a - b).abs() < f64::EPSILON,
                "!=" => (a - b).abs() >= f64::EPSILON,
                ">" => a > b,
                "<" => a < b,
                ">=" => a >= b,
                "<=" => a <= b,
                _ => false,
            }
        }
        NodeKind::Bool => {
            let s = String::from_utf8_lossy(&doc.bytes()[n.val_start as usize..n.val_end as usize]);
            let r = unquoted_rhs.unwrap_or(rhs);
            match op {
                "==" => s == r,
                "!=" => s != r,
                _ => false,
            }
        }
        NodeKind::Null => {
            let r = unquoted_rhs.unwrap_or(rhs);
            match op {
                "==" => r == "null",
                "!=" => r != "null",
                _ => false,
            }
        }
        NodeKind::String => {
            let s = doc.node_str_value(val_id);
            let r = unquoted_rhs.unwrap_or(rhs);
            match op {
                "==" => s.as_ref() == r,
                "!=" => s.as_ref() != r,
                ">" => s.as_ref() > r,
                "<" => s.as_ref() < r,
                ">=" => s.as_ref() >= r,
                "<=" => s.as_ref() <= r,
                _ => false,
            }
        }
        _ => op == "!=",
    }
}
