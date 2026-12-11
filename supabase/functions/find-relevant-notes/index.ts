import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import {
  addTokenUsage,
  corsHeaders,
  emptyTokenUsage,
  generateWithGeminiResult,
  googleTokenUsage,
  isRetryableGeminiError,
  modelForTier,
  readModelTier,
  sumTokenUsage,
  type ModelTier,
  type TokenUsage,
} from "../_shared/gemini.ts";
import { recordUsageInBackground, type UsageStatus } from "../_shared/usage.ts";
import { EMBEDDING_MODEL, generateSemanticEmbeddingResult } from "../_shared/embeddings.ts";
import { noteWhyPrompt, readNoteWhy, runNoteWhyExperiment } from "../_shared/note-why-experiment.ts";
import {
  findDraftSections,
  findInsight,
  FAILED_INSIGHT,
  readGoalContext,
  searchRelevance,
  searchResponseFields,
  streamRelevanceSearch,
  SearchCancelledError,
  DEFAULT_AGENT_CONCURRENCY,
  DEFAULT_AGENT_COUNT,
  EMPTY_CARD_HISTORY,
  MAX_CARD_HISTORY_ROWS,
  readCardHistory,
  type CardHistory,
  type SearchFunnel,
  MIN_DRAFT_CHARS,
  type DraftSection,
  type GoalContext,
  type InsightOutcome,
  type NoteLike,
  type RelevanceResult,
  type RetrievalPurpose,
} from "../_shared/relevance.ts";

/** Supabase returns at most this many rows per request; reads page through it. */
const PAGE_SIZE = 1000;

type PageResult = { data: unknown[] | null; error: { message: string; code?: string } | null };

/**
 * Every row a query matches, read a page at a time. One request alone stops at
 * 1000 rows, which left everything past a person's newest 1000 notes out of
 * the search. `page` must build a fresh query each call and order it by a
 * unique key, or pages can skip or repeat rows.
 */
async function readAllPages(page: (from: number, to: number) => PromiseLike<PageResult>): Promise<PageResult> {
  const rows: unknown[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await page(from, from + PAGE_SIZE - 1);
    if (error) return { data: null, error };
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE_SIZE) return { data: rows, error: null };
  }
}

/**
 * The combined "Summary of related notes" is switched off: the insight card
 * replaced it. The code is kept so it can come back without a redeploy - set
 * the RELEVANCE_COMBINED_SUMMARY secret to "on". It costs one extra model call
 * per search while on.
 */
const COMBINED_SUMMARY_ENABLED = Deno.env.get("RELEVANCE_COMBINED_SUMMARY") === "on";

/**
 * Same reasoning as SUMMARY_TOKEN_BUDGET below: headroom for a thinking model.
 * Higher than the summary's because a draft with many ideas gets a card for
 * each, and a cut-off reply loses every card, not just the last.
 */
const INSIGHT_TOKEN_BUDGET = 8000;
/** The split returns a few words per idea; the rest is room for reasoning. */
const SECTION_TOKEN_BUDGET = 3000;
const SECTION_SYSTEM_PROMPT =
  "You divide a person's note into the separate ideas it contains. You respond with a JSON object and nothing else.";
const INSIGHT_SYSTEM_PROMPT =
  "You help a person act on their own past notes. You respond with a JSON object and nothing else.";
/**
 * A ceiling, not a target: only generated tokens are billed, and the summary
 * itself needs ~150. The headroom is for a thinking model's reasoning, which
 * shares this budget - at 320 the reasoning consumed it and the summary arrived
 * cut off after one line. Kept finite only so a runaway generation cannot bill
 * indefinitely.
 */
const SUMMARY_TOKEN_BUDGET = 3000;

const BASE_NOTE_COLUMNS = "id, raw_text, summary, created_at";

/**
 * The embedding pre-filter, used when a saved note is opened: each idea in the
 * draft is embedded and only its closest notes go to the agents, instead of
 * every note. Notes saved since their embedding was last made are not found by
 * it, so the newest of those are read as well, up to PREFILTER_UNEMBEDDED.
 */
