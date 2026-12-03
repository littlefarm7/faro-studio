//! Roteiro, SEO e aprendizado de estilo. Dois "cérebros":
//! - OpenCode (grátis): usa os modelos do OpenCode instalado no computador (opencode.rs).
//! - Claude (pago): API da Anthropic por HTTP direto (não há SDK oficial para Rust),
//!   com saída estruturada por JSON Schema.
use crate::opencode;
use crate::store::settings;
use anyhow::{anyhow, bail, Result};
use base64::Engine;
use serde_json::{json, Value};
use std::path::PathBuf;

const API_URL: &str = "https://api.anthropic.com/v1/messages";
const API_VERSION: &str = "2026-10-21";

/// "opencode" ou "claude". Sem escolha salva: Claude se houver chave, senão OpenCode.
pub fn provider() -> String {
    match settings::str("aiProvider").as_str() {
        "claude" => "claude".into(),
        "opencode" => "opencode".into(),
        _ if !settings::str("anthropicKey").is_empty() => "claude".into(),
        _ => "opencode".into(),
    }
}

fn api_key() -> Result<String> {
    let key = settings::str("anthropicKey");
    if !key.is_empty() {
        return Ok(key);
    }
    std::env::var("ANTHROPIC_API_KEY").map_err(|_| anyhow!("Coloque a chave do Claude em Ajustes, ou escolha o OpenCode (grátis)."))
}

fn model() -> String {
    let m = settings::str("claudeModel");
    if m.is_empty() { "claude-opus-5-5".into() } else { m }
}

/// Pede um JSON no formato do esquema ao cérebro escolhido.
async fn structured(system: Option<&str>, prompt: &str, images: &[PathBuf], schema: Value, max_tokens: u32) -> Result<Value> {
    if provider() == "opencode" {
        return opencode::structured(system, prompt, &schema, images).await;
    }
    let mut content: Vec<Value> = vec![];
    for f in images {
        let data = base64::engine::general_purpose::STANDARD.encode(std::fs::read(f)?);
        content.push(json!({ "type": "image", "source": { "type": "base64", "media_type": "image/jpeg", "data": data } }));
    }
    content.push(json!({ "type": "text", "text": prompt }));
    claude(system, Value::Array(content), schema, max_tokens).await
}

/// Faz o pedido ao Claude e devolve o JSON já validado pelo esquema.
async fn claude(system: Option<&str>, content: Value, schema: Value, max_tokens: u32) -> Result<Value> {
    let mut body = json!({
        "model": model(),
        "max_tokens": max_tokens,
        "messages": [{ "role": "user", "content": content }],
        "output_config": { "effort": "medium", "format": { "type": "json_schema", "schema": schema } }
    });
    if let Some(s) = system {
        body["system"] = json!(s);
    }
    let res = crate::http()
        .post(API_URL)
        .header("x-api-key", api_key()?)
        .header("anthropic-version", API_VERSION)
        .header("content-type", "application/json")
        .timeout(std::time::Duration::from_secs(600))
        .json(&body)
        .send()
        .await?;
    let status = res.status();
    let data: Value = res.json().await.unwrap_or(json!({}));
    if !status.is_success() {
        let msg = data["error"]["message"].as_str().unwrap_or("erro desconhecido");
        match status.as_u16() {
            401 => bail!("Chave da Anthropic inválida."),
            429 => bail!("Limite de uso da Anthropic atingido, tente de novo em instantes."),
            _ => bail!("Claude respondeu {status}: {msg}"),
        }
    }
    match data["stop_reason"].as_str() {
        Some("refusal") => bail!(
            "O Claude recusou o pedido ({}).",
            data["stop_details"]["category"].as_str().unwrap_or("sem categoria")
        ),
        Some("max_tokens") => bail!("Resposta cortada por limite de tokens. Reduza a duração."),
        _ => {}
    }
    let text = data["content"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|b| b["type"] == "text")
        .and_then(|b| b["text"].as_str())
        .ok_or_else(|| anyhow!("A resposta do Claude veio sem texto."))?;
    serde_json::from_str(text).map_err(|_| anyhow!("A resposta do Claude não veio no formato esperado."))
}

