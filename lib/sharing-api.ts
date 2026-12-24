import { supabase } from './supabase';
import { Note } from './types';
import { IS_LOCAL_MODE, localAcceptIntoVault, localDismissShare, localGetNotes, localReadVaults, LocalSharedNote, localShareChange } from '@/dev/local-mode';  // DEV-LOCAL-MODE
import { authCallbackSiteUrl, sharedNoteSiteUrl } from './site-url';

/**
 * Note sharing. A person shares notes with a group (Friends, Family), which
 * has one link that works until it is turned off. The group holds its own
 * frozen copy of the text, so a private note is never readable through it.
 *
 * What was shared never changes. More notes can be sent to the same group, and
 * a note edited since can be sent again as a new version; there is no taking
 * one back. People who joined are offered what is new and get it only when
 * they accept (supabase/migrations/20261223120000_share_groups.sql).
 */

export type ShareGroup = {
  id: string; token: string;
  /** The sharer's own name for it, which visitors are never told. */
  name: string;
  createdAt: string; revokedAt: string | null; noteCount: number;
  /** Notes edited since they were shared, which the group still has as they were. */
  changedCount: number;
  topics: string[];
};
/** One note a group has, as the person who shared it sees it. */
export type ShareGroupNote = { position: number; rawText: string; noteId: string | null; changed: boolean };
export type ShareResult = { token: string; added: number; updated: number; unchanged: number };
export const GROUP_NAME_LIMIT = 60;
export type SharedNote = {
  position: number;
  /** The sharer's Topic when the link was made. Null: in none, or the link is older than this. */
  topic: string | null;
  /** Empty, and `text` null, until the visitor signs in. */
  title: string; text: string | null; notedAt: string;
  /** Shared since the viewer joined, and not accepted yet. Null for everyone else. */
  change: 'new' | 'updated' | null;
};
/** The notes of a link in one of the sharer's Topics; `name` null for those in none. */
export type SharedTopic = { name: string | null; notes: SharedNote[] };
export type SharedLinkView = {
  sharerName: string;
  sharerAvatarUrl: string | null;
  isOwner: boolean;
  /** The Domain the viewer copied these notes into before vaults existed, if they did. */
  copiedToDomain: string | null;
  /**
   * The viewer's vault for this person, if they have one; whether they added
   * this group's notes to it; and whether it has all of them ("current").
   */
  vault: { name: string; joined: boolean; status: 'current' | 'newer' } | null;
  notes: SharedNote[];
};

export type AcceptStatus = 'added' | 'updated' | 'already';
/** Notes someone shared since the viewer joined one of their groups. */
export type ShareUpdate = { token: string; vaultId: string; sharerName: string; added: number; updated: number };

/** A link's notes by Topic: the fullest first, notes in no Topic last. */
export function topicsOf(notes: SharedNote[]): SharedTopic[] {
  const topics = new Map<string, SharedTopic>();
  notes.forEach((note) => {
    const key = note.topic?.toLowerCase() ?? '';
    const topic = topics.get(key) ?? { name: note.topic, notes: [] };
    topic.notes.push(note);
    topics.set(key, topic);
  });
  return [...topics.values()].sort((left, right) =>
    Number(left.name === null) - Number(right.name === null) || right.notes.length - left.notes.length || (left.name ?? '').localeCompare(right.name ?? ''));
}

/** "3 more notes and a new version of 1 note". */
export function describeUpdate(added: number, updated: number): string {
  const parts = [
    added ? `${added} more ${added === 1 ? 'note' : 'notes'}` : '',
    updated ? `${updated === 1 ? 'a new version of 1 note' : `new versions of ${updated} notes`}` : '',
  ].filter(Boolean);
  return parts.join(' and ');
}

const PENDING_SHARE_KEY = 'ocreda-pending-share';
const PENDING_TOPIC_KEY = 'ocreda-pending-share-topic';

/** Remembers the Topic a visitor tried to open, so it opens once they are signed in. */
export function rememberPendingTopic(token: string, name: string | null): void {
  try { localStorage.setItem(PENDING_TOPIC_KEY, JSON.stringify({ token, name })); } catch { /* They pick it again. */ }
}

