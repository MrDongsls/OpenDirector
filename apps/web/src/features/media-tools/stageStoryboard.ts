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
import type { Translate } from "../../i18n/I18nProvider.tsx";

import { defaultTranslate } from "../assistant/assistantTranslate.ts";
import {
  parseLocalStageValue,
  sampleStagePreview,
  type StagePreviewSource,
  type LocalStageDocument,
  type StageShot,
} from "./stageConsoleDocument.ts";

import {
  assertStageStoryboard,
  normalizeStoryboardTime,
  stageStoryboardIssue,
  storyboardBlockEnd,
  STORYBOARD_TIME_TOLERANCE,
  type StageStoryboardIssue,
  type StageStoryboardSource,
} from "./stageStoryboardRules.ts";

export type StageStoryboardEdit =
  | { type: "reorder"; blockIds: string[] }
  | { type: "resize"; blockId: string; duration: number }
  | { type: "delete"; blockId: string };

export type StageCutEdit = StageStoryboardEdit
  | { type: "deleteCamera"; cameraId: string }
  | { type: "setDuration"; duration: number };

/** Mirrors the backend default. Only the precheck reads it; the server computes the block. */
const DEFAULT_BLOCK_SECONDS = 2;

export {
  normalizeStoryboardTime, stageStoryboardIssue, stageStoryboardIssueMessageKey,
  assertStageStoryboard, STAGE_STORYBOARD_ISSUES,
} from "./stageStoryboardRules.ts";
export type { StageStoryboardIssue } from "./stageStoryboardRules.ts";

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
  if (capped - remaining <= STORYBOARD_TIME_TOLERANCE) return true;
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
  const end = last ? storyboardBlockEnd(last) : 0;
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


/** Freeze the scene and camera source for one export at absolute stage time. */
export function stageExportPlan(
  stage: LocalStageDocument,
  source: StagePreviewSource,
  t: Translate = defaultTranslate,
) {
  const frozen = parseLocalStageValue(stage, t);
  const storyboard = source.kind === "storyboard";
  if (storyboard) {
    if (!frozen.shots.length)
      throw new Error(t("editors.stage.error.exportStoryboardEmpty"));
    assertStageStoryboard(frozen, t);
  } else if (!frozen.cameras.some((camera) => camera.id === source.cameraId)) {
    throw new Error(t("editors.stage.error.cameraMissing"));
  }
  return {
    duration: storyboard ? readStageStoryboard(frozen).end : frozen.duration,
    sampleAt: (at: number) => sampleStagePreview(frozen, source, at, t),
  };
}
