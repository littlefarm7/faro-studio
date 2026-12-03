// Sem janela de console no Windows (versão final); a interface abre no navegador.
#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

mod ai;
mod media;
mod opencode;
mod producer;
mod server;
mod store;
mod styles;
mod tts;
mod youtube;

use std::sync::OnceLock;

static HTTP: OnceLock<reqwest::Client> = OnceLock::new();

/// Cliente HTTP compartilhado.
pub fn http() -> &'static reqwest::Client {
    HTTP.get_or_init(|| {
        reqwest::Client::builder()
            .user_agent(concat!("FaroStudio/", env!("CARGO_PKG_VERSION")))
            .connect_timeout(std::time::Duration::from_secs(20))
            .build()
            .expect("cliente HTTP")
    })
}

/// Abre a interface: tenta uma janela de app do Edge/Chrome; senão, o navegador padrão.
fn open_window(url: &str) {
    if std::env::var_os("FARO_NO_BROWSER").is_some() {
        return;
    }
    let app_arg = format!("--app={url}");
    let candidates: &[&str] = if cfg!(windows) {
        &[
            r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
            r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
            r"C:\Program Files\Google\Chrome\Application\chrome.exe",
            r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        ]
    } else if cfg!(target_os = "macos") {
        &[
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        ]
    } else {
        &["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/microsoft-edge", "/snap/bin/chromium"]
    };
    for c in candidates {
        if std::path::Path::new(c).is_file() && std::process::Command::new(c).arg(&app_arg).spawn().is_ok() {
            return;
        }
    }
    let _ = open::that(url);
}

/// `faro-studio --selftest`: gera um vídeo curto de verdade (voz, edição com fotos
/// e degradê, legendas, thumbnail) e sai com código 0 se o FFmpeg e a montagem funcionarem.
async fn selftest() -> anyhow::Result<()> {
    use serde_json::json;
    let data = store::init()?;
    let ffmpeg = media::ffmpeg_path()?;
    println!("dados: {}\nffmpeg: {}", data.display(), ffmpeg.display());
    let job = store::output_dir().join("selftest");
    let _ = std::fs::remove_dir_all(&job);
    std::fs::create_dir_all(job.join("scene_0"))?;
    media::prepare_fonts(&job)?;
    let text = "Em 1872, um navio foi encontrado vagando no Atlântico. Ninguém a bordo.";
    match tts::synthesize(text, "pt-BR-AntonioNeural", "+5%", &job.join("scene_0")).await {
        Ok(()) => println!("voz: ok"),
        Err(e) => {
            println!("voz: FALHOU ({e:#}); usando silêncio para testar o resto");
            media::ffmpeg(
                &["-f", "lavfi", "-i", "anullsrc=r=24000:cl=mono", "-t", "5", "scene_0/audio.mp3"].map(String::from),
                &job,
            )
            .await?;
        }
    }
    media::ffmpeg(&["-f", "lavfi", "-i", "testsrc2=s=1600x1000", "-frames:v", "1", "photo.jpg"].map(String::from), &job).await?;
    let mut segments = vec![];
    for (i, (style_id, format)) in [("turbo", "16:9"), ("misterio", "16:9"), ("shorts", "9:16")].iter().enumerate() {
        let style = styles::get(style_id);
        let visuals = vec![
            json!({ "type": "photo", "file": "photo.jpg" }),
            json!({ "type": "gradient", "colors": ["0x0f172a", "0x312e81"] }),
        ];
        let out = format!("seg_{i}.mp4");
        let d = media::render_scene(&job, i, &visuals, "scene_0/audio.mp3", text, &style, format, &out).await?;
        println!("cena {style_id} {format}: {d:.1}s");
        if *format == "16:9" {
            segments.push(out);
        }
    }
    media::concat_scenes(&job, &segments, None, 0.12, "final.mp4").await?;
    media::make_thumbnail(&job, Some(&json!({ "type": "photo", "file": "photo.jpg" })), "Ninguém a bordo", "#FFE600").await?;
    let total = media::duration("final.mp4", &job).await?;
    println!("vídeo final: {total:.1}s\nthumbnail: {}", job.join("thumb.jpg").is_file());
    println!("SELFTEST OK");
    Ok(())
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    if std::env::args().any(|a| a == "--selftest") {
        return selftest().await;
    }
    let data = store::init()?;
    let url = server::base_url();

    let listener = match tokio::net::TcpListener::bind(("127.0.0.1", server::PORT)).await {
        Ok(l) => l,
        Err(_) => {
            // Já está aberto: só mostra a janela de novo.
            open_window(&url);
            return Ok(());
        }
    };
    match media::ffmpeg_path() {
        Ok(p) => eprintln!("FFmpeg: {}", p.display()),
        Err(e) => eprintln!("Aviso: {e}"),
    }
    eprintln!("Faro Studio em {url} (dados em {})", data.display());
    producer::start_worker();
    open_window(&url);
    axum::serve(listener, server::router()).await?;
    Ok(())
}
