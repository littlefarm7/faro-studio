//! Edição: FFmpeg (embutido ou do sistema), visuais do Pexels, montagem das
//! cenas, legendas, música e thumbnail.
use crate::store::{self, settings};
use anyhow::{anyhow, bail, Context, Result};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

pub const FPS: u32 = 30;
static FFMPEG: OnceLock<PathBuf> = OnceLock::new();

#[cfg(all(bundled_ffmpeg, windows))]
static FFMPEG_BYTES: &[u8] = include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), "/vendor/ffmpeg.exe"));
#[cfg(all(bundled_ffmpeg, not(windows)))]
static FFMPEG_BYTES: &[u8] = include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), "/vendor/ffmpeg"));

const EXE: &str = if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" };

/// Procura o FFmpeg: variável FARO_FFMPEG, ao lado do executável, dentro do
/// AppImage/.app, o embutido no binário, e por fim o PATH.
pub fn locate_ffmpeg() -> Result<PathBuf> {
    let mut candidates: Vec<PathBuf> = vec![];
    if let Ok(p) = std::env::var("FARO_FFMPEG") {
        candidates.push(p.into());
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join(EXE));
            candidates.push(dir.join("../Resources").join(EXE)); // macOS .app
        }
    }
    if let Ok(appdir) = std::env::var("APPDIR") {
        candidates.push(Path::new(&appdir).join("usr/bin").join(EXE));
    }
    if let Some(found) = candidates.into_iter().find(|p| p.is_file()) {
        return Ok(found);
    }
    #[cfg(bundled_ffmpeg)]
    {
        let dest = store::data_dir().join("bin").join(EXE);
        let ok = std::fs::metadata(&dest).map(|m| m.len() == FFMPEG_BYTES.len() as u64).unwrap_or(false);
        if !ok {
            std::fs::create_dir_all(dest.parent().unwrap())?;
            let tmp = dest.with_extension("tmp");
            std::fs::write(&tmp, FFMPEG_BYTES)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o755))?;
            }
            std::fs::rename(&tmp, &dest)?;
        }
        return Ok(dest);
    }
    #[allow(unreachable_code)]
    {
        let path_var = std::env::var_os("PATH").unwrap_or_default();
        std::env::split_paths(&path_var)
            .map(|d| d.join(EXE))
            .find(|p| p.is_file())
            .ok_or_else(|| anyhow!("FFmpeg não encontrado. Coloque o {EXE} ao lado do programa ou instale no sistema."))
    }
}

pub fn ffmpeg_path() -> Result<&'static Path> {
    if let Some(p) = FFMPEG.get() {
        return Ok(p);
    }
    let p = locate_ffmpeg()?;
    Ok(FFMPEG.get_or_init(|| p))
}

fn command(cwd: &Path) -> Result<tokio::process::Command> {
    let mut cmd = tokio::process::Command::new(ffmpeg_path()?);
    cmd.current_dir(cwd).kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    Ok(cmd)
}

/// Roda o FFmpeg; erro traz o fim do stderr.
pub async fn ffmpeg(args: &[String], cwd: &Path) -> Result<()> {
    let out = command(cwd)?
        .args(["-y", "-hide_banner", "-loglevel", "error"])
        .args(args)
        .output()
        .await
        .context("não consegui rodar o FFmpeg")?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        let tail: String = err.chars().rev().take(1500).collect::<Vec<_>>().into_iter().rev().collect();
        bail!("FFmpeg falhou:\n{tail}");
    }
    Ok(())
}

/// Duração em segundos, lida do cabeçalho que o FFmpeg imprime.
pub async fn duration(file: &str, cwd: &Path) -> Result<f64> {
    let out = command(cwd)?.args(["-hide_banner", "-i", file]).output().await?;
    let err = String::from_utf8_lossy(&out.stderr);
    let pos = err.find("Duration: ").ok_or_else(|| anyhow!("não consegui ler a duração de {file}"))?;
    let t = &err[pos + 10..pos + 21];
    let parts: Vec<f64> = t.split(':').filter_map(|x| x.trim().parse().ok()).collect();
    if parts.len() != 3 {
        bail!("duração inválida em {file}");
    }
    Ok(parts[0] * 3600.0 + parts[1] * 60.0 + parts[2])
}

