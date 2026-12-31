/*
 * Tests for the pure logic behind find-relevant-notes. No network, no Supabase.
 *   npm run test:relevance
 */

const assert = require('assert');
const {
  dealIntoChunks,
  parseAgentResponse,
  mergeAgentResults,
  searchFunnel,
  runRelevanceAgents,
  streamRelevanceSearch,
  truncate,
  splitIntoParagraphs,
  parseSectionResponse,
  findDraftSections,
  wholeDraftSection,
  searchRelevance,
  maxInsightsFor,
  buildPrompt,
  RELATION_MIN_LEVEL,
  buildInsightPrompt,
  parseInsightResponse,
  findAnchor,
  findInsight,
  readGoalContext,
  recentDomainNotes,
  selectInsightMatches,
  diversifyByRelation,
  recencyBoost,
  splitNoteTitle,
  defaultNoteTitle,
  readNoteTitle,
  applyCardRules,
  readCardHistory,
  inferIdeaKinds,
  EMPTY_CARD_HISTORY,
} = require('../.relevance-build/relevance.js');
const { noteWhyPrompt, readNoteWhy, runNoteWhyExperiment } = require('../.relevance-build/note-why-experiment.js');

let passed = 0;
const pending = [];

function test(name, fn) {
  pending.push([name, fn]);
}

async function run() {
  for (const [name, fn] of pending) {
    try {
      await fn();
      passed++;
      console.log(`  ok  ${name}`);
    } catch (err) {
      console.error(`FAIL  ${name}\n      ${err.message}`);
      process.exitCode = 1;
    }
  }
  console.log(`\n${passed}/${pending.length} passed\n`);
}

const note = (id, createdAt = '2026-01-01') => ({ id, raw_text: id, summary: null, created_at: createdAt });
const ids = (n) => Array.from({ length: n }, (_, i) => note(`id-${i}`));

// ---------------------------------------------------------------- chunking

test('500 notes across 10 agents gives 50 each, nothing lost or duplicated', () => {
  const chunks = dealIntoChunks(ids(500), 10);
  assert.strictEqual(chunks.length, 10);
  chunks.forEach((c) => assert.strictEqual(c.length, 50));
  assert.strictEqual(new Set(chunks.flat().map((n) => n.id)).size, 500);
});

test('uneven split spreads the remainder rather than dropping it', () => {
  const chunks = dealIntoChunks(ids(23), 10);
  assert.strictEqual(chunks.flat().length, 23);
  assert.deepStrictEqual(chunks.map((c) => c.length), [3, 3, 3, 2, 2, 2, 2, 2, 2, 2]);
});

test('round-robin interleaves by age instead of grouping eras', () => {
  const chunks = dealIntoChunks([note('a'), note('b'), note('c'), note('d'), note('e'), note('f')], 3);
  assert.deepStrictEqual(chunks[0].map((n) => n.id), ['a', 'd']);
  assert.deepStrictEqual(chunks[1].map((n) => n.id), ['b', 'e']);
});

test('fewer notes than agents yields one note per chunk, no empty chunks', () => {
  const chunks = dealIntoChunks(ids(3), 10);
  assert.strictEqual(chunks.length, 3);
  chunks.forEach((c) => assert.strictEqual(c.length, 1));
});

test('empty corpus yields no chunks', () => {
  assert.deepStrictEqual(dealIntoChunks([], 10), []);
});

// ------------------------------------------------------------- parsing

const allowed = new Set(['keep-1', 'keep-2']);
const row = (over) => JSON.stringify([{ note_id: 'keep-1', level: 4, relation_type: 'supports', explanation: 'because', ...over }]);

test('accepts a well-formed row', () => {
  const out = parseAgentResponse(row(), allowed);
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].relation_type, 'supports');
  assert.strictEqual(out[0].level, 4);
  assert.strictEqual(out[0].relevance_score, 0.8, 'ranked as level / 5');
});

test('drops a hallucinated id the agent was never shown', () => {
  assert.deepStrictEqual(parseAgentResponse(row({ note_id: 'not-in-chunk' }), allowed), []);
});

test('drops a level under the minimum for its relation', () => {
  assert.deepStrictEqual(parseAgentResponse(row({ level: 3 }), allowed), []);
});

test('clamps a level above 5, and rounds one that is not whole', () => {
  assert.strictEqual(parseAgentResponse(row({ level: 9 }), allowed)[0].level, 5);
  assert.strictEqual(parseAgentResponse(row({ level: '4.4' }), allowed)[0].level, 4);
});

test('drops a non-numeric level, and a row that sends only the old score', () => {
  assert.deepStrictEqual(parseAgentResponse(row({ level: 'high' }), allowed), []);
  assert.deepStrictEqual(parseAgentResponse(row({ level: undefined, relevance_score: 0.9 }), allowed), []);
});

test('falls back to "extends" for an unknown relation type', () => {
  assert.strictEqual(parseAgentResponse(row({ relation_type: 'vibes' }), allowed)[0].relation_type, 'extends');
});

test('drops a row with no explanation', () => {
  assert.deepStrictEqual(parseAgentResponse(row({ explanation: '   ' }), allowed), []);
});

test('keeps the gist alongside the explanation', () => {
  const out = parseAgentResponse(row({ gist: '  what the note says  ' }), allowed);
  assert.strictEqual(out[0].gist, 'what the note says');
  assert.strictEqual(out[0].explanation, 'because');
});

test('keeps the exact candidate passage used for retrieval', () => {
  const out = parseAgentResponse(row({ matched_text: '  the exact source words  ' }), allowed);
  assert.strictEqual(out[0].matched_text, 'the exact source words');
});

test('keeps a row with no gist, leaving it empty', () => {
  const out = parseAgentResponse(row({ gist: 42 }), allowed);
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].gist, '');
});

test('survives a ```json fence', () => {
  assert.strictEqual(parseAgentResponse('```json\n' + row() + '\n```', allowed).length, 1);
});

test('survives prose wrapped around the array', () => {
  assert.strictEqual(parseAgentResponse(`Sure! Here you go:\n${row()}\nHope that helps.`, allowed).length, 1);
});

test('an empty array is a valid answer, not an error', () => {
  assert.deepStrictEqual(parseAgentResponse('[]', allowed), []);
});

test('unparseable output yields nothing rather than throwing', () => {
  assert.deepStrictEqual(parseAgentResponse('I could not do that.', allowed), []);
  assert.deepStrictEqual(parseAgentResponse('[{broken', allowed), []);
  assert.deepStrictEqual(parseAgentResponse('{"note_id":"keep-1"}', allowed), []);
});

const result = (over = {}) => ({ note_id: 'keep-1', level: 4, relation_type: 'supports', explanation: 'because', ...over });

test('reads the {"results": [...]} object agents are asked for', () => {
  const out = parseAgentResponse(JSON.stringify({ results: [result(), result({ note_id: 'keep-2' })] }), allowed);
  assert.deepStrictEqual(out.map((r) => r.note_id), ['keep-1', 'keep-2']);
});

test('a lone result sent as a bare object is still read, not lost', () => {
  assert.strictEqual(parseAgentResponse(JSON.stringify(result()), allowed).length, 1);
});

test('a list under some other key is still read', () => {
  assert.strictEqual(parseAgentResponse(JSON.stringify({ matches: [result()] }), allowed).length, 1);
});

test('an empty results object means nothing matched', () => {
  assert.deepStrictEqual(parseAgentResponse('{"results": []}', allowed), []);
});

test('the agent prompt asks for an object, which JSON-object mode allows on every provider', () => {
  const prompt = buildPrompt('d', [note('a')]);
  assert.ok(prompt.includes('{"results": [{"note_id"'));
  assert.ok(prompt.includes('respond with ONLY the JSON object'));
});

test('keeps only the first of a repeated id', () => {
  const dupes = JSON.stringify([
    { note_id: 'keep-1', level: 5, relation_type: 'supports', explanation: 'first' },
    { note_id: 'keep-1', level: 3, relation_type: 'extends', explanation: 'second' },
  ]);
  const out = parseAgentResponse(dupes, allowed);
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].explanation, 'first');
});

test('skips null entries without dropping good ones', () => {
  const mixed = JSON.stringify([null, { note_id: 'keep-2', level: 4, relation_type: 'question', explanation: 'ok' }]);
  assert.strictEqual(parseAgentResponse(mixed, allowed).length, 1);
});

// ------------------------------------------------------------- streaming

async function readEvents(stream) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  return text.trim().split('\n').map((line) => JSON.parse(line));
}

// Every note in a chunk is scored relevant, so matches track what has finished.
const matchEveryNote = (prompt) =>
  Promise.resolve(JSON.stringify([...prompt.matchAll(/^ID: (\S+)$/gm)].map((m) => ({
    note_id: m[1], level: 4, relation_type: 'supports', gist: 'g', explanation: 'e',
  }))));

const streamOptions = (over) => ({
  draft: 'a draft long enough to search',
  notes: ids(6),
  agentCount: 3,
  concurrency: 3,
  generate: matchEveryNote,
  isRetryable: () => false,
  maxPerSection: 50,
  allFailedMessage: 'all failed',
  failedMessage: 'failed',
  ...over,
});

test('stream reports start, one progress per agent, then done', async () => {
  const events = await readEvents(streamRelevanceSearch(streamOptions()));
  assert.deepStrictEqual(events.map((e) => e.type), ['start', 'progress', 'progress', 'progress', 'done']);
  assert.deepStrictEqual(events[0], { type: 'start', notes_total: 6, agents_total: 3 });
  assert.deepStrictEqual(events.slice(1, 4).map((e) => e.agents_done), [1, 2, 3]);
  assert.strictEqual(events[3].matches, 6);
  assert.strictEqual(events[4].results.length, 6);
  assert.deepStrictEqual(events[4].coverage, { notes_searched: 6, notes_total: 6, complete: true });
});

test('pre-filter: agents read only the selected notes, and start reports that count', async () => {
  const all = ids(6);
  const read = [];
  const events = await readEvents(streamRelevanceSearch(streamOptions({
    notes: all,
    selectNotes: async (sections) => { assert.ok(sections.length > 0); return all.slice(0, 2); },
    generate: (prompt) => { read.push(...[...prompt.matchAll(/^ID: (\S+)$/gm)].map((m) => m[1])); return matchEveryNote(prompt); },
  })));
  assert.deepStrictEqual(events[0], { type: 'start', notes_total: 2, agents_total: 2 });
  assert.deepStrictEqual(read.sort(), all.slice(0, 2).map((n) => n.id).sort());
  assert.deepStrictEqual(events.at(-1).coverage, { notes_searched: 2, notes_total: 2, complete: true });
});

test('pre-filter: picking no notes is an empty result, not an outage', async () => {
  let calls = 0;
  const events = await readEvents(streamRelevanceSearch(streamOptions({
    selectNotes: async () => [],
    generate: (prompt) => { calls++; return matchEveryNote(prompt); },
  })));
  assert.strictEqual(calls, 0);
  assert.deepStrictEqual(events.map((e) => e.type), ['done']);
  assert.deepStrictEqual(events[0].results, []);
});

test('stream includes a combined summary of the final matches', async () => {
  const events = await readEvents(streamRelevanceSearch(streamOptions({
    summarize: async (results) => `Summary of ${results.length} notes`,
  })));
  assert.strictEqual(events.at(-1).summary, 'Summary of 6 notes');
});

test('summary failure does not hide retrieved notes', async () => {
  const events = await readEvents(streamRelevanceSearch(streamOptions({
    summarize: async () => { throw new Error('summary unavailable'); },
  })));
  assert.strictEqual(events.at(-1).type, 'done');
  assert.strictEqual(events.at(-1).results.length, 6);
});

test('stream reports progress before the slowest agent finishes', async () => {
  let releaseSlow;
  const slow = new Promise((resolve) => { releaseSlow = resolve; });
  let calls = 0;
  const generate = (prompt) => (calls++ === 0 ? slow.then(() => matchEveryNote(prompt)) : matchEveryNote(prompt));
  const reader = streamRelevanceSearch(streamOptions({ generate })).getReader();
  const decoder = new TextDecoder();
  let text = '';
  while ((text.match(/"progress"/g) ?? []).length < 2) {
    text += decoder.decode((await reader.read()).value, { stream: true });
  }
  assert.ok(!text.includes('"done"'), 'done arrived before the slow agent was released');
  releaseSlow();
  await reader.cancel();
});

