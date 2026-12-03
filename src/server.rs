//! Rotas HTTP: a mesma API que a interface (ui/) usa.
use crate::store::{self, settings, CHANNELS, IDEAS, MOLDS, STYLES, VIDEOS};
use crate::{ai, media, producer, styles, tts, youtube};
use axum::{
    body::Body,
    extract::{DefaultBodyLimit, Path as UrlPath, Query},
    http::{header, HeaderMap, StatusCode, Uri},
    response::{Html, IntoResponse, Redirect, Response},
    routing::{delete, get, post, put},
    Json, Router,
};
use futures_util::StreamExt;
use include_dir::{include_dir, Dir};
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;
use tokio::io::AsyncWriteExt;
use tower_http::services::ServeDir;

static UI: Dir = include_dir!("$CARGO_MANIFEST_DIR/ui");
pub const PORT: u16 = 4545;

pub fn base_url() -> String {
    format!("http://localhost:{PORT}")
}

// ---------- erros ----------
pub struct ApiError(anyhow::Error);
impl<E: Into<anyhow::Error>> From<E> for ApiError {
    fn from(e: E) -> Self {
        ApiError(e.into())
    }
}
impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        eprintln!("erro: {:#}", self.0);
        (StatusCode::BAD_REQUEST, Json(json!({ "error": format!("{:#}", self.0) }))).into_response()
    }
}
type ApiResult = Result<Json<Value>, ApiError>;
fn ok() -> ApiResult {
    Ok(Json(json!({ "ok": true })))
}

// ---------- interface embutida ----------
async fn ui(uri: Uri) -> Response {
    let path = uri.path().trim_start_matches('/');
    let path = if path.is_empty() { "index.html" } else { path };
    match UI.get_file(path) {
        Some(f) => {
            let mime = mime_guess::from_path(path).first_or_octet_stream();
            ([(header::CONTENT_TYPE, mime.as_ref().to_string()), (header::CACHE_CONTROL, "no-cache".into())], f.contents()).into_response()
        }
        None => (StatusCode::NOT_FOUND, Html("Não encontrado")).into_response(),
    }
}

/// Recebe um arquivo enviado como corpo bruto e grava em disco.
async fn receive_file(headers: &HeaderMap, body: Body, dir: PathBuf) -> anyhow::Result<PathBuf> {
    // O nome vem codificado (encodeURIComponent) para aceitar acentos.
    let raw = headers
        .get("x-filename")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| urlencoding::decode(v).ok().map(|c| c.into_owned()))
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| "arquivo".into());
    let name: String = raw.chars().map(|c| if c.is_alphanumeric() || c == '.' || c == '-' { c } else { '_' }).collect();
    let dest = dir.join(format!("{}_{name}", store::new_id()));
    let mut file = tokio::fs::File::create(&dest).await?;
    let mut stream = body.into_data_stream();
    while let Some(chunk) = stream.next().await {
        file.write_all(&chunk?).await?;
    }
    file.flush().await?;
    Ok(dest)
}

// ---------- configurações ----------
const SECRET: [&str; 4] = ["anthropicKey", "youtubeKey", "pexelsKey", "googleClientSecret"];

async fn get_settings() -> ApiResult {
    let mut s = settings::get();
    for k in SECRET {
        let v = s[k].as_str().unwrap_or("").to_string();
        let tail: String = v.chars().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect();
        s[k] = json!(if v.is_empty() { String::new() } else { format!("••••{tail}") });
    }
    s["redirectUri"] = json!(format!("{}{}", base_url(), youtube::REDIRECT_PATH));
    Ok(Json(s))
}

async fn set_settings(Json(body): Json<Map<String, Value>>) -> ApiResult {
    let mut patch = Map::new();
    for (k, v) in body {
        if SECRET.contains(&k.as_str()) && v.as_str().map(|s| s.starts_with("••••")).unwrap_or(false) {
            continue; // não alterado
        }
        let v = match v {
            Value::String(s) => json!(s.trim()),
            other => other,
        };
        patch.insert(k, v);
    }
    settings::set(patch);
    ok()
}

