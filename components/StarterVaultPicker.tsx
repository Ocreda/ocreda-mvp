'use client';

import { useState } from 'react';
import { Loader as Loader2 } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import type { StarterVault } from '@/lib/starter-vaults';

/**
 * The ready-made vaults someone doesn't have yet, for people already using
 * the app (Dec 30). New people pick one on the welcome page or the empty home.
 */
export default function StarterVaultPicker({ vaults, onAdd, onClose }: {
  vaults: StarterVault[];
  /** Adds the vault. Throws when it could not be added. */
  onAdd: (vault: StarterVault) => Promise<void>;
  onClose: () => void;
}) {
  const [adding, setAdding] = useState<string | null>(null);
  const [error, setError] = useState('');
  const add = async (vault: StarterVault) => {
    if (adding) return;
    setAdding(vault.id); setError('');
    try { await onAdd(vault); onClose(); }
    catch (err) {
      console.error('Could not add a ready-made vault:', err);
      setError(`${vault.name}’s notes could not be added. Please try again.`);
      setAdding(null);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !adding) onClose(); }}>
      <DialogContent className="light w-[calc(100vw-40px)] max-w-[520px] rounded-2xl border-[#e6e7eb] bg-white p-0 text-[#141414] shadow-xl">
        <div className="max-h-[calc(100dvh-64px)] overflow-y-auto p-6">
          <DialogTitle className="pr-8 text-lg font-semibold">Add a vault of famous people’s notes</DialogTitle>
          <DialogDescription className="mt-1 text-sm leading-relaxed text-[#6b6b73]">Its notes come up while you write, next to your own. You can turn that off or remove the vault any time.</DialogDescription>
          {error && <p role="alert" className="mt-4 text-sm text-[#b42318]">{error}</p>}
          <ul className="mt-5 space-y-2.5">
            {vaults.map((vault) => (
              <li key={vault.id}>
                <button type="button" onClick={() => void add(vault)} disabled={Boolean(adding)} aria-busy={adding === vault.id} className="flex w-full items-center gap-3 rounded-[14px] border border-[#e4e4e7] bg-white px-4 py-3 text-left hover:border-[#477bea] hover:bg-[#f7f9ff] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#477bea] disabled:pointer-events-none disabled:opacity-60">
                  <span className="min-w-0 flex-1">
                    <span className="block text-[15px] font-semibold text-[#1b3f88]">{vault.name}</span>
                    <span className="mt-0.5 block text-sm text-[#555]">{vault.description}</span>
                  </span>
                  {adding === vault.id && <Loader2 className="h-5 w-5 shrink-0 animate-spin text-[#477bea]" aria-label="Adding" />}
                </button>
              </li>
            ))}
          </ul>
        </div>
      </DialogContent>
    </Dialog>
  );
}