test('stream ends in an error event when every agent fails', async () => {
  const events = await readEvents(streamRelevanceSearch(streamOptions({ generate: () => Promise.reject(new Error('down')) })));
  assert.deepStrictEqual(events.at(-1), { type: 'error', error: 'all failed' });
  assert.ok(events.filter((e) => e.type === 'progress').every((e) => e.matches === 0));
});

// ------------------------------------------------------------- merging

const res = (id, score) => ({ note_id: id, level: Math.round(score * 5), relevance_score: score, relation_type: 'extends', explanation: 'x' });

test('ranks by score across agents, highest first', () => {
  const { results } = mergeAgentResults(
    [
      { chunkSize: 2, results: [res('low', 0.55)] },
      { chunkSize: 2, results: [res('high', 0.95)] },
      { chunkSize: 2, results: [res('mid', 0.7)] },
    ],
    new Map(),
    50
  );
  assert.deepStrictEqual(results.map((r) => r.note_id), ['high', 'mid', 'low']);
});

test('a failed agent is excluded from the searched count', () => {
  const { notesSearched } = mergeAgentResults(
    [{ chunkSize: 50, results: [] }, { chunkSize: 50, results: null }, { chunkSize: 50, results: [] }],
    new Map(),
    50
  );
  assert.strictEqual(notesSearched, 100, 'the failed agent’s 50 notes must not count as searched');
});

test('all agents succeeding counts every note', () => {
  const outcomes = Array.from({ length: 10 }, () => ({ chunkSize: 50, results: [] }));
  assert.strictEqual(mergeAgentResults(outcomes, new Map(), 50).notesSearched, 500);
});


test('caps the returned list at the per-section limit', () => {
  const many = Array.from({ length: 80 }, (_, i) => res(`n-${i}`, 0.5 + i / 1000));
  assert.strictEqual(mergeAgentResults([{ chunkSize: 80, results: many }], new Map(), 50).results.length, 50);
});

test('the same note from two agents keeps the higher score', () => {
  const { results } = mergeAgentResults(
    [{ chunkSize: 1, results: [res('dupe', 0.6)] }, { chunkSize: 1, results: [res('dupe', 0.9)] }],
    new Map(),
    50
  );
  assert.strictEqual(results.length, 1);
  assert.strictEqual(results[0].relevance_score, 0.9);
});

test('every agent failing reports nothing searched', () => {
  const { results, notesSearched } = mergeAgentResults(
    [{ chunkSize: 50, results: null }, { chunkSize: 50, results: null }],
    new Map(),
    50
  );
  assert.strictEqual(notesSearched, 0);
  assert.deepStrictEqual(results, []);
});

// --------------------------------------------------------- orchestration

const okResponse = (id) => JSON.stringify([{ note_id: id, level: 4, relation_type: 'supports', explanation: 'ok' }]);
const never = () => false;
const always = () => true;

test('a fan-out where every agent succeeds reads the whole corpus', async () => {
  const { outcomes } = await runRelevanceAgents({
    draft: 'draft', notes: ids(50), agentCount: 10, concurrency: 5,
    generate: async () => '[]', isRetryable: never,
  });
  assert.strictEqual(outcomes.length, 10);
  assert.strictEqual(outcomes.reduce((sum, o) => sum + o.chunkSize, 0), 50);
  outcomes.forEach((o) => assert.ok(Array.isArray(o.results)));
});

test('one permanently failing agent does not sink the others', async () => {
  let call = 0;
  const { outcomes } = await runRelevanceAgents({
    draft: 'draft', notes: ids(30), agentCount: 3, concurrency: 3,
    generate: async () => { if (call++ === 1) throw new Error('boom'); return '[]'; },
    isRetryable: never,
  });
  const failed = outcomes.filter((o) => o.results === null);
  assert.strictEqual(failed.length, 1, 'exactly one agent should be marked unread');
  assert.strictEqual(outcomes.filter((o) => o.results !== null).length, 2);
});

test('a retryable failure is retried and can then succeed', async () => {
  const attempts = new Map();
  const { outcomes } = await runRelevanceAgents({
    draft: 'draft', notes: [note('id-0')], agentCount: 1, concurrency: 1,
    generate: async (prompt) => {
      const n = (attempts.get(prompt) ?? 0) + 1;
      attempts.set(prompt, n);
      if (n === 1) throw new Error('429');
      return okResponse('id-0');
    },
    isRetryable: always,
  });
  assert.strictEqual([...attempts.values()][0], 2, 'should have taken a second attempt');
  assert.strictEqual(outcomes[0].results.length, 1);
});

test('a non-retryable failure is not retried', async () => {
  let calls = 0;
  const { outcomes } = await runRelevanceAgents({
    draft: 'draft', notes: [note('id-0')], agentCount: 1, concurrency: 1,
    generate: async () => { calls++; throw new Error('bad request'); },
    isRetryable: never,
  });
  assert.strictEqual(calls, 1);
  assert.strictEqual(outcomes[0].results, null);
});

test('an agent that fails twice is reported unread, not empty', async () => {
  const { outcomes } = await runRelevanceAgents({
    draft: 'draft', notes: [note('id-0')], agentCount: 1, concurrency: 1,
    generate: async () => { throw new Error('429'); },
    isRetryable: always,
  });
  assert.strictEqual(outcomes[0].results, null, 'null means unread; [] would mean "read, nothing relevant"');
});

test('concurrency limit is respected', async () => {
  let inFlight = 0; let peak = 0;
  await runRelevanceAgents({
    draft: 'draft', notes: ids(100), agentCount: 10, concurrency: 3,
    generate: async () => {
      inFlight++; peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 10));
      inFlight--;
      return '[]';
    },
    isRetryable: never,
  });
  assert.ok(peak <= 3, `expected at most 3 concurrent calls, saw ${peak}`);
});

test('results only survive if the id belongs to that agent’s own chunk', async () => {
  // Every agent claims note id-0, but only one was actually shown it.
  const { outcomes } = await runRelevanceAgents({
    draft: 'draft', notes: ids(10), agentCount: 10, concurrency: 5,
    generate: async () => okResponse('id-0'), isRetryable: never,
  });
  const total = outcomes.reduce((sum, o) => sum + (o.results?.length ?? 0), 0);
  assert.strictEqual(total, 1, 'the other nine agents’ claims on id-0 must be rejected');
});

// ------------------------------------------------------------ draft prep

test('a long draft reaches the agents whole, middle included', () => {
  const long = 'A'.repeat(4000) + 'MIDDLE-IDEA' + 'B'.repeat(5000) + 'ZZZ-TAIL';
  assert.ok(buildPrompt(long, [note('a')]).includes(long));
});

test('truncate only trims past the limit', () => {
  assert.strictEqual(truncate('abc', 10), 'abc');
  assert.strictEqual(truncate('abcdef', 3), 'abc...');
});

// ------------------------------------------------------------------ goal

test('goal context keeps trimmed strings and drops anything else', () => {
  assert.deepStrictEqual(readGoalContext({ name: '  Beta  testing ', goal: ' Find users ' }), { domain: 'Beta testing', goal: 'Find users' });
  assert.deepStrictEqual(readGoalContext({ name: '', goal: 42 }), { domain: null, goal: null });
  assert.deepStrictEqual(readGoalContext(null), { domain: null, goal: null });
  assert.strictEqual(readGoalContext({ goal: 'x'.repeat(1000) }).goal.length, 300);
});

test('the goal appears in the agent prompt only when there is one', () => {
  const withGoal = buildPrompt('my draft', [note('a')], 'Validate pricing');
  assert.ok(withGoal.includes('<goal>\nValidate pricing\n</goal>'));
  assert.ok(!buildPrompt('my draft', [note('a')]).includes('<goal>'));
});

test('the goal does not disturb the shared prompt prefix that caching relies on', () => {
  const prefix = (text) => text.slice(0, text.indexOf('<draft>'));
  assert.strictEqual(prefix(buildPrompt('d', [note('a')], 'Some goal')), prefix(buildPrompt('d', [note('a')])));
});

// ------------------------------------------------------------------ anchor

test('an anchor is found despite case, spacing and curly quotes', () => {
  const text = 'Call went well.\nThe tester said she’d  pay $20/month for this.';
  const span = findAnchor(text, "the tester said she'd pay $20/month");
  assert.ok(span);
  assert.strictEqual(text.slice(span.start, span.end), 'The tester said she’d  pay $20/month');
});

test('an anchor is found when the text has bold or italics the quote leaves out', () => {
  const text = "* First\nI'll name the one task and get up *for that*, not **for the whole day**.";
  const span = findAnchor(text, 'name the one task and get up for that, not for the whole');
  assert.ok(span);
  assert.strictEqual(text.slice(span.start, span.end), 'name the one task and get up *for that*, not **for the whole');
  assert.ok(findAnchor(text, 'get up *for that*, not'));
  assert.strictEqual(findAnchor(text, '**********'), null);
});

test('an anchor wrapped in quotes or trailing an ellipsis still matches', () => {
  const text = 'I am struggling to find the first 10 users for the product.';
  const span = findAnchor(text, '"struggling to find the first 10 users..."');
  assert.strictEqual(text.slice(span.start, span.end), 'struggling to find the first 10 users');
});

test('an anchor that is not in the text, or is too short, is rejected', () => {
  assert.strictEqual(findAnchor('I need more users', 'I need more customers'), null);
  assert.strictEqual(findAnchor('I need more users', 'more'), null);
});

// ------------------------------------------------------------------ insight

const DRAFT = 'Tester said she would pay $20/month for this if it synced with Notion. She got lost on the empty home screen.';
const insightIds = new Set(['n1', 'n2']);
const PAST = new Map([
  ['n1', 'Pricing test in March: two testers said $10 was the most they would pay. Nobody took $15.'],
  ['n2', 'Sam got lost on the empty home screen too. A sample note would have helped.'],
]);
const parseOpts = (askForGoal = false) => ({ draft: DRAFT, allowedNoteIds: insightIds, askForGoal, noteTextById: PAST });
const quote = (text, noteId = 'n1') => ({ note_id: noteId, text });
const card = (over = {}) => ({
  kind: 'helps', anchor: 'she would pay $20/month', text: 'In March {1}.', quotes: [quote('two testers said $10 was the most')],
  idea: 'ask the next tester to pick $10 or $20', note_ids: ['n1'], ...over,
});
const insightJson = (over = {}) => JSON.stringify({ intent: 'capturing', insights: [card(over)] });
const first = (raw, opts = parseOpts()) => parseInsightResponse(raw, opts).insights[0];

test('a well-formed insight is kept, with its anchor taken from the draft itself', () => {
  const insight = first(insightJson());
  assert.strictEqual(insight.anchor, 'she would pay $20/month');
  assert.strictEqual(insight.intent, 'capturing');
  assert.deepStrictEqual(insight.note_ids, ['n1']);
});

test('an empty insights list is a valid answer, not a failure, and still says what the note is doing', () => {
  const raw = JSON.stringify({ intent: 'learning', insights: [] });
  assert.deepStrictEqual(parseInsightResponse(raw, parseOpts()), { insights: [], goal_suggestions: [], intent: 'learning', failed: false, checks: { dropped: {}, redirected: 0 } });
});

test('a missing or unknown note intent is reported as null, not guessed', () => {
  assert.strictEqual(parseInsightResponse(JSON.stringify({ insights: [] }), parseOpts()).intent, null);
  assert.strictEqual(parseInsightResponse(JSON.stringify({ intent: 'daydreaming', insights: [] }), parseOpts()).intent, null);
});

test('a reply cut off mid-JSON is a failure, not "nothing useful"', () => {
  const cut = '{"intent": "capturing", "insights": [{"anchor": "she would pay';
  assert.strictEqual(parseInsightResponse(cut, parseOpts()).failed, true);
});

test('an older single "insight" reply is still read', () => {
  const raw = JSON.stringify({ intent: 'capturing', insight: card() });
  assert.strictEqual(parseInsightResponse(raw, parseOpts()).insights.length, 1);
});

