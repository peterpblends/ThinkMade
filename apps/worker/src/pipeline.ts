import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import {
  assembleEpisode,
  completeJson,
  countWords,
  hashString,
  seededRandom,
  LlmError,
  TtsRateLimitedError,
  ProviderNotConfiguredError,
  type BookVerification,
  type ChatMessage,
} from '@thinkmade/ai';
import { getActivePrompts, indexSeriesEmbedding, queryRows, schema, settleCancelledSeries, type Db, type ModelStage } from '@thinkmade/db';
import { APPROACHES, BRAND, fallbackVoices, genderOfName, normaliseModes, spokenStyle, isGeminiVoice, castHosts, chooseApproach, chooseHosts, chooseShowFormat, distinctCast, DEFAULT_APP_SETTINGS, DEFAULT_PRODUCTION, episodeShowFormat, HOST_IDS, languageInfo, languageInstruction, naturalText, speaksLanguage, verifyCast, voiceInfo, type GenerationOptions, type GenerationStage, type Host, type ListenerPreferences, type ShowApproach, type ShowFormat } from '@thinkmade/shared';
import { JobCancelledError, LostLeaseError, PermanentJobError, type WorkerDeps } from './deps';
import { storageTakeCache } from './take-cache';
import { harmoniseSeriesVoices } from './harmonise';
import { overusedModels, rankForVariety } from './model-variety';
import { voiceTranslation } from './translate';
import { input, PLAN_TASK, RESEARCH_TASK, SCRIPT_TASK, SELECT_MODELS_TASK, stageSystem, UNDERSTAND_TASK } from './prompts';
import type { ClaimedJob } from './queue';
import { analyseUploads, type MediaAnalysis } from './media';
import { aggregateJudgements, CRITERIA_LABELS, failingCriteria, judgementSchema, judgeWindows, fixSpeakers, repairScript, scriptChecks, swappedSpeakers, uncastLines, wrongIdentities, VALIDATE_TASK, type CheckProblem, type EpisodeFormat, type Judgement } from './quality';
import { betterDraft, draftScore, editorPlanSchema, finalDecision, mergeDirectives, QUALITY_AGENT_TASK, scriptForEditor, type EditorDirectives } from './quality-agent';
import { repetitionNotes, repetitionReport, type RepetitionReport } from './repetition';
import { extendLease, requeueJob } from './queue';
import {
  modelSelectionSchema,
  planSchema,
  researchSchema,
  scriptSectionSchema,
  understandingSchema,
  type ModelSelection,
  type Plan,
  type PlannedEpisode,
  type Understanding,
} from './schemas';

export const WORDS_PER_MINUTE = 150;

/** The voices that would be heard aren't one distinct, right-gender voice per person. */
class VoiceCheckError extends Error {}
const MINUTES_PER_SECTION = 4;

interface VerifiedBook {
  title: string;
  authors: string[];
  year?: number;
  isbn13?: string;
  openLibraryId?: string;
  googleBooksId?: string;
  via: string;
  why: string;
  /** What the book is actually about, from the catalogues and Wikipedia; episodes are written from it. */
  about?: string;
}

interface ResearchState {
  [slug: string]: { books: VerifiedBook[]; related: Array<{ name: string; relation: string }>; rejectedBooks: number };
}

interface ScriptState {
  [episodeNumber: string]: {
    sections: Array<{ segments: Array<{ speaker: 'A' | 'B' | 'C' | 'D'; text: string }>; summary: string }>;
    /** Fresh drafts written after earlier drafts kept failing review. */
    regenerations?: number;
    /** What the failed drafts were marked down for, which the next fresh draft must avoid. */
    issues?: string[];
    /** Reviews so far (across drafts), so each is recorded under its own number. */
    reviews?: number;
    /** Language-model tokens spent on this episode (drafts, reviews, rewrites). */
    tokens?: number;
    /** Rounds the automatic quality editor has run on this episode. */
    agentRounds?: number;
    /** The quality editor's last round could not bring it to standard: it is not tried again when this job
     * resumes after a pause (a restart or a regenerate tries again). */
    gaveUp?: boolean;
    /** The editor's standing instructions for every section the writer writes. */
    editor?: EditorDirectives;
    /** The best draft reviewed so far, kept in case no draft fully passes. */
    best?: { sections: Array<{ segments: Array<{ speaker: 'A' | 'B' | 'C' | 'D'; text: string }>; summary: string }>; score: number; scores: Judgement['scores']; checks: CheckProblem[]; repetition: RepetitionReport };
  };
}

export interface JobState {
  /** Resumed once so the automatic quality editor could take over episodes held for a person. */
  editorResumed?: boolean;
  /** Episodes this job made, and whether the listener was told the first one is ready (per job: copied state belongs to another). */
  readyNotices?: { job: string; made: number[]; first?: boolean };
  media?: { analyses: MediaAnalysis[]; notes: string[] };
  understanding?: Understanding;
  models?: ModelSelection['models'];
  research?: ResearchState;
  plan?: Plan;
  /** Episodes planned so far, while the plan is built in batches. */
  planDraft?: Plan['episodes'];
  /** Length, episodes or format the listener asked for in their own words. */
  adjusted?: Partial<Pick<GenerationOptions, 'episodes' | 'lengthMinutes' | 'speakerFormat'>>;
  /** This series' hosts and their voices. */
  hosts?: Host[];
  /** The series' show format: storytelling, conversation or interview. */
  showFormat?: ShowFormat;
  /** An interview series with one host throughout and a different guest each episode. */
  rotatingGuests?: boolean;
  /** Other series: the host brings in a visiting guest in some episodes (about one in three). */
  visitingGuests?: boolean;
  /** How this podcast is made, kept for every episode (unset when the listener described their own cast). */
  approach?: ShowApproach;
  /**
   * Stand-in voices (Gemini voice -> local voice) once Gemini's allowance ran out while this podcast was being
   * voiced; its remaining episodes keep them, so hosts don't change voice part-way through.
   */
  voiceFallback?: Record<string, string>;
  /** Every episode is in the podcast's stand-in voices (Pocket's, while it was running). */
  voicesMatched?: boolean;
  /** Each episode's guest, cast once (by episode number). */
  episodeGuests?: Record<string, Host>;
  /** Episodes (by number) to plan again because a reviewer rejected them. */
  replan?: number[];
  /** The series' episode count once the episodes the listener added are planned. */
  extendTo?: number;
  scripts?: ScriptState;
  tokens?: number;
  rateLimitRetries?: number;
  /** Times the job was started again automatically after using up its retries. */
  autoRestarts?: number;
  /** When the job first found every AI provider at its limit (ms since epoch); cleared once one answers. */
  rateLimitedSince?: number;
}

/**
 * Language-model tokens one episode may spend on drafting, reviews and rewrites, by its length. When an
 * episode reaches it, it stops polishing: it is recorded if its script passes the automatic checks, and held
 * for a person otherwise. A budget never stops the rest of the series.
 */
export function episodeTokenAllowance(lengthMinutes: number): number {
  return 40_000 + 8_000 * Math.max(1, lengthMinutes);
}

/**
 * Removes speaker labels a model wrote into the spoken text ("A: Emma: So…", "…right? B: Exactly"), which would
 * otherwise be read aloud: the line is split where a label starts, and each part goes to the host it names.
 */
export function cleanSpeakerLabels<T extends { speaker: string; text: string }>(segments: T[], hosts: Array<{ id: string; name: string }>): T[] {
  const byName = new Map(hosts.map((h) => [h.name.toLowerCase(), h.id]));
  const names = hosts.map((h) => h.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).filter(Boolean);
  const tag = `(?:\\[?(?:[A-D]${names.length ? `|${names.join('|')}` : ''})\\]?\\s*:\\s*)+`;
  // A label at the start, or after a sentence ends or a line breaks.
  const re = new RegExp(`(^|[.!?…"”'’)]\\s+|\\n\\s*)(${tag})`, 'gi');
  const who = (label: string, fallback: string) => {
    const parts = label.split(':').map((x) => x.replace(/[[\]\s]/g, '').toLowerCase()).filter(Boolean);
    const last = parts.at(-1) ?? '';
    if (byName.has(last)) return byName.get(last)!;
    if (/^[a-d]$/.test(last)) return last.toUpperCase();
    return fallback;
  };
  return segments.flatMap((seg) => {
    const out: T[] = [];
    let speaker = seg.speaker;
    let from = 0;
    let m: RegExpExecArray | null;
    re.lastIndex = 0;
    while ((m = re.exec(seg.text))) {
      const cut = m.index + m[1]!.length;
      const before = seg.text.slice(from, cut).trim();
      if (before) out.push({ ...seg, speaker, text: before });
      speaker = who(m[2]!, speaker);
      from = cut + m[2]!.length;
    }
    const rest = seg.text.slice(from).trim();
    if (rest) out.push({ ...seg, speaker, text: rest });
    return out;
  });
}

