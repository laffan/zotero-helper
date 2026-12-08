//! Storage for the Glossaries: for each entry, the terms its
//! definition-coloured highlights define, as the AI put them, and which
//! highlights each glossary was made from. They are the app's own — one
//! JSON file beside the library cache, never sent to Zotero.
//!
//! The frontend owns the shape (src/lib/glossary.ts `Glossary`); this
//! side only round-trips it, held as opaque JSON.

use crate::state::AppState;
use crate::Result;
use serde_json::Value;
use std::path::{Path, PathBuf};
use tauri::State;

fn glossaries_path(data_dir: &Path) -> PathBuf {
    data_dir.join("glossaries.json")
}

/// Every stored glossary. A missing or corrupt file reads as none.
fn load(data_dir: &Path) -> Vec<Value> {
    match std::fs::read_to_string(glossaries_path(data_dir)) {
        Ok(text) => serde_json::from_str(&text).unwrap_or_default(),
        Err(_) => Vec::new(),
    }
}

/// Written through a temp file and renamed, so a crash mid-write can't
/// truncate the file.
fn save(data_dir: &Path, glossaries: &[Value]) -> Result<()> {
    let path = glossaries_path(data_dir);
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_string(glossaries)?)?;
    std::fs::rename(&tmp, &path)?;
    Ok(())
}

// --- the commands (registered in lib.rs) ---

#[tauri::command]
pub async fn load_glossaries(state: State<'_, AppState>) -> Result<Vec<Value>> {
    Ok(load(&state.data_dir))
}

#[tauri::command]
pub async fn save_glossaries(state: State<'_, AppState>, glossaries: Vec<Value>) -> Result<()> {
    save(&state.data_dir, &glossaries)
}
