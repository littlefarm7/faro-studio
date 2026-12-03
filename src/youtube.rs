//! YouTube por REST: caçada de ideias (chave de API), conexão de canais (OAuth),
//! upload resumível e métricas do painel.
use crate::store::{settings, CHANNELS};
use anyhow::{anyhow, bail, Result};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Path;

pub const REDIRECT_PATH: &str = "/oauth/callback";
const API: &str = "https://www.googleapis.com/youtube/v3";
const SCOPES: &str = "https://www.googleapis.com/auth/youtube.upload \
    https://www.googleapis.com/auth/youtube.readonly \
    https://www.googleapis.com/auth/yt-analytics.readonly \
    https://www.googleapis.com/auth/yt-analytics-monetary.readonly";

async fn check(res: reqwest::Response) -> Result<Value> {
    let status = res.status();
    let data: Value = res.json().await.unwrap_or(json!({}));
    if !status.is_success() {
        let msg = data["error"]["message"]
            .as_str()
            .or(data["error_description"].as_str())
            .or(data["error"].as_str())
            .unwrap_or("erro desconhecido");
        bail!("Google {status}: {msg}");
    }
    Ok(data)
}

fn num(v: &Value) -> f64 {
    v.as_str().and_then(|s| s.parse().ok()).or(v.as_f64()).unwrap_or(0.0)
}

// ---------- Caçada de ideias ----------
pub async fn hunt(params: &Value) -> Result<Value> {
    let key = settings::str("youtubeKey");
    if key.is_empty() {
        bail!("Defina a chave da YouTube Data API em Configurações.");
    }
    let niche = params["niche"].as_str().unwrap_or("").trim();
    if niche.is_empty() {
        bail!("Escreva um nicho.");
    }
    let days = match params["days"].as_i64().unwrap_or(30) {
        d @ (7 | 30 | 90 | 365) => d,
        _ => 30,
    };
    let after = (chrono::Utc::now() - chrono::Duration::days(days)).format("%Y-%m-%dT%H:%M:%SZ").to_string();
    let mut q: Vec<(&str, String)> = vec![
        ("part", "snippet".into()),
        ("q", niche.into()),
        ("type", "video".into()),
        ("order", "viewCount".into()),
        ("publishedAfter", after),
        ("maxResults", "50".into()),
        ("videoDuration", params["duration"].as_str().unwrap_or("any").into()),
        ("key", key.clone()),
    ];
    for (k, name) in [("region", "regionCode"), ("language", "relevanceLanguage"), ("pageToken", "pageToken")] {
        if let Some(v) = params[k].as_str().filter(|v| !v.is_empty()) {
            q.push((name, v.into()));
        }
    }
    let search = check(crate::http().get(format!("{API}/search")).query(&q).send().await?).await?;
    let ids: Vec<String> = search["items"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|i| i["id"]["videoId"].as_str().map(String::from))
        .collect();
    if ids.is_empty() {
        return Ok(json!({ "items": [], "nextPageToken": null }));
    }
    let vids = check(
        crate::http()
            .get(format!("{API}/videos"))
            .query(&[("part", "snippet,statistics,contentDetails"), ("id", &ids.join(",")), ("key", &key)])
            .send()
            .await?,
    )
    .await?;
    let vids = vids["items"].as_array().cloned().unwrap_or_default();
    let mut channel_ids: Vec<String> = vids.iter().filter_map(|v| v["snippet"]["channelId"].as_str().map(String::from)).collect();
    channel_ids.sort();
    channel_ids.dedup();
    let mut chans: HashMap<String, Value> = HashMap::new();
    for chunk in channel_ids.chunks(50) {
        let r = check(
            crate::http()
                .get(format!("{API}/channels"))
                .query(&[("part", "statistics,snippet"), ("id", &chunk.join(",")), ("key", &key)])
                .send()
                .await?,
        )
        .await?;
        for c in r["items"].as_array().into_iter().flatten() {
            chans.insert(c["id"].as_str().unwrap_or("").to_string(), c.clone());
        }
    }
    let now = chrono::Utc::now();
    let mut items: Vec<Value> = vids
        .iter()
        .map(|v| {
            let sn = &v["snippet"];
            let c = chans.get(sn["channelId"].as_str().unwrap_or("")).cloned().unwrap_or(json!({}));
            let views = num(&v["statistics"]["viewCount"]);
            let subs = num(&c["statistics"]["subscriberCount"]);
            let avg = num(&c["statistics"]["viewCount"]) / num(&c["statistics"]["videoCount"]).max(1.0);
            let published = chrono::DateTime::parse_from_rfc3339(sn["publishedAt"].as_str().unwrap_or(""))
                .map(|d| d.with_timezone(&chrono::Utc))
                .unwrap_or(now);
            let age_days = ((now - published).num_seconds() as f64 / 86400.0).max(1.0);
            let round1 = |x: f64| (x * 10.0).round() / 10.0;
            json!({
                "videoId": v["id"],
                "title": sn["title"],
                "description": sn["description"],
                "channel": sn["channelTitle"],
                "channelId": sn["channelId"],
                "thumbnail": sn["thumbnails"]["high"]["url"].as_str().or(sn["thumbnails"]["default"]["url"].as_str()),
                "publishedAt": sn["publishedAt"],
                "duration": v["contentDetails"]["duration"],
                "views": views,
                "likes": num(&v["statistics"]["likeCount"]),
                "comments": num(&v["statistics"]["commentCount"]),
                "subs": subs,
                "channelAvg": avg.round(),
                "multiplier": if avg > 0.0 { round1(views / avg) } else { 0.0 },
                "viewsPerSub": if subs > 0.0 { Some((views / subs * 100.0).round() / 100.0) } else { None },
                "viewsPerDay": (views / age_days).round(),
                "url": format!("https://www.youtube.com/watch?v={}", v["id"].as_str().unwrap_or("")),
            })
        })
        .collect();
    items.sort_by(|a, b| b["multiplier"].as_f64().unwrap_or(0.0).total_cmp(&a["multiplier"].as_f64().unwrap_or(0.0)));
    Ok(json!({ "items": items, "nextPageToken": search["nextPageToken"] }))
}

