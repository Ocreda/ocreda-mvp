import { defaultNoteTitle } from '../supabase/functions/_shared/relevance';

const MAX_IMPORTED_TITLE_CHARS = 120;

function hasExplicitTitle(value: string): boolean {
  const lines = value.split('\n');
  const firstLine = lines[0]?.trim() ?? '';
  const remainingText = lines.slice(1).join('\n').trim();
  if (!firstLine || !remainingText) return false;

  // Markdown headings are unambiguous. Plain-text imports count line one as
  // a title only when it is followed by a blank line and looks like a heading
  // rather than the opening sentence of the body.
  if (/^\s{0,3}#{1,6}\s+\S/.test(lines[0])) return true;
  const separatedFromBody = (lines[1]?.trim() ?? '') === '';
  const looksLikeSentence = /[.!?]["'”’)]*$/.test(firstLine);
  const bodyStartsWithSameText = remainingText.replace(/\s+/g, ' ').startsWith(firstLine);
  return separatedFromBody && firstLine.length <= MAX_IMPORTED_TITLE_CHARS &&
    (!looksLikeSentence || bodyStartsWithSameText);
}

/**
 * Removes a Markdown header (the `---` block of `key: value` lines that
 * Obsidian and similar apps put first). It holds the file's details, not the
 * note; its date is read from it before this (see importedNoteDate). A note
 * that only starts with a `---` line and ordinary text keeps it.
 */
function stripMarkdownHeader(text: string): string {
  const header = /^﻿?---\n([\s\S]*?)\n(?:---|\.\.\.)[ \t]*(?:\n|$)/.exec(text);
  if (!header) return text;
  const lines = header[1].split('\n').filter((line) => line.trim());
  // Fields, list items under a field, or indented continuations only.
  const field = /^[A-Za-z][\w -]*:/;
  const looksLikeHeader = lines.length > 0 && field.test(lines[0])
    && lines.every((line) => field.test(line) || /^\s+\S/.test(line) || /^-\s/.test(line));
  return looksLikeHeader ? text.slice(header[0].length) : text;
}

/**
 * Give a titleless imported note its first five words as a title, with "..."
 * when it goes on, without consuming any of its text: the whole note stays
 * beneath the title. A note of five words or fewer is its own title.
 */
export function prepareImportedNoteText(rawText: string): string {
  const text = stripMarkdownHeader(rawText.replace(/\r\n?/g, '\n')).trim();
  if (!text || hasExplicitTitle(text)) return text;

  const title = defaultNoteTitle(text);
  return title.endsWith('...') ? `${title}\n\n${text}` : text;
}

// A note dated before this, or more than a day ahead, is taken as a bad date.
const EARLIEST_NOTE_DATE = Date.UTC(1980, 0, 1);
const DATE_KEYS = ['created', 'created_at', 'createdat', 'creation date', 'date created', 'date'];

function plausibleDate(value: number): boolean {
  return Number.isFinite(value) && value >= EARLIEST_NOTE_DATE && value <= Date.now() + 24 * 60 * 60 * 1000;
}

/** A creation date named in a Markdown header (`created:` or `date:`), as Obsidian and similar apps write it. */
function headerDate(rawText: string): number | null {
  const header = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)\s*(?:\r?\n|$)/.exec(rawText);
  if (!header) return null;
  const fields = new Map<string, string>();
  for (const line of header[1].split(/\r?\n/)) {
    const field = /^\s*([A-Za-z][\w ]*?)\s*:\s*(.+?)\s*$/.exec(line);
    if (field) fields.set(field[1].toLowerCase(), field[2].replace(/^["']|["']$/g, ''));
  }
  for (const key of DATE_KEYS) {
    const value = fields.get(key);
    if (!value) continue;
    // A bare day (2024-03-05) is read as that day where the person is, not as UTC midnight.
    const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    const time = day ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]), 12).getTime() : Date.parse(value);
    if (plausibleDate(time)) return time;
  }
  return null;
}

/**
 * When an imported note was written, so it keeps its own date rather than the
 * day it was imported (Nov 26 list, item 3.2): a date in its Markdown header
 * first, otherwise the file's last-modified time. Null when neither is usable.
 */
export function importedNoteDate(rawText: string, lastModified: number): string | null {
  const written = headerDate(rawText) ?? (plausibleDate(lastModified) ? lastModified : null);
  return written === null ? null : new Date(written).toISOString();
}
