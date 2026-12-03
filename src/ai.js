// Roteiro, SEO e aprendizado de estilo com a API do Claude.
import fs from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { settings } from "./store.js";

function client() {
  const key = settings.get().anthropicKey;
  if (key) return new Anthropic({ apiKey: key });
  if (!process.env.ANTHROPIC_API_KEY) throw new Error("Defina a chave da API Anthropic em Configurações.");
  return new Anthropic();
}

const model = () => settings.get().claudeModel || "claude-opus-5-5";

function check(response) {
  if (response.stop_reason === "refusal") {
    throw new Error(`O Claude recusou o pedido (${response.stop_details?.category ?? "sem categoria"}).`);
  }
  if (response.stop_reason === "max_tokens") throw new Error("Resposta cortada por limite de tokens. Reduza a duração.");
  if (!response.parsed_output) throw new Error("A resposta do Claude não veio no formato esperado.");
  return response.parsed_output;
}

const ScriptSchema = z.object({
  title: z.string().describe("Título do vídeo para o YouTube, até 90 caracteres, com curiosidade forte"),
  description: z.string().describe("Descrição otimizada para SEO, 3 a 5 parágrafos curtos, com palavras-chave naturais"),
  tags: z.array(z.string()).describe("15 a 25 tags relevantes"),
  hashtags: z.array(z.string()).describe("3 hashtags sem espaço, começando com #"),
  thumbnailText: z.string().describe("Texto da thumbnail: 2 a 5 palavras de impacto, diferente do título"),
  scenes: z
    .array(
      z.object({
        narration: z.string().describe("Fala do narrador nesta cena, 1 a 3 frases"),
        query: z.string().describe("Busca curta EM INGLÊS para achar imagem/vídeo de banco que ilustre a cena"),
      }),
    )
    .describe("Cenas em ordem; a primeira é o gancho"),
});

export async function writeScript({ mold, topic, reference }) {
  const minutes = Number(mold.minutes) || 8;
  const words = Math.round(minutes * 150);
  const system = [
    "Você é roteirista de canais do YouTube sem rosto (narração + imagens).",
    "Escreva roteiros ORIGINAIS: use a referência só como inspiração de tema e ângulo, nunca copie frases dela.",
    "Gancho forte nos primeiros 10 segundos, ritmo de retenção, frases curtas e fáceis de narrar em voz sintética.",
    "Não escreva marcações como [música] ou (pausa) na narração; só o que o narrador fala.",
    "Fatos precisam ser verdadeiros; se não tiver certeza, não afirme.",
  ].join("\n");

  const prompt = `
MOLDE DO CANAL
- Nicho: ${mold.niche || "-"}
- Idioma da narração e do SEO: ${mold.language || "português do Brasil"}
- Tom: ${mold.tone || "envolvente"}
- Público: ${mold.audience || "geral"}
- Formato: ${mold.format === "9:16" ? "Shorts vertical (até 60s)" : "vídeo horizontal"}
- Duração alvo: ~${minutes} min (~${words} palavras de narração no total)
- Chamada final / produto: ${mold.cta || "peça para se inscrever no canal"}
- Link do produto para a descrição: ${mold.productLink || "nenhum"}
- Instruções extras: ${mold.instructions || "nenhuma"}

TEMA DO VÍDEO
${topic}
${reference ? `\nVÍDEO DE REFERÊNCIA QUE BOMBOU (só inspiração)\nTítulo: ${reference.title}\nCanal: ${reference.channel}\nDescrição: ${(reference.description || "").slice(0, 1200)}` : ""}

Divida a narração em cenas de 20 a 45 palavras. Escreva título, descrição, tags e texto de thumbnail no idioma do canal.`;

  const response = await client().messages.parse({
    model: model(),
    max_tokens: 16000,
    output_config: { effort: "medium", format: zodOutputFormat(ScriptSchema) },
    system,
    messages: [{ role: "user", content: prompt }],
  });
  return check(response);
}

const StyleSchema = z.object({
  name: z.string(),
  description: z.string(),
  media: z.enum(["photo", "video"]),
  cut: z.number().describe("segundos médios entre cortes, 1.5 a 8"),
  motion: z.enum(["zoomin", "zoomout", "pan", "alternate", "none"]),
  grade: z.object({
    contrast: z.number().describe("0.8 a 1.5"),
    saturation: z.number().describe("0 a 2"),
    brightness: z.number().describe("-0.2 a 0.2"),
    gamma: z.number().describe("0.8 a 1.3"),
    gray: z.boolean(),
    hue: z.number().describe("rotação de matiz em graus, normalmente 0"),
  }),
  grain: z.number().describe("0 a 40"),
  vignette: z.boolean(),
  blurBg: z.boolean(),
  tint: z.object({ color: z.string().describe("#RRGGBB"), opacity: z.number().describe("0 a 0.4") }).nullable(),
  letterbox: z.boolean(),
  fade: z.number().describe("0 a 0.6"),
  sub: z.object({
    color: z.string().describe("#RRGGBB"),
    outline: z.number().describe("0 a 8"),
    size: z.number().describe("fração do menor lado do vídeo, 0.035 a 0.08"),
    position: z.enum(["bottom", "center"]),
    upper: z.boolean(),
    box: z.boolean(),
    boxColor: z.string().describe("#RRGGBB"),
    words: z.number().describe("palavras por legenda, 1 a 8"),
  }),
});

// Olha quadros de um vídeo de referência e devolve parâmetros de edição.
export async function learnStyle({ frames, totalSeconds, hint }) {
  const images = frames.map((f) => ({
    type: "image",
    source: { type: "base64", media_type: "image/jpeg", data: fs.readFileSync(f).toString("base64") },
  }));
  const response = await client().messages.parse({
    model: model(),
    max_tokens: 8000,
    output_config: { effort: "medium", format: zodOutputFormat(StyleSchema) },
    messages: [
      {
        role: "user",
        content: [
          ...images,
          {
            type: "text",
            text:
              `Estes são ${frames.length} quadros espaçados de um vídeo de ${Math.round(totalSeconds)}s. ` +
              "Descreva o estilo de edição como parâmetros para um editor automático baseado em FFmpeg: " +
              "correção de cor, granulado, vinheta, tom, faixas pretas, tipo de movimento nas imagens, ritmo de cortes " +
              "e aparência das legendas (cor, tamanho, posição, maiúsculas, caixa, palavras por legenda). " +
              "Se não houver legenda visível, proponha uma que combine com o visual. " +
              `Dê um nome curto e original ao estilo.${hint ? ` Observação do usuário: ${hint}` : ""}`,
          },
        ],
      },
    ],
  });
  return check(response);
}
