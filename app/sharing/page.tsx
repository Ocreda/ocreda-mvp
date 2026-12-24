'use client';

import Link from 'next/link';
import { track } from '@/lib/analytics';
import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Check, ChevronDown, Copy, Loader as Loader2, Pencil, Plus, Trash2 } from 'lucide-react';
import ShareNotePicker from '@/components/ShareNotePicker';
import ShareWithDialog, { ShareTarget } from '@/components/ShareWithDialog';
import { useAuth } from '@/lib/auth-context';
import { getNotes } from '@/lib/notes-api';
import { loadDomains } from '@/lib/domains-api';
import { Note } from '@/lib/types';
import {
  createShareGroup, deleteShareLink, GROUP_NAME_LIMIT, listShareGroupNotes, listShareGroups, renameShareGroup, revokeShareLink, ShareGroup, ShareGroupNote, ShareResult, shareUrl, shareWithGroup,
} from '@/lib/sharing-api';

/**
 * Where a person shares notes, one group at a time: Friends, Family. A group
 * keeps one link for good. More notes can be sent to it, but what it already
 * has never changes: a note edited since stays as it was until they share its
 * new version, and there is no taking one back (decisions of Dec 23).
 */

/** Note ids to start the picker with, passed by whoever sent the person here. */
const SELECT_PARAM = 'select';

/** Sharing in progress: picking notes, then saying who gets them. */
type Flow = {
  target: ShareTarget | null;
  selected: readonly string[];
  /** What the chosen group already has, by note id: whether each was edited since. */
  alreadyShared?: ReadonlyMap<string, boolean>;
  picked: { notes: Note[]; topicOf: Record<string, string> } | null;
};

function titleOf(text: string): string {
  return text.trim().split('\n')[0].trim() || 'Untitled note';
}

function previewOf(text: string): string {
  return text.trim().split('\n').slice(1).join(' ').trim();
}

function countNotes(count: number): string {
  return `${count} ${count === 1 ? 'note' : 'notes'}`;
}

function messageOf(error: unknown, fallback: string): string {
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string' && error.message) return error.message;
  return fallback;
}

function describeResult(result: ShareResult, name: string): string {
  if (!result.added && !result.updated) return `${name} already has ${result.unchanged === 1 ? 'that note' : 'those notes'}.`;
  if (!result.updated && !result.unchanged) return `${countNotes(result.added)} shared with ${name}.`;
  const parts = [
    result.added ? countNotes(result.added) : '',
    result.updated ? `${result.updated} new ${result.updated === 1 ? 'version' : 'versions'}` : '',
    result.unchanged ? `${result.unchanged} already there` : '',
  ].filter(Boolean).join(', ');
  return `Shared with ${name}: ${parts}.`;
}

