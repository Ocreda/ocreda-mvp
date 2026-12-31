import type { User } from '@supabase/supabase-js';
import { supabase } from './supabase';
import { IS_LOCAL_MODE } from '@/dev/local-mode';  // DEV-LOCAL-MODE

/**
 * The latest change to the Terms or Privacy Notice worth telling people about.
 *
 * When a policy changes, update both lines in the same commit as the new text:
 *   - `date`: the day it goes live (YYYY-MM-DD). A new date is what makes the
 *     notice appear again for everyone, so for two changes in one day use the
 *     next day's date. Accounts created on or after it never see the notice:
 *     they signed up to the new text.
 *   - `summary`: what changed, in one plain sentence.
 * Leave both alone for typo fixes, or everyone is notified for nothing.
 */
export const LATEST_POLICY_UPDATE = {
  date: '2026-12-28',
  summary: 'What’s new: a yearly plan, how sharing works, which AI providers process your notes, and how we tell you about changes.',
};

/** On the sign-in account, so closing the notice on one device closes it on all. */
const METADATA_KEY = 'policy_update_seen';
const browserKey = (userId: string) => `ocreda-policy-update-seen:${userId}`;

const covers = (seen: unknown) => typeof seen === 'string' && seen >= LATEST_POLICY_UPDATE.date;

/** Whether this person still has to be told about the latest change. */
export async function policyNoticeDue(user: User): Promise<boolean> {
  if (Date.parse(user.created_at) >= Date.parse(LATEST_POLICY_UPDATE.date)) return false;
  if (covers(user.user_metadata?.[METADATA_KEY])) return false;
  try { if (covers(localStorage.getItem(browserKey(user.id)))) return false; } catch { /* Storage is off. */ }
  if (IS_LOCAL_MODE) return true;  // DEV-LOCAL-MODE
  // The signed-in copy can be an hour old: ask whether another device closed it.
  const { data } = await supabase.auth.getUser();
  return !covers(data.user?.user_metadata?.[METADATA_KEY]);
}

/** Remembers the notice was closed. If saving to the account fails, this browser still remembers. */
export async function markPolicyNoticeSeen(userId: string): Promise<void> {
  try { localStorage.setItem(browserKey(userId), LATEST_POLICY_UPDATE.date); } catch { /* Storage is off. */ }
  if (IS_LOCAL_MODE) return;  // DEV-LOCAL-MODE
  await supabase.auth.updateUser({ data: { [METADATA_KEY]: LATEST_POLICY_UPDATE.date } });
}
