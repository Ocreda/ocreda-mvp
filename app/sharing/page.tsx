'use client';

import Link from 'next/link';
import { track } from '@/lib/analytics';
import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, Check, ChevronDown, Copy, Link2, Loader as Loader2, Plus, Trash2 } from 'lucide-react';
import ShareNotePicker from '@/components/ShareNotePicker';
import { useAuth } from '@/lib/auth-context';
import { Note } from '@/lib/types';
import {
  createShareLink, deleteShareLink, listShareLinkNotes, listShareLinks, revokeShareLink, ShareLink, ShareLinkNote, shareUrl,
} from '@/lib/sharing-api';

/**
 * Where a person shares notes: they pick the notes they want to share, which
 * makes a link, and every link they have made is listed here. A link can be
 * opened up to show the notes it holds, since it keeps its own frozen copy of
 * them and does not change when those notes do.
 */

/** Note ids to start the picker with, passed by whoever sent the person here. */
const SELECT_PARAM = 'select';

function titleOf(text: string): string {
  return text.trim().split('\n')[0].trim() || 'Untitled note';
}

function previewOf(text: string): string {
  return text.trim().split('\n').slice(1).join(' ').trim();
}

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '';
}

function messageOf(error: unknown, fallback: string): string {
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string' && error.message) return error.message;
  return fallback;
}