// ---------- OAuth ----------
fn client_creds() -> Result<(String, String)> {
    let (id, secret) = (settings::str("googleClientId"), settings::str("googleClientSecret"));
    if id.is_empty() || secret.is_empty() {
        bail!("Defina o Client ID e o Client Secret do Google em Configurações.");
    }
    Ok((id, secret))
}

pub fn auth_url(base_url: &str) -> Result<String> {
    let (id, _) = client_creds()?;
    let redirect = format!("{base_url}{REDIRECT_PATH}");
    Ok(format!(
        "https://accounts.google.com/o/oauth2/v2/auth?client_id={}&redirect_uri={}&response_type=code&scope={}&access_type=offline&prompt={}&include_granted_scopes=true",
        urlencoding::encode(&id),
        urlencoding::encode(&redirect),
        urlencoding::encode(SCOPES),
        urlencoding::encode("consent select_account")
    ))
}

async fn token_request(form: &[(&str, &str)]) -> Result<Value> {
    let mut t = check(crate::http().post("https://oauth2.googleapis.com/token").form(form).send().await?).await?;
    let expires = t["expires_in"].as_i64().unwrap_or(3600);
    t["expiry_date"] = json!(crate::store::now_ms() + expires * 1000);
    Ok(t)
}

pub async fn finish_auth(base_url: &str, code: &str) -> Result<String> {
    let (id, secret) = client_creds()?;
    let redirect = format!("{base_url}{REDIRECT_PATH}");
    let tokens = token_request(&[
        ("code", code),
        ("client_id", &id),
        ("client_secret", &secret),
        ("redirect_uri", &redirect),
        ("grant_type", "authorization_code"),
    ])
    .await?;
    let access = tokens["access_token"].as_str().unwrap_or_default();
    let me = check(
        crate::http()
            .get(format!("{API}/channels"))
            .query(&[("part", "snippet,statistics"), ("mine", "true")])
            .bearer_auth(access)
            .send()
            .await?,
    )
    .await?;
    let ch = me["items"].get(0).cloned().ok_or_else(|| anyhow!("Essa conta Google não tem canal no YouTube."))?;
    let ch_id = ch["id"].as_str().unwrap_or_default().to_string();
    let previous = CHANNELS.get(&ch_id);
    let mut merged = previous.as_ref().map(|p| p["tokens"].clone()).filter(Value::is_object).unwrap_or(json!({}));
    for (k, v) in tokens.as_object().unwrap() {
        merged[k] = v.clone();
    }
    CHANNELS.upsert(json!({
        "id": ch_id,
        "title": ch["snippet"]["title"],
        "thumbnail": ch["snippet"]["thumbnails"]["default"]["url"],
        "tokens": merged,
        "manual": previous.map(|p| p["manual"].clone()).filter(Value::is_object).unwrap_or(json!({ "sales": 0, "partnerships": 0 })),
    }));
    Ok(ch["snippet"]["title"].as_str().unwrap_or("canal").to_string())
}