const PREFILTER_PER_IDEA = 15;
const PREFILTER_MAX_NOTES = 60;
const PREFILTER_MIN_PER_IDEA = 5;
const PREFILTER_UNEMBEDDED = 30;
/** Read when the embeddings cannot be made at all, so the search still finds something. */
const PREFILTER_FALLBACK_NOTES = 60;

type SupabaseClient = ReturnType<typeof createClient>;

/**
 * What one person may spend on AI in a day (UTC), in US dollars, across every
 * feature recorded in ai_usage. Past it, searches are refused until the next
 * UTC day. The AI_DAILY_LIMIT_USD secret overrides it.
 */
const DEFAULT_DAILY_LIMIT_USD = 5;
const DAILY_LIMIT_MESSAGE = "You've reached today's limit for finding related notes. It resets tomorrow.";

function dailyLimitUsd(): number {
  const configured = Number(Deno.env.get("AI_DAILY_LIMIT_USD"));
  return Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_DAILY_LIMIT_USD;
}

/**
 * What the person has spent on AI since midnight UTC. ai_usage is readable
 * only with the service role. Null when it cannot be read: a broken check
 * lets the search through rather than locking everyone out.
 */
async function spentTodayUsd(userId: string): Promise<number | null> {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) return null;
  const service = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const startOfDay = new Date();
  startOfDay.setUTCHours(0, 0, 0, 0);
  const { data, error } = await readAllPages((from, to) =>
    service
      .from("ai_usage")
      .select("cost_usd")
      .eq("user_id", userId)
      .gte("created_at", startOfDay.toISOString())
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(from, to)
  );
  if (error) {
    console.error("find-relevant-notes could not read today's spending:", error.message);
    return null;
  }
  return ((data ?? []) as Array<{ cost_usd: number | string | null }>)
    .reduce((total, row) => total + (Number(row.cost_usd) || 0), 0);
}

/**
 * The notes the agents read in a pre-filtered search: for each idea, its
 * closest notes by embedding; plus the newest notes that have no embedding yet.
 * `notes` is every note the search may read, so nothing outside it is returned.
 */
async function preFilterNotes(
  supabase: SupabaseClient,
  sections: DraftSection[],
  notes: NoteLike[],
  samples: boolean,
  geminiKey: string | undefined,
  usage: TokenUsage,
): Promise<NoteLike[]> {
  const byId = new Map(notes.map((note) => [note.id, note]));
  const picked = new Set<string>();
  const ideas = sections.map((section) => section.text.trim()).filter(Boolean);
  // Many ideas share the budget, so a draft split into many parts still reads about 60 notes.
  const perIdea = Math.max(PREFILTER_MIN_PER_IDEA, Math.min(PREFILTER_PER_IDEA, Math.ceil(PREFILTER_MAX_NOTES / Math.max(1, ideas.length))));
  try {
    if (!geminiKey) throw new Error("GEMINI_API_KEY is not configured");
    const matches = await Promise.all(ideas.map(async (idea) => {
      const embedded = await generateSemanticEmbeddingResult(idea, geminiKey, "RETRIEVAL_QUERY");
      addTokenUsage(usage, googleTokenUsage(EMBEDDING_MODEL, embedded.tokenCount));
      const { data, error } = await supabase.rpc("match_notes_semantic", {
        query_embedding: embedded.values,
        // Room for the draft note itself and any of its near copies, which are skipped below.
        candidate_limit: Math.min(60, perIdea + 5),
        similarity_floor: 0,
        duplicate_threshold: 0.95,
        include_samples: samples,
      });
      if (error) throw error;
      return ((data ?? []) as Array<{ note_id: string; raw_rank: number }>)
        .sort((a, b) => Number(a.raw_rank) - Number(b.raw_rank))
        .map((row) => row.note_id)
        .filter((id) => byId.has(id))
        .slice(0, perIdea);
    }));
    matches.flat().forEach((id) => picked.add(id));
  } catch (error) {
    // Without embeddings, read the newest notes rather than every note: a
    // broken pre-filter must never turn into the cost of a full search.
    console.error("find-relevant-notes pre-filter failed:", errorMessage(error));
    notes.slice(0, PREFILTER_FALLBACK_NOTES).forEach((note) => picked.add(note.id));
  }

  // The newest notes still waiting for an embedding, so a note saved a moment ago can be found.
  const { data: waiting, error: waitingError } = await supabase
    .from("notes")
    .select("id")
    .eq("is_sample", samples)
    .neq("embedding_status", "ready")
    .order("created_at", { ascending: false })
    .limit(PREFILTER_UNEMBEDDED * 2);
  if (waitingError) console.error("find-relevant-notes could not read notes awaiting embeddings:", waitingError.message);
  ((waiting ?? []) as Array<{ id: string }>)
    .filter(({ id }) => byId.has(id))
    .slice(0, PREFILTER_UNEMBEDDED)
    .forEach(({ id }) => picked.add(id));

  // In the order of `notes` (own first, newest first), as the agents would have read them.
  return notes.filter((note) => picked.has(note.id));
}

