import { useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../i18n/I18nProvider.tsx";
import type { LocalStageDocument } from "./stageDocument.ts";
import {
  StageStoryboardThumbnailCache,
  prepareStageStoryboardThumbnailKeys,
  stageStoryboardThumbnailSize,
} from "./stageStoryboardThumbnail.ts";
import type { StageTimelineStoryboardInterval } from "./stageTimeline.ts";

/** What the viewport makes of one thumbnail: a picture; nothing possible for that
 * frame, until what it pictures changes; or a request to come back later, while a
 * gesture owns the scene. */
export type StageStoryboardThumbnailShot =
  | { kind: "image"; image: string }
  | { kind: "failed" }
  | { kind: "wait" };

/** Idle time is asked for with a deadline, so a busy page still gets its thumbnails. */
const IDLE_TIMEOUT_MS = 500;
/** How soon to ask again while a gesture owns the scene. */
const GESTURE_POLL_MS = 150;

export interface StageStoryboardTrackProps {
  /** The stage as it is now. A block reads its camera's name from it on every
   * render, and what its thumbnail must show is taken from it. */
  stage: LocalStageDocument;
  /** How many times the live scene gained something the document alone does not
   * announce, such as a loaded model or an arrived background. Every picture made
   * before a change is stale, and is made again. */
  sceneRevision: number;
  /** Every block of the Storyboard, in stored order. */
  blocks: readonly StageTimelineStoryboardInterval[];
  /** The main timeline's length: where a block starts and ends is a share of it. */
  duration: number;
  /** The block the user selected. It is view state, and the block shows it as a fill. */
  selectedBlockId: string | null;
  /** The block the playhead is on. The track derives it on every render and never
   * stores it; the block shows it as a white outline. */
  activeBlockId: string | null;
  /** Pictures one block's camera at one time. It is asked in idle time, one block at
   * a time, and never in a render or a pointer handler. */
  thumbnail: (cameraId: string, start: number) => StageStoryboardThumbnailShot;
  /** Whether the viewport that pictures thumbnails is up. Nothing is asked before it is. */
  thumbnailReady: boolean;
  onSelect: (blockId: string, cameraId: string) => void;
}

/**
 * The blocks of the Storyboard lane.
 *
 * Each block is one button: it selects the block and its camera, moves no playhead
 * and writes nothing. Its name is read from the referenced camera on every render,
 * so a rename reaches every block that shows that camera. The selected block shows
 * it as a fill inside its own box; the block under the playhead as a white outline.
 *
 * A block also shows a picture of its camera at the block's start. The pictures live
 * beside the document, never in it, and are made one at a time in idle time, so the
 * timeline is drawn and the pointer is answered first. A block reports whether its
 * picture is pending, ready or could not be made; while it waits it is a whole block.
 */
export function StageStoryboardTrack({
  stage,
  sceneRevision,
  blocks,
  duration,
  selectedBlockId,
  activeBlockId,
  thumbnail,
  thumbnailReady,
  onSelect,
}: StageStoryboardTrackProps) {
  const { t } = useI18n();
  const cache = useState(() => new StageStoryboardThumbnailCache())[0];
  // A picture arriving is the one thing that changes a block while the stage stands still.
  const [, setArrived] = useState(0);
  const size = useMemo(
    () => stageStoryboardThumbnailSize(stage.aspectRatio),
    [stage.aspectRatio],
  );
  /** What each block's thumbnail must show now. */
  const wanted = useMemo(() => {
    if (!blocks.length) return [];
    const keyFor = prepareStageStoryboardThumbnailKeys(stage, sceneRevision);
    const shots = new Map(stage.shots.map((shot) => [shot.id, shot]));
    return blocks.map((block) => {
      const shot = shots.get(block.id);
      return { block, key: shot ? keyFor(shot) : null };
    });
  }, [blocks, stage, sceneRevision]);
  // The cache is told in the same render that reads it, so a block reports that it
  // waits from the frame its picture goes stale, not from the frame after.
  for (const { block, key } of wanted)
    if (key !== null) cache.want(block.id, key);
  const shoot = useRef(thumbnail);
  shoot.current = thumbnail;

  useEffect(() => {
    // Blocks that left the document are forgotten, with the pictures made for them.
    cache.retain(
      wanted.flatMap(({ block, key }) => (key === null ? [] : [block.id])),
    );
    if (!thumbnailReady) return;
    let stopped = false;
    let idle: number | null = null;
    let timer: number | null = null;
    const cancel = () => {
      if (idle !== null) window.cancelIdleCallback(idle);
      if (timer !== null) window.clearTimeout(timer);
      idle = timer = null;
    };
    // One picture per task: the next asks for idle time of its own, so the pointer
    // and the next frame come first.
    const later = (task: () => void) => {
      if (typeof window.requestIdleCallback === "function")
        idle = window.requestIdleCallback(task, { timeout: IDLE_TIMEOUT_MS });
      else timer = window.setTimeout(task, 0);
    };
    const run = () => {
      idle = timer = null;
      if (stopped) return;
      const next = cache.pending()[0];
      if (!next) return;
      const block = wanted.find(({ block }) => block.id === next.blockId)?.block;
      if (!block) return;
      const shot = shoot.current(block.cameraId, block.start.time);
      if (shot.kind === "wait") {
        timer = window.setTimeout(run, GESTURE_POLL_MS);
        return;
      }
      cache.store(
        next.blockId,
        next.key,
        shot.kind === "failed" ? null : shot.image,
      );
      setArrived((count) => count + 1);
      if (cache.pending().length) later(run);
    };
    if (cache.pending().length) later(run);
    return () => {
      stopped = true;
      cancel();
    };
  }, [wanted, thumbnailReady]);

  return (
    <>
      {wanted.map(({ block }) => {
        const name =
          stage.cameras.find((camera) => camera.id === block.cameraId)?.name ??
          block.cameraId;
        const image = cache.image(block.id);
        return (
          <button
            className="cw-stage-storyboard-block"
            data-testid="director-stage-storyboard-block"
            data-block-id={block.id}
            data-thumbnail-state={cache.state(block.id)}
            key={block.id}
            // A narrow block hides its name, and only the stylesheet knows when: so
            // every block names its camera here, in full.
            title={name}
            type="button"
            style={
              {
                left: `${(block.start.time / duration) * 100}%`,
                width: `${((block.end.time - block.start.time) / duration) * 100}%`,
                "--stage-thumbnail-ratio": `${size.width} / ${size.height}`,
              } as React.CSSProperties
            }
            aria-label={t("editors.stage.ui.storyboardBlockAria", {
              name,
              start: block.start.time.toFixed(2),
              end: block.end.time.toFixed(2),
            })}
            aria-pressed={selectedBlockId === block.id}
            // "time" is the one value that says "the item at the current position".
            aria-current={activeBlockId === block.id ? "time" : undefined}
            onClick={(event) => {
              event.stopPropagation();
              onSelect(block.id, block.cameraId);
            }}
          >
            <span className="cw-stage-storyboard-block-thumbnail">
              {image && <img src={image} alt="" />}
            </span>
            <span className="cw-stage-storyboard-block-name">{name}</span>
          </button>
        );
      })}
    </>
  );
}