// ---------- ideias ----------
async fn hunt(Json(body): Json<Value>) -> ApiResult {
    Ok(Json(youtube::hunt(&body).await?))
}
async fn list_ideas() -> ApiResult {
    Ok(Json(json!(IDEAS.all())))
}
async fn save_idea(Json(mut body): Json<Value>) -> ApiResult {
    body["savedAt"] = json!(store::now_ms());
    Ok(Json(IDEAS.upsert(body)))
}
async fn delete_idea(UrlPath(id): UrlPath<String>) -> ApiResult {
    IDEAS.remove(&id);
    ok()
}

// ---------- moldes e estilos ----------
async fn list_molds() -> ApiResult {
    Ok(Json(json!(MOLDS.all())))
}
async fn save_mold(Json(body): Json<Value>) -> ApiResult {
    Ok(Json(MOLDS.upsert(body)))
}
async fn delete_mold(UrlPath(id): UrlPath<String>) -> ApiResult {
    MOLDS.remove(&id);
    ok()
}
async fn voices() -> ApiResult {
    Ok(Json(tts::list_voices().await?))
}
async fn list_styles() -> ApiResult {
    Ok(Json(json!(styles::all())))
}
async fn save_style(Json(body): Json<Value>) -> ApiResult {
    Ok(Json(STYLES.upsert(styles::normalize(&body))))
}
async fn delete_style(UrlPath(id): UrlPath<String>) -> ApiResult {
    STYLES.remove(&id);
    ok()
}
async fn learn_style(headers: HeaderMap, body: Body) -> ApiResult {
    let file = receive_file(&headers, body, store::assets_dir()).await?;
    let tmp = store::assets_dir().join(format!("frames_{}", store::new_id()));
    let hint = headers
        .get("x-hint")
        .and_then(|v| v.to_str().ok())
        .map(|h| urlencoding::decode(h).map(|c| c.into_owned()).unwrap_or_default())
        .unwrap_or_default();
    let result = async {
        let (frames, total) = media::sample_frames(&file, &tmp, 6).await?;
        let mut learned = ai::learn_style(&frames, total, &hint).await?;
        learned["learnedFrom"] = json!(file.file_name().map(|f| f.to_string_lossy().to_string()));
        anyhow::Ok(STYLES.upsert(styles::normalize(&learned)))
    }
    .await;
    let _ = std::fs::remove_dir_all(&tmp);
    let _ = std::fs::remove_file(&file);
    Ok(Json(result?))
}
async fn upload_asset(headers: HeaderMap, body: Body) -> ApiResult {
    let p = receive_file(&headers, body, store::assets_dir()).await?;
    Ok(Json(json!({ "path": p.to_string_lossy() })))
}

