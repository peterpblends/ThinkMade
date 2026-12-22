import { z } from 'zod';
import { learningModeSchema, learningModesSchema, speakerFormatSchema, visibilitySchema, type ProductionSettings, type VoiceProfile } from './settings.ts';
import { LANGUAGE_CODES } from './languages.ts';

/** Internal pipeline stages, in order. */
export const GENERATION_STAGES = ['analyze_media', 'understand', 'select_models', 'research', 'plan', 'script', 'validate', 'synthesize', 'publish'] as const;
export type GenerationStage = (typeof GENERATION_STAGES)[number];

/** What the user sees. Each label maps to real stages; nothing is shown that has not happened. */
export const STAGE_LABELS = [
  { label: 'Understanding your topic', stages: ['analyze_media', 'understand'] },
  { label: 'Connecting relevant thinking', stages: ['select_models', 'research'] },
  { label: 'Building your podcasts', stages: ['plan', 'script', 'validate'] },
  { label: 'Preparing the audio', stages: ['synthesize', 'publish'] },
] as const satisfies ReadonlyArray<{ label: string; stages: readonly GenerationStage[] }>;

export const READY_LABEL = 'Ready to listen';

export function labelForStage(stage: string | null | undefined): string {
  return STAGE_LABELS.find((s) => (s.stages as readonly string[]).includes(stage ?? ''))?.label ?? STAGE_LABELS[0].label;
}

export const createGenerationSchema = z.strictObject({
  topic: z.string().trim().max(2000).default(''),
  customization: z
    .strictObject({
      lengthMinutes: z.number().int().min(1).max(60),
      episodes: z.number().int().min(1).max(50),
      speakerFormat: speakerFormatSchema,
      /** One mode (older clients); learningModes takes precedence. */
      learningMode: learningModeSchema.optional(),
      /** One, two or all three learning modes. */
      learningModes: learningModesSchema.optional(),
    })
    .nullable()
    .default(null),
  visibility: visibilitySchema.optional(),
  mediaUploadIds: z.array(z.string().uuid()).max(10).default([]),
  parentSeriesId: z.string().uuid().optional(),
  /** With parentSeriesId: look for newer verified material on the same topic. */
  update: z.boolean().optional(),
  coachingSessionId: z.string().uuid().optional(),
  /** Voices picked for the hosts, in order. Left out, each series gets its own voices. */
  voices: z.array(z.string().min(1).max(40)).min(1).max(4).optional(),
  /** Female or male voices for the hosts (and guests), when the listener didn't pick exact voices. */
  voiceGender: z.enum(['female', 'male']).optional(),
  /** The language of the podcast; the administrator's default when left out. */
  language: z.enum(LANGUAGE_CODES).optional(),
}).refine((v) => v.topic.length >= 3 || v.mediaUploadIds.length > 0 || !!v.coachingSessionId || !!v.parentSeriesId, {
  path: ['topic'],
  message: 'Tell us a little more about what you want to think through, or add a photo or video.',
});
export type CreateGenerationInput = z.input<typeof createGenerationSchema>;

/** Options resolved at submit time from admin defaults plus the user's customisation. */
export interface GenerationOptions {
  lengthMinutes: number;
  episodes: number;
  speakerFormat: 'single' | 'two_hosts' | 'mixed';
  /** The first of learningModes (kept for code and jobs that only know one mode). */
  learningMode: 'explore' | 'deepen' | 'reinforce';
  /** Every mode the listener chose (one, two or all three). */
  learningModes?: Array<'explore' | 'deepen' | 'reinforce'>;
  visibility: 'private' | 'public';
  language: string;
  teachingStyle: string;
  /** Administrator default voices; used when no voice pool is set (jobs created before voice pools). */
  voices: { single: string; hostA: string; hostB: string };
  /** Voices a series may use. Each series picks its own from these. */
  voicePool?: string[];
  /** What administrators noted about voices (age, whether to cast automatically). */
  voiceProfiles?: Record<string, VoiceProfile>;
  /** Voices the listener picked for their hosts, in order. */
  chosenVoices?: string[];
  /** Natural delivery (conversational phrasing and the natural mastering chain), as switched on when the podcast was requested. */
  naturalDelivery?: boolean;
  /** Hosts mention ThinkMade when they open and close each episode (an administrator's switch). */
  brandMentions?: boolean;
  /** Episodes that fail review go to the automatic quality editor instead of being held for a person (an administrator's switch). */
  qualityAgent?: boolean;
  /** A job that voices an existing series in another language (its text is already translated). */
  translate?: { language: string };
  /** Female or male voices for every host and guest, unless the listener described a host otherwise. */
  voiceGender?: 'female' | 'male';
  /** True when the listener set length, episodes and format themselves; otherwise requests in their words apply. */
  customized?: boolean;
  /** Administrator maximums, for requests taken from the listener's words. */
  limits?: { maxEpisodes: number; maxMinutes: number };
  bitrateKbps: number;
  maxTokens: number;
  maxAudioMinutes: number;
  quality?: { minScore: number; maxRevisions: number; maxRegenerations?: number };
  /** How the podcast is produced (format, host style, delivery). Jobs from before this was added use the defaults. */
  production?: ProductionSettings;
}

