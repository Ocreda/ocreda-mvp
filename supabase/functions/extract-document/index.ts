import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { addTokenUsage, BEST_MODEL, corsHeaders, emptyTokenUsage, readUsage, type TokenUsage } from "../_shared/gemini.ts";
import { recordUsageInBackground, type UsageStatus } from "../_shared/usage.ts";

/**
 * Reads the text out of a PDF or an image for the note importer, with the same
 * model the search uses, through OpenRouter. Text and Markdown files never
 * come here: the browser reads them itself. Word, PowerPoint, Excel and other
 * office files are not accepted; people save them as PDF first.
 */
const DOCUMENT_MODEL = BEST_MODEL;

interface ExtractDocumentRequest {
  file_name: string;
  mime_type: string;
  data: string;
}

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const PDF_MIME_TYPE = "application/pdf";
const IMAGE_MIME_TYPES = new Set([
  "image/bmp",
  "image/jpeg",
  "image/png",
  "image/webp",
]);
/** Room for a long document's text and the model's reasoning before it. */
const TRANSCRIPTION_TOKEN_BUDGET = 32_000;

const UNSUPPORTED_MESSAGE = "This file type can't be imported. Save it as a PDF or a text file and import that instead.";

const transcriptionPrompt = `Transcribe every readable piece of note text from this file.

Rules:
- Return only the transcription. Do not add an introduction or explanation.
- Preserve the author's wording, spelling, capitalization, punctuation, and paragraph order.
- Do not summarize, correct, translate, rewrite, or complete unfinished thoughts.
- Preserve headings, bullets, numbered lists, table cells, and meaningful line breaks in plain text.
- Include handwritten text as well as typed text.
- If handwriting is genuinely unreadable, write [illegible] at that exact location. Never guess.
- Ignore decorative page numbers and repeated headers or footers unless they are part of the note.`;

function response(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function cleanTranscription(value: string): string {
  const trimmed = value.trim();
  const fenced = trimmed.match(/^```(?:text|markdown|md)?\s*\n([\s\S]*?)\n```$/i);
  return (fenced?.[1] ?? trimmed).trim();
}

/** The file as OpenRouter expects it in a message: a file part for a PDF, an image part for a picture. */
function filePart(fileName: string, mimeType: string, data: string): Record<string, unknown> {
  const dataUrl = `data:${mimeType};base64,${data}`;
  return mimeType === PDF_MIME_TYPE
    ? { type: "file", file: { filename: fileName, file_data: dataUrl } }
    : { type: "image_url", image_url: { url: dataUrl } };
}

/** `usage` collects what OpenRouter billed, even for a reply that is then rejected. */
async function generateTranscription(
  apiKey: string,
  part: Record<string, unknown>,
  usage: TokenUsage,
): Promise<string> {
  const result = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: DOCUMENT_MODEL,
      messages: [
        { role: "system", content: "You are a faithful document transcription engine." },
        { role: "user", content: [part, { type: "text", text: transcriptionPrompt }] },
      ],
      max_tokens: TRANSCRIPTION_TOKEN_BUDGET,
      usage: { include: true },
    }),
  });

  if (!result.ok) {
    console.error("extract-document transcription failed:", result.status, (await result.text()).slice(0, 300));
    throw new Error("We couldn't read this file. Check that it opens correctly, or save it as a PDF and try again.");
  }

  const payload = await result.json();
  addTokenUsage(usage, readUsage(payload.usage, typeof payload.model === "string" && payload.model ? payload.model : DOCUMENT_MODEL, payload.provider));
  const choice = payload.choices?.[0];
  if (choice?.finish_reason === "length") {
    throw new Error("This document contains too much text to import as one note. Split it into smaller files and try again.");
  }
  const text = cleanTranscription(typeof choice?.message?.content === "string" ? choice.message.content : "");
  if (!text) throw new Error("No readable note text was found in this file.");
  return text;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 200, headers: corsHeaders });
  if (req.method !== "POST") return response({ error: "Method not allowed" }, 405);

  try {
    const authorization = req.headers.get("Authorization");
    const token = authorization?.replace(/^Bearer\s+/i, "");
    if (!token) return response({ error: "Authentication required" }, 401);

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: `Bearer ${token}` } } },
    );
    const { data: authData, error: authError } = await supabase.auth.getUser(token);
    if (authError || !authData.user) return response({ error: "Invalid or expired session" }, 401);

    const { file_name, mime_type, data } = await req.json() as ExtractDocumentRequest;
    if (!file_name || !mime_type || !data) return response({ error: "File name, type, and data are required" }, 400);
    // Office files sent by a page loaded before they stopped being offered.
    if (mime_type !== PDF_MIME_TYPE && !IMAGE_MIME_TYPES.has(mime_type)) {
      return response({ error: UNSUPPORTED_MESSAGE }, 415);
    }

    const estimatedBytes = Math.floor((data.length * 3) / 4);
    if (estimatedBytes > MAX_FILE_BYTES) return response({ error: "Files must be 10 MB or smaller" }, 413);
    if (estimatedBytes === 0) return response({ error: "The selected file is empty" }, 400);

    const apiKey = Deno.env.get("OPENROUTER_API_KEY");
    if (!apiKey) throw new Error("Document import is not configured.");

    const startedAt = Date.now();
    const usage = emptyTokenUsage();
    let status: UsageStatus = "failed";
    let text: string;
    try {
      text = await generateTranscription(apiKey, filePart(file_name, mime_type, data), usage);
      status = "ok";
    } finally {
      // Recorded even when the transcription was rejected: OpenRouter still billed it.
      recordUsageInBackground({ userId: authData.user.id, feature: "extract-document", billedBy: "openrouter", model: DOCUMENT_MODEL, steps: { transcription: usage }, status, startedAt });
    }

    return response({ text, extraction_method: "ocr" });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Document extraction failed";
    return response({ error: message }, 500);
  }
});
