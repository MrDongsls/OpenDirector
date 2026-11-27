import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { CanvasIcon } from "./CanvasIcon.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import type { LocalStageDocument, StageShot } from "./stageDocument.ts";
import {
  StageStoryboardThumbnailCache,
  prepareStageStoryboardThumbnailKeys,
  stageStoryboardThumbnailSize,
} from "./stageStoryboardThumbnail.ts";
import { normalizeStoryboardTime, stageStoryboardIssue, type StageStoryboardEdit } from "./stageStoryboard.ts";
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
  displayedShots: readonly StageShot[] | null;
  editable: boolean;
  onPreview: (shots: StageShot[] | null) => void;
  onCommit: (edit: StageStoryboardEdit, block: StageShot, before: readonly StageShot[]) => void;
}

/**
 * The blocks of the Storyboard lane.
 *
 * The block body selects the block and its camera, moves no playhead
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
  displayedShots,
  editable,
  onPreview,
  onCommit,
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
  const gesture = useRef<{
    pointerId: number;
    block: StageShot;
    shots: readonly StageShot[];
    mode: "body" | "reorder" | "resize";
    x: number;
    y: number;
    secondsPerPixel: number;
  } | null>(null);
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
      const shot: StageStoryboardThumbnailShot = gesture.current ? { kind: "wait" } : shoot.current(block.cameraId, block.start.time);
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

  const track = useRef<HTMLDivElement>(null);
  const pendingFrame = useRef<number | null>(null);
  const clearPreviewFrame = () => {
    if (pendingFrame.current === null) return;
    window.cancelAnimationFrame(pendingFrame.current);
    pendingFrame.current = null;
  };
  const preview = useRef(onPreview);
  preview.current = onPreview;
  const cancelGesture = () => {
    const current = gesture.current;
    if (!current) return;
    gesture.current = null;
    clearPreviewFrame();
    if (track.current?.hasPointerCapture(current.pointerId))
      track.current.releasePointerCapture(current.pointerId);
    preview.current(null);
  };
  useEffect(() => {
    const cancelOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !gesture.current) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      cancelGesture();
    };
    window.addEventListener("keydown", cancelOnEscape, true);
    window.addEventListener("blur", cancelGesture);
    return () => {
      window.removeEventListener("keydown", cancelOnEscape, true);
      window.removeEventListener("blur", cancelGesture);
      cancelGesture();
    };
  }, []);
  useEffect(() => {
    if (!editable || (gesture.current && gesture.current.shots !== stage.shots))
      cancelGesture();
  }, [editable, stage.shots]);

  const startGesture = (
    event: ReactPointerEvent<HTMLButtonElement>,
    block: StageShot,
    ownerId?: string,
  ) => {
    if (!editable || !event.isPrimary || event.button !== 0 || gesture.current)
      return;
    const surface = track.current;
    if (!surface) return;
    const owner = ownerId ? stage.shots.find((shot) => shot.id === ownerId) : block;
    if (!owner) return;
    const width = Math.max(1, surface.getBoundingClientRect().width);
    gesture.current = {
      pointerId: event.pointerId,
      block: owner,
      shots: stage.shots,
      mode: ownerId ? "resize" : "body",
      x: event.clientX,
      y: event.clientY,
      secondsPerPixel: duration / width,
    };
    surface.setPointerCapture(event.pointerId);
    event.stopPropagation();
  };
  const projectGesture = ({ pointerId, clientX, clientY }: Pick<PointerEvent, "pointerId" | "clientX" | "clientY">) => {
    const current = gesture.current;
    if (!current || current.pointerId !== pointerId) return;
    const dx = clientX - current.x;
    if (current.mode === "body") {
      if (Math.hypot(dx, clientY - current.y) < 5) return;
      current.mode = "reorder";
    }
    const { block, shots } = current;
    // The offset is measured from pointerdown, so grabbing either side of a
    // boundary starts at the original time.
    const delta = dx * current.secondsPerPixel;
    let edit: StageStoryboardEdit;
    let ordered: readonly StageShot[];
    if (current.mode === "resize") {
      const span = normalizeStoryboardTime(normalizeStoryboardTime(block.duration) + delta);
      if (span === normalizeStoryboardTime(block.duration)) return;
      edit = { type: "resize", blockId: block.id, duration: span };
      ordered = shots.map((shot) => shot.id === block.id ? { ...shot, duration: span } : shot);
    } else {
      const remaining = shots.filter((shot) => shot.id !== block.id);
      const center = block.start + block.duration / 2 + delta;
      const crossing = remaining.findIndex((shot) => center < shot.start + shot.duration / 2);
      const index = crossing === -1 ? remaining.length : crossing;
      ordered = [...remaining.slice(0, index), block, ...remaining.slice(index)];
      if (ordered.every((shot, position) => shot === shots[position])) return;
      edit = { type: "reorder", blockIds: ordered.map((shot) => shot.id) };
    }
    let start = 0;
    const packed = ordered.map((shot) => {
      const placed = { ...shot, start };
      start = normalizeStoryboardTime(start + normalizeStoryboardTime(shot.duration));
      return placed;
    });
    if (stageStoryboardIssue({ ...stage, shots: packed })) return;
    return { edit, packed };
  };
  const finishGesture = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = gesture.current;
    if (!current || current.pointerId !== event.pointerId) return;
    clearPreviewFrame();
    const result = projectGesture(event);
    gesture.current = null;
    if (result) {
      onPreview(result.packed);
      onCommit(result.edit, current.block, current.shots);
    } else {
      onPreview(null);
      if (current.mode === "body") onSelect(current.block.id, current.block.cameraId);
    }
  };
  const layout = displayedShots ?? stage.shots;
  return (
    <div
      ref={track}
      className="cw-stage-storyboard-blocks"
      onPointerMove={(event) => {
        if (gesture.current?.pointerId !== event.pointerId) return;
        const result = projectGesture(event);
        clearPreviewFrame();
        pendingFrame.current = window.requestAnimationFrame(() => {
          pendingFrame.current = null;
          preview.current(result?.packed ?? null);
        });
      }}
      onPointerUp={finishGesture}
      onPointerCancel={cancelGesture}
      onLostPointerCapture={cancelGesture}
      onClick={(event) => event.stopPropagation()}
    >
      {layout.map((block, index) => {
        const name =
          stage.cameras.find((camera) => camera.id === block.cameraId)?.name ??
          block.cameraId;
        const image = cache.image(block.id);
        return (
          <div
            key={block.id}
            className="cw-stage-storyboard-block-shell"
            style={{
              left: `${(block.start / duration) * 100}%`,
              width: `${(block.duration / duration) * 100}%`,
            }}
          >
            <button
              className="cw-stage-storyboard-block"
              data-testid="director-stage-storyboard-block"
              data-block-id={block.id}
              data-thumbnail-state={cache.state(block.id)}
              // A narrow block hides its name, and only the stylesheet knows when: so
              // every block names its camera here, in full.
              title={name}
              type="button"
              style={
                {
                  "--stage-thumbnail-ratio": `${size.width} / ${size.height}`,
                } as React.CSSProperties
              }
              aria-label={t("editors.stage.ui.storyboardBlockAria", {
                name,
                start: block.start.toFixed(2),
                end: (block.start + block.duration).toFixed(2),
              })}
              aria-pressed={selectedBlockId === block.id}
              // "time" is the one value that says "the item at the current position".
              aria-current={activeBlockId === block.id ? "time" : undefined}
              onPointerDown={(event) => {
                const handle = (event.target as HTMLElement).closest<HTMLElement>("[data-boundary-owner]");
                startGesture(event, block, handle?.dataset.boundaryOwner);
              }}
              onClick={(event) => {
                event.stopPropagation();
                // Pointer selection is handled by the gesture. Keyboard activation
                // and activation from a disabled gesture still select the block.
                if (event.detail === 0 || !editable) onSelect(block.id, block.cameraId);
              }}
            >
              <span className="cw-stage-storyboard-block-thumbnail">
                {image && <img src={image} alt="" />}
              </span>
              <span className="cw-stage-storyboard-block-name">{name}</span>
              {editable && (index === 0 ? ["right"] : ["left", "right"]).map((edge) => (
                <span
                  aria-hidden="true"
                  className={`cw-stage-storyboard-resize-handle is-${edge}`}
                  data-testid="director-stage-storyboard-resize-handle"
                  data-edge={edge}
                  data-boundary-owner={edge === "left" ? layout[index - 1].id : block.id}
                  key={edge}
                />
              ))}
            </button>
            {editable && !displayedShots && (
              <button
                className="cw-stage-storyboard-delete"
                data-testid="director-stage-storyboard-delete-block"
                data-block-id={block.id}
                type="button"
                aria-label={t("editors.stage.ui.storyboardDeleteBlock")}
                title={t("editors.stage.ui.storyboardDeleteBlock")}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  if (!gesture.current) onCommit({ type: "delete", blockId: block.id }, block, stage.shots);
                }}
              >
                <CanvasIcon name="trash" size={12} />
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
