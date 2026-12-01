import { languageInfo } from './languages.ts';
import { genderOfName } from './names.ts';
import { castableByDefault, voiceInfo, VOICE_CATALOG, type Heritage, type VoiceInfo, type VoiceProfile } from './settings.ts';
import { soundAlike, voiceDistance } from './voice-traits.ts';

export const HOST_IDS = ['A', 'B', 'C', 'D'] as const;
export type HostId = (typeof HOST_IDS)[number];

/** A podcast host: who speaks a script's lines, and with which voice. */
export interface Host {
  id: HostId;
  name: string;
  voice: string;
  /** The voice's gender, fixed when the host is cast: the script is written for it and checked against it. */
  gender?: 'female' | 'male';
  age?: number;
  /** The persona the listener described, e.g. "a warm mentor who gives biblical guidance". */
  role?: string;
  /** In an interview: the interviewer(s) or the guest(s). */
  kind?: 'host' | 'guest';
  /** A guest voiced from research rather than a real person; always introduced as simulated. */
  simulated?: boolean;
}

/** A host as the listener described them; any part may be missing. */
export interface RequestedHost {
  name?: string | null | undefined;
  gender?: 'female' | 'male' | null | undefined;
  accent?: 'US' | 'UK' | null | undefined;
  /** An accent from another heritage the listener asked for (e.g. a Latina co-host). */
  heritage?: Heritage | null | undefined;
  age?: number | null | undefined;
  role?: string | null | undefined;
}

export interface ChooseHostsInput {
  /** How many hosts the series has (the listener's own hosts, when they named any, decide this). */
  count: number;
  requested?: RequestedHost[];
  /** Voices the listener picked, in host order. */
  chosenVoices?: string[];
  /** Voices allowed for this series. */
  pool: string[];
  /** Female or male voices for hosts whose description doesn't say. */
  gender?: 'female' | 'male' | null;
  /** The podcast's language: only voices that speak it are cast (English when left out). */
  language?: string;
  /** What administrators noted about voices: age band and whether to cast automatically. */
  profiles?: Record<string, VoiceProfile>;
  /** The accent the show should use unless a host says otherwise (e.g. British for a UK audience). */
  preferAccent?: 'US' | 'UK' | null;
  /** Voices from the listener's recent series, used last so each series sounds different. */
  recent?: string[];
  /** Voices already taken (e.g. the series' main host, or earlier episodes' guests). */
  exclude?: string[];
  /** Voices of others in the show: a new voice of the same gender must sound clearly different from them. */
  distinctFrom?: string[];
  /** Names already taken by other people in the show. */
  takenNames?: string[];
  /** Ids to give the hosts, in order (defaults to A, B, C, D). */
  ids?: HostId[];
  random?: () => number;
}

/** The age band a host's age falls in, for matching against voices an administrator has tagged. */
export function ageBand(age: number | null | undefined): VoiceProfile['age'] | undefined {
  if (!age) return undefined;
  return age < 26 ? 'young' : age < 50 ? 'adult' : 'mature';
}

/**
 * A small quality nudge. Poor voices are already out of automatic casting; among the rest, better-graded voices
 * win close calls without crowding out the variety that makes each series sound different. Phonon publishes no
 * grades and sits with the good Kokoro voices.
 */
function qualityScore(v: VoiceInfo): number {
  if (!v.grade) return 1.5;
  return ({ A: 1.8, 'A-': 1.7, 'B-': 1.4, 'C+': 1.1, C: 0.9, 'C-': 0.7 } as Record<string, number>)[v.grade] ?? 0;
}

/**
 * Casts a distinct voice and name for each host, as a producer would. Voices the listener picked come first.
 * Otherwise, from voices good enough to cast automatically (or that an administrator switched on), every
 * candidate must fit the host's gender and not be taken; among those, the best scores on: the age band an
 * administrator tagged, the show's accent, voice quality, and not having been heard in the listener's recent
 * series. Ties are broken at random so shows sound different. Hosts take the listener's names, or a name
 * that suits their voice.
 */