// ---------- esquemas ----------
fn obj(props: Value) -> Value {
    let required: Vec<String> = props.as_object().unwrap().keys().cloned().collect();
    json!({ "type": "object", "properties": props, "required": required, "additionalProperties": false })
}
fn st(desc: &str) -> Value {
    json!({ "type": "string", "description": desc })
}
fn num(desc: &str) -> Value {
    json!({ "type": "number", "description": desc })
}
fn boolean() -> Value {
    json!({ "type": "boolean" })
}
fn en(values: &[&str]) -> Value {
    json!({ "type": "string", "enum": values })
}

fn script_schema() -> Value {
    obj(json!({
        "title": st("Título do vídeo para o YouTube, até 90 caracteres, com curiosidade forte"),
        "description": st("Descrição otimizada para SEO, 3 a 5 parágrafos curtos, com palavras-chave naturais"),
        "tags": { "type": "array", "items": { "type": "string" }, "description": "15 a 25 tags relevantes" },
        "hashtags": { "type": "array", "items": { "type": "string" }, "description": "3 hashtags sem espaço, começando com #" },
        "thumbnailText": st("Texto da thumbnail: 2 a 5 palavras de impacto, diferente do título"),
        "scenes": {
            "type": "array",
            "description": "Cenas em ordem; a primeira é o gancho",
            "items": obj(json!({
                "narration": st("Fala do narrador nesta cena, 1 a 3 frases"),
                "query": st("Busca curta EM INGLÊS para achar imagem/vídeo de banco que ilustre a cena")
            }))
        }
    }))
}

fn style_schema() -> Value {
    obj(json!({
        "name": st("nome curto e original"),
        "description": st("uma frase"),
        "media": en(&["photo", "video"]),
        "cut": num("segundos médios entre cortes, 1.5 a 8"),
        "motion": en(&["zoomin", "zoomout", "pan", "alternate", "none"]),
        "grade": obj(json!({
            "contrast": num("0.8 a 1.5"), "saturation": num("0 a 2"), "brightness": num("-0.2 a 0.2"),
            "gamma": num("0.8 a 1.3"), "gray": boolean(), "hue": num("rotação de matiz em graus, normalmente 0")
        })),
        "grain": num("0 a 40"),
        "vignette": boolean(),
        "blurBg": boolean(),
        "tint": { "anyOf": [ obj(json!({ "color": st("#RRGGBB"), "opacity": num("0 a 0.4") })), { "type": "null" } ] },
        "letterbox": boolean(),
        "fade": num("0 a 0.6"),
        "sub": obj(json!({
            "color": st("#RRGGBB"), "outline": num("0 a 8"),
            "size": num("fração do menor lado do vídeo, 0.035 a 0.08"),
            "position": en(&["bottom", "center"]), "upper": boolean(), "box": boolean(),
            "boxColor": st("#RRGGBB"), "words": num("palavras por legenda, 1 a 8")
        }))
    }))
}

fn field<'a>(m: &'a Value, k: &str, default: &'a str) -> &'a str {
    m[k].as_str().filter(|s| !s.trim().is_empty()).unwrap_or(default)
}

