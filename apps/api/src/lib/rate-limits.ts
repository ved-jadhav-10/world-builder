/**
 * Per-route request limits, keyed by the signed-in user (or the client address when there is no
 * session). They are generous for real use and exist to stop scripts: guessing invite links,
 * flooding uploads or searches, or exporting a world in a loop. Sign-in, sign-up and password
 * reset have Better Auth's own, stricter limits.
 *
 * Counters live in this process's memory, which is right for one API instance. Several instances
 * would need a shared store (Redis) so each client is counted once, not once per instance.
 */
const limit = (max: number, timeWindow: string) => ({ rateLimit: { max, timeWindow } });

export const limits = {
  /** Looking up or accepting an invite link: slows down anyone guessing secrets. */
  inviteUse: limit(30, '5 minutes'),
  /** Making invite links, which can also send emails to people outside the app. */
  inviteCreate: limit(20, '1 hour'),
  /** Emailing one invitation: each is a real email to someone outside the app. */
  inviteEmail: limit(20, '1 hour'),
  worldCreate: limit(20, '1 hour'),
  /** Uploading a map or a picture; each one is decoded and re-encoded on the server. */
  upload: limit(30, '10 minutes'),
  /** Search runs as you type, so the allowance is high. */
  search: limit(120, '1 minute'),
  /** Rolling dice or a table writes to the log, so a script cannot fill it. */
  roll: limit(240, '1 minute'),
  /** A player's own rolls (dice, tables, stat blocks): a hand at the table, not a script. */
  playerRoll: limit(60, '1 minute'),
  /** A test post or an entry posted to Discord goes out to another service. */
  webhookSend: limit(30, '1 minute'),
  /** A graph or family tree reads many links at once. */
  graph: limit(60, '1 minute'),
  /** An export reads the whole world. */
  export: limit(6, '10 minutes'),
  /** A manuscript import arrives in batches, each one writing up to 300 items. */
  import: limit(60, '10 minutes'),
  /** Reading a public wiki; counted by address, since readers have no account. */
  wikiRead: limit(300, '1 minute'),
  /** A wiki map's tiles: panning and zooming asks for dozens at once. */
  wikiTile: limit(1500, '1 minute'),
  /** A wiki page telling the server it was opened (the reader count); one per page shown. */
  wikiView: limit(240, '1 minute'),
  /** Following, unfollowing and the emailed summary's unsubscribe link. */
  wikiFollow: limit(60, '10 minutes'),
  /** Trying a wiki's password: slows down guessing. */
  wikiUnlock: limit(10, '10 minutes'),
  /** A post, an edit or a removal on the party board: quick chat is fine, a flood is not. */
  boardPost: limit(40, '1 minute'),
  /** Starting a thread on the party board. */
  boardThread: limit(12, '10 minutes'),
  /** A calendar app asking for a private feed; counted by address, since it has no session. */
  scheduleFeed: limit(120, '10 minutes'),
  /** Joining a challenge and linking or clearing answers; a person at a keyboard, not a script. */
  challengeWrite: limit(120, '10 minutes'),
  /** An administrator's own changes (prompts, challenges, featured worlds). */
  adminWrite: limit(120, '10 minutes'),
  /** Saving into a library, copying out of one, renaming or removing an item (M111). */
  libraryWrite: limit(120, '10 minutes'),
  /** Making a library and changing who is in one. */
  libraryMembers: limit(40, '10 minutes'),
};
