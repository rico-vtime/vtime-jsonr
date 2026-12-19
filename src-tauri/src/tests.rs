use crate::engine::document::JsonDocument;
use crate::engine::parser::{parse_json_bytes, NodeKind, ParseError};
use crate::engine::search::{execute_search, SearchRequest};
use crate::engine::table::{query_table, ColumnFilter, TableQuery};

#[test]
fn test_parse_nested_and_escapes() {
    let raw = r#"{
        "greeting": "hello \"world\" \uD83D\uDE00",
        "nums": [1, -2.5e3, 0, true, false, null],
        "emptyObj": {},
        "emptyArr": []
    }"#;
    let doc = JsonDocument::from_text("t1".into(), "test.json".into(), raw.into()).unwrap();
    assert_eq!(doc.arena.stats.format, "JSON");
    assert_eq!(doc.arena.stats.object_count, 2);
    assert_eq!(doc.arena.stats.array_count, 2);
    assert_eq!(doc.arena.stats.total_nodes, 11);

    let root_children = doc.children_of(0);
    assert_eq!(root_children.len(), 4);
    assert_eq!(doc.node_key(root_children[0]).unwrap(), "greeting");
    assert_eq!(doc.node_str_value(root_children[0]), "hello \"world\" 😀");
    assert_eq!(doc.json_path(root_children[0]), "$.greeting");

    let nums_children = doc.children_of(root_children[1]);
    assert_eq!(nums_children.len(), 6);
    assert_eq!(doc.json_path(nums_children[2]), "$.nums[2]");
    assert_eq!(doc.json_pointer(nums_children[2]), "/nums/2");
}

#[test]
fn test_parse_ndjson_auto_detection() {
    let raw = "{\"id\":1,\"name\":\"alice\"}\n{\"id\":2,\"name\":\"bob\"}\n{\"id\":3,\"name\":\"carol\"}\n";
    let doc = JsonDocument::from_text("t2".into(), "logs.ndjson".into(), raw.into()).unwrap();
    assert!(doc.arena.is_ndjson);
    assert_eq!(doc.arena.stats.format, "NDJSON");
    assert_eq!(doc.arena.nodes[0].kind, NodeKind::Array);
    assert_eq!(doc.arena.nodes[0].child_count, 3);
    assert_eq!(doc.arena.nodes[0].subtree_count, doc.arena.nodes.len() as u32);
}

#[test]
fn test_syntax_error_line_col() {
    let raw = "{\n  \"a\": 1,\n  \"b\": [1, 2, ]\n}";
    let err = parse_json_bytes(raw.as_bytes()).unwrap_err();
    match err {
        ParseError::Syntax { line, col, .. } => {
            assert_eq!(line, 3);
            assert!(col >= 12);
        }
        other => panic!("Unexpected error: {:?}", other),
    }
}

#[test]
fn test_table_flatten_filter_sort() {
    let raw = r#"{
        "users": [
            {"id": 10, "profile": {"name": "Zed", "score": 88.5}},
            {"id": 2, "profile": {"name": "Alice", "score": 95.0}},
            {"id": 5, "profile": {"name": "Bob", "score": 72.0}}
        ]
    }"#;
    let doc = JsonDocument::from_text("t3".into(), "users.json".into(), raw.into()).unwrap();
    let users_id = doc.children_of(0)[0];

    let page = query_table(
        &doc,
        &TableQuery {
            node_id: users_id,
            flatten_depth: 2,
            global_filter: None,
            column_filters: vec![ColumnFilter {
                column: "profile.score".into(),
                op: "gte".into(),
                value: "80".into(),
            }],
            sort_by: Some("id".into()),
            sort_desc: false,
            offset: 0,
            limit: 50,
        },
    )
    .unwrap();

    assert_eq!(page.total_rows, 3);
    assert_eq!(page.filtered_rows, 2);
    assert_eq!(page.columns.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(), vec![
        "id",
        "profile.name",
        "profile.score"
    ]);
    assert_eq!(page.rows[0].cells[0].as_ref().unwrap().text, "2");
    assert_eq!(page.rows[1].cells[0].as_ref().unwrap().text, "10");
}

#[test]
fn test_search_and_jsonpath() {
    let raw = r#"{
        "store": {
            "books": [
                {"title": "Rust in Action", "price": 39.9, "tags": ["systems", "rust"]},
                {"title": "Tiny Guide", "price": 9.5, "tags": ["intro"]},
                {"title": "Tauri Handbook", "price": 24.0, "tags": ["desktop", "rust"]}
            ]
        }
    }"#;
    let doc = JsonDocument::from_text("t4".into(), "store.json".into(), raw.into()).unwrap();

    // Text search for "rust"
    let text_res = execute_search(
        &doc,
        &SearchRequest {
            query: "rust".into(),
            mode: "contains".into(),
            target: "values".into(),
            case_sensitive: false,
            scope_node_id: None,
            offset: 0,
            limit: 50,
        },
    );
    assert_eq!(text_res.total_matches, 3);

    // JSONPath filter query
    let jp_res = execute_search(
        &doc,
        &SearchRequest {
            query: "$.store.books[?(@.price > 20)].title".into(),
            mode: "jsonpath".into(),
            target: "both".into(),
            case_sensitive: false,
            scope_node_id: None,
            offset: 0,
            limit: 50,
        },
    );
    assert!(jp_res.error.is_none());
    assert_eq!(jp_res.total_matches, 2);
    assert_eq!(jp_res.matches[0].preview, "Rust in Action");
    assert_eq!(jp_res.matches[1].preview, "Tauri Handbook");
}

#[test]
fn test_large_scale_10k_rows_and_csv_export() {
    use crate::engine::table::export_table_csv;
    use std::fmt::Write;

    let count = 10_000usize;
    let mut buf = String::with_capacity(count * 120);
    buf.push_str("{\"records\":[");
    for i in 0..count {
        let _ = write!(
            buf,
            "{{\"id\":{},\"status\":\"{}\",\"meta\":{{\"score\":{:.1},\"region\":\"r-{}\"}}}}{}",
            i,
            if i % 5 == 0 { "warning" } else { "ok" },
            (i % 100) as f64,
            i % 4,
            if i + 1 < count { "," } else { "" }
        );
    }
    buf.push_str("]}");

    let doc = JsonDocument::from_text("big".into(), "big.json".into(), buf).unwrap();
    assert_eq!(doc.arena.stats.total_nodes, 60_002);

    let candidates = doc.detect_table_candidates();
    assert!(!candidates.is_empty());
    assert_eq!(candidates[0].row_count, 10_000);

    let page = query_table(
        &doc,
        &TableQuery {
            node_id: candidates[0].node_id,
            flatten_depth: 2,
            global_filter: Some("warning".into()),
            column_filters: vec![],
            sort_by: Some("meta.score".into()),
            sort_desc: true,
            offset: 0,
            limit: 50,
        },
    )
    .unwrap();
    assert_eq!(page.total_rows, 10_000);
    assert_eq!(page.filtered_rows, 2_000);
    assert_eq!(page.rows.len(), 50);

    let tmp_csv = std::env::temp_dir().join("vtime_jsonr_test_export.csv");
    let exported = export_table_csv(
        &doc,
        &TableQuery {
            node_id: candidates[0].node_id,
            flatten_depth: 2,
            global_filter: Some("warning".into()),
            column_filters: vec![],
            sort_by: Some("id".into()),
            sort_desc: false,
            offset: 0,
            limit: 0,
        },
        None,
        &tmp_csv,
    )
    .unwrap();
    assert_eq!(exported, 2_000);
    let _ = std::fs::remove_file(&tmp_csv);
}
