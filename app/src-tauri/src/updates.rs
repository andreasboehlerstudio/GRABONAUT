//! GRABONAUT is distributed manually. Retain the IPC surface for older webviews
//! without contacting a release server or installing upstream builds.

use crate::commands::CmdResult;

#[tauri::command]
pub async fn check_update() -> CmdResult<Option<serde_json::Value>> {
    Ok(None)
}

#[tauri::command]
pub async fn install_update() -> CmdResult<()> {
    Err("GRABONAUT updates are installed manually.".into())
}
