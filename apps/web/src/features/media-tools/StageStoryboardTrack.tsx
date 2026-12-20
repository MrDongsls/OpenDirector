/** What the viewport makes of one thumbnail: a picture; nothing possible for that
 * frame, until what it pictures changes; or a request to come back later, while a
 * gesture owns the scene. */
export type StageStoryboardThumbnailShot =
  | { kind: "image"; image: string }
  | { kind: "failed" }
  | { kind: "wait" };
