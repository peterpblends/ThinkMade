import type { BookClaim, BookVerification, Embedder, LlmClient, ObjectStorage, SttEngine, TtsEngine } from '@thinkmade/ai';
import type { Db, ModelStage } from '@thinkmade/db';
import type { ListenerNotice } from '@thinkmade/notify';

export interface WorkerDeps {
  db: Db;
  /** Language model for a pipeline stage, chosen by the admin model configuration. */
  llm: (stage: ModelStage) => Promise<LlmClient>;
  tts: TtsEngine;
  /** Speech-to-text for video soundtracks; null when no service is configured. */
  stt?: SttEngine | null;
  /** For search vectors of public series. */
  embedder?: Embedder;
  /** Emails administrators; resolves true only if a message was actually sent. */
  notifyAdmins?: (subject: string, text: string) => Promise<boolean>;
  /** Tells a listener their podcast is ready (their devices, and email if they asked). Never throws. */
  notifyListener?: (notice: ListenerNotice) => Promise<unknown>;
  storage: ObjectStorage;
  verifyBook: (claim: BookClaim) => Promise<BookVerification>;
  /** What a verified book is about (catalogue descriptions, Wikipedia); empty when unknown. */
  describeBook?: (book: { title: string; authors: string[]; googleBooksId?: string; openLibraryId?: string; isbn13?: string }) => Promise<string>;
  workDir: string;
  workerId: string;
  leaseSeconds?: number;
  /** How often a running job checks whether it was cancelled (milliseconds). */
  cancelPollMs?: number;
  /** Pause before a step that errored is started over (milliseconds; doubles each time). */
  stepRetryDelayMs?: number;
  log?: (message: string, extra?: Record<string, unknown>) => void;
}

/** Errors that will not fix themselves on retry (bad configuration, invalid input). */
export class PermanentJobError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PermanentJobError';
  }
}

export class JobCancelledError extends Error {
  constructor() {
    super('Cancelled by the user');
    this.name = 'JobCancelledError';
  }
}

/** This worker's lease was taken over by another worker; it must stop without writing. */
export class LostLeaseError extends Error {
  constructor() {
    super('Lease lost to another worker');
    this.name = 'LostLeaseError';
  }
}
