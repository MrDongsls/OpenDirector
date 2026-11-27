/**
 * The continuous Director Stage Storyboard: a read model and one explicit validator.
 *
 * The append rule lives in the backend application service. The UI sends
 * `director.storyboard.append` and merges the block the server acknowledged; nothing here
 * builds a block to persist. This module only projects what a stage already stores, for
 * presentation and for prechecks the backend validates again.
 *
 * Every time is judged after millisecond normalization with the rule the Python service
 * uses, so both sides reach the same verdict on the same input. The stored parser
 * (`parseLocalStageValue`) deliberately stays lenient: a stage saved before the continuity
 * rule still loads, and only a frontend write boundary calls {@link assertStageStoryboard}.
 */
import type { Translate } from "../i18n/I18nProvider.tsx";
import type { MessageKey } from "../i18n/types.ts";
import type { ContractIssue, DirectorDurationResult } from "../contracts/generated.ts";
import { defaultTranslate } from "./assistantTranslate.ts";
import {
  normalizeStoryboardTime,
  parseLocalStageValue,
  sampleStagePreview,
  type LocalStageDocument,
  type StageShot,
} from "./stageDocument.ts";

export type StageStoryboardEdit =
  | { type: "reorder"; blockIds: string[] }
  | { type: "resize"; blockId: string; duration: number }
  | { type: "delete"; blockId: string };

export type StageCutEdit = StageStoryboardEdit
  | { type: "deleteCamera"; cameraId: string }
  | { type: "setDuration"; duration: number };

export type StageCutReceipt = Pick<LocalStageDocument, "shots" | "activeCameraId" | "cameraSource"> & {
  durationChange?: DirectorDurationResult;
};

export function sameStageStoryboard(
  left: readonly StageShot[],
  right: readonly StageShot[],
): boolean {
  return left.length === right.length && left.every((shot, index) => {
    const other = right[index];
    return shot.id === other.id && shot.cameraId === other.cameraId &&
      shot.start === other.start && shot.duration === other.duration;
  });
}

/**
 * Stable reasons a Storyboard is not continuous or cannot take another block. They are
 * business values shared with the backend catalog and are never translated; only the text
 * {@link stageStoryboardIssueMessageKey} selects changes with the interface language.
 */
export const STAGE_STORYBOARD_ISSUES = [
  "storyboard_leading_gap",
  "storyboard_internal_gap",
  "storyboard_overlap",
  "storyboard_exceeds_duration",
  "storyboard_duration_invalid",
  "storyboard_camera_unknown",
  "storyboard_block_invalid",
  "storyboard_block_exists",
  "storyboard_exhausted",
  "storyboard_order_invalid",
  "storyboard_block_unknown",
] as const;

export type StageStoryboardIssue = (typeof STAGE_STORYBOARD_ISSUES)[number];

/**
 * What the Storyboard rules read. A local stage satisfies it, and so does the Director
 * Stage document a command carries, so one validator serves both write boundaries.
 */
export interface StageStoryboardSource {
  readonly duration: number;
  readonly shots: readonly StageShot[];
  readonly cameras: readonly { readonly id: string }[];
}

/**
 * The generated contract is the source of truth. A backend code without an entry here, or
 * an entry the backend does not know, makes this type `never`.
 */
type BackendStoryboardIssue = Extract<ContractIssue["code"], `storyboard_${string}`>;
export type StoryboardIssuesMatchTheBackend = [
  Exclude<BackendStoryboardIssue, StageStoryboardIssue>,
  Exclude<StageStoryboardIssue, BackendStoryboardIssue>,
] extends [never, never]
  ? true
  : never;

/**
 * Keeps the promise above: the build fails on this line when the two lists disagree.
 * `never` accepts no value, so one code that either side has alone is a compile error.
 */
export const STORYBOARD_ISSUES_MATCH_BACKEND: StoryboardIssuesMatchTheBackend = true;

/** Same line as the backend rule and the stored interval checks: float noise is not a gap. */
const TIME_TOLERANCE = 1e-8;
/** Mirrors the backend default. Only the precheck reads it; the server computes the block. */
const DEFAULT_BLOCK_SECONDS = 2;

// The one normalization rule lives with the stage document, which the preview sampling
// reads; it is re-exported here because the Storyboard read model and its callers import
// it from this module.
export { normalizeStoryboardTime };

export interface StageStoryboardBlock {
  readonly id: string;
  readonly cameraId: string;
  /** Position in the stored Storyboard, starting at zero. */
  readonly order: number;
  /** As stored, in seconds. */
  readonly start: number;
  /** As stored, in seconds. */
  readonly duration: number;
}

export interface StageStoryboardView {
  /** The stored blocks in stored order, reported as stored. */
  readonly blocks: readonly StageStoryboardBlock[];
  /** End of the last block in millisecond-normalized seconds; zero when there is none. */
  readonly end: number;
  readonly canAppend: boolean;
  /** Why no block can be appended; null when one can. */
  readonly cannotAppendReason: StageStoryboardIssue | null;
}

/**
 * The first continuity violation of a stage's Storyboard, or null when it is continuous.
 *
 * Blocks are read in stored order and never changed: the first starts at zero, each later
 * one starts where the previous one ends, every duration is positive, every camera exists
 * and every identity is used once. Times are judged after normalization, so float noise is
 * neither a gap nor an overlap and a duration that rounds to nothing is not positive.
 */