// ---------- produção ----------
async fn steps() -> ApiResult {
    Ok(Json(json!(producer::STEPS)))
}
async fn list_videos() -> ApiResult {
    Ok(Json(json!(VIDEOS.all())))
}
async fn create_videos(Json(body): Json<Value>) -> ApiResult {
    let mold_id = body["moldId"].as_str().unwrap_or("");
    if MOLDS.get(mold_id).is_none() {
        return Err(anyhow::anyhow!("Escolha um molde.").into());
    }
    let topics: Vec<String> = body["topics"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|t| t.as_str().map(|s| s.trim().to_string()))
        .filter(|s| !s.is_empty())
        .collect();
    if topics.is_empty() {
        return Err(anyhow::anyhow!("Escreva pelo menos um tema.").into());
    }
    let created: Vec<Value> = topics.iter().map(|t| producer::enqueue(mold_id, t, &body["reference"])).collect();
    Ok(Json(json!(created)))
}
async fn retry_video(UrlPath(id): UrlPath<String>) -> ApiResult {
    producer::retry(&id);
    ok()
}
async fn save_seo(UrlPath(id): UrlPath<String>, Json(body): Json<Value>) -> ApiResult {
    let v = VIDEOS.get(&id).ok_or_else(|| anyhow::anyhow!("Vídeo não encontrado."))?;
    let mut seo = if v["seo"].is_object() { v["seo"].clone() } else { json!({}) };
    for (k, val) in body.as_object().cloned().unwrap_or_default() {
        seo[k] = val;
    }
    Ok(Json(VIDEOS.upsert(json!({ "id": id, "seo": seo }))))
}
async fn upload_video(UrlPath(id): UrlPath<String>, Json(body): Json<Value>) -> ApiResult {
    producer::upload_video(
        &id,
        body["privacy"].as_str().unwrap_or("private"),
        body["publishAt"].as_str().map(String::from),
        body["channelId"].as_str().filter(|c| !c.is_empty()),
    )
    .await?;
    ok()
}
async fn delete_video(UrlPath(id): UrlPath<String>) -> ApiResult {
    if VIDEOS.get(&id).map(|v| v["status"] == "running").unwrap_or(false) {
        return Err(anyhow::anyhow!("Esse vídeo está sendo produzido agora.").into());
    }
    let _ = std::fs::remove_dir_all(producer::job_dir(&id));
    VIDEOS.remove(&id);
    ok()
}

// ---------- canais / OAuth / painel ----------
fn public_channel(mut c: Value) -> Value {
    if let Value::Object(m) = &mut c {
        m.remove("tokens");
    }
    c
}
async fn list_channels() -> ApiResult {
    Ok(Json(json!(CHANNELS.all().into_iter().map(public_channel).collect::<Vec<_>>())))
}
async fn delete_channel(UrlPath(id): UrlPath<String>) -> ApiResult {
    CHANNELS.remove(&id);
    ok()
}
async fn save_manual(UrlPath(id): UrlPath<String>, Json(body): Json<Value>) -> ApiResult {
    let c = CHANNELS.get(&id).ok_or_else(|| anyhow::anyhow!("Canal não encontrado."))?;
    let mut manual = if c["manual"].is_object() { c["manual"].clone() } else { json!({}) };
    for (k, v) in body.as_object().cloned().unwrap_or_default() {
        manual[k] = v;
    }
    Ok(Json(public_channel(CHANNELS.upsert(json!({ "id": id, "manual": manual })))))
}
async fn auth_youtube() -> Response {
    match youtube::auth_url(&base_url()) {
        Ok(url) => Redirect::to(&url).into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, Html(format!("{e} <a href=\"/#config\">Configurações</a>"))).into_response(),
    }
}
async fn oauth_callback(Query(q): Query<HashMap<String, String>>) -> Response {
    let result = async {
        if let Some(e) = q.get("error") {
            anyhow::bail!("{e}");
        }
        let code = q.get("code").ok_or_else(|| anyhow::anyhow!("sem código"))?;
        youtube::finish_auth(&base_url(), code).await
    }
    .await;
    match result {
        Ok(title) => Redirect::to(&format!("/#painel?conectado={}", urlencoding::encode(&title))).into_response(),
        Err(e) => {
            let msg = e.to_string().replace('<', "&lt;");
            (StatusCode::BAD_REQUEST, Html(format!("Falha ao conectar: {msg}. <a href=\"/\">Voltar</a>"))).into_response()
        }
    }
}

static STATS_CACHE: Mutex<Option<HashMap<String, (i64, Value)>>> = Mutex::new(None);

