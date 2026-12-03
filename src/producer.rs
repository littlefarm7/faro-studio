//! Linha de produção: roteiro → voz → visuais → edição → thumbnail → SEO → (upload).
//! Os vídeos entram numa fila e saem um de cada vez. Cada etapa reaproveita o que
//! já existe no disco, então "Tentar de novo" continua de onde parou.
use crate::store::{self, MOLDS, VIDEOS};
use crate::{ai, media, styles, tts, youtube};
use anyhow::{anyhow, Result};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::OnceLock;
use tokio::sync::Notify;

pub const STEPS: [&str; 7] = ["Roteiro", "Voz", "Visuais", "Edição", "Thumbnail", "SEO", "Upload"];

static WAKE: OnceLock<Notify> = OnceLock::new();
fn wake() -> &'static Notify {
    WAKE.get_or_init(Notify::new)
}

pub fn job_dir(id: &str) -> PathBuf {
    store::output_dir().join(id)
}

fn update(id: &str, mut patch: Value) -> Value {
    patch["id"] = json!(id);
    patch["updatedAt"] = json!(store::now_ms());
    VIDEOS.upsert(patch)
}

fn log(id: &str, msg: &str) {
    let v = VIDEOS.get(id).unwrap_or(json!({}));
    let mut lines: Vec<Value> = v["log"].as_array().cloned().unwrap_or_default();
    lines.push(json!(format!("{} {msg}", chrono::Local::now().format("%H:%M:%S"))));
    let start = lines.len().saturating_sub(80);
    update(id, json!({ "log": lines[start..].to_vec() }));
}

pub fn enqueue(mold_id: &str, topic: &str, reference: &Value) -> Value {
    let v = VIDEOS.upsert(json!({
        "moldId": mold_id, "topic": topic, "reference": reference,
        "status": "queued", "step": 0, "progress": 0, "log": [], "createdAt": store::now_ms()
    }));
    wake().notify_one();
    v
}

pub fn retry(id: &str) {
    update(id, json!({ "status": "queued", "error": null }));
    wake().notify_one();
}

/// Inicia o trabalhador da fila (uma produção por vez).
pub fn start_worker() {
    for v in VIDEOS.all() {
        if v["status"] == "running" {
            update(v["id"].as_str().unwrap_or_default(), json!({ "status": "queued" }));
        }
    }
    tokio::spawn(async {
        loop {
            let mut queued: Vec<Value> = VIDEOS.all().into_iter().filter(|v| v["status"] == "queued").collect();
            queued.sort_by_key(|v| v["createdAt"].as_i64().unwrap_or(0));
            match queued.first() {
                Some(next) => {
                    let id = next["id"].as_str().unwrap_or_default().to_string();
                    if let Err(e) = produce(&id).await {
                        let msg = format!("{e:#}");
                        eprintln!("produção {id}: {msg}");
                        update(&id, json!({ "status": "error", "error": msg }));
                        log(&id, &format!("Erro: {msg}"));
                    }
                }
                None => wake().notified().await,
            }
        }
    });
}

fn progress(id: &str, step: usize, p: u32) {
    update(id, json!({ "step": step, "progress": p }));
}

