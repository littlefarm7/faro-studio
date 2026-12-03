//! Persistência simples em arquivos JSON dentro da pasta de dados.
use rand::Rng;
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

static DATA: OnceLock<PathBuf> = OnceLock::new();
static CACHE: OnceLock<Mutex<HashMap<String, Value>>> = OnceLock::new();

/// Pasta de dados. No Windows fica ao lado do .exe (modo portátil); se não der
/// para escrever ali, ou em Linux/macOS, usa a pasta de dados do usuário.
pub fn init() -> anyhow::Result<PathBuf> {
    let dir = if let Ok(custom) = std::env::var("FARO_DATA") {
        PathBuf::from(custom)
    } else {
        let portable = std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|d| d.join("faro-data")))
            .filter(|d| cfg!(windows) && writable(d));
        portable.unwrap_or_else(|| {
            dirs::data_dir().unwrap_or_else(|| PathBuf::from(".")).join("faro-studio")
        })
    };
    fs::create_dir_all(dir.join("output"))?;
    fs::create_dir_all(dir.join("assets"))?;
    let _ = DATA.set(dir.clone());
    Ok(dir)
}

fn writable(dir: &Path) -> bool {
    fs::create_dir_all(dir).is_ok() && {
        let probe = dir.join(".probe");
        let ok = fs::write(&probe, b"ok").is_ok();
        let _ = fs::remove_file(probe);
        ok
    }
}

pub fn data_dir() -> &'static Path {
    DATA.get().expect("store não iniciado")
}
pub fn output_dir() -> PathBuf {
    data_dir().join("output")
}
pub fn assets_dir() -> PathBuf {
    data_dir().join("assets")
}

fn cache() -> &'static Mutex<HashMap<String, Value>> {
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn file(name: &str) -> PathBuf {
    data_dir().join(format!("{name}.json"))
}

pub fn load(name: &str, fallback: Value) -> Value {
    let mut c = cache().lock().unwrap();
    if let Some(v) = c.get(name) {
        return v.clone();
    }
    let v = fs::read_to_string(file(name))
        .ok()
        .and_then(|s| serde_json::from_str(s.trim_start_matches('\u{feff}')).ok())
        .unwrap_or(fallback);
    c.insert(name.to_string(), v.clone());
    v
}

pub fn save(name: &str, value: &Value) {
    cache().lock().unwrap().insert(name.to_string(), value.clone());
    let tmp = file(name).with_extension("json.tmp");
    if fs::write(&tmp, serde_json::to_vec_pretty(value).unwrap()).is_ok() {
        let _ = fs::rename(&tmp, file(name));
    }
}

pub fn new_id() -> String {
    let bytes: [u8; 6] = rand::thread_rng().gen();
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// Lista de objetos com "id".
#[derive(Clone, Copy)]
pub struct Collection(pub &'static str);

pub const MOLDS: Collection = Collection("molds");
pub const IDEAS: Collection = Collection("ideas");
pub const VIDEOS: Collection = Collection("videos");
pub const CHANNELS: Collection = Collection("channels");
pub const STYLES: Collection = Collection("styles");

static WRITE_LOCK: Mutex<()> = Mutex::new(());

impl Collection {
    pub fn all(self) -> Vec<Value> {
        match load(self.0, json!([])) {
            Value::Array(a) => a,
            _ => vec![],
        }
    }

    pub fn get(self, id: &str) -> Option<Value> {
        self.all().into_iter().find(|x| x["id"] == id)
    }

    /// Mescla os campos de `item` no item existente (ou cria um novo no topo).
    pub fn upsert(self, item: Value) -> Value {
        let _g = WRITE_LOCK.lock().unwrap();
        let mut item = match item {
            Value::Object(m) => m,
            _ => Map::new(),
        };
        let id = match item.get("id").and_then(Value::as_str) {
            Some(id) if !id.is_empty() => id.to_string(),
            _ => new_id(),
        };
        item.insert("id".into(), json!(id));
        let mut list = self.all();
        let result = if let Some(existing) = list.iter_mut().find(|x| x["id"] == id.as_str()) {
            if let Value::Object(e) = existing {
                for (k, v) in item {
                    e.insert(k, v);
                }
            }
            existing.clone()
        } else {
            let v = Value::Object(item);
            list.insert(0, v.clone());
            v
        };
        save(self.0, &Value::Array(list));
        result
    }

    pub fn remove(self, id: &str) {
        let _g = WRITE_LOCK.lock().unwrap();
        let list: Vec<Value> = self.all().into_iter().filter(|x| x["id"] != id).collect();
        save(self.0, &Value::Array(list));
    }
}

pub mod settings {
    use super::*;
    pub fn get() -> Value {
        load("settings", json!({}))
    }
    pub fn str(key: &str) -> String {
        get()[key].as_str().unwrap_or_default().trim().to_string()
    }
    pub fn set(patch: Map<String, Value>) {
        let mut s = match get() {
            Value::Object(m) => m,
            _ => Map::new(),
        };
        for (k, v) in patch {
            s.insert(k, v);
        }
        save("settings", &Value::Object(s));
    }
}
