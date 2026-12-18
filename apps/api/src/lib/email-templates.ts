import type { Mail } from './mailer';

const escapeHtml = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

/** One plain layout for every email: a sentence or two, one button, and a fallback link. */
function layout(options: {
  to: string;
  subject: string;
  intro: string;
  buttonLabel: string;
  url: string;
  outro: string;
}): Mail {
  const { to, subject, intro, buttonLabel, url, outro } = options;
  const text = `${intro}\n\n${buttonLabel}: ${url}\n\n${outro}\n\nAtlas & Ink`;
  const html = `<!doctype html>
<html><body style="margin:0;background:#f6f3ee;font-family:Georgia,serif;color:#241f1a">
<div style="max-width:480px;margin:0 auto;padding:32px 20px">
<p style="font-size:18px;line-height:1.5">${escapeHtml(intro).replaceAll('\n', '<br>')}</p>
<p style="margin:28px 0"><a href="${escapeHtml(url)}" style="background:#7a3e1d;color:#fff;text-decoration:none;padding:12px 22px;border-radius:8px;font-family:Arial,sans-serif;font-size:15px">${escapeHtml(buttonLabel)}</a></p>
<p style="font-family:Arial,sans-serif;font-size:13px;color:#6b6258;line-height:1.5">If the button does not work, paste this address into your browser:<br><span style="word-break:break-all">${escapeHtml(url)}</span></p>
<p style="font-family:Arial,sans-serif;font-size:13px;color:#6b6258;line-height:1.5">${escapeHtml(outro)}</p>
<p style="font-family:Arial,sans-serif;font-size:13px;color:#6b6258">Atlas &amp; Ink</p>
</div></body></html>`;
  return { to, subject, text, html };
}

export function verificationEmail(to: string, name: string, url: string): Mail {
  return layout({
    to,
    subject: 'Confirm your email for Atlas & Ink',
    intro: `Hi ${name}, welcome to Atlas & Ink. Please confirm this is your email address.`,
    buttonLabel: 'Confirm my email',
    url,
    outro:
      "This link works for one hour. If you didn't create an account, you can ignore this email.",
  });
}

export function passwordResetEmail(to: string, name: string, url: string): Mail {
  return layout({
    to,
    subject: 'Reset your Atlas & Ink password',
    intro: `Hi ${name}, someone asked to reset the password for this account.`,
    buttonLabel: 'Choose a new password',
    url,
    outro:
      "This link works for one hour. If it wasn't you, ignore this email and your password stays as it is.",
  });
}

export function memberJoinedEmail(
  to: string,
  options: { memberName: string; worldName: string; roleLabel: string; note: string; url: string },
): Mail {
  const { memberName, worldName, roleLabel, note, url } = options;
  return layout({
    to,
    subject: `${memberName} joined ${worldName}`,
    intro: `${memberName} joined "${worldName}" as ${roleLabel}${note ? ` with your link "${note}"` : ''}.`,
    buttonLabel: 'See who is in your world',
    url,
    outro: "If you don't recognise them, remove them from the People page and cancel the link.",
  });
}

export function inviteEmail(
  to: string,
  options: { inviterName: string; worldName: string; roleLabel: string; url: string },
): Mail {
  const { inviterName, worldName, roleLabel, url } = options;
  return layout({
    to,
    subject: `${inviterName} invited you to ${worldName}`,
    intro: `${inviterName} invited you to join the world "${worldName}" on Atlas & Ink as ${roleLabel}.`,
    buttonLabel: 'Open the invitation',
    url,
    outro:
      "The link was made for you, so please don't forward it. If you weren't expecting this, you can ignore it.",
  });
}

export interface WikiDigestSection {
  worldName: string;
  /** The wiki's front page. */
  wikiUrl: string;
  /** Names of entries the public can read, newest first. */
  names: string[];
  /** How many more there are beyond the names shown. */
  more: number;
  /** Stops the emails for this wiki; works without signing in. */
  unsubscribeUrl: string;
}

/** The daily summary for someone following one or more public wikis. */
export function wikiDigestEmail(to: string, sections: WikiDigestSection[]): Mail {
  const only = sections.length === 1 ? sections[0]! : null;
  const subject = only ? `New in ${only.worldName}` : 'New in the wikis you follow';
  const textParts = sections.map((section) => {
    const lines = section.names.map((name) => `  - ${name}`);
    if (section.more > 0) lines.push(`  - and ${section.more} more`);
    return `${section.worldName}\n${lines.join('\n')}\nRead it: ${section.wikiUrl}\nStop these emails: ${section.unsubscribeUrl}`;
  });
  const text = `New in the wikis you follow on Atlas & Ink.\n\n${textParts.join('\n\n')}\n\nAtlas & Ink`;
  const htmlParts = sections
    .map((section) => {
      const items = section.names.map((name) => `<li>${escapeHtml(name)}</li>`);
      if (section.more > 0) items.push(`<li>and ${section.more} more</li>`);
      return `<h2 style="font-size:20px;margin:28px 0 8px">${escapeHtml(section.worldName)}</h2>
<ul style="font-size:16px;line-height:1.6;padding-left:20px;margin:0">${items.join('')}</ul>
<p style="margin:16px 0"><a href="${escapeHtml(section.wikiUrl)}" style="background:#7a3e1d;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;font-family:Arial,sans-serif;font-size:14px">Read the wiki</a></p>
<p style="font-family:Arial,sans-serif;font-size:12px;color:#6b6258;margin:0"><a href="${escapeHtml(section.unsubscribeUrl)}" style="color:#6b6258">Stop these emails for ${escapeHtml(section.worldName)}</a></p>`;
    })
    .join('\n');
  const html = `<!doctype html>
<html><body style="margin:0;background:#f6f3ee;font-family:Georgia,serif;color:#241f1a">
<div style="max-width:480px;margin:0 auto;padding:32px 20px">
<p style="font-size:18px;line-height:1.5">New in the wikis you follow.</p>
${htmlParts}
<p style="font-family:Arial,sans-serif;font-size:13px;color:#6b6258;margin-top:32px">Atlas &amp; Ink</p>
</div></body></html>`;
  return { to, subject, text, html };
}

/** The reminder for a scheduled session, sent to members who asked for it. Names the session and its time, nothing more. */
export function sessionReminderEmail(
  to: string,
  options: { worldName: string; label: string; when: string; url: string },
): Mail {
  const { worldName, label, when, url } = options;
  return layout({
    to,
    subject: `${label} is about a day away`,
    intro: `"${label}" in ${worldName} starts ${when}.`,
    buttonLabel: 'Open the sessions page',
    url,
    outro: 'You asked for this reminder. You can turn it off on the Sessions page of this world.',
  });
}
