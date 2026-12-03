# Faro Studio

App para canais "dark" do YouTube. Ele caça vídeos que bombaram num nicho, guarda o molde de cada canal e produz o vídeo inteiro: roteiro, voz, edição, legenda, thumbnail e SEO. Depois envia para o YouTube e mostra as métricas de todos os canais num painel.

É um único programa em Rust, com a interface e o FFmpeg embutidos. Ao abrir, ele aparece numa janela do navegador em `http://localhost:4545`.

## Baixar

Os executáveis estão em [Releases](https://github.com/littlefarm7/faro-studio/releases/latest):

| Sistema | Arquivo |
|---|---|
| Windows 10/11 | `faro-studio-windows-x64.exe` (portátil, sem instalar) |
| Linux | `faro-studio-linux-x86_64.AppImage`, `.deb` ou `.tar.gz` |
| macOS | `faro-studio-macos-arm64.dmg` (Apple Silicon) ou `faro-studio-macos-x64.dmg` (Intel) |

No Windows, os dados ficam na pasta `faro-data`, ao lado do `.exe`. No Linux e no macOS, ficam na pasta de dados do usuário (`~/.local/share/faro-studio` ou `~/Library/Application Support/faro-studio`). A variável `FARO_DATA` troca esse local.

## Chaves (aba Configurações)

| Para quê | Onde conseguir | Custo |
|---|---|---|
| Roteiro e SEO, opção grátis | [OpenCode](https://opencode.ai) instalado no computador, usando os modelos gratuitos dele | grátis |
| Roteiro, SEO e "aprender estilo", opção paga | Chave da API Anthropic em console.anthropic.com | pago por uso |
| Caçada de ideias | Google Cloud → ative **YouTube Data API v3** → Credenciais → Chave de API | grátis (cota diária) |
| Upload e Painel | Google Cloud → ative também a **YouTube Analytics API** → ID do cliente OAuth do tipo **Aplicativo da Web**, com o URI `http://localhost:4545/oauth/callback` | grátis |
| Fotos e vídeos de banco | pexels.com/api | grátis |
| Voz | vozes neurais do Microsoft Edge | grátis, sem chave |

Enquanto o app OAuth estiver em modo "Teste" no Google Cloud, adicione seu e-mail em **Usuários de teste**. As chaves ficam só no seu computador, e o servidor só aceita conexões da própria máquina (`127.0.0.1`).

### Sobre o OpenCode

Os modelos gratuitos do OpenCode Zen só podem ser usados pelo próprio OpenCode. Por isso o Faro Studio não chama a API deles. Ele roda o OpenCode instalado (`opencode run --format json`) numa pasta vazia, separada dos seus arquivos, e lê a resposta. Em **Ajustes → Cérebro do app**, escolha OpenCode e um modelo da lista; os grátis aparecem primeiro. Se o OpenCode não for encontrado sozinho, coloque o caminho dele em **Avançado**.

## Como funciona

- **Ideias**: busca os vídeos mais vistos do nicho no período e ordena pelo **multiplicador**, que é quantas vezes as views passaram da média do próprio canal.
- **Moldes**: um por canal, com nicho, idioma, tom, formato (16:9 ou Shorts 9:16), duração, voz, estilo, cor da thumbnail, produto, música, canal de destino e upload automático.
- **Estilos**: 12 prontos. Em **Aprender de um vídeo**, você envia uma referência e o Claude transforma o visual dela em parâmetros de edição.
- **Produção**: um tema por linha, e cada linha vira um vídeo na fila. Se algo falhar, **Tentar de novo** continua de onde parou.
- **Upload**: revise título, descrição e tags, escolha canal, visibilidade e agendamento.
- **Painel**: inscritos, views, horas assistidas, AdSense e gráfico diário, mais vendas e parcerias que você mesmo lança.

## Compilar

Precisa do [Rust](https://rustup.rs) estável.

```sh
cargo build --release
```

Sem a pasta `vendor/`, o programa procura o FFmpeg no sistema: ao lado do executável, na variável `FARO_FFMPEG` ou no `PATH`. Para embutir o FFmpeg no binário, coloque `vendor/ffmpeg.exe` (Windows) ou `vendor/ffmpeg` (Linux/macOS) antes de compilar. Fontes também podem ir em `vendor/fonts/body.ttf` e `vendor/fonts/thumb.ttf`.

`faro-studio --selftest` gera um vídeo curto de verdade (voz, edição, legendas e thumbnail) e confere se tudo funciona.

O [GitHub Actions](.github/workflows/build.yml) compila nos três sistemas, roda o autoteste e empacota `.exe`, AppImage, `.deb`, `.tar.gz` e `.dmg`. Cada tag `v*` publica uma release com esses arquivos.

## Limites que vêm do YouTube

- **Cota da API**: 10.000 unidades por dia. Uma busca custa 100 e um upload cerca de 1.600.
- **Thumbnail personalizada**: só funciona em canal verificado por telefone.
- **Receita**: só aparece em canais monetizados.
- **Projetos não auditados**: uploads por API podem ficar privados até passar pela auditoria do YouTube.
- **Monetização**: o YouTube pode recusar conteúdo repetitivo ou produzido em massa. Revise antes de publicar.

## Estrutura

```
src/main.rs      inicia o servidor, abre a janela, --selftest
src/server.rs    rotas HTTP e OAuth
src/youtube.rs   caçada, upload resumível, métricas
src/ai.rs        roteiro + SEO + aprender estilo (Claude, saída em JSON Schema)
src/tts.rs       narração (protocolo do Edge)
src/media.rs     FFmpeg, Pexels, cenas, legendas, música, thumbnail
src/styles.rs    estilos de edição
src/producer.rs  fila de produção
src/store.rs     dados em JSON
ui/              interface (embutida no binário)
```
