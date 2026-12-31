'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import Navigation from '@/components/Navigation';
import SidebarMain from '@/components/SidebarMain';
import LifeGoalProfileSection from '@/components/LifeGoalProfileSection';
import BillingSection from '@/components/BillingSection';
import { useAuth } from '@/lib/auth-context';
import { supabase } from '@/lib/supabase';
import { useTheme, ThemePreference } from '@/lib/theme-context';
import { AiMode, setAiMode, useAiMode } from '@/lib/ai-mode';
import { getNotes } from '@/lib/notes-api';
import { setSampleMode, useSampleMode } from '@/lib/sample-mode';
import { removeSampleNotes } from '@/lib/sample-vault';
import { isAdmin } from '@/lib/admin-usage';
import { useBillingAccess } from '@/lib/billing';
import { deleteAccount } from '@/lib/account';
import Link from 'next/link';
import {
  Camera,
  Check,
  Loader as Loader2,
  LogOut,
  Trash2,
  Calendar,
  FileText,
} from 'lucide-react';
import { format } from 'date-fns';

interface ProfileData {
  full_name: string;
  avatar_url: string | null;
}

interface Stats {
  totalNotes: number;
  createdAt: string;
}

function getInitials(name: string, email: string): string {
  if (name.trim()) {
    return name.trim().split(/\s+/).map((w) => w[0]).join('').toUpperCase().slice(0, 2);
  }
  return (email[0] ?? '?').toUpperCase();
}

