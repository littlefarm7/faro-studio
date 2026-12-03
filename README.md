# Faro Studio

App local para canais "dark" do YouTube: caça vídeos que bombaram num nicho, guarda o molde de cada canal, produz o vídeo inteiro (roteiro, voz, edição, legenda, thumbnail, SEO), envia para o YouTube e mostra as métricas de todos os canais num painel.

Roda no seu computador e abre no navegador em `http://localhost:4545`.

## Instalar e abrir

Precisa do [Node.js](https://nodejs.org) 20 ou mais novo. O FFmpeg já vem junto (pacote `ffmpeg-static`).

```powershell
git clone https://github.com/littlefarm7/faro-studio.git
cd faro-studio
npm install
npm install-scripts approve ffmpeg-static
npm start
```

Depois abra `http://localhost:4545`.

## Chaves (aba Configurações)

| Para quê | Onde conseguir | Custo |
|---|---|---|
| Roteiro, SEO e "aprender estilo" | Chave da API Anthropic em console.anthropic.com | pago por uso (centavos por vídeo) |
| Caçada de ideias | Google Cloud → ative **YouTube Data API v3** → Credenciais → Chave de API | grátis (cota diária) |
| Upload e Painel | Google Cloud → ative também a **YouTube Analytics API** → Credenciais → ID do cliente OAuth do tipo **Aplicativo da Web**, com URI de redirecionamento `http://localhost:4545/oauth/callback` | grátis |
| Fotos e vídeos de banco | pexels.com/api | grátis |
| Voz | vozes neurais do Microsoft Edge | grátis, sem chave |

Enquanto o app OAuth estiver em modo "Teste" no Google Cloud, adicione seu e-mail em **Usuários de teste**.

Todas as chaves ficam só em `data/settings.json`, neste computador. O servidor só escuta em `127.0.0.1`.

## Como funciona

- **Ideias**: busca os vídeos mais vistos do nicho no período e ordena pelo **multiplicador**: views do vídeo divididas pela média de views por vídeo do próprio canal. 10x ou mais aparece em vermelho. Daí você pode salvar a ideia ou mandar direto para a produção.
- **Moldes**: um por canal, com nicho, idioma, tom, público, formato (16:9 ou Shorts 9:16), duração, voz, velocidade, estilo de edição, cor da thumbnail, produto/CTA, música de fundo, canal de destino e upload automático.
- **Estilos**: 12 prontos (Turbo, Documentário, Noir, Retrô VHS, Minimal, Cinema, Neon, Pastel, Mistério, Sépia, Clipes de vídeo, Shorts viral). Em **Aprender de um vídeo**, você envia um vídeo de referência; o app tira 6 quadros e o Claude converte o visual em parâmetros de edição (cor, granulado, vinheta, ritmo de corte, movimento, legenda), salvos como estilo novo.
- **Produção**: escreva vários temas, um por linha, e cada um vira um vídeo na fila. Etapas: roteiro em cenas → narração por cena → visuais por cena (Pexels, ou degradê sem chave) → montagem com zoom/cortes/cor/legendas → música → thumbnail → título, descrição, tags e hashtags. Se algo falhar, **Tentar de novo** continua de onde parou.
- **Upload**: revise título, descrição e tags, escolha o canal, a visibilidade e, se quiser, a data de agendamento. Depois é só clicar em Upload.
- **Painel**: inscritos, views, horas assistidas, inscritos ganhos, receita estimada do AdSense e gráfico diário de cada canal, mais campos para lançar vendas e parcerias.

## Limites que vêm do YouTube

- **Cota da API**: 10.000 unidades por dia por projeto. Uma busca custa 100 e um upload cerca de 1.600, então dá uns 6 uploads por dia. Dá para pedir aumento no Google Cloud.
- **Thumbnail personalizada**: só funciona em canal verificado por telefone. Se não for aceita, o vídeo sobe mesmo assim e o aviso aparece.
- **Receita**: só aparece em canais monetizados.
- **Uploads por API de projetos não auditados** podem ficar presos como privados até o projeto passar pela auditoria do YouTube.
- **Monetização**: o YouTube pode recusar conteúdo repetitivo ou produzido em massa. O roteiro é escrito como original, mas revise antes de publicar.

## Estrutura

```
src/server.js    rotas HTTP e OAuth
src/youtube.js   caçada, upload, métricas
src/ai.js        roteiro + SEO + aprender estilo (Claude)
src/tts.js       narração (Edge TTS)
src/media.js     Pexels, FFmpeg (cenas, legendas, concat, música, thumbnail)
src/styles.js    estilos de edição paramétricos
src/producer.js  fila de produção
public/          interface
data/            configurações, moldes, vídeos produzidos (fora do git)
```