test('up to three insights are kept, each on its own passage', () => {
  const raw = JSON.stringify({ intent: 'capturing', insights: [
    card(),
    card({ anchor: 'got lost on the empty home screen', text: 'Sam {1}.', quotes: [quote('got lost on the empty home screen too', 'n2')] }),
    card({ anchor: 'synced with Notion', text: 'Then: {1}.', quotes: [quote('Nobody took $15.')] }),
    card({ anchor: 'Tester said', text: 'Also {1}.', quotes: [quote('A sample note would have helped', 'n2')] }),
  ] });
  const { insights } = parseInsightResponse(raw, parseOpts());
  assert.deepStrictEqual(insights.map((i) => i.anchor), ['she would pay $20/month', 'got lost on the empty home screen', 'synced with Notion']);
});

test('an insight whose passage overlaps an earlier one is dropped as the same issue', () => {
  const raw = JSON.stringify({ intent: 'capturing', insights: [
    card(),
    card({ anchor: 'would pay $20/month for this', text: 'Again {1}.' }),
  ] });
  assert.strictEqual(parseInsightResponse(raw, parseOpts()).insights.length, 1);
});

test('a repeated insight is dropped', () => {
  const raw = JSON.stringify({ intent: 'capturing', insights: [card(), card({ anchor: '' })] });
  assert.strictEqual(parseInsightResponse(raw, parseOpts()).insights.length, 1);
});

test('invented citations are dropped, and a quote from a note it was not given drops the card', () => {
  assert.deepStrictEqual(first(insightJson({ note_ids: ['n1', 'made-up'] })).note_ids, ['n1']);
  assert.strictEqual(first(insightJson({ quotes: [quote('two testers said $10 was the most', 'made-up')] })), undefined);
});

test('a helps card without its idea is dropped rather than shown half-formed', () => {
  assert.strictEqual(first(insightJson({ idea: '  ' })), undefined);
});

test('quotes are taken from the note itself, so a slip in the model\'s copy never shows', () => {
  const insight = first(insightJson({ quotes: [quote('Two testers said $10 was the  most')] }));
  assert.deepStrictEqual(insight.quotes, [quote('two testers said $10 was the most')]);
});

test('a sentence that quotes words the note does not have is dropped, not shown as theirs', () => {
  assert.strictEqual(first(insightJson({ quotes: [quote('three testers wanted a yearly plan')] })), undefined);
  assert.strictEqual(first(insightJson({ text: 'In March {2}.' })), undefined, 'a placeholder with no quote behind it');
  assert.strictEqual(first(insightJson({ text: 'In March they were cheap.' })), undefined, 'a card must carry their words');
});

test('placeholders are renumbered in use order, and the model\'s own quotation marks are dropped', () => {
  const insight = first(insightJson({ text: 'Then ‘{2}’, after {1}.', quotes: [quote('two testers said $10 was the most'), quote('Nobody took $15.')] }));
  assert.strictEqual(insight.text, 'Then {1}, after {2}.');
  assert.deepStrictEqual(insight.quotes.map((q) => q.text), ['Nobody took $15.', 'two testers said $10 was the most']);
});

test('a solution carries its answer word for word from the note, or is dropped', () => {
  const solved = first(insightJson({ kind: 'solution', idea: undefined, answer: quote('nobody took $15') }));
  assert.strictEqual(solved.kind, 'solution');
  assert.deepStrictEqual(solved.answer, quote('Nobody took $15'));
  assert.strictEqual(solved.action, 'Nobody took $15');
  assert.strictEqual(first(insightJson({ kind: 'solution', answer: quote('most people would pay $30') })), undefined);
  assert.strictEqual(first(insightJson({ kind: 'extension' })), undefined, 'an extension needs the words it would merge');
});

test('each cited note gets its own heading and line, with quotes numbered alongside the card sentence', () => {
  const insight = first(insightJson({
    note_ids: ['n1', 'n2'],
    quotes: [quote('two testers said $10 was the most'), quote('A sample note would have helped', 'n2'), quote('Nobody took $15')],
    evidence: [
      { note_id: 'n2', heading: '"What helped Sam":', text: 'Sam found {2}. It came back because your new note has her lost too.' },
      { note_id: 'n1', heading: 'Your last price test', text: 'In March {1}, and {3}.' },
      { note_id: 'n1', heading: 'A second entry for the same note', text: 'Again {1}.' },
    ],
  }));
  assert.deepStrictEqual(insight.quotes.map((q) => q.text), ['two testers said $10 was the most', 'A sample note would have helped', 'Nobody took $15']);
  assert.deepStrictEqual(insight.evidence, [
    { note_id: 'n2', heading: 'What helped Sam', text: 'Sam found {2}. It came back because your new note has her lost too.' },
    { note_id: 'n1', heading: 'Your last price test', text: 'In March {1}, and {3}.' },
  ]);
});

test('an evidence line that misquotes, quotes nothing or names an uncited note is dropped, not the card', () => {
  const insight = first(insightJson({
    quotes: [quote('two testers said $10 was the most'), quote('most people would pay $30')],
    evidence: [
      { note_id: 'n1', heading: 'Price test', text: 'You found {2}.' },
      { note_id: 'n1', heading: 'Price test', text: 'No quote here.' },
      { note_id: 'n2', heading: 'Sam', text: 'Sam found {1}.' },
    ],
  }));
  assert.ok(insight, 'the card survives');
  assert.deepStrictEqual(insight.evidence, []);
  assert.strictEqual(insight.quotes.length, 1);
});

test('a helps idea completes "Might help to ...", whatever way the model starts it', () => {
  assert.strictEqual(first(insightJson({ idea: 'Might help to: Say the price and just wait' })).action, 'say the price and just wait');
  assert.strictEqual(first(insightJson({ idea: 'AI demos first' })).action, 'AI demos first');
});

test('a contradiction needs no action, and a card with no kind takes its note\'s relation', () => {
  assert.strictEqual(first(insightJson({ kind: 'contradiction', idea: undefined })).action, '');
  const opts = { ...parseOpts(), relationOfNote: new Map([['n1', 'contradicts']]) };
  assert.strictEqual(first(insightJson({ kind: undefined }), opts).kind, 'contradiction');
  assert.strictEqual(first(insightJson({ kind: undefined })), undefined, 'no kind and nothing to infer it from');
});

test('a paraphrased anchor keeps the card but loses the highlight', () => {
  const insight = first(insightJson({ anchor: 'she is willing to spend twenty dollars' }));
  assert.ok(insight);
  assert.strictEqual(insight.anchor, '');
});

test('an unknown intent falls back to "reflecting"', () => {
  const raw = JSON.stringify({ ...JSON.parse(insightJson()), intent: 'daydreaming' });
  assert.strictEqual(first(raw).intent, 'reflecting');
});

test('a note\'s first line is its title, kept apart from the text; a one-line note is all text', () => {
  assert.deepStrictEqual(splitNoteTitle('Counting test\n\nRan the test. 94% accuracy.'), { title: 'Counting test', text: 'Ran the test. 94% accuracy.' });
  assert.deepStrictEqual(splitNoteTitle('  Just one line here  '), { title: '', text: 'Just one line here' });
  assert.deepStrictEqual(splitNoteTitle('Title only\n\n   '), { title: '', text: 'Title only' });
});

test('a note without a title gets its first five words, with "..." only when it goes on', () => {
  assert.strictEqual(defaultNoteTitle('I am trying to open up to Kate but it has been hard'), 'I am trying to open...');
  assert.strictEqual(defaultNoteTitle('## Golden rule: never ask, if your idea is good'), 'Golden rule: never ask, if...');
  assert.strictEqual(defaultNoteTitle('one two three four five, six'), 'one two three four five...');
  assert.strictEqual(defaultNoteTitle('Call mom tomorrow'), 'Call mom tomorrow');
});

test('an older note saved without a title reads as five words over its whole text', () => {
  const kate = "I am trying to open up to Kate but it's been hard like I don't fully know what to say.";
  // The whole note on one line used to become the title, with nothing in the body.
  assert.deepStrictEqual(readNoteTitle(kate), { title: 'I am trying to open...', body: kate, written: false });
  // A first paragraph far longer than a title.
  const long = `${kate}\n\nI want to be more open with her.`;
  assert.deepStrictEqual(readNoteTitle(long), { title: 'I am trying to open...', body: long, written: false });
  // An older import whose title was the body's first sentence.
  const imported = `I went to the store today.\n\nI went to the store today. It was closed.`;
  assert.deepStrictEqual(readNoteTitle(imported), { title: 'I went to the store...', body: 'I went to the store today. It was closed.', written: false });
  // A title saved by the new rule reads back the same way.
  assert.deepStrictEqual(readNoteTitle(`I am trying to open...\n\n${kate}`), { title: 'I am trying to open...', body: kate, written: false });
  // Titles people wrote stay as they are, even when the body starts the same way.
  assert.deepStrictEqual(readNoteTitle('Pricing\n\nPricing is too high for teams.'), { title: 'Pricing', body: 'Pricing is too high for teams.', written: true });
  assert.deepStrictEqual(readNoteTitle('Call mom tomorrow'), { title: 'Call mom tomorrow', body: '', written: true });
  assert.deepStrictEqual(readNoteTitle('# A long heading that someone wrote on purpose here and there\n\nBody.'), { title: '# A long heading that someone wrote on purpose here and there', body: 'Body.', written: true });
  // The search reads the whole text, not the made-up title.
  assert.deepStrictEqual(splitNoteTitle(kate), { title: '', text: kate });
  assert.deepStrictEqual(splitNoteTitle(`I am trying to open...\n\n${kate}`), { title: '', text: kate });
});

const LONG_NOTE = 'Ran the camera counting test at the depot over the weekend. Accuracy: 94% accuracy across 400 cars, with the misses almost all at night. Rain did not seem to matter at all.';
const quoteCard = (text) => JSON.stringify({ intent: 'capturing', insights: [card({ quotes: [quote(text)] })] });
const longOpts = { ...parseOpts(), noteTextById: new Map([['n1', LONG_NOTE]]) };

test('a quote that is nearly the whole note is dropped; only the part that matters may be quoted', () => {
  assert.strictEqual(first(quoteCard(LONG_NOTE), longOpts), undefined);
  assert.strictEqual(first(quoteCard('94% accuracy across 400 cars'), longOpts).quotes[0].text, '94% accuracy across 400 cars');
  const short = { ...parseOpts(), noteTextById: new Map([['n1', 'No more free pilots.']]) };
  assert.ok(first(quoteCard('No more free pilots.'), short), 'a one-sentence note can only be quoted whole');
});

test('a quote from a note\'s title is never accepted', async () => {
  const notes = [{ ...note('n1'), raw_text: `Counting test results\n\n${LONG_NOTE}` }];
  const reply = (quoted) => async () => JSON.stringify({ intent: 'capturing', insights: [{
    kind: 'helps', anchor: 'pay', text: 'You found {1}.', quotes: [{ note_id: 'n1', text: quoted }], idea: 'use the number', note_ids: ['n1'],
  }] });
  const run = (quoted) => findInsight({ draft: 'Would they pay?', context: { domain: null, goal: null }, notes, results: [hit('n1', 0.9)], excludeNoteId: null, generate: reply(quoted) });
  assert.strictEqual((await run('Counting test results')).insights.length, 0);
  assert.strictEqual((await run('94% accuracy across 400 cars')).insights.length, 1);
});

test('the insight prompt shows each past note\'s title apart from the text it may quote', () => {
  const prompt = buildInsightPrompt({
    draft: 'd', context: { domain: null, goal: 'g' }, recentNotes: [],
    matches: [{ note: { ...note('a'), raw_text: 'Counting test\n\nRan it: 94% accuracy.' }, result: hit('a', 0.9) }],
  });
  assert.ok(prompt.includes('Title: Counting test'));
  assert.ok(prompt.includes('Text:\nRan it: 94% accuracy.'));
  assert.ok(prompt.includes('Never quote a Title'));
});

const outboundOpts = { ...parseOpts(), directionOfNote: new Map([['n1', 'outbound']]) };
const outboundSolution = (over = {}) => insightJson({
  kind: 'solution', idea: undefined, anchor: 'she would pay $20/month',
  text: 'In March {1}.', problem: quote('two testers said $10 was the most'),
  answer: { note_id: 'this', text: 'she would pay $20/month for this' }, ...over,
});

