import { eq } from 'drizzle-orm';
import { schema, type EpisodeVersion } from '@thinkmade/db';
import type { AppContext } from '../create-context';

type Episode = typeof schema.episode.$inferSelect;

/** The audio file of one version of an episode (the first version keeps the original name). */
export function episodeAudioKey(seriesId: string, episodeId: string, version: number): string {
  return `audio/${seriesId}/${episodeId}${version > 1 ? `-v${version}` : ''}.mp3`;
}

function versionOf(e: Episode): EpisodeVersion | null {
  if (e.status !== 'ready' || !e.audioKey) return null;
  return { version: e.version, audioKey: e.audioKey, audioBytes: e.audioBytes, durationSeconds: e.durationSeconds, script: e.script, transcript: e.transcript, hosts: e.hosts, replacedAt: new Date().toISOString() };
}

/**
 * Before an episode is made again: its finished version becomes the previous version (so the listener can go
 * back to it), and the new one gets a version number of its own, so its audio never overwrites the old. The
 * version before that, if any, is let go and its audio deleted. An episode that never finished keeps the
 * previous version it had.
 */
export async function keepCurrentVersion(ctx: AppContext, episodes: Episode[]): Promise<void> {
  for (const e of episodes) {
    const current = versionOf(e);
    const previous = current ?? e.previousVersion ?? null;
    const dropped = current && e.previousVersion && e.previousVersion.audioKey !== current.audioKey ? e.previousVersion.audioKey : null;
    // Never reuse a version number: its audio address may still be cached by a browser.
    const version = Math.max(e.version, e.previousVersion?.version ?? 0) + 1;
    await ctx.db.update(schema.episode).set({ version, previousVersion: previous }).where(eq(schema.episode.id, e.id));
    if (dropped) await ctx.storage.delete(dropped).catch(() => {});
  }
}

export class RevertError extends Error {
  constructor(
    readonly status: 404 | 409,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Goes back to an episode's previous version. A finished newer version becomes the previous one in turn (so
 * the listener can switch back again); a newer version that never finished is simply dropped.
 */
export async function revertEpisode(ctx: AppContext, e: Episode): Promise<void> {
  const previous = e.previousVersion;
  if (!previous) throw new RevertError(404, 'no_previous', 'This episode has no earlier version to go back to.');
  const current = versionOf(e);
  await ctx.db
    .update(schema.episode)
    .set({
      status: 'ready',
      version: previous.version,
      audioKey: previous.audioKey,
      audioBytes: previous.audioBytes,
      durationSeconds: previous.durationSeconds,
      script: previous.script,
      transcript: previous.transcript,
      hosts: previous.hosts,
      previousVersion: current,
    })
    .where(eq(schema.episode.id, e.id));
  // Other languages were made from the version being replaced.
  await ctx.db.delete(schema.episodeTranslation).where(eq(schema.episodeTranslation.episodeId, e.id));
}