export function stageStoryboardIssue(
  stage: StageStoryboardSource,
): StageStoryboardIssue | null {
  const cameras = new Set(stage.cameras.map((camera) => camera.id));
  const identities = new Set<string>();
  let previousEnd = 0;
  for (const [index, shot] of stage.shots.entries()) {
    if (identities.has(shot.id)) return "storyboard_block_exists";
    identities.add(shot.id);
    if (!cameras.has(shot.cameraId)) return "storyboard_camera_unknown";
    const start = normalizeStoryboardTime(shot.start);
    const duration = normalizeStoryboardTime(shot.duration);
    if (duration <= 0) return "storyboard_duration_invalid";
    if (index === 0 && start !== 0) return "storyboard_leading_gap";
    if (start > previousEnd) return "storyboard_internal_gap";
    if (start < previousEnd) return "storyboard_overlap";
    const end = normalizeStoryboardTime(start + duration);
    if (end - stage.duration > TIME_TOLERANCE) {
      return "storyboard_exceeds_duration";
    }
    previousEnd = end;
  }
  return null;
}

/**
 * Whether positive main-timeline time remains after `start` for another block.
 *
 * The remainder is normalized first because the block is stored in milliseconds. When
 * rounding it up would run past a main duration that itself has sub-millisecond precision,
 * a millisecond is given back; if nothing positive remains there is no usable time.
 */
function hasUsableTime(stage: StageStoryboardSource, start: number): boolean {
  const remaining = stage.duration - start;
  const span = normalizeStoryboardTime(remaining);
  if (remaining <= 0 || span <= 0) return false;
  const capped = Math.min(DEFAULT_BLOCK_SECONDS, span);
  if (capped - remaining <= TIME_TOLERANCE) return true;
  return normalizeStoryboardTime(capped - 0.001) > 0;
}

/**
 * The Storyboard of a stage for presentation and prechecks. Nothing is sorted, compacted,
 * repaired or normalized in what it reports: the blocks are the stored blocks.
 */
export function readStageStoryboard(
  stage: StageStoryboardSource,
): StageStoryboardView {
  const issue = stageStoryboardIssue(stage);
  const last = stage.shots.at(-1);
  const end = last ? normalizeStoryboardTime(last.start + last.duration) : 0;
  const cannotAppendReason =
    issue ?? (hasUsableTime(stage, end) ? null : "storyboard_exhausted");
  return {
    blocks: stage.shots.map((shot, order) => ({
      id: shot.id,
      cameraId: shot.cameraId,
      order,
      start: shot.start,
      duration: shot.duration,
    })),
    end,
    canAppend: cannotAppendReason === null,
    cannotAppendReason,
  };
}

const ISSUE_MESSAGE_KEYS = {
  storyboard_leading_gap: "editors.stage.storyboard.reason.leadingGap",
  storyboard_internal_gap: "editors.stage.storyboard.reason.internalGap",
  storyboard_overlap: "editors.stage.storyboard.reason.overlap",
  storyboard_exceeds_duration: "editors.stage.storyboard.reason.exceedsDuration",
  storyboard_duration_invalid: "editors.stage.storyboard.reason.durationInvalid",
  storyboard_camera_unknown: "editors.stage.storyboard.reason.cameraUnknown",
  storyboard_block_invalid: "editors.stage.storyboard.reason.blockInvalid",
  storyboard_block_exists: "editors.stage.storyboard.reason.blockExists",
  storyboard_order_invalid: "editors.stage.storyboard.reason.orderInvalid",
  storyboard_block_unknown: "editors.stage.storyboard.reason.blockUnknown",
  storyboard_exhausted: "editors.stage.storyboard.reason.exhausted",
} as const satisfies Record<StageStoryboardIssue, MessageKey>;

/** The catalog entry that explains one stable reason. */
export function stageStoryboardIssueMessageKey(
  issue: StageStoryboardIssue,
): MessageKey {
  return ISSUE_MESSAGE_KEYS[issue];
}

/**
 * Reject a discontinuous Storyboard at a frontend write boundary, with the localized
 * reason. The backend validates the same rule again when the document is saved.
 */
export function assertStageStoryboard(
  stage: StageStoryboardSource,
  t: Translate = defaultTranslate,
): void {
  const issue = stageStoryboardIssue(stage);
  if (issue !== null) {
    throw new Error(t(stageStoryboardIssueMessageKey(issue)));
  }
}

/**
 * Put a block the server already stored at the end of the latest draft.
 *
 * Nothing about the block is computed here: its identity, camera, start and duration
 * are the server's, read back from the refreshed project state. The draft is judged
 * as it is now, because the user may have kept editing while the command was in
 * flight. When the result would not be a continuous Storyboard, nothing is merged and
 * the error carries the localized reason.
 */
export function mergeStageStoryboardBlock(
  stage: LocalStageDocument,
  block: StageShot,
  t: Translate = defaultTranslate,
): LocalStageDocument {
  const shots = [...stage.shots, { ...block }];
  // The stable reason first: the stored parser would only say the interval is invalid.
  assertStageStoryboard({ ...stage, shots }, t);
  return parseLocalStageValue({ ...stage, shots }, t);
}


/** Freeze the scene and camera source for one export at absolute stage time. */
export function stageExportPlan(
  stage: LocalStageDocument,
  source: string,
  t: Translate = defaultTranslate,
) {
  const frozen = parseLocalStageValue(stage, t);
  const storyboard = source === "storyboard";
  if (storyboard) {
    if (!frozen.shots.length)
      throw new Error(t("editors.stage.error.exportStoryboardEmpty"));
    assertStageStoryboard(frozen, t);
  } else if (!frozen.cameras.some((camera) => camera.id === source)) {
    throw new Error(t("editors.stage.error.cameraMissing"));
  }
  return {
    duration: storyboard ? readStageStoryboard(frozen).end : frozen.duration,
    sampleAt: (at: number) => sampleStagePreview(frozen,
      storyboard ? { kind: "storyboard" } : { kind: "camera", cameraId: source }, at, t),
  };
}