export function chooseHosts(input: ChooseHostsInput): Host[] {
  const random = input.random ?? Math.random;
  const profiles = input.profiles ?? {};
  const language = languageInfo(input.language).code;
  const pool = input.pool.map(voiceInfo).filter((v): v is VoiceInfo => !!v && v.speaks.includes(language));
  const all = pool.length ? pool : VOICE_CATALOG.filter((v) => v.speaks.includes(language));
  // In another language every voice that speaks it is a native voice, so all of them may be cast.
  const castable = language === 'en' ? all.filter((v) => profiles[v.id]?.autoCast ?? castableByDefault(v)) : all;
  const usable = castable.length ? castable : all;
  const recent = new Set(input.recent ?? []);
  const ids = input.ids ?? [...HOST_IDS];
  const count = Math.min(ids.length, Math.max(1, input.count));
  const hosts: Host[] = [];
  const used = new Set<string>(input.exclude ?? []);
  const names = new Set<string>(
    [...(input.takenNames ?? []), ...(input.requested ?? []).map((r) => r?.name ?? '')].map((n) => n.trim().toLowerCase()).filter(Boolean),
  );

  for (let i = 0; i < count; i++) {
    const requested = input.requested?.[i] ?? {};
    // A host named without a gender gets a voice that suits the name ("Emma" is never given a man's voice).
    const want = { ...requested, gender: requested.gender ?? genderOfName(requested.name) ?? input.gender ?? null };
    const picked = input.chosenVoices?.[i];
    let voice = picked && all.some((v) => v.id === picked) && !used.has(picked) ? voiceInfo(picked)! : undefined;
    if (!voice) {
      const accent = want.accent ?? input.preferAccent ?? (hosts[0] ? voiceInfo(hosts[0].voice)?.accent : undefined);
      // Without a stated gender, a two-host show alternates voices for contrast.
      const contrast = !want.gender && !input.gender && hosts.length ? (voiceInfo(hosts.at(-1)!.voice)?.gender === 'female' ? 'male' : 'female') : undefined;
      const band = ageBand(want.age);
      // An unnamed host is called by the voice's name, so it must not clash with another person's name.
      const nameFree = (v: VoiceInfo) => !!want.name?.trim() || !names.has(v.name.toLowerCase());
      const score = (v: VoiceInfo) =>
        (band && profiles[v.id]?.age ? (profiles[v.id]!.age === band ? 3 : -2) : 0) +
        (accent && v.accent === accent ? 2 : 0) +
        (contrast && v.gender === contrast ? 2 : 0) +
        (recent.has(v.id) ? 0 : 2) +
        qualityScore(v);
      // Asked for by the listener, so any allowed voice of that heritage will do (they aren't cast otherwise).
      const heritageMatch = want.heritage ? all.filter((v) => v.heritage === want.heritage && !used.has(v.id) && (!want.gender || v.gender === want.gender)) : [];
      // Two people of the same gender must not sound like one person: voices that sound alike come last.
      const others = [...hosts.map((h) => h.voice), ...(input.distinctFrom ?? [])];
      const distinct = (vs: VoiceInfo[]) => vs.filter((v) => !others.some((o) => voiceInfo(o)?.gender === v.gender && soundAlike(o, v.id)));
      const fitting = usable.filter((v) => !used.has(v.id) && (!want.gender || v.gender === want.gender));
      const unused = all.filter((v) => !used.has(v.id));
      const tiers = heritageMatch.length
        ? [distinct(heritageMatch), heritageMatch]
        : [distinct(fitting.filter(nameFree)), distinct(fitting), fitting.filter(nameFree), fitting, distinct(unused), unused, all];
      const candidates = tiers.find((c) => c.length)!;
      const best = Math.max(...candidates.map(score));
      const top = candidates.filter((v) => score(v) >= best - 0.6);
      voice = top[Math.floor(random() * top.length)]!;
    }
    used.add(voice.id);
    const name = want.name?.trim() || voice.name;
    names.add(name.toLowerCase());
    hosts.push({
      id: ids[i]!,
      name,
      voice: voice.id,
      gender: voice.gender,
      ...(want.age ? { age: want.age } : {}),
      ...(want.role?.trim() ? { role: want.role.trim() } : {}),
    });
  }
  return hosts;
}