async fn dashboard(Query(q): Query<HashMap<String, String>>) -> ApiResult {
    let days: i64 = q.get("days").and_then(|d| d.parse().ok()).unwrap_or(28);
    let refresh = q.contains_key("refresh");
    let mut out = vec![];
    for c in CHANNELS.all() {
        let id = c["id"].as_str().unwrap_or_default().to_string();
        let key = format!("{id}:{days}");
        let cached = STATS_CACHE
            .lock()
            .unwrap()
            .get_or_insert_with(HashMap::new)
            .get(&key)
            .filter(|(at, _)| store::now_ms() - at < 3_600_000)
            .map(|(_, v)| v.clone());
        let mut stats = match cached.filter(|_| !refresh) {
            Some(s) => s,
            None => match youtube::channel_stats(&id, days).await {
                Ok(s) => {
                    STATS_CACHE.lock().unwrap().get_or_insert_with(HashMap::new).insert(key, (store::now_ms(), s.clone()));
                    s
                }
                Err(e) => json!({
                    "id": id, "title": c["title"], "thumbnail": c["thumbnail"],
                    "errors": [e.to_string()], "daily": [], "period": {}
                }),
            },
        };
        let produced = VIDEOS
            .all()
            .iter()
            .filter(|v| v["upload"]["channelId"] == id.as_str() && v["upload"]["status"] == "uploaded")
            .count();
        stats["manual"] = if c["manual"].is_object() { c["manual"].clone() } else { json!({}) };
        stats["produced"] = json!(produced);
        out.push(stats);
    }
    Ok(Json(json!(out)))
}

/// Situação do OpenCode instalado e seus modelos.
async fn opencode_status() -> ApiResult {
    Ok(Json(crate::opencode::status().await))
}

/// O que falta configurar (a interface mostra isso como lista de primeiros passos).
async fn setup_status() -> ApiResult {
    let provider = ai::provider();
    let brain_ready = if provider == "claude" {
        !settings::str("anthropicKey").is_empty() || std::env::var_os("ANTHROPIC_API_KEY").is_some()
    } else {
        crate::opencode::locate().is_some()
    };
    Ok(Json(json!({
        "brain": provider,
        "brainReady": brain_ready,
        "channels": MOLDS.all().len(),
        "youtubeKey": !settings::str("youtubeKey").is_empty(),
        "oauth": !settings::str("googleClientId").is_empty() && !settings::str("googleClientSecret").is_empty(),
        "connected": CHANNELS.all().len(),
        "pexels": !settings::str("pexelsKey").is_empty(),
        "ffmpeg": media::ffmpeg_path().is_ok(),
    })))
}

async fn quit() -> ApiResult {
    tokio::spawn(async {
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        std::process::exit(0);
    });
    ok()
}

pub fn router() -> Router {
    Router::new()
        .route("/api/settings", get(get_settings).post(set_settings))
        .route("/api/hunt", post(hunt))
        .route("/api/ideas", get(list_ideas).post(save_idea))
        .route("/api/ideas/{id}", delete(delete_idea))
        .route("/api/molds", get(list_molds).post(save_mold))
        .route("/api/molds/{id}", delete(delete_mold))
        .route("/api/voices", get(voices))
        .route("/api/styles", get(list_styles).post(save_style))
        .route("/api/styles/{id}", delete(delete_style))
        .route("/api/styles/learn", post(learn_style))
        .route("/api/assets", post(upload_asset))
        .route("/api/steps", get(steps))
        .route("/api/videos", get(list_videos).post(create_videos))
        .route("/api/videos/{id}", delete(delete_video))
        .route("/api/videos/{id}/retry", post(retry_video))
        .route("/api/videos/{id}/seo", put(save_seo))
        .route("/api/videos/{id}/upload", post(upload_video))
        .route("/api/channels", get(list_channels))
        .route("/api/channels/{id}", delete(delete_channel))
        .route("/api/channels/{id}/manual", put(save_manual))
        .route("/api/auth/youtube", get(auth_youtube))
        .route(youtube::REDIRECT_PATH, get(oauth_callback))
        .route("/api/dashboard", get(dashboard))
        .route("/api/quit", post(quit))
        .route("/api/opencode", get(opencode_status))
        .route("/api/status", get(setup_status))
        .nest_service("/media", ServeDir::new(store::output_dir()))
        .fallback(ui)
        .layer(DefaultBodyLimit::disable())
}
