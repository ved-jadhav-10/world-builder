import { and, eq, gt, isNull, lte, sql } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { user } from '../../db/auth-schema';
import { sessionPolls, sessionReminderOptins, worldMembers, worlds } from '../../db/schema';
import { env } from '../../env';
import { sessionReminderEmail } from '../../lib/email-templates';
import { sendMail, type Mail } from '../../lib/mailer';
import { postSessionReminder } from '../webhooks/service';

/*
 * The 24-hour reminder for confirmed sessions. It runs on the same kind of in-process timer as
 * the wiki digest (see modules/wiki/follow): every few minutes, and any session whose start is
 * now less than a day away and not yet reminded is claimed (its `reminder_sent_at` set in one
 * statement, so two runs or two API processes never remind twice) and then announced: to the
 * world's Discord channels that asked for "session_reminder", and by email to members who chose
 * to be reminded. A session confirmed less than a day ahead is marked as reminded when it is
 * confirmed, so it is not reminded the moment it is scheduled. If the process is down at the
 * time, the reminder goes out at the next run while the session has not started yet.
 */

const DAY_MS = 86_400_000;

export type ReminderSender = (mail: Mail) => Promise<void>;

/** "Tuesday 5 January 2027 at 18:00 UTC", in the person's time zone when we know it. */
export function reminderTime(startsAt: Date, timeZone: string | null): string {
  const options: Intl.DateTimeFormatOptions = {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short',
  };
  try {
    return new Intl.DateTimeFormat('en-GB', { ...options, timeZone: timeZone ?? 'UTC' }).format(
      startsAt,
    );
  } catch {
    return new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'UTC' }).format(startsAt);
  }
}

/** Sends the reminders that are due. Returns how many sessions were reminded. */
export async function runSessionReminders(
  db: Db,
  now: Date = new Date(),
  send: ReminderSender = sendMail,
  /** Only this world's sessions; the job passes none. Tests use it to stay apart from each other. */
  onlyWorldId?: string,
): Promise<number> {
  const claimed = await db
    .update(sessionPolls)
    .set({ reminderSentAt: now })
    .where(
      and(
        eq(sessionPolls.status, 'scheduled'),
        onlyWorldId ? eq(sessionPolls.worldId, onlyWorldId) : undefined,
        isNull(sessionPolls.reminderSentAt),
        gt(sessionPolls.startsAt, now),
        lte(sessionPolls.startsAt, new Date(now.getTime() + DAY_MS)),
      ),
    )
    .returning({
      id: sessionPolls.id,
      worldId: sessionPolls.worldId,
      label: sessionPolls.label,
      startsAt: sessionPolls.startsAt,
    });
  for (const poll of claimed) {
    postSessionReminder(db, poll.worldId, poll.id);
    const [world] = await db
      .select({ name: worlds.name, slug: worlds.slug })
      .from(worlds)
      .where(and(eq(worlds.id, poll.worldId), isNull(worlds.deletedAt)));
    if (!world) continue;
    // Only people still in the world, with an address that may be mailed.
    const people = await db
      .select({ email: user.email, timeZone: sessionReminderOptins.timeZone })
      .from(sessionReminderOptins)
      .innerJoin(
        worldMembers,
        and(
          eq(worldMembers.worldId, sessionReminderOptins.worldId),
          eq(worldMembers.userId, sessionReminderOptins.userId),
        ),
      )
      .innerJoin(user, eq(user.id, sessionReminderOptins.userId))
      .where(
        and(
          eq(sessionReminderOptins.worldId, poll.worldId),
          env.requireEmailVerification ? eq(user.emailVerified, true) : sql`true`,
        ),
      );
    for (const person of people) {
      try {
        await send(
          sessionReminderEmail(person.email, {
            worldName: world.name,
            label: poll.label,
            when: `on ${reminderTime(poll.startsAt!, person.timeZone)}`,
            url: `${env.WEB_ORIGIN}/w/${world.slug}/sessions`,
          }),
        );
      } catch (error) {
        // Not tried again: a reminder that arrives late is worse than one that does not.
        console.error(`[session reminder] Could not send to ${person.email}:`, error);
      }
    }
  }
  return claimed.length;
}

const REMINDER_CHECK_MS = 5 * 60_000;

/** Runs the reminders every five minutes inside the API process. Returns the function that stops it. */
export function startSessionReminderJob(
  db: Db,
  log: { error: (error: unknown, message: string) => void },
): () => void {
  const timer = setInterval(() => {
    runSessionReminders(db).catch((error: unknown) =>
      log.error(error, 'The session reminder job failed'),
    );
  }, REMINDER_CHECK_MS);
  timer.unref();
  return () => clearInterval(timer);
}