/** The same test lib/notes-api.ts uses to detect a notes table without the category column. */
function isMissingCategoryColumn(error: { message?: string; code?: string }): boolean {
  const message = (error.message ?? "").toLowerCase();
  return error.code === "42703" ||
    (message.includes("category") && (message.includes("does not exist") || message.includes("schema cache")));
}

/**
 * Supabase errors are plain objects rather than Error instances, so reading
 * only Error.message logged them as "Unknown error" and hid the cause.
 */
function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" && "message" in error) return String((error as { message: unknown }).message);
  return String(error);
}

const AGENT_SYSTEM_PROMPT =
  "You identify meaningful relationships between a person's notes. You respond with a JSON object and nothing else.";

/**
 * One line per search in the Supabase function logs, so cost can be measured
 * on real traffic. Operator-only: never add this to a response body. It holds
 * counts only, no note text and no user id.
 */
function logUsage(usage: TokenUsage, notesTotal: number, sectionsTotal: number, startedAt: number, context: GoalContext, tier: ModelTier): void {
  console.log(JSON.stringify({
    event: "find_relevant_notes_usage",
    notes_total: notesTotal,
    sections_total: sectionsTotal,
    has_goal: Boolean(context.goal),
    model_tier: tier,
    llm_calls: usage.calls,
    input_tokens: usage.inputTokens,
    cached_input_tokens: usage.cachedInputTokens,
    output_tokens: usage.outputTokens,
    reasoning_tokens: usage.reasoningTokens,
    cost_usd: Number(usage.costUsd.toFixed(6)),
    duration_ms: Date.now() - startedAt,
  }));
}

/**
 * The person's past choices on cards (Solved, Helped, Rejected), which the
 * search uses so it never offers again what they already settled or turned
 * down. Only the parts of each saved card that the rules read are selected.
 * Row-level security limits this to the caller's own rows. A missing table or
 * a failed read only costs the rules, never the search.
 */
async function loadCardHistory(supabase: ReturnType<typeof createClient>): Promise<CardHistory> {
  const { data, error } = await supabase
    .from("note_card_decisions")
    .select("note_id, target_note_id, choice, kind, text, updated_at, direction:insight->>direction, note_ids:insight->note_ids, anchor:insight->>anchor, problem:insight->problem, answer:insight->>answer, quotes:insight->quotes, action:insight->>action")
    .in("choice", ["solved", "helped", "rejected", "today", "earlier", "both"])
    .order("updated_at", { ascending: false })
    .limit(MAX_CARD_HISTORY_ROWS);
  if (error) {
    console.error("find-relevant-notes could not read card choices:", errorMessage(error));
    return EMPTY_CARD_HISTORY;
  }
  const rows = ((data ?? []) as unknown as Record<string, unknown>[]).map((row) => ({
    note_id: row.note_id,
    target_note_id: row.target_note_id,
    choice: row.choice,
    kind: row.kind,
    text: row.text,
    updated_at: row.updated_at,
    insight: {
      direction: row.direction,
      note_ids: row.note_ids,
      anchor: row.anchor,
      problem: row.problem,
      answer: row.answer,
      quotes: row.quotes,
      action: row.action,
    },
  }));
  return readCardHistory(rows);
}