/** The Topic the visitor tried to open on this link, once. Undefined when there was none. */
export function takePendingTopic(token: string): string | null | undefined {
  try {
    const pending = JSON.parse(localStorage.getItem(PENDING_TOPIC_KEY) ?? 'null') as { token?: string; name?: string | null } | null;
    localStorage.removeItem(PENDING_TOPIC_KEY);
    return pending?.token === token ? pending.name ?? null : undefined;
  } catch { return undefined; }
}

/** Remembers the link a visitor came from, so signing up brings them back to it. */
export function rememberPendingShare(token: string): void {
  try { localStorage.setItem(PENDING_SHARE_KEY, token); } catch { /* They land on the home page instead. */ }
}

function validToken(token: string | null): string | null {
  return token && /^[0-9a-z-]{8,64}$/i.test(token) ? token : null;
}

export function readPendingShare(): string | null {
  try { return validToken(localStorage.getItem(PENDING_SHARE_KEY)); } catch { return null; }
}

/**
 * Where sign-in should return to. The shared link's token rides in the
 * address itself, so it survives the emailed link being opened in another
 * browser or device, where this browser's storage does not exist.
 */
export function authCallbackUrl(): string {
  return authCallbackSiteUrl(readPendingShare());
}

/** The shared link to go back to after signing in: from the address first, then from this browser. */
export function shareToReturnTo(): string | null {
  try {
    return validToken(new URLSearchParams(window.location.search).get('share')) ?? readPendingShare();
  } catch { return readPendingShare(); }
}

export function clearPendingShare(): void {
  try { localStorage.removeItem(PENDING_SHARE_KEY); } catch { /* Nothing stored. */ }
}

export function shareUrl(token: string): string {
  return sharedNoteSiteUrl(token);
}

function titleOf(text: string): string {
  return text.trim().split('\n')[0].trim().slice(0, 120);
}

// ── Local development mode: sharing kept in the browser ──────────────────────

type LocalLinkNote = LocalSharedNote & { topic: string | null; noteId: string | null; replaced: boolean };
type LocalLink = { id: string; token: string; name?: string | null; createdAt: string; revokedAt: string | null; notes: LocalLinkNote[]; copiedToDomain: string | null };
type LocalSharing = { links: LocalLink[] };
const LOCAL_KEY = 'ocreda-local-sharing';

function readLocal(): LocalSharing {
  try {
    const parsed = JSON.parse(localStorage.getItem(LOCAL_KEY) ?? 'null') as LocalSharing | null;
    // Links made before groups lack the later fields.
    return { links: (parsed?.links ?? []).map((link) => ({ ...link, notes: link.notes.map((note, index) => ({
      ...note, position: note.position ?? index, first: note.first ?? note.position ?? index, sharedAt: note.sharedAt ?? link.createdAt,
      topic: note.topic ?? null, noteId: note.noteId ?? null, replaced: note.replaced ?? false,
    })) })) };
  } catch { return { links: [] }; }
}

function writeLocal(state: LocalSharing): void {
  localStorage.setItem(LOCAL_KEY, JSON.stringify(state));
}

// ── The sharer's side ────────────────────────────────────────────────────────

/** Groups made before they had names go by the day they were made. */
function groupName(name: string | null | undefined, createdAt: string): string {
  return name?.trim() || `Shared ${new Date(createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`;
}

/** The person's groups, newest first. */
export async function listShareGroups(): Promise<ShareGroup[]> {
  if (IS_LOCAL_MODE) {  // DEV-LOCAL-MODE
    const texts = new Map(localGetNotes().map((note) => [note.id, note.raw_text]));
    return readLocal().links.map((link) => {
      const notes = link.notes.filter((note) => !note.replaced);
      return {
        id: link.id, token: link.token, name: groupName(link.name, link.createdAt), createdAt: link.createdAt, revokedAt: link.revokedAt, noteCount: notes.length,
        changedCount: notes.filter((note) => note.noteId && texts.has(note.noteId) && texts.get(note.noteId) !== note.rawText).length,
        topics: [...new Set(notes.map((note) => note.topic).filter((topic): topic is string => Boolean(topic)))].sort(),
      };
    });
  }
  const { data, error } = await supabase.rpc('list_share_groups');
  if (error) throw error;
  return ((data ?? []) as Array<Record<string, unknown>>).map((row) => ({
    id: String(row.id), token: String(row.token), name: groupName(row.name as string | null, String(row.created_at)),
    createdAt: String(row.created_at), revokedAt: typeof row.revoked_at === 'string' ? row.revoked_at : null,
    noteCount: Number(row.note_count ?? 0), changedCount: Number(row.changed_count ?? 0),
    topics: Array.isArray(row.topics) ? row.topics as string[] : [],
  }));
}

