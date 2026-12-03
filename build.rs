// Se existirem arquivos em vendor/ (o CI baixa), eles são embutidos no binário:
//   vendor/ffmpeg(.exe)      -> FFmpeg dentro do executável (extraído no primeiro uso)
//   vendor/fonts/body.ttf    -> fonte das legendas
//   vendor/fonts/thumb.ttf   -> fonte das thumbnails
// Sem eles, o app procura FFmpeg e fontes no sistema.
use std::path::Path;

fn main() {
    let target_windows = std::env::var("CARGO_CFG_WINDOWS").is_ok();
    let ffmpeg = if target_windows { "vendor/ffmpeg.exe" } else { "vendor/ffmpeg" };
    for (file, cfg) in [
        (ffmpeg, "bundled_ffmpeg"),
        ("vendor/fonts/body.ttf", "bundled_body_font"),
        ("vendor/fonts/thumb.ttf", "bundled_thumb_font"),
    ] {
        println!("cargo::rustc-check-cfg=cfg({cfg})");
        println!("cargo::rerun-if-changed={file}");
        if Path::new(file).exists() {
            println!("cargo::rustc-cfg={cfg}");
        }
    }
    println!("cargo::rerun-if-changed=ui");
}
