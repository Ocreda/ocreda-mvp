import type { LifeGoalAnswers } from './life-goal-profile';
import { workspaceScope } from './sample-mode';

/**
 * What a visitor chose on the welcome page. They sign in last, so it waits in
 * this browser until they have an account. If the emailed sign-in link opens
 * in another browser, it is not there: the questions are asked again after
 * signing in, and the empty app offers the same choices.
 */
export type StartChoice = { kind: 'vault'; vaultId: string } | { kind: 'import' };
type PendingStart = { choice: StartChoice | null; answers: LifeGoalAnswers | null; savedAt: number };

const KEY = 'ocreda-pending-start';
/** Someone else may use this browser later. */
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

function read(): PendingStart | null {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as PendingStart | null;
    if (!saved) return null;
    if (!(Date.now() - saved.savedAt < MAX_AGE_MS)) { localStorage.removeItem(KEY); return null; }
    return saved;
  } catch { return null; }
}

function write(next: Omit<PendingStart, 'savedAt'>): void {
  try {
    if (!next.choice && !next.answers) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, JSON.stringify({ ...next, savedAt: Date.now() }));
  } catch { /* Storage is off: they are asked again after signing in. */ }
}

export function rememberStart(choice: StartChoice, answers: LifeGoalAnswers | null): void {
  write({ choice, answers });
}

export function hasPendingStart(): boolean {
  return Boolean(read()?.choice);
}

export function pendingAnswers(): LifeGoalAnswers | null {
  return read()?.answers ?? null;
}

export function clearPendingAnswers(): void {
  write({ choice: read()?.choice ?? null, answers: null });
}

/** The choice, once: reading it clears it. */
export function takeStartChoice(): StartChoice | null {
  const saved = read();
  const choice = saved?.choice ?? null;
  if (!choice) return null;
  write({ choice: null, answers: saved?.answers ?? null });
  return choice;
}

/**
 * Onboarding ends by asking what is on their mind and searching the answer.
 * This remembers, for one workspace (their own or the samples), that the
 * question is still to come, until they answer or pass. `vaultId` is the
 * starter vault they start with, if any.
 */
const firstThoughtKey = (userId: string, sample: boolean) => `ocreda-first-thought:${workspaceScope(userId, sample)}`;

export function askFirstThought(userId: string, sample: boolean, vaultId = ''): void {
  try { localStorage.setItem(firstThoughtKey(userId, sample), JSON.stringify({ vaultId })); } catch { /* Storage is off: they go straight to the app. */ }
}

export function firstThoughtDue(userId: string, sample: boolean): { vaultId: string } | null {
  try { return JSON.parse(localStorage.getItem(firstThoughtKey(userId, sample)) ?? 'null') as { vaultId: string } | null; }
  catch { return null; }
}

export function firstThoughtDone(userId: string, sample: boolean): void {
  try { localStorage.removeItem(firstThoughtKey(userId, sample)); } catch { /* Nothing was stored. */ }
}