/** Only the person's own notes can be shared: shared notes and sample notes are left out. */
function shareableOf(notes: Note[]): Note[] {
  const shareable = notes.filter((note) => !note.is_sample && !note.vault_id && note.raw_text.trim());
  if (!shareable.length) throw new Error('Pick the notes you want to share');
  return shareable.sort((left, right) => right.created_at.localeCompare(left.created_at));
}

/** As add_notes_to_share_link does on the server. */
function localAddToLink(link: LocalLink, notes: Note[], topicOf: Record<string, string>): ShareResult {
  const result = { token: link.token, added: 0, updated: 0, unchanged: 0 };
  notes.forEach((note) => {
    const earlier = link.notes.find((item) => item.noteId === note.id && !item.replaced);
    if (earlier?.rawText === note.raw_text) { result.unchanged += 1; return; }
    if (earlier) { earlier.replaced = true; result.updated += 1; } else result.added += 1;
    const position = link.notes.length;
    const topic = topicOf[note.id];
    link.notes.push({
      position, first: earlier?.first ?? position, rawText: note.raw_text, notedAt: note.created_at, sharedAt: new Date().toISOString(),
      topic: topic && topic.toLowerCase() !== 'orphans' ? topic : null, noteId: note.id, replaced: false,
    });
  });
  return result;
}

/**
 * Makes a group with these notes, freezing their text and the name of their
 * Topic as they are now.
 */
export async function createShareGroup(name: string, notes: Note[], topicOf: Record<string, string> = {}): Promise<ShareResult> {
  const shareable = shareableOf(notes);
  if (IS_LOCAL_MODE) {  // DEV-LOCAL-MODE
    const state = readLocal();
    const link: LocalLink = { id: crypto.randomUUID(), token: crypto.randomUUID().replace(/-/g, ''), name: name.trim(), createdAt: new Date().toISOString(), revokedAt: null, copiedToDomain: null, notes: [] };
    const result = localAddToLink(link, shareable, topicOf);
    writeLocal({ links: [link, ...state.links] });
    return result;
  }
  const { data, error } = await supabase.rpc('create_share_link', { note_ids: shareable.map((note) => note.id), group_name: name.trim() });
  if (error) throw error;
  return { token: data as string, added: shareable.length, updated: 0, unchanged: 0 };
}

/**
 * Shares more notes with a group, under the same link. One it already has is
 * left alone, or shared again as a new version when it was edited since.
 */
export async function shareWithGroup(group: Pick<ShareGroup, 'id' | 'token'>, notes: Note[], topicOf: Record<string, string> = {}): Promise<ShareResult> {
  const shareable = shareableOf(notes);
  if (IS_LOCAL_MODE) {  // DEV-LOCAL-MODE
    const state = readLocal();
    const link = state.links.find((item) => item.id === group.id && !item.revokedAt);
    if (!link) throw new Error('This group is turned off');
    const result = localAddToLink(link, shareable, topicOf);
    writeLocal(state);
    return result;
  }
  const { data, error } = await supabase.rpc('add_notes_to_share_link', { target_link_id: group.id, note_ids: shareable.map((note) => note.id) });
  if (error) throw error;
  const counts = data as Record<string, unknown>;
  return { token: group.token, added: Number(counts.added ?? 0), updated: Number(counts.updated ?? 0), unchanged: Number(counts.unchanged ?? 0) };
}

export async function renameShareGroup(id: string, name: string): Promise<void> {
  if (IS_LOCAL_MODE) {  // DEV-LOCAL-MODE
    const state = readLocal();
    state.links.forEach((link) => { if (link.id === id) link.name = name.trim(); });
    writeLocal(state);
    return;
  }
  const { error } = await supabase.from('share_links').update({ name: name.trim() }).eq('id', id);
  if (error) throw error;
}

const GROUP_NOTES_PAGE = 1000;

