// Lorav CFO for Windows: a small window around the live app (same login, same encrypted data).
// No local commands are exposed to the page.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("Lorav CFO could not start");
}