test('a card on notes the draft helps is outbound; others are inbound', () => {
  assert.strictEqual(first(insightJson(), outboundOpts).direction, 'outbound');
  assert.strictEqual(first(insightJson()).direction, 'inbound');
});

test('an outbound solution keeps the earlier note\'s problem and the draft\'s own answer, both word for word', () => {
  const insight = first(outboundSolution(), outboundOpts);
  assert.strictEqual(insight.kind, 'solution');
  assert.deepStrictEqual(insight.problem, quote('two testers said $10 was the most'));
  assert.deepStrictEqual(insight.answer, { note_id: '', text: 'she would pay $20/month for this' }, 'the answer is the draft\'s words, marked with an empty note id');
  assert.strictEqual(insight.action, 'she would pay $20/month for this');
});

test('an outbound solution without its problem, or with an answer the draft does not have, is dropped', () => {
  assert.strictEqual(first(outboundSolution({ problem: undefined }), outboundOpts), undefined);
  assert.strictEqual(first(outboundSolution({ problem: quote('words the old note never had at all') }), outboundOpts), undefined);
  assert.strictEqual(first(outboundSolution({ answer: { note_id: 'this', text: 'she would gladly pay forty dollars' } }), outboundOpts), undefined);
});

test('a solution keeps the model\'s plain-words solution as its headline, beside the exact answer', () => {
  const insight = first(insightJson({ kind: 'solution', idea: undefined, answer: quote('Nobody took $15.'), solution: '“Offer the next tester $10 and see if they take it.”' }));
  assert.strictEqual(insight.solution, 'Offer the next tester $10 and see if they take it.', 'quotation marks the model added are dropped');
  assert.strictEqual(insight.answer.text, 'Nobody took $15.', 'the answer itself is still the past note\'s exact words');
  assert.strictEqual(insight.action, 'Nobody took $15.');
});

test('a solution without a solution line is still kept, and only solutions carry one', () => {
  assert.strictEqual(first(insightJson({ kind: 'solution', idea: undefined, answer: quote('Nobody took $15.') })).solution, '');
  assert.strictEqual(first(insightJson({ solution: 'Ask the next tester to choose.' })).solution, '', 'a helps card has no solution line');
  const outbound = first(outboundSolution({ solution: 'Charge $20 a month, the price your tester said she would pay.' }), outboundOpts);
  assert.strictEqual(outbound.solution, 'Charge $20 a month, the price your tester said she would pay.', 'an outbound solution gets one too');
});

test('the insight prompt asks for a solution line in plain words, as the one exception to quoting', () => {
  const prompt = buildInsightPrompt({ draft: DRAFT, context: { domain: null, goal: null }, recentNotes: [], matches: [] });
  assert.ok(/SOLUTION - required on every "solution" card, and only there: one sentence in your own plain words/.test(prompt));
  assert.ok(prompt.includes('a "solution" card always has both "answer" and "solution"'));
  assert.ok(prompt.includes('The one exception is a solution\'s SOLUTION line'));
  assert.ok(prompt.includes('"solution": "<solution only, your own words>"'));
});

test('an inbound solution ignores any problem field', () => {
  const insight = first(insightJson({ kind: 'solution', idea: undefined, answer: quote('nobody took $15'), problem: quote('two testers said $10 was the most') }));
  assert.strictEqual(insight.problem, null);
  assert.strictEqual(insight.answer.note_id, 'n1');
});

test('an extension quoting a past note is kept even when the agents called that note outbound', () => {
  // The card's own words win over the agents' direction (Dec 15).
  const out = parseInsightResponse(insightJson({ kind: 'extension', answer: quote('nobody took $15') }), outboundOpts);
  assert.strictEqual(out.insights[0].kind, 'extension');
  assert.strictEqual(out.insights[0].direction, 'inbound');
  assert.strictEqual(out.insights[0].answer.text, 'Nobody took $15');
  assert.deepStrictEqual(out.checks, { dropped: {}, redirected: 1 });
});

test('an outbound extension with nothing of theirs to merge is dropped', () => {
  const out = parseInsightResponse(insightJson({ kind: 'extension', answer: quote('words that are not in the note') }), outboundOpts);
  assert.deepStrictEqual(out.insights, []);
  assert.deepStrictEqual(out.checks.dropped, { outbound_extension: 1 });
});

test('the insight prompt keeps dates out of the card sentence, which the card already shows correctly', () => {
  const prompt = buildInsightPrompt({ draft: 'd', context: { domain: null, goal: 'g' }, recentNotes: [], matches: [{ note: note('a'), result: hit('a', 0.9) }] });
  assert.ok(prompt.includes('never write a date or a day'));
  assert.ok(!/On Sep \d/.test(prompt), 'no example sentence models a date');
});

test('the insight prompt allows an outbound solution, with the draft as its answer', () => {
  const prompt = buildInsightPrompt({ draft: 'd', context: { domain: null, goal: 'g' }, recentNotes: [], matches: [{ note: note('a'), result: hit('a', 0.9) }] });
  assert.ok(prompt.includes('When the note being written answers a problem or open question in that past note, give "solution"'));
  assert.ok(prompt.includes('"note_id": "this"'));
});

test('goal suggestions are kept only when asked for, deduplicated and capped at three', () => {
  const raw = JSON.stringify({ intent: 'capturing', insights: [], goal_suggestions: ['Validate pricing', 'Validate pricing', 'Find users', 'Raise money', 'Hire'] });
  assert.deepStrictEqual(parseInsightResponse(raw, parseOpts(true)).goal_suggestions, ['Validate pricing', 'Find users', 'Raise money']);
  assert.deepStrictEqual(parseInsightResponse(raw, parseOpts(false)).goal_suggestions, []);
});

test('unparseable insight output is reported as a failure rather than throwing', () => {
  assert.deepStrictEqual(parseInsightResponse('no json here', parseOpts(true)), { insights: [], goal_suggestions: [], intent: null, failed: true });
});

const hit = (id, score, relation = 'supports') => ({ note_id: id, relevance_score: score, relation_type: relation, gist: '', explanation: 'why' });

test('every match that cleared its bar feeds the insight, in rank order', () => {
  const matches = selectInsightMatches([hit('a', 0.9), hit('b', 0.62, 'extends'), hit('gone', 0.8)], [note('a'), note('b')]);
  assert.deepStrictEqual(matches.map((m) => m.note.id), ['a', 'b'], 'only notes that no longer exist are left out');
});

test('without a cap, every match that cleared its bar is kept', () => {
  const many = Array.from({ length: 8 }, (_, i) => res(`n${i}`, 0.9 - i * 0.02));
  assert.strictEqual(mergeAgentResults([{ chunkSize: 8, results: many }], new Map()).results.length, 8);
});

test('recent Domain notes are newest first, same Domain only, without the note itself', () => {
  const notes = [
    { ...note('old', '2026-01-01'), category: 'Beta' },
    { ...note('new', '2026-03-01'), category: ' beta ' },
    { ...note('self', '2026-04-01'), category: 'Beta' },
    { ...note('other', '2026-05-01'), category: 'Cooking' },
  ];
  assert.deepStrictEqual(recentDomainNotes(notes, 'Beta', 'self').map((n) => n.id), ['new', 'old']);
  assert.deepStrictEqual(recentDomainNotes(notes, null, null), []);
});

test('the insight prompt asks for goal suggestions only when the Domain has no goal', () => {
  const base = { draft: 'd', recentNotes: [], matches: [{ note: note('a'), result: hit('a', 0.9) }] };
  assert.ok(buildInsightPrompt({ ...base, context: { domain: 'Beta', goal: null } }).includes('GOAL_SUGGESTIONS'));
  assert.ok(!buildInsightPrompt({ ...base, context: { domain: 'Beta', goal: 'Find users' } }).includes('GOAL_SUGGESTIONS'));
  assert.ok(!buildInsightPrompt({ ...base, context: { domain: null, goal: null } }).includes('GOAL_SUGGESTIONS'));
});

test('the insight prompt asks for their own words, connected, and never for text to put in the note', () => {
  const prompt = buildInsightPrompt({
    draft: 'Pricing is unclear.', context: { domain: 'Product', goal: 'Choose pricing' }, recentNotes: [],
    matches: [{ note: note('a'), result: hit('a', 0.9, 'solves') }],
  });
  assert.ok(prompt.includes('THEIR WORDS, NOT YOURS'));
  assert.ok(prompt.includes('Whenever such an answer exists, give this card'));
  assert.ok(prompt.includes('"quotes": [{"note_id"'));
  assert.ok(!prompt.includes('added to the note'));
});

test('no matches means no insight call at all', async () => {
  let calls = 0;
  const out = await findInsight({
    draft: 'd', context: { domain: null, goal: null }, notes: [note('a')], results: [], excludeNoteId: null,
    generate: async () => { calls++; return '{}'; },
  });
  assert.strictEqual(calls, 0);
  assert.deepStrictEqual(out, { insights: [], goal_suggestions: [], intent: null, failed: false }, 'skipped is not failed');
});

test('stream carries the insights, the first one alone for older clients, and goal suggestions', async () => {
  const insight = { anchor: 'a', intent: 'capturing', text: 't', action: 'x', note_ids: ['id-0'] };
  const events = await readEvents(streamRelevanceSearch(streamOptions({
    findInsight: async () => ({ insights: [insight], goal_suggestions: ['Find users'], intent: 'capturing', failed: false }),
  })));
  const done = events.at(-1);
  assert.strictEqual(done.type, 'done');
  assert.deepStrictEqual(done.insights, [insight]);
  assert.deepStrictEqual(done.insight, insight);
  assert.deepStrictEqual(done.goal_suggestions, ['Find users']);
  assert.strictEqual(done.note_intent, 'capturing');
  assert.strictEqual(done.insight_failed, false);
  assert.strictEqual(done.summary, undefined);
});

test('a failing insight step still delivers the matches', async () => {
  const events = await readEvents(streamRelevanceSearch(streamOptions({
    findInsight: async () => { throw new Error('model down'); },
  })));
  const done = events.at(-1);
  assert.strictEqual(done.type, 'done');
  assert.ok(done.results.length > 0);
  assert.deepStrictEqual(done.insights, []);
  assert.strictEqual(done.insight, null);
  assert.strictEqual(done.insight_failed, true, 'the app must be able to tell a failure from "nothing useful"');
});

test('without an insight step, "done" has no insight fields at all', async () => {
  const events = await readEvents(streamRelevanceSearch(streamOptions()));
  assert.ok(!('insight' in events.at(-1)));
  assert.ok(!('insights' in events.at(-1)));
});

// ------------------------------------------------------------ direction

const NOW = Date.parse('2026-06-15');
const aged = new Map([['older', '2025-01-01'], ['newer', '2026-06-01']]);
const dir = (id, score, direction, relation = 'extends') => ({ ...res(id, score), direction, relation_type: relation });

test('outbound: between equally strong problems, the recent one wins', () => {
  const { results } = mergeAgentResults([{ chunkSize: 2, results: [dir('older', 0.8, 'outbound'), dir('newer', 0.8, 'outbound')] }], aged, 50, NOW);
  assert.deepStrictEqual(results.map((r) => r.note_id), ['newer', 'older']);
});

test('inbound: solutions are not aged, so a tie keeps its order', () => {
  const { results } = mergeAgentResults([{ chunkSize: 2, results: [dir('older', 0.8, 'inbound'), dir('newer', 0.8, 'inbound')] }], aged, 50, NOW);
  assert.deepStrictEqual(results.map((r) => r.note_id), ['older', 'newer']);
});

test('contradictions ignore recency even when outbound', () => {
  const { results } = mergeAgentResults([{ chunkSize: 2, results: [
    dir('older', 0.9, 'outbound', 'contradicts'), dir('newer', 0.9, 'outbound', 'contradicts'),
  ] }], aged, 50, NOW);
  assert.deepStrictEqual(results.map((r) => r.note_id), ['older', 'newer']);
});

test('recency is a boost, never enough to beat a clearly stronger match', () => {
  const { results } = mergeAgentResults([{ chunkSize: 2, results: [dir('older', 0.9, 'outbound'), dir('newer', 0.8, 'outbound')] }], aged, 50, NOW);
  assert.deepStrictEqual(results.map((r) => r.note_id), ['older', 'newer']);
});

