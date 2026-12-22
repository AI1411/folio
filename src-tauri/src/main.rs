// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if let Some(args) = tauri_app_lib::cli::command_args(std::env::args_os()) {
        std::process::exit(tauri_app_lib::cli::run(args));
    }
    tauri_app_lib::run()
}
