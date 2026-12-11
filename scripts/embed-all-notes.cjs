#!/usr/bin/env node
/*
 * One-time run: embeds every note that is not yet on the current embedding
 * version, for every user, so semantic search works for everyone right away
 * instead of only after each user opens the app. Uses the same embedding code
 * as the embed-notes Edge Function (supabase/functions/_shared/embeddings.ts)
 * and saves the same fields. After this, the app keeps embedding new and
 * edited notes as they are saved.
 *
 * Run it after the edge functions are deployed and the migration
 * 20261211130000_switch_embeddings_to_qwen.sql has run. It needs the
 * service role key, set in your terminal (never paste it into a file):
 *
 *   $env:SUPABASE_SERVICE_ROLE_KEY = "<service role key>"   (PowerShell)
 *   npm run embed:all -- --dry-run     counts the notes and the estimated cost
 *   npm run embed:all -- --limit 20    embeds 20 notes, to check it works
 *   npm run embed:all                  embeds everything
 *
 * Options:
 *   --dry-run          only count what would be embedded; writes nothing
 *   --limit <n>        stop after n notes
 *   --concurrency <n>  notes embedded at once (default 8)
 *
 * Safe to stop and run again: notes already on the current version are
 * skipped, and a note edited while it was being embedded is left for the app.
 * The OpenRouter key comes from OPENROUTER_API_KEY or .env.local. The cost is
 * printed at the end and not recorded in ai_usage, so it does not count
 * toward any user's daily limit.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DEFAULT_SUPABASE_URL = 'https://satlcqamhjzinbspyouu.supabase.co';
const PAGE_SIZE = 200;
const MAX_TRIES = 4;
/** Price of Qwen3 Embedding 8B on OpenRouter, for the dry-run estimate. */
const USD_PER_MILLION_TOKENS = 0.01;
const CHARS_PER_TOKEN = 3.6;

function readArgs(argv) {
  const args = { dryRun: false, limit: Infinity, concurrency: 8 };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dry-run') args.dryRun = true;
    else if (arg === '--limit') args.limit = positiveInt(argv[++i], '--limit');
    else if (arg === '--concurrency') args.concurrency = Math.min(32, positiveInt(argv[++i], '--concurrency'));
    else throw new Error(`Unknown option: ${arg}`);
  }
  return args;
}

function positiveInt(value, name) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new Error(`${name} needs a whole number above 0`);
  return n;
}

