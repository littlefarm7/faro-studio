//! Narração com as vozes neurais do Microsoft Edge (gratuitas, sem chave).
//! Implementa o mesmo protocolo de WebSocket que o navegador Edge usa no "Ler em voz alta".
use anyhow::{anyhow, bail, Context, Result};
use futures_util::{SinkExt, StreamExt};
use rand::Rng;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::Path;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::OnceLock;
use tokio::sync::Mutex;
use tokio_tungstenite::tungstenite::{client::IntoClientRequest, http::HeaderValue, Message};

const TOKEN: &str = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const WSS_URL: &str = "wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1";
const GEC_VERSION: &str = "2-143.0.3650.96";
const USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0";
const ORIGIN: &str = "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold";
const EDGE_COPYRIGHT: &str = "Copyright (C) Microsoft Corporation. All rights reserved.";

/// Diferença (em segundos) entre o relógio do servidor e o local.
static CLOCK_OFFSET: AtomicI64 = AtomicI64::new(0);

// ---------- Sec-MS-GEC v2: "<CS64>-<SHA-256>" ----------
fn swap_halves(v: u32) -> u32 {
    v.rotate_left(16)
}
fn swap_term(word: u32, key: u32, m: (u32, u32, u32)) -> u32 {
    let sum = word.wrapping_mul(key).wrapping_add(swap_halves(word).wrapping_mul(m.0));
    let product = swap_halves(sum).wrapping_mul(m.1);
    swap_halves(product).wrapping_mul(m.2).wrapping_add(product)
}
fn swap_and_multiply(mut v: u32, ms: [u32; 4]) -> u32 {
    for m in ms {
        v = swap_halves(v).wrapping_mul(m);
    }
    v
}
fn cs64(message: &[u8], digest: &[u8]) -> [u8; 8] {
    const SWAP1: (u32, u32, u32) = (0xEF0569FB, 0x76F50F34, 0xC3EFEA97);
    const SWAP2: (u32, u32, u32) = (0xC31713DB, 0x1881CE3C, 0x35BD1EC9);
    const MIX1: [u32; 4] = [0xCF98B111, 0x87085B9F, 0x12CEB96D, 0x257E1D83];
    const MIX2: [u32; 4] = [0xA27416F5, 0xD38396FF, 0x7C932B89, 0xBFA49F69];
    let key1 = u32::from_le_bytes(digest[0..4].try_into().unwrap()) | 1;
    let key2 = u32::from_le_bytes(digest[4..8].try_into().unwrap()) | 1;
    let mut padded = message.to_vec();
    padded.resize(message.len().div_ceil(8) * 8, 0);
    let (mut swap_sum, mut last_swap, mut mix, mut mix_sum) = (0u32, 0u32, 0u32, 0u32);
    for chunk in padded.chunks(8) {
        let w1 = u32::from_le_bytes(chunk[0..4].try_into().unwrap());
        let w2 = u32::from_le_bytes(chunk[4..8].try_into().unwrap());
        let first_swap = swap_term(w1, key1, SWAP1);
        last_swap = swap_term(w2, key2, SWAP2);
        swap_sum = swap_sum.wrapping_add(first_swap).wrapping_add(last_swap);
        mix = swap_and_multiply(mix.wrapping_add(w1).wrapping_mul(key1), MIX1);
        mix_sum = mix_sum.wrapping_add(mix);
        mix = swap_and_multiply(mix.wrapping_add(w2).wrapping_mul(key2), MIX2);
        mix_sum = mix_sum.wrapping_add(mix);
    }
    let mut out = [0u8; 8];
    out[0..4].copy_from_slice(&(last_swap ^ mix).to_le_bytes());
    out[4..8].copy_from_slice(&(swap_sum ^ mix_sum).to_le_bytes());
    out
}
fn upper_hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02X}")).collect()
}
fn sec_ms_gec() -> String {
    let now = chrono::Utc::now().timestamp() + CLOCK_OFFSET.load(Ordering::Relaxed);
    let ticks = (now + 11_644_473_600) as u64;
    let rounded = ticks - ticks % 300;
    let message = format!("{EDGE_COPYRIGHT}{}{TOKEN}", rounded * 10_000_000);
    let digest = Sha256::digest(message.as_bytes());
    format!("{}-{}", upper_hex(&cs64(message.as_bytes(), &digest)), upper_hex(&digest))
}

fn random_hex(n: usize) -> String {
    let mut rng = rand::thread_rng();
    (0..n).map(|_| format!("{:02x}", rng.gen::<u8>())).collect()
}

