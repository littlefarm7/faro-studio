//! Integração com o OpenCode instalado no computador.
//!
//! Os modelos gratuitos do OpenCode Zen só podem ser usados pelo próprio
//! OpenCode, então o Faro Studio não chama a API deles: ele roda
//! `opencode run --format json` e lê a resposta. Quem fala com o modelo é o
//! OpenCode do usuário, com a conta e as regras dele.
use crate::store::{self, settings};
use anyhow::{anyhow, bail, Context, Result};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use tokio::io::AsyncWriteExt;

const NAMES: &[&str] = if cfg!(windows) { &["opencode.exe", "opencode.cmd", "opencode.bat"] } else { &["opencode"] };

/// Acha o executável do OpenCode: caminho em Ajustes, PATH e pastas comuns de instalação.
pub fn locate() -> Option<PathBuf> {
    let custom = settings::str("opencodePath");
    if !custom.is_empty() && Path::new(&custom).is_file() {
        return Some(custom.into());
    }
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
    if let Some(home) = dirs::home_dir() {
        dirs.push(home.join(".opencode").join("bin"));
        dirs.push(home.join(".local").join("bin"));
        dirs.push(home.join(".bun").join("bin"));
        dirs.push(home.join("AppData").join("Roaming").join("npm"));
    }
    dirs.extend(["/usr/local/bin", "/opt/homebrew/bin", "/usr/bin"].map(PathBuf::from));
    dirs.iter().flat_map(|d| NAMES.iter().map(move |n| d.join(n))).find(|p| p.is_file())
}

fn command(exe: &Path) -> tokio::process::Command {
    let is_script = exe.extension().map(|e| e.eq_ignore_ascii_case("cmd") || e.eq_ignore_ascii_case("bat")).unwrap_or(false);
    let mut cmd = if is_script {
        let mut c = tokio::process::Command::new("cmd");
        c.arg("/C").arg(exe);
        c
    } else {
        tokio::process::Command::new(exe)
    };
    // Pasta vazia e só nossa: o agente não enxerga nem mexe em arquivos do usuário.
    let work = store::data_dir().join("opencode-work");
    let _ = std::fs::create_dir_all(&work);
    cmd.current_dir(work).kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    cmd
}

/// Lista os modelos que o OpenCode oferece (`opencode models`), gratuitos primeiro.
pub async fn status() -> Value {
    let Some(exe) = locate() else {
        return json!({ "installed": false, "models": [] });
    };
    let out = tokio::time::timeout(std::time::Duration::from_secs(60), command(&exe).arg("models").output()).await;
    let (models, error) = match out {
        Ok(Ok(o)) if o.status.success() => {
            let text = String::from_utf8_lossy(&o.stdout);
            let mut list: Vec<String> = text
                .lines()
                .map(|l| l.trim())
                .filter(|l| l.contains('/') && !l.contains(' '))
                .map(String::from)
                .collect();
            list.sort_by_key(|m| (!is_free(m), m.clone()));
            list.dedup();
            (list, None)
        }
        Ok(Ok(o)) => (vec![], Some(String::from_utf8_lossy(&o.stderr).trim().to_string())),
        Ok(Err(e)) => (vec![], Some(e.to_string())),
        Err(_) => (vec![], Some("o OpenCode demorou demais para responder".into())),
    };
    let models: Vec<Value> = models.iter().map(|m| json!({ "id": m, "free": is_free(m) })).collect();
    json!({ "installed": true, "path": exe.to_string_lossy(), "models": models, "error": error })
}

fn is_free(model: &str) -> bool {
    model.starts_with("opencode/") && (model.ends_with("-free") || model.contains("big-pickle"))
}

/// Envia um pedido ao OpenCode e devolve o texto da resposta.
async fn ask(prompt: &str, images: &[PathBuf]) -> Result<String> {
    let exe = locate().ok_or_else(|| anyhow!("OpenCode não encontrado. Instale em opencode.ai ou escolha o Claude em Ajustes."))?;
    let mut cmd = command(&exe);
    cmd.args(["run", "--format", "json", "--archived", "--title", "Faro Studio"]);
    let model = settings::str("opencodeModel");
    if !model.is_empty() {
        cmd.args(["--model", &model]);
    }
    for img in images {
        cmd.arg("--file").arg(img);
    }
    let mut child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .context("não consegui abrir o OpenCode")?;
    // O pedido vai pelo stdin: sem limite de tamanho da linha de comando.
    let mut stdin = child.stdin.take().unwrap();
    stdin.write_all(prompt.as_bytes()).await?;
    drop(stdin);
    let out = tokio::time::timeout(std::time::Duration::from_secs(15 * 60), child.wait_with_output())
        .await
        .map_err(|_| anyhow!("o OpenCode passou de 15 minutos sem terminar"))??;

    let mut text = String::new();
    let mut error = None;
    for line in String::from_utf8_lossy(&out.stdout).lines() {
        let Ok(ev) = serde_json::from_str::<Value>(line) else { continue };
        match ev["type"].as_str() {
            Some("text") => text.push_str(ev["part"]["text"].as_str().unwrap_or("")),
            Some("error") => error = ev["error"]["message"].as_str().map(String::from),
            _ => {}
        }
    }
    if let Some(e) = error {
        bail!("OpenCode: {e}");
    }
    if text.trim().is_empty() {
        let err = String::from_utf8_lossy(&out.stderr);
        bail!("OpenCode não devolveu resposta. {}", err.trim().chars().take(400).collect::<String>());
    }
    Ok(text)
}

/// Pega o primeiro objeto JSON do texto (modelos às vezes cercam com ``` ou comentários).
fn extract_json(text: &str) -> Option<Value> {
    let start = text.find('{')?;
    let end = text.rfind('}')?;
    serde_json::from_str(&text[start..=end]).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn json_inside_fences() {
        let v = extract_json("Claro!\n```json\n{\"title\": \"x\", \"scenes\": [{\"narration\": \"a\"}]}\n```").unwrap();
        assert_eq!(v["title"], "x");
        assert!(extract_json("sem json aqui").is_none());
    }
    #[test]
    fn free_models() {
        assert!(is_free("opencode/big-pickle"));
        assert!(is_free("opencode/deepseek-v4.1-flash-free"));
        assert!(!is_free("anthropic/claude-opus-5-5"));
    }
}

/// Mesmo contrato do Claude: devolve um JSON no formato do esquema.
pub async fn structured(system: Option<&str>, prompt: &str, schema: &Value, images: &[PathBuf]) -> Result<Value> {
    let full = format!(
        "{}{prompt}\n\nNão use ferramentas nem leia ou crie arquivos. Responda SOMENTE com um objeto JSON válido que siga \
         exatamente este JSON Schema, sem texto antes ou depois e sem cercas de código:\n{}",
        system.map(|s| format!("{s}\n\n")).unwrap_or_default(),
        serde_json::to_string(schema)?
    );
    let mut last = String::new();
    for _ in 0..2 {
        let text = ask(&full, images).await?;
        if let Some(v) = extract_json(&text) {
            return Ok(v);
        }
        last = text;
    }
    bail!("O modelo do OpenCode não devolveu um JSON válido. Início da resposta: {}", last.chars().take(200).collect::<String>())
}