/** Splits a spoken line that runs on (some models put a whole section in one line) at sentence ends. */
export function splitLongLines<T extends { speaker: string; text: string }>(segments: T[], max = 1200): T[] {
  return segments.flatMap((seg) => {
    if (seg.text.length <= max) return [seg];
    const sentences = seg.text.match(/[^.!?]+(?:[.!?]+["')\]]*\s*|$)/g) ?? [seg.text];
    const out: T[] = [];
    let cur = '';
    for (const sentence of sentences) {
      if (cur && cur.length + sentence.length > max) {
        out.push({ ...seg, text: cur.trim() });
        cur = '';
      }
      cur += sentence;
    }
    if (cur.trim()) out.push({ ...seg, text: cur.trim() });
    return out;
  });
}

/** Times a job that used up its retries is started again automatically, and how long each waits (seconds). */
export const AUTO_RESTARTS = 2;
const AUTO_RESTART_DELAYS = [300, 3600];

/**
 * How long a job keeps waiting for a free AI allowance to come back before it gives up. Daily allowances
 * reset within 24 hours, so a podcast waits through a full day rather than failing.
 */
const RATE_LIMIT_PATIENCE_MS = 36 * 3600_000;

/**
 * Seconds to wait before trying a rate-limited job again. With a known reset (the soonest any provider is free
 * again, plus a minute's margin), that, so a provider back in a minute isn't waited on for half an hour; without
 * one, doubling from a minute up to 30 minutes.
 */
export function rateLimitDelay(retries: number, resetSeconds: number): number {
  if (resetSeconds > 0) return Math.min(21_600, Math.max(60, resetSeconds));
  return Math.min(1800, 60 * 2 ** (Math.max(1, retries) - 1));
}
/** Longer than this, a used-up voice allowance isn't waited for: the podcast is voiced with stand-ins. */
const VOICE_WAIT_LIMIT_MS = 10 * 60_000;
/** Episodes planned per request. */
const PLAN_BATCH = 3;

/** Speaker format per episode: mixed alternates, starting with a two-host conversation. */
export function formatForEpisode(format: GenerationOptions['speakerFormat'], n: number): 'single' | 'two_hosts' {
  if (format === 'mixed') return n % 2 === 1 ? 'two_hosts' : 'single';
  return format;
}

/** The hosts of one episode: the first host alone, or all of them in a conversation. */
export function episodeHosts(all: Host[], format: 'single' | 'two_hosts'): Host[] {
  return format === 'single' ? all.slice(0, 1) : all;
}

export function episodeFormat(hosts: unknown[]): EpisodeFormat {
  return hosts.length <= 1 ? 'single' : hosts.length === 2 ? 'two_hosts' : 'group';
}

/**
 * Length, episode count and format the listener asked for in their own words. These apply only when they
 * didn't set them in Customise, and never beyond the administrator's limits.
 */
export function listenerAdjustments(options: GenerationOptions, prefs: ListenerPreferences): NonNullable<JobState['adjusted']> {
  if (options.customized) return {};
  const p = DEFAULT_APP_SETTINGS.podcast;
  const lim = options.limits ?? { maxEpisodes: p.maxEpisodesPerSeries, maxMinutes: p.maxEpisodeMinutes };
  const out: NonNullable<JobState['adjusted']> = {};
  if (prefs.lengthMinutes) out.lengthMinutes = Math.min(prefs.lengthMinutes, lim.maxMinutes);
  const minutes = out.lengthMinutes ?? options.lengthMinutes;
  if (prefs.episodes) {
    const byAudio = options.maxAudioMinutes ? Math.max(1, Math.floor(options.maxAudioMinutes / minutes)) : Infinity;
    out.episodes = Math.max(1, Math.min(prefs.episodes, lim.maxEpisodes, byAudio));
  }
  // Hosts the listener described all take part in every episode.
  if (prefs.speakerFormat === 'single') out.speakerFormat = 'single';
  else if (prefs.speakerFormat === 'conversation' || prefs.hosts.length > 1) out.speakerFormat = 'two_hosts';
  return out;
}

/** The approaches of the listener's recent podcasts, newest first. */
async function recentApproaches(db: Db, userId: string, excludeJobId: string): Promise<ShowApproach[]> {
  const rows = await queryRows<{ approach: string | null }>(
    db,
    sql`select state->>'approach' as approach from generation_job
        where user_id = ${userId} and id <> ${excludeJobId} and state->>'approach' is not null
        order by created_at desc limit 3`,
  );
  return rows.map((r) => r.approach).filter((a): a is ShowApproach => !!a && a in APPROACHES);
}

async function recentVoices(db: Db, userId: string, excludeSeriesId: string | null): Promise<string[]> {
  const rows = await queryRows<{ hosts: Array<{ voice?: string }> | null }>(
    db,
    sql`select e.hosts from episode e join podcast_series s on s.id = e.series_id
        where s.user_id = ${userId} and (${excludeSeriesId}::text is null or s.id <> ${excludeSeriesId}::text)
        order by s.created_at desc limit 12`,
  );
  return [...new Set(rows.flatMap((r) => (r.hosts ?? []).map((h) => h.voice).filter((v): v is string => !!v)))];
}

export function sectionCount(lengthMinutes: number): number {
  return Math.max(1, Math.round(lengthMinutes / MINUTES_PER_SECTION));
}

/** Errors that retrying the same step straight away can't fix: they stop the step and go to the job's own handling. */
function retryable(err: unknown): boolean {
  if (err instanceof PermanentJobError || err instanceof ProviderNotConfiguredError || err instanceof JobCancelledError || err instanceof LostLeaseError) return false;
  // Usage limits wait for the job's longer, scheduled retry; a rejected key needs an administrator.
  if (err instanceof LlmError && (err.status === 429 || err.status === 401 || err.status === 403)) return false;
  if (err instanceof TtsRateLimitedError) return false;
  if (err instanceof Error && err.name === 'AbortError') return false;
  return true;
}

/** How many times a step that errored is started over, in place, before the job itself is retried later. */
export const STEP_RETRIES = 2;

class StageRunner {
  constructor(
    private db: Db,
    private jobId: string,
    private workerId: string,
    private opts: { retryDelayMs: number; signal?: AbortSignal; log?: (message: string, extra?: Record<string, unknown>) => void } = { retryDelayMs: 5000 },
  ) {}

  /** Throws if another worker has taken this job over (our lease expired). */
  async checkOwnership() {
    const [j] = await this.db.select({ by: schema.generationJob.lockedBy }).from(schema.generationJob).where(eq(schema.generationJob.id, this.jobId));
    if (j?.by !== this.workerId) throw new LostLeaseError();
  }

  /**
   * Runs one step. A step that errors is started over where it stopped (the same step, with everything
   * before it kept) up to STEP_RETRIES times, after a short pause, before the error goes to the job.
   */
  async run<T>(stage: GenerationStage, fn: () => Promise<T>, episodeNumber?: number, note?: string): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      await this.checkOwnership();
      await this.checkCancelled();
      await this.db.update(schema.generationJob).set({ currentStage: stage }).where(eq(schema.generationJob.id, this.jobId));
      const label = attempt ? `${note ? `${note}, ` : ''}retry ${attempt}` : note;
      const [row] = await this.db
        .insert(schema.generationStage)
        .values({ jobId: this.jobId, stage, status: 'running', startedAt: new Date(), ...(episodeNumber ? { episodeNumber } : {}), ...(label ? { note: label } : {}) })
        .returning({ id: schema.generationStage.id });
      try {
        const out = await fn();
        await this.db.update(schema.generationStage).set({ status: 'done', finishedAt: new Date() }).where(eq(schema.generationStage.id, row!.id));
        return out;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        await this.db
          .update(schema.generationStage)
          .set({ status: 'failed', finishedAt: new Date(), note: `${label ? `${label}: ` : ''}${message}`.slice(0, 500) })
          .where(eq(schema.generationStage.id, row!.id));
        if (attempt >= STEP_RETRIES || this.opts.signal?.aborted || !retryable(err)) throw err;
        this.opts.log?.('step failed; starting it over', { jobId: this.jobId, stage, episode: episodeNumber, attempt: attempt + 1, message });
        if (this.opts.retryDelayMs > 0) await new Promise((r) => setTimeout(r, this.opts.retryDelayMs * (attempt + 1)));
      }
    }
  }

  async checkCancelled() {
    const [j] = await this.db
      .select({ c: schema.generationJob.cancelRequested })
      .from(schema.generationJob)
      .where(eq(schema.generationJob.id, this.jobId));
    if (j?.c) throw new JobCancelledError();
  }
}

async function saveState(db: Db, jobId: string, state: JobState) {
  await db.update(schema.generationJob).set({ state: state as Record<string, unknown>, tokensUsed: state.tokens ?? 0 }).where(eq(schema.generationJob.id, jobId));
}

async function coveredModelSlugs(db: Db, userId: string, excludeSeriesId: string | null): Promise<string[]> {
  const rows = await queryRows<{ slug: string }>(
    db,
    sql`select distinct m.slug from episode_mental_model em
        join episode e on e.id = em.episode_id
        join podcast_series s on s.id = e.series_id
        join mental_model m on m.id = em.mental_model_id
        where s.user_id = ${userId} and em.role = 'primary' and e.status = 'ready'
          and (${excludeSeriesId}::text is null or s.id <> ${excludeSeriesId}::text)`,
  );
  return rows.map((r) => r.slug);
}

async function upsertBook(db: Db, b: VerifiedBook): Promise<string> {
  const existing = b.openLibraryId
    ? await db.select({ id: schema.book.id }).from(schema.book).where(eq(schema.book.openLibraryId, b.openLibraryId))
    : b.googleBooksId
      ? await db.select({ id: schema.book.id }).from(schema.book).where(eq(schema.book.googleBooksId, b.googleBooksId))
      : [];
  if (existing[0]) return existing[0].id;
  const [row] = await db
    .insert(schema.book)
    .values({
      title: b.title,
      openLibraryId: b.openLibraryId ?? null,
      googleBooksId: b.googleBooksId ?? null,
      isbn13: b.isbn13 ?? null,
      firstPublishYear: b.year ?? null,
      verificationStatus: 'verified',
      verifiedVia: b.via,
      verifiedAt: new Date(),
    })
    .returning({ id: schema.book.id });
  for (const name of b.authors) {
    let [a] = await db.select({ id: schema.author.id }).from(schema.author).where(eq(schema.author.name, name));
    if (!a) [a] = await db.insert(schema.author).values({ name }).returning({ id: schema.author.id });
    await db.insert(schema.bookAuthor).values({ bookId: row!.id, authorId: a!.id }).onConflictDoNothing();
  }
  return row!.id;
}

async function sourceForBook(db: Db, bookId: string, b: VerifiedBook): Promise<string> {
  const [existing] = await db.select({ id: schema.source.id }).from(schema.source).where(eq(schema.source.bookId, bookId));
  if (existing) return existing.id;
  const url = b.openLibraryId
    ? `https://openlibrary.org${b.openLibraryId}`
    : b.googleBooksId
      ? `https://books.google.com/books?id=${b.googleBooksId}`
      : null;
  const [row] = await db
    .insert(schema.source)
    .values({ kind: 'book', title: `${b.title} — ${b.authors.join(', ')}`, url, bookId, year: b.year ?? null, verificationStatus: 'verified', verifiedVia: b.via, verifiedAt: new Date() })
    .returning({ id: schema.source.id });
  return row!.id;
}

/** Runs one claimed job to completion (or a clean, recorded failure). */
export async function runJob(job: ClaimedJob, deps: WorkerDeps): Promise<'succeeded' | 'partial' | 'failed' | 'cancelled' | 'requeued' | 'lost_lease'> {
  const { db } = deps;
  const log = deps.log ?? (() => {});
  const lease = deps.leaseSeconds ?? 600;
  const options = job.options as unknown as GenerationOptions;
  // Podcasts made before languages were added are English.
  const language = languageInfo(options.language).code;
  const languageRule = languageInstruction(language);
  const state = (job.state ?? {}) as JobState;
  state.tokens ??= 0;
  // Voicing an existing series in another language never changes the series itself, so it isn't tracked here.
  let seriesId = options.translate ? null : job.series_id;

  const overrides = await getActivePrompts(db);
  // Cancelling marks the job cancelled (and clears our lease) at once. Notice within seconds and interrupt
  // whatever is in progress: a model request, a rate-limit wait or voicing.
  const stop = new AbortController();
  const watch = setInterval(() => {
    void db
      .select({ status: schema.generationJob.status, lockedBy: schema.generationJob.lockedBy })
      .from(schema.generationJob)
      .where(eq(schema.generationJob.id, job.id))
      .then(([j]) => {
        if (!j || j.status === 'cancelled' || j.lockedBy !== deps.workerId) stop.abort();
      })
      .catch(() => {});
  }, deps.cancelPollMs ?? 2000);
  watch.unref?.();
  const runner = new StageRunner(db, job.id, deps.workerId, { retryDelayMs: deps.stepRetryDelayMs ?? 5000, signal: stop.signal, log });
  // The episode whose script is being written, so its tokens count against its own allowance.
  let spendingOn: string | null = null;
  const chat = async <T>(stage: ModelStage, task: string, data: unknown, zschema: Parameters<typeof completeJson<T>>[2], maxTokens = 4096) => {
    const llm = await deps.llm(stage);
    const messages: ChatMessage[] = [
      { role: 'system', content: stageSystem(stage, `${overrides.get(stage) ?? task}${languageRule ? `\n\n${languageRule}` : ''}`) },
      { role: 'user', content: input(data) },
    ];
    // Model selection runs warmer, so series don't keep landing on the same few models.
    const temperature = stage === 'script' ? 0.8 : stage === 'select_models' ? 0.7 : 0.4;
    const res = await completeJson(llm, messages, zschema, { temperature, maxTokens, signal: stop.signal });
    const used = res.usage.promptTokens + res.usage.completionTokens;
    state.tokens! += used;
    // Counted against the episode being written, which has its own allowance (see episodeTokenAllowance).
    if (spendingOn && state.scripts?.[spendingOn]) state.scripts[spendingOn]!.tokens = (state.scripts[spendingOn]!.tokens ?? 0) + used;
    // An answer means the allowance is back: a later limit starts a fresh wait.
    delete state.rateLimitedSince;
    await extendLease(db, job.id, deps.workerId, lease);
    return res.data;
  };

  try {
    const [request] = await db.select().from(schema.learningRequest).where(eq(schema.learningRequest.id, job.learning_request_id));
    if (!request) throw new PermanentJobError('The learning request no longer exists.');

    // A finished series in another language: its text is already translated; voice each episode.
    if (options.translate) {
      if (!job.series_id) throw new PermanentJobError('The series no longer exists.');
      const result = await voiceTranslation({
        db,
        deps,
        seriesId: job.series_id,
        options,
        signal: stop.signal,
        onTokens: (n) => (state.tokens! += n),
        keepAlive: () => extendLease(db, job.id, deps.workerId, lease),
        log,
      });
      log('translation voiced', { jobId: job.id, language: options.translate.language, ...result });
      await db.insert(schema.usageMetric).values({ metric: 'llm_tokens', value: state.tokens ?? 0, userId: job.user_id, jobId: job.id });
      await db
        .update(schema.generationJob)
        .set({ status: 'succeeded', currentStage: 'publish', finishedAt: new Date(), lockedBy: null, lockedUntil: null, error: null, state: state as Record<string, unknown> })
        .where(and(eq(schema.generationJob.id, job.id), eq(schema.generationJob.lockedBy, deps.workerId)));
      return 'succeeded';
    }

    // 0. Photos and videos
    if (!state.media && request.mediaUploadIds.length) {
      state.media = await runner.run('analyze_media', () =>
        analyseUploads(deps, request.mediaUploadIds, request.inputText ?? '', (n) => {
          state.tokens! += n;
          void extendLease(db, job.id, deps.workerId, lease);
        }),
      );
      await saveState(db, job.id, state);
    }
    // A podcast created from a coaching conversation builds on that conversation and its episode.
    let coaching: { episodeTitle: string; episodeModel: string | null; conversation: Array<{ role: string; content: string }> } | null = null;
    let coachingModelSlug: string | null = null;
    if (request.coachingSessionId) {
      const [cs] = await db.select().from(schema.coachingSession).where(eq(schema.coachingSession.id, request.coachingSessionId));
      if (cs) {
        const [e] = await db.select().from(schema.episode).where(eq(schema.episode.id, cs.episodeId));
        const [m] = e?.primaryMentalModelId ? await db.select().from(schema.mentalModel).where(eq(schema.mentalModel.id, e.primaryMentalModelId)) : [];
        coachingModelSlug = m?.slug ?? null;
        const msgs = await db.select().from(schema.coachingMessage).where(eq(schema.coachingMessage.sessionId, cs.id)).orderBy(schema.coachingMessage.createdAt);
        coaching = { episodeTitle: e?.title ?? '', episodeModel: m?.name ?? null, conversation: msgs.slice(-12).map((x) => ({ role: x.role, content: x.content.slice(0, 1500) })) };
      }
    }
    // The learning modes the listener chose: one, two or all three (older jobs have only learningMode).
    const modes = normaliseModes(options.learningModes ?? [options.learningMode]);
    // Continued learning: build on a parent series (explore new models, go deeper, reinforce, or update).
    let parent: { title: string; objective: string | null; modelSlugs: string[]; modelNames: string[]; books: string[]; year: number } | null = null;
    if (request.parentSeriesId) {
      const [ps] = await db.select().from(schema.podcastSeries).where(eq(schema.podcastSeries.id, request.parentSeriesId));
      if (ps) {
        const rows = await queryRows<{ slug: string; name: string }>(
          db,
          sql`select distinct m.slug, m.name from episode e join episode_mental_model em on em.episode_id = e.id join mental_model m on m.id = em.mental_model_id where e.series_id = ${ps.id}`,
        );
        const books = await queryRows<{ title: string }>(
          db,
          sql`select distinct so.title from episode e join episode_source es on es.episode_id = e.id join source so on so.id = es.source_id where e.series_id = ${ps.id}`,
        );
        const [pr] = await db.select().from(schema.learningRequest).where(eq(schema.learningRequest.id, ps.learningRequestId));
        parent = {
          title: ps.title,
          objective: ps.userId === job.user_id ? (pr?.objective ?? null) : ps.description,
          modelSlugs: rows.map((r) => r.slug),
          modelNames: rows.map((r) => r.name),
          books: books.map((b) => b.title),
          year: ps.createdAt.getFullYear(),
        };
      }
    }
    const mediaAnalysis = state.media?.analyses.length
      ? state.media.analyses.map((a) => ({ kind: a.kind, summary: a.summary, visibleEvidence: a.visibleEvidence, assumptions: a.assumptions, visibleText: a.visibleText, ...(a.transcript ? { spokenInVideo: a.transcript } : {}) }))
      : null;

    // 1. Understand
    if (!state.understanding) {
      state.understanding = await runner.run('understand', () =>
        chat<Understanding>('understand', UNDERSTAND_TASK, {
          question:
            request.inputText ||
            (mediaAnalysis
              ? 'Help me think about what I am showing you.'
              : coaching
                ? `Build on my coaching conversation about "${coaching.episodeTitle}".`
                : parent
                  ? `${request.updateMode ? 'Update' : 'Continue'} my learning from "${parent.title}".`
                  : ''),
          continuingFrom: parent && { seriesTitle: parent.title, objective: parent.objective, mentalModels: parent.modelNames, updateMode: request.updateMode },
          coachingConversation: coaching,
          spokenTranscript: request.inputTranscript ?? '',
          mediaAnalysis,
          learningModes: modes,
        }, understandingSchema),
      );
      await db
        .update(schema.learningRequest)
        .set({ objective: state.understanding.objective, understanding: { ...state.understanding, media: mediaAnalysis } as unknown as Record<string, unknown> })
        .where(eq(schema.learningRequest.id, request.id));
      await saveState(db, job.id, state);
    }
    const u = state.understanding;
    const prefs: ListenerPreferences = u.preferences ?? { hosts: [], requests: [] };

    // What the listener asked for in their own words: length, episodes, format and hosts.
    if (!state.plan && !state.adjusted) state.adjusted = listenerAdjustments(options, prefs);
    Object.assign(options, state.adjusted ?? {});
    const production = { ...DEFAULT_PRODUCTION, ...options.production };
    // Only voices that sound fully human: Gemini's, whenever it works with this key; otherwise the best of the rest.
    await deps.tts.prepare?.();
    const allowed = options.voicePool ?? DEFAULT_APP_SETTINGS.voices.available;
    const natural = allowed.filter((v) => isGeminiVoice(v) && deps.tts.handles?.(v) === true);
    // (Gemini's voices are for English podcasts; other languages are cast from their native voices.)
    const pool = language === 'en' && natural.length >= 4 ? natural : allowed.filter((v) => !isGeminiVoice(v));
    // A podcast in another language is cast from that language's native voices. With only one (French), it
    // has a single host rather than two hosts sharing a voice.
    const languageVoices = pool.filter((v) => speaksLanguage(v, language)).length;
    if (language !== 'en' && languageVoices < 2) options.speakerFormat = 'single';
    const described = prefs.hosts.filter((h) => h.name || h.role || h.gender || h.heritage);
    // Each podcast has its own approach, kept for all its episodes and different from the listener's last
    // podcasts. A listener who described their own hosts or picked voices gets exactly that cast instead.
    if (!state.hosts && !state.approach && !described.length && !options.chosenVoices?.length) {
      state.approach = chooseApproach({
        speakerFormat: options.speakerFormat,
        production,
        requested: prefs.showFormat,
        requestedApproach: u.requestedApproach,
        suitable: u.suitableApproaches,
        suggestedFormat: u.suggestedFormat,
        recent: await recentApproaches(db, job.user_id, job.id),
        episodes: options.episodes,
        voices: language === 'en' ? pool.length : languageVoices,
      });
      log('show approach chosen', { jobId: job.id, approach: state.approach });
    }
    const approach = state.approach ? APPROACHES[state.approach] : null;
    if (approach) {
      // A host with a guest is a two-person episode; a storyteller is one host throughout.
      options.speakerFormat = approach.hosts === 1 && approach.guests === 'none' ? 'single' : 'two_hosts';
      state.showFormat ??= approach.showFormat;
    }
    state.showFormat ??= chooseShowFormat({ speakerFormat: options.speakerFormat, production, requested: prefs.showFormat, suggested: u.suggestedFormat });
    const show = { ...(u.mission ? { mission: u.mission } : {}), ...(approach ? { approach: approach.describe } : {}) };
    // A British audience (or a request for British voices) gets British voices unless a host says otherwise.
    const preferAccent = /\b(british|uk|united kingdom|england|english accents?)\b/i.test([u.audience, ...prefs.requests].join(' ')) ? ('UK' as const) : null;
    if (!state.hosts) {
      // Interviews keep one host throughout and bring a new guest each episode, unless the listener described
      // their own cast or picked voices for it.
      state.rotatingGuests = approach
        ? approach.guests === 'every'
        : state.showFormat === 'interview' && production.rotateGuests && described.length === 0 && !options.chosenVoices?.length;
      const wanted = approach ? approach.hosts : options.speakerFormat === 'single' || state.rotatingGuests ? 1 : Math.max(2, described.length, options.chosenVoices?.length ?? 0);
      const count = language === 'en' ? wanted : Math.max(1, Math.min(wanted, languageVoices));
      state.hosts = chooseHosts({
        count,
        language,
        requested: described,
        ...(options.chosenVoices ? { chosenVoices: options.chosenVoices } : {}),
        ...(options.voiceGender ? { gender: options.voiceGender } : {}),
        pool,
        ...(options.voiceProfiles ? { profiles: options.voiceProfiles } : {}),
        preferAccent,
        recent: await recentVoices(db, job.user_id, seriesId),
      });
      // Every host gets a distinct part: the listener's description, or a complementary default.
      state.hosts = castHosts(state.hosts, state.showFormat, production.hostStyle);
      // Co-hosts with visitors bring one in now and then (when there's a free voice for them).
      state.visitingGuests = approach?.guests === 'some' && state.hosts.length < HOST_IDS.length;
      await saveState(db, job.id, state);
    }
    // Two hosts of the same gender must sound like two people. Changed only while nothing of the podcast is
    // recorded (a new podcast, or one being made again in full), so a podcast never changes voice midway.
    {
      const episodes = seriesId ? await db.select({ id: schema.episode.id, status: schema.episode.status, hosts: schema.episode.hosts }).from(schema.episode).where(eq(schema.episode.seriesId, seriesId)) : [];
      // Voices the listener picked themselves are theirs to choose.
      if (!options.chosenVoices?.length && !episodes.some((e) => e.status === 'ready')) {
        const fixed = distinctCast(state.hosts, { pool, language });
        if (fixed.fixes.length) {
          state.hosts = fixed.hosts;
          for (const e of episodes) {
            const hosts = (e.hosts ?? []).map((h) => (h.kind === 'guest' ? h : (fixed.hosts.find((x) => x.id === h.id) ?? h)));
            await db.update(schema.episode).set({ hosts }).where(eq(schema.episode.id, e.id));
          }
          await saveState(db, job.id, state);
          log('voices made distinct', { jobId: job.id, fixes: fixed.fixes });
        }
      }
    }
    const hostsForPrompt = (hosts: Array<{ id: string; name: string; voice?: string; gender?: 'female' | 'male'; age?: number; role?: string; kind?: 'host' | 'guest'; simulated?: boolean }>) =>
      hosts.map((h) => ({
        speaker: h.id,
        name: h.name,
        // Their voice's gender: each host's lines go to their own speaker id, spoken in that voice.
        ...((h.gender ?? (h.voice ? voiceInfo(h.voice)?.gender : undefined)) ? { gender: h.gender ?? voiceInfo(h.voice!)!.gender } : {}),
        ...(h.age ? { age: h.age } : {}),
        ...(h.role ? { role: h.role } : {}),
        ...(h.kind ? { kind: h.kind } : {}),
      }));
    const listener = { audience: u.audience, listenerRequests: prefs.requests, ...(options.naturalDelivery ? { naturalDelivery: true } : {}), ...(options.brandMentions ? { brand: BRAND.name } : {}) };
    /**
     * The episodes a visitor joins: those the plan gave a guest (not the first, which introduces the hosts; about
     * one in three at most), or, if the plan gave none, one in the middle of the series.
     */
    const visitorEpisodes = (): number[] => {
      const total = options.episodes;
      const planned = (state.plan?.episodes ?? []).filter((e) => e.guest && e.number !== 1).map((e) => e.number);
      return planned.length ? planned.slice(0, Math.max(1, Math.round(total / 3))) : [Math.max(2, Math.ceil(total / 2))];
    };
    /**
     * The people in one episode: the series' hosts (just the first in a single-host episode) and, in an
     * interview series with rotating guests, that episode's own guest, cast once to suit the episode and never
     * reusing a voice or name from elsewhere in the series.
     */
    // Voices from the listener's recent podcasts: guests avoid them too, so each podcast sounds new.
    const heardRecently = await recentVoices(db, job.user_id, seriesId);
    const castEpisode = (ep: PlannedEpisode, recast = false): Host[] => {
      const format = formatForEpisode(options.speakerFormat, ep.number);
      const base = episodeHosts(state.hosts!, format);
      const rotating = state.rotatingGuests && format !== 'single';
      if (!rotating && !(state.visitingGuests && visitorEpisodes().includes(ep.number))) return base;
      state.episodeGuests ??= {};
      const key = String(ep.number);
      if (recast) delete state.episodeGuests[key];
      if (!state.episodeGuests[key]) {
        const others = [...base, ...Object.values(state.episodeGuests)];
        const [guest] = chooseHosts({
          count: 1,
          language,
          // The listener's female or male preference covers guests too.
          requested: [{ gender: options.voiceGender ?? ep.guest?.gender ?? null, age: ep.guest?.age ?? null }],
          pool,
          ...(options.voiceProfiles ? { profiles: options.voiceProfiles } : {}),
          preferAccent: preferAccent ?? voiceInfo(base[0]!.voice)?.accent ?? null,
          exclude: others.map((h) => h.voice),
          // A guest never sounds like the host they're talking with.
          distinctFrom: base.map((h) => h.voice),
          takenNames: others.map((h) => h.name),
          recent: heardRecently,
          ids: [HOST_IDS[base.length]!],
        });
        const model = state.models?.find((m) => m.slug === ep.primaryModelSlug)?.name;
        const about = ep.guest ? `${ep.guest.expertise}${ep.guest.perspective ? `. ${ep.guest.perspective}` : ''}` : `An expert on ${model ?? "this episode's subject"}.`;
        state.episodeGuests[key] = {
          ...guest!,
          role:
            state.approach === 'founder_guests'
              ? `A seasoned founder and business builder: ${ep.guest?.expertise ?? `has built companies where ${model ?? 'this idea'} mattered`}${ep.guest?.perspective ? `. ${ep.guest.perspective}` : ''}. Knows the great founders' stories in the books inside out and tells them vividly; talks about building companies from hard-won experience in general terms, never inventing a named company, figures or events and presenting them as real.`
              : `${rotating ? 'An expert guest' : 'A visiting expert guest the host brought in for this episode'}: ${about} Speaks from the books and well-documented cases with warmth and conviction, admits what's uncertain, and never cites studies or numbers of their own.`,
          kind: 'guest',
          simulated: true,
        };
      }
      return [...base, state.episodeGuests[key]!];
    };

    if (!seriesId) {
      const [s] = await db
        .insert(schema.podcastSeries)
        .values({ userId: job.user_id, learningRequestId: request.id, title: u.seriesTitle, description: u.seriesDescription, visibility: options.visibility, status: 'generating', originalLanguage: language, language })
        .returning({ id: schema.podcastSeries.id });
      seriesId = s!.id;
      await db.update(schema.generationJob).set({ seriesId }).where(eq(schema.generationJob.id, job.id));
      await db.insert(schema.libraryItem).values({ userId: job.user_id, seriesId }).onConflictDoNothing();
    }

    // 2. Select mental models
    const covered = await coveredModelSlugs(db, job.user_id, seriesId);
    if (coachingModelSlug && !covered.includes(coachingModelSlug)) covered.push(coachingModelSlug);
    if (!state.models) {
      // Ask for more candidates than episodes, so models without a verified book can be dropped and the
      // AI's usual favourites set aside, and still leave enough topic-specific models to fill the series.
      const candidates = Math.min(24, options.episodes + 6);
      // In deepen and reinforce the person's own models are the point, so they are never treated as overused.
      const revisits = modes.includes('deepen') || modes.includes('reinforce');
      const focus = new Set(revisits ? [...covered, ...(parent?.modelSlugs ?? [])] : []);
      const overused = (await overusedModels(db)).filter((m) => !focus.has(m.slug));
      const sel = await runner.run('select_models', () =>
        chat<ModelSelection>('select_models', SELECT_MODELS_TASK, {
          question: request.inputText ?? request.inputTranscript ?? undefined,
          objective: u.objective,
          context: u.context,
          audience: u.audience,
          keyQuestions: u.keyQuestions,
          learningModes: modes,
          coveredModels: covered,
          ...(overused.length ? { overusedModels: overused.map((m) => m.name) } : {}),
          ...(parent && revisits ? { focusModels: parent.modelSlugs } : {}),
          count: candidates,
        }, modelSelectionSchema, 6144),
      );
      let models = sel.models;
      // Explore alone never repeats a model the listener has had; with deepen or reinforce, those are welcome.
      if (!revisits) models = models.filter((m) => !covered.includes(m.slug));
      models = rankForVariety(models, { overused: overused.map((m) => m.slug), keep: focus });
      if (models.length === 0) throw new PermanentJobError('No new mental models were found for this topic. Try Deepen or Reinforce instead.');
      // Research (and book checks) for a few more than needed, not every candidate.
      state.models = models.slice(0, options.episodes + 4);
      await saveState(db, job.id, state);
    }

    // 3. Research and verify books
    if (!state.research) {
      state.research = await runner.run('research', async () => {
        const r = await chat('research', RESEARCH_TASK, {
          objective: u.objective,
          models: state.models!.map((m) => ({ slug: m.slug, name: m.name, summary: m.summary, ...(m.sourceBook ? { sourceBook: m.sourceBook } : {}) })),
          note: 'Return the models in the same order, keeping each slug exactly as given.',
          ...(parent && modes.includes('reinforce') ? { avoidBooks: parent.books, instruction: 'Prefer different books from those in avoidBooks.' } : {}),
          ...(parent && request.updateMode ? { publishedAfterYear: parent.year - 1, instruction: 'Prefer books published after publishedAfterYear.' } : {}),
        }, researchSchema);
        const out: ResearchState = {};
        const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, '');
        for (const [idx, m] of state.models!.entries()) {
          // Models sometimes rename slugs in their reply: match by slug, then by name, then by position.
          const found =
            r.models.find((x) => x.slug === m.slug) ??
            r.models.find((x) => norm(x.slug) === norm(m.name) || norm(x.slug).includes(norm(m.slug)) || norm(m.slug).includes(norm(x.slug))) ??
            (r.models.length === state.models!.length ? r.models[idx] : undefined);
          if (!found) log('research reply missing model', { jobId: job.id, slug: m.slug });
          const verified: VerifiedBook[] = [];
          let rejected = 0;
          for (const claim of (found?.books ?? []).slice(0, 4)) {
            const v: BookVerification = await deps.verifyBook({ title: claim.title, author: claim.author });
            await extendLease(db, job.id, deps.workerId, lease);
            if (v.verified) {
              if (!verified.some((b) => b.title === v.title)) {
                const about = deps.describeBook ? await deps.describeBook(v).catch(() => '') : '';
                verified.push({
                  ...(about ? { about } : {}),
                  title: v.title, authors: v.authors, via: v.via, why: claim.why,
                  ...(v.year ? { year: v.year } : {}), ...(v.isbn13 ? { isbn13: v.isbn13 } : {}),
                  ...(v.openLibraryId ? { openLibraryId: v.openLibraryId } : {}), ...(v.googleBooksId ? { googleBooksId: v.googleBooksId } : {}),
                });
              }
            } else rejected++;
          }
          out[m.slug] = { books: verified, related: found?.related ?? [], rejectedBooks: rejected };
        }
        return out;
      });
      // Every episode is taught from real books: models without a verified book are dropped, as long as
      // enough remain for the series (otherwise they go last, behind the ones with books).
      const booked = (m: { slug: string }) => (state.research![m.slug]?.books.length ?? 0) > 0;
      const withBooks = state.models!.filter(booked);
      state.models = (withBooks.length >= options.episodes ? withBooks : [...withBooks, ...state.models!.filter((m) => !booked(m))]).slice(0, options.episodes + 2);
      await saveState(db, job.id, state);
    }

    // Catalogue the chosen models.
    const chosen = state.models!.slice(0, Math.min(options.episodes, state.models!.length));
    const modelIds: Record<string, string> = {};
    for (const m of state.models!) {
      const [row] = await db
        .insert(schema.mentalModel)
        .values({ slug: m.slug, name: m.name, summary: m.summary, category: m.category })
        .onConflictDoUpdate({ target: schema.mentalModel.slug, set: { name: m.name } })
        .returning({ id: schema.mentalModel.id });
      modelIds[m.slug] = row!.id;
    }

    const valid = new Set(state.models!.map((m) => m.slug));
    /** Plans the given episodes in one request, keeping each to its requested number and to known models. */
    const planEpisodes = async (
      batch: Array<{ number: number; primaryModelSlug: string; speakerFormat: string; sections: number }>,
      earlier: PlannedEpisode[],
      instruction: string | null,
      note: string,
    ): Promise<PlannedEpisode[]> => {
      const part = await runner.run('plan', () =>
        chat<Plan>('plan', PLAN_TASK, {
          objective: u.objective,
          context: u.context,
          evidence: u.evidence,
          assumptions: u.assumptions,
          learningModes: modes,
          teachingStyle: options.teachingStyle,
          lengthMinutes: options.lengthMinutes,
          ...listener,
          showFormat: state.showFormat,
          hosts: hostsForPrompt(state.hosts!),
          ...(state.rotatingGuests ? { rotatingGuests: true } : {}),
          ...(state.visitingGuests ? { visitingGuests: true } : {}),
          ...(state.approach === 'founder_guests' ? { guestsAreFounders: true } : {}),
          show,
          totalEpisodes: options.episodes,
          ...(earlier.length ? { earlierEpisodes: earlier.map((e) => ({ number: e.number, title: e.title, primaryModelSlug: e.primaryModelSlug, learningObjective: e.learningObjective })) } : {}),
          ...(instruction ? { instruction } : {}),
          episodes: batch,
          models: state.models!.map((m) => ({ slug: m.slug, name: m.name, summary: m.summary, relevance: m.relevance, verifiedBooks: state.research![m.slug]?.books.map((b) => ({ title: b.title, author: b.authors.join(', '), ...(b.about ? { about: b.about.slice(0, 500) } : {}) })) ?? [], related: state.research![m.slug]?.related ?? [] })),
        }, planSchema.refine((p) => p.episodes.length >= batch.length, {
          // Sent back to the model, which then corrects its plan instead of the job failing.
          message: `Plan all ${batch.length} episodes, numbered ${batch[0]!.number} to ${batch.at(-1)!.number}; the reply had fewer.`,
          path: ['episodes'],
        }), 8192),
      undefined, note);
      // Enforce the requested shape regardless of what the model returned.
      return batch.map((want, i) => {
        const ep = part.episodes.find((e) => e.number === want.number) ?? part.episodes[i];
        if (!ep) throw new Error(`The plan is missing episode ${want.number}`);
        const primaryModelSlug = valid.has(ep.primaryModelSlug) ? ep.primaryModelSlug : want.primaryModelSlug;
        return { ...ep, number: want.number, primaryModelSlug, supportingModelSlugs: ep.supportingModelSlugs.filter((x) => valid.has(x) && x !== primaryModelSlug) };
      });
    };
    /** Links an episode to its mental models and their verified books. */
    const linkEpisode = async (episodeId: string, ep: PlannedEpisode) => {
      for (const slug of [ep.primaryModelSlug, ...ep.supportingModelSlugs]) {
        if (!modelIds[slug]) continue;
        await db.insert(schema.episodeMentalModel).values({ episodeId, mentalModelId: modelIds[slug]!, role: slug === ep.primaryModelSlug ? 'primary' : 'supporting' }).onConflictDoNothing();
        for (const b of state.research![slug]?.books ?? []) {
          const bookId = await upsertBook(db, b);
          const sourceId = await sourceForBook(db, bookId, b);
          await db.insert(schema.episodeSource).values({ episodeId, sourceId, note: b.why || null }).onConflictDoNothing();
        }
      }
    };

    // 4. Plan
    if (!state.plan) {
      const sections = sectionCount(options.lengthMinutes);
      const episodesIn = Array.from({ length: options.episodes }, (_, i) => {
        const m = chosen[i % chosen.length]!;
        return { number: i + 1, primaryModelSlug: m.slug, speakerFormat: formatForEpisode(options.speakerFormat, i + 1), sections };
      });
      // Plan a few episodes per request: free models stop early on long replies, and a series can have 50.
      // Each batch sees the episodes already planned, and progress is saved so a retry carries on from it.
      state.planDraft ??= [];
      while (state.planDraft.length < episodesIn.length) {
        const batch = episodesIn.slice(state.planDraft.length, state.planDraft.length + PLAN_BATCH);
        const earlier = state.planDraft;
        state.planDraft.push(
          ...(await planEpisodes(batch, earlier, earlier.length ? `Plan only episodes ${batch[0]!.number} to ${batch.at(-1)!.number}. earlierEpisodes are already planned: build on them and don't repeat them.` : null, `Episodes ${batch[0]!.number}–${batch.at(-1)!.number} of ${episodesIn.length}`)),
        );
        await saveState(db, job.id, state);
      }
      const plan: Plan = { episodes: state.planDraft };
      delete state.planDraft;
      state.plan = plan;
      await saveState(db, job.id, state);
    }

    // More episodes for an existing series: continue after the last one, starting with models it hasn't taught yet.
    if (state.extendTo && state.extendTo > state.plan.episodes.length) {
      const taught = new Set(state.plan.episodes.map((e) => e.primaryModelSlug));
      const order = [...state.models!.filter((m) => !taught.has(m.slug)), ...state.models!];
      const from = state.plan.episodes.length;
      while (state.plan.episodes.length < state.extendTo) {
        const next = Math.max(...state.plan.episodes.map((e) => e.number)) + 1;
        const batch = Array.from({ length: Math.min(PLAN_BATCH, state.extendTo - state.plan.episodes.length) }, (_, i) => ({
          number: next + i,
          primaryModelSlug: order[(state.plan!.episodes.length - from + i) % order.length]!.slug,
          speakerFormat: formatForEpisode(options.speakerFormat, next + i),
          sections: sectionCount(options.lengthMinutes),
        }));
        state.plan.episodes.push(
          ...(await planEpisodes(
            batch,
            state.plan.episodes,
            `Continue the series with episodes ${batch[0]!.number} to ${batch.at(-1)!.number}. earlierEpisodes are already published: build on them, take the listener further, and don't repeat them.`,
            `More episodes: ${batch[0]!.number}–${batch.at(-1)!.number}`,
          )),
        );
        await saveState(db, job.id, state);
      }
    }
    delete state.extendTo;

    // Episode rows (idempotent). Never add rows to a series whose job was just cancelled.
    await runner.checkOwnership();
    const existing = await db.select().from(schema.episode).where(eq(schema.episode.seriesId, seriesId));
    for (const ep of state.plan.episodes) {
      if (existing.some((e) => e.number === ep.number)) continue;
      const hosts = castEpisode(ep);
      const format = episodeFormat(hosts);
      const [row] = await db
        .insert(schema.episode)
        .values({
          seriesId, number: ep.number, title: ep.title, description: ep.description, learningObjective: ep.learningObjective,
          primaryMentalModelId: modelIds[ep.primaryModelSlug] ?? null, speakerFormat: format, plannedMinutes: options.lengthMinutes,
          outcomes: ep.outcomes, keyTakeaways: ep.keyTakeaways, examples: ep.examples, hosts, status: 'pending',
        })
        .returning({ id: schema.episode.id });
      await linkEpisode(row!.id, ep);
    }
    if (state.rotatingGuests || state.visitingGuests) await saveState(db, job.id, state);

    // Replacements for episodes a reviewer rejected: plan a different episode in the same place and start it
    // afresh. The row (and its review history) is kept; its content, script and audio are replaced.
    for (const number of [...(state.replan ?? [])]) {
      const idx = state.plan.episodes.findIndex((e) => e.number === number);
      const row = existing.find((e) => e.number === number);
      if (idx >= 0 && row) {
        const [rejection] = await db
          .select({ notes: schema.episodeQualityCheck.notes })
          .from(schema.episodeQualityCheck)
          .where(and(eq(schema.episodeQualityCheck.episodeId, row.id), eq(schema.episodeQualityCheck.checkedBy, 'human'), eq(schema.episodeQualityCheck.passed, 0)))
          .orderBy(desc(schema.episodeQualityCheck.revision))
          .limit(1);
        const old = state.plan.episodes[idx]!;
        const reason = rejection?.notes?.[0];
        const [ep] = await planEpisodes(
          [{ number, primaryModelSlug: old.primaryModelSlug, speakerFormat: formatForEpisode(options.speakerFormat, number), sections: sectionCount(options.lengthMinutes) }],
          state.plan.episodes.filter((e) => e.number !== number),
          `Plan a replacement for episode ${number} only. A reviewer rejected the previous version, "${old.title}"${reason ? `, noting: ${reason}` : ''}. Make it clearly different from that version while still fitting between the other episodes (earlierEpisodes).`,
          `Replacement for episode ${number}`,
        );
        state.plan.episodes[idx] = ep!;
        delete state.scripts?.[String(number)];
        await db
          .update(schema.episode)
          .set({
            title: ep!.title, description: ep!.description, learningObjective: ep!.learningObjective, outcomes: ep!.outcomes, keyTakeaways: ep!.keyTakeaways, examples: ep!.examples,
            primaryMentalModelId: modelIds[ep!.primaryModelSlug] ?? null, status: 'pending', script: null, transcript: null, audioKey: null, audioBytes: null, durationSeconds: null,
            // A replacement interview brings its own guest.
            ...(state.rotatingGuests || state.visitingGuests ? { hosts: castEpisode(ep!, true) } : {}),
          })
          .where(eq(schema.episode.id, row.id));
        await db.delete(schema.episodeMentalModel).where(eq(schema.episodeMentalModel.episodeId, row.id));
        await db.delete(schema.episodeSource).where(eq(schema.episodeSource.episodeId, row.id));
        await linkEpisode(row.id, ep!);
      }
      state.replan = (state.replan ?? []).filter((n) => n !== number);
      await saveState(db, job.id, state);
    }

    // 5–7. Script, check, synthesise each episode.
    state.scripts ??= {};
    const episodes = await db.select().from(schema.episode).where(eq(schema.episode.seriesId, seriesId));
    let audioSeconds = 0;
    let held = 0;
    /** Episodes the automatic quality editor couldn't bring to standard (not recorded; the listener can make them again). */
    let unfit = 0;
    // Episodes a reviewer rejected are off the series: they are neither written again nor reported as failures.
    // (Before the "rejected" status, a rejection left the episode "failed" with a human check.)
    const humanRejected = new Set(
      (
        await db
          .select({ id: schema.episodeQualityCheck.episodeId })
          .from(schema.episodeQualityCheck)
          .where(and(eq(schema.episodeQualityCheck.checkedBy, 'human'), eq(schema.episodeQualityCheck.passed, 0)))
      ).map((r) => r.id),
    );
    const isRejected = (row: { id: string; status: string }) => row.status === 'rejected' || (row.status === 'failed' && humanRejected.has(row.id));
    for (const planned of state.plan.episodes) {
      const row = episodes.find((e) => e.number === planned.number)!;
      if (row.status === 'ready' || isRejected(row)) continue;
      // Settled as not made by the quality editor: reviewing it again on every resume only spends the AI
      // services' allowance the remaining episodes need.
      if (row.status === 'failed' && state.scripts?.[String(planned.number)]?.gaveUp) {
        unfit++;
        continue;
      }
      // Held for a person: stays held, unless the automatic quality editor is on, which takes it from its draft.
      const fromHold = row.status === 'needs_review';
      if (fromHold && options.qualityAgent !== true) {
        held++;
        continue;
      }
      const result = await writeAndVoiceEpisode(planned, row.id, row.speakerFormat as EpisodeFormat, (row.hosts ?? []) as Host[], fromHold);
      if (result === 'needs_review') held++;
      if (result === 'failed') unfit++;
      if (result === 'ready') {
        const notices = noticesForJob();
        notices.made.push(planned.number);
        // The first episode is worth hearing about while the rest are still being made.
        const later = state.plan.episodes.filter((p) => {
          if (p.number <= planned.number) return false;
          const r = episodes.find((e) => e.number === p.number)!;
          return r.status !== 'ready' && r.status !== 'needs_review' && !isRejected(r);
        });
        if (!notices.first && later.length > 0) {
          notices.first = true;
          await saveState(db, job.id, state);
          const title = await seriesTitle();
          await tell({
            title: `Episode ${planned.number} is ready`,
            body: `“${title}”: ${naturalText(planned.title)}. ${later.length === 1 ? `Episode ${later[0]!.number} is` : 'The rest are'} on the way.`,
            url: `/series/${seriesId}#${row.id}`,
          });
        }
      }
    }
    // Every episode of a podcast in the same voices: episodes recorded in Gemini's voices before its allowance
    // ran out are recorded again with the podcast's stand-ins.
    if (state.voiceFallback && Object.keys(state.voiceFallback).length) {
      await saveState(db, job.id, state);
      const again = await harmoniseSeriesVoices(deps, seriesId!, { signal: stop.signal, onProgress: async () => void (await extendLease(db, job.id, deps.workerId, lease)) });
      if (again) log('earlier episodes recorded again in the podcast\'s voices', { jobId: job.id, episodes: again });
      const [fresh] = await db.select({ state: schema.generationJob.state }).from(schema.generationJob).where(eq(schema.generationJob.id, job.id));
      const fb = (fresh?.state as JobState | undefined)?.voiceFallback;
      if (fb) state.voiceFallback = fb;
      if ((fresh?.state as JobState | undefined)?.voicesMatched) state.voicesMatched = true;
    }

    const kept = state.plan.episodes.filter((p) => !isRejected(episodes.find((e) => e.number === p.number)!)).length;
    if (held > 0 || unfit > 0 || kept === 0) {
      let notified = false;
      if (held > 0 && deps.notifyAdmins) {
        notified = await deps
          .notifyAdmins(
            `ThinkMade: ${held} episode${held > 1 ? 's' : ''} held for quality review`,
            `"${state.understanding?.seriesTitle ?? 'A series'}" has ${held} episode${held > 1 ? 's' : ''} that did not pass automatic review. Review them in Admin → Quality.`,
          )
          .catch(() => false);
      }
      const missing = held + unfit;
      const all = missing === kept;
      const team = notified ? ' Our team has been notified.' : '';
      const again = unfit > 0 ? ' You can make them again from the podcast page.' : '';
      const message = all
        ? `Your podcasts did not pass our quality review, so we did not record them.${team}${unfit > 0 ? again : ' Please try rephrasing your question.'}`
        : `${missing} episode${missing > 1 ? 's' : ''} did not pass our quality review and ${missing > 1 ? 'were' : 'was'} not recorded.${team}${again} The rest are ready.`;
      await db.insert(schema.usageMetric).values({ metric: 'llm_tokens', value: state.tokens ?? 0, userId: job.user_id, jobId: job.id });
      return await finalise('failed', message);
    }

    async function writeAndVoiceEpisode(ep: PlannedEpisode, episodeId: string, format: EpisodeFormat, episodeHosts: Host[], fromHold = false): Promise<'ready' | 'needs_review' | 'failed'> {
      // Voices are checked and locked before a word is written: a series host keeps the series' voice in every
      // episode, every voice matches its host's gender (and name), and no two hosts share one.
      const locked = episodeHosts.map((h) => {
        const series = state.hosts?.find((x) => x.id === h.id && x.name === h.name);
        return series ? { ...h, voice: series.voice, ...(series.gender ? { gender: series.gender } : {}) } : h;
      });
      // A correction is the same every time (seeded by the podcast) and is kept for the whole podcast, so a
      // host never gets a different voice in a later episode.
      const cast = verifyCast(locked, { pool, language, random: seededRandom(hashString(seriesId ?? job.id)) });
      const hosts = cast.hosts;
      if (cast.fixes.length && state.hosts) {
        let changed = false;
        state.hosts = state.hosts.map((sh) => {
          const fixed = hosts.find((h) => h.id === sh.id && h.name === sh.name);
          if (!fixed || (fixed.voice === sh.voice && fixed.gender === sh.gender)) return sh;
          changed = true;
          return { ...sh, voice: fixed.voice, ...(fixed.gender ? { gender: fixed.gender } : {}) };
        });
        if (changed) await saveState(db, job.id, state);
      }
      if (cast.fixes.length || hosts.some((h, i) => h.voice !== episodeHosts[i]?.voice || h.gender !== episodeHosts[i]?.gender)) {
        if (cast.fixes.length) log('voices corrected before writing', { jobId: job.id, episode: ep.number, fixes: cast.fixes });
        await db.update(schema.episode).set({ hosts }).where(eq(schema.episode.id, episodeId));
      }
      // The book the episode is built on, with what it is actually about, so its stories and ideas are the book's.
      const episodeBooks = [ep.primaryModelSlug, ...ep.supportingModelSlugs].flatMap((sl) => state.research![sl]?.books ?? []);
      const sameTitle = (a: string, b: string) => a.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() === b.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      const anchor = episodeBooks.find((b) => !!ep.book && (sameTitle(b.title, ep.book) || sameTitle(b.title.split(':')[0]!, ep.book.split(':')[0]!))) ?? episodeBooks[0];
      const anchorBook = anchor ? { title: anchor.title, author: anchor.authors.join(', '), ...(anchor.about ? { about: anchor.about } : {}) } : null;
      const hostIds: string[] = hosts.map((h) => h.id);
      // Natural (Gemini) voices perform a few cues, like a laugh, that the writer may use.
      const naturalVoices = hosts.every((h) => isGeminiVoice(h.voice) && deps.tts.handles?.(h.voice) === true);
      // Lines are never moved to another speaker: a line written for someone who isn't in this episode (a
      // character acted out in their own voice) would be heard in the wrong voice, so the section is rewritten.
      const castProblems = (segs: Array<{ speaker: string; text: string }>): string[] => [
        ...uncastLines(segs, hostIds).slice(0, 1).map((x) => `A line was written for speaker ${x.speaker}, who isn't in this episode ("${x.text.slice(0, 60)}"). Only ${hosts.map((h) => `${h.id} (${h.name})`).join(', ')} speak; tell anyone else's words in the hosts' own narration.`),
        ...wrongIdentities(segs, hosts).slice(0, 1).map((x) => `${x.speaker} introduces themself as "${x.claims}". Every speaker is only ever themself; tell other people's words in narration.`),
      ];
      const totalWords = WORDS_PER_MINUTE * options.lengthMinutes;
      const perSection = Math.round(totalWords / ep.sections.length);
      const key = String(ep.number);
      state.scripts![key] ??= { sections: [] };
      const quality = options.quality ?? { minScore: 4, maxRevisions: 2 };
      await db.update(schema.episode).set({ status: 'scripting' }).where(eq(schema.episode.id, episodeId));

      const showFormat = episodeShowFormat(state.showFormat ?? 'conversation', hosts.length);
      const nameFor = (id: string) => hosts.find((h) => h.id === id)?.name ?? id;
      const progress = state.scripts![key]!;
      spendingOn = key;
      const allowance = episodeTokenAllowance(options.lengthMinutes);
      // Out of budget: this episode's own allowance, or the series' cap. The series' cap (an administrator's
      // setting) never leaves later episodes less than their own share.
      const seriesCap = Math.max(options.maxTokens ?? 0, 100_000 + (state.plan?.episodes.length ?? 1) * allowance);
      // Each round of the automatic quality editor brings another episode's allowance with it.
      const outOfBudget = () => {
        const extra = (progress.agentRounds ?? 0) * allowance;
        return (progress.tokens ?? 0) >= allowance + extra || state.tokens! >= seriesCap + extra;
      };
      const agentOn = options.qualityAgent === true;
      const agentRoundsAllowed = 2;
      /** Openings, sign-offs and repeated sentences in the wrong place are taken out (see repairScript). */
      const repair = () => {
        // A section written with two people's lines the wrong way round is swapped back first (each section is
        // written on its own, so only the section that has it); then single lines are given back to the person
        // who says them (two-person episodes); then openings, sign-offs and repeats in the wrong place go.
        progress.sections.forEach((d, k) => {
          const pair = swappedSpeakers(d.segments, hosts);
          if (!pair) return;
          const [a, b] = pair;
          d.segments = d.segments.map((x) => (x.speaker === a ? { ...x, speaker: b } : x.speaker === b ? { ...x, speaker: a } : x)) as typeof d.segments;
          log('swapped speakers put right', { jobId: job.id, episode: ep.number, section: k + 1, hosts: pair.map((id) => hosts.find((h) => h.id === id)?.name) });
        });
        // Written English turned into the way people say it ("it is" → "it's", "Furthermore," → "And").
        if (language === 'en') {
          for (const d of progress.sections) d.segments = d.segments.map((x) => ({ ...x, text: spokenStyle(x.text) })) as typeof d.segments;
        }
        const people = fixSpeakers(progress.sections.map((d) => d.segments), hosts);
        const fixed = repairScript(people.sections, { totalSections: ep.sections.length, ...(options.brandMentions ? { brand: BRAND.name } : {}) });
        if (!fixed.removed.length && !people.moved) return;
        progress.sections = progress.sections.map((d, k) => ({ ...d, segments: fixed.sections[k]! as typeof d.segments }));
        log('script repaired', { jobId: job.id, episode: ep.number, linesToRightSpeaker: people.moved, removed: fixed.removed.map((x) => x.slice(0, 80)) });
      };
      const writeSection = async (i: number, revision?: { notes: string; problems: string[]; previous: string }) => {
        // The exact end of the section before, so the conversation carries on rather than restarting.
        const previousLines = i > 0 ? (progress.sections[i - 1]?.segments ?? []).slice(-4).map((x) => `${nameFor(x.speaker)}: ${x.text}`) : [];
        let castIssues: string[] = [];
        const draft = async () => runner.run('script', () =>
          chat('script', SCRIPT_TASK, {
            seriesTitle: state.understanding!.seriesTitle,
            show,
            showFormat,
            ...(naturalVoices ? { naturalVoices: true } : {}),
            episode: { number: ep.number, title: ep.title, learningObjective: ep.learningObjective, outcomes: ep.outcomes, keyTakeaways: ep.keyTakeaways, examples: ep.examples, hook: ep.hook, throughline: ep.throughline },
            primaryModel: state.models!.find((m) => m.slug === ep.primaryModelSlug),
            supportingModels: ep.supportingModelSlugs.map((s) => state.models!.find((m) => m.slug === s)?.name).filter(Boolean),
            verifiedBooks: [ep.primaryModelSlug, ...ep.supportingModelSlugs].flatMap((s) => state.research![s]?.books ?? []).map((b) => ({ title: b.title, author: b.authors.join(', ') })),
            ...(anchorBook ? { book: anchorBook } : {}),
            hosts: hostsForPrompt(hosts),
            format,
            ...listener,
            section: { index: i + 1, of: ep.sections.length, heading: ep.sections[i]!.heading, goal: ep.sections[i]!.goal },
            isFirstSection: i === 0,
            isLastSection: i === ep.sections.length - 1,
            earlierSections: progress.sections.slice(0, i).map((d) => d.summary),
            ...(previousLines.length ? { previousLines } : {}),
            targetWords: perSection,
            listenerObjective: state.understanding!.objective,
            ...(revision ? { revision: { instruction: 'Rewrite this section to fix the reviewer\'s problems. Keep what works.', reviewerNotes: revision.notes, problems: revision.problems, previousText: revision.previous } } : {}),
            ...(!revision && progress.issues?.length ? { qualityIssues: progress.issues } : {}),
            ...(progress.editor ? { editorReview: progress.editor } : {}),
            ...(castIssues.length ? { castProblems: castIssues } : {}),
          }, scriptSectionSchema, 6000),
          ep.number,
          `section ${i + 1} of ${ep.sections.length}${revision ? ' (revision)' : ''}${castIssues.length ? ' (recast)' : ''}`,
        );
        let section = await draft();
        section.segments = splitLongLines(cleanSpeakerLabels(section.segments, hosts));
        // A section with a line for someone not in the episode is written again (twice at most); one that still
        // has it fails the automatic checks and is rewritten or held, never recorded.
        for (let again = 0; again < 2 && castProblems(section.segments).length; again++) {
          castIssues = castProblems(section.segments);
          section = await draft();
          section.segments = splitLongLines(cleanSpeakerLabels(section.segments, hosts));
        }
        // Smaller models often stop short; ask them to continue rather than accept a short episode.
        for (let topUp = 0; topUp < 2; topUp++) {
          const words = section.segments.reduce((n, x) => n + countWords(x.text), 0);
          if (words >= perSection * 0.8) break;
          const tail = section.segments.slice(-3).map((x) => `${nameFor(x.speaker)}: ${x.text}`).join('\n').slice(-1500);
          const more = await runner.run('script', () =>
            chat('script', SCRIPT_TASK, {
              episode: { number: ep.number, title: ep.title, outcomes: ep.outcomes },
              hosts: hostsForPrompt(hosts),
              format,
              show,
              showFormat,
              ...(naturalVoices ? { naturalVoices: true } : {}),
              ...listener,
              section: { index: i + 1, of: ep.sections.length, heading: ep.sections[i]!.heading, goal: ep.sections[i]!.goal },
              // The middle of the episode: carry on the conversation, never open (or close) the show again.
              isFirstSection: false,
              isLastSection: i === ep.sections.length - 1,
              earlierSections: [...progress.sections.slice(0, i).map((d) => d.summary), section.summary].filter(Boolean),
              continueFrom: tail,
              ...(progress.editor ? { editorReview: progress.editor } : {}),
              wordsNeeded: perSection - words,
              targetWords: perSection - words,
            }, scriptSectionSchema, 6000),
            ep.number,
            `section ${i + 1} continued`,
          );
          const extra = splitLongLines(cleanSpeakerLabels(more.segments, hosts));
          if (castProblems(extra).length) break;
          section.segments.push(...extra);
        }
        progress.sections[i] = { segments: section.segments, summary: section.summary };
        repair();
        await saveState(db, job.id, state);
      };

      for (let i = progress.sections.length; i < ep.sections.length; i++) await writeSection(i);

      /** Lines written for the wrong person are given back (see repair). */
      const fixSwappedSpeakers = async () => {
        repair();
        await saveState(db, job.id, state);
      };

      // Quality gate: review, revise, and only voice a script that passes (or that a person approved).
      const [humanApproval] = await db
        .select({ id: schema.episodeQualityCheck.id })
        .from(schema.episodeQualityCheck)
        .where(and(eq(schema.episodeQualityCheck.episodeId, episodeId), eq(schema.episodeQualityCheck.checkedBy, 'human'), eq(schema.episodeQualityCheck.passed, 1)));
      // Each draft is reviewed and its weak sections rewritten up to maxRevisions times. A draft that still fails
      // is replaced by a fresh one, told what went wrong, up to maxRegenerations times; only then is the
      // episode held for a person to review.
      const maxRegenerations = quality.maxRegenerations ?? 2;
      /** The other finished episodes of this podcast, to catch lines this one repeats from them. */
      let earlier: string[] | null = null;
      const earlierTranscripts = async () =>
        (earlier ??= (await db.select({ t: schema.episode.transcript, id: schema.episode.id }).from(schema.episode).where(and(eq(schema.episode.seriesId, seriesId!), eq(schema.episode.status, 'ready'))))
          .filter((r) => r.id !== episodeId && !!r.t)
          .map((r) => r.t!));
      /** What the episode is about, which it may name as often as it needs to. */
      const keyTerms = [ep.title, state.understanding?.seriesTitle ?? '', ep.book ?? '', anchorBook?.title ?? '', ...[ep.primaryModelSlug, ...(ep.supportingModelSlugs ?? [])].map((slug) => state.models?.find((m) => m.slug === slug)?.name ?? slug.replace(/-/g, ' '))].filter(Boolean);
      type Verdict = { passed: boolean; agg: Judgement; checks: CheckProblem[]; notes: string[]; repetition: RepetitionReport | null };

      /**
       * The automatic quality editor (when switched on), in place of holding the episode for a person: it reads
       * the whole script with the podcast's context and every finding, works out why the drafts keep failing,
       * and has the episode rewritten with its instructions. After its last round the best draft is recorded if
       * it is close to the standard; otherwise the episode is marked as not made.
       */
      const qualityEditor = async (verdict: Verdict): Promise<'rewritten' | 'record' | 'failed'> => {
        const repetition = verdict.repetition ?? repetitionReport(progress.sections.map((d) => d.segments), { hostNames: hosts.map((h) => h.name), earlierEpisodes: await earlierTranscripts(), keyTerms });
        if ((progress.agentRounds ?? 0) >= agentRoundsAllowed) {
          const best = progress.best;
          const decision = best ? finalDecision(best, quality.minScore) : { record: false, reason: 'No draft came close to the standard.' };
          progress.reviews = (progress.reviews ?? 0) + 1;
          await db
            .insert(schema.episodeQualityCheck)
            .values({ episodeId, revision: progress.reviews, passed: decision.record ? 1 : 0, scores: best?.scores ?? verdict.agg.scores, notes: [`Quality editor's decision: ${decision.reason}`], checkedBy: 'agent' })
            .onConflictDoNothing();
          log(decision.record ? 'quality editor recorded the best draft' : 'quality editor could not bring the episode to standard', { jobId: job.id, episode: ep.number, reason: decision.reason, bestScore: best?.score });
          if (decision.record && best) {
            progress.sections = best.sections;
            await saveState(db, job.id, state);
            return 'record';
          }
          progress.gaveUp = true;
          await saveState(db, job.id, state);
          await db.update(schema.episode).set({ status: 'failed', script: progress.sections.flatMap((d) => d.segments) }).where(eq(schema.episode.id, episodeId));
          return 'failed';
        }
        const round = (progress.agentRounds ?? 0) + 1;
        const done = progress.sections;
        const limit = (await deps.llm('plan')).requestTokenLimit;
        const maxWords = limit ? Math.max(1200, Math.floor((limit - 3800) / 1.4)) : 7000;
        const plan = await runner.run(
          'validate',
          () =>
            chat('plan', QUALITY_AGENT_TASK, {
              editorReview: true,
              podcast: {
                title: state.understanding!.seriesTitle,
                listenerObjective: state.understanding!.objective,
                otherEpisodes: state.plan!.episodes.filter((e) => e.number !== ep.number).map((e) => ({ number: e.number, title: e.title, keyTakeaways: e.keyTakeaways })),
              },
              episode: { number: ep.number, title: ep.title, learningObjective: ep.learningObjective, outcomes: ep.outcomes, keyTakeaways: ep.keyTakeaways, examples: ep.examples, hook: ep.hook, throughline: ep.throughline, sections: ep.sections },
              show,
              showFormat,
              format,
              hosts: hostsForPrompt(hosts),
              ...listener,
              ...(anchorBook ? { book: anchorBook } : {}),
              targetWords: totalWords,
              review: { scores: verdict.agg.scores, minimumScore: quality.minScore, problems: verdict.notes.slice(0, 30), revisionNotes: verdict.agg.revisionNotes },
              automaticChecks: verdict.checks.map((c) => `${c.section ? `Section ${c.section}: ` : ''}${c.message}`),
              repetition: repetitionNotes(repetition, 20),
              earlierEditorDirectives: progress.editor?.directives ?? [],
              draftsSoFar: (progress.regenerations ?? 0) + 1,
              script: scriptForEditor(done.map((d, i) => ({ heading: ep.sections[i]?.heading ?? `Section ${i + 1}`, segments: d.segments })), maxWords, nameFor),
            }, editorPlanSchema, 3000),
          ep.number,
          `quality editor, round ${round}`,
        );
        progress.agentRounds = round;
        progress.editor = mergeDirectives(progress.editor, plan, repetition);
        progress.reviews = (progress.reviews ?? 0) + 1;
        await db
          .insert(schema.episodeQualityCheck)
          .values({ episodeId, revision: progress.reviews, passed: 0, scores: verdict.agg.scores, notes: [`Quality editor (round ${round}, ${plan.approach === 'redraft' ? 'fresh draft' : 'rewrite'}): ${plan.assessment}`, ...plan.rootCauses.map((r) => `Cause: ${r}`), ...plan.directives.map((d) => `Directive: ${d}`)].slice(0, 40), checkedBy: 'agent' })
          .onConflictDoNothing();
        await saveState(db, job.id, state);
        log('quality editor rewriting the episode', { jobId: job.id, episode: ep.number, round, approach: plan.approach, directives: plan.directives.length, banned: progress.editor.bannedPhrases.length });
        const targets = [...new Set(plan.sections.map((x) => x.number))].filter((n) => n >= 1 && n <= ep.sections.length).sort((a, b) => a - b);
        if (plan.approach === 'redraft' || targets.length === 0 || done.length < ep.sections.length) {
          progress.sections = [];
          for (let i = 0; i < ep.sections.length; i++) await writeSection(i);
        } else {
          for (const n of targets) {
            const sec = plan.sections.find((x) => x.number === n)!;
            await writeSection(n - 1, { notes: sec.instructions || plan.assessment, problems: [...sec.problems, ...plan.directives].slice(0, 20), previous: done[n - 1]!.segments.map((x) => x.text).join(' ').slice(0, 6000) });
          }
        }
        return 'rewritten';
      };

      // An episode that was held for a person before the editor was switched on has already been through every
      // rewrite and fresh draft: if its draft still fails review, it goes straight to the editor.
      let straightToEditor = fromHold && agentOn && progress.sections.length > 0;
      if (straightToEditor) progress.regenerations = Math.max(progress.regenerations ?? 0, maxRegenerations);
      for (let revision = 1; !humanApproval; revision++) {
        await fixSwappedSpeakers();
        const done = progress.sections;
        const reviewNumber = (progress.reviews ?? 0) + 1;
        const verdict = await runner.run('validate', async () => {
          const sections = done.map((d) => d.segments);
          const checks = scriptChecks(sections, { targetWords: totalWords, format, hostIds, hosts, cues: naturalVoices, ...(options.brandMentions ? { brand: BRAND.name } : {}) });
          // Review windows must fit the review model's request limit: about 1.4 tokens a word, plus room for instructions and the verdict.
          const limit = (await deps.llm('validate')).requestTokenLimit;
          const windowWords = limit ? Math.max(1000, Math.floor((limit - 2000 - 1500) / 1.4)) : 4500;
          const windows = judgeWindows(sections.map((segs) => segs.reduce((n, x) => n + countWords(x.text), 0)), windowWords);
          const judgements: Judgement[] = [];
          for (const w of windows) {
            judgements.push(
              await chat('validate', VALIDATE_TASK, {
                episode: { title: ep.title, learningObjective: ep.learningObjective, outcomes: ep.outcomes, hook: ep.hook, throughline: ep.throughline, primaryModel: state.models!.find((m) => m.slug === ep.primaryModelSlug)?.name },
                show,
                showFormat,
                verifiedBooks: [ep.primaryModelSlug, ...ep.supportingModelSlugs].flatMap((s) => state.research![s]?.books ?? []).map((b) => ({ title: b.title, author: b.authors.join(', ') })),
                ...(anchorBook ? { book: anchorBook } : {}),
                format,
                hosts: hostsForPrompt(hosts),
                ...listener,
                sections: w.map((i) => ({ number: i + 1, heading: ep.sections[i]!.heading, text: done[i]!.segments.map((x) => `${x.speaker}: ${x.text}`).join('\n') })),
                windowCoversWholeEpisode: windows.length === 1,
              }, judgementSchema, 2000),
            );
          }
          const agg = aggregateJudgements(judgements);
          const failing = failingCriteria(agg.scores, quality.minScore);
          // With the quality editor on, repetition is judged strictly too: repeated phrases, sentences, verbal tics,
          // overused words and lines lifted from earlier episodes all send the script back.
          const repetition = agentOn ? repetitionReport(sections, { hostNames: hosts.map((h) => h.name), earlierEpisodes: await earlierTranscripts(), keyTerms }) : null;
          const passed = failing.length === 0 && checks.length === 0 && !repetition?.failed;
          const notes = [...failing.map((c) => `Below standard: ${CRITERIA_LABELS[c]}.`), ...checks.map((c) => c.message), ...(repetition?.failed ? repetitionNotes(repetition, 8) : []), ...agg.problems];
          await db
            .insert(schema.episodeQualityCheck)
            .values({ episodeId, revision: reviewNumber, passed: passed ? 1 : 0, scores: agg.scores, notes, checkedBy: 'auto' })
            .onConflictDoUpdate({ target: [schema.episodeQualityCheck.episodeId, schema.episodeQualityCheck.revision], set: { passed: passed ? 1 : 0, scores: agg.scores, notes } });
          return { passed, agg, checks, notes, repetition } satisfies Verdict;
        }, ep.number, `review ${reviewNumber}`);
        progress.reviews = reviewNumber;
        if (agentOn && verdict.repetition) {
          const score = draftScore(verdict.agg.scores, verdict.checks, verdict.repetition);
          const candidate = { score, scores: verdict.agg.scores, checks: verdict.checks, repetition: verdict.repetition };
          if (betterDraft(candidate, progress.best, quality.minScore)) progress.best = { sections: structuredClone(done), ...candidate };
        }
        await saveState(db, job.id, state);
        if (verdict.passed) break;
        if (outOfBudget()) {
          // No more polishing: a script that passes the automatic checks (length, no stage directions, every
          // host speaking…) is recorded; one that doesn't is held for a person. The rest of the series goes on.
          if (verdict.checks.length === 0 && !verdict.repetition?.failed) {
            log('episode recorded at its budget', { jobId: job.id, episode: ep.number, tokens: progress.tokens, notes: verdict.notes.slice(0, 5) });
            break;
          }
          if (agentOn) {
            const next = await qualityEditor(verdict);
            if (next === 'record') break;
            if (next === 'failed') {
              spendingOn = null;
              return 'failed';
            }
            revision = 0;
            continue;
          }
          await db.update(schema.episode).set({ status: 'needs_review', script: done.flatMap((d) => d.segments) }).where(eq(schema.episode.id, episodeId));
          log('episode held for review at its budget', { jobId: job.id, episode: ep.number, tokens: progress.tokens });
          spendingOn = null;
          return 'needs_review';
        }
        if (revision > quality.maxRevisions || straightToEditor) {
          straightToEditor = false;
          if ((progress.regenerations ?? 0) < maxRegenerations) {
            // Start the episode again from a blank page, carrying what every failed draft was marked down for.
            progress.issues = [...new Set([...(progress.issues ?? []), ...verdict.notes, ...(verdict.agg.revisionNotes ? [verdict.agg.revisionNotes] : [])])].slice(-20);
            progress.regenerations = (progress.regenerations ?? 0) + 1;
            progress.sections = [];
            await saveState(db, job.id, state);
            log('episode redrafted after failing review', { jobId: job.id, episode: ep.number, draft: progress.regenerations + 1, issues: progress.issues.length });
            for (let i = 0; i < ep.sections.length; i++) await writeSection(i);
            revision = 0;
            continue;
          }
          if (agentOn) {
            const next = await qualityEditor(verdict);
            if (next === 'record') break;
            if (next === 'failed') {
              spendingOn = null;
              return 'failed';
            }
            revision = 0;
            continue;
          }
          await db.update(schema.episode).set({ status: 'needs_review', script: done.flatMap((d) => d.segments) }).where(eq(schema.episode.id, episodeId));
          log('episode held for review', { jobId: job.id, episode: ep.number });
          spendingOn = null;
          return 'needs_review';
        }
        const wholeScript = verdict.checks.some((c) => c.section === null);
        const targets = new Set<number>(wholeScript ? ep.sections.map((_, i) => i + 1) : [...verdict.agg.sectionsToRevise, ...verdict.checks.map((c) => c.section!).filter(Boolean)]);
        if (targets.size === 0) ep.sections.forEach((_, i) => targets.add(i + 1));
        for (const n of [...targets].filter((n) => n >= 1 && n <= ep.sections.length).sort((a, b) => a - b)) {
          await writeSection(n - 1, { notes: verdict.agg.revisionNotes, problems: verdict.notes, previous: done[n - 1]!.segments.map((x) => x.text).join(' ').slice(0, 6000) });
        }
      }

      spendingOn = null;
      await fixSwappedSpeakers();
      const done = progress.sections;
      const segments = done.flatMap((d) => d.segments);
      // Last check before audio: every line belongs to a host of this episode who speaks only as themself, and
      // every host's voice is right. A script that still fails is held for a person, never recorded wrongly.
      const final = verifyCast(hosts, { pool, language });
      if (final.fixes.length) throw new Error(`Voice check failed before recording: ${final.fixes.join('; ')}`);
      const unfit = castProblems(segments);
      if (unfit.length) {
        await db.update(schema.episode).set({ status: 'needs_review', script: segments }).where(eq(schema.episode.id, episodeId));
        log('episode held for review: a line is in the wrong voice', { jobId: job.id, episode: ep.number, problems: unfit });
        spendingOn = null;
        return 'needs_review';
      }
      log('voices checked', { jobId: job.id, episode: ep.number, cast: hosts.map((h) => `${h.name}=${voiceInfo(h.voice)?.name ?? h.voice} (${h.gender ?? '?'})`) });
      const nameOf = (id: string) => hosts.find((h) => h.id === id)?.name ?? 'Host';
      const voiceOf = (id: string) => hosts.find((h) => h.id === id)?.voice ?? options.voices.single;
      await db.update(schema.episode).set({ status: 'synthesizing', script: segments }).where(eq(schema.episode.id, episodeId));
      const workDir = join(deps.workDir, job.id);
      mkdirSync(workDir, { recursive: true });
      const outFile = join(workDir, `${episodeId}.mp3`);
      // Gemini's voices while its allowance lasts. Once it runs out for this podcast, the episode (and the rest of
      // the podcast) is voiced with matched stand-ins instead of waiting for the allowance to reset.
      const standIns = () => {
        try {
          state.voiceFallback = fallbackVoices(hosts.map((h) => h.voice), { pool: allowed, existing: state.voiceFallback, others: hosts.filter((h) => !isGeminiVoice(h.voice)).map((h) => h.voice), usable: (v) => deps.tts.handles?.(v) !== false });
        } catch (err) {
          throw new VoiceCheckError(err instanceof Error ? err.message : String(err));
        }
        return (v: string) => state.voiceFallback?.[v] ?? v;
      };
      // The voices actually heard: one per person, none shared, each the right gender. Checked again here
      // because stand-in voices are chosen after the cast was verified.
      const checkVoices = (voiceFor: (v: string) => string) => {
        const heard = hosts.map((h) => ({ h, v: voiceInfo(voiceFor(h.voice)), want: genderOfName(h.name) ?? h.gender }));
        const problem = heard.some(({ v }) => !v)
          ? 'a voice is missing'
          : heard.some(({ v, want }) => want && v!.gender !== want)
            ? 'a voice is the wrong gender'
            : new Set(heard.map(({ v }) => v!.id)).size < heard.length
              ? 'two people would share a voice'
              : null;
        if (problem) throw new VoiceCheckError(`${problem} (${heard.map(({ h, v }) => `${h.name}=${v?.name ?? '?'}`).join(', ')})`);
      };
      const speakWith = (voiceFor: (v: string) => string) => (checkVoices(voiceFor), runner.run('synthesize', () =>
        assembleEpisode({
          signal: stop.signal,
          takeCache: storageTakeCache(deps.storage),
          // Section boundaries get a longer breath; the rest of the pacing follows the lines themselves.
          turns: done.flatMap((d, si) => d.segments.map((s, k) => ({ voice: voiceFor(voiceOf(s.speaker)), speaker: nameFor(s.speaker), text: s.text, ...(si > 0 && k === 0 ? { sectionBreak: true } : {}) }))),
          pacing: production.pacing,
          expressiveness: production.expressiveness,
          natural: options.naturalDelivery === true,
          language,
          tts: deps.tts,
          outFile,
          workDir,
          bitrateKbps: options.bitrateKbps,
          onProgress: async () => {
            await extendLease(db, job.id, deps.workerId, lease);
          },
        }),
        ep.number,
      ));
      const usesGemini = hosts.some((h) => isGeminiVoice(h.voice));
      let audio: Awaited<ReturnType<typeof speakWith>>;
      try {
        if (usesGemini && Object.keys(state.voiceFallback ?? {}).length) {
          audio = await speakWith(standIns());
        } else {
          try {
            audio = await speakWith((v) => v);
          } catch (err) {
            // A short wait is waited out (the step is retried later); a used-up daily allowance is not.
            if (!(usesGemini && err instanceof TtsRateLimitedError && err.retryAfterMs > VOICE_WAIT_LIMIT_MS)) throw err;
            const voiceFor = standIns();
            await saveState(db, job.id, state);
            log('voice allowance used up: using stand-in voices for this podcast', { jobId: job.id, episode: ep.number, voices: state.voiceFallback });
            audio = await speakWith(voiceFor);
          }
        }
      } catch (err) {
        // Never recorded with a shared or wrong-gender voice: held for a person instead.
        if (!(err instanceof VoiceCheckError)) throw err;
        await db.update(schema.episode).set({ status: 'needs_review', script: segments }).where(eq(schema.episode.id, episodeId));
        log('episode held for review: voice check failed', { jobId: job.id, episode: ep.number, reason: err.message });
        return 'needs_review';
      }
      if (usesGemini && Object.keys(state.voiceFallback ?? {}).length) {
        // The episode shows the voices it was actually recorded with.
        await db.update(schema.episode).set({ hosts: hosts.map((h) => ({ ...h, voice: state.voiceFallback?.[h.voice] ?? h.voice })) }).where(eq(schema.episode.id, episodeId));
      }
      // Each version of an episode has its own file, so making it again never overwrites the version kept to go back to.
      const [{ version } = { version: 1 }] = await db.select({ version: schema.episode.version }).from(schema.episode).where(eq(schema.episode.id, episodeId));
      const audioKey = `audio/${seriesId}/${episodeId}${version > 1 ? `-v${version}` : ''}.mp3`;
      await deps.storage.putFile(audioKey, outFile, 'audio/mpeg');
      rmSync(outFile, { force: true });
      audioSeconds += audio.durationSeconds;
      const transcript = segments.map((s) => (format !== 'single' ? `${nameOf(s.speaker)}: ${s.text}` : s.text)).join('\n\n');
      await db
        .update(schema.episode)
        .set({ status: 'ready', audioKey, audioBytes: audio.bytes, durationSeconds: audio.durationSeconds, transcript })
        .where(eq(schema.episode.id, episodeId));
      await db.insert(schema.usageMetric).values({ metric: 'tts_seconds', provider: deps.tts.name, value: audio.durationSeconds, userId: job.user_id, jobId: job.id });
      await db
        .update(schema.generationJob)
        .set({ audioSecondsGenerated: sql`${schema.generationJob.audioSecondsGenerated} + ${audio.durationSeconds}` })
        .where(eq(schema.generationJob.id, job.id));
      log('episode ready', { jobId: job.id, episode: ep.number, seconds: Math.round(audio.durationSeconds), audioChecks: audio.checks });
      // The job is getting somewhere: a later hiccup starts its waits short again instead of where an earlier
      // run of limits left them (they had grown to 30 minutes and stayed there for the rest of the podcast).
      if (state.rateLimitRetries || state.rateLimitedSince) {
        delete state.rateLimitRetries;
        delete state.rateLimitedSince;
        await saveState(db, job.id, state).catch(() => {});
      }
      if (options.maxAudioMinutes && audioSeconds / 60 > options.maxAudioMinutes) {
        throw new PermanentJobError(`This series hit its audio budget (${options.maxAudioMinutes} minutes).`);
      }
      return 'ready';
    }

    // 8. Publish
    await runner.checkOwnership();
    await runner.run('publish', async () => {
      await db.update(schema.podcastSeries).set({ status: 'ready' }).where(eq(schema.podcastSeries.id, seriesId!));
      if (options.visibility === 'public' && deps.embedder) {
        // Search indexing is best-effort: a finished series must not be reported as failed because of it.
        try {
          await indexSeriesEmbedding(db, deps.embedder, seriesId!);
        } catch (err) {
          log('search indexing failed', { jobId: job.id, message: err instanceof Error ? err.message : String(err) });
        }
      }
    });
    await db.insert(schema.usageMetric).values({ metric: 'llm_tokens', value: state.tokens ?? 0, userId: job.user_id, jobId: job.id });
    await db
      .update(schema.generationJob)
      .set({ status: 'succeeded', currentStage: 'publish', finishedAt: new Date(), lockedBy: null, lockedUntil: null, error: null, state: state as Record<string, unknown> })
      .where(and(eq(schema.generationJob.id, job.id), eq(schema.generationJob.lockedBy, deps.workerId)));
    await tellReady();
    return 'succeeded';
  } catch (err) {
    if (err instanceof LostLeaseError || stop.signal.aborted) {
      const [now] = await db.select({ status: schema.generationJob.status }).from(schema.generationJob).where(eq(schema.generationJob.id, job.id));
      if (now?.status === 'cancelled') {
        // The listener cancelled. Tidy again in case anything was written while we stopped.
        if (seriesId) await settleCancelledSeries(db, seriesId);
        log('job cancelled', { jobId: job.id });
        return 'cancelled';
      }
      log('lost lease; another worker owns this job', { jobId: job.id });
      return 'lost_lease';
    }
    // The language model's or the voice service's allowance is used up: wait for it to reset.
    const voiceLimited = err instanceof TtsRateLimitedError;
    const rateLimitedNow = (err instanceof LlmError && err.status === 429) || voiceLimited;
    if (rateLimitedNow) {
      state.rateLimitRetries = (state.rateLimitRetries ?? 0) + 1;
      state.rateLimitedSince ??= Date.now();
    }
    await saveState(db, job.id, state).catch(() => {});
    const message = err instanceof Error ? err.message : String(err);
    if (err instanceof JobCancelledError) {
      await finalise('cancelled', 'Cancelled.');
      return 'cancelled';
    }
    const rateLimited = rateLimitedNow && Date.now() - (state.rateLimitedSince ?? Date.now()) < RATE_LIMIT_PATIENCE_MS;
    if (rateLimitedNow && !rateLimited) {
      const outcome = await finalise('failed', voiceLimited ? "The voice service's usage limit was reached. Please try again later." : 'The AI service is busy right now (its usage limit was reached). Please try again later.');
      return outcome;
    }
    // A rejected key (401/403) won't fix itself by retrying.
    const rejectedKey = err instanceof LlmError && (err.status === 401 || err.status === 403);
    const permanent = err instanceof PermanentJobError || err instanceof ProviderNotConfiguredError || rejectedKey;
    if (!permanent && (rateLimited || job.attempts < job.max_attempts)) {
      // A daily allowance resets hours later: wait for the time the provider gave (up to 6 hours at a time)
      // instead of using up the retries in an hour.
      const retryAfterMs = err instanceof LlmError ? err.retryAfterMs : err instanceof TtsRateLimitedError ? err.retryAfterMs : undefined;
      const resetSeconds = retryAfterMs ? Math.ceil(retryAfterMs / 1000) + 60 : 0;
      // When the providers said when the soonest of them is free again, wait just that long; doubling only
      // when nobody said.
      const delay = rateLimited ? rateLimitDelay(state.rateLimitRetries ?? 1, resetSeconds) : 15 * 2 ** (job.attempts - 1);
      await requeueJob(db, job.id, delay, message, !rateLimited, deps.workerId);
      log('job requeued', { jobId: job.id, attempt: job.attempts, delay, message });
      return 'requeued';
    }
    if (!permanent && !rateLimitedNow && (state.autoRestarts ?? 0) < AUTO_RESTARTS) {
      // Out of quick retries: start again later from the step that failed (everything before it is kept),
      // rather than failing the series.
      state.autoRestarts = (state.autoRestarts ?? 0) + 1;
      await saveState(db, job.id, state).catch(() => {});
      const delay = AUTO_RESTART_DELAYS[state.autoRestarts - 1] ?? 3600;
      await requeueJob(db, job.id, delay, message, true, deps.workerId);
      await db.update(schema.generationJob).set({ attempts: 0 }).where(eq(schema.generationJob.id, job.id));
      log('job restarted automatically', { jobId: job.id, restart: state.autoRestarts, delay, message });
      return 'requeued';
    }
    const outcome = await finalise('failed', userFacingError(err));
    log('job failed', { jobId: job.id, message });
    return outcome;
  } finally {
    clearInterval(watch);
  }

  async function finalise(status: 'failed' | 'cancelled', error: string): Promise<'failed' | 'partial' | 'cancelled'> {
    let final: 'failed' | 'partial' | 'cancelled' = status;
    // Voicing another language stopped for good: its episodes still waiting are marked failed (the series is untouched).
    if (options.translate && job.series_id) {
      const ids = (await db.select({ id: schema.episode.id }).from(schema.episode).where(eq(schema.episode.seriesId, job.series_id))).map((e) => e.id);
      if (ids.length) {
        await db
          .update(schema.episodeTranslation)
          .set({ status: 'failed', updatedAt: new Date() })
          .where(and(inArray(schema.episodeTranslation.episodeId, ids), eq(schema.episodeTranslation.language, options.translate.language), eq(schema.episodeTranslation.status, 'voicing')));
      }
    }
    if (seriesId && status === 'cancelled') {
      await settleCancelledSeries(db, seriesId);
    } else if (seriesId) {
      const ready = await db
        .select({ id: schema.episode.id })
        .from(schema.episode)
        .where(and(eq(schema.episode.seriesId, seriesId), eq(schema.episode.status, 'ready')));
      if (status === 'failed' && ready.length > 0) final = 'partial';
      await db
        .update(schema.episode)
        .set({ status: 'failed' })
        .where(and(eq(schema.episode.seriesId, seriesId), inArray(schema.episode.status, ['pending', 'scripting', 'validating', 'synthesizing'])));
      await db.update(schema.podcastSeries).set({ status: final }).where(eq(schema.podcastSeries.id, seriesId));
    }
    await db
      .update(schema.generationJob)
      .set({ status: final, error, finishedAt: new Date(), lockedBy: null, lockedUntil: null })
      .where(and(eq(schema.generationJob.id, job.id), eq(schema.generationJob.lockedBy, deps.workerId)));
    if (seriesId && final !== 'cancelled') {
      const title = await seriesTitle();
      if (final === 'partial') {
        const counts = await episodeCounts();
        await tell({ title: 'Part of your podcast is ready', body: `${counts.ready} of ${counts.total} episodes of “${title}” are ready to listen. The others could not be finished.`, url: `/series/${seriesId}` });
      } else {
        await tell({ title: "Your podcast couldn't be finished", body: `We couldn't finish “${title}”. Open ThinkMade to try again.`, url: `/generations/${job.id}` });
      }
    }
    return final;
  }

  function noticesForJob() {
    if (state.readyNotices?.job !== job.id) state.readyNotices = { job: job.id, made: [] };
    return state.readyNotices;
  }

  async function seriesTitle(): Promise<string> {
    const [row] = seriesId ? await db.select({ title: schema.podcastSeries.title }).from(schema.podcastSeries).where(eq(schema.podcastSeries.id, seriesId)) : [];
    return naturalText(row?.title || state.understanding?.seriesTitle || 'Your podcast');
  }

  async function episodeCounts() {
    const rows = await db.select({ status: schema.episode.status }).from(schema.episode).where(eq(schema.episode.seriesId, seriesId!));
    return { ready: rows.filter((r) => r.status === 'ready').length, total: rows.filter((r) => r.status !== 'rejected').length };
  }

  /** Tells the listener, on their devices and by email if they asked. A notice that can't be sent never fails the job. */
  async function tell(n: { title: string; body: string; url: string }) {
    if (!deps.notifyListener || !job.user_id || !seriesId) return;
    try {
      await deps.notifyListener({ userId: job.user_id, tag: `podcast-${seriesId}`, ...n });
    } catch (err) {
      log('listener notice failed', { jobId: job.id, message: err instanceof Error ? err.message : String(err) });
    }
  }

  /** The podcast finished: the whole thing, or the one episode this job made again or added. */
  async function tellReady() {
    const made = state.readyNotices?.job === job.id ? state.readyNotices.made : [];
    if (!seriesId || made.length === 0) return;
    const title = await seriesTitle();
    const counts = await episodeCounts();
    if (made.length === 1 && counts.ready > 1) {
      const [ep] = await db
        .select({ id: schema.episode.id, title: schema.episode.title })
        .from(schema.episode)
        .where(and(eq(schema.episode.seriesId, seriesId), eq(schema.episode.number, made[0]!)));
      await tell({ title: `Episode ${made[0]} is ready`, body: `“${naturalText(ep?.title ?? '')}” in “${title}” is ready to listen.`, url: `/series/${seriesId}${ep ? `#${ep.id}` : ''}` });
      return;
    }
    await tell({ title: 'Your podcast is ready', body: counts.ready > 1 ? `All ${counts.ready} episodes of “${title}” are ready to listen.` : `“${title}” is ready to listen.`, url: `/series/${seriesId}` });
  }
}

function userFacingError(err: unknown): string {
  if (err instanceof ProviderNotConfiguredError) return `Podcast generation isn't configured yet: ${err.message}`;
  if (err instanceof PermanentJobError) return err.message;
  if (err instanceof LlmError && (err.status === 401 || err.status === 403)) {
    return "The AI service rejected ThinkMade's access key, so this podcast couldn't be made. An administrator needs to update the key; then please try again.";
  }
  if (err instanceof LlmError) return 'The language model service failed repeatedly. Please try again later.';
  return `Something went wrong while building your podcasts: ${err instanceof Error ? err.message : String(err)}`;
}