async fn produce(id: &str) -> Result<()> {
    let mut v = update(id, json!({ "status": "running", "error": null }));
    let mold = MOLDS.get(v["moldId"].as_str().unwrap_or("")).ok_or_else(|| anyhow!("Molde não encontrado."))?;
    let style = styles::get(mold["styleId"].as_str().unwrap_or("turbo"));
    let format = mold["format"].as_str().unwrap_or("16:9").to_string();
    let dir = job_dir(id);
    std::fs::create_dir_all(&dir)?;
    media::prepare_fonts(&dir)?;

    // 1. Roteiro
    progress(id, 0, 5);
    if !v["script"].is_object() {
        log(id, "Escrevendo roteiro…");
        let script = ai::write_script(&mold, v["topic"].as_str().unwrap_or(""), &v["reference"]).await?;
        v = update(id, json!({ "title": script["title"], "script": script }));
        log(id, &format!("Roteiro pronto: {} cenas.", v["script"]["scenes"].as_array().map(|a| a.len()).unwrap_or(0)));
    }
    let scenes = v["script"]["scenes"].as_array().cloned().unwrap_or_default();
    let n = scenes.len().max(1) as u32;

    // 2. Voz
    progress(id, 1, 15);
    let voice = mold["voice"].as_str().filter(|s| !s.is_empty()).unwrap_or("pt-BR-AntonioNeural");
    let rate = mold["voiceRate"].as_str().filter(|s| !s.is_empty()).unwrap_or("+0%");
    for (i, sc) in scenes.iter().enumerate() {
        let scene_dir = dir.join(format!("scene_{i}"));
        if scene_dir.join("audio.mp3").is_file() {
            continue;
        }
        tts::synthesize(sc["narration"].as_str().unwrap_or(""), voice, rate, &scene_dir).await?;
        update(id, json!({ "progress": 15 + 15 * (i as u32 + 1) / n }));
    }
    log(id, "Narração gerada.");

    // 3. Visuais
    progress(id, 2, 30);
    let mut used: HashSet<String> = HashSet::new();
    let mut plan: Vec<Value> = v["visuals"].as_array().cloned().unwrap_or_default();
    let cut = style["cut"].as_f64().filter(|c| *c > 0.0).unwrap_or(5.0);
    for (i, sc) in scenes.iter().enumerate() {
        if plan.get(i).map(|p| p.is_array()).unwrap_or(false) {
            continue;
        }
        let secs = media::duration(&format!("scene_{i}/audio.mp3"), &dir).await?;
        let count = ((secs / cut).ceil() as usize).max(1);
        let vis = media::fetch_visuals(
            sc["query"].as_str().unwrap_or("abstract"),
            count,
            style["media"].as_str().unwrap_or("photo"),
            &format,
            &mut used,
            &dir,
            &format!("vis_{i}"),
        )
        .await?;
        if plan.len() <= i {
            plan.resize(i + 1, Value::Null);
        }
        plan[i] = Value::Array(vis);
        update(id, json!({ "visuals": plan, "progress": 30 + 15 * (i as u32 + 1) / n }));
    }
    log(id, "Visuais baixados.");

    // 4. Edição
    progress(id, 3, 45);
    let mut segments = vec![];
    for (i, sc) in scenes.iter().enumerate() {
        let seg = format!("seg_{i}.mp4");
        if !dir.join(&seg).is_file() {
            let visuals = plan[i].as_array().cloned().unwrap_or_default();
            media::render_scene(
                &dir,
                i,
                &visuals,
                &format!("scene_{i}/audio.mp3"),
                sc["narration"].as_str().unwrap_or(""),
                &style,
                &format,
                &seg,
            )
            .await?;
        }
        segments.push(seg);
        update(id, json!({ "progress": 45 + 40 * (i as u32 + 1) / n }));
    }
    let music = mold["music"].as_str().map(PathBuf::from).filter(|p| p.is_file());
    media::concat_scenes(&dir, &segments, music.as_deref(), mold["musicVolume"].as_f64().unwrap_or(0.12), "final.mp4").await?;
    log(id, "Vídeo montado.");

    // 5. Thumbnail
    progress(id, 4, 88);
    let first = plan.first().and_then(|p| p.get(0));
    media::make_thumbnail(
        &dir,
        first,
        v["script"]["thumbnailText"].as_str().unwrap_or(""),
        mold["thumbColor"].as_str().unwrap_or("#FFE600"),
    )
    .await?;
    log(id, "Thumbnail criada.");

    // 6. SEO
    progress(id, 5, 94);
    let s = &v["script"];
    let mut parts = vec![s["description"].as_str().unwrap_or("").to_string()];
    if let Some(link) = mold["productLink"].as_str().filter(|l| !l.is_empty()) {
        parts.push(format!("\n👉 {}: {link}", mold["cta"].as_str().filter(|c| !c.is_empty()).unwrap_or("Saiba mais")));
    }
    let hashtags: Vec<&str> = s["hashtags"].as_array().into_iter().flatten().filter_map(|h| h.as_str()).collect();
    if !hashtags.is_empty() {
        parts.push(format!("\n{}", hashtags.join(" ")));
    }
    let total = media::duration("final.mp4", &dir).await?;
    let upload_state = if v["upload"].is_object() { v["upload"].clone() } else { json!({ "status": "pending" }) };
    update(
        id,
        json!({
            "seo": { "title": s["title"], "description": parts.join("\n").trim(), "tags": s["tags"] },
            "duration": total, "status": "done", "step": 6, "progress": 100, "upload": upload_state
        }),
    );
    log(id, &format!("Pronto! {}s de vídeo.", total.round()));

    // 7. Upload automático
    if mold["autoUpload"].as_bool().unwrap_or(false) {
        if let Some(ch) = mold["channelId"].as_str().filter(|c| !c.is_empty()) {
            let privacy = mold["privacy"].as_str().unwrap_or("private");
            let _ = upload_video(id, privacy, None, Some(ch)).await;
        }
    }
    Ok(())
}

pub async fn upload_video(id: &str, privacy: &str, publish_at: Option<String>, channel_id: Option<&str>) -> Result<()> {
    let v = VIDEOS.get(id).ok_or_else(|| anyhow!("Vídeo não encontrado."))?;
    let mold = MOLDS.get(v["moldId"].as_str().unwrap_or("")).unwrap_or(json!({}));
    let target = channel_id
        .map(String::from)
        .or_else(|| mold["channelId"].as_str().filter(|c| !c.is_empty()).map(String::from))
        .ok_or_else(|| anyhow!("Escolha um canal conectado para enviar."))?;
    update(id, json!({ "upload": { "status": "uploading" } }));
    log(id, "Enviando para o YouTube…");
    let dir = job_dir(id);
    let tags: Vec<String> = v["seo"]["tags"].as_array().into_iter().flatten().filter_map(|t| t.as_str().map(String::from)).collect();
    let result = youtube::upload(youtube::UploadReq {
        channel_id: &target,
        file: &dir.join("final.mp4"),
        thumb: &dir.join("thumb.jpg"),
        title: v["seo"]["title"].as_str().unwrap_or(""),
        description: v["seo"]["description"].as_str().unwrap_or(""),
        tags,
        privacy,
        publish_at: publish_at.clone(),
    })
    .await;
    match result {
        Ok(r) => {
            let mut up = r.clone();
            up["status"] = json!("uploaded");
            up["channelId"] = json!(target);
            up["privacy"] = json!(privacy);
            up["publishAt"] = json!(publish_at);
            up["at"] = json!(store::now_ms());
            update(id, json!({ "upload": up }));
            let thumb_note = r["thumbError"].as_str().map(|e| format!(" (thumbnail não aceita: {e})")).unwrap_or_default();
            log(id, &format!("Enviado: {}{thumb_note}", r["url"].as_str().unwrap_or("")));
            Ok(())
        }
        Err(e) => {
            update(id, json!({ "upload": { "status": "error", "error": e.to_string() } }));
            log(id, &format!("Falha no upload: {e}"));
            Err(e)
        }
    }
}