test('the recency boost fades with age and needs a date', () => {
  const r = dir('x', 0.8, 'outbound');
  assert.strictEqual(recencyBoost(r, '2026-06-01', NOW), 0.03);
  assert.strictEqual(recencyBoost(r, '2026-04-01', NOW), 0.015);
  assert.strictEqual(recencyBoost(r, '2025-01-01', NOW), 0);
  assert.strictEqual(recencyBoost(r, undefined, NOW), 0);
  assert.strictEqual(recencyBoost(dir('x', 0.8, 'inbound'), '2026-06-01', NOW), 0);
});

test('direction is read from the agent, defaulting to inbound', () => {
  assert.strictEqual(parseAgentResponse(row({ direction: 'outbound' }), allowed)[0].direction, 'outbound');
  assert.strictEqual(parseAgentResponse(row(), allowed)[0].direction, 'inbound');
  assert.strictEqual(parseAgentResponse(row({ direction: 'sideways' }), allowed)[0].direction, 'inbound');
});

test('the insight prompt tells the model which way each note points', () => {
  const prompt = buildInsightPrompt({
    draft: 'd', context: { domain: null, goal: 'g' }, recentNotes: [],
    matches: [{ note: note('a'), result: { ...hit('a', 0.9), direction: 'outbound' } }],
  });
  assert.ok(prompt.includes('Direction: outbound'));
  assert.ok(prompt.includes('"learning"'));
});

// ------------------------------------------------------ relation bars, variety

test('the prompt states the same minimum levels the server enforces', () => {
  const prompt = buildPrompt('a draft', [{ id: 'n1', raw_text: 'a note', summary: null, created_at: '2026-01-01' }]);
  assert.ok(prompt.includes('"level": <integer 1-5>'), 'agents answer with a level, not a score');
  assert.ok(prompt.includes('level 4 for solves, helps, supports, contradicts, question, and parallel; level 3 for extends'));
  assert.deepStrictEqual(RELATION_MIN_LEVEL, { solves: 4, helps: 4, supports: 4, contradicts: 4, question: 4, parallel: 4, extends: 3 });
});

test('each relation is held to its own minimum level', () => {
  const at = (relation, level) => parseAgentResponse(row({ relation_type: relation, level }), allowed).length;
  for (const relation of ['solves', 'helps', 'supports', 'contradicts', 'question', 'parallel']) {
    assert.strictEqual(at(relation, 3), 0, `${relation} needs level 4`);
    assert.strictEqual(at(relation, 4), 1);
  }
  assert.strictEqual(at('extends', 3), 1, 'extends needs only level 3');
  assert.strictEqual(at('extends', 2), 0);
});

test('helps and solves are recognised relations', () => {
  assert.strictEqual(parseAgentResponse(row({ relation_type: 'solves' }), allowed)[0].relation_type, 'solves');
  assert.strictEqual(parseAgentResponse(row({ relation_type: 'helps' }), allowed)[0].relation_type, 'helps');
});

test('variety lets a near-tie of another relation past a run of the same one', () => {
  const ranked = [hit('s1', 0.9), hit('s2', 0.89), hit('s3', 0.88), hit('c1', 0.86, 'contradicts')];
  assert.deepStrictEqual(diversifyByRelation(ranked).map((r) => r.note_id), ['s1', 'c1', 's2', 's3']);
});

test('variety never lets a much weaker match jump a strong one', () => {
  const ranked = [hit('s1', 0.95), hit('s2', 0.94), hit('e1', 0.61, 'extends')];
  assert.deepStrictEqual(diversifyByRelation(ranked).map((r) => r.note_id), ['s1', 's2', 'e1']);
});

test('variety stops at the limit', () => {
  assert.strictEqual(diversifyByRelation([hit('a', 0.9), hit('b', 0.8), hit('c', 0.7)], 2).length, 2);
});

// ------------------------------------------------------------- sections

const IDEAS_DRAFT = 'Tester said she would pay $20/month if it synced with Notion.\n\nShe got lost on the empty home screen. Nobody knew what to do first.\n\nSeparately, I keep pushing the investor update back a week.';
const ideasReply = (...ideas) => JSON.stringify({ ideas: ideas.map(([starts_with, label]) => ({ starts_with, label })) });

test('paragraphs split at blank lines, trimmed, with offsets into the draft', () => {
  const draft = '  First idea here.\n\n\nSecond one\nstill second.\n';
  const sections = splitIntoParagraphs(draft);
  assert.deepStrictEqual(sections.map((s) => s.text), ['First idea here.', 'Second one\nstill second.']);
  assert.deepStrictEqual(sections.map((s) => s.id), ['1', '2']);
  sections.forEach((s) => assert.strictEqual(draft.slice(s.start, s.end), s.text));
});

test('ideas run from where each starts to where the next starts, and cover the whole draft', () => {
  const sections = parseSectionResponse(ideasReply(['Tester said she would pay', 'Pricing'], ['Separately, I keep pushing the investor update', 'Investor update']), IDEAS_DRAFT);
  assert.strictEqual(sections.length, 2);
  assert.ok(sections[0].text.startsWith('Tester said'));
  assert.ok(sections[0].text.endsWith('Nobody knew what to do first.'), 'the paragraph with no idea of its own stays with the one before it');
  assert.strictEqual(sections[1].text, 'Separately, I keep pushing the investor update back a week.');
  assert.deepStrictEqual(sections.map((s) => s.label), ['Pricing', 'Investor update']);
});

test('an idea can start inside a paragraph', () => {
  const sections = parseSectionResponse(ideasReply(['Tester said she would pay', 'Pricing'], ['She got lost on the empty home screen', 'Onboarding'], ['Nobody knew what to do first', 'First step']), IDEAS_DRAFT);
  assert.deepStrictEqual(sections.map((s) => s.text.slice(0, 12)), ['Tester said ', 'She got lost', 'Nobody knew ']);
});

test('the first idea also takes any text before its opening words', () => {
  const sections = parseSectionResponse(ideasReply(['She got lost on the empty home screen', 'Onboarding']), IDEAS_DRAFT);
  assert.strictEqual(sections.length, 1);
  assert.strictEqual(sections[0].text, IDEAS_DRAFT);
});

test('opening words that are not in the draft, or are out of order, fold into the idea before', () => {
  const sections = parseSectionResponse(ideasReply(
    ['Separately, I keep pushing the investor update', 'Investor'],
    ['Tester said she would pay', 'Pricing'],
    ['words that never appear anywhere at all', 'Made up'],
  ), IDEAS_DRAFT);
  assert.strictEqual(sections.length, 1);
  assert.strictEqual(sections[0].text, IDEAS_DRAFT);
});

test('an unusable idea split is reported as null', () => {
  assert.strictEqual(parseSectionResponse('not json', IDEAS_DRAFT), null);
  assert.strictEqual(parseSectionResponse('{"ideas": []}', IDEAS_DRAFT), null);
  assert.strictEqual(parseSectionResponse(ideasReply(['nothing like the note at all', 'x']), IDEAS_DRAFT), null);
});

test('a short single paragraph is one idea without a model call', async () => {
  let calls = 0;
  const sections = await findDraftSections({ draft: 'One short thought about pricing.', generate: async () => { calls++; return ''; } });
  assert.strictEqual(calls, 0);
  assert.deepStrictEqual(sections.map((s) => s.text), ['One short thought about pricing.']);
});

test('a failed or unusable idea split falls back to paragraphs, never losing text', async () => {
  const failed = await findDraftSections({ draft: IDEAS_DRAFT, generate: async () => { throw new Error('down'); } });
  assert.strictEqual(failed.length, 3);
  const garbled = await findDraftSections({ draft: IDEAS_DRAFT, generate: async () => 'nope' });
  assert.strictEqual(garbled.length, 3);
});

test('agents see the whole draft with each idea numbered, and only when there are several', () => {
  const prompt = buildPrompt(IDEAS_DRAFT, [note('a')], null, splitIntoParagraphs(IDEAS_DRAFT));
  assert.ok(prompt.includes('<idea id="1">\nTester said'));
  assert.ok(prompt.includes('<idea id="3">\nSeparately'));
  assert.ok(!buildPrompt(IDEAS_DRAFT, [note('a')], null, wholeDraftSection(IDEAS_DRAFT)).includes('<idea id='));
});

test('ideas do not disturb the shared prompt prefix that caching relies on', () => {
  const prefix = (text) => text.slice(0, text.indexOf('<draft>'));
  assert.strictEqual(prefix(buildPrompt(IDEAS_DRAFT, [note('a')], null, splitIntoParagraphs(IDEAS_DRAFT))), prefix(buildPrompt('d', [note('a')])));
});

test('each match is tagged with its idea, and an unknown idea means the whole draft', () => {
  const ids3 = ['1', '2', '3'];
  assert.strictEqual(parseAgentResponse(row({ idea: 2 }), allowed, ids3)[0].section_id, '2');
  assert.strictEqual(parseAgentResponse(row({ idea: '3' }), allowed, ids3)[0].section_id, '3');
  assert.strictEqual(parseAgentResponse(row({ idea: 'whole' }), allowed, ids3)[0].section_id, 'whole');
  assert.strictEqual(parseAgentResponse(row({ idea: 9 }), allowed, ids3)[0].section_id, 'whole');
  assert.strictEqual(parseAgentResponse(row({ idea: 'whole' }), allowed, ['1'])[0].section_id, '1', 'with one section, every match is about it');
});

const inSection = (id, score, section, relation = 'extends') => ({ ...res(id, score), relation_type: relation, section_id: section });

test('each idea keeps its own best three, so the main idea cannot crowd out the rest', () => {
  const big = Array.from({ length: 6 }, (_, i) => inSection(`big-${i}`, 0.95 - i / 100, '1'));
  const small = [inSection('small-0', 0.66, '2'), inSection('small-1', 0.65, '2')];
  const { results } = mergeAgentResults([{ chunkSize: 8, results: [...big, ...small] }], new Map(), 3);
  assert.deepStrictEqual(results.map((r) => r.note_id), ['big-0', 'big-1', 'big-2', 'small-0', 'small-1']);
});

test('there is no cap for the note as a whole', () => {
  const many = Array.from({ length: 7 }, (_, s) => [0, 1, 2].map((i) => inSection(`s${s}-${i}`, 0.9 - i / 100, String(s + 1)))).flat();
  assert.strictEqual(mergeAgentResults([{ chunkSize: 21, results: many }], new Map(), 3).results.length, 21);
});

const TWO_IDEAS = 'Tester said she would pay $20/month for this.\n\nI keep pushing the investor update back a week.';
const TWO_SECTIONS = splitIntoParagraphs(TWO_IDEAS);

test('an insight belongs to the idea its passage is in', () => {
  const raw = JSON.stringify({ intent: 'capturing', insights: [
    card({ anchor: 'pushing the investor update back', text: 'Like when {1}.', quotes: [quote('Sam got lost on the empty home screen', 'n2')] }),
    card(),
  ] });
  const { insights } = parseInsightResponse(raw, { draft: TWO_IDEAS, allowedNoteIds: insightIds, askForGoal: false, sections: TWO_SECTIONS, noteTextById: PAST });
  assert.deepStrictEqual(insights.map((i) => i.section_id), ['2', '1']);
});

test('an insight without a passage goes where its notes point', () => {
  const raw = JSON.stringify({ intent: 'capturing', insights: [card({ anchor: 'not in the draft at all', note_ids: ['n2'] })] });
  const out = parseInsightResponse(raw, {
    draft: TWO_IDEAS, allowedNoteIds: insightIds, askForGoal: false, sections: TWO_SECTIONS, sectionOfNote: new Map([['n2', '2']]), noteTextById: PAST,
  });
  assert.strictEqual(out.insights[0].section_id, '2');
});

test('a draft with several ideas may get one insight per idea, plus one for the whole', () => {
  assert.strictEqual(maxInsightsFor(splitIntoParagraphs(IDEAS_DRAFT)), 4);
  assert.strictEqual(maxInsightsFor(wholeDraftSection(IDEAS_DRAFT)), 3);
  const prompt = buildInsightPrompt({
    draft: IDEAS_DRAFT, context: { domain: null, goal: 'g' }, recentNotes: [],
    matches: [{ note: note('a'), result: { ...hit('a', 0.9), section_id: '2' } }], sections: splitIntoParagraphs(IDEAS_DRAFT),
  });
  assert.ok(prompt.includes('at most one insight per idea'));
  assert.ok(prompt.includes('Idea: 2'));
});