pub fn dims(format: &str) -> (u32, u32) {
    if format == "9:16" { (1080, 1920) } else { (1920, 1080) }
}

// ---------- Fontes ----------
#[cfg(bundled_body_font)]
static BODY_FONT: Option<&[u8]> = Some(include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), "/vendor/fonts/body.ttf")));
#[cfg(not(bundled_body_font))]
static BODY_FONT: Option<&[u8]> = None;
#[cfg(bundled_thumb_font)]
static THUMB_FONT: Option<&[u8]> = Some(include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), "/vendor/fonts/thumb.ttf")));
#[cfg(not(bundled_thumb_font))]
static THUMB_FONT: Option<&[u8]> = None;

const BODY_CANDIDATES: &[&str] = &[
    "C:/Windows/Fonts/arialbd.ttf",
    "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/TTF/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/dejavu-sans-fonts/DejaVuSans-Bold.ttf",
];
const THUMB_CANDIDATES: &[&str] = &[
    "C:/Windows/Fonts/impact.ttf",
    "/System/Library/Fonts/Supplemental/Impact.ttf",
    "C:/Windows/Fonts/arialbd.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/TTF/DejaVuSans-Bold.ttf",
];

/// Copia as fontes para a pasta do trabalho como body.ttf e thumb.ttf, assim os
/// filtros do FFmpeg usam nomes relativos e não precisam escapar caminhos.
pub fn prepare_fonts(job: &Path) -> Result<()> {
    for (kind, custom_key, bundled, list) in [
        ("body", "fontPath", BODY_FONT, BODY_CANDIDATES),
        ("thumb", "thumbFontPath", THUMB_FONT, THUMB_CANDIDATES),
    ] {
        let dest = job.join(format!("{kind}.ttf"));
        let custom = settings::str(custom_key);
        if !custom.is_empty() && Path::new(&custom).is_file() {
            std::fs::copy(&custom, &dest)?;
        } else if let Some(found) = list.iter().find(|p| Path::new(p).is_file()) {
            std::fs::copy(found, &dest)?;
        } else if let Some(bytes) = bundled {
            std::fs::write(&dest, bytes)?;
        } else {
            bail!("Nenhuma fonte encontrada. Defina o caminho de uma fonte .ttf em Configurações.");
        }
    }
    Ok(())
}

// ---------- Pexels ----------
async fn pexels(url: &str) -> Result<Option<Value>> {
    let key = settings::str("pexelsKey");
    if key.is_empty() {
        return Ok(None);
    }
    let res = crate::http().get(url).header("Authorization", key).send().await?;
    if !res.status().is_success() {
        bail!("Pexels {}: {}", res.status(), res.text().await.unwrap_or_default());
    }
    Ok(Some(res.json().await?))
}

async fn download(url: &str, dest: &Path) -> Result<()> {
    let res = crate::http().get(url).send().await?;
    if !res.status().is_success() {
        bail!("download falhou ({}) {url}", res.status());
    }
    let bytes = res.bytes().await?;
    tokio::fs::write(dest, bytes).await?;
    Ok(())
}

const GRADIENTS: &[(&str, &str)] = &[
    ("0x0f172a", "0x312e81"),
    ("0x1a1a2e", "0x7c2d12"),
    ("0x052e16", "0x0e7490"),
    ("0x3b0764", "0x9d174d"),
    ("0x111827", "0x374151"),
];