async function findMatchInsight(
  draft: string,
  context: GoalContext,
  notes: NoteLike[],
  results: RelevanceResult[],
  sections: DraftSection[],
  excludeNoteId: string | null,
  history: CardHistory,
  apiKey: string,
  usage: TokenUsage,
  model: string,
  signal?: AbortSignal,
  purpose?: RetrievalPurpose,
): Promise<InsightOutcome> {
  try {
    return await findInsight({
      draft,
      context,
      notes,
      results,
      sections,
      excludeNoteId,
      history,
      purpose,
      generate: async (prompt) => {
        const { text, truncated, usage: callUsage } = await generateWithGeminiResult(
          INSIGHT_SYSTEM_PROMPT,
          [{ role: "user", content: prompt }],
          apiKey,
          model,
          { responseMimeType: "application/json", temperature: 0.2, maxOutputTokens: INSIGHT_TOKEN_BUDGET },
          signal,
        );
        addTokenUsage(usage, callUsage);
        // Cut-off JSON will not parse, which drops the insight; say why in the logs.
        if (truncated) console.error("find-relevant-notes insight hit the token budget");
        return text;
      },
    });
  } catch (error) {
    // The matches are still worth showing without an insight.
    console.error("find-relevant-notes insight failed:", error instanceof Error ? error.message : error);
    return FAILED_INSIGHT;
  }
}