fn escape_xml(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

// ---------- vozes ----------
static VOICES: OnceLock<Mutex<Option<Value>>> = OnceLock::new();

pub async fn list_voices() -> Result<Value> {
    let lock = VOICES.get_or_init(|| Mutex::new(None));
    let mut guard = lock.lock().await;
    if let Some(v) = guard.as_ref() {
        return Ok(v.clone());
    }
    let url = format!(
        "https://speech.platform.bing.com/consumer/speech/synthesize/readaloud/voices/list?trustedclienttoken={TOKEN}"
    );
    let raw: Vec<Value> = crate::http()
        .get(url)
        .header("User-Agent", USER_AGENT)
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    let mut voices: Vec<Value> = raw
        .iter()
        .map(|v| {
            json!({
                "id": v["ShortName"], "locale": v["Locale"], "gender": v["Gender"], "name": v["FriendlyName"]
            })
        })
        .collect();
    voices.sort_by_key(|v| (v["locale"].as_str().unwrap_or("").to_string(), v["id"].as_str().unwrap_or("").to_string()));
    let v = Value::Array(voices);
    *guard = Some(v.clone());
    Ok(v)
}

// ---------- síntese ----------
async fn synth_once(text: &str, voice: &str, rate: &str) -> Result<Vec<u8>> {
    let url = format!(
        "{WSS_URL}?TrustedClientToken={TOKEN}&Sec-MS-GEC={}&Sec-MS-GEC-Version={GEC_VERSION}&ConnectionId={}",
        sec_ms_gec(),
        random_hex(16)
    );
    let mut req = url.into_client_request()?;
    req.headers_mut().insert("User-Agent", HeaderValue::from_static(USER_AGENT));
    req.headers_mut().insert("Origin", HeaderValue::from_static(ORIGIN));
    req.headers_mut().insert("Pragma", HeaderValue::from_static("no-cache"));
    req.headers_mut().insert("Cache-Control", HeaderValue::from_static("no-cache"));

    let (mut ws, _) = match tokio_tungstenite::connect_async(req).await {
        Ok(ok) => ok,
        Err(tokio_tungstenite::tungstenite::Error::Http(resp)) => {
            // 403 costuma ser relógio fora de hora: ajusta pelo horário do servidor.
            if let Some(date) = resp.headers().get("date").and_then(|d| d.to_str().ok()) {
                if let Ok(server) = chrono::DateTime::parse_from_rfc2822(date) {
                    CLOCK_OFFSET.store(server.timestamp() - chrono::Utc::now().timestamp(), Ordering::Relaxed);
                }
            }
            bail!("servidor de voz recusou a conexão ({})", resp.status());
        }
        Err(e) => return Err(e.into()),
    };

    let config = "Content-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n\
        {\"context\":{\"synthesis\":{\"audio\":{\"metadataoptions\":{\"sentenceBoundaryEnabled\":\"false\",\"wordBoundaryEnabled\":\"false\"},\"outputFormat\":\"audio-24khz-48kbitrate-mono-mp3\"}}}}";
    ws.send(Message::Text(config.into())).await?;

    let locale: String = voice.split('-').take(2).collect::<Vec<_>>().join("-");
    let ssml = format!(
        "<speak version=\"1.0\" xmlns=\"http://www.w3.org/2001/10/synthesis\" xmlns:mstts=\"https://www.w3.org/2001/mstts\" xml:lang=\"{locale}\">\
         <voice name=\"{voice}\"><prosody pitch=\"+0Hz\" rate=\"{rate}\" volume=\"+0%\">{}</prosody></voice></speak>",
        escape_xml(text)
    );
    let request_id = random_hex(16);
    let msg = format!(
        "X-RequestId:{request_id}\r\nContent-Type:application/ssml+xml\r\nPath:ssml\r\n\r\n{ssml}"
    );
    ws.send(Message::Text(msg.into())).await?;

    let mut audio = Vec::new();
    loop {
        let next = tokio::time::timeout(std::time::Duration::from_secs(60), ws.next())
            .await
            .map_err(|_| anyhow!("tempo esgotado esperando a voz"))?;
        match next {
            Some(Ok(Message::Text(t))) => {
                if t.as_str().contains("Path:turn.end") {
                    break;
                }
            }
            Some(Ok(Message::Binary(b))) => {
                if b.len() < 2 {
                    continue;
                }
                let header_len = u16::from_be_bytes([b[0], b[1]]) as usize;
                if b.len() < 2 + header_len {
                    continue;
                }
                let headers = String::from_utf8_lossy(&b[2..2 + header_len]);
                if headers.contains("Path:audio") {
                    audio.extend_from_slice(&b[2 + header_len..]);
                }
            }
            Some(Ok(Message::Close(_))) | None => bail!("conexão de voz fechou antes do fim"),
            Some(Ok(_)) => {}
            Some(Err(e)) => return Err(e.into()),
        }
    }
    let _ = ws.close(None).await;
    if audio.is_empty() {
        bail!("o servidor de voz não devolveu áudio");
    }
    Ok(audio)
}

/// Gera `<dir>/audio.mp3` com a fala do texto. `rate`: "+10%", "-5%", etc.
pub async fn synthesize(text: &str, voice: &str, rate: &str, dir: &Path) -> Result<()> {
    std::fs::create_dir_all(dir)?;
    let mut last = None;
    for attempt in 0..3 {
        match synth_once(text, voice, rate).await {
            Ok(bytes) => {
                std::fs::write(dir.join("audio.mp3"), bytes)?;
                return Ok(());
            }
            Err(e) => {
                last = Some(e);
                tokio::time::sleep(std::time::Duration::from_millis(1500 * (attempt + 1))).await;
            }
        }
    }
    Err(last.unwrap()).context(format!("falha na voz ({voice})"))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn gec_format() {
        let g = sec_ms_gec();
        let (a, b) = g.split_once('-').unwrap();
        assert_eq!(a.len(), 16);
        assert_eq!(b.len(), 64);
    }
}
