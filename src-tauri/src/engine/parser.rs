use std::borrow::Cow;
use thiserror::Error;

#[derive(Error, Debug)]
pub enum ParseError {
    #[error("Empty input")]
    Empty,
    #[error("Syntax error at line {line}, column {col}: {msg}")]
    Syntax { line: usize, col: usize, msg: String },
    #[error("File is too large (> 4B nodes)")]
    TooManyNodes,
    #[error("IO error: {0}")]
    Io(#[from] std::io::Error),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NodeKind {
    Object,
    Array,
    String,
    Number,
    Bool,
    Null,
}

pub const FLAG_KEY_ESCAPED: u8 = 1 << 0;
pub const FLAG_VAL_ESCAPED: u8 = 1 << 1;
pub const FLAG_VIRTUAL_ROOT: u8 = 1 << 2;

#[derive(Debug, Clone, Copy)]
pub struct Node {
    pub parent: u32,
    pub depth: u16,
    pub kind: NodeKind,
    pub flags: u8,
    pub key_start: u64,
    pub key_end: u64,
    pub val_start: u64,
    pub val_end: u64,
    pub child_start: u32,
    pub child_count: u32,
    pub subtree_count: u32,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentStats {
    pub byte_size: u64,
    pub total_nodes: u32,
    pub max_depth: u16,
    pub object_count: u32,
    pub array_count: u32,
    pub string_count: u32,
    pub number_count: u32,
    pub bool_count: u32,
    pub null_count: u32,
    pub line_count: usize,
    pub parse_ms: u64,
    pub format: String,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TableCandidate {
    pub node_id: u32,
    pub path: String,
    pub label: String,
    pub row_count: u32,
    pub kind: NodeKind,
    pub sample_columns: Vec<String>,
}

#[derive(Debug)]
pub struct ParsedArena {
    pub nodes: Vec<Node>,
    pub children: Vec<u32>,
    pub line_offsets: Vec<u64>,
    pub stats: DocumentStats,
    pub is_ndjson: bool,
}

/// Unescapes a JSON string slice (without surrounding quotes) on demand.
pub fn decode_json_string<'a>(raw: &'a [u8], has_escapes: bool) -> Cow<'a, str> {
    if !has_escapes {
        return String::from_utf8_lossy(raw);
    }

    let mut out = String::with_capacity(raw.len());
    let mut i = 0;
    while i < raw.len() {
        if raw[i] != b'\\' {
            // Copy contiguous unescaped UTF-8 chunk
            let start = i;
            i += 1;
            while i < raw.len() && raw[i] != b'\\' {
                i += 1;
            }
            out.push_str(&String::from_utf8_lossy(&raw[start..i]));
            continue;
        }
        i += 1; // skip '\'
        if i >= raw.len() {
            break;
        }
        match raw[i] {
            b'"' => {
                out.push('"');
                i += 1;
            }
            b'\\' => {
                out.push('\\');
                i += 1;
            }
            b'/' => {
                out.push('/');
                i += 1;
            }
            b'b' => {
                out.push('\u{0008}');
                i += 1;
            }
            b'f' => {
                out.push('\u{000C}');
                i += 1;
            }
            b'n' => {
                out.push('\n');
                i += 1;
            }
            b'r' => {
                out.push('\r');
                i += 1;
            }
            b't' => {
                out.push('\t');
                i += 1;
            }
            b'u' => {
                i += 1;
                if i + 4 <= raw.len() {
                    if let Some(code1) = parse_hex4(&raw[i..i + 4]) {
                        i += 4;
                        // Check surrogate pair
                        if (0xD800..=0xDBFF).contains(&code1)
                            && i + 6 <= raw.len()
                            && raw[i] == b'\\'
                            && raw[i + 1] == b'u'
                        {
                            if let Some(code2) = parse_hex4(&raw[i + 2..i + 6]) {
                                if (0xDC00..=0xDFFF).contains(&code2) {
                                    let combined = 0x10000
                                        + (((code1 as u32 - 0xD800) << 10)
                                            | (code2 as u32 - 0xDC00));
                                    if let Some(ch) = char::from_u32(combined) {
                                        out.push(ch);
                                        i += 6;
                                        continue;
                                    }
                                }
                            }
                        }
                        if let Some(ch) = char::from_u32(code1 as u32) {
                            out.push(ch);
                        } else {
                            out.push('\u{FFFD}');
                        }
                    } else {
                        out.push_str("\\u");
                    }
                } else {
                    out.push_str("\\u");
                }
            }
            other => {
                out.push(other as char);
                i += 1;
            }
        }
    }
    Cow::Owned(out)
}

#[inline]
fn parse_hex4(bytes: &[u8]) -> Option<u16> {
    let mut val: u16 = 0;
    for &b in bytes {
        let d = match b {
            b'0'..=b'9' => (b - b'0') as u16,
            b'a'..=b'f' => (b - b'a' + 10) as u16,
            b'A'..=b'F' => (b - b'A' + 10) as u16,
            _ => return None,
        };
        val = (val << 4) | d;
    }
    Some(val)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ContainerExpect {
    ObjectFirstOrEnd,
    ObjectKey,
    ObjectColon,
    ObjectValue,
    ObjectCommaOrEnd,
    ArrayFirstOrEnd,
    ArrayValue,
    ArrayCommaOrEnd,
}

struct Frame {
    node_id: u32,
    expect: ContainerExpect,
    pending_key: Option<(u64, u64, bool)>,
}

struct Scanner<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> Scanner<'a> {
    #[inline]
    fn new(bytes: &'a [u8]) -> Self {
        let mut pos = 0;
        // Skip UTF-8 BOM if present
        if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
            pos = 3;
        }
        Self { bytes, pos }
    }