/**
 * Checks, before any audio is made, that every host's voice is right for them: it exists and speaks the
 * podcast's language, its gender matches the host's (and the host's name, where the name says), and no two
 * hosts share a voice. A host whose voice is wrong is given a fitting one. Returns the corrected hosts (each
 * with its gender recorded) and what was fixed.
 */
export function verifyCast(
  hosts: Host[],
  opts: { pool: string[]; language?: string; random?: () => number },
): { hosts: Host[]; fixes: string[] } {
  const language = languageInfo(opts.language).code;
  const random = opts.random ?? Math.random;
  const pool = opts.pool.map(voiceInfo).filter((v): v is VoiceInfo => !!v && v.speaks.includes(language));
  const all = pool.length ? pool : VOICE_CATALOG.filter((v) => v.speaks.includes(language));
  const used = new Set<string>();
  const fixes: string[] = [];
  const out = hosts.map((h) => {
    const v = voiceInfo(h.voice);
    // A name that says who they are wins over a recorded gender (which may have been copied from a wrong voice).
    const expected = genderOfName(h.name) ?? h.gender ?? null;
    const problem = !v
      ? 'has no voice'
      : !v.speaks.includes(language)
        ? `has a voice (${v.name}) that doesn't speak the podcast's language`
        : expected && v.gender !== expected
          ? `is ${expected} but had a ${v.gender} voice (${v.name})`
          : used.has(v.id)
            ? `shared a voice (${v.name}) with another host`
            : null;
    if (!problem && v) {
      used.add(v.id);
      return { ...h, gender: v.gender };
    }
    const want = expected ?? v?.gender ?? null;
    const options = [
      all.filter((x) => !used.has(x.id) && (!want || x.gender === want) && (!v || x.accent === v.accent)),
      all.filter((x) => !used.has(x.id) && (!want || x.gender === want)),
      all.filter((x) => !used.has(x.id)),
    ].find((o) => o.length);
    if (!options) return { ...h, ...(v ? { gender: v.gender } : {}) };
    const pick = options[Math.floor(random() * options.length)]!;
    used.add(pick.id);
    fixes.push(`${h.name} ${problem}; now ${pick.name}`);
    return { ...h, voice: pick.id, gender: pick.gender };
  });
  return { hosts: out, fixes };
}

/**
 * Makes sure every host has a voice from the pool and no two hosts of the same gender sound alike: a host whose voice is too close to an earlier
 * host's is given the castable voice of that gender (same accent preferred) that sounds most different.
 * A host named after their old voice takes the new voice's name. Returns the hosts and what was changed.
 */
export function distinctCast(hosts: Host[], opts: { pool: string[]; language?: string; random?: () => number }): { hosts: Host[]; fixes: string[] } {
  const language = languageInfo(opts.language).code;
  const random = opts.random ?? Math.random;
  const pool = opts.pool.map(voiceInfo).filter((v): v is VoiceInfo => !!v && v.speaks.includes(language));
  const all = pool.length ? pool : VOICE_CATALOG.filter((v) => v.speaks.includes(language));
  const castable = language === 'en' ? all.filter(castableByDefault) : all;
  const out: Host[] = [];
  const fixes: string[] = [];
  for (const h of hosts) {
    const v = voiceInfo(h.voice);
    const clash = v && out.find((o) => voiceInfo(o.voice)?.gender === v.gender && soundAlike(o.voice, h.voice));
    // A voice from outside the pool (e.g. an older, less natural voice) is replaced too.
    const outside = !!v && !all.some((x) => x.id === v.id);
    if (!v || (!clash && !outside)) {
      out.push(h);
      continue;
    }
    const used = new Set([...out, ...hosts].map((x) => x.voice));
    const fits = (x: VoiceInfo) => !used.has(x.id) && x.gender === v.gender && !out.some((o) => voiceInfo(o.voice)?.gender === x.gender && soundAlike(o.voice, x.id));
    const options = [castable.filter((x) => fits(x) && x.accent === v.accent), castable.filter(fits), all.filter(fits)].find((o) => o.length);
    if (!options) {
      out.push(h);
      continue;
    }
    // Among the three most different from the voice it clashed with, chosen at random for variety.
    const ranked = clash ? [...options].sort((a, b) => (voiceDistance(clash.voice, b.id) ?? 0) - (voiceDistance(clash.voice, a.id) ?? 0)).slice(0, 3) : options;
    const pick = ranked[Math.floor(random() * ranked.length)]!;
    const names = new Set(hosts.filter((x) => x !== h).map((x) => x.name.toLowerCase()));
    const name = h.name === v.name && !names.has(pick.name.toLowerCase()) ? pick.name : h.name;
    fixes.push(clash ? `${h.name} sounded too much like ${clash.name}; now ${pick.name}` : `${h.name} now has a more natural voice (${pick.name})`);
    out.push({ ...h, name, voice: pick.id, gender: pick.gender });
  }
  return { hosts: out, fixes };
}

