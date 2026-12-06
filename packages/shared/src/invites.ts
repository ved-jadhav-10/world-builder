import type { InviteStatus } from './types';

/**
 * Whether an invite link can still be used. An invite that was cancelled no longer exists, so
 * there is no status for it. The API makes the same checks atomically when someone joins; this
 * is for explaining the state to people.
 */
export function inviteStatus(
  invite: {
    uses: number;
    maxUses: number | null;
    expiresAt: Date | string | null;
    /** Set when the person an emailed invitation was for turned it down. */
    declinedAt?: Date | string | null;
  },
  now: Date = new Date(),
): InviteStatus {
  if (invite.declinedAt) return 'declined';
  if (invite.expiresAt !== null && new Date(invite.expiresAt).getTime() <= now.getTime()) {
    return 'expired';
  }
  if (invite.maxUses !== null && invite.uses >= invite.maxUses) return 'used_up';
  return 'active';
}

export const INVITE_STATUS_MESSAGES: Record<Exclude<InviteStatus, 'active'>, string> = {
  expired: 'This invite link has expired. Ask the person who sent it for a new one.',
  used_up: 'This invite link has already been used the most times it allows. Ask for a new one.',
  declined: 'This invitation was declined. Ask the person who sent it for a new one.',
};

/** How long an invitation sent to an email address stays open. */
export const EMAIL_INVITE_EXPIRY_DAYS = 14;

/** Invitations are matched on the address in lower case, with no stray spaces. */
export const normalizeInviteEmail = (email: string) => email.trim().toLowerCase();

/**
 * Whether a signed-in person may see and answer an invitation sent to an email address. The
 * address must be one they have confirmed, so that nobody can read someone else's invitations by
 * signing up with their address.
 */
export function mayAnswerInvitation(
  invitedEmail: string | null,
  account: { email: string; emailVerified: boolean },
): boolean {
  return (
    invitedEmail !== null &&
    account.emailVerified &&
    normalizeInviteEmail(invitedEmail) === normalizeInviteEmail(account.email)
  );
}

/**
 * A world must always keep an owner. Stepping down or leaving is fine only while another owner
 * remains.
 */
export const mayGiveUpOwnership = (ownerCount: number) => ownerCount > 1;
