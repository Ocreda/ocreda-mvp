'use client';

import { useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, ChevronRight, Library, Upload } from 'lucide-react';
import { useAuth } from '@/lib/auth-context';
import { EMPTY_LIFE_GOAL_ANSWERS } from '@/lib/life-goal-profile';
import { pendingAnswers, rememberStart, type StartChoice } from '@/lib/onboarding-start';
import { clearPendingShare } from '@/lib/sharing-api';
import { STARTER_VAULTS } from '@/lib/starter-vaults';
import { TRIAL_DAYS } from '@/lib/pricing';
import { IS_LOCAL_MODE } from '@/dev/local-mode';  // DEV-LOCAL-MODE
import HowItWorks from './HowItWorks';
import LifeGoalForm from './LifeGoalForm';
import SiteFooter from './SiteFooter';
import WelcomeExamples from './WelcomeExamples';

/**
 * What ocreda.com shows someone who is not signed in (PDF item 2, flow 1):
 * what Ocreda does, a way to start that is not an empty app, two questions,
 * and only then signing in. There is no way to start without notes (Dec 30).
 */

/** The steps after the page itself, as kept in the browser's history. */
type Step = 'vaults' | 'questions';

const SCROLL_MS = 1000;

/** Slides down to an element, slower than the browser's own smooth scrolling. Scrolling by hand stops it. */
function slideTo(element: HTMLElement): void {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { element.scrollIntoView(); return; }
  const from = window.scrollY;
  const margin = parseFloat(getComputedStyle(element).scrollMarginTop) || 0;
  const to = Math.min(from + element.getBoundingClientRect().top - margin, document.documentElement.scrollHeight - window.innerHeight);
  let stopped = false;
  const stop = () => { stopped = true; };
  const events = ['wheel', 'touchstart', 'keydown', 'mousedown'] as const;
  events.forEach((name) => window.addEventListener(name, stop, { passive: true, once: true }));
  let start: number | null = null;
  const step = (now: number) => {
    start ??= now;
    const progress = Math.min((now - start) / SCROLL_MS, 1);
    // Eases in and out.
    const eased = progress < 0.5 ? 4 * progress ** 3 : 1 - (-2 * progress + 2) ** 3 / 2;
    if (!stopped) window.scrollTo(0, from + (to - from) * eased);
    if (!stopped && progress < 1) requestAnimationFrame(step);
    else events.forEach((name) => window.removeEventListener(name, stop));
  };
  requestAnimationFrame(step);
}

function StartCard({ icon, title, tag, text, onClick }: { icon: React.ReactNode; title: string; tag?: string; text: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="group flex w-full items-center gap-4 rounded-xl border border-[#e6e7eb] bg-white p-5 text-left shadow-sm transition hover:border-[#8fb1ff] hover:shadow focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#477bea]">
      <span aria-hidden className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#eef2ff] text-sm font-semibold text-[#3d6ed7]">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-base font-semibold text-[#222]">{title}{tag && <span className="rounded-full bg-[#e3f4e8] px-2 py-0.5 text-xs font-medium text-[#1f6b3a]">{tag}</span>}</span>
        <span className="mt-1 block text-sm leading-relaxed text-[#6b6b73]">{text}</span>
      </span>
      <ChevronRight aria-hidden className="h-4 w-4 shrink-0 text-[#a9a9b2] group-hover:text-[#477bea]" />
    </button>
  );
}

const initials = (name: string) => name.split(/\s+/).slice(0, 2).map((word) => word[0]).join('').toUpperCase();

