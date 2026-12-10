import { supabase } from './supabase';
import { Note } from './types';
import { IS_LOCAL_MODE, localAcceptIntoVault, localReadVaults } from '@/dev/local-mode';  // DEV-LOCAL-MODE

/**
 * Note sharing. A person picks the notes they want to share and that makes a
 * link, which works until it is revoked. The link holds its own frozen copy of
 * the text it shares, so a private note is never readable through it and a
 * link already sent does not change when the notes behind it do.
 */

export type ShareLink = { id: string; token: string; createdAt: string; revokedAt: string | null; noteCount: number };
/** One note a link holds, as the person who made it sees it. */
export type ShareLinkNote = { position: number; rawText: string; notedAt: string };
export type SharedNote = { position: number; title: string; /** Null when the visitor must sign in to read it. */ text: string | null; notedAt: string };
export type SharedLinkView = {
  sharerName: string;
  sharerAvatarUrl: string | null;
  isOwner: boolean;
  /** The Domain the viewer copied these notes into before vaults existed, if they did. */
  copiedToDomain: string | null;
  /**
   * The viewer's vault for this person, if they have one, and how this link
   * compares with what it holds: the same link, a newer one, or an older one.
   */
  vault: { name: string; status: 'current' | 'newer' | 'older' } | null;
  notes: SharedNote[];
};

export type AcceptStatus = 'added' | 'updated' | 'already' | 'older';

/** How many notes a visitor without an account can read in full. */
export const FREE_SHARED_NOTES = 3;

const PENDING_SHARE_KEY = 'ocreda-pending-share';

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
  const token = readPendingShare();
  return `${window.location.origin}/auth/callback${token ? `?share=${token}` : ''}`;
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
  return `${window.location.origin}/s/${token}`;
}

function titleOf(text: string): string {
  return text.trim().split('\n')[0].trim().slice(0, 120);
}

// ── Local development mode: sharing kept in the browser ──────────────────────

type LocalLink = { id: string; token: string; createdAt: string; revokedAt: string | null; notes: Array<{ rawText: string; notedAt: string }>; copiedToDomain: string | null };
type LocalSharing = { links: LocalLink[] };
const LOCAL_KEY = 'ocreda-local-sharing';

function readLocal(): LocalSharing {
  try {
    const parsed = JSON.parse(localStorage.getItem(LOCAL_KEY) ?? 'null') as LocalSharing | null;
    return { links: parsed?.links ?? [] };
  } catch { return { links: [] }; }
}

function writeLocal(state: LocalSharing): void {
  localStorage.setItem(LOCAL_KEY, JSON.stringify(state));
}

// ── The sharer's side ────────────────────────────────────────────────────────

export async function listShareLinks(): Promise<ShareLink[]> {
  if (IS_LOCAL_MODE) {  // DEV-LOCAL-MODE
    return readLocal().links.map((link) => ({ id: link.id, token: link.token, createdAt: link.createdAt, revokedAt: link.revokedAt, noteCount: link.notes.length }));
  }
  const { data, error } = await supabase.from('share_links')
    .select('id,token,created_at,revoked_at,share_link_notes(count)')
    .order('created_at', { ascending: false });
  if (error) throw error;
  return (data ?? []).map((row) => ({
    id: row.id, token: row.token, createdAt: row.created_at, revokedAt: row.revoked_at,
    noteCount: Number((row.share_link_notes as Array<{ count: number }> | null)?.[0]?.count ?? 0),
  }));
}

/**
 * Makes a link to the given notes, freezing their text as it is now. Returns
 * its token. Only the person's own notes can be shared: shared notes and
 * sample notes are left out.
 */
export async function createShareLink(notes: Note[]): Promise<string> {
  const shareable = notes.filter((note) => !note.is_sample && !note.vault_id && note.raw_text.trim());
  if (!shareable.length) throw new Error('Pick the notes you want to share');
  if (IS_LOCAL_MODE) {  // DEV-LOCAL-MODE
    const state = readLocal();
    const token = crypto.randomUUID().replace(/-/g, '');
    const inOrder = [...shareable].sort((left, right) => right.created_at.localeCompare(left.created_at));
    state.links.unshift({
      id: crypto.randomUUID(), token, createdAt: new Date().toISOString(), revokedAt: null, copiedToDomain: null,
      notes: inOrder.map((note) => ({ rawText: note.raw_text, notedAt: note.created_at })),
    });
    writeLocal(state);
    return token;
  }
  const { data, error } = await supabase.rpc('create_share_link', { note_ids: shareable.map((note) => note.id) });
  if (error) throw error;
  return data as string;
}

/** The notes a link of the person's own holds, in the order it shares them. */
export async function listShareLinkNotes(linkId: string): Promise<ShareLinkNote[]> {
  if (IS_LOCAL_MODE) {  // DEV-LOCAL-MODE
    const link = readLocal().links.find((item) => item.id === linkId);
    return (link?.notes ?? []).map((note, position) => ({ position, rawText: note.rawText, notedAt: note.notedAt }));
  }
  const { data, error } = await supabase.from('share_link_notes')
    .select('position,raw_text,noted_at')
    .eq('link_id', linkId)
    .order('position');
  if (error) throw error;
  return (data ?? []).map((row) => ({ position: row.position, rawText: row.raw_text, notedAt: row.noted_at }));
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
    const vaultStatus = !vault ? null
      : vault.linkId === link.id ? 'current' as const
        : vault.linkCreatedAt && vault.linkCreatedAt > link.createdAt ? 'older' as const : 'newer' as const;
    return {
      sharerName: 'Local', sharerAvatarUrl: null, isOwner: false, copiedToDomain: null,
      vault: asVisitor || !vault || !vaultStatus ? null : { name: vault.name, status: vaultStatus },
      notes: link.notes.map((note, position) => ({
        position, title: titleOf(note.rawText), notedAt: note.notedAt,
        text: asVisitor && position >= FREE_SHARED_NOTES ? null : note.rawText,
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
      position: Number(note.position), title: String(note.title ?? ''),
      text: typeof note.text === 'string' ? note.text : null, notedAt: String(note.noted_at ?? ''),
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
  const status = vault.status === 'current' || vault.status === 'older' ? vault.status : 'newer';
  return typeof vault.name === 'string' ? { name: vault.name, status } : null;
}

/** Local mode has one account, so its own links stand in for someone else's. */
const LOCAL_SHARER = 'local';

/**
 * Puts a link's notes in the vault of the person who shared it, made on first
 * use. A newer link from the same person replaces what their vault held; an
 * older one changes nothing. Returns the vault's name and what happened.
 */
export async function acceptSharedLink(token: string): Promise<{ vaultName: string; status: AcceptStatus }> {
  if (IS_LOCAL_MODE) {  // DEV-LOCAL-MODE
    const link = readLocal().links.find((item) => item.token === token && !item.revokedAt);
    if (!link) throw new Error('This link is no longer shared');
    const result = localAcceptIntoVault({ id: link.id, createdAt: link.createdAt, sharerKey: LOCAL_SHARER, sharerName: 'Local', notes: link.notes });
    return { vaultName: result.vaultName, status: result.status };
  }
  const { data, error } = await supabase.rpc('accept_shared_link', { link_token: token });
  if (error) throw error;
  const result = data as Record<string, unknown>;
  const status = result.status === 'updated' || result.status === 'already' || result.status === 'older' ? result.status : 'added';
  return { vaultName: String(result.vault_name ?? 'Shared notes'), status };
}
