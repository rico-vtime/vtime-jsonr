pub mod commands;
pub mod engine;

#[cfg(test)]
mod tests;

use commands::AppState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![
            commands::open_json_file,
            commands::open_json_text,
            commands::close_document,
            commands::get_children_page,
            commands::get_node_detail,
            commands::get_nodes_by_ids,
            commands::query_table_cmd,
            commands::search_nodes_cmd,
            commands::export_table_csv_cmd,
            commands::export_node_json_cmd,
            commands::generate_sample_dataset,
        ])
        .run(tauri::generate_context!())
        .expect("error while running VTime Jsonr");
}