/** What a group has now, newest first, with the notes that were edited since. */
export async function listShareGroupNotes(groupId: string): Promise<ShareGroupNote[]> {
  if (IS_LOCAL_MODE) {  // DEV-LOCAL-MODE
    const texts = new Map(localGetNotes().map((note) => [note.id, note.raw_text]));
    const link = readLocal().links.find((item) => item.id === groupId);
    return (link?.notes ?? []).filter((note) => !note.replaced)
      .sort((left, right) => right.notedAt.localeCompare(left.notedAt))
      .map((note) => ({ position: note.position, rawText: note.rawText, noteId: note.noteId, changed: Boolean(note.noteId && texts.has(note.noteId) && texts.get(note.noteId) !== note.rawText) }));
  }
  const notes: ShareGroupNote[] = [];
  for (let from = 0; ; from += GROUP_NOTES_PAGE) {
    const { data, error } = await supabase.from('share_link_notes')
      .select('position,raw_text,source_note_id,source:notes(raw_text)')
      .eq('link_id', groupId)
      .is('replaced_at', null)
      .order('noted_at', { ascending: false }).order('position')
      .range(from, from + GROUP_NOTES_PAGE - 1);
    if (error) throw error;
    (data ?? []).forEach((row) => {
      const source = row.source as unknown as { raw_text?: string } | null;
      notes.push({ position: row.position, rawText: row.raw_text, noteId: row.source_note_id, changed: typeof source?.raw_text === 'string' && source.raw_text !== row.raw_text });
    });
    if (!data || data.length < GROUP_NOTES_PAGE) return notes;
  }
}

/**
 * Takes a link away for good, which stops it working. Notes people already
 * copied stay theirs, as does any vault made from it.
 */
export async function deleteShareLink(id: string): Promise<void> {
  if (IS_LOCAL_MODE) {  // DEV-LOCAL-MODE
    const state = readLocal();
    writeLocal({ ...state, links: state.links.filter((link) => link.id !== id) });
    return;
  }
  const { error } = await supabase.from('share_links').delete().eq('id', id);
  if (error) throw error;
}

/** Stops a link working. Notes people already copied stay theirs. */
export async function revokeShareLink(id: string): Promise<void> {
  if (IS_LOCAL_MODE) {  // DEV-LOCAL-MODE
    const state = readLocal();
    state.links.forEach((link) => { if (link.id === id) link.revokedAt = new Date().toISOString(); });
    writeLocal(state);
    return;
  }
  const { error } = await supabase.from('share_links').update({ revoked_at: new Date().toISOString() }).eq('id', id);
  if (error) throw error;
}

// ── The visitor's side ───────────────────────────────────────────────────────

/**
 * What the viewer may see of a link, or null when it does not exist or was
 * revoked. Works without an account. In local development mode there is only
 * one account, so `asVisitor` shows the signed-out view.
 */
export async function getSharedLink(token: string, asVisitor = false): Promise<SharedLinkView | null> {
  if (IS_LOCAL_MODE) {  // DEV-LOCAL-MODE
    const link = readLocal().links.find((item) => item.token === token && !item.revokedAt);
    if (!link) return null;
    const vault = localReadVaults().find((item) => item.sharerKey === LOCAL_SHARER);
    const joined = Boolean(vault?.joined?.includes(link.id));
    const current = link.notes.filter((note) => !note.replaced).sort((left, right) => right.notedAt.localeCompare(left.notedAt));
    const changeOf = (note: LocalLinkNote) => (vault && joined && !asVisitor ? localShareChange(vault, link.id, note) : null);
    return {
      sharerName: 'Local', sharerAvatarUrl: null, isOwner: false, copiedToDomain: null,
      vault: asVisitor || !vault ? null : { name: vault.name, joined, status: joined && !current.some(changeOf) ? 'current' : 'newer' },
      notes: current.map((note) => ({
        position: note.position, change: changeOf(note), topic: note.topic, title: asVisitor ? '' : titleOf(note.rawText),
        notedAt: asVisitor ? '' : note.notedAt, text: asVisitor ? null : note.rawText,
      })),
    };
  }
  const { data, error } = await supabase.rpc('get_shared_link', { link_token: token });
  if (error) throw error;
  if (!data) return null;
  const view = data as Record<string, unknown>;
  return {
    sharerName: String(view.sharer_name ?? 'Someone'),
    sharerAvatarUrl: typeof view.sharer_avatar_url === 'string' ? view.sharer_avatar_url : null,
    isOwner: view.is_owner === true,
    copiedToDomain: typeof view.copied_to_domain === 'string' ? view.copied_to_domain : null,
    vault: readVaultView(view.vault),
    notes: (Array.isArray(view.notes) ? view.notes as Array<Record<string, unknown>> : []).map((note) => ({
      position: Number(note.position), topic: typeof note.topic === 'string' ? note.topic : null, title: String(note.title ?? ''),
      text: typeof note.text === 'string' ? note.text : null, notedAt: String(note.noted_at ?? ''),
      change: note.change === 'new' || note.change === 'updated' ? note.change : null,
    })),
  };
}