pub async fn write_script(mold: &Value, topic: &str, reference: &Value) -> Result<Value> {
    let minutes = mold["minutes"].as_f64().filter(|m| *m > 0.0).unwrap_or(8.0);
    let words = (minutes * 150.0).round();
    let system = "Você é roteirista de canais do YouTube sem rosto (narração + imagens).\n\
        Escreva roteiros ORIGINAIS: use a referência só como inspiração de tema e ângulo, nunca copie frases dela.\n\
        Gancho forte nos primeiros 10 segundos, ritmo de retenção, frases curtas e fáceis de narrar em voz sintética.\n\
        Não escreva marcações como [música] ou (pausa) na narração; só o que o narrador fala.\n\
        Fatos precisam ser verdadeiros; se não tiver certeza, não afirme.";
    let format = if mold["format"] == "9:16" { "Shorts vertical (até 60s)" } else { "vídeo horizontal" };
    let mut prompt = format!(
        "MOLDE DO CANAL\n- Nicho: {}\n- Idioma da narração e do SEO: {}\n- Tom: {}\n- Público: {}\n- Formato: {format}\n\
         - Duração alvo: ~{minutes} min (~{words} palavras de narração no total)\n- Chamada final / produto: {}\n\
         - Link do produto para a descrição: {}\n- Instruções extras: {}\n\nTEMA DO VÍDEO\n{topic}\n",
        field(mold, "niche", "-"),
        field(mold, "language", "português do Brasil"),
        field(mold, "tone", "envolvente"),
        field(mold, "audience", "geral"),
        field(mold, "cta", "peça para se inscrever no canal"),
        field(mold, "productLink", "nenhum"),
        field(mold, "instructions", "nenhuma"),
    );
    if reference.is_object() {
        let desc: String = reference["description"].as_str().unwrap_or("").chars().take(1200).collect();
        prompt += &format!(
            "\nVÍDEO DE REFERÊNCIA QUE BOMBOU (só inspiração)\nTítulo: {}\nCanal: {}\nDescrição: {desc}\n",
            reference["title"].as_str().unwrap_or(""),
            reference["channel"].as_str().unwrap_or("")
        );
    }
    prompt += "\nDivida a narração em cenas de 20 a 45 palavras. Escreva título, descrição, tags e texto de thumbnail no idioma do canal.";
    let mut script = structured(Some(system), &prompt, &[], script_schema(), 16000).await?;
    // Modelos sem saída estruturada (OpenCode) podem pular campos: completa o que faltar.
    let scenes: Vec<Value> = script["scenes"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|s| {
            let narration = s["narration"].as_str().or(s.as_str())?.trim().to_string();
            (!narration.is_empty()).then(|| json!({ "narration": narration, "query": s["query"].as_str().unwrap_or("cinematic") }))
        })
        .collect();
    if scenes.is_empty() {
        bail!("O roteiro veio sem cenas. Tente de novo ou troque o modelo em Ajustes.");
    }
    script["scenes"] = json!(scenes);
    if !script["title"].is_string() {
        script["title"] = json!(topic);
    }
    for key in ["description", "thumbnailText"] {
        if !script[key].is_string() {
            script[key] = json!(if key == "thumbnailText" { topic } else { "" });
        }
    }
    for key in ["tags", "hashtags"] {
        if !script[key].is_array() {
            script[key] = json!([]);
        }
    }
    Ok(script)
}

/// Olha quadros de um vídeo de referência e devolve parâmetros de edição.
pub async fn learn_style(frames: &[PathBuf], total_seconds: f64, hint: &str) -> Result<Value> {
    let extra = if hint.trim().is_empty() { String::new() } else { format!(" Observação do usuário: {hint}") };
    let prompt = format!(
        "Estes são {} quadros espaçados de um vídeo de {}s. Descreva o estilo de edição como parâmetros para um editor \
         automático baseado em FFmpeg: correção de cor, granulado, vinheta, tom, faixas pretas, tipo de movimento nas imagens, \
         ritmo de cortes e aparência das legendas (cor, tamanho, posição, maiúsculas, caixa, palavras por legenda). \
         Se não houver legenda visível, proponha uma que combine com o visual. Dê um nome curto e original ao estilo.{extra}",
        frames.len(),
        total_seconds.round()
    );
    structured(None, &prompt, frames, style_schema(), 8000).await
}
