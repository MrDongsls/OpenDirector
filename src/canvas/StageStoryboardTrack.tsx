import { useI18n } from "../i18n/I18nProvider.tsx";
import type { LocalStageDocument } from "./stageDocument.ts";
import type { StageTimelineStoryboardInterval } from "./stageTimeline.ts";

export interface StageStoryboardTrackProps {
  /** Every block of the Storyboard, in stored order. */
  blocks: readonly StageTimelineStoryboardInterval[];
  /** The stage's cameras. A block is named after its camera as it is now. */
  cameras: LocalStageDocument["cameras"];
  /** The main timeline's length: where a block starts and ends is a share of it. */
  duration: number;
  /** The block the user selected. It is view state, and the block shows it as a fill. */
  selectedBlockId: string | null;
  /** The block the playhead is on. The track derives it on every render and never
   * stores it; the block shows it as a white outline. */
  activeBlockId: string | null;
  onSelect: (blockId: string, cameraId: string) => void;
}

/**
 * The blocks of the Storyboard lane.
 *
 * Each block is one button: it selects the block and its camera, moves no playhead
 * and writes nothing. Its name is read from the referenced camera on every render,
 * so a rename reaches every block that shows that camera. The selected block shows
 * it as a fill inside its own box; the block under the playhead as a white outline.
 */
export function StageStoryboardTrack({
  blocks,
  cameras,
  duration,
  selectedBlockId,
  activeBlockId,
  onSelect,
}: StageStoryboardTrackProps) {
  const { t } = useI18n();
  return (
    <>
      {blocks.map((block) => {
        const name =
          cameras.find((camera) => camera.id === block.cameraId)?.name ??
          block.cameraId;
        return (
          <button
            className="cw-stage-storyboard-block"
            data-testid="director-stage-storyboard-block"
            data-block-id={block.id}
            key={block.id}
            type="button"
            style={{
              left: `${(block.start.time / duration) * 100}%`,
              width: `${((block.end.time - block.start.time) / duration) * 100}%`,
            }}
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
            <span className="cw-stage-storyboard-block-name">{name}</span>
          </button>
        );
      })}
    </>
  );
}