    #[inline]
    fn skip_ws(&mut self) {
        while self.pos < self.bytes.len() {
            match self.bytes[self.pos] {
                b' ' | b'\n' | b'\r' | b'\t' => self.pos += 1,
                _ => break,
            }
        }
    }

    #[inline]
    fn line_col_at(&self, offset: usize) -> (usize, usize) {
        let target = offset.min(self.bytes.len());
        let mut line = 1usize;
        let mut last_nl = 0usize;
        for (idx, &b) in self.bytes[..target].iter().enumerate() {
            if b == b'\n' {
                line += 1;
                last_nl = idx + 1;
            }
        }
        (line, target - last_nl + 1)
    }

    fn err(&self, offset: usize, msg: impl Into<String>) -> ParseError {
        let (line, col) = self.line_col_at(offset);
        ParseError::Syntax {
            line,
            col,
            msg: msg.into(),
        }
    }

    /// Scans a JSON string starting at opening quote `"` and returns `(inner_start, inner_end, has_escapes)`.
    #[inline]
    fn scan_string(&mut self) -> Result<(u64, u64, bool), ParseError> {
        let start_quote = self.pos;
        if self.pos >= self.bytes.len() || self.bytes[self.pos] != b'"' {
            return Err(self.err(self.pos, "Expected '\"'"));
        }
        self.pos += 1;
        let inner_start = self.pos as u64;
        let mut has_escapes = false;

        while self.pos < self.bytes.len() {
            let b = self.bytes[self.pos];
            if b == b'"' {
                let inner_end = self.pos as u64;
                self.pos += 1;
                return Ok((inner_start, inner_end, has_escapes));
            }
            if b == b'\\' {
                has_escapes = true;
                self.pos += 1;
                if self.pos >= self.bytes.len() {
                    return Err(self.err(start_quote, "Unterminated escape sequence in string"));
                }
                match self.bytes[self.pos] {
                    b'"' | b'\\' | b'/' | b'b' | b'f' | b'n' | b'r' | b't' => {
                        self.pos += 1;
                    }
                    b'u' => {
                        self.pos += 1;
                        if self.pos + 4 > self.bytes.len()
                            || !self.bytes[self.pos..self.pos + 4]
                                .iter()
                                .all(|c| c.is_ascii_hexdigit())
                        {
                            return Err(self.err(self.pos, "Invalid \\uXXXX unicode escape"));
                        }
                        self.pos += 4;
                    }
                    _ => {
                        return Err(self.err(self.pos, "Invalid escape character in string"));
                    }
                }
                continue;
            }
            if b < 0x20 {
                return Err(self.err(self.pos, "Unescaped control character in string"));
            }
            self.pos += 1;
        }
        Err(self.err(start_quote, "Unterminated string"))
    }