test('the search splits the draft once and reads every note once, whatever the number of ideas', async () => {
  let agentCalls = 0;
  let splitCalls = 0;
  const outcome = await searchRelevance({
    ...streamOptions(),
    draft: IDEAS_DRAFT,
    generate: (prompt) => { agentCalls++; return matchEveryNote(prompt); },
    findSections: async (draft) => { splitCalls++; return splitIntoParagraphs(draft); },
  });
  assert.strictEqual(splitCalls, 1);
  assert.strictEqual(agentCalls, 3, 'one call per agent, not one per idea');
  assert.strictEqual(outcome.sections.length, 3);
  assert.strictEqual(outcome.notesSearched, 6);
});

test('the insight step is given the sections the search used', async () => {
  let seen = null;
  await searchRelevance({
    ...streamOptions(),
    draft: IDEAS_DRAFT,
    findSections: async (draft) => splitIntoParagraphs(draft),
    findInsight: async (_results, sections) => { seen = sections; return { insights: [], goal_suggestions: [], intent: null, failed: false }; },
  });
  assert.strictEqual(seen.length, 3);
});

test('a throwing idea split still searches, by paragraph', async () => {
  const outcome = await searchRelevance({ ...streamOptions(), draft: IDEAS_DRAFT, findSections: async () => { throw new Error('down'); } });
  assert.strictEqual(outcome.sections.length, 3);
  assert.ok(outcome.results.length > 0);
});

test('a search cancelled during the idea split never starts its agents', async () => {
  const cancel = new AbortController();
  let agentCalls = 0;
  await assert.rejects(searchRelevance({
    ...streamOptions(),
    signal: cancel.signal,
    findSections: async (draft) => { cancel.abort(); return splitIntoParagraphs(draft); },
    generate: async (prompt) => { agentCalls++; return matchEveryNote(prompt); },
  }), { name: 'SearchCancelledError' });
  assert.strictEqual(agentCalls, 0);
});

test('a search cancelled while its agents run makes no insight call and no retries', async () => {
  const cancel = new AbortController();
  let agentCalls = 0;
  let insightCalls = 0;
  await assert.rejects(searchRelevance({
    ...streamOptions(),
    signal: cancel.signal,
    isRetryable: () => true,
    generate: async () => { agentCalls++; cancel.abort(); throw new Error('dropped'); },
    findInsight: async () => { insightCalls++; return { insights: [], goal_suggestions: [], intent: null, failed: false }; },
  }), { name: 'SearchCancelledError' });
  assert.strictEqual(agentCalls, 1, 'no retry, and no agent starts once the search is cancelled');
  assert.strictEqual(insightCalls, 0);
});

test('the model calls are given the search\'s signal, so a running call can be dropped', async () => {
  const cancel = new AbortController();
  const seen = [];
  await searchRelevance({ ...streamOptions(), signal: cancel.signal, generate: (prompt, signal) => { seen.push(signal); return matchEveryNote(prompt); } });
  assert.ok(seen.length > 0 && seen.every((signal) => signal === cancel.signal));
});

test('cancelling the stream stops the search before its insight call, quietly', async () => {
  let insightCalls = 0;
  let cancelledAt = null;
  let errors = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const stream = streamRelevanceSearch(streamOptions({
    generate: async (prompt) => { await gate; return matchEveryNote(prompt); },
    findInsight: async () => { insightCalls++; return { insights: [], goal_suggestions: [], intent: null, failed: false }; },
    onCancelled: (stage) => { cancelledAt = stage; },
    onError: () => { errors++; },
  }));
  const reader = stream.getReader();
  await reader.read(); // the "start" event
  await reader.cancel();
  release();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.strictEqual(insightCalls, 0);
  assert.ok(cancelledAt, 'the route is told the search stopped early');
  assert.strictEqual(errors, 0, 'a cancelled search is not reported as a failure');
});

test('a signal that has already fired cancels the search before anything runs', async () => {
  const cancel = new AbortController();
  cancel.abort();
  let calls = 0;
  await assert.rejects(searchRelevance({ ...streamOptions(), signal: cancel.signal, generate: async () => { calls++; return '[]'; } }), { name: 'SearchCancelledError' });
  assert.strictEqual(calls, 0);
});

test('the done event carries the sections', async () => {
  const events = await readEvents(streamRelevanceSearch(streamOptions({ draft: IDEAS_DRAFT, findSections: async (draft) => splitIntoParagraphs(draft) })));
  const done = events.at(-1);
  assert.strictEqual(done.type, 'done');
  assert.deepStrictEqual(done.sections.map((s) => s.id), ['1', '2', '3']);
});

// ------------------------------------------------------------- funnel

test('a match under its bar is reported for measuring, never kept', () => {
  const below = [];
  const out = parseAgentResponse(row({ relation_type: 'parallel', level: 3 }), allowed, [], below);
  assert.strictEqual(out.length, 0);
  assert.deepStrictEqual(below, [{ note_id: 'keep-1', relation_type: 'parallel', level: 3 }]);
});

test('merging reports what the per-idea cap cut', () => {
  const { results, cutByCap } = mergeAgentResults(
    [{ chunkSize: 4, results: [res('a', 0.9), res('b', 0.8), res('c', 0.75), res('d', 0.62)] }],
    new Map(),
    3
  );
  assert.strictEqual(results.length, 3);
  assert.deepStrictEqual(cutByCap.map((r) => r.note_id), ['d']);
});

test('the funnel counts each step, scores but no text', () => {
  const funnel = searchFunnel(
    [
      { chunkSize: 5, results: [res('a', 1), res('b', 0.6)], belowBar: [{ note_id: 'x', relation_type: 'parallel', level: 3 }] },
      { chunkSize: 5, results: null },
    ],
    [res('a', 1), res('b', 0.6)],
    [res('c', 0.6)],
    { insights: [{}], goal_suggestions: [], intent: null, failed: false }
  );
  assert.deepStrictEqual(funnel, {
    returned: 3, below_bar: { parallel: [3] }, passed_bar: 2, cut_by_cap: [3], kept: 2, cards: 1,
  });
});

test('a finished search reports its funnel', async () => {
  let funnel = null;
  await searchRelevance({ ...streamOptions(), onFunnel: (value) => { funnel = value; } });
  assert.strictEqual(funnel.returned, 6);
  assert.strictEqual(funnel.kept, 6);
  assert.strictEqual(funnel.cards, null, 'no insight step was given');
});

test("someone else's note is named in both prompts, and cards are told not to call it theirs", () => {
  const shared = { ...note('alice-note'), shared_by: 'Alice' };
  const agents = buildPrompt('a draft about pricing', [note('mine'), shared]);
  assert.ok(agents.includes('ID: alice-note\nShared by: Alice'));
  assert.ok(!agents.includes('ID: mine\nShared by'));
  assert.ok(agents.includes('name that person'));
  const insight = buildInsightPrompt({ draft: 'd', context: { domain: null, goal: 'g' }, recentNotes: [], matches: [{ note: shared, result: hit('alice-note', 0.9) }, { note: note('mine'), result: hit('mine', 0.8) }] });
  assert.ok(insight.includes('Written by: Alice (someone else, who shared this note with them)'));
  assert.ok(insight.includes("SOMEONE ELSE'S NOTES"));
  assert.ok(insight.includes('(Alice)'));
});

test('prompts without shared notes are unchanged by the shared-note rules', () => {
  assert.ok(!buildPrompt('a draft', [note('mine')]).includes('Shared by'));
  const insight = buildInsightPrompt({ draft: 'd', context: { domain: null, goal: 'g' }, recentNotes: [], matches: [{ note: note('mine'), result: hit('mine', 0.9) }] });
  assert.ok(!insight.includes("SOMEONE ELSE'S NOTES"));
  assert.ok(!insight.includes('Written by:'));
});

// ------------------------------------------------------------ card rules

const match = (over = {}) => ({
  note_id: 'n', level: 5, relevance_score: 1, relation_type: 'solves', direction: 'inbound',
  gist: '', explanation: 'x', matched_text: '', section_id: '1', ...over,
});
const sec = (id, kind, text = `idea ${id}`) => ({ id, label: '', start: 0, end: 0, text, ...(kind ? { kind } : {}) });
const rules = (over) => applyCardRules({
  draft: 'the draft', results: [], sections: [sec('1')], notes: [], history: EMPTY_CARD_HISTORY, draftNoteId: 'draft', ...over,
});
const fullNote = (id, rawText) => ({ id, raw_text: rawText, summary: null, created_at: '2026-09-01' });

test("the idea split reads each idea's kind, and ignores one it does not know", () => {
  const draft = 'Our trial users never convert after the first week.\n\nFrom the book: ask what they did, not what they would do.';
  const sections = parseSectionResponse(JSON.stringify({ ideas: [
    { starts_with: 'Our trial users never convert', label: 'Trial churn', kind: 'situation' },
    { starts_with: 'From the book: ask what they did', label: 'Interview rule', kind: 'answer' },
  ] }), draft);
  assert.strictEqual(sections[0].kind, 'situation');
  assert.strictEqual(sections[1].kind, undefined);
});

test('a solution idea is marked as one for the agents', () => {
  const draft = 'First idea about pricing that runs on.\n\nSecond idea, a lesson from a book.';
  const sections = parseSectionResponse(JSON.stringify({ ideas: [
    { starts_with: 'First idea about pricing that runs on', label: 'Pricing', kind: 'situation' },
    { starts_with: 'Second idea, a lesson from a book', label: 'Lesson', kind: 'solution' },
  ] }), draft);
  const prompt = buildPrompt(draft, [note('a')], null, sections);
  assert.ok(prompt.includes('kind="solution"'));
  assert.ok(prompt.includes('kind="situation"'));
});

test('an unlabelled idea is a solution when its solves and helps matches mostly point outbound', () => {
  const [one] = inferIdeaKinds([sec('1')], [
    match({ note_id: 'a', direction: 'outbound' }), match({ note_id: 'b', direction: 'outbound', relation_type: 'helps' }), match({ note_id: 'c' }),
  ]);
  assert.strictEqual(one.kind, 'solution');
  const [two] = inferIdeaKinds([sec('1')], [match({ note_id: 'a', direction: 'outbound' }), match({ note_id: 'c' })]);
  assert.strictEqual(two.kind, undefined, 'a tie says nothing');
  const [three] = inferIdeaKinds([sec('1', 'situation')], [match({ direction: 'outbound' })]);
  assert.strictEqual(three.kind, 'situation', "the split's label wins");
});

test('rule 1: help offered to a solution idea is turned around, and other matches are left alone', () => {
  const out = rules({
    sections: [sec('1', 'solution'), sec('2', 'situation')],
    results: [
      match({ note_id: 'fix-for-solution' }),
      match({ note_id: 'help-for-solution', relation_type: 'helps' }),
      match({ note_id: 'evidence', relation_type: 'supports' }),
      match({ note_id: 'old-problem', direction: 'outbound' }),
      match({ note_id: 'fix-for-situation', section_id: '2' }),
    ],
  });
  // Turned around rather than dropped, so a lesson keeps its best card (Dec 15).
  assert.deepStrictEqual(out.results.map((r) => [r.note_id, r.direction, Boolean(r.direction_flipped)]), [
    ['fix-for-solution', 'outbound', true],
    ['help-for-solution', 'outbound', true],
    ['evidence', 'inbound', false],
    ['old-problem', 'outbound', false],
    ['fix-for-situation', 'inbound', false],
  ]);
  assert.strictEqual(out.flipped, 2);
});

test('rule 5: nothing is ever marked on a note someone shared; it can only inform the draft', () => {
  const out = rules({
    notes: [fullNote('mine', 'My old problem'), { ...fullNote('theirs', 'Their old problem'), shared_by: 'Alice' }],
    results: [
      match({ note_id: 'theirs', direction: 'outbound' }),
      match({ note_id: 'mine', direction: 'outbound' }),
      match({ note_id: 'theirs-advice', direction: 'inbound', relation_type: 'supports' }),
    ],
  });
  assert.deepStrictEqual(out.results.map((r) => r.note_id), ['mine', 'theirs-advice']);
  assert.strictEqual(out.dropped.onto_shared, 1);
});

