// No console window on Windows in release.
#![cfg_attr(any(not(debug_assertions), studio_desktop), windows_subsystem = "windows")]

fn main() {
    lapin_desktop_lib::run()
}