/// Access token válido do canal (renova com o refresh token se venceu).
async fn access_token(channel_id: &str) -> Result<String> {
    let ch = CHANNELS.get(channel_id).ok_or_else(|| anyhow!("Canal não conectado."))?;
    let t = &ch["tokens"];
    let expiry = t["expiry_date"].as_i64().unwrap_or(0);
    if expiry - 60_000 > crate::store::now_ms() {
        if let Some(a) = t["access_token"].as_str() {
            return Ok(a.to_string());
        }
    }
    let refresh = t["refresh_token"].as_str().ok_or_else(|| anyhow!("Reconecte o canal (sem refresh token)."))?;
    let (id, secret) = client_creds()?;
    let fresh = token_request(&[
        ("refresh_token", refresh),
        ("client_id", &id),
        ("client_secret", &secret),
        ("grant_type", "refresh_token"),
    ])
    .await?;
    let mut merged = t.clone();
    for (k, v) in fresh.as_object().unwrap() {
        merged[k] = v.clone();
    }
    CHANNELS.upsert(json!({ "id": channel_id, "tokens": merged }));
    Ok(fresh["access_token"].as_str().unwrap_or_default().to_string())
}

// ---------- Upload ----------
pub struct UploadReq<'a> {
    pub channel_id: &'a str,
    pub file: &'a Path,
    pub thumb: &'a Path,
    pub title: &'a str,
    pub description: &'a str,
    pub tags: Vec<String>,
    pub privacy: &'a str,
    pub publish_at: Option<String>,
}

pub async fn upload(r: UploadReq<'_>) -> Result<Value> {
    let token = access_token(r.channel_id).await?;
    let mut status = json!({ "privacyStatus": if r.publish_at.is_some() { "private" } else { r.privacy }, "selfDeclaredMadeForKids": false });
    if let Some(at) = &r.publish_at {
        status["publishAt"] = json!(at);
    }
    let title: String = r.title.chars().take(100).collect();
    let description: String = r.description.chars().take(4900).collect();
    let meta = json!({
        "snippet": { "title": title, "description": description, "tags": r.tags, "categoryId": "22" },
        "status": status
    });
    let size = tokio::fs::metadata(r.file).await?.len();
    let init = crate::http()
        .post("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status")
        .bearer_auth(&token)
        .header("X-Upload-Content-Length", size)
        .header("X-Upload-Content-Type", "video/mp4")
        .json(&meta)
        .send()
        .await?;
    if !init.status().is_success() {
        check(init).await?;
        unreachable!();
    }
    let location = init
        .headers()
        .get("location")
        .and_then(|l| l.to_str().ok())
        .ok_or_else(|| anyhow!("YouTube não devolveu o endereço de upload"))?
        .to_string();
    let file = tokio::fs::File::open(r.file).await?;
    let body = reqwest::Body::wrap_stream(tokio_util::io::ReaderStream::new(file));
    let res = crate::http()
        .put(location)
        .bearer_auth(&token)
        .header("Content-Type", "video/mp4")
        .header("Content-Length", size)
        .timeout(std::time::Duration::from_secs(6 * 3600))
        .body(body)
        .send()
        .await?;
    let video = check(res).await?;
    let video_id = video["id"].as_str().ok_or_else(|| anyhow!("upload sem id"))?.to_string();

    let mut thumb_error = Value::Null;
    if r.thumb.is_file() {
        let bytes = tokio::fs::read(r.thumb).await?;
        let res = crate::http()
            .post(format!("https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId={video_id}&uploadType=media"))
            .bearer_auth(&token)
            .header("Content-Type", "image/jpeg")
            .body(bytes)
            .send()
            .await?;
        // canais não verificados não podem enviar thumbnail personalizada
        if let Err(e) = check(res).await {
            thumb_error = json!(e.to_string());
        }
    }
    Ok(json!({ "videoId": video_id, "url": format!("https://youtu.be/{video_id}"), "thumbError": thumb_error }))
}

