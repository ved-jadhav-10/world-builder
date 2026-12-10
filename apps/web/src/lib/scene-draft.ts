import type { RichTextDoc } from '@atlas/shared';
import { kvDelete, kvGet, kvSet } from '@/lib/offline-kv';
import { draftKey } from '@/lib/offline-keys';
import type { LiveLeftover } from '@/lib/live-rest';

/*
 * A scene's text that could not be saved because the network was down, kept on this device. This
 * is for pages that save the old way (a tab that fell back from live editing, or one opened
 * without it); a scene that is edited live keeps its text through the live document instead
 * (offline-room.ts). It is sent when the network is back, or at the next time the scene is opened,
 * under the same rule as every other unsaved text (scene-remote.ts): if the scene was changed
 * somewhere else meanwhile, nothing is saved until the writer chooses.
 *
 * `known` is the text the server had when the draft was made, which is what a change made
 * elsewhere is weighed against.
 */

export interface SceneDraft {
  body: RichTextDoc | null;
  known: RichTextDoc | null;
  /** When it was kept, in milliseconds. */
  at: number;
}

export const readSceneDraft = (userId: string, sceneId: string) =>
  kvGet<SceneDraft>(draftKey(userId, sceneId));

export const keepSceneDraft = (userId: string, sceneId: string, draft: SceneDraft) =>
  kvSet(draftKey(userId, sceneId), draft);

export const dropSceneDraft = (userId: string, sceneId: string) =>
  kvDelete(draftKey(userId, sceneId));

/**
 * A kept draft as the leftover of a live session: the page starts from it exactly as it does
 * from the text a live session was left with (live-rest.ts `restStart`).
 */
export const draftAsLeftover = (draft: SceneDraft | null | undefined): LiveLeftover | null =>
  draft ? { draft: draft.body, base: draft.known } : null;