/**
 * The most natural non-Gemini voices, best first, used when Gemini's voices can't be (see fallbackVoices). Pocket's
 * come first (natural and the same every time); a woman's and a man's alternate, with clearly different pitches
 * next to each other, so the first two picks of a gender sound like two different people.
 */
export const FALLBACK_VOICE_ORDER = [
  'pocket:jane', 'pocket:michael', 'pocket:vera', 'pocket:george', 'pocket:eve', 'pocket:charles', 'pocket:azelma', 'pocket:paul',
  'pocket:mary', 'pocket:jean', 'pocket:anna', 'pocket:bill_boerst', 'pocket:fantine', 'pocket:peter_yearsley', 'pocket:stuart_bell',
  'af_heart', 'af_bella', 'am_michael', 'am_fenrir', 'bf_emma', 'bm_george', 'phonon:zoey', 'phonon:juniper', 'phonon:easton', 'phonon:trevor', 'phonon:hadley', 'phonon:miles'];

/**
 * Stand-in voices for Gemini voices, when Gemini's allowance has run out: for each Gemini voice in this
 * episode, a local voice of the same gender that no one else in the episode uses and that doesn't sound like
 * one already chosen (the best of the allowed voices first, then any natural local voice). `existing` maps are
 * kept where they still fit, so a podcast's hosts keep the same stand-ins from episode to episode. Every
 * Gemini voice is given a distinct stand-in; if that is impossible, it throws rather than let two people share
 * a voice.
 */
export function fallbackVoices(voices: string[], opts: { pool: string[]; existing?: Record<string, string> | undefined; others?: string[]; usable?: (voice: string) => boolean }): Record<string, string> {
  const map: Record<string, string> = { ...(opts.existing ?? {}) };
  // Voices heard in this episode: the other speakers' own voices and the stand-ins chosen so far.
  const used = new Set(opts.others ?? []);
  const rank = (id: string) => {
    const i = FALLBACK_VOICE_ORDER.indexOf(id);
    return i < 0 ? FALLBACK_VOICE_ORDER.length : i;
  };
  // Only voices this machine can speak with (Pocket's only while its server runs).
  const localVoice = (v: VoiceInfo | undefined): v is VoiceInfo => !!v && v.engine !== 'Gemini' && v.speaks.includes('en') && castableByDefault(v) && (opts.usable?.(v.id) ?? true);
  const allowed = opts.pool.map(voiceInfo).filter(localVoice);
  const wider = VOICE_CATALOG.filter((v) => localVoice(v) && !allowed.some((a) => a.id === v.id));
  // The best stand-ins first, whether or not an administrator listed them for casting.
  const local = [...allowed, ...wider].sort((a, b) => rank(a.id) - rank(b.id));
  for (const voice of [...new Set(voices)]) {
    if (!voice.startsWith('gemini:')) continue;
    const gender = voiceInfo(voice)?.gender;
    const kept = map[voice];
    if (kept && !used.has(kept) && voiceInfo(kept)?.gender === gender && (opts.usable?.(kept) ?? true)) {
      used.add(kept);
      continue;
    }
    const fits = (v: VoiceInfo) => v.gender === gender && !used.has(v.id);
    const pick = local.find((v) => fits(v) && ![...used].some((u) => voiceInfo(u)?.gender === gender && soundAlike(u, v.id))) ?? local.find(fits);
    if (!pick) throw new Error(`No distinct ${gender ?? ''} stand-in voice is available for ${voiceInfo(voice)?.name ?? voice}.`);
    map[voice] = pick.id;
    used.add(pick.id);
  }
  return map;
}