/// Busca `count` visuais para a consulta sem repetir os já usados no vídeo.
pub async fn fetch_visuals(
    query: &str,
    count: usize,
    media: &str,
    format: &str,
    used: &mut HashSet<String>,
    dir: &Path,
    prefix: &str,
) -> Result<Vec<Value>> {
    let orientation = if format == "9:16" { "portrait" } else { "landscape" };
    let q = urlencoding::encode(query);
    let mut results: Vec<(&str, String)> = vec![];
    let attempt: Result<()> = async {
        if media == "video" {
            let url = format!("https://api.pexels.com/videos/search?query={q}&per_page=40&orientation={orientation}");
            if let Some(data) = pexels(&url).await? {
                for v in data["videos"].as_array().into_iter().flatten() {
                    let id = format!("v{}", v["id"]);
                    if used.contains(&id) {
                        continue;
                    }
                    let mut files: Vec<&Value> = v["video_files"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter(|f| {
                            f["file_type"] == "video/mp4"
                                && f["width"].as_u64().unwrap_or(0).min(f["height"].as_u64().unwrap_or(0)) >= 720
                        })
                        .collect();
                    files.sort_by_key(|f| f["width"].as_u64().unwrap_or(0).min(f["height"].as_u64().unwrap_or(0)));
                    if let Some(f) = files.first() {
                        used.insert(id);
                        results.push(("video", f["link"].as_str().unwrap_or_default().to_string()));
                        if results.len() >= count {
                            break;
                        }
                    }
                }
            }
        }
        if results.len() < count {
            let url = format!("https://api.pexels.com/v1/search?query={q}&per_page=40&orientation={orientation}");
            if let Some(data) = pexels(&url).await? {
                for p in data["photos"].as_array().into_iter().flatten() {
                    let id = format!("p{}", p["id"]);
                    if used.contains(&id) {
                        continue;
                    }
                    used.insert(id);
                    let src = p["src"]["large2x"].as_str().or(p["src"]["original"].as_str()).unwrap_or_default();
                    results.push(("photo", src.to_string()));
                    if results.len() >= count {
                        break;
                    }
                }
            }
        }
        Ok(())
    }
    .await;
    if let Err(e) = attempt {
        eprintln!("Pexels: {e}");
    }

    let mut out = vec![];
    for i in 0..count {
        if results.is_empty() {
            let (a, b) = GRADIENTS[(used.len() + i) % GRADIENTS.len()];
            out.push(json!({ "type": "gradient", "colors": [a, b] }));
            continue;
        }
        let (kind, url) = &results[i % results.len()];
        let name = format!("{prefix}_{i}.{}", if *kind == "video" { "mp4" } else { "jpg" });
        let file = dir.join(&name);
        if !file.exists() {
            download(url, &file).await?;
        }
        out.push(json!({ "type": kind, "file": name }));
    }
    Ok(out)
}

// ---------- Legendas ----------
fn wrap(text: &str, max_chars: usize) -> String {
    let mut lines: Vec<String> = vec![];
    let mut line = String::new();
    for w in text.split_whitespace() {
        if !line.is_empty() && line.chars().count() + 1 + w.chars().count() > max_chars {
            lines.push(std::mem::take(&mut line));
        }
        if !line.is_empty() {
            line.push(' ');
        }
        line.push_str(w);
    }
    if !line.is_empty() {
        lines.push(line);
    }
    lines.join("\n")
}

fn chunks(text: &str, words: usize) -> Vec<String> {
    let all: Vec<&str> = text.split_whitespace().collect();
    all.chunks(words.max(1)).map(|c| c.join(" ")).collect()
}

fn hex(c: &Value) -> String {
    format!("0x{}", c.as_str().unwrap_or("#FFFFFF").trim_start_matches('#'))
}
fn f(v: &Value, default: f64) -> f64 {
    v.as_f64().unwrap_or(default)
}

fn motion_for(style: &Value, i: usize) -> String {
    let m = style["motion"].as_str().unwrap_or("alternate");
    if m != "alternate" {
        return m.to_string();
    }
    ["zoomin", "pan", "zoomout"][i % 3].to_string()
}

fn zoom_expr(kind: &str, fr: u32) -> String {
    match kind {
        "zoomout" => format!("z='1.18-0.18*on/{fr}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)'"),
        "pan" => format!("z='1.15':x='(iw-iw/zoom)*on/{fr}':y='ih/2-(ih/zoom/2)'"),
        _ => format!("z='1+0.18*on/{fr}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)'"),
    }
}

fn s(x: impl ToString) -> String {
    x.to_string()
}

/// Renderiza uma cena: visuais + narração + legendas + cor do estilo.
/// Roda com a pasta do trabalho como diretório atual, então todos os nomes são relativos.
#[allow(clippy::too_many_arguments)]
pub async fn render_scene(
    job: &Path,
    index: usize,
    visuals: &[Value],
    audio: &str,
    narration: &str,
    style: &Value,
    format: &str,
    out: &str,
) -> Result<f64> {
    let (w, h) = dims(format);
    let speech = duration(audio, job).await?;
    let d = ((speech + 0.35) * 1000.0).round() / 1000.0;
    let n = visuals.len().max(1);
    let di = ((d / n as f64) * 1000.0).round() / 1000.0;
    let fr = ((di * FPS as f64).round() as u32).max(1);

    let mut args: Vec<String> = vec![];
    let mut graph: Vec<String> = vec![];
    for (k, v) in visuals.iter().enumerate() {
        let norm = format!("setsar=1,format=yuv420p,fps={FPS},trim=duration={di},setpts=PTS-STARTPTS");
        let file = v["file"].as_str().unwrap_or_default();
        match v["type"].as_str().unwrap_or("gradient") {
            "gradient" => {
                let c = &v["colors"];
                args.extend([s("-f"), s("lavfi"), s("-t"), s(di), s("-i"),
                    format!("gradients=s={w}x{h}:c0={}:c1={}:speed=0.02:rate={FPS}", c[0].as_str().unwrap_or("0x0f172a"), c[1].as_str().unwrap_or("0x312e81"))]);
                graph.push(format!("[{k}:v]{norm}[v{k}]"));
            }
            "video" => {
                args.extend([s("-stream_loop"), s("-1"), s("-t"), s(di), s("-i"), s(file)]);
                graph.push(format!("[{k}:v]scale={w}:{h}:force_original_aspect_ratio=increase,crop={w}:{h},{norm}[v{k}]"));
            }
            _ if style["blurBg"].as_bool().unwrap_or(false) => {
                args.extend([s("-loop"), s("1"), s("-framerate"), s(FPS), s("-t"), s(di), s("-i"), s(file)]);
                graph.push(format!(
                    "[{k}:v]split[a{k}][b{k}];[a{k}]scale={w}:{h}:force_original_aspect_ratio=increase,crop={w}:{h},boxblur=25:2[bg{k}];\
                     [b{k}]scale={w}:{h}:force_original_aspect_ratio=decrease[fg{k}];[bg{k}][fg{k}]overlay=(W-w)/2:(H-h)/2,{norm}[v{k}]"
                ));
            }
            _ => {
                let m = motion_for(style, index * 7 + k);
                if m == "none" {
                    args.extend([s("-loop"), s("1"), s("-framerate"), s(FPS), s("-t"), s(di), s("-i"), s(file)]);
                    graph.push(format!("[{k}:v]scale={w}:{h}:force_original_aspect_ratio=increase,crop={w}:{h},{norm}[v{k}]"));
                } else {
                    args.extend([s("-i"), s(file)]);
                    graph.push(format!(
                        "[{k}:v]scale={}:{}:force_original_aspect_ratio=increase,crop={}:{},zoompan={}:d={fr}:s={w}x{h}:fps={FPS},{norm}[v{k}]",
                        w * 2, h * 2, w * 2, h * 2, zoom_expr(&m, fr)
                    ));
                }
            }
        }
    }
    args.extend([s("-i"), s(audio)]);

    let g = &style["grade"];
    let mut post = vec![format!(
        "eq=contrast={}:saturation={}:brightness={}:gamma={}",
        f(&g["contrast"], 1.0), f(&g["saturation"], 1.0), f(&g["brightness"], 0.0), f(&g["gamma"], 1.0)
    )];
    if g["gray"].as_bool().unwrap_or(false) {
        post.push(s("hue=s=0"));
    }
    if f(&g["hue"], 0.0) != 0.0 {
        post.push(format!("hue=h={}", f(&g["hue"], 0.0)));
    }
    let grain = f(&style["grain"], 0.0);
    if grain > 0.0 {
        post.push(format!("noise=alls={}:allf=t", grain.round()));
    }
    if style["vignette"].as_bool().unwrap_or(false) {
        post.push(s("vignette=PI/5"));
    }
    if style["tint"]["color"].is_string() {
        post.push(format!("drawbox=x=0:y=0:w=iw:h=ih:color={}@{}:t=fill", hex(&style["tint"]["color"]), f(&style["tint"]["opacity"], 0.15)));
    }
    let letterbox = style["letterbox"].as_bool().unwrap_or(false);
    if letterbox {
        post.push(s("drawbox=x=0:y=0:w=iw:h=ih*0.1:color=black:t=fill"));
        post.push(s("drawbox=x=0:y=ih*0.9:w=iw:h=ih*0.1:color=black:t=fill"));
    }

    // Legendas: blocos de N palavras, tempo proporcional ao tamanho do texto.
    let sub = &style["sub"];
    let upper = sub["upper"].as_bool().unwrap_or(false);
    let fs = ((w.min(h) as f64) * f(&sub["size"], 0.055)).round();
    let max_chars = (((w as f64) * 0.86) / (fs * if upper { 0.68 } else { 0.56 })).floor().max(8.0) as usize;
    let parts = chunks(narration, f(&sub["words"], 6.0) as usize);
    let total_chars: f64 = parts.iter().map(|p| p.chars().count() as f64 + 1.0).sum::<f64>().max(1.0);
    let y = if sub["position"] == "center" {
        s("(h-text_h)/2")
    } else if format == "9:16" {
        s("h*0.72-text_h/2")
    } else {
        format!("h-text_h-h*{}", if letterbox { 0.13 } else { 0.08 })
    };
    let mut t = 0.05;
    for (j, p) in parts.iter().enumerate() {
        let len = (p.chars().count() as f64 + 1.0) / total_chars * speech;
        let sub_file = format!("sub_{index}_{j}.txt");
        let text = if upper { p.to_uppercase() } else { p.clone() };
        std::fs::write(job.join(&sub_file), wrap(&text, max_chars))?;
        let mut dt = format!(
            "drawtext=fontfile=body.ttf:textfile={sub_file}:expansion=none:fontsize={fs}:fontcolor={}:borderw={}:bordercolor=black:line_spacing={}:x=(w-text_w)/2:y={y}:enable='between(t,{:.2},{:.2})'",
            hex(&sub["color"]), f(&sub["outline"], 4.0), (fs * 0.2).round(), t, t + len
        );
        if sub["box"].as_bool().unwrap_or(false) {
            dt += &format!(":box=1:boxcolor={}@0.65:boxborderw={}", hex(&sub["boxColor"]), (fs * 0.35).round());
        }
        post.push(dt);
        t += len;
    }
    let fade = f(&style["fade"], 0.0);
    if fade > 0.0 {
        post.push(format!("fade=t=in:st=0:d={fade}"));
        post.push(format!("fade=t=out:st={:.2}:d={fade}", (d - fade).max(0.0)));
    }

    let inputs: String = (0..visuals.len()).map(|k| format!("[v{k}]")).collect();
    graph.push(format!("{inputs}concat=n={}:v=1:a=0[cat]", visuals.len()));
    graph.push(format!("[cat]{}[vout]", post.join(",")));

    args.extend([
        s("-filter_complex"), graph.join(";"),
        s("-map"), s("[vout]"), s("-map"), format!("{}:a", visuals.len()),
        s("-af"), s("apad"), s("-t"), s(d),
        s("-r"), s(FPS), s("-c:v"), s("libx264"), s("-preset"), s("veryfast"), s("-crf"), s("21"), s("-pix_fmt"), s("yuv420p"),
        s("-c:a"), s("aac"), s("-b:a"), s("160k"), s("-ar"), s("44100"), s("-ac"), s("2"),
        s(out),
    ]);
    ffmpeg(&args, job).await?;
    Ok(d)
}

pub async fn concat_scenes(job: &Path, segments: &[String], music: Option<&Path>, music_volume: f64, out: &str) -> Result<()> {
    let list: String = segments.iter().map(|s| format!("file '{s}'\n")).collect();
    std::fs::write(job.join("list.txt"), list)?;
    let joined = if music.is_some() { "joined.mp4" } else { out };
    ffmpeg(&[s("-f"), s("concat"), s("-safe"), s("0"), s("-i"), s("list.txt"), s("-c"), s("copy"), s("-movflags"), s("+faststart"), s(joined)], job).await?;
    if let Some(m) = music {
        ffmpeg(
            &[
                s("-i"), s(joined), s("-stream_loop"), s("-1"), s("-i"), m.to_string_lossy().to_string(),
                s("-filter_complex"), format!("[1:a]volume={music_volume}[m];[0:a][m]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[a]"),
                s("-map"), s("0:v"), s("-map"), s("[a]"), s("-c:v"), s("copy"), s("-c:a"), s("aac"), s("-b:a"), s("192k"),
                s("-movflags"), s("+faststart"), s(out),
            ],
            job,
        )
        .await?;
    }
    Ok(())
}

pub async fn make_thumbnail(job: &Path, visual: Option<&Value>, text: &str, color: &str) -> Result<()> {
    let src = match visual.and_then(|v| v["type"].as_str()) {
        Some("photo") => visual.unwrap()["file"].as_str().unwrap_or_default().to_string(),
        Some("video") => {
            let file = visual.unwrap()["file"].as_str().unwrap_or_default();
            ffmpeg(&[s("-ss"), s("1"), s("-i"), s(file), s("-frames:v"), s("1"), s("thumb_src.jpg")], job).await?;
            s("thumb_src.jpg")
        }
        _ => {
            let c = visual.map(|v| v["colors"].clone()).unwrap_or(json!(["0x0f172a", "0x312e81"]));
            ffmpeg(&[s("-f"), s("lavfi"), s("-i"),
                format!("gradients=s=1280x720:c0={}:c1={}", c[0].as_str().unwrap_or("0x0f172a"), c[1].as_str().unwrap_or("0x312e81")),
                s("-frames:v"), s("1"), s("thumb_src.png")], job).await?;
            s("thumb_src.png")
        }
    };
    let words = text.to_uppercase();
    let wrapped = wrap(&words, 14);
    let lines = wrapped.lines().count().max(1);
    std::fs::write(job.join("thumb.txt"), &wrapped)?;
    let size = 150.min(560 / lines);
    let col = hex(&json!(color));
    let vf = [
        s("scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720"),
        s("eq=contrast=1.2:saturation=1.35"),
        s("vignette=PI/4"),
        format!("drawbox=x=0:y=0:w=24:h=ih:color={col}:t=fill"),
        format!("drawtext=fontfile=thumb.ttf:textfile=thumb.txt:expansion=none:fontsize={size}:fontcolor={col}:borderw=12:bordercolor=black:line_spacing=6:x=70:y=(h-text_h)/2"),
    ]
    .join(",");
    ffmpeg(&[s("-i"), src, s("-vf"), vf, s("-frames:v"), s("1"), s("-q:v"), s("2"), s("thumb.jpg")], job).await
}

/// Tira `count` quadros espaçados de um vídeo (para aprender o estilo).
pub async fn sample_frames(video: &Path, dir: &Path, count: usize) -> Result<(Vec<PathBuf>, f64)> {
    std::fs::create_dir_all(dir)?;
    let video_s = video.to_string_lossy().to_string();
    let total = duration(&video_s, dir).await?;
    let mut frames = vec![];
    for i in 0..count {
        let at = (i as f64 + 0.5) / count as f64 * total;
        let name = format!("ref_{i}.jpg");
        ffmpeg(&[s("-ss"), format!("{at:.2}"), s("-i"), video_s.clone(), s("-frames:v"), s("1"), s("-vf"), s("scale=768:-2"), s("-q:v"), s("4"), s(&name)], dir).await?;
        frames.push(dir.join(name));
    }
    Ok((frames, total))
}

#[allow(dead_code)]
pub fn job_dir(id: &str) -> PathBuf {
    store::output_dir().join(id)
}