export default function Welcome() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [choice, setChoice] = useState<StartChoice | null>(null);
  const [step, setStep] = useState<Step | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const startRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (IS_LOCAL_MODE) return;  // DEV-LOCAL-MODE: always signed in there, and this page still has to be seen
    if (!loading && user) router.replace('/');
  }, [loading, router, user]);

  // Each step has its own place in the browser's history, so Back returns to the one before.
  useEffect(() => {
    const onBack = (event: PopStateEvent) => {
      const wanted = (event.state as { welcomeStep?: unknown } | null)?.welcomeStep;
      setStep(wanted === 'vaults' || wanted === 'questions' ? wanted : null);
    };
    window.addEventListener('popstate', onBack);
    return () => window.removeEventListener('popstate', onBack);
  }, []);
  const cameFrom = useRef<Step | null>(null);
  useEffect(() => {
    if (step) { window.scrollTo(0, 0); headingRef.current?.focus({ preventScroll: true }); }
    else if (cameFrom.current) startRef.current?.scrollIntoView();
    cameFrom.current = step;
  }, [step]);

  const goTo = (next: Step) => {
    window.history.pushState({ ...window.history.state, welcomeStep: next }, '');
    setStep(next);
  };
  const choose = (next: StartChoice) => { setChoice(next); goTo('questions'); };
  const back = <button type="button" onClick={() => window.history.back()} className="-ml-2 inline-flex min-h-[40px] items-center gap-1.5 rounded-md px-2 text-sm font-medium text-[#477bea] hover:bg-[#eef2ff]"><ArrowLeft className="h-4 w-4" aria-hidden />Back</button>;

  return (
    <div className="light flex min-h-[100dvh] flex-col bg-[#fafafb] text-[#252525]">
      <header className="border-b border-[#ececef] bg-white">
        <div className="mx-auto flex h-14 max-w-4xl items-center justify-between px-5">
          <span className="flex items-center gap-2 text-sm font-semibold text-[#222]"><Image src="/ocreda-logo.png" alt="" width={24} height={24} className="object-contain" />Ocreda</span>
          <Link href="/auth" className="rounded-md border border-[#dedede] bg-white px-3 py-1.5 text-sm hover:border-[#adc3ff] hover:text-[#477bea]">Sign in</Link>
        </div>
      </header>

      {step === 'vaults' ? (
        <main className="mx-auto w-full max-w-4xl flex-1 px-5 pb-20 pt-8">
          {back}
          <h1 ref={headingRef} tabIndex={-1} className="mt-4 text-2xl font-semibold tracking-tight text-[#222] outline-none">Whose notes do you want to start with?</h1>
          <p className="mt-2 text-sm leading-relaxed text-[#6b6b73]">Pick one. Their notes come up while you write, and you can add your own anytime.</p>
          <div className="mt-6 grid gap-3 sm:grid-cols-2">
            {STARTER_VAULTS.map((vault) => <StartCard key={vault.id} icon={initials(vault.name)} title={vault.name} text={vault.description} onClick={() => choose({ kind: 'vault', vaultId: vault.id })} />)}
          </div>
        </main>
      ) : step === 'questions' && choice ? (
        <main className="mx-auto w-full max-w-lg flex-1 px-5 pb-20 pt-8">
          {back}
          <h1 ref={headingRef} tabIndex={-1} className="mt-4 text-2xl font-semibold tracking-tight text-[#222] outline-none">What matters to you?</h1>
          <p className="mb-6 mt-2 text-sm leading-relaxed text-[#6b6b73]">Ocreda uses this to find the notes that matter to you. You can change it in Profile anytime. Next, you sign in.</p>
          <LifeGoalForm required submitLabel="Continue" initial={pendingAnswers() ?? EMPTY_LIFE_GOAL_ANSWERS} onSave={async (answers) => {
            rememberStart(choice, answers);
            clearPendingShare();
            router.push('/auth');
          }} />
        </main>
      ) : (
        <main className="w-full flex-1 pb-20">
          <div className="mx-auto max-w-4xl px-5">
            <section className="mx-auto max-w-2xl pb-10 pt-12 text-center sm:pt-16">
              <h1 className="text-balance text-[32px] font-semibold leading-[1.15] tracking-[-0.02em] text-[#1d1d20] sm:text-[44px]">The notes app that reminds you what you already know</h1>
              <p className="mx-auto mt-4 max-w-xl text-base leading-relaxed text-[#5d5d66] sm:text-lg">While you write, Ocreda finds your older notes on the same thing and shows you what they add, what they solve and where you disagreed with yourself. You never have to search.</p>
              <a href="#start" onClick={(event) => { if (!startRef.current) return; event.preventDefault(); slideTo(startRef.current); startRef.current.focus({ preventScroll: true }); }} className="mt-16 inline-flex h-11 items-center rounded-md bg-[#477bea] px-6 text-[15px] font-medium text-white hover:bg-[#3d6ed7] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#477bea] focus-visible:ring-offset-2">Choose how to start</a>
              <p className="mt-3 text-sm text-[#6b6b73]">Free for {TRIAL_DAYS} days. No card needed.</p>
            </section>
            <WelcomeExamples />
            <section aria-labelledby="how" className="mt-14">
              <h2 id="how" className="mb-5 text-xl font-semibold text-[#222]">How it works</h2>
              <HowItWorks />
            </section>
            <section aria-labelledby="start" className="mt-14">
              <h2 id="start" ref={startRef} tabIndex={-1} className="scroll-mt-6 text-xl font-semibold text-[#222] outline-none">Choose how to start</h2>
              <p className="mt-1 text-sm leading-relaxed text-[#6b6b73]">Ocreda works best with notes to draw on, so begin with someone else’s or bring your own.</p>
              <div className="mt-5 grid gap-3 sm:grid-cols-2">
                <StartCard icon={<Library className="h-5 w-5" />} title="Try it with vaults of famous people’s notes" tag="Recommended" text="Pick a person, like Marcus Aurelius or Benjamin Franklin, and see their notes come up while you write." onClick={() => goTo('vaults')} />
                <StartCard icon={<Upload className="h-5 w-5" />} title="Import your notes" text="PDF, Markdown, TXT, CSV, JSON, XML, or photos of notes (JPG, PNG, WebP, BMP)." onClick={() => choose({ kind: 'import' })} />
              </div>
            </section>
          </div>
        </main>
      )}
      <SiteFooter />
    </div>
  );
}
