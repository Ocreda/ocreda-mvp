import { supabase } from './supabase';
import { IS_LOCAL_MODE, LOCAL_USER_ID } from '@/dev/local-mode';  // DEV-LOCAL-MODE

/**
 * Related notes the person closed with the X. Each is hidden only on the note
 * it was closed on, later searches included; the note itself is untouched.
 * Signed in, they live in Supabase (note_hidden_related) and follow the person
 * to every device. This browser keeps a copy, so a closed note does not flash
 * by while they load, and so the X works before that table exists.
 */

/** `pending`: not in Supabase yet, so it is sent up the next time its note opens. */
type Row = { note_id: string; related_note_id: string; pending?: boolean };

const TABLE = 'note_hidden_related';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The id is part of the key, so deleting the account clears it (lib/account.ts).
const browserKey = (userId: string) => `ocreda-hidden-related:v1:${userId}`;

function readRows(userId: string): Row[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(browserKey(userId)) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((row): row is Row => row && typeof row.note_id === 'string' && typeof row.related_note_id === 'string') : [];
  } catch {
    return [];
  }
}

function writeRows(userId: string, rows: Row[]): void {
  try {
    if (rows.length) localStorage.setItem(browserKey(userId), JSON.stringify(rows));
    else localStorage.removeItem(browserKey(userId));
  } catch {
    // A disabled or full browser store should not block the note.
  }
}

function setRow(userId: string, noteId: string, relatedNoteId: string, row: Row | null): void {
  const others = readRows(userId).filter((item) => !(item.note_id === noteId && item.related_note_id === relatedNoteId));
  writeRows(userId, row ? [...others, row] : others);
}

function isMissingTable(error: { code?: string; message?: string }): boolean {
  const message = (error.message ?? '').toLowerCase();
  return error.code === '42P01' || error.code === 'PGRST205' || (message.includes(TABLE) && (message.includes('does not exist') || message.includes('schema cache')));
}

/** What this browser remembers, at once. */
export function readHiddenRelated(userId: string, noteId: string): string[] {
  const id = IS_LOCAL_MODE ? LOCAL_USER_ID : userId;  // DEV-LOCAL-MODE
  return readRows(id).filter((row) => row.note_id === noteId).map((row) => row.related_note_id);
}

/** The related notes closed on this note, from every device. */
export async function loadHiddenRelated(userId: string, noteId: string): Promise<string[]> {
  if (IS_LOCAL_MODE || !UUID.test(noteId)) return readHiddenRelated(userId, noteId);  // DEV-LOCAL-MODE
  for (const row of readRows(userId).filter((item) => item.pending && item.note_id === noteId)) {
    const { error } = await supabase.from(TABLE).upsert({ user_id: userId, note_id: noteId, related_note_id: row.related_note_id }, { onConflict: 'user_id,note_id,related_note_id', ignoreDuplicates: true });
    if (error) return readHiddenRelated(userId, noteId);
    setRow(userId, noteId, row.related_note_id, { note_id: noteId, related_note_id: row.related_note_id });
  }
  const { data, error } = await supabase.from(TABLE).select('related_note_id').eq('note_id', noteId);
  if (error) return readHiddenRelated(userId, noteId);
  const ids = (data ?? []).map((row) => row.related_note_id as string);
  writeRows(userId, [
    ...readRows(userId).filter((row) => row.note_id !== noteId),
    ...ids.map((id) => ({ note_id: noteId, related_note_id: id })),
  ]);
  return ids;
}

/** Hides a related note on this note, or brings it back. */
export async function setRelatedHidden(userId: string, noteId: string, relatedNoteId: string, hidden: boolean): Promise<void> {
  const row: Row = { note_id: noteId, related_note_id: relatedNoteId };
  if (IS_LOCAL_MODE) { setRow(LOCAL_USER_ID, noteId, relatedNoteId, hidden ? row : null); return; }  // DEV-LOCAL-MODE
  const { error } = hidden
    ? await supabase.from(TABLE).upsert({ ...row, user_id: userId }, { onConflict: 'user_id,note_id,related_note_id', ignoreDuplicates: true })
    : await supabase.from(TABLE).delete().eq('user_id', userId).eq('note_id', noteId).eq('related_note_id', relatedNoteId);
  if (error && !isMissingTable(error)) throw new Error('Could not save that.');
  setRow(userId, noteId, relatedNoteId, hidden ? { ...row, ...(error ? { pending: true } : {}) } : null);
}