// ---------- Painel ----------
pub async fn channel_stats(channel_id: &str, days: i64) -> Result<Value> {
    let token = access_token(channel_id).await?;
    let me = check(
        crate::http()
            .get(format!("{API}/channels"))
            .query(&[("part", "snippet,statistics"), ("mine", "true")])
            .bearer_auth(&token)
            .send()
            .await?,
    )
    .await?;
    let ch = me["items"].get(0).cloned().unwrap_or(json!({}));
    let mut out = json!({
        "id": ch["id"],
        "title": ch["snippet"]["title"],
        "thumbnail": ch["snippet"]["thumbnails"]["default"]["url"],
        "subscribers": num(&ch["statistics"]["subscriberCount"]),
        "totalViews": num(&ch["statistics"]["viewCount"]),
        "videos": num(&ch["statistics"]["videoCount"]),
        "daily": [], "period": {}, "errors": []
    });
    let end = chrono::Utc::now().date_naive();
    let start = end - chrono::Duration::days(days);
    let query = |metrics: &'static str| {
        let token = token.clone();
        async move {
            check(
                crate::http()
                    .get("https://youtubeanalytics.googleapis.com/v2/reports")
                    .query(&[
                        ("ids", "channel==MINE".to_string()),
                        ("startDate", start.to_string()),
                        ("endDate", end.to_string()),
                        ("metrics", metrics.to_string()),
                        ("dimensions", "day".to_string()),
                        ("sort", "day".to_string()),
                    ])
                    .bearer_auth(token)
                    .send()
                    .await?,
            )
            .await
        }
    };
    let mut errors: Vec<String> = vec![];
    let rows = match query("views,estimatedMinutesWatched,subscribersGained,subscribersLost,estimatedRevenue").await {
        Ok(r) => Some(r),
        Err(e) => {
            errors.push(format!("Receita indisponível (canal sem monetização ou sem permissão): {e}"));
            match query("views,estimatedMinutesWatched,subscribersGained,subscribersLost").await {
                Ok(r) => Some(r),
                Err(e2) => {
                    errors.push(format!("Analytics indisponível: {e2}"));
                    None
                }
            }
        }
    };
    if let Some(rows) = rows {
        let cols: Vec<String> = rows["columnHeaders"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|c| c["name"].as_str().unwrap_or("").to_string())
            .collect();
        let daily: Vec<Value> = rows["rows"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|r| {
                let mut o = serde_json::Map::new();
                for (i, c) in cols.iter().enumerate() {
                    o.insert(c.clone(), r[i].clone());
                }
                Value::Object(o)
            })
            .collect();
        let mut period = serde_json::Map::new();
        for c in cols.iter().skip(1) {
            period.insert(c.clone(), json!(daily.iter().map(|d| d[c].as_f64().unwrap_or(0.0)).sum::<f64>()));
        }
        out["daily"] = Value::Array(daily);
        out["period"] = Value::Object(period);
    }
    out["errors"] = json!(errors);
    Ok(out)
}