test('rule 5: "you solved this before" is never about a shared note', () => {
  const history = {
    ...EMPTY_CARD_HISTORY,
    settled: [{ choice: 'solved', problem_note_id: 'theirs', problem_text: 'Their old problem', by_note_id: 'fix', answer_text: 'the fix' }],
  };
  const run = (problem) => rules({
    history,
    notes: [problem, fullNote('fix', 'the fix')],
    results: [match({ note_id: 'theirs', relation_type: 'supports', matched_text: 'Their old problem' })],
  });
  // The same match on a note of their own brings the solver; on a shared note it does not.
  assert.strictEqual(run(fullNote('theirs', 'Their old problem')).added_solvers, 1);
  const shared = run({ ...fullNote('theirs', 'Their old problem'), shared_by: 'Alice' });
  assert.deepStrictEqual(shared.results.map((r) => r.note_id), ['theirs']);
  assert.strictEqual(shared.added_solvers, 0);
});

test('rule 1: a match on the whole draft is turned around only when every idea is a solution', () => {
  const whole = match({ note_id: 'w', section_id: 'whole' });
  const directions = (second) => rules({ sections: [sec('1', 'solution'), sec('2', second)], results: [whole] }).results.map((r) => r.direction);
  assert.deepStrictEqual(directions('situation'), ['inbound']);
  assert.deepStrictEqual(directions('solution'), ['outbound']);
});

test('rule 1: a card offering help to a solution idea is dropped even if the model writes one', () => {
  const draft = 'From the book: ask what they did in the past, not what they would do.';
  const out = parseInsightResponse(JSON.stringify({ insights: [{
    kind: 'helps', anchor: 'ask what they did in the past', text: 'You once {1}.',
    quotes: [{ note_id: 'a', text: 'tried asking about last week' }], idea: 'ask about last week', note_ids: ['a'],
  }] }), {
    draft, allowedNoteIds: new Set(['a']), askForGoal: false,
    sections: [{ id: '1', label: '', start: 0, end: draft.length, text: draft, kind: 'solution' }],
    noteTextById: new Map([['a', 'I tried asking about last week and it worked.']]),
    directionOfNote: new Map([['a', 'inbound']]),
  });
  assert.strictEqual(out.insights.length, 0);
});

const solvedOutbound = {
  note_id: 'solver', target_note_id: 'problem', choice: 'solved', kind: 'solution',
  insight: {
    direction: 'outbound', note_ids: ['problem'], anchor: 'ask what they did',
    problem: { note_id: 'problem', text: 'everyone says they would use it' }, answer: { note_id: '', text: 'ask what they did' },
  },
};

test('card history reads Solved both ways, Helped, and Rejected', () => {
  const history = readCardHistory([
    solvedOutbound,
    { note_id: 'stuck', choice: 'solved', kind: 'solution', insight: { direction: 'inbound', note_ids: ['fix'], anchor: 'how do I price', answer: { note_id: 'fix', text: 'charge $20' } } },
    { note_id: 'stuck', choice: 'helped', kind: 'helps', insight: { direction: 'inbound', note_ids: ['tip'], anchor: 'how do I price', action: 'ask them' } },
    { note_id: 'draft', choice: 'rejected', kind: 'helps', insight: { note_ids: ['meh'], anchor: 'trial users' } },
    { note_id: 'x', choice: 'merged', kind: 'extension', insight: { note_ids: ['y'] } },
    'garbage',
  ]);
  assert.deepStrictEqual(history.settled.map((s) => [s.problem_note_id, s.by_note_id, s.choice]), [
    ['problem', 'solver', 'solved'], ['stuck', 'fix', 'solved'], ['stuck', 'tip', 'helped'],
  ]);
  assert.strictEqual(history.settled[0].problem_text, 'everyone says they would use it');
  assert.strictEqual(history.settled[1].answer_text, 'charge $20');
  assert.deepStrictEqual(history.turned_down, [{ shown_on_note_id: 'draft', note_ids: ['meh'], passage: 'trial users' }]);
});

test('rule 2: an earlier problem already solved by another note is not offered to a new solution', () => {
  const problemNote = fullNote('problem', 'Interviews\nTester interviews go nowhere: everyone says they would use it, then nobody does.');
  const out = rules({
    notes: [problemNote],
    history: readCardHistory([solvedOutbound]),
    results: [match({ note_id: 'problem', direction: 'outbound', matched_text: 'everyone says they would use it' })],
  });
  assert.strictEqual(out.results.length, 0);
  assert.strictEqual(out.dropped.already_settled, 1);
});

test('rule 2: only the settled part is closed; another problem in the same note stays open', () => {
  const problemNote = fullNote('problem', 'Two problems\nEveryone says they would use it, then nobody does.\n\nSeparately, our onboarding email bounces for Outlook users.');
  const out = rules({
    notes: [problemNote],
    history: readCardHistory([solvedOutbound]),
    results: [match({ note_id: 'problem', direction: 'outbound', matched_text: 'our onboarding email bounces for Outlook users' })],
  });
  assert.strictEqual(out.results.length, 1);
});

test('rule 2: the note that solved it can still see that problem, and a solution can serve many problems', () => {
  const problemNote = fullNote('problem', 'Interviews\nEveryone says they would use it, then nobody does.');
  const history = readCardHistory([solvedOutbound]);
  const own = rules({ notes: [problemNote], history, draftNoteId: 'solver',
    results: [match({ note_id: 'problem', direction: 'outbound', matched_text: 'Everyone says they would use it' })] });
  assert.strictEqual(own.results.length, 1, 'searching from the solving note itself');
  const other = rules({ notes: [problemNote, fullNote('other-problem', 'Users churn after a week.')], history,
    results: [match({ note_id: 'other-problem', direction: 'outbound' })] });
  assert.strictEqual(other.results.length, 1, 'the solver note is not used up');
});

test('rule 3: a note rejected on this note is not offered again for the same idea', () => {
  const draft = 'Our trial users never convert.\n\nPricing feels too high.';
  const sections = [
    { id: '1', label: '', start: 0, end: 30, text: 'Our trial users never convert.' },
    { id: '2', label: '', start: 32, end: draft.length, text: 'Pricing feels too high.' },
  ];
  const history = readCardHistory([{ note_id: 'draft', choice: 'rejected', kind: 'helps', insight: { note_ids: ['discount'], anchor: 'trial users never convert' } }]);
  const out = rules({ draft, sections, history, results: [
    match({ note_id: 'discount', relation_type: 'helps' }),
    match({ note_id: 'discount-2', relation_type: 'helps' }),
  ] });
  assert.deepStrictEqual(out.results.map((r) => r.note_id), ['discount-2']);
  const elsewhere = rules({ draft, sections, history, results: [match({ note_id: 'discount', relation_type: 'helps', section_id: '2' })] });
  assert.strictEqual(elsewhere.results.length, 1, 'the other idea may still get it');
  const otherNote = rules({ draft, sections, history, draftNoteId: 'another', results: [match({ note_id: 'discount', relation_type: 'helps' })] });
  assert.strictEqual(otherNote.results.length, 1, 'rejections on other notes go to the insight prompt instead');
});

test('rejections on other notes are passed to the insight prompt for the note they offered', () => {
  const prompt = buildInsightPrompt({
    draft: 'Still losing trial users at the end of week one.',
    context: { domain: null, goal: null }, recentNotes: [],
    matches: [{ note: fullNote('discount', 'Discounts\nOffer a discount at day 7.'), result: match({ note_id: 'discount', relation_type: 'helps' }) }],
    turnedDown: [{ shown_on_note_id: 'monday', note_ids: ['discount'], passage: 'Our trial users never convert' }],
  });
  assert.ok(prompt.includes('Turned down before: as a suggestion for "Our trial users never convert"'));
});

test('rule 4: a matched problem that was solved brings the note that solved it, right after it', () => {
  const problemNote = fullNote('problem', 'Interviews\nEveryone says they would use it, then nobody does.');
  const solver = fullNote('solver', 'Mom Test\nAsk what they did, not what they would do.');
  const out = rules({
    notes: [problemNote, solver, fullNote('other', 'unrelated')],
    history: readCardHistory([solvedOutbound]),
    results: [
      match({ note_id: 'problem', relation_type: 'supports', level: 4, relevance_score: 0.8, matched_text: 'Everyone says they would use it' }),
      match({ note_id: 'other', relation_type: 'extends', level: 4 }),
    ],
  });
  assert.deepStrictEqual(out.results.map((r) => r.note_id), ['problem', 'solver', 'other']);
  const added = out.results[1];
  assert.strictEqual(added.relation_type, 'solves');
  assert.strictEqual(added.direction, 'inbound');
  assert.strictEqual(added.solved_problem_note_id, 'problem');
  assert.strictEqual(added.matched_text, 'ask what they did');
  assert.strictEqual(added.level, 4);
  assert.ok(added.explanation.includes('"Interviews"'));
  assert.strictEqual(out.added_solvers, 1);
});

test('rule 4: no solver for a parallel, for a solution idea, or when the solver is gone', () => {
  const problemNote = fullNote('problem', 'Interviews\nEveryone says they would use it, then nobody does.');
  const solver = fullNote('solver', 'Ask what they did.');
  const history = readCardHistory([solvedOutbound]);
  const problemMatch = match({ note_id: 'problem', relation_type: 'supports' });
  assert.strictEqual(rules({ notes: [problemNote, solver], history, results: [{ ...problemMatch, relation_type: 'parallel' }] }).results.length, 1);
  assert.strictEqual(rules({ notes: [problemNote, solver], history, sections: [sec('1', 'solution')], results: [problemMatch] }).results.length, 1);
  assert.strictEqual(rules({ notes: [problemNote], history, results: [problemMatch] }).results.length, 1);
});

test('rule 4: a solver already among the matches is marked, not added twice', () => {
  const problemNote = fullNote('problem', 'Interviews\nEveryone says they would use it, then nobody does.');
  const solver = fullNote('solver', 'Ask what they did.');
  const out = rules({
    notes: [problemNote, solver],
    history: readCardHistory([solvedOutbound]),
    results: [match({ note_id: 'problem', relation_type: 'supports' }), match({ note_id: 'solver', relation_type: 'helps' })],
  });
  assert.deepStrictEqual(out.results.map((r) => r.note_id), ['problem', 'solver']);
  assert.strictEqual(out.results[1].solved_problem_note_id, 'problem');
  assert.strictEqual(out.added_solvers, 0);
});

test('the insight prompt says which note solved a problem before, and which ideas are solutions', () => {
  const draft = 'People keep saying they would use it.';
  const prompt = buildInsightPrompt({
    draft, context: { domain: null, goal: null }, recentNotes: [],
    sections: [{ id: '1', label: '', start: 0, end: draft.length, text: draft, kind: 'solution' }],
    matches: [
      { note: fullNote('problem', 'Interviews\nEveryone says they would use it.'), result: match({ note_id: 'problem', relation_type: 'supports' }) },
      { note: fullNote('solver', 'Ask what they did.'), result: match({ note_id: 'solver', solved_problem_note_id: 'problem' }) },
    ],
  });
  assert.ok(prompt.includes('Solved before: they marked this note as what solved their problem in note problem (written 2026-09-01).'));
  assert.ok(prompt.includes('Already a solution: the whole note'));
});

test('a search applies the card rules before the insight call and reports them in the funnel', async () => {
  let funnel = null;
  let insightSaw = null;
  const draft = 'From the book: ask what they did, not what they would do.';
  await searchRelevance({
    draft,
    notes: [note('a'), note('b')],
    agentCount: 1, concurrency: 1, isRetryable: () => false,
    findSections: async () => [{ id: '1', label: '', start: 0, end: draft.length, text: draft, kind: 'solution' }],
    generate: async () => JSON.stringify({ results: [
      { note_id: 'a', level: 5, relation_type: 'solves', direction: 'inbound', explanation: 'x' },
      { note_id: 'b', level: 5, relation_type: 'solves', direction: 'outbound', explanation: 'y' },
    ] }),
    findInsight: async (results) => { insightSaw = results.map((r) => [r.note_id, r.direction]); return { insights: [], goal_suggestions: [], intent: null, failed: false }; },
    onFunnel: (value) => { funnel = value; },
  });
  assert.deepStrictEqual(insightSaw, [['a', 'outbound'], ['b', 'outbound']]);
  assert.deepStrictEqual(funnel.dropped_by_rules, { already_settled: 0, turned_down: 0, onto_shared: 0 });
  assert.strictEqual(funnel.flipped, 1);
  assert.strictEqual(funnel.added_solvers, 0);
});

