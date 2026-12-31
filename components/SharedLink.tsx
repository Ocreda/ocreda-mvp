'use client';

import SiteFooter from '@/components/SiteFooter';
import HowItWorks from '@/components/HowItWorks';
import { useIsNewPerson } from '@/components/LifeGoalOnboarding';
import { askFirstThought, firstThoughtDue } from '@/lib/onboarding-start';
import Image from 'next/image';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { ArrowLeft, Check, ChevronRight, Loader as Loader2, Lock } from 'lucide-react';
import { useAuth } from '@/lib/auth-context';
import { previewNoteText } from '@/lib/note-markdown';
import { acceptSharedLink, clearPendingShare, getSharedLink, recordShareLinkView, rememberPendingShare, rememberPendingTopic, describeUpdate, SharedLinkView, SharedNote, SharedTopic, takePendingTopic, topicsOf } from '@/lib/sharing-api';
import { track } from '@/lib/analytics';
import { IS_LOCAL_MODE } from '@/dev/local-mode';  // DEV-LOCAL-MODE

/**
 * The page a share link opens: who shared, and the Topics their notes are in.
 * Without an account it also says how Ocreda works, and opening a Topic asks
 * the visitor to sign in. Signed in, a Topic opens to its notes, and one
 * button adds them all to your own (PDF item 4, Dec 21). For someone who just
 * signed up here they are added without asking, so their app is not empty
 * (Dec 28).
 */

function bodyOf(note: SharedNote): string {
  return (note.text ?? '').trim().split('\n').slice(1).join('\n').trim();
}

function Avatar({ name, url }: { name: string; url: string | null }) {
  if (url) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img data-clarity-mask="True" src={url} alt="" className="h-12 w-12 rounded-full object-cover" />;
  }
  return <div data-clarity-mask="True" aria-hidden className="flex h-12 w-12 items-center justify-center rounded-full bg-[#bd315c] text-lg font-medium text-white">{name.trim().charAt(0).toUpperCase() || '?'}</div>;
}

/** Marks what was shared since the viewer joined and is not theirs yet. */
function ChangeTag({ children }: { children: React.ReactNode }) {
  return <span className="ml-2 inline-block whitespace-nowrap rounded-full bg-[#e7eeff] px-2 py-0.5 align-middle text-xs font-medium text-[#2f5fd0]">{children}</span>;
}

function NoteCard({ note }: { note: SharedNote }) {
  const [open, setOpen] = useState(false);
  const body = bodyOf(note);
  const long = body.length > 420;
  return (
    <article data-clarity-mask="True" className="rounded-xl border border-[#e6e7eb] bg-white p-5 shadow-sm">
      <h3 className="text-base font-semibold text-[#222]">{note.title || 'Untitled note'}{note.change && <ChangeTag>{note.change === 'new' ? 'New' : 'New version'}</ChangeTag>}</h3>
      {body && <p className={`mt-2 whitespace-pre-wrap text-sm leading-relaxed text-[#555] ${long && !open ? 'line-clamp-6' : ''}`}>{previewNoteText(body)}</p>}
      {long && <button type="button" onClick={() => setOpen((value) => !value)} className="mt-2 text-sm font-medium text-[#477bea] hover:underline">{open ? 'Show less' : 'Read the whole note'}</button>}
    </article>
  );
}

/** A Topic's name on this page. A link with no Topics at all is just its notes. */
function topicLabel(topic: SharedTopic, only: boolean): string {
  return topic.name ?? (only ? 'Shared notes' : 'Other notes');
}

function TopicCard({ label, count, fresh, locked, onOpen }: { label: string; count: number; /** How many of its notes the viewer has not accepted yet. */ fresh: number; locked: boolean; onOpen: () => void }) {
  return (
    <button data-clarity-mask="True" type="button" onClick={onOpen} className="group flex w-full items-center gap-3 rounded-xl border border-[#e6e7eb] bg-white p-5 text-left shadow-sm transition hover:border-[#8fb1ff] hover:shadow focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#477bea]">
      <span className="min-w-0 flex-1">
        <span className="block break-words text-base font-semibold text-[#222]">{label}{fresh > 0 && <ChangeTag>{fresh} new</ChangeTag>}</span>
        <span className="mt-0.5 block text-sm text-[#777]">{count} {count === 1 ? 'note' : 'notes'}{locked && <span className="sr-only">, sign in to open</span>}</span>
      </span>
      {locked ? <Lock className="h-4 w-4 shrink-0 text-[#a9a9b2] group-hover:text-[#477bea]" aria-hidden /> : <ChevronRight className="h-4 w-4 shrink-0 text-[#a9a9b2] group-hover:text-[#477bea]" aria-hidden />}
    </button>
  );
}