async function summarizeMatches(results: RelevanceResult[], apiKey: string, usage: TokenUsage, model: string): Promise<string> {
  // The reading workspace displays eight related notes, so summarize that same
  // set rather than describing results the user cannot see.
  const gists = results.slice(0, 8).map((result) => result.gist.trim()).filter(Boolean);
  if (!gists.length) return "";
  const fallback = gists.join(" ");
  try {
    const { text, truncated, usage: callUsage } = await generateWithGeminiResult(
      "These are the person's own notes. Talk to them about what the notes add up to, the way a thoughtful friend would, in 2-4 plain sentences. Speak directly to them in the second person: \"you wrote\", \"you keep coming back to\", \"you seem torn between\". Never call them \"the author\", \"the writer\", or \"the user\", and never describe the notes from the outside (\"these notes discuss\"). Anyone else mentioned keeps their name. Cover the distinct ideas across all of them, including any tension between them. Use only the supplied facts. Do not mention the search, relevance scores, or the act of summarizing. Return only the summary text.",
      [{ role: "user", content: gists.map((gist, index) => `Note ${index + 1}: ${gist}`).join("\n") }],
      apiKey,
      model,
      // The budget covers the model's reasoning as well as the sentences the
      // reader sees. A thinking model spent most of 320 on reasoning and left
      // the summary cut off after one line, so keep the ceiling well clear of
      // the handful of sentences actually asked for.
      { temperature: 0.2, maxOutputTokens: SUMMARY_TOKEN_BUDGET },
    );
    addTokenUsage(usage, callUsage);
    const summary = text.trim();
    // Half a sentence reads as a bug. The gists are whole, so prefer them.
    if (!summary || truncated) {
      if (truncated) console.error("find-relevant-notes summary hit the token budget; using gists");
      return fallback;
    }
    return summary.slice(0, 1600);
  } catch (error) {
    console.error("find-relevant-notes summary failed:", error instanceof Error ? error.message : error);
    return fallback;
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

/**
 * Notes others shared with the person, from the vaults they use in retrieval
 * (docs/shared-note-vaults-plan.md), each marked with who shared it. Empty
 * before the vaults migration is applied, or when nothing is shared.
 */
async function loadSharedNotes(
  supabase: ReturnType<typeof createClient>,
  excludeNoteId: string | null,
): Promise<NoteLike[]> {
  const { data: vaults, error: vaultsError } = await supabase
    .from("vaults")
    .select("id, name")
    .eq("use_in_retrieval", true);
  if (vaultsError || !vaults?.length) {
    if (vaultsError) console.error("find-relevant-notes could not read vaults:", vaultsError.message);
    return [];
  }
  const names = new Map((vaults as Array<{ id: string; name: string }>).map((vault) => [vault.id, vault.name]));
  const { data, error } = await readAllPages((from, to) => {
    let query = supabase
      .from("notes")
      .select(`${BASE_NOTE_COLUMNS}, vault_id`)
      .in("vault_id", Array.from(names.keys()))
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(from, to);
    if (excludeNoteId) query = query.neq("id", excludeNoteId);
    return query;
  });
  if (error) {
    console.error("find-relevant-notes could not read shared notes:", error.message);
    return [];
  }
  return ((data ?? []) as Array<NoteLike & { vault_id: string }>).map(({ vault_id, ...note }) => ({
    ...note,
    category: null,
    shared_by: names.get(vault_id) ?? "Someone",
  }));
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  try {
    // The caller's own JWT scopes every read below through RLS. The user id is
    // never read from the request body, so a caller cannot fetch someone else's
    // notes by passing a different id.
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return json({ error: "Missing authorization header" }, 401);

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: authHeader } } }
    );

    const { data: userData, error: userErr } = await supabase.auth.getUser();
    if (userErr || !userData.user) return json({ error: "Invalid or expired session" }, 401);
    const userId = userData.user.id;

    const body = await req.json().catch(() => null);
    const draftText = typeof body?.draft_text === "string" ? body.draft_text.trim() : "";
    const excludeNoteId = typeof body?.exclude_note_id === "string" ? body.exclude_note_id : null;
    const goalContext = readGoalContext(body?.domain);
    // The sample notes and the person's own are never searched together.
    const samples = body?.samples === true;
    // A saved note opened to read: only the notes the embeddings pick are read.
    // A note just written is searched in full.
    const prefilter = body?.prefilter === true;
    const tier = readModelTier(body?.model_tier);
    const model = modelForTier(tier);

    if (draftText.length < MIN_DRAFT_CHARS) {
      return json({ error: "Write a little more before searching for related notes." }, 400);
    }

    const apiKey = Deno.env.get("OPENROUTER_API_KEY");
    if (!apiKey) return json({ error: "Relevance search is not configured." }, 500);

    // Checked before any model call, so a refused search costs nothing.
    const spent = await spentTodayUsd(userId);
    if (spent !== null && spent >= dailyLimitUsd()) {
      console.log(JSON.stringify({ event: "find_relevant_notes_daily_limit", spent_usd: Number(spent.toFixed(4)) }));
      return json({ error: DAILY_LIMIT_MESSAGE, code: "daily_limit" }, 429);
    }

    // Every one of the person's notes is searched, however many they have.
    const loadNotes = (columns: string) => readAllPages((from, to) => {
      let query = supabase
        .from("notes")
        .select(columns)
        .eq("user_id", userId)
        .eq("is_sample", samples)
        .is("vault_id", null)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(from, to);
      if (excludeNoteId) query = query.neq("id", excludeNoteId);
      return query;
    });

    // The rebuilt notes table (20260723080000_rebuild_as_second_brain.sql) has
    // no category column, so fall back without it, as lib/notes-api.ts does.
    // The goal still applies; only the Domain's recent notes go missing.
    // Read alongside the notes, so it adds no time to the search.
    // A note someone shared is never searched itself: it can only inform drafts.
    if (excludeNoteId) {
      const { data: draftNote } = await supabase.from("notes").select("vault_id").eq("id", excludeNoteId).maybeSingle();
      if (draftNote?.vault_id) return json({ error: "A note someone shared with you is not searched itself." }, 400);
    }
    const historyLoad = loadCardHistory(supabase).catch((error) => {
      console.error("find-relevant-notes could not read card choices:", errorMessage(error));
      return EMPTY_CARD_HISTORY;
    });
    let loaded = await loadNotes(`${BASE_NOTE_COLUMNS}, category`);
    if (loaded.error && isMissingCategoryColumn(loaded.error)) loaded = await loadNotes(BASE_NOTE_COLUMNS);
    if (loaded.error) throw new Error(`Loading notes failed: ${loaded.error.message}`);

    const ownNotes = (loaded.data ?? []) as unknown as NoteLike[];
    // Your own notes first, then every note others shared with you from the
    // vaults used in retrieval, newest first.
    const sharedNotes = samples ? [] : await loadSharedNotes(supabase, excludeNoteId);
    const notes = [...ownNotes, ...sharedNotes];
    if (notes.length === 0) {
      return json({
        results: [],
        coverage: { notes_searched: 0, notes_total: 0, complete: true },
      });
    }

    const history = await historyLoad;
    const startedAt = Date.now();
    // Kept per step so the admin page can show where a search's cost went.
    const usage = { split: emptyTokenUsage(), prefilter: emptyTokenUsage(), agents: emptyTokenUsage(), insight: emptyTokenUsage(), summary: emptyTokenUsage(), why: emptyTokenUsage() };
    let experiment = false;
    // Logged and recorded once, however the search ends, including when the
    // person leaves the note: the calls made before that were still paid for.
    const settle = (status: UsageStatus) => {
      logUsage(sumTokenUsage(Object.values(usage)), notes.length, sectionsTotal, startedAt, goalContext, tier);
      recordUsageInBackground({ userId, feature: experiment ? "note-why-experiment" : "find-relevant-notes", billedBy: "openrouter", model, tier, steps: usage, status, startedAt });
    };
    // The whole draft goes to every agent, however long: cutting its middle
    // would hide the ideas there from the search.
    const draft = draftText;
    const summarize = COMBINED_SUMMARY_ENABLED
      ? (results: RelevanceResult[]) => summarizeMatches(results, apiKey, usage.summary, model)
      : undefined;
    const insightFor = (results: RelevanceResult[], sections: DraftSection[], signal?: AbortSignal) =>
      findMatchInsight(draft, goalContext, notes, results, sections, excludeNoteId, history, apiKey, usage.insight, model, signal);
    let sectionsTotal = 0;
    const findSections = async (text: string, signal?: AbortSignal) => {
      const sections = await findDraftSections({
        draft: text,
        generate: async (prompt) => {
          const { text: reply, truncated, usage: callUsage } = await generateWithGeminiResult(
            SECTION_SYSTEM_PROMPT,
            [{ role: "user", content: prompt }],
            apiKey,
            model,
            { responseMimeType: "application/json", temperature: 0.2, maxOutputTokens: SECTION_TOKEN_BUDGET },
            signal,
          );
          addTokenUsage(usage.split, callUsage);
          if (truncated) console.error("find-relevant-notes idea split hit the token budget");
          return reply;
        },
        // The search goes on by paragraph; the log says why.
        onError: (error) => { if (!signal?.aborted) console.error("find-relevant-notes idea split failed:", errorMessage(error)); },
      });
      sectionsTotal = sections.length;
      return sections;
    };
    const searchOptions = {
      // Counts and levels only, no note text: where this search's matches went.
      onFunnel: (funnel: SearchFunnel) => console.log("find-relevant-notes funnel", JSON.stringify({ tier, notes: notes.length, ...funnel })),
      findSections,
      summarize,
      findInsight: insightFor,
      draft,
      notes,
      history,
      draftNoteId: excludeNoteId,
      ...(prefilter
        ? { selectNotes: (sections: DraftSection[]) => preFilterNotes(supabase, sections, notes, samples, Deno.env.get("GEMINI_API_KEY"), usage.prefilter) }
        : {}),
      goal: goalContext.goal,
      agentCount: DEFAULT_AGENT_COUNT,
      concurrency: DEFAULT_AGENT_CONCURRENCY,
      isRetryable: isRetryableGeminiError,
      generate: async (prompt: string, signal?: AbortSignal) => {
        try {
          const { text, usage: callUsage } = await generateWithGeminiResult(
            AGENT_SYSTEM_PROMPT,
            [{ role: "user", content: prompt }],
            apiKey,
            model,
            { responseMimeType: "application/json", temperature: 0.2 },
            signal,
          );
          addTokenUsage(usage.agents, callUsage);
          return text;
        } catch (error) {
          // Otherwise a dead key or empty balance only ever surfaces as
          // "unavailable"; this line says which (401, 402, 429...).
          if (!signal?.aborted) console.error("find-relevant-notes agent call failed:", errorMessage(error));
          throw error;
        }
      },
    };

    const participants = (Deno.env.get("NOTE_WHY_EXPERIMENT_USERS") ?? "").split(",").map((id) => id.trim());
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!samples && excludeNoteId && goalContext.domain && serviceKey && participants.includes(userId)) {
      const settings = await supabase.from("user_settings").select("life_goal").eq("user_id", userId).maybeSingle();
      const lifeGoal = typeof settings.data?.life_goal === "string" ? settings.data.life_goal.trim() : "";
      if (lifeGoal) {
        experiment = true;
        try {
          const variant = crypto.getRandomValues(new Uint8Array(1))[0] % 2 === 0 ? "A" : "B";
          const preparedSections = findSections(draft, req.signal);
          let why: string | undefined;
          try {
            const reply = await generateWithGeminiResult(
              "You infer what the writer is trying to accomplish. Respond only with a JSON object.",
              [{ role: "user", content: noteWhyPrompt(draft, lifeGoal, goalContext) }],
              apiKey,
              model,
              { responseMimeType: "application/json", temperature: 0.2, maxOutputTokens: 2000 },
              req.signal,
            );
            addTokenUsage(usage.why, reply.usage);
            if (!reply.truncated) why = readNoteWhy(reply.text);
          } catch {
            // No usable inference means no paired observation.
          }
          const { outcome, comparison } = await runNoteWhyExperiment({
            lifeGoal, why, variant,
            run: (purpose) => searchRelevance({
              ...searchOptions,
              purpose,
              findSections: () => preparedSections,
              findInsight: (results, sections, signal) =>
                findMatchInsight(draft, goalContext, notes, results, sections, excludeNoteId, history, apiKey, usage.insight, model, signal, purpose),
              signal: req.signal,
            }),
          });
          if (outcome.notesSearched === 0 && outcome.notesTotal > 0) {
            settle("failed");
            return json({ error: "Relevance search is unavailable right now. Please try again." }, 502);
          }
          let runId: string | undefined;
          if (comparison && !req.signal.aborted) {
            try {
              const service = createClient(Deno.env.get("SUPABASE_URL")!, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
              const { data, error } = await service.from("note_why_experiments").insert({
                user_id: userId, shown_variant: comparison.variant, a_matches: comparison.aMatches,
                b_matches: comparison.bMatches, overlap: comparison.overlap,
              }).select("id").single();
              if (error) console.error("note-why experiment recording failed:", error.code);
              else runId = data.id;
            } catch {
              console.error("note-why experiment recording failed");
            }
          }
          settle("ok");
          return json({ ...searchResponseFields(outcome), ...(runId ? { note_why_run_id: runId } : {}) });
        } catch (error) {
          settle(error instanceof SearchCancelledError ? "cancelled" : "failed");
          throw error;
        }
      }
    }

    // Callers that ask for it get progress as each agent finishes. Anyone who
    // doesn't still gets the single JSON response below.
    if (body?.stream === true) {
      const stream = streamRelevanceSearch({
        ...searchOptions,
        // Fires when the browser hangs up, for instance when the person leaves the note.
        signal: req.signal,
        allFailedMessage: "Relevance search is unavailable right now. Please try again.",
        failedMessage: "Relevance search failed. Please try again.",
        onError: (error) =>
          console.error("find-relevant-notes stream failed:", error instanceof Error ? error.message : error),
        onSettled: (outcome) => settle(outcome === "done" ? "ok" : outcome),
      });
      return new Response(stream, {
        headers: { ...corsHeaders, "Content-Type": "application/x-ndjson", "Cache-Control": "no-cache" },
      });
    }

    let outcome;
    try {
      outcome = await searchRelevance({
        ...searchOptions,
        signal: req.signal,
        onError: (error) => console.error("find-relevant-notes follow-up failed:", errorMessage(error)),
      });
    } catch (error) {
      settle(error instanceof SearchCancelledError ? "cancelled" : "failed");
      throw error;
    }
    const allAgentsFailed = outcome.notesSearched === 0 && outcome.notesTotal > 0;
    settle(allAgentsFailed ? "failed" : "ok");

    // Every agent failed: report an outage rather than an empty result set,
    // which would read as "nothing in your notes is related".
    if (allAgentsFailed) {
      return json({ error: "Relevance search is unavailable right now. Please try again." }, 502);
    }
    return json(searchResponseFields(outcome));
  } catch (error) {
    console.error("find-relevant-notes failed:", errorMessage(error));
    return json({ error: "Relevance search failed. Please try again." }, 500);
  }
});
