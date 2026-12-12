use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use tauri::{AppHandle, Manager, WebviewWindow};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineBillItem {
    pub sku: String,
    pub name: String,
    pub quantity: f64,
    pub unit_price: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineBill {
    pub id: String,
    pub store_id: String,
    pub amount: f64,
    pub mode: String,
    pub phone: Option<String>,
    pub items: Vec<OfflineBillItem>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CachedInventoryItem {
    pub id: String,
    pub sku: String,
    pub name: String,
    pub category: Option<String>,
    pub sell_price: f64,
    pub current_stock: f64,
    pub unit: String,
}

fn data_file_path(app: &AppHandle, file_name: &str) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Unable to resolve app data directory: {e}"))?;
    fs::create_dir_all(&dir)
        .map_err(|e| format!("Unable to create app data directory: {e}"))?;
    Ok(dir.join(file_name))
}

fn read_json_vec<T: for<'de> Deserialize<'de>>(path: &PathBuf) -> Result<Vec<T>, String> {
    if !path.exists() {
        return Ok(Vec::new());
    }
    let raw = fs::read_to_string(path).map_err(|e| format!("Failed reading {}: {e}", path.display()))?;
    if raw.trim().is_empty() {
        return Ok(Vec::new());
    }
    serde_json::from_str(&raw).map_err(|e| format!("Corrupted JSON in {}: {e}", path.display()))
}

fn write_json_vec<T: Serialize>(path: &PathBuf, items: &[T]) -> Result<(), String> {
    let serialized = serde_json::to_string_pretty(items)
        .map_err(|e| format!("Failed serializing JSON: {e}"))?;
    fs::write(path, serialized).map_err(|e| format!("Failed writing {}: {e}", path.display()))
}

/// Persists an offline bill into the local OS app data queue so billing continues during internet drops.
#[tauri::command]
fn save_offline_bill(app: AppHandle, bill: OfflineBill) -> Result<Vec<OfflineBill>, String> {
    let path = data_file_path(&app, "offline_bills.json")?;
    let mut queue: Vec<OfflineBill> = read_json_vec(&path)?;
    if !queue.iter().any(|existing| existing.id == bill.id) {
        queue.push(bill);
    }
    write_json_vec(&path, &queue)?;
    Ok(queue)
}

/// Lists all locally queued offline bills waiting for core-engine sync.
#[tauri::command]
fn list_offline_bills(app: AppHandle) -> Result<Vec<OfflineBill>, String> {
    let path = data_file_path(&app, "offline_bills.json")?;
    read_json_vec(&path)
}

/// Removes a bill from the local offline queue once synced to apps/core-engine.
#[tauri::command]
fn remove_offline_bill(app: AppHandle, bill_id: String) -> Result<Vec<OfflineBill>, String> {
    let path = data_file_path(&app, "offline_bills.json")?;
    let mut queue: Vec<OfflineBill> = read_json_vec(&path)?;
    queue.retain(|b| b.id != bill_id);
    write_json_vec(&path, &queue)?;
    Ok(queue)
}

/// Caches active store inventory locally for instant offline counter lookups.
#[tauri::command]
fn cache_inventory(app: AppHandle, items: Vec<CachedInventoryItem>) -> Result<usize, String> {
    let path = data_file_path(&app, "cached_inventory.json")?;
    let count = items.len();
    write_json_vec(&path, &items)?;
    Ok(count)
}

/// Loads the locally cached store inventory.
#[tauri::command]
fn get_cached_inventory(app: AppHandle) -> Result<Vec<CachedInventoryItem>, String> {
    let path = data_file_path(&app, "cached_inventory.json")?;
    read_json_vec(&path)
}

/// Triggers the native OS WebView2 print dialog for counter thermal/A4 receipts.
#[tauri::command]
fn trigger_native_print(window: WebviewWindow) -> Result<(), String> {
    window
        .print()
        .map_err(|e| format!("Failed to open native print dialog: {e}"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            save_offline_bill,
            list_offline_bills,
            remove_offline_bill,
            cache_inventory,
            get_cached_inventory,
            trigger_native_print
        ])
        .run(tauri::generate_context!())
        .expect("error while running DukaanMitra MitraOS desktop application");
}