export default function SharingPage() {
  const { user } = useAuth();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [preselected, setPreselected] = useState<readonly string[]>([]);
  const [links, setLinks] = useState<ShareLink[]>([]);
  /** The notes of each link that has been opened up, so they are read once. */
  const [linkNotes, setLinkNotes] = useState<Record<string, ShareLinkNote[]>>({});
  const [openLinkId, setOpenLinkId] = useState<string | null>(null);
  const [notesError, setNotesError] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [copiedToken, setCopiedToken] = useState<string | null>(null);

  const load = useCallback(async () => {
    try { setLinks(await listShareLinks()); }
    catch (err) { setError(messageOf(err, 'Unable to load your links.')); }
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
    setPreselected(ids);
    setPickerOpen(true);
    params.delete(SELECT_PARAM);
    const query = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}`);
  }, []);

  const run = async (action: () => Promise<void>, fallback: string) => {
    setBusy(true); setError(''); setNotice('');
    try { await action(); }
    catch (err) { setError(messageOf(err, fallback)); throw err; }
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

  const makeLink = (picked: Note[]) => run(async () => {
    const token = await createShareLink(picked);
    track('share_link_created', { notes: picked.length });
    await load();
    setPickerOpen(false);
    setPreselected([]);
    const copied = await copyLink(token);
    setNotice(`${picked.length} ${picked.length === 1 ? 'note' : 'notes'} shared. ${copied ? 'The link is copied, ready to send.' : 'Copy its address from the list below.'} Anyone with it can read them until you turn it off.`);
  }, 'Unable to make a link.');

  const revoke = (link: ShareLink) => {
    if (!confirm('Turn off this link? It will stop working for everyone. Notes people already added to their own account stay theirs.')) return;
    void run(async () => {
      await revokeShareLink(link.id);
      track('share_link_turned_off', { deleted: false });
      if (openLinkId === link.id) setOpenLinkId(null);
      await load();
    }, 'Unable to turn off this link.').catch(() => { /* Shown above the list. */ });
  };

  /** Takes a link away for good. A link still working stops working with it. */
  const remove = (link: ShareLink) => {
    if (!confirm(link.revokedAt
      ? 'Delete this link? It is already turned off, and this takes it off the list for good.'
      : 'Delete this link? It will stop working for everyone and leave this list for good. Notes people already added to their own account stay theirs.')) return;
    void run(async () => {
      await deleteShareLink(link.id);
      if (!link.revokedAt) track('share_link_turned_off', { deleted: true });
      if (openLinkId === link.id) setOpenLinkId(null);
      setLinkNotes((current) => { const next = { ...current }; delete next[link.id]; return next; });
      await load();
      setNotice('That link is deleted and no longer works.');
    }, 'Unable to delete this link.').catch(() => { /* Shown above the list. */ });
  };

  /** Opens a link up to show what it shares, reading its notes the first time. */
  const toggleLink = async (link: ShareLink) => {
    if (openLinkId === link.id) { setOpenLinkId(null); return; }
    setOpenLinkId(link.id);
    setNotesError('');
    if (linkNotes[link.id]) return;
    try {
      const notes = await listShareLinkNotes(link.id);
      setLinkNotes((current) => ({ ...current, [link.id]: notes }));
    } catch (err) { setNotesError(messageOf(err, 'Unable to show the notes in this link.')); }
  };

  if (loading) return <div className="flex h-[100dvh] items-center justify-center bg-white"><Loader2 className="h-7 w-7 animate-spin text-[#477bea]" /></div>;

  const activeLinks = links.filter((link) => !link.revokedAt);
  const revokedLinks = links.filter((link) => link.revokedAt);

  const linkBody = (link: ShareLink) => {
    const notes = linkNotes[link.id];
    if (notesError && !notes) return <p role="alert" className="mt-3 text-sm text-red-600">{notesError}</p>;
    if (!notes) return <div className="mt-3 flex justify-center py-3"><Loader2 className="h-5 w-5 animate-spin text-[#477bea]" /></div>;
    if (!notes.length) return <p className="mt-3 text-sm text-[#9a9aa3]">This link shares no notes.</p>;
    return (
      <ul className="mt-3 space-y-1.5 border-t border-[#f0f0f3] pt-3">
        {notes.map((note) => (
          <li key={note.position} className="min-w-0">
            <p data-clarity-mask="True" className="truncate text-sm font-medium text-[#333]">{titleOf(note.rawText)}</p>
            {previewOf(note.rawText) && <p data-clarity-mask="True" className="mt-0.5 line-clamp-2 text-sm text-[#888]">{previewOf(note.rawText)}</p>}
          </li>
        ))}
      </ul>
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
        {notice && <p role="status" className="mb-4 rounded-md border border-[#cfdcff] bg-[#f3f6ff] px-4 py-3 text-sm text-[#333]">{notice}</p>}

        <section aria-labelledby="links-heading">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 id="links-heading" className="text-lg font-semibold text-[#222]">Your links</h2>
              <p className="mt-1 max-w-xl text-sm leading-relaxed text-[#777]">Each link shares the notes you picked, as they were when you made it. Your other notes stay private.</p>
            </div>
            <button type="button" disabled={busy} onClick={() => { setPreselected([]); setPickerOpen(true); }} className="inline-flex items-center gap-2 rounded-md bg-[#477bea] px-4 py-2 text-sm font-medium text-white hover:bg-[#3d6ed7] disabled:opacity-50"><Plus className="h-4 w-4" aria-hidden />Select notes</button>
          </div>

          {activeLinks.length === 0 ? (
            <div className="mt-5 rounded-xl border border-dashed border-[#d5d7dd] bg-white p-8 text-center">
              <p className="text-sm font-medium text-[#333]">No links yet</p>
              <p className="mx-auto mt-1 max-w-sm text-sm leading-relaxed text-[#777]">Pick the notes you want to share and you will get a link to send.</p>
              <button type="button" onClick={() => { setPreselected([]); setPickerOpen(true); }} className="mt-4 inline-flex items-center gap-2 rounded-md bg-[#477bea] px-4 py-2 text-sm font-medium text-white hover:bg-[#3d6ed7]"><Plus className="h-4 w-4" aria-hidden />Select notes</button>
            </div>
          ) : (
            <ul className="mt-5 space-y-2">
              {activeLinks.map((link) => (
                <li key={link.id} className="rounded-xl border border-[#e6e7eb] bg-white p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <button type="button" onClick={() => void toggleLink(link)} aria-expanded={openLinkId === link.id} className="flex min-w-0 flex-1 items-center gap-2 text-left text-sm text-[#333] hover:text-[#477bea]">
                      <ChevronDown className={`h-4 w-4 shrink-0 text-[#9a9aa3] transition-transform ${openLinkId === link.id ? 'rotate-180' : ''}`} aria-hidden />
                      <span className="truncate"><span className="font-medium">{link.noteCount} {link.noteCount === 1 ? 'note' : 'notes'}</span> · made {formatDate(link.createdAt)}</span>
                    </button>
                    <button type="button" onClick={() => void copyLinkFromList(link.token)} className="inline-flex items-center gap-1.5 rounded-md border border-[#dedede] px-3 py-1.5 text-xs hover:border-[#adc3ff] hover:text-[#477bea]">{copiedToken === link.token ? <><Check className="h-3.5 w-3.5" aria-hidden />Copied</> : <><Copy className="h-3.5 w-3.5" aria-hidden />Copy link</>}</button>
                    <Link href={`/s/${link.token}`} className="rounded-md border border-[#dedede] px-3 py-1.5 text-xs hover:border-[#adc3ff] hover:text-[#477bea]">Open</Link>
                    <button type="button" disabled={busy} onClick={() => revoke(link)} className="rounded-md px-3 py-1.5 text-xs text-red-600 hover:bg-red-50 disabled:opacity-50">Turn off</button>
                    <button type="button" disabled={busy} onClick={() => remove(link)} aria-label={`Delete the link made ${formatDate(link.createdAt)}`} title="Delete this link" className="flex h-8 w-8 items-center justify-center rounded-md text-red-600 hover:bg-red-50 disabled:opacity-50"><Trash2 className="h-4 w-4" /></button>
                  </div>
                  <input readOnly value={typeof window === 'undefined' ? '' : shareUrl(link.token)} onFocus={(event) => event.currentTarget.select()} aria-label="Link address" className="mt-3 w-full rounded-md border border-[#ececef] bg-[#fafafb] px-3 py-2 text-xs text-[#555] outline-none focus:border-[#adc3ff]" />
                  {openLinkId === link.id && linkBody(link)}
                </li>
              ))}
            </ul>
          )}

          {revokedLinks.length > 0 && (
            <details className="mt-6">
              <summary className="cursor-pointer text-sm text-[#777] hover:text-[#333]">{revokedLinks.length} turned off</summary>
              <ul className="mt-3 space-y-1.5">
                {revokedLinks.map((link) => (
                  <li key={link.id} className="flex items-center gap-2 text-sm text-[#9a9aa3]">
                    <span className="min-w-0 flex-1 truncate">{link.noteCount} {link.noteCount === 1 ? 'note' : 'notes'} · made {formatDate(link.createdAt)} · turned off {formatDate(link.revokedAt!)}</span>
                    <button type="button" disabled={busy} onClick={() => remove(link)} aria-label={`Delete the link made ${formatDate(link.createdAt)}`} title="Delete this link" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-red-600 hover:bg-red-50 disabled:opacity-50"><Trash2 className="h-4 w-4" /></button>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </section>
      </main>

      {pickerOpen && user && (
        <ShareNotePicker
          userId={user.id}
          initialSelected={preselected}
          onClose={() => { setPickerOpen(false); setPreselected([]); }}
          onCreateLink={async (picked) => { await makeLink(picked).catch(() => { /* Shown in the picker, which stays open with the selection. */ }); }}
          error={error}
        />
      )}
    </div>
  );
}