export default function SharedLink({ token }: { token: string }) {
  const { user, loading: authLoading } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();
  // Local development has one account that is always signed in; ?as=visitor shows the signed-out page.
  const asVisitor = IS_LOCAL_MODE && searchParams.get('as') === 'visitor';  // DEV-LOCAL-MODE
  const signedIn = Boolean(user) && !asVisitor;

  const [view, setView] = useState<SharedLinkView | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'missing' | 'error'>('loading');
  const [copying, setCopying] = useState(false);
  // The viewer's vault for this person and how this link compares with it, kept current after accepting.
  const [vault, setVault] = useState<SharedLinkView['vault']>(null);
  const [error, setError] = useState('');
  const isNewPerson = useIsNewPerson();

  useEffect(() => {
    if (authLoading) return;
    let current = true;
    setState('loading');
    getSharedLink(token, asVisitor)
      .then((loaded) => {
        if (!current) return;
        setView(loaded);
        setVault(loaded?.vault ?? null);
        setState(loaded ? 'ready' : 'missing');
      })
      .catch(() => { if (current) setState('error'); });
    return () => { current = false; };
    // Reloads when the visitor signs in, which unlocks the rest of the notes.
  }, [asVisitor, authLoading, token, user?.id]);

  // One view per visit to the link, counted whether or not they are signed in.
  const viewed = useRef(false);
  useEffect(() => {
    if (state !== 'ready' || !view || view.isOwner || viewed.current) return;
    viewed.current = true;
    recordShareLinkView(token);
  }, [state, token, view]);

  // Back from signing up: the link has done its job of bringing them here.
  useEffect(() => { if (signedIn) clearPendingShare(); }, [signedIn]);

  // The open Topic, by its place in the list. It is kept in the browser's
  // history too, so Back returns to the Topics and not off the page.
  const [openTopic, setOpenTopic] = useState<number | null>(null);
  const topics = useMemo(() => topicsOf(view?.notes ?? []), [view]);
  useEffect(() => {
    const onBack = (event: PopStateEvent) => {
      const index = (event.state as { sharedTopic?: unknown } | null)?.sharedTopic;
      setOpenTopic(typeof index === 'number' ? index : null);
    };
    window.addEventListener('popstate', onBack);
    return () => window.removeEventListener('popstate', onBack);
  }, []);

  const signUp = () => {
    rememberPendingShare(token);
    router.push('/auth');
  };

  const showTopic = (index: number) => {
    window.history.pushState({ ...window.history.state, sharedTopic: index }, '');
    setOpenTopic(index);
    window.scrollTo(0, 0);
  };
  const tryTopic = (index: number) => {
    if (signedIn) { showTopic(index); return; }
    rememberPendingTopic(token, topics[index].name);
    signUp();
  };

  // Back from signing in to open a Topic: open it.
  useEffect(() => {
    if (!signedIn || state !== 'ready' || !topics.length) return;
    const wanted = takePendingTopic(token);
    if (wanted === undefined || topics.length < 2) return;
    const index = topics.findIndex((topic) => topic.name === wanted);
    if (index >= 0) showTopic(index);
  }, [signedIn, state, token, topics]);

  const addToMyNotes = async () => {
    setCopying(true); setError('');
    try {
      const accepted = await acceptSharedLink(token);
      track('shared_notes_added', { notes: accepted.added + accepted.updated, updated: accepted.updated, status: accepted.status });
      setVault({ name: accepted.vaultName, joined: true, status: 'current' });
      setView((current) => current && { ...current, notes: current.notes.map((note) => ({ ...note, change: null })) });
      return true;
    }
    catch (err) { setError(err instanceof Error && err.message ? err.message : 'These notes could not be added. Please try again.'); return false; }
    finally { setCopying(false); }
  };

  // Added without asking for someone who just signed up from this link, who
  // stays to read. If adding fails, the button below is still there.
  const autoAdded = useRef(false);
  useEffect(() => {
    if (!signedIn || !user || state !== 'ready' || !view || view.isOwner || autoAdded.current) return;
    if (!isNewPerson) return;
    autoAdded.current = true;
    if (view.vault?.status === 'current') return;
    void addToMyNotes().then((added) => { if (added) askFirstThought(user.id, false); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isNewPerson, signedIn, state, token, view]);

  if (authLoading || state === 'loading') {
    return <div className="flex min-h-[100dvh] items-center justify-center bg-white"><Loader2 className="h-7 w-7 animate-spin text-[#477bea]" /></div>;
  }

  if (state !== 'ready' || !view) {
    return (
      <div className="flex min-h-[100dvh] items-center justify-center bg-white px-5 text-center">
        <div className="max-w-sm">
          <Image src="/ocreda-logo.png" alt="Ocreda" width={44} height={44} className="mx-auto object-contain" />
          <h1 className="mt-5 text-xl font-semibold text-[#222]">{state === 'error' ? 'This link could not be opened' : 'This link is no longer shared'}</h1>
          <p className="mt-2 text-sm leading-relaxed text-[#777]">{state === 'error' ? 'Check your connection and try again.' : 'The person who shared it has turned it off, or the address is incomplete.'}</p>
          <Link href="/" className="mt-6 inline-block rounded-md bg-[#477bea] px-4 py-2 text-sm font-medium text-white hover:bg-[#3d6ed7]">Go to Ocreda</Link>
        </div>
      </div>
    );
  }

  const total = view.notes.length;
  const noteWord = total === 1 ? 'note' : 'notes';
  const newCount = view.notes.filter((note) => note.change === 'new').length;
  const updatedCount = view.notes.filter((note) => note.change === 'updated').length;
  const named = topics.filter((topic) => topic.name !== null).length;
  // One Topic has nothing to choose between, so signed in it is open already.
  const shown = !signedIn ? null : topics.length === 1 ? topics[0] : openTopic === null ? null : topics[openTopic] ?? null;

  return (
    <div className="flex min-h-[100dvh] flex-col bg-[#fafafb] text-[#252525]">
      <header className="sticky top-0 z-10 border-b border-[#ececef] bg-white/95 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-3xl items-center justify-between px-4">
          <Link href="/" className="flex items-center gap-2 text-sm font-semibold text-[#222]"><Image src="/ocreda-logo.png" alt="" width={24} height={24} className="object-contain" />Ocreda</Link>
          {signedIn
            ? <Link href="/" className="rounded-md border border-[#dedede] bg-white px-3 py-1.5 text-sm hover:border-[#adc3ff] hover:text-[#477bea]">My notes</Link>
            : <button type="button" onClick={signUp} className="rounded-md bg-[#477bea] px-3 py-1.5 text-sm font-medium text-white hover:bg-[#3d6ed7]">Sign up free</button>}
        </div>
      </header>

      <main className="mx-auto w-full max-w-3xl flex-1 px-4 pb-24 pt-8">
        <section className="flex items-center gap-4">
          <Avatar name={view.sharerName} url={view.sharerAvatarUrl} />
          <div>
            <h1 data-clarity-mask="True" className="text-xl font-semibold text-[#222] sm:text-2xl">{view.sharerName} shared {named ? `${named} ${named === 1 ? 'topic' : 'topics'}` : `${total} ${noteWord}`} with you</h1>
            <p className="mt-0.5 text-sm text-[#777]">{named ? `${total} ${noteWord} from their Ocreda` : 'From their notes on Ocreda'}</p>
          </div>
        </section>

        {signedIn && (
          <section className="mt-6 rounded-xl border border-[#cfdcff] bg-[#f3f6ff] p-4 sm:flex sm:items-center sm:justify-between sm:gap-4">
            {view.isOwner ? (
              <>
                <p className="text-sm text-[#333]">This is your own link. People you send it to see the Topics, and sign in to read the notes.</p>
                <Link href="/sharing" className="mt-3 inline-block shrink-0 rounded-md border border-[#adc3ff] bg-white px-4 py-2 text-sm font-medium text-[#477bea] hover:bg-[#f5f7fb] sm:mt-0">Manage sharing</Link>
              </>
            ) : vault?.status === 'current' ? (
              <>
                <p data-clarity-mask="True" className="flex items-center gap-2 text-sm text-[#333]"><Check className="h-4 w-4 shrink-0 text-[#2e9a5b]" aria-hidden /><span>These notes are in your “{vault.name}” vault, under Shared with me. Ocreda will bring them up while you write.</span></p>
                <Link href="/" className="mt-3 inline-block shrink-0 rounded-md bg-[#477bea] px-4 py-2 text-sm font-medium text-white hover:bg-[#3d6ed7] sm:mt-0">{user && firstThoughtDue(user.id, false) ? 'Try it now' : 'Open my notes'}</Link>
              </>
            ) : (
              <>
                <p data-clarity-mask="True" className="text-sm text-[#333]">{vault?.joined
                  ? <>{view.sharerName} shared {describeUpdate(newCount, updatedCount)} since you joined.{updatedCount > 0 && ` A new version takes the place of the one you have.`} The rest of your “{vault.name}” vault stays as it is.</>
                  : vault ? <>Add these {noteWord} to your “{vault.name}” vault. What is already there stays.</>
                  : <>Add these {noteWord} to your Ocreda, in a vault of {view.sharerName}’s own. They stay as {view.sharerName} wrote them, and show up alongside what you write.</>}</p>
                <button type="button" disabled={copying} onClick={() => void addToMyNotes()} className="mt-3 inline-flex shrink-0 items-center gap-2 rounded-md bg-[#477bea] px-4 py-2 text-sm font-medium text-white hover:bg-[#3d6ed7] disabled:cursor-wait disabled:opacity-60 sm:mt-0">
                  {copying && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}{vault?.joined ? (newCount ? `Add ${newCount + updatedCount === 1 ? 'it' : 'them'} to my Ocreda` : `Update ${updatedCount === 1 ? 'it' : 'them'}`) : `Add ${total === 1 ? 'this note' : `all ${total} notes`} to my Ocreda`}
                </button>
              </>
            )}
          </section>
        )}
        {error && <p role="alert" className="mt-3 text-sm text-red-600">{error}</p>}

        {!signedIn && (
          <section className="mt-6 rounded-xl border border-[#e6e7eb] bg-white p-5" aria-labelledby="how-ocreda-works">
            <h2 id="how-ocreda-works" className="text-sm font-semibold text-[#222]">How Ocreda works</h2>
            <p className="mt-1 text-sm text-[#777]">You don’t look for your notes. They come to you.</p>
            <div className="mt-4"><HowItWorks /></div>
          </section>
        )}

        {shown ? (
          <section className="mt-8" aria-label={topicLabel(shown, topics.length === 1)}>
            {topics.length > 1 && <button type="button" onClick={() => window.history.back()} className="-ml-2 mb-3 inline-flex min-h-[40px] items-center gap-1.5 rounded-md px-2 text-sm font-medium text-[#477bea] hover:bg-[#eef2ff]"><ArrowLeft className="h-4 w-4" aria-hidden />All topics</button>}
            {(topics.length > 1 || shown.name !== null) && <h2 data-clarity-mask="True" className="mb-3 break-words text-lg font-semibold text-[#222]">{topicLabel(shown, topics.length === 1)} <span className="text-sm font-normal text-[#777]">· {shown.notes.length} {shown.notes.length === 1 ? 'note' : 'notes'}</span></h2>}
            <div className="space-y-3">{shown.notes.map((note) => <NoteCard key={note.position} note={note} />)}</div>
          </section>
        ) : (
          <section className="mt-8" aria-labelledby="shared-topics">
            <h2 id="shared-topics" className="text-sm font-semibold text-[#222]">{named ? 'Topics' : 'Notes'}</h2>
            {!signedIn && <p className="mt-1 text-sm text-[#777]">{topics.length === 1 ? 'Open it' : 'Open one'} to sign in and read the notes. It’s free.</p>}
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              {topics.map((topic, index) => <TopicCard key={topic.name ?? ''} label={topicLabel(topic, topics.length === 1)} count={topic.notes.length} fresh={topic.notes.filter((note) => note.change).length} locked={!signedIn} onOpen={() => tryTopic(index)} />)}
            </div>
          </section>
        )}

        {!signedIn && (
          <section className="mt-6 rounded-xl border border-[#cfdcff] bg-[#f3f6ff] p-6 text-center">
            <h2 data-clarity-mask="True" className="text-lg font-semibold text-[#222]">Read what {view.sharerName} shared</h2>
            <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-[#555]">Sign up free to read {total === 1 ? 'it' : `all ${total} notes`}, add {total === 1 ? 'it' : 'them'} to your own, and see how {total === 1 ? 'it connects' : 'they connect'} to what you write.</p>
            <button type="button" onClick={signUp} className="mt-4 rounded-md bg-[#477bea] px-5 py-2.5 text-sm font-medium text-white hover:bg-[#3d6ed7]">Sign up free</button>
          </section>
        )}
      </main>
      {/* This page is light in every theme. */}
      <div className="light"><SiteFooter /></div>
    </div>
  );
}