    #[inline]
    fn scan_number(&mut self) -> Result<(u64, u64), ParseError> {
        let start = self.pos;
        if self.pos < self.bytes.len() && self.bytes[self.pos] == b'-' {
            self.pos += 1;
        }
        if self.pos >= self.bytes.len() {
            return Err(self.err(start, "Invalid number"));
        }
        if self.bytes[self.pos] == b'0' {
            self.pos += 1;
        } else if self.bytes[self.pos].is_ascii_digit() {
            while self.pos < self.bytes.len() && self.bytes[self.pos].is_ascii_digit() {
                self.pos += 1;
            }
        } else {
            return Err(self.err(start, "Invalid number"));
        }

        if self.pos < self.bytes.len() && self.bytes[self.pos] == b'.' {
            self.pos += 1;
            if self.pos >= self.bytes.len() || !self.bytes[self.pos].is_ascii_digit() {
                return Err(self.err(self.pos, "Expected digit after decimal point"));
            }
            while self.pos < self.bytes.len() && self.bytes[self.pos].is_ascii_digit() {
                self.pos += 1;
            }
        }

        if self.pos < self.bytes.len()
            && (self.bytes[self.pos] == b'e' || self.bytes[self.pos] == b'E')
        {
            self.pos += 1;
            if self.pos < self.bytes.len()
                && (self.bytes[self.pos] == b'+' || self.bytes[self.pos] == b'-')
            {
                self.pos += 1;
            }
            if self.pos >= self.bytes.len() || !self.bytes[self.pos].is_ascii_digit() {
                return Err(self.err(self.pos, "Expected digit in exponent"));
            }
            while self.pos < self.bytes.len() && self.bytes[self.pos].is_ascii_digit() {
                self.pos += 1;
            }
        }

        Ok((start as u64, self.pos as u64))
    }

    #[inline]
    fn scan_literal(&mut self, expected: &[u8]) -> Result<(u64, u64), ParseError> {
        let start = self.pos;
        if self.pos + expected.len() > self.bytes.len()
            || &self.bytes[self.pos..self.pos + expected.len()] != expected
        {
            return Err(self.err(
                start,
                format!("Expected '{}'", String::from_utf8_lossy(expected)),
            ));
        }
        self.pos += expected.len();
        Ok((start as u64, self.pos as u64))
    }
}

