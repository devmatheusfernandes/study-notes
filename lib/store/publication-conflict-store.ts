"use client";

import { create } from "zustand";

export type PublicationConflictChoice = "update" | "keep" | "cancel";

export interface PublicationConflict {
  title: string;
  copies: number;
}

interface PublicationConflictState {
  /** Kept after answering so the Vault's closing animation still has its text. */
  conflict: PublicationConflict | null;
  resolver: ((choice: PublicationConflictChoice) => void) | null;
  ask: (conflict: PublicationConflict) => Promise<PublicationConflictChoice>;
  answer: (choice: PublicationConflictChoice) => void;
}

/** Questions are asked one at a time — an upload and a download can both be waiting. */
let queue: Promise<unknown> = Promise.resolve();

/**
 * "You already have this publication" — asked from `useFileUpload`, which is
 * used by components that can unmount mid-upload, so the question is rendered
 * by one host in the (app) layout (publication-conflict-host.tsx).
 */
export const usePublicationConflictStore = create<PublicationConflictState>((set, get) => ({
  conflict: null,
  resolver: null,
  ask: (conflict) => {
    const next = queue.then(
      () => new Promise<PublicationConflictChoice>((resolve) => set({ conflict, resolver: resolve }))
    );
    queue = next;
    return next;
  },
  answer: (choice) => {
    const { resolver } = get();
    if (!resolver) return;
    set({ resolver: null });
    resolver(choice);
  },
}));