/**
 * Counts one view of a link, for the admin Analytics page. Works without an
 * account; the owner viewing their own link is not counted. Never throws.
 */
export function recordShareLinkView(token: string): void {
  if (IS_LOCAL_MODE) return;  // DEV-LOCAL-MODE
  void Promise.resolve(supabase.rpc('record_share_link_view', { link_token: token })).catch(() => undefined);
}

function readVaultView(raw: unknown): SharedLinkView['vault'] {
  if (!raw || typeof raw !== 'object') return null;
  const vault = raw as Record<string, unknown>;
  return typeof vault.name === 'string' ? { name: vault.name, joined: vault.joined === true, status: vault.status === 'current' ? 'current' : 'newer' } : null;
}

/** Local mode has one account, so its own links stand in for someone else's. */
const LOCAL_SHARER = 'local';

/**
 * Adds what the viewer does not have yet to the vault of the person who shared
 * it, made on first use. A new version of a note takes the place of the one
 * they had; every other note stays, from this group or another.
 */
export async function acceptSharedLink(token: string): Promise<{ vaultName: string; status: AcceptStatus; added: number; updated: number }> {
  if (IS_LOCAL_MODE) {  // DEV-LOCAL-MODE
    const link = readLocal().links.find((item) => item.token === token && !item.revokedAt);
    if (!link) throw new Error('This link is no longer shared');
    const result = localAcceptIntoVault({ id: link.id, createdAt: link.createdAt, sharerKey: LOCAL_SHARER, sharerName: 'Local', notes: link.notes.filter((note) => !note.replaced) });
    return result;
  }
  const { data, error } = await supabase.rpc('accept_shared_link', { link_token: token });
  if (error) throw error;
  const result = data as Record<string, unknown>;
  const status = result.status === 'updated' || result.status === 'already' ? result.status : 'added';
  return { vaultName: String(result.vault_name ?? 'Shared notes'), status, added: Number(result.added ?? 0), updated: Number(result.updated ?? 0) };
}

/** What was shared since, in the groups the person joined. Never throws: it is an offer, not a page. */
export async function listShareUpdates(): Promise<ShareUpdate[]> {
  if (IS_LOCAL_MODE) {  // DEV-LOCAL-MODE
    const vault = localReadVaults().find((item) => item.sharerKey === LOCAL_SHARER);
    if (!vault) return [];
    return readLocal().links.filter((link) => !link.revokedAt && vault.joined?.includes(link.id)).map((link) => {
      const changes = link.notes.filter((note) => !note.replaced && note.sharedAt > (vault.dismissed?.[link.id] ?? '')).map((note) => localShareChange(vault, link.id, note));
      return { token: link.token, vaultId: vault.id, sharerName: vault.name, added: changes.filter((change) => change === 'new').length, updated: changes.filter((change) => change === 'updated').length };
    }).filter((update) => update.added + update.updated > 0);
  }
  const { data, error } = await supabase.rpc('list_share_updates');
  if (error) { console.error('Could not check for newly shared notes:', error); return []; }
  return ((data ?? []) as Array<Record<string, unknown>>).map((row) => ({
    token: String(row.token), vaultId: String(row.vault_id), sharerName: String(row.sharer_name ?? 'Someone'), added: Number(row.added ?? 0), updated: Number(row.updated ?? 0),
  }));
}

/** Says no to what was shared so far. It can still be added from the link, and anything shared later is offered. */
export async function dismissShareUpdates(token: string): Promise<void> {
  if (IS_LOCAL_MODE) {  // DEV-LOCAL-MODE
    const link = readLocal().links.find((item) => item.token === token);
    if (link) localDismissShare(link.id);
    return;
  }
  const { error } = await supabase.rpc('dismiss_share_updates', { link_token: token });
  if (error) throw error;
}