function envFileValue(name) {
  try {
    const text = fs.readFileSync(path.join(ROOT, '.env.local'), 'utf8');
    const match = text.match(new RegExp(`^[ \\t]*${name}[ \\t]*=(.*)$`, 'm'));
    return match ? match[1].trim().replace(/^(['"])(.*)\1$/, '$2') : undefined;
  } catch {
    return undefined;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Rate limits, server errors and network failures are worth another try. */
function isRetryable(error) {
  const message = error instanceof Error ? error.message : String(error);
  const status = message.match(/Embedding API error \((\d+)\)/);
  if (status) return Number(status[1]) === 429 || Number(status[1]) >= 500;
  return /fetch failed|ECONNRESET|ETIMEDOUT|network|socket/i.test(message);
}

/**
 * The database side, kept apart so it can be swapped for a fake in a test.
 * Notes are read in id order after the last id seen: rows change status as
 * they are embedded, so offset paging would skip some.
 */
function supabaseNotesStore(supabase, version) {
  const notEmbedded = `embedding_status.neq.ready,embedding_version.is.null,embedding_version.neq.${version}`;
  return {
    async nextPage(afterId, columns) {
      let query = supabase.from('notes').select(columns).or(notEmbedded).order('id').limit(PAGE_SIZE);
      if (afterId) query = query.gt('id', afterId);
      const { data, error } = await query;
      if (error) throw new Error(`Could not read notes: ${error.message}`);
      return data ?? [];
    },
    async saveReady(note, fields) {
      const { data, error } = await supabase.from('notes').update(fields)
        .eq('id', note.id).eq('raw_text', note.raw_text).select('id').maybeSingle();
      if (error) throw new Error(`Could not save note ${note.id}: ${error.message}`);
      return Boolean(data);
    },
    async saveFailed(note, fields) {
      const { error } = await supabase.from('notes').update(fields)
        .eq('id', note.id).eq('raw_text', note.raw_text);
      if (error) throw new Error(`Could not mark note ${note.id} as failed: ${error.message}`);
    },
  };
}

async function embedAllNotes({ store, embeddings, apiKey, dryRun = false, limit = Infinity, concurrency = 8, log = console.log }) {
  const {
    EMBEDDING_DIMENSION, EMBEDDING_MODEL, EMBEDDING_PROVIDER, EMBEDDING_VERSION,
    generateSemanticEmbeddingResult, noteTitle, sha256,
  } = embeddings;
  const totals = { found: 0, embedded: 0, failed: 0, changed: 0, characters: 0, tokens: 0, costUsd: 0 };
  const failures = [];
  const started = Date.now();

  if (dryRun) {
    for (let afterId = null; ;) {
      const page = await store.nextPage(afterId, 'id, raw_text');
      for (const note of page) {
        totals.found++;
        totals.characters += (note.raw_text ?? '').length;
      }
      if (page.length < PAGE_SIZE) break;
      afterId = page[page.length - 1].id;
    }
    const tokens = totals.characters / CHARS_PER_TOKEN;
    log(`Dry run: ${totals.found} notes to embed, ${totals.characters.toLocaleString()} characters, about ${Math.round(tokens).toLocaleString()} tokens.`);
    log(`Estimated cost: about $${((tokens / 1e6) * USD_PER_MILLION_TOKENS).toFixed(2)}. Nothing was written.`);
    return { totals, failures };
  }

  async function embedOne(note) {
    const text = note.raw_text ?? '';
    totals.characters += text.length;
    let lastError;
    for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
      try {
        const result = await generateSemanticEmbeddingResult(text, apiKey, 'RETRIEVAL_DOCUMENT', noteTitle(text));
        totals.tokens += result.tokenCount ?? 0;
        totals.costUsd += result.costUsd;
        const saved = await store.saveReady(note, {
          semantic_embedding: result.values,
          embedding_provider: EMBEDDING_PROVIDER,
          embedding_model: EMBEDDING_MODEL,
          embedding_dimension: EMBEDDING_DIMENSION,
          embedding_version: EMBEDDING_VERSION,
          embedding_status: 'ready',
          embedding_error: null,
          embedding_started_at: null,
          embedded_at: new Date().toISOString(),
          embedding_source_hash: await sha256(text),
          ...(result.tokenCount === null ? {} : { token_count: result.tokenCount, token_count_method: 'qwen-prompt-v1' }),
        });
        if (saved) totals.embedded++;
        else totals.changed++;
        return;
      } catch (error) {
        lastError = error;
        if (/^Could not save/.test(error?.message ?? '') || !isRetryable(error) || attempt === MAX_TRIES) break;
        await sleep(1500 * 2 ** (attempt - 1));
      }
    }
    const message = (lastError instanceof Error ? lastError.message : String(lastError)).slice(0, 1000);
    totals.failed++;
    failures.push({ id: note.id, error: message });
    await store.saveFailed(note, {
      embedding_status: 'failed',
      embedding_error: message,
      embedding_started_at: null,
      embedding_provider: EMBEDDING_PROVIDER,
      embedding_model: EMBEDDING_MODEL,
      embedding_dimension: EMBEDDING_DIMENSION,
      embedding_version: EMBEDDING_VERSION,
    }).catch((error) => log(`  ${error.message}`));
  }

  // Each page is finished before the next is read, so a note never runs twice.
  let lastReport = 0;
  for (let afterId = null; totals.found < limit;) {
    const page = (await store.nextPage(afterId, 'id, raw_text')).slice(0, limit - totals.found);
    if (!page.length) break;
    totals.found += page.length;
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(concurrency, page.length) }, async () => {
      while (next < page.length) await embedOne(page[next++]);
    }));
    afterId = page[page.length - 1].id;
    if (totals.found - lastReport >= 500 || page.length < PAGE_SIZE) {
      lastReport = totals.found;
      log(`  ${totals.found} done: ${totals.embedded} embedded, ${totals.failed} failed, $${totals.costUsd.toFixed(4)} so far`);
    }
    if (page.length < PAGE_SIZE) break;
  }

  const seconds = Math.round((Date.now() - started) / 1000);
  log(`Finished in ${seconds}s: ${totals.embedded} embedded, ${totals.failed} failed, ${totals.changed} edited during the run (left for the app).`);
  log(`Cost: $${totals.costUsd.toFixed(4)} for ${totals.tokens.toLocaleString()} tokens.`);
  if (failures.length) {
    log('Failed notes (first 10):');
    for (const failure of failures.slice(0, 10)) log(`  ${failure.id}: ${failure.error.slice(0, 200)}`);
  }
  return { totals, failures };
}

async function main() {
  const args = readArgs(process.argv.slice(2));
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!serviceKey) {
    throw new Error('Set SUPABASE_SERVICE_ROLE_KEY in this terminal first, e.g. $env:SUPABASE_SERVICE_ROLE_KEY = "<key>"');
  }
  const apiKey = process.env.OPENROUTER_API_KEY || envFileValue('OPENROUTER_API_KEY');
  if (!apiKey && !args.dryRun) throw new Error('OPENROUTER_API_KEY is not set and not in .env.local');

  const { createClient } = require('@supabase/supabase-js');
  const embeddings = require(path.join(ROOT, '.relevance-build', 'embeddings.js'));
  const supabase = createClient(process.env.SUPABASE_URL || DEFAULT_SUPABASE_URL, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  console.log(`Embedding version: ${embeddings.EMBEDDING_VERSION}`);
  const { totals } = await embedAllNotes({
    store: supabaseNotesStore(supabase, embeddings.EMBEDDING_VERSION),
    embeddings, apiKey, ...args,
  });
  if (totals.failed) process.exitCode = 1;
}

module.exports = { embedAllNotes, isRetryable, PAGE_SIZE };

if (require.main === module) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
