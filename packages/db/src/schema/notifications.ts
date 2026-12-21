import { boolean, index, integer, pgTable, text } from 'drizzle-orm/pg-core';
import { createdAt, id, tz, updatedAt } from './_helpers';
import { user } from './auth';

/** A browser or installed app that asked to be told when a podcast is ready (Web Push). One row per device. */
export const pushSubscription = pgTable(
  'push_subscription',
  {
    id: id(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    endpoint: text('endpoint').notNull().unique(),
    p256dh: text('p256dh').notNull(),
    auth: text('auth').notNull(),
    /** Sends that failed in a row; a device that keeps failing is dropped. */
    failures: integer('failures').notNull().default(0),
    lastSentAt: tz('last_sent_at'),
    createdAt: createdAt(),
  },
  (t) => [index('push_subscription_user_idx').on(t.userId)],
);

/** How a listener wants to hear that a podcast is ready, beyond their devices. */
export const notificationPreference = pgTable('notification_preference', {
  userId: text('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  emailWhenReady: boolean('email_when_ready').notNull().default(false),
  updatedAt: updatedAt(),
});

/**
 * The server's Web Push identity (VAPID key pair), made once and kept so every device's subscription stays valid.
 * Kept out of app settings, which administrators can view and export.
 */
export const pushKey = pgTable('push_key', {
  id: text('id').primaryKey(),
  publicKey: text('public_key').notNull(),
  privateKey: text('private_key').notNull(),
  createdAt: createdAt(),
});
