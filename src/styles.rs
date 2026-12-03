//! Estilos de edição paramétricos. Cada estilo é um conjunto de parâmetros que
//! o editor (media.rs) transforma em filtros do FFmpeg. Estilos "aprendidos" de
//! um vídeo de referência usam o mesmo formato.
use crate::store::STYLES;
use serde_json::{json, Map, Value};

fn base() -> Value {
    json!({
        "media": "photo",
        "cut": 5.0,
        "motion": "alternate",
        "grade": { "contrast": 1.0, "saturation": 1.0, "brightness": 0.0, "gamma": 1.0, "gray": false, "hue": 0.0 },
        "grain": 0.0,
        "vignette": false,
        "blurBg": false,
        "tint": null,
        "letterbox": false,
        "fade": 0.25,
        "sub": {
            "color": "#FFFFFF", "outline": 4.0, "size": 0.055, "position": "bottom",
            "upper": false, "box": false, "boxColor": "#000000", "words": 6.0
        }
    })
}

/// Mescla `patch` sobre `target` (um nível para "grade" e "sub").
fn merge(mut target: Value, patch: &Value) -> Value {
    if let (Value::Object(t), Value::Object(p)) = (&mut target, patch) {
        for (k, v) in p {
            if (k == "grade" || k == "sub") && v.is_object() {
                if let Some(Value::Object(inner)) = t.get_mut(k) {
                    for (ik, iv) in v.as_object().unwrap() {
                        inner.insert(ik.clone(), iv.clone());
                    }
                    continue;
                }
            }
            t.insert(k.clone(), v.clone());
        }
    }
    target
}

fn preset(id: &str, name: &str, description: &str, o: Value) -> Value {
    let mut v = merge(base(), &o);
    let m = v.as_object_mut().unwrap();
    m.insert("id".into(), json!(id));
    m.insert("name".into(), json!(name));
    m.insert("description".into(), json!(description));
    m.insert("builtin".into(), json!(true));
    v
}

pub fn builtin() -> Vec<Value> {
    vec![
        preset("turbo", "Turbo", "Cortes rápidos, zoom alternado, legenda amarela no centro.", json!({
            "cut": 2.5, "grade": { "contrast": 1.1, "saturation": 1.25 },
            "sub": { "color": "#FFE600", "position": "center", "upper": true, "words": 3, "size": 0.075, "outline": 6 }
        })),
        preset("documentario", "Documentário", "Zoom lento, vinheta, legenda com caixa.", json!({
            "cut": 6, "motion": "zoomin", "vignette": true, "sub": { "box": true, "size": 0.045 }
        })),
        preset("noir", "Noir", "Preto e branco, granulado e contraste alto.", json!({
            "cut": 5, "grade": { "contrast": 1.3, "gray": true }, "grain": 25, "vignette": true
        })),
        preset("vhs", "Retrô VHS", "Cores saturadas, ruído e tom quente de fita.", json!({
            "cut": 4, "motion": "pan", "grade": { "saturation": 1.4, "contrast": 1.05 }, "grain": 30,
            "tint": { "color": "#FF8A00", "opacity": 0.12 }, "sub": { "color": "#FFE600", "upper": true }
        })),
        preset("minimal", "Minimal", "Imagem inteira sobre fundo desfocado, sem movimento.", json!({
            "cut": 6, "motion": "none", "blurBg": true, "sub": { "position": "center", "size": 0.05 }
        })),
        preset("cinema", "Cinema", "Faixas pretas, cor contida, legenda discreta.", json!({
            "cut": 5, "motion": "zoomout", "letterbox": true, "grade": { "contrast": 1.15, "saturation": 0.9 },
            "sub": { "size": 0.04, "outline": 3 }
        })),
        preset("neon", "Neon", "Saturação alta com tom magenta e legenda ciano.", json!({
            "cut": 3, "grade": { "contrast": 1.25, "saturation": 1.6 }, "tint": { "color": "#FF00C8", "opacity": 0.1 },
            "sub": { "color": "#00F0FF", "position": "center", "upper": true, "words": 4, "size": 0.065 }
        })),
        preset("pastel", "Pastel", "Claro e suave, legenda em caixa rosa.", json!({
            "cut": 5, "grade": { "brightness": 0.05, "saturation": 0.8, "contrast": 0.92 },
            "sub": { "box": true, "boxColor": "#FF7AA2" }
        })),
        preset("misterio", "Mistério", "Escuro, frio e granulado. Bom para true crime.", json!({
            "cut": 5, "motion": "zoomin", "grade": { "brightness": -0.08, "saturation": 0.6, "contrast": 1.15 },
            "tint": { "color": "#1E3A8A", "opacity": 0.18 }, "grain": 12, "vignette": true
        })),
        preset("sepia", "Sépia antigo", "Visual de foto antiga, ótimo para história.", json!({
            "cut": 6, "motion": "pan", "grade": { "gray": true, "contrast": 1.1 },
            "tint": { "color": "#704214", "opacity": 0.35 }, "grain": 20, "vignette": true, "sub": { "color": "#F5E6C8" }
        })),
        preset("stock", "Clipes de vídeo", "Usa vídeos de banco em vez de fotos.", json!({
            "media": "video", "cut": 4, "motion": "none", "sub": { "box": true }
        })),
        preset("shorts", "Shorts viral", "Clipes curtos, legenda gigante de 2 palavras.", json!({
            "media": "video", "cut": 2, "motion": "none", "grade": { "saturation": 1.2, "contrast": 1.1 },
            "sub": { "color": "#FFE600", "position": "center", "upper": true, "words": 2, "size": 0.07, "outline": 7 }
        })),
    ]
}

pub fn all() -> Vec<Value> {
    let mut v = builtin();
    v.extend(STYLES.all());
    v
}

pub fn get(id: &str) -> Value {
    let list = all();
    list.iter().find(|s| s["id"] == id).cloned().unwrap_or_else(|| list[0].clone())
}

/// Completa um estilo vindo da IA ou do usuário com os valores padrão.
pub fn normalize(raw: &Value) -> Value {
    let mut v = merge(base(), raw);
    if let Value::Object(m) = &mut v {
        m.insert("builtin".into(), json!(false));
        if !m.contains_key("name") {
            m.insert("name".into(), json!("Estilo novo"));
        }
    }
    v
}

#[allow(dead_code)]
pub fn as_map(v: &Value) -> Map<String, Value> {
    v.as_object().cloned().unwrap_or_default()
}
