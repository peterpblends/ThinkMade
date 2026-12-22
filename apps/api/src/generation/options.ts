import { languageInfo, languageLabel, normaliseModes, speaksLanguage, usableVoices, type AppSettings, type CreateGenerationInput, type GenerationOptions } from '@thinkmade/shared';

// Mono speech: 96 kbps is clean; lower rates add a swirly, fizzy edge.
const BITRATE = { compact: 64, balanced: 96, high: 128 } as const;

export class LimitError extends Error {}

/** Admin defaults, overridden by the user's customisation, never beyond admin limits. */
export function resolveOptions(settings: AppSettings, input: Pick<CreateGenerationInput, 'customization' | 'visibility' | 'voices' | 'voiceGender' | 'language'>, opts: { admin?: boolean } = {}): GenerationOptions {
  const p = settings.podcast;
  const c = input.customization ?? null;
  // Administrators may make podcasts with as many episodes as they like.
  if (c && (c.lengthMinutes > p.maxEpisodeMinutes || (!opts.admin && c.episodes > p.maxEpisodesPerSeries))) {
    throw new LimitError(`Episodes can be up to ${p.maxEpisodeMinutes} minutes and a series up to ${p.maxEpisodesPerSeries} episodes.`);
  }
  const modes = normaliseModes(c?.learningModes ?? (c?.learningMode ? [c.learningMode] : undefined), p.learningMode);
  const usable = usableVoices(settings);
  const unavailable = (input.voices ?? []).filter((v) => !usable.includes(v));
  if (unavailable.length) throw new LimitError(`These voices aren't available: ${unavailable.join(', ')}.`);
  const language = languageInfo(input.language ?? p.language).code;
  if (language !== 'en' && !settings.features.languages) throw new LimitError('Podcasts in other languages are turned off right now.');
  const wrongLanguage = (input.voices ?? []).filter((v) => !speaksLanguage(v, language));
  if (wrongLanguage.length) throw new LimitError(`These voices don't speak ${languageLabel(language)}: ${wrongLanguage.join(', ')}.`);
  if (!usable.some((v) => speaksLanguage(v, language))) throw new LimitError(`No voices are available for ${languageLabel(language)} right now.`);
  return {
    lengthMinutes: c?.lengthMinutes ?? p.defaultLengthMinutes,
    episodes: c?.episodes ?? p.defaultEpisodes,
    speakerFormat: c?.speakerFormat ?? p.speakerFormat,
    learningMode: modes[0]!,
    learningModes: modes,
    visibility: input.visibility ?? p.visibility,
    language,
    teachingStyle: p.teachingStyle,
    voices: { single: settings.voices.single, hostA: settings.voices.hostA, hostB: settings.voices.hostB },
    voicePool: usable,
    voiceProfiles: settings.voices.profiles,
    ...(input.voices?.length ? { chosenVoices: input.voices } : input.voiceGender ? { voiceGender: input.voiceGender } : {}),
    customized: !!c,
    limits: { maxEpisodes: opts.admin ? Math.max(p.maxEpisodesPerSeries, 50) : p.maxEpisodesPerSeries, maxMinutes: p.maxEpisodeMinutes },
    bitrateKbps: BITRATE[p.audioQuality],
    maxTokens: settings.limits.maxTokensPerJob,
    maxAudioMinutes: settings.limits.maxAudioMinutesPerJob,
    quality: { minScore: settings.quality.minScore, maxRevisions: settings.quality.maxRevisions, maxRegenerations: settings.quality.maxRegenerations },
    production: settings.production,
    naturalDelivery: settings.features.naturalDelivery,
    brandMentions: settings.features.brandMentions,
    qualityAgent: settings.features.qualityAgent,
  };
}