pub fn parse_json_bytes(bytes: &[u8]) -> Result<ParsedArena, ParseError> {
    let t0 = std::time::Instant::now();
    let mut scanner = Scanner::new(bytes);
    scanner.skip_ws();
    if scanner.pos >= bytes.len() {
        return Err(ParseError::Empty);
    }

    // Heuristic capacity: ~1 node per 28 bytes for typical structured JSON
    let est_nodes = (bytes.len() / 28).clamp(64, 8_000_000);
    let mut nodes: Vec<Node> = Vec::with_capacity(est_nodes);

    let mut object_count = 0u32;
    let mut array_count = 0u32;
    let mut string_count = 0u32;
    let mut number_count = 0u32;
    let mut bool_count = 0u32;
    let mut null_count = 0u32;
    let mut max_depth = 0u16;

    // Parse a single root value, and if more valid JSON values follow, upgrade to NDJSON!
    let mut is_ndjson = false;
    let mut top_level_roots: Vec<u32> = Vec::new();

    loop {
        scanner.skip_ws();
        if scanner.pos >= bytes.len() {
            break;
        }

        // First value must succeed; subsequent values mean NDJSON unless syntax fails
        let root_id = parse_single_value(
            &mut scanner,
            &mut nodes,
            u32::MAX,
            0,
            None,
            &mut object_count,
            &mut array_count,
            &mut string_count,
            &mut number_count,
            &mut bool_count,
            &mut null_count,
            &mut max_depth,
        )?;
        top_level_roots.push(root_id);

        scanner.skip_ws();
        if scanner.pos >= bytes.len() {
            break;
        }
        // Multiple top-level JSON values -> treat as NDJSON stream
        is_ndjson = true;
    }

    if top_level_roots.is_empty() {
        return Err(ParseError::Empty);
    }

    if is_ndjson && top_level_roots.len() > 1 {
        // Insert virtual root array at index 0 by placing it at the end or shifting?
        // Better: shift or construct virtual root at index 0? Wait: shifting millions of nodes is costly.
        // Instead, we can build `children` CSR directly with virtual root!
        // Let's keep root always at node 0: if NDJSON is likely (wait: we can pre-shift or reserve slot 0? No, just check if we can put virtual root at end or swap? No, node 0 being root is super convenient for UI!).
        // Even cleaner: pre-check if there's a second line starting a new value? No, just shift parent indices by +1 only when `is_ndjson` happens (NDJSON root shift is rare or still O(N) memcpy which for 1M nodes is ~3ms!).
        let total = nodes.len();
        if total + 1 >= u32::MAX as usize {
            return Err(ParseError::TooManyNodes);
        }
        // Shift all nodes right by 1, bump `parent` and `depth`
        nodes.reserve(1);
        nodes.insert(
            0,
            Node {
                parent: u32::MAX,
                depth: 0,
                kind: NodeKind::Array,
                flags: FLAG_VIRTUAL_ROOT,
                key_start: u64::MAX,
                key_end: u64::MAX,
                val_start: 0,
                val_end: bytes.len() as u64,
                child_start: 0,
                child_count: top_level_roots.len() as u32,
                subtree_count: 1,
            },
        );
        for n in &mut nodes[1..] {
            n.depth = n.depth.saturating_add(1);
            if n.parent == u32::MAX {
                n.parent = 0;
            } else {
                n.parent += 1;
            }
        }
        array_count += 1;
        max_depth = max_depth.saturating_add(1);
    }

    // Build CSR children array and subtree_count in two linear passes
    let node_len = nodes.len();
    let mut children = vec![0u32; node_len.saturating_sub(1)];
    let mut cursor = 0u32;
    for n in &mut nodes {
        n.child_start = cursor;
        cursor += n.child_count;
    }

    let mut write_cursors: Vec<u32> = nodes.iter().map(|n| n.child_start).collect();
    for idx in 1..node_len {
        let p = nodes[idx].parent as usize;
        let pos = write_cursors[p] as usize;
        children[pos] = idx as u32;
        write_cursors[p] += 1;
    }

    // Compute subtree_count bottom-up (reverse node index order guarantees children come after parents!)
    for idx in (0..node_len).rev() {
        let count = nodes[idx].subtree_count;
        let p = nodes[idx].parent;
        if p != u32::MAX {
            nodes[p as usize].subtree_count += count;
        }
    }

    // Build line offsets index for O(log N) line:col lookup
    let mut line_offsets = Vec::with_capacity(bytes.len() / 40 + 16);
    line_offsets.push(0u64);
    for (i, &b) in bytes.iter().enumerate() {
        if b == b'\n' {
            line_offsets.push((i + 1) as u64);
        }
    }

    let parse_ms = t0.elapsed().as_millis() as u64;
    let stats = DocumentStats {
        byte_size: bytes.len() as u64,
        total_nodes: node_len as u32,
        max_depth,
        object_count,
        array_count,
        string_count,
        number_count,
        bool_count,
        null_count,
        line_count: line_offsets.len(),
        parse_ms,
        format: if is_ndjson {
            "NDJSON".to_string()
        } else {
            "JSON".to_string()
        },
    };

    Ok(ParsedArena {
        nodes,
        children,
        line_offsets,
        stats,
        is_ndjson,
    })
}