export default function SharingPage() {
  const { user } = useAuth();
  const [groups, setGroups] = useState<ShareGroup[]>([]);
  const [flow, setFlow] = useState<Flow | null>(null);
  /** The notes of the group that is opened up. */
  const [openGroupId, setOpenGroupId] = useState<string | null>(null);
  const [groupNotes, setGroupNotes] = useState<ShareGroupNote[] | null>(null);
  const [notesError, setNotesError] = useState('');
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [copiedToken, setCopiedToken] = useState<string | null>(null);

  const activeGroups = useMemo(() => groups.filter((group) => !group.revokedAt), [groups]);
  const offGroups = groups.filter((group) => group.revokedAt);

  const load = useCallback(async () => {
    try { setGroups(await listShareGroups()); }
    catch (err) { setError(messageOf(err, 'Unable to load your groups.')); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  /**
   * Sharing can start from a note or a Domain elsewhere in the app, which
   * sends the ids here. The address is tidied so a reload does not reopen it.
   */
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const ids = (params.get(SELECT_PARAM) ?? '').split(',').map((id) => id.trim()).filter(Boolean);
    if (!ids.length) return;
    setFlow({ target: null, selected: ids, picked: null });
    params.delete(SELECT_PARAM);
    const query = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}`);
  }, []);

  const run = async (action: () => Promise<void>, fallback: string) => {
    setBusy(true); setError(''); setNotice('');
    try { await action(); }
    catch (err) { setError(messageOf(err, fallback)); }
    finally { setBusy(false); }
  };

  /** Copies a link's address. False when the browser will not allow it. */
  const copyLink = async (token: string): Promise<boolean> => {
    try {
      await navigator.clipboard.writeText(shareUrl(token));
      setCopiedToken(token);
      window.setTimeout(() => setCopiedToken((current) => current === token ? null : current), 2000);
      return true;
    } catch { return false; }
  };

  const copyLinkFromList = async (token: string) => {
    setError('');
    if (await copyLink(token)) track('share_link_copied');
    else setError('Could not copy the link. Select its address below and copy it by hand.');
  };

  const showNotes = async (groupId: string) => {
    setNotesError('');
    try { setGroupNotes(await listShareGroupNotes(groupId)); }
    catch (err) { setNotesError(messageOf(err, 'Unable to show the notes in this group.')); }
  };

  const toggleGroup = (group: ShareGroup) => {
    setGroupNotes(null);
    if (openGroupId === group.id) { setOpenGroupId(null); return; }
    setOpenGroupId(group.id);
    void showNotes(group.id);
  };

  /** After sharing: the counts, and the opened group's notes, as they are now. */
  const refresh = async () => {
    await load();
    if (openGroupId) await showNotes(openGroupId);
  };

  const shareMore = (group: ShareGroup) => run(async () => {
    const shared = await listShareGroupNotes(group.id);
    const alreadyShared = new Map(shared.flatMap((note) => note.noteId ? [[note.noteId, note.changed] as const] : []));
    setFlow({ target: { kind: 'group', group }, selected: [], alreadyShared, picked: null });
  }, 'Unable to open this group.');

  /** Throws when it fails, for the dialog to show. */
  const share = async (target: ShareTarget) => {
    if (!flow?.picked) return;
    const { notes, topicOf } = flow.picked;
    setError(''); setNotice('');
    const isNew = target.kind === 'new';
    const name = isNew ? target.name : target.group.name;
    const result = isNew ? await createShareGroup(name, notes, topicOf) : await shareWithGroup(target.group, notes, topicOf);
    track('share_link_created', { notes: result.added + result.updated, updated: result.updated, new_group: isNew });
    setFlow(null);
    const copied = isNew && await copyLink(result.token);
    setNotice(`${describeResult(result, name)}${isNew ? ` ${copied ? 'The link is copied, ready to send.' : 'Copy its link below to send it.'}` : result.added || result.updated ? ' The link is the same as before.' : ''}`);
    await refresh();
  };

  const shareNewVersions = (group: ShareGroup, noteIds: string[]) => {
    if (!confirm(`Share the new version of ${noteIds.length === 1 ? 'this note' : `${noteIds.length} notes`} with ${group.name}? People already in the group are asked before theirs is updated.`)) return;
    void run(async () => {
      const [notes, domains] = await Promise.all([getNotes(), user ? loadDomains(user.id, false) : null]);
      const wanted = new Set(noteIds);
      const result = await shareWithGroup(group, notes.filter((note) => wanted.has(note.id)), domains?.assignments ?? {});
      track('share_link_created', { notes: result.updated, updated: result.updated, new_group: false });
      await refresh();
      setNotice(describeResult(result, group.name));
    }, 'Unable to share the new version.');
  };

  const rename = (event: FormEvent) => {
    event.preventDefault();
    if (!renaming) return;
    const name = renaming.name.trim();
    if (!name) return;
    if (activeGroups.some((group) => group.id !== renaming.id && group.name.toLowerCase() === name.toLowerCase())) { setNotice(''); setError(`You already have a group called “${name}”.`); return; }
    void run(async () => { await renameShareGroup(renaming.id, name); setRenaming(null); await load(); }, 'Unable to rename this group.');
  };

  const turnOff = (group: ShareGroup) => {
    if (!confirm(`Turn off ${group.name}? Its link will stop working for everyone. Notes people already added to their own account stay theirs.`)) return;
    void run(async () => {
      await revokeShareLink(group.id);
      track('share_link_turned_off', { deleted: false });
      if (openGroupId === group.id) setOpenGroupId(null);
      await load();
    }, 'Unable to turn off this group.');
  };

  /** Takes a group away for good. A link still working stops working with it. */
  const remove = (group: ShareGroup) => {
    if (!confirm(group.revokedAt
      ? `Delete ${group.name}? It is already turned off, and this takes it off the list for good.`
      : `Delete ${group.name}? Its link will stop working for everyone and it leaves this list for good. Notes people already added to their own account stay theirs.`)) return;
    void run(async () => {
      await deleteShareLink(group.id);
      if (!group.revokedAt) track('share_link_turned_off', { deleted: true });
      if (openGroupId === group.id) setOpenGroupId(null);
      await load();
      setNotice(`${group.name} is deleted and its link no longer works.`);
    }, 'Unable to delete this group.');
  };

  if (loading) return <div className="flex h-[100dvh] items-center justify-center bg-white"><Loader2 className="h-7 w-7 animate-spin text-[#477bea]" /></div>;

  const startNew = () => { setNotice(''); setError(''); setFlow({ target: null, selected: [], picked: null }); };

  const groupBody = (group: ShareGroup) => {
    if (notesError) return <p role="alert" className="mt-3 text-sm text-red-600">{notesError}</p>;
    if (!groupNotes) return <div className="mt-3 flex justify-center py-3"><Loader2 className="h-5 w-5 animate-spin text-[#477bea]" /></div>;
    const changed = groupNotes.filter((note) => note.changed && note.noteId).map((note) => note.noteId!);
    return (
      <div className="mt-4 border-t border-[#f0f0f3] pt-4">
        <label className="block text-xs text-[#777]">Link
          <input readOnly value={shareUrl(group.token)} onFocus={(event) => event.currentTarget.select()} className="mt-1 w-full rounded-md border border-[#ececef] bg-[#fafafb] px-3 py-2 text-xs text-[#555] outline-none focus:border-[#adc3ff]" />
        </label>
        {changed.length > 1 && <button type="button" disabled={busy} onClick={() => shareNewVersions(group, changed)} className="mt-4 text-sm font-medium text-[#477bea] hover:underline disabled:opacity-50">Share all {changed.length} new versions</button>}
        <ul className="mt-3 divide-y divide-[#f4f4f6]">
          {groupNotes.map((note) => (
            <li key={note.position} className="py-2.5">
              <p data-clarity-mask="True" className="truncate text-sm font-medium text-[#333]">{titleOf(note.rawText)}</p>
              {previewOf(note.rawText) && <p data-clarity-mask="True" className="mt-0.5 line-clamp-2 text-sm text-[#777]">{previewOf(note.rawText)}</p>}
              {note.changed && note.noteId && <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#96610c]"><span data-clarity-mask="True">Changed since you shared it with {group.name}</span><button type="button" disabled={busy} onClick={() => shareNewVersions(group, [note.noteId!])} className="min-h-[28px] font-medium text-[#477bea] hover:underline disabled:opacity-50">Share new version</button></p>}
            </li>
          ))}
        </ul>
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[#f0f0f3] pt-3 text-xs">
          <button type="button" onClick={() => setRenaming({ id: group.id, name: group.name })} className="inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[#555] hover:bg-[#f5f5f5]"><Pencil className="h-3.5 w-3.5" aria-hidden />Rename</button>
          <Link href={`/s/${group.token}`} className="rounded-md px-3 py-1.5 text-[#555] hover:bg-[#f5f5f5]">See what they see</Link>
          <button type="button" disabled={busy} onClick={() => turnOff(group)} className="ml-auto rounded-md px-3 py-1.5 text-red-600 hover:bg-red-50 disabled:opacity-50">Turn off</button>
          <button type="button" disabled={busy} onClick={() => remove(group)} aria-label={`Delete ${group.name}`} title="Delete this group" className="flex h-8 w-8 items-center justify-center rounded-md text-red-600 hover:bg-red-50 disabled:opacity-50"><Trash2 className="h-4 w-4" /></button>
        </div>
      </div>
    );
  };

  return (
    <div className="min-h-[100dvh] bg-[#fafafb] text-[#252525]">
      <header className="border-b border-[#ececef] bg-white">
        <div className="mx-auto flex h-14 max-w-3xl items-center gap-3 px-4">
          <Link href="/" aria-label="Back to my notes" className="flex h-9 w-9 items-center justify-center rounded-md hover:bg-[#f5f5f5]"><ArrowLeft className="h-4 w-4" /></Link>
          <h1 className="text-base font-semibold text-[#222]">Share</h1>
        </div>
      </header>

      <main className="mx-auto max-w-3xl px-4 pb-24 pt-8">
        {error && <p role="alert" className="mb-4 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
        {notice && <p data-clarity-mask="True" role="status" className="mb-4 rounded-md border border-[#cfdcff] bg-[#f3f6ff] px-4 py-3 text-sm text-[#333]">{notice}</p>}

        <section aria-labelledby="groups-heading">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 id="groups-heading" className="text-lg font-semibold text-[#222]">Your groups</h2>
              <p className="mt-1 max-w-xl text-sm leading-relaxed text-[#777]">Each group has one link, and you can keep sharing notes with it. People see your Topics first, and sign in to read the notes. Your other notes stay private.</p>
            </div>
            {activeGroups.length > 0 && <button type="button" disabled={busy} onClick={startNew} className="inline-flex items-center gap-2 rounded-md bg-[#477bea] px-4 py-2 text-sm font-medium text-white hover:bg-[#3d6ed7] disabled:opacity-50"><Plus className="h-4 w-4" aria-hidden />Share notes</button>}
          </div>

          {activeGroups.length === 0 ? (
            <div className="mt-5 rounded-xl border border-dashed border-[#d5d7dd] bg-white p-8 text-center">
              <p className="text-sm font-medium text-[#333]">No groups yet</p>
              <p className="mx-auto mt-1 max-w-sm text-sm leading-relaxed text-[#777]">Pick some notes and who they are for, like friends or family. You get a link to send them.</p>
              <button type="button" onClick={startNew} className="mt-4 inline-flex items-center gap-2 rounded-md bg-[#477bea] px-4 py-2 text-sm font-medium text-white hover:bg-[#3d6ed7]"><Plus className="h-4 w-4" aria-hidden />Share notes</button>
            </div>
          ) : (
            <ul className="mt-5 space-y-3">
              {activeGroups.map((group) => (
                <li key={group.id} className="rounded-xl border border-[#e6e7eb] bg-white p-4">
                  {renaming?.id === group.id ? (
                    <form onSubmit={rename} className="flex flex-wrap items-center gap-2">
                      <input data-clarity-mask="True" autoFocus value={renaming.name} maxLength={GROUP_NAME_LIMIT} onChange={(event) => setRenaming({ id: group.id, name: event.target.value })} onKeyDown={(event) => { if (event.key === 'Escape') setRenaming(null); }} aria-label="Group name" className="min-w-0 flex-1 rounded-md border border-[#adc3ff] px-3 py-2 text-base outline-none focus:border-[#477bea] sm:text-sm" />
                      <button type="submit" disabled={busy || !renaming.name.trim()} className="rounded-md bg-[#477bea] px-3 py-2 text-sm font-medium text-white hover:bg-[#3d6ed7] disabled:opacity-50">Save</button>
                      <button type="button" onClick={() => setRenaming(null)} className="rounded-md px-3 py-2 text-sm text-[#555] hover:bg-[#f5f5f5]">Cancel</button>
                    </form>
                  ) : (
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
                      <button type="button" onClick={() => toggleGroup(group)} aria-expanded={openGroupId === group.id} className="group flex min-w-[200px] flex-1 items-start gap-2 text-left">
                        <ChevronDown className={`mt-1 h-4 w-4 shrink-0 text-[#9a9aa3] transition-transform ${openGroupId === group.id ? 'rotate-180' : ''}`} aria-hidden />
                        <span className="min-w-0">
                          <span data-clarity-mask="True" className="block break-words text-base font-semibold text-[#222] group-hover:text-[#477bea]">{group.name}</span>
                          <span data-clarity-mask="True" className="mt-0.5 line-clamp-2 text-sm text-[#777]">{countNotes(group.noteCount)}{group.topics.length > 0 && ` · ${group.topics.join(', ')}`}</span>
                          {group.changedCount > 0 && <span className="mt-0.5 block text-xs text-[#96610c]">{group.changedCount} changed since you shared {group.changedCount === 1 ? 'it' : 'them'}</span>}
                        </span>
                      </button>
                      <div className="flex gap-2">
                        <button type="button" disabled={busy} onClick={() => void shareMore(group)} className="inline-flex min-h-[36px] items-center gap-1.5 rounded-md border border-[#dedede] px-3 text-sm hover:border-[#adc3ff] hover:text-[#477bea] disabled:opacity-50"><Plus className="h-3.5 w-3.5" aria-hidden />Share more</button>
                        <button type="button" onClick={() => void copyLinkFromList(group.token)} className="inline-flex min-h-[36px] items-center gap-1.5 rounded-md border border-[#dedede] px-3 text-sm hover:border-[#adc3ff] hover:text-[#477bea]">{copiedToken === group.token ? <><Check className="h-3.5 w-3.5" aria-hidden />Copied</> : <><Copy className="h-3.5 w-3.5" aria-hidden />Copy link</>}</button>
                      </div>
                    </div>
                  )}
                  {openGroupId === group.id && groupBody(group)}
                </li>
              ))}
            </ul>
          )}

          {offGroups.length > 0 && (
            <details className="mt-6">
              <summary className="cursor-pointer text-sm text-[#777] hover:text-[#333]">{offGroups.length} turned off</summary>
              <ul className="mt-3 space-y-1.5">
                {offGroups.map((group) => (
                  <li key={group.id} className="flex items-center gap-2 text-sm text-[#777]">
                    <span data-clarity-mask="True" className="min-w-0 flex-1 truncate">{group.name} · {countNotes(group.noteCount)}</span>
                    <button type="button" disabled={busy} onClick={() => remove(group)} aria-label={`Delete ${group.name}`} title="Delete this group" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-red-600 hover:bg-red-50 disabled:opacity-50"><Trash2 className="h-4 w-4" /></button>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </section>
      </main>

      {flow && !flow.picked && user && (
        <ShareNotePicker
          userId={user.id}
          initialSelected={flow.selected}
          groupName={flow.target?.kind === 'group' ? flow.target.group.name : undefined}
          alreadyShared={flow.alreadyShared}
          onClose={() => setFlow(null)}
          onContinue={(notes, topicOf) => setFlow({ ...flow, selected: notes.map((note) => note.id), picked: { notes, topicOf } })}
        />
      )}
      {flow?.picked && (
        <ShareWithDialog
          noteCount={flow.picked.notes.length}
          groups={activeGroups}
          target={flow.target}
          onBack={() => setFlow({ ...flow, picked: null })}
          onClose={() => setFlow(null)}
          onShare={share}
        />
      )}
    </div>
  );
}