export default function ProfilePage() {
  const router = useRouter();
  const { user, signOut } = useAuth();
  const { preference: themePref, setPreference: setThemePref } = useTheme();
  const aiMode = useAiMode();
  const sampleMode = useSampleMode(user?.id);
  const billing = useBillingAccess(user?.id);
  const [removingSamples, setRemovingSamples] = useState(false);
  const [samplesMessage, setSamplesMessage] = useState('');

  const [profile, setProfile] = useState<ProfileData>({ full_name: '', avatar_url: null });
  const [editName, setEditName] = useState('');
  const [nameDirty, setNameDirty] = useState(false);
  const [savingName, setSavingName] = useState(false);
  const [nameSaved, setNameSaved] = useState(false);

  const [showAdminLink, setShowAdminLink] = useState(false);
  useEffect(() => {
    let active = true;
    isAdmin().then((admin) => { if (active) setShowAdminLink(admin); });
    return () => { active = false; };
  }, [user]);

  const [stats, setStats] = useState<Stats | null>(null);
  const [loadingStats, setLoadingStats] = useState(true);

  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [avatarError, setAvatarError] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  const loadProfile = useCallback(async () => {
    if (!user) return;
    const { data } = await supabase
      .from('user_settings')
      .select('full_name, avatar_url')
      .eq('user_id', user.id)
      .maybeSingle();
    const p = { full_name: data?.full_name ?? '', avatar_url: data?.avatar_url ?? null };
    setProfile(p);
    setEditName(p.full_name);
  }, [user]);

  const loadStats = useCallback(async () => {
    if (!user) return;
    setLoadingStats(true);
    try {
      const notes = await getNotes();
      setStats({
        totalNotes: notes.length,
        createdAt: user.created_at,
      });
    } finally {
      setLoadingStats(false);
    }
  }, [user]);

  // The count is of whichever set is showing: the sample notes or your own.
  useEffect(() => { void loadStats(); }, [loadStats, sampleMode]);

  useEffect(() => {
    if (!user) { router.replace('/auth'); return; }
    loadProfile();
  }, [user, loadProfile, router]);

  const chooseSampleMode = (on: boolean) => {
    if (!user || on === sampleMode) return;
    setSamplesMessage('');
    setSampleMode(user.id, on);
    // The vault is copied in and opened from the home page.
    if (on) router.push('/');
  };

  const removeSamples = async () => {
    if (!user) return;
    if (!confirm('Remove all sample notes? This deletes the sample vault and any notes you wrote while exploring it. Your own notes are not touched.')) return;
    setRemovingSamples(true);
    setSamplesMessage('');
    try {
      await removeSampleNotes(user.id);
      setSamplesMessage('Sample notes removed.');
    } catch {
      setSamplesMessage('The sample notes could not be removed. Please try again.');
    } finally {
      setRemovingSamples(false);
    }
  };

  const saveName = async () => {
    if (!user) return;
    setSavingName(true);
    await supabase
      .from('user_settings')
      .upsert({ user_id: user.id, full_name: editName.trim(), updated_at: new Date().toISOString() }, { onConflict: 'user_id' });
    setProfile((p) => ({ ...p, full_name: editName.trim() }));
    setNameDirty(false);
    setSavingName(false);
    setNameSaved(true);
    setTimeout(() => setNameSaved(false), 2000);
  };

  const handleAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !user) return;
    if (file.size > 2 * 1024 * 1024) { setAvatarError('Max 2MB'); return; }
    setAvatarError('');
    setUploadingAvatar(true);
    const ext = file.name.split('.').pop() ?? 'jpg';
    const path = `${user.id}/avatar.${ext}`;
    const { error: upErr } = await supabase.storage.from('avatars').upload(path, file, { upsert: true });
    if (upErr) { setAvatarError('Upload failed'); setUploadingAvatar(false); return; }
    const { data: { publicUrl } } = supabase.storage.from('avatars').getPublicUrl(path);
    const urlWithBust = `${publicUrl}?t=${Date.now()}`;
    await supabase
      .from('user_settings')
      .upsert({ user_id: user.id, avatar_url: urlWithBust, updated_at: new Date().toISOString() }, { onConflict: 'user_id' });
    setProfile((p) => ({ ...p, avatar_url: urlWithBust }));
    setUploadingAvatar(false);
  };

  const handleSignOut = async () => {
    await signOut();
    router.replace('/auth');
  };

  const handleDeleteAccount = async () => {
    if (deleteConfirmText !== 'DELETE' || !user) return;
    setDeletingAccount(true);
    setDeleteError('');
    try {
      await deleteAccount(user.id);
      router.replace('/auth');
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "We couldn't delete your account. Please try again.");
      setDeletingAccount(false);
    }
  };

  if (!user) return null;

  const initials = getInitials(profile.full_name, user.email ?? '');

  return (
    <div className="min-h-screen bg-background">
      <Navigation />
      <SidebarMain>
        <div className="max-w-2xl mx-auto px-4 sm:px-6 pt-4 sm:pt-10 pb-24">

          <div className="mb-8">
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-foreground">Profile</h1>
            <p className="text-sm text-muted-foreground mt-1">Manage your account</p>
          </div>

          <div className="bg-card border border-border rounded-2xl p-6 mb-4 shadow-sm">
            <div className="flex items-start gap-5">
              <div className="relative flex-shrink-0">
                <div className="w-20 h-20 rounded-full overflow-hidden bg-primary/10 flex items-center justify-center ring-2 ring-border">
                  {profile.avatar_url ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img data-clarity-mask="True" src={profile.avatar_url} alt="Avatar" className="w-full h-full object-cover" />
                  ) : (
                    <span data-clarity-mask="True" className="text-2xl font-bold text-primary select-none">{initials}</span>
                  )}
                </div>
                <button
                  onClick={() => fileInputRef.current?.click()}
                  disabled={uploadingAvatar}
                  className="absolute -bottom-1 -right-1 w-7 h-7 rounded-full bg-primary text-white flex items-center justify-center shadow-md hover:bg-primary/90 transition-all disabled:opacity-60"
                  title="Upload photo"
                >
                  {uploadingAvatar ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Camera className="w-3.5 h-3.5" />}
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={handleAvatarUpload}
                />
              </div>

              <div className="flex-1 min-w-0">
                <div className="mb-3">
                  <label className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider block mb-1.5">Full Name</label>
                  <div className="flex items-center gap-2">
                    <input data-clarity-mask="True"
                      value={editName}
                      onChange={(e) => { setEditName(e.target.value); setNameDirty(e.target.value !== profile.full_name); }}
                      placeholder="Your name"
                      className="flex-1 px-3 py-2 text-sm rounded-lg border border-border bg-background focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary transition-all"
                      onKeyDown={(e) => { if (e.key === 'Enter' && nameDirty) saveName(); }}
                    />
                    {nameDirty && (
                      <button
                        onClick={saveName}
                        disabled={savingName}
                        className="flex items-center gap-1 text-xs text-white bg-primary hover:bg-primary/90 px-3 py-2 rounded-lg transition-all disabled:opacity-60 flex-shrink-0"
                      >
                        {savingName ? <Loader2 className="w-3 h-3 animate-spin" /> : <Check className="w-3 h-3" />}
                        Save
                      </button>
                    )}
                    {nameSaved && !nameDirty && (
                      <span className="text-xs text-green-500 flex items-center gap-1 flex-shrink-0">
                        <Check className="w-3 h-3" /> Saved
                      </span>
                    )}
                  </div>
                </div>

                <div>
                  <label className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider block mb-1.5">Email</label>
                  <p data-clarity-mask="True" className="text-sm text-muted-foreground bg-muted/50 px-3 py-2 rounded-lg border border-border/50 truncate">{user.email}</p>
                </div>

                {avatarError && <p className="text-xs text-destructive mt-2">{avatarError}</p>}
              </div>
            </div>
          </div>

          <BillingSection access={billing} />

          <LifeGoalProfileSection key={user.id} userId={user.id} />

          <div className="bg-card border border-border rounded-2xl p-6 mb-4 shadow-sm">
            <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-4">Appearance</h2>
            <div className="flex items-center gap-2">
              {(['light', 'dark', 'auto'] as ThemePreference[]).map((option) => {
                const active = themePref === option;
                return (
                  <button
                    key={option}
                    onClick={() => setThemePref(option)}
                    className={`px-4 py-1.5 rounded-lg text-sm font-medium border transition-all ${
                      active
                        ? 'text-white border-transparent'
                        : 'text-muted-foreground border-border hover:text-foreground hover:border-border/80'
                    }`}
                    style={active ? { backgroundColor: '#487BE9', borderColor: '#487BE9' } : undefined}
                  >
                    {option.charAt(0).toUpperCase() + option.slice(1)}
                  </button>
                );
              })}
            </div>
            <p className="text-[11px] text-muted-foreground/50 mt-3">
              {themePref === 'auto' ? 'Follows your device system preference.' : themePref === 'dark' ? 'Always dark, regardless of device setting.' : 'Always light, regardless of device setting.'}
            </p>
          </div>

          <div className="bg-card border border-border rounded-2xl p-6 mb-4 shadow-sm">
            <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-4">AI mode</h2>
            <div className="flex items-center gap-2" role="radiogroup" aria-label="AI mode">
              {(['basic', 'best'] as AiMode[]).map((option) => {
                const active = aiMode === option;
                return (
                  <button
                    key={option}
                    role="radio"
                    aria-checked={active}
                    onClick={() => setAiMode(option)}
                    className={`px-4 py-1.5 rounded-lg text-sm font-medium border transition-all ${
                      active
                        ? 'text-white border-transparent'
                        : 'text-muted-foreground border-border hover:text-foreground hover:border-border/80'
                    }`}
                    style={active ? { backgroundColor: '#487BE9', borderColor: '#487BE9' } : undefined}
                  >
                    {option === 'basic' ? 'Basic' : 'Best'}
                  </button>
                );
              })}
            </div>
            <p className="text-[11px] text-muted-foreground/50 mt-3">
              {aiMode === 'basic'
                ? 'A much cheaper model, for testing. Related notes and insights will be rougher. Saved on this device.'
                : 'The full model, used by default. Gives the most careful related notes and insights.'}
            </p>
          </div>

          <div className="bg-card border border-border rounded-2xl p-6 mb-4 shadow-sm">
            <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-4">Sample notes</h2>
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-2" role="radiogroup" aria-label="Sample notes">
                {[false, true].map((option) => {
                  const active = sampleMode === option;
                  return (
                    <button
                      key={String(option)}
                      role="radio"
                      aria-checked={active}
                      onClick={() => chooseSampleMode(option)}
                      className={`px-4 py-1.5 rounded-lg text-sm font-medium border transition-all ${
                        active
                          ? 'text-white border-transparent'
                          : 'text-muted-foreground border-border hover:text-foreground hover:border-border/80'
                      }`}
                      style={active ? { backgroundColor: '#487BE9', borderColor: '#487BE9' } : undefined}
                    >
                      {option ? 'On' : 'Off'}
                    </button>
                  );
                })}
              </div>
              <button
                type="button"
                onClick={() => void removeSamples()}
                disabled={removingSamples}
                className="ml-auto flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm text-red-600 hover:bg-red-50 disabled:opacity-50 dark:hover:bg-red-950/30"
              >
                {removingSamples ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                Remove sample notes
              </button>
            </div>
            <p className="text-[11px] text-muted-foreground/50 mt-3">
              {sampleMode
                ? 'You are exploring the sample notes. Your own notes are hidden until you turn this off, and notes you write meanwhile stay with the samples.'
                : 'Explore a sample vault of 68 notes. While it is on, only the samples are shown and searched; your own notes are hidden, not changed.'}
            </p>
            {samplesMessage && <p className="text-xs text-muted-foreground mt-2" role="status">{samplesMessage}</p>}
          </div>

          {showAdminLink && <div className="bg-card border border-border rounded-2xl p-6 mb-4 shadow-sm">
            <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">Admin</h2>
            <Link href="/admin" className="block text-sm font-medium text-[#487BE9] hover:underline">AI usage: spend, requests, and models per person →</Link>
            <Link href="/admin/analytics" className="mt-2 block text-sm font-medium text-[#487BE9] hover:underline">Analytics: who comes back, time in the app, and value →</Link>
          </div>}

          <div className="bg-card border border-border rounded-2xl p-6 mb-4 shadow-sm">
            <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-4">Account Stats</h2>
            {loadingStats ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                {Array.from({ length: 3 }).map((_, i) => (
                  <div key={i} className="h-16 rounded-xl bg-muted animate-pulse" />
                ))}
              </div>
            ) : stats ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                <StatTile icon={FileText} label="Total Notes" value={stats.totalNotes} />
                <StatTile
                  icon={Calendar}
                  label="Member Since"
                  value={format(new Date(stats.createdAt), 'MMM yyyy')}
                  small
                />
              </div>
            ) : null}
          </div>

          <div className="border-t border-border pt-6 mb-4">
            <button
              onClick={handleSignOut}
              className="flex items-center gap-2.5 px-4 py-2.5 rounded-xl text-sm text-muted-foreground hover:text-destructive hover:bg-destructive/10 border border-border hover:border-destructive/20 transition-all"
            >
              <LogOut className="w-4 h-4" />
              Sign Out
            </button>
          </div>

          <div className="pt-2">
            {!showDeleteConfirm ? (
              <button
                onClick={() => setShowDeleteConfirm(true)}
                className="text-xs text-muted-foreground/40 hover:text-destructive/70 transition-colors"
              >
                Delete account
              </button>
            ) : (
              <div className="bg-destructive/5 border border-destructive/20 rounded-xl p-4 space-y-3">
                <p className="text-sm font-medium text-destructive">Delete account permanently?</p>
                <p className="text-xs text-muted-foreground leading-relaxed">
                  This deletes your account, all your notes and your shared links. It can&apos;t be undone. Notes that other people already saved from your links stay with them.
                </p>
                {(billing?.reason === 'subscribed' || billing?.reason === 'past_due') && (
                  <p className="text-xs text-foreground leading-relaxed">
                    <strong>Your subscription ends right away</strong> and you won&apos;t be charged again, but you lose the time you&apos;ve already paid for. To use that time first, cancel your plan in Manage billing instead.
                  </p>
                )}
                <p className="text-xs text-muted-foreground">Type <strong>DELETE</strong> to confirm.</p>
                <input
                  value={deleteConfirmText}
                  onChange={(e) => setDeleteConfirmText(e.target.value)}
                  placeholder="Type DELETE to confirm"
                  aria-label="Type DELETE to confirm"
                  disabled={deletingAccount}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-border bg-background focus:outline-none focus:ring-2 focus:ring-destructive/20 focus:border-destructive/40 transition-all"
                />
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => { setShowDeleteConfirm(false); setDeleteConfirmText(''); setDeleteError(''); }}
                    disabled={deletingAccount}
                    className="text-xs text-muted-foreground hover:text-foreground px-3 py-2 rounded-lg border border-border hover:bg-accent transition-all"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={handleDeleteAccount}
                    disabled={deleteConfirmText !== 'DELETE' || deletingAccount}
                    className="flex items-center gap-1.5 text-xs text-white bg-destructive hover:bg-destructive/90 px-3 py-2 rounded-lg transition-all disabled:opacity-40"
                  >
                    {deletingAccount ? <Loader2 className="w-3 h-3 animate-spin" /> : <Trash2 className="w-3 h-3" />}
                    {deletingAccount ? 'Deleting…' : 'Delete Account'}
                  </button>
                </div>
                {deleteError && <p className="text-xs text-destructive" role="alert">{deleteError}</p>}
              </div>
            )}
          </div>

        </div>
      </SidebarMain>
    </div>
  );
}

function StatTile({
  icon: Icon,
  label,
  value,
  small,
}: {
  icon: React.ElementType;
  label: string;
  value: string | number;
  small?: boolean;
}) {
  return (
    <div className="bg-muted/40 rounded-xl px-4 py-3 border border-border/50">
      <div className="flex items-center gap-1.5 mb-1.5">
        <Icon className="w-3.5 h-3.5 text-muted-foreground/50" />
        <span className="text-[10px] font-medium text-muted-foreground uppercase tracking-wider">{label}</span>
      </div>
      <p className={`font-bold leading-none ${small ? 'text-base' : 'text-xl'} text-foreground`}>
        {value}
      </p>
    </div>
  );
}