#[allow(clippy::too_many_arguments)]
fn parse_single_value(
    scanner: &mut Scanner<'_>,
    nodes: &mut Vec<Node>,
    initial_parent: u32,
    initial_depth: u16,
    initial_key: Option<(u64, u64, bool)>,
    object_count: &mut u32,
    array_count: &mut u32,
    string_count: &mut u32,
    number_count: &mut u32,
    bool_count: &mut u32,
    null_count: &mut u32,
    max_depth: &mut u16,
) -> Result<u32, ParseError> {
    let mut stack: Vec<Frame> = Vec::with_capacity(64);
    let root_id;

    // Helper closure-like macro or inline function to push a node
    let push_node = |nodes: &mut Vec<Node>,
                     parent: u32,
                     depth: u16,
                     kind: NodeKind,
                     flags: u8,
                     key: Option<(u64, u64, bool)>,
                     val_start: u64,
                     val_end: u64,
                     max_depth: &mut u16|
     -> Result<u32, ParseError> {
        if nodes.len() >= (u32::MAX as usize - 2) {
            return Err(ParseError::TooManyNodes);
        }
        let id = nodes.len() as u32;
        if depth > *max_depth {
            *max_depth = depth;
        }
        let (key_start, key_end, key_flag) = match key {
            Some((ks, ke, esc)) => (ks, ke, if esc { FLAG_KEY_ESCAPED } else { 0 }),
            None => (u64::MAX, u64::MAX, 0),
        };
        nodes.push(Node {
            parent,
            depth,
            kind,
            flags: flags | key_flag,
            key_start,
            key_end,
            val_start,
            val_end,
            child_start: 0,
            child_count: 0,
            subtree_count: 1,
        });
        if parent != u32::MAX {
            nodes[parent as usize].child_count += 1;
        }
        Ok(id)
    };

    // Parse root value first
    {
        scanner.skip_ws();
        if scanner.pos >= scanner.bytes.len() {
            return Err(scanner.err(scanner.pos, "Unexpected end of input"));
        }
        let b = scanner.bytes[scanner.pos];
        match b {
            b'{' => {
                let start = scanner.pos as u64;
                scanner.pos += 1;
                *object_count += 1;
                let id = push_node(
                    nodes,
                    initial_parent,
                    initial_depth,
                    NodeKind::Object,
                    0,
                    initial_key,
                    start,
                    start + 1,
                    max_depth,
                )?;
                root_id = id;
                stack.push(Frame {
                    node_id: id,
                    expect: ContainerExpect::ObjectFirstOrEnd,
                    pending_key: None,
                });
            }
            b'[' => {
                let start = scanner.pos as u64;
                scanner.pos += 1;
                *array_count += 1;
                let id = push_node(
                    nodes,
                    initial_parent,
                    initial_depth,
                    NodeKind::Array,
                    0,
                    initial_key,
                    start,
                    start + 1,
                    max_depth,
                )?;
                root_id = id;
                stack.push(Frame {
                    node_id: id,
                    expect: ContainerExpect::ArrayFirstOrEnd,
                    pending_key: None,
                });
            }
            b'"' => {
                let (vs, ve, esc) = scanner.scan_string()?;
                *string_count += 1;
                let id = push_node(
                    nodes,
                    initial_parent,
                    initial_depth,
                    NodeKind::String,
                    if esc { FLAG_VAL_ESCAPED } else { 0 },
                    initial_key,
                    vs,
                    ve,
                    max_depth,
                )?;
                return Ok(id);
            }
            b't' => {
                let (vs, ve) = scanner.scan_literal(b"true")?;
                *bool_count += 1;
                return push_node(
                    nodes,
                    initial_parent,
                    initial_depth,
                    NodeKind::Bool,
                    0,
                    initial_key,
                    vs,
                    ve,
                    max_depth,
                );
            }
            b'f' => {
                let (vs, ve) = scanner.scan_literal(b"false")?;
                *bool_count += 1;
                return push_node(
                    nodes,
                    initial_parent,
                    initial_depth,
                    NodeKind::Bool,
                    0,
                    initial_key,
                    vs,
                    ve,
                    max_depth,
                );
            }
            b'n' => {
                let (vs, ve) = scanner.scan_literal(b"null")?;
                *null_count += 1;
                return push_node(
                    nodes,
                    initial_parent,
                    initial_depth,
                    NodeKind::Null,
                    0,
                    initial_key,
                    vs,
                    ve,
                    max_depth,
                );
            }
            b'-' | b'0'..=b'9' => {
                let (vs, ve) = scanner.scan_number()?;
                *number_count += 1;
                return push_node(
                    nodes,
                    initial_parent,
                    initial_depth,
                    NodeKind::Number,
                    0,
                    initial_key,
                    vs,
                    ve,
                    max_depth,
                );
            }
            _ => {
                return Err(scanner.err(scanner.pos, "Unexpected character while expecting JSON value"));
            }
        }
    }

    while let Some(top) = stack.last_mut() {
        scanner.skip_ws();
        if scanner.pos >= scanner.bytes.len() {
            return Err(scanner.err(scanner.pos, "Unexpected end of JSON input"));
        }
        let b = scanner.bytes[scanner.pos];
        let parent_id = top.node_id;
        let child_depth = nodes[parent_id as usize].depth.saturating_add(1);

        match top.expect {
            ContainerExpect::ObjectFirstOrEnd => {
                if b == b'}' {
                    scanner.pos += 1;
                    nodes[parent_id as usize].val_end = scanner.pos as u64;
                    stack.pop();
                    if let Some(prev) = stack.last_mut() {
                        prev.expect = match prev.expect {
                            ContainerExpect::ObjectValue => ContainerExpect::ObjectCommaOrEnd,
                            ContainerExpect::ArrayValue => ContainerExpect::ArrayCommaOrEnd,
                            other => other,
                        };
                    }
                    continue;
                }
                let key = scanner.scan_string()?;
                top.pending_key = Some(key);
                top.expect = ContainerExpect::ObjectColon;
            }
            ContainerExpect::ObjectKey => {
                let key = scanner.scan_string()?;
                top.pending_key = Some(key);
                top.expect = ContainerExpect::ObjectColon;
            }
            ContainerExpect::ObjectColon => {
                if b != b':' {
                    return Err(scanner.err(scanner.pos, "Expected ':' after object key"));
                }
                scanner.pos += 1;
                top.expect = ContainerExpect::ObjectValue;
            }
            ContainerExpect::ObjectCommaOrEnd => {
                if b == b',' {
                    scanner.pos += 1;
                    top.expect = ContainerExpect::ObjectKey;
                } else if b == b'}' {
                    scanner.pos += 1;
                    nodes[parent_id as usize].val_end = scanner.pos as u64;
                    stack.pop();
                    if let Some(prev) = stack.last_mut() {
                        prev.expect = match prev.expect {
                            ContainerExpect::ObjectValue => ContainerExpect::ObjectCommaOrEnd,
                            ContainerExpect::ArrayValue => ContainerExpect::ArrayCommaOrEnd,
                            other => other,
                        };
                    }
                } else {
                    return Err(scanner.err(scanner.pos, "Expected ',' or '}' in object"));
                }
            }
            ContainerExpect::ArrayFirstOrEnd => {
                if b == b']' {
                    scanner.pos += 1;
                    nodes[parent_id as usize].val_end = scanner.pos as u64;
                    stack.pop();
                    if let Some(prev) = stack.last_mut() {
                        prev.expect = match prev.expect {
                            ContainerExpect::ObjectValue => ContainerExpect::ObjectCommaOrEnd,
                            ContainerExpect::ArrayValue => ContainerExpect::ArrayCommaOrEnd,
                            other => other,
                        };
                    }
                    continue;
                }
                top.expect = ContainerExpect::ArrayValue;
            }
            ContainerExpect::ArrayCommaOrEnd => {
                if b == b',' {
                    scanner.pos += 1;
                    top.expect = ContainerExpect::ArrayValue;
                } else if b == b']' {
                    scanner.pos += 1;
                    nodes[parent_id as usize].val_end = scanner.pos as u64;
                    stack.pop();
                    if let Some(prev) = stack.last_mut() {
                        prev.expect = match prev.expect {
                            ContainerExpect::ObjectValue => ContainerExpect::ObjectCommaOrEnd,
                            ContainerExpect::ArrayValue => ContainerExpect::ArrayCommaOrEnd,
                            other => other,
                        };
                    }
                } else {
                    return Err(scanner.err(scanner.pos, "Expected ',' or ']' in array"));
                }
            }
            ContainerExpect::ObjectValue | ContainerExpect::ArrayValue => {
                let pending_key = top.pending_key.take();
                let is_obj_val = top.expect == ContainerExpect::ObjectValue;
                match b {
                    b'{' => {
                        let start = scanner.pos as u64;
                        scanner.pos += 1;
                        *object_count += 1;
                        let id = push_node(
                            nodes,
                            parent_id,
                            child_depth,
                            NodeKind::Object,
                            0,
                            pending_key,
                            start,
                            start + 1,
                            max_depth,
                        )?;
                        stack.push(Frame {
                            node_id: id,
                            expect: ContainerExpect::ObjectFirstOrEnd,
                            pending_key: None,
                        });
                    }
                    b'[' => {
                        let start = scanner.pos as u64;
                        scanner.pos += 1;
                        *array_count += 1;
                        let id = push_node(
                            nodes,
                            parent_id,
                            child_depth,
                            NodeKind::Array,
                            0,
                            pending_key,
                            start,
                            start + 1,
                            max_depth,
                        )?;
                        stack.push(Frame {
                            node_id: id,
                            expect: ContainerExpect::ArrayFirstOrEnd,
                            pending_key: None,
                        });
                    }
                    b'"' => {
                        let (vs, ve, esc) = scanner.scan_string()?;
                        *string_count += 1;
                        push_node(
                            nodes,
                            parent_id,
                            child_depth,
                            NodeKind::String,
                            if esc { FLAG_VAL_ESCAPED } else { 0 },
                            pending_key,
                            vs,
                            ve,
                            max_depth,
                        )?;
                        top.expect = if is_obj_val {
                            ContainerExpect::ObjectCommaOrEnd
                        } else {
                            ContainerExpect::ArrayCommaOrEnd
                        };
                    }
                    b't' => {
                        let (vs, ve) = scanner.scan_literal(b"true")?;
                        *bool_count += 1;
                        push_node(
                            nodes,
                            parent_id,
                            child_depth,
                            NodeKind::Bool,
                            0,
                            pending_key,
                            vs,
                            ve,
                            max_depth,
                        )?;
                        top.expect = if is_obj_val {
                            ContainerExpect::ObjectCommaOrEnd
                        } else {
                            ContainerExpect::ArrayCommaOrEnd
                        };
                    }
                    b'f' => {
                        let (vs, ve) = scanner.scan_literal(b"false")?;
                        *bool_count += 1;
                        push_node(
                            nodes,
                            parent_id,
                            child_depth,
                            NodeKind::Bool,
                            0,
                            pending_key,
                            vs,
                            ve,
                            max_depth,
                        )?;
                        top.expect = if is_obj_val {
                            ContainerExpect::ObjectCommaOrEnd
                        } else {
                            ContainerExpect::ArrayCommaOrEnd
                        };
                    }
                    b'n' => {
                        let (vs, ve) = scanner.scan_literal(b"null")?;
                        *null_count += 1;
                        push_node(
                            nodes,
                            parent_id,
                            child_depth,
                            NodeKind::Null,
                            0,
                            pending_key,
                            vs,
                            ve,
                            max_depth,
                        )?;
                        top.expect = if is_obj_val {
                            ContainerExpect::ObjectCommaOrEnd
                        } else {
                            ContainerExpect::ArrayCommaOrEnd
                        };
                    }
                    b'-' | b'0'..=b'9' => {
                        let (vs, ve) = scanner.scan_number()?;
                        *number_count += 1;
                        push_node(
                            nodes,
                            parent_id,
                            child_depth,
                            NodeKind::Number,
                            0,
                            pending_key,
                            vs,
                            ve,
                            max_depth,
                        )?;
                        top.expect = if is_obj_val {
                            ContainerExpect::ObjectCommaOrEnd
                        } else {
                            ContainerExpect::ArrayCommaOrEnd
                        };
                    }
                    _ => {
                        return Err(scanner.err(scanner.pos, "Unexpected token while parsing value"));
                    }
                }
            }
        }
    }

    Ok(root_id)
}