const contradictionChoice = {
  note_id: 'morning',
  kind: 'contradiction',
  updated_at: '2026-11-24T18:00:00Z',
  insight: {
    anchor: 'I work better in the morning',
    note_ids: ['night'],
    quotes: [{ note_id: 'night', text: 'I work better at night' }],
  },
};

test('resolved contradiction history uses the selected side or the saved explanation', () => {
  const history = readCardHistory([
    { ...contradictionChoice, choice: 'today' },
    { ...contradictionChoice, choice: 'earlier' },
    { ...contradictionChoice, choice: 'both', text: 'Mornings for writing and nights for editing' },
    { ...contradictionChoice, choice: 'both' },
    { ...contradictionChoice, choice: 'rejected' },
  ]);
  assert.deepStrictEqual(history.resolved.map((item) => item.stance), [
    'I work better in the morning',
    'I work better at night',
    'Mornings for writing and nights for editing',
  ]);
  assert.strictEqual(history.resolved[0].decidedAt, contradictionChoice.updated_at);
});

test('an earlier contradiction choice uses the quoted side that the card offered', () => {
  const history = readCardHistory([{
    ...contradictionChoice,
    choice: 'earlier',
    insight: { ...contradictionChoice.insight, note_ids: ['another-supporting-note', 'night'] },
  }]);
  assert.strictEqual(history.resolved[0].stance, 'I work better at night');
});

test('a new draft opposing a saved decision gets a grounded, dated insight', async () => {
  const draft = 'I work better at night and plan to write then.';
  const notes = [note('morning'), note('night')];
  const history = readCardHistory([{ ...contradictionChoice, choice: 'today' }]);
  const out = await searchRelevance({
    draft, notes, history, agentCount: 1, concurrency: 1, isRetryable: () => false,
    generate: async (prompt) => {
      assert.match(prompt, /Saved contradiction decisions.*I work better in the morning/);
      return JSON.stringify({ results: [{ note_id: 'morning', level: 5, relation_type: 'contradicts', explanation: 'The new stance conflicts with the saved one.' }] });
    },
    findInsight: (results, sections) => findInsight({
      draft, notes, results, sections, history, context: { domain: null, goal: null }, excludeNoteId: null,
      generate: async (prompt) => {
        assert.match(prompt, /decision_conflicts/);
        assert.match(prompt, /WHY tells them why this decision came back/);
        return JSON.stringify({ decision_conflicts: [{ index: 0, anchor: 'I work better at night', why: '  Your new note plans for nights.\nYou had decided on mornings. ' }] });
      },
    }),
  });
  const [card] = out.insight.insights;
  assert.strictEqual(card.kind, 'pattern');
  assert.strictEqual(card.decision_reminder, true);
  assert.strictEqual(card.anchor, 'I work better at night');
  assert.strictEqual(card.action, 'You decided “I work better in the morning” on Nov 24, 2026.');
  assert.deepStrictEqual(card.note_ids, ['morning']);
  // The card explains itself: why it came back, and both sides, the turned-down one too.
  assert.deepStrictEqual(card.decision, {
    choice: 'today',
    why: 'Your new note plans for nights. You had decided on mornings.',
    sides: [
      { note_id: 'morning', text: 'I work better in the morning', chosen: true },
      { note_id: 'night', text: 'I work better at night', chosen: false },
    ],
  });
});

test('a past decision opens the note that holds the words it quotes, and survives a missing why', async () => {
  const history = readCardHistory([{ ...contradictionChoice, choice: 'earlier' }]);
  const out = await findInsight({
    draft: 'Mornings are when I do my best work.', notes: [note('morning'), note('night')], results: [hit('morning', 0.9), hit('night', 0.9)], history,
    context: { domain: null, goal: null }, excludeNoteId: null,
    generate: async () => JSON.stringify({ decision_conflicts: [{ index: 0, anchor: 'Mornings are when I do my best work' }] }),
  });
  const [card] = out.insights;
  assert.deepStrictEqual(card.note_ids, ['night']);
  assert.strictEqual(card.decision.why, '');
  assert.deepStrictEqual(card.decision.sides.map((side) => side.chosen), [false, true]);
});

test('both sides count as chosen when they said both are true', () => {
  const [decision] = readCardHistory([{ ...contradictionChoice, choice: 'both', text: 'Mornings for writing' }]).resolved;
  assert.strictEqual(decision.stance, 'Mornings for writing');
  assert.deepStrictEqual(decision.sides.map((side) => side.chosen), [true, true]);
});

test('a pattern needs two past notes, and its headline says what it means now', async () => {
  const draft = 'Another call where they asked about price.';
  const ask = async (cited) => {
    let prompt = '';
    const out = await findInsight({
      draft, notes: [{ ...note('a'), raw_text: 'Call one\n\nThey kept asking who else uses it before anything.' }, { ...note('b'), raw_text: 'Call two\n\nThey wanted to know who else uses it, again.' }],
      results: [hit('a', 0.9), hit('b', 0.9)], context: { domain: null, goal: null }, excludeNoteId: null,
      generate: async (value) => {
        prompt = value;
        return JSON.stringify({ intent: 'reflecting', insights: [{
          kind: 'pattern', anchor: 'they asked about price', text: 'You heard {1} before.', quotes: [{ note_id: 'a', text: 'who else uses it' }],
          pattern: 'People say price but ask who else uses it. Bring a customer name this time.', note_ids: cited,
        }] });
      },
    });
    return { out, prompt };
  };
  const two = await ask(['a', 'b']);
  assert.strictEqual(two.out.insights[0].action, 'People say price but ask who else uses it. Bring a customer name this time.');
  assert.match(two.prompt, /at least two past notes/);
  assert.match(two.prompt, /what that means for the note being written/);
  const one = await ask(['a']);
  assert.deepStrictEqual(one.out.insights, []);
  assert.deepStrictEqual(one.out.checks.dropped, { pattern_from_one_note: 1 });
});

test('a pattern that quotes only in its evidence is kept, but never on a misquote', async () => {
  // The shape of a real reply (Dec 23): the sentence repeats the headline.
  const headline = 'Price led both calls. Listen for the question underneath it.';
  const ask = (secondQuote) => findInsight({
    draft: 'Priya kept coming back to the price.',
    notes: [{ ...note('a'), raw_text: 'Call one\n\nShe spent most of the call on price, then asked who else uses it.' }, { ...note('b'), raw_text: 'Call two\n\nPrice came up first. Then he asked if he could trust us with data.' }],
    results: [hit('a', 0.9), hit('b', 0.9)], context: { domain: null, goal: null }, excludeNoteId: null,
    generate: async () => JSON.stringify({ intent: 'capturing', insights: [{
      kind: 'pattern', anchor: 'kept coming back to the price', text: headline, pattern: headline, note_ids: ['a', 'b'],
      quotes: [{ note_id: 'a', text: 'asked who else uses it' }, { note_id: 'b', text: secondQuote }],
      evidence: [{ note_id: 'a', heading: 'Call one', text: 'She {1}.' }, { note_id: 'b', heading: 'Call two', text: 'You wrote {2}.' }],
    }] }),
  });
  const [card] = (await ask('Price came up first')).insights;
  assert.strictEqual(card.action, headline);
  assert.strictEqual(card.text, 'She {1}. You wrote {2}.');
  assert.deepStrictEqual(card.quotes.map((quote) => quote.note_id), ['a', 'b']);
  assert.strictEqual(card.evidence.length, 2);
  const misquoted = await ask('He never mentioned price');
  assert.deepStrictEqual(misquoted.insights, []);
  assert.deepStrictEqual(misquoted.checks.dropped, { quote_not_in_note: 1 });
});

test('decision reminders reject unknown decisions, invented passages, and verbatim agreement', async () => {
  const draft = 'I work better in the morning.';
  const history = readCardHistory([{ ...contradictionChoice, choice: 'today' }]);
  for (const conflict of [
    { index: 0, anchor: 'I never work in the morning' },
    { index: 8, anchor: 'I work better in the morning' },
    { index: 0, anchor: 'I work better in the morning' },
  ]) {
    const out = await findInsight({
      draft, notes: [note('morning')], results: [hit('morning', 0.9)], history,
      context: { domain: null, goal: null }, excludeNoteId: null,
      generate: async () => JSON.stringify({ decision_conflicts: [conflict] }),
    });
    assert.deepStrictEqual(out.insights, []);
  }
});

test('the note why is a short, optional inference scoped to the draft and its context', () => {
  assert.match(noteWhyPrompt('The intro is too dense.', 'Write a book', { domain: 'Writing', goal: 'Finish the draft' }), /"life_goal":"Write a book"/);
  assert.strictEqual(readNoteWhy('```json\n{"why":"  Find a clearer introduction.  "}\n```'), 'Find a clearer introduction.');
  assert.strictEqual(readNoteWhy('{"why":null}'), undefined);
  assert.strictEqual(readNoteWhy('not JSON'), undefined);
  assert.strictEqual(readNoteWhy(JSON.stringify({ why: 'x'.repeat(301) })), undefined);
});

test('both arms search the same notes and ideas, and only A gets the inferred why', async () => {
  const draft = 'The book introduction is too dense. I need a clearer opening.';
  const notes = [note('common'), note('example'), note('structure')];
  const sections = wholeDraftSection(draft);
  const why = 'The writer is looking for a concrete way to simplify the opening.';
  const lifeGoal = 'Write a book';
  for (const variant of ['A', 'B']) {
    const prompts = [];
    const { outcome, comparison } = await runNoteWhyExperiment({
      lifeGoal, why, variant,
      run: (purpose) => searchRelevance({
        draft, notes, goal: 'Finish the draft', purpose, findSections: async () => sections,
        agentCount: 1, concurrency: 1, isRetryable: () => false,
        generate: async (prompt) => {
          prompts.push(prompt);
          const ids = ['common', prompt.includes('"inferred_note_why"') ? 'example' : 'structure'];
          return JSON.stringify({ results: ids.map((note_id) => ({ note_id, level: 4, relation_type: 'helps', explanation: 'This offers a way to improve the opening.' })) });
        },
      }),
    });
    assert.strictEqual(prompts.length, 2);
    for (const prompt of prompts) {
      for (const n of notes) assert.ok(prompt.includes(`ID: ${n.id}`));
      assert.ok(prompt.includes(draft));
      assert.ok(prompt.includes(lifeGoal));
      assert.ok(prompt.includes('Finish the draft'));
    }
    assert.strictEqual(prompts[variant === 'A' ? 0 : 1].includes(why), true);
    assert.strictEqual(prompts[variant === 'B' ? 0 : 1].includes(why), false);
    assert.deepStrictEqual(comparison, { variant, aMatches: 2, bMatches: 2, overlap: 1 });
    assert.deepStrictEqual(outcome.results.map((row) => row.note_id), ['common', variant === 'A' ? 'example' : 'structure']);
  }
});

test('unclear why or incomplete coverage stays out of the comparison', async () => {
  const baseline = { notesSearched: 2, notesTotal: 2, results: [] };
  let calls = 0;
  const unclear = await runNoteWhyExperiment({
    lifeGoal: 'Write a book', variant: 'A',
    run: async (purpose) => { calls++; assert.strictEqual(purpose.noteWhy, undefined); return baseline; },
  });
  assert.strictEqual(calls, 1);
  assert.strictEqual(unclear.comparison, undefined);
  const incomplete = await runNoteWhyExperiment({
    lifeGoal: 'Write a book', why: 'Find a new introduction.', variant: 'A',
    run: async (purpose) => purpose.noteWhy ? { ...baseline, notesSearched: 1 } : baseline,
  });
  assert.strictEqual(incomplete.outcome, baseline);
  assert.strictEqual(incomplete.comparison, undefined);
});

run();
