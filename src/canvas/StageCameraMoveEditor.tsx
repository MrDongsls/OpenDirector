import { useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { StageDragNumber } from "./StageDragNumber.tsx";
import {
  StageCameraMoveGeometry,
  type CameraMovePicture,
} from "./StageCameraMoveGeometry.tsx";
import { StageCameraMoveTrack } from "./StageCameraMoveTrack.tsx";
import {
  stageWithReplacement,
  stageWithCameraMove,
  cameraMoveIssue,
  cameraMoveSeams,
  cameraMoveAmplitude,
  cameraMoveMinimumDuration,
  cameraMoveMaximumDuration,
  cameraMoveWithAmplitude,
  cameraMovePathLength,
  retimeCameraMove,
  isOrbitMove,
  CAMERA_MOVE_PRESETS,
  type CameraMoveClip,
  type CameraMoveReview,
  type CameraMovePreflight,
} from "./stageCameraMoves.ts";
import {
  type LocalStageDocument,
  type StageCamera,
  type Vector3Value,
} from "./stageDocument.ts";

function CameraMoveAxes({ view }: { view: StageCamera | undefined }) {
  const { t } = useI18n();
  const p = view?.position ?? { x: 1, y: 0.8, z: 1 },
    target = view?.target ?? { x: 0, y: 0, z: 0 };
  const bx = p.x - target.x,
    by = p.y - target.y,
    bz = p.z - target.z;
  const length = Math.hypot(bx, by, bz) || 1,
    horizontal = Math.hypot(bx, bz) || 1;
  const right = { x: bz / horizontal, y: 0, z: -bx / horizontal };
  const up = {
    x: (by / length) * right.z,
    y: (bz * right.x - bx * right.z) / length,
    z: (-by / length) * right.x,
  };
  const points = (["x", "y", "z"] as const).map((axis, index) => ({
    axis,
    x: 62 + right[axis] * 33,
    y: 54 - up[axis] * 33,
    color: ["#ff7778", "#64e6c1", "#7e94ff"][index],
  }));
  return (
    <div className="cw-stage-move-axis" aria-hidden="true">
      <svg viewBox="0 0 124 105">
        {points.map((point) => (
          <g key={point.axis}>
            <line
              x1="62"
              y1="54"
              x2={point.x}
              y2={point.y}
              stroke={point.color}
            />
            <circle cx={point.x} cy={point.y} r="12" fill={point.color} />
            <text
              x={point.x}
              y={point.y}
              dominantBaseline="central"
              textAnchor="middle"
            >
              {point.axis.toUpperCase()}
            </text>
          </g>
        ))}
      </svg>
      <small>
        {t("cameraMove.viewFov", { value: (view?.fov ?? 45).toFixed(0) })}
      </small>
    </div>
  );
}

export function StageCameraMoveEditor({
  stage,
  cameraId,
  clip,
  mainTime,
  isNew = false,
  onApply,
  onClose,
  capture,
  onDelete,
  onConvert,
  onReview,
}: {
  stage: LocalStageDocument;
  cameraId: string;
  clip: CameraMoveClip;
  mainTime: number;
  isNew?: boolean;
  onApply: (
    clip: CameraMoveClip,
    composition: boolean,
    review?: CameraMoveReview,
    neighbors?: CameraMoveClip[],
  ) => Promise<void>;
  onReview?: (
    clip: CameraMoveClip,
    composition: boolean,
  ) => Promise<CameraMovePreflight>;
  onClose: () => void;
  onDelete?: () => Promise<void>;
  onConvert?: () => Promise<void>;
  capture: (
    stage: LocalStageDocument,
    cameraId: string,
    time: number,
    view?: "scene" | "camera",
    sceneCamera?: StageCamera,
    showMovement?: boolean,
    sceneAspect?: number,
  ) => CameraMovePicture;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(() => structuredClone(clip));
  const [step, setStep] = useState(0);
  const [placed, setPlaced] = useState(!isNew);
  const [placing, setPlacing] = useState(false);
  const [at, setAt] = useState(clip.start);
  const [playing, setPlaying] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [previewError, setPreviewError] = useState("");
  const [alignmentOnly, setAlignmentOnly] = useState(false);
  const [alignedNeighbors, setAlignedNeighbors] = useState<CameraMoveClip[]>(
    [],
  );
  const [review, setReview] = useState<{
    key: string;
    result: CameraMovePreflight;
  } | null>(null);
  const [approved, setApproved] = useState(false);
  const [staleReview, setStaleReview] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [viewVersion, setViewVersion] = useState(0);
  const [viewRevision, setViewRevision] = useState(0);
  const sceneCamera = useRef<StageCamera | undefined>(undefined);
  const root = useRef<HTMLDivElement>(null);
  const [sceneAspect, setSceneAspect] = useState(16 / 9);
  useEffect(() => {
    const surface = root.current?.querySelector<HTMLElement>(
      step < 2 ? ".cw-stage-move-world" : ".cw-stage-move-previews figure",
    );
    if (!surface) return;
    const observer = new ResizeObserver(() => {
      if (surface.clientWidth && surface.clientHeight)
        setSceneAspect(surface.clientWidth / surface.clientHeight);
    });
    observer.observe(surface);
    return () => observer.disconnect();
  }, [step]);
  const busy = useRef(false);
  const [pictures, setPictures] = useState({
    scene: "",
    camera: "",
    at: clip.start,
  });
  const [previewPending, setPreviewPending] = useState(true);
  const compositionChanged =
    isNew ||
    (!alignmentOnly &&
      JSON.stringify(draft.startingPose) !== JSON.stringify(clip.startingPose));
  const reviewKey = JSON.stringify({
    draft,
    stage,
    alignmentOnly,
    alignedNeighbors,
  });
  const currentReviewKey = useRef(reviewKey);
  currentReviewKey.current = reviewKey;
  useEffect(() => {
    if (review && review.key !== reviewKey) {
      setReview(null);
      setApproved(false);
      setStaleReview(true);
    }
  }, [review, reviewKey]);
  const validReview = review?.key === reviewKey ? review.result : null;
  const replacementApproved =
    !!validReview && approved && validReview.replacement.canApply;
  const candidate = useMemo(
    () =>
      stageWithCameraMove(
        replacementApproved
          ? stageWithReplacement(stage, cameraId, draft, compositionChanged)
          : {
              ...stage,
              cameras: stage.cameras.map((c) =>
                c.id === cameraId
                  ? {
                      ...c,
                      moveClips: c.moveClips?.map(
                        (m) => alignedNeighbors.find((a) => a.id === m.id) ?? m,
                      ),
                    }
                  : c,
              ),
            },
        cameraId,
        draft,
        compositionChanged,
      ),
    [
      stage,
      cameraId,
      draft,
      compositionChanged,
      replacementApproved,
      alignedNeighbors,
    ],
  );
  const camera = candidate.cameras.find((c) => c.id === cameraId)!;
  const physicalIssue = cameraMoveIssue(camera, stage.duration, stage.fps);
  const amplitudeValue = cameraMoveAmplitude(draft);
  const issue =
    physicalIssue ??
    (amplitudeValue < 0.1 - 1e-8 || amplitudeValue > 3 + 1e-8
      ? "cameraMove.speed"
      : draft.duration > cameraMoveMaximumDuration(draft) + 1e-8
        ? "cameraMove.timing"
        : null);
  const seams = cameraMoveSeams(camera);
  const feedbackIssue = placing ? null : issue;
  const amplitude = cameraMoveAmplitude(draft);
  const distance = Math.hypot(
    draft.startingPose.position.x - draft.startingPose.target.x,
    draft.startingPose.position.y - draft.startingPose.target.y,
    draft.startingPose.position.z - draft.startingPose.target.z,
  );
  const maximumDuration = Math.min(
    stage.duration - draft.start,
    cameraMoveMaximumDuration(draft),
  );
  const presetName = t(`cameraMove.${draft.presetId}`);
  const update = (next: CameraMoveClip) => {
    setDraft(next);
    setPlaying(false);
    setAt(next.start);
    setAlignmentOnly(false);
  };
  const timing = (key: "start" | "duration", value: number) =>
    update(
      retimeCameraMove(
        draft,
        key === "start" ? "move" : "right",
        key === "start" ? value : draft.start + value,
        stage.fps,
        false,
        stage.duration,
      ),
    );
  const changeDistance = (value: number) => {
    const p = draft.startingPose;
    const ratio = value / Math.max(distance, 1e-6);
    const position = {
      x: p.target.x + (p.position.x - p.target.x) * ratio,
      y: p.target.y + (p.position.y - p.target.y) * ratio,
      z: p.target.z + (p.position.z - p.target.z) * ratio,
    };
    update(
      cameraMoveWithAmplitude(
        { ...draft, startingPose: { ...p, position } },
        amplitude,
      ),
    );
  };
  const editEndpoint = (field: "position" | "target", value: Vector3Value) => {
    setDraft((current) => {
      const p = current.startingPose;
      const next = {
        ...current,
        startingPose: { ...p, [field]: value },
        parameters: { ...current.parameters },
      };
      if (field === "target") {
        next.startingPose.position = {
          x: p.position.x + value.x - p.target.x,
          y: p.position.y + value.y - p.target.y,
          z: p.position.z + value.z - p.target.z,
        };
        if (isOrbitMove(current.presetId))
          next.parameters.center = { ...value };
        if (current.presetId === "dolly-zoom")
          next.parameters.anchor = { ...value };
      }
      return cameraMoveWithAmplitude(next, cameraMoveAmplitude(current));
    });
    setPlaying(false);
    setAt(draft.start);
    setAlignmentOnly(false);
  };
  useEffect(() => {
    const previous = document.activeElement;
    root.current?.focus();
    return () => {
      if (previous instanceof HTMLElement && document.contains(previous))
        previous.focus();
    };
  }, []);
  useEffect(() => {
    if (!playing) return;
    let frame = 0,
      previous = performance.now();
    const tick = (now: number) => {
      const elapsed = Math.min(0.1, (now - previous) / 1000);
      previous = now;
      setAt((time) => {
        const next = time + elapsed;
        if (next >= draft.start + draft.duration) {
          setPlaying(false);
          return draft.start + draft.duration;
        }
        return next;
      });
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, draft.start, draft.duration]);
  const request = useRef({
    candidate,
    stage,
    cameraId,
    at,
    capture,
    issue,
    placed,
    sceneAspect,
  });
  request.current = {
    candidate,
    stage,
    cameraId,
    at,
    capture,
    issue,
    placed,
    sceneAspect,
  };
  const frames = useRef<[number, number]>([0, 0]);
  useEffect(() => {
    setPreviewPending(true);
    if (frames.current.some(Boolean)) return;
    frames.current[0] = requestAnimationFrame(() => {
      frames.current[0] = 0;
      frames.current[1] = requestAnimationFrame(() => {
        frames.current[1] = 0;
        const r = request.current;
        try {
          const source = r.issue
            ? {
                ...r.stage,
                cameras: r.stage.cameras.map((c) =>
                  c.id === r.cameraId
                    ? {
                        ...c,
                        pose: r.candidate.cameras.find(
                          (c) => c.id === r.cameraId,
                        )!.pose,
                        moveClips: [],
                      }
                    : c,
                ),
              }
            : r.candidate;
          const scene = r.capture(
            source,
            r.cameraId,
            r.at,
            "scene",
            sceneCamera.current,
            r.placed,
            r.sceneAspect,
          );
          sceneCamera.current ??= scene.camera;
          setPictures({
            scene: scene.image,
            camera: r.placed
              ? r.capture(source, r.cameraId, r.at, "camera").image
              : "",
            at: r.at,
          });
          setPreviewError("");
        } catch {
          setPreviewError(t("editors.stage.ui.rendererNotReady"));
        } finally {
          setPreviewPending(false);
        }
      });
    });
  }, [
    candidate,
    stage,
    cameraId,
    at,
    capture,
    issue,
    placed,
    viewRevision,
    viewVersion,
    sceneAspect,
    t,
  ]);
  useEffect(
    () => () => {
      frames.current.forEach(cancelAnimationFrame);
      frames.current = [0, 0];
    },
    [],
  );
  const perform = async (action: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    setSaving(true);
    setError("");
    setPlaying(false);
    try {
      await action();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      setReview(null);
      setApproved(false);
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };
  const cancel = (
    <button disabled={saving} onClick={onClose}>
      ×　{t("cameraMove.cancel")}
    </button>
  );
  const back = (
    <button
      disabled={saving}
      onClick={() => {
        setPlaying(false);
        setAt(draft.start);
        setStep(step - 1);
      }}
    >
      ←　{t("cameraMove.back")}
    </button>
  );
  const next = (
    <button
      disabled={!placed || saving}
      onClick={() => {
        setStep(step + 1);
        setAt(draft.start);
      }}
    >
      {t("cameraMove.next")}　→
    </button>
  );
  const apply = (
    <button
      className="cw-stage-move-apply"
      disabled={!placed || !!issue || saving}
      onClick={() =>
        void perform(() =>
          onApply(
            draft,
            compositionChanged,
            replacementApproved ? validReview!.replacement.review : undefined,
            alignedNeighbors,
          ),
        )
      }
    >
      ✓　{t("cameraMove.apply")}
    </button>
  );
  return (
    <div
      className="cw-stage-move-backdrop"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div
        ref={root}
        className="cw-stage-move-editor"
        data-step={step + 1}
        role="dialog"
        aria-modal="true"
        aria-label={t("cameraMove.title")}
        tabIndex={-1}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Escape" && !saving) {
            event.preventDefault();
            onClose();
          }
          if (event.key === "Tab") {
            const controls = [
              ...root.current!.querySelectorAll<HTMLElement>(
                'button:not(:disabled), input:not(:disabled), [tabindex="0"]',
              ),
            ].filter((n) => n.getClientRects().length);
            const first = controls[0],
              last = controls.at(-1);
            if (
              event.shiftKey &&
              (document.activeElement === first ||
                document.activeElement === root.current)
            ) {
              event.preventDefault();
              last?.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
              event.preventDefault();
              first?.focus();
            }
          }
        }}
      >
        {step < 2 && (
          <div className="cw-stage-move-world">
            {pictures.scene && sceneCamera.current && (
              <StageCameraMoveGeometry
                key={viewVersion}
                image={pictures.scene}
                viewCamera={sceneCamera.current}
                pose={draft.startingPose}
                mode={!placed ? "place" : step === 0 ? "target" : "bearing"}
                disabled={saving}
                onEdit={editEndpoint}
                onPlace={() => setPlaced(true)}
                onDragChange={setPlacing}
                onView={(view) => {
                  sceneCamera.current = view;
                  setViewRevision((v) => v + 1);
                }}
              />
            )}
            <div className="cw-stage-move-view-tools">
              <CameraMoveAxes view={sceneCamera.current} />
              <button
                onClick={() => {
                  sceneCamera.current = undefined;
                  setViewVersion((v) => v + 1);
                }}
              >
                {t("cameraMove.resetView")}
              </button>
            </div>
          </div>
        )}
        <section className="cw-stage-move-panel">
          <header>
            <span className="cw-stage-move-step-icon" aria-hidden="true">
              {step === 0 ? "⊕" : step === 1 ? "⤧" : "⠿"}
            </span>
            <span className="cw-stage-move-step">
              {t("cameraMove.stepNumber", { step: step + 1 })}
            </span>
            <strong>
              {t(
                step === 0
                  ? "cameraMove.setTarget"
                  : step === 1
                    ? "cameraMove.setPath"
                    : "cameraMove.timingStep",
              )}
            </strong>
            {step < 2 ? (
              <span className="cw-stage-move-muted">
                {t("cameraMove.title")} · {presetName}
              </span>
            ) : (
              <div className="cw-stage-move-heading">
                <h3>{t("cameraMove.previewMove", { name: presetName })}</h3>
                <p>{t("cameraMove.timingHint")}</p>
              </div>
            )}
            <div className="cw-stage-move-header-actions">
              {step === 2 && back}
              {cancel}
              {step === 2 && apply}
            </div>
          </header>
          {step === 0 && (
            <>
              <p className="cw-stage-move-instruction">
                {t(
                  placed ? "cameraMove.refineTarget" : "cameraMove.placeTarget",
                )}
              </p>
              {placed && (
                <div className="cw-stage-move-target-row">
                  <output>
                    {t("cameraMove.targetHeight", {
                      height: draft.startingPose.target.y.toFixed(2),
                    })}
                  </output>
                  <button onClick={() => setPlaced(false)}>
                    ↺　{t("cameraMove.replaceTarget")}
                  </button>
                  {next}
                </div>
              )}
            </>
          )}
          {step === 1 && (
            <>
              <p className="cw-stage-move-instruction">
                {t("cameraMove.bearingHint")}
              </p>
              <div className="cw-stage-move-target-row">
                <output>
                  {t("cameraMove.targetHeight", {
                    height: draft.startingPose.target.y.toFixed(2),
                  })}
                </output>
                <StageDragNumber
                  label={t("cameraMove.cameraDistance")}
                  ariaLabel={t("cameraMove.cameraDistance")}
                  value={distance}
                  min={0.2}
                  max={10000}
                  step={0.01}
                  unit={t("cameraMove.unit.m")}
                  valueAlign="start"
                  formatValue={(v) => v.toFixed(2)}
                  onCommit={changeDistance}
                />
              </div>
              <footer>
                {back}
                {next}
              </footer>
            </>
          )}
          {step === 2 && (
            <>
              <div className="cw-stage-move-timing-fields">
                <div>
                  <label>
                    {t("cameraMove.start")}
                    <button
                      className="cw-stage-move-use-current"
                      onClick={() => timing("start", mainTime)}
                    >
                      ◷　{t("cameraMove.useCurrent")}
                    </button>
                  </label>
                  <StageDragNumber
                    label=""
                    ariaLabel={t("cameraMove.start")}
                    value={draft.start}
                    min={0}
                    max={Math.max(0, stage.duration - draft.duration)}
                    step={0.01}
                    unit={t("cameraMove.unit.s")}
                    valueAlign="start"
                    formatValue={(v) => String(Number(v.toFixed(3)))}
                    onCommit={(v) => timing("start", v)}
                  />
                </div>
                <div>
                  <label>{t("cameraMove.duration")}</label>
                  <StageDragNumber
                    label=""
                    ariaLabel={t("cameraMove.duration")}
                    value={draft.duration}
                    min={cameraMoveMinimumDuration(draft, stage.fps)}
                    max={
                      draft.presetId === "half-arc"
                        ? Math.min(
                            stage.duration - draft.start,
                            cameraMovePathLength(draft) * 30,
                          )
                        : maximumDuration
                    }
                    step={0.01}
                    unit={t("cameraMove.unit.s")}
                    valueAlign="start"
                    formatValue={(v) => String(Number(v.toFixed(3)))}
                    onCommit={(v) => timing("duration", v)}
                  />
                </div>
                <div>
                  <label>
                    {t("cameraMove.amplitude")}
                    <output>{amplitude.toFixed(1)}×</output>
                  </label>
                  <div className="cw-stage-move-amplitude">
                    <input
                      aria-label={t("cameraMove.amplitude")}
                      type="range"
                      min={0.1}
                      max={3}
                      step={0.1}
                      value={amplitude}
                      onChange={(event) =>
                        update(
                          cameraMoveWithAmplitude(
                            draft,
                            Number(event.target.value),
                          ),
                        )
                      }
                    />
                  </div>
                  <small>{t("cameraMove.amplitudeHint")}</small>
                </div>
              </div>
              <div
                className="cw-stage-move-previews"
                data-preview-time={pictures.at}
                aria-busy={previewPending}
              >
                <figure>
                  <figcaption>
                    <button
                      disabled={!!issue}
                      onClick={() => {
                        if (!playing && at >= draft.start + draft.duration)
                          setAt(draft.start);
                        setPlaying(!playing);
                      }}
                    >
                      {playing ? "Ⅱ" : "▷"}　{t("cameraMove.directorView")}
                    </button>
                  </figcaption>
                  {pictures.scene && (
                    <img
                      data-move-view="scene"
                      src={pictures.scene}
                      draggable={false}
                      alt={t("cameraMove.scene")}
                    />
                  )}
                </figure>
                <figure>
                  <figcaption>
                    {t("cameraMove.cameraView")}　
                    <span>{camera.aspectRatio ?? stage.aspectRatio}</span>
                  </figcaption>
                  {pictures.camera && (
                    <img
                      data-move-view="camera"
                      src={pictures.camera}
                      draggable={false}
                      alt={t("cameraMove.camera")}
                    />
                  )}
                  <div className="cw-stage-move-frame" aria-hidden="true" />
                </figure>
              </div>
              <div className="cw-stage-move-preview-transport">
                <button
                  aria-label={t(
                    playing ? "cameraMove.pause" : "cameraMove.play",
                  )}
                  disabled={!!issue}
                  onClick={() => {
                    if (at >= draft.start + draft.duration) setAt(draft.start);
                    setPlaying(!playing);
                  }}
                >
                  {playing ? "Ⅱ" : "▷"}
                </button>
                <input
                  aria-label={t("cameraMove.time")}
                  type="range"
                  min={draft.start}
                  max={draft.start + draft.duration}
                  step={1 / stage.fps}
                  value={at}
                  onChange={(event) => {
                    setPlaying(false);
                    setAt(Number(event.target.value));
                  }}
                />
                <output>{at.toFixed(2)}</output>
              </div>
              <div className="cw-stage-move-draft-track">
                <StageCameraMoveTrack
                  camera={{ ...camera, moveClips: [draft] }}
                  shots={stage.shots}
                  duration={stage.duration}
                  fps={stage.fps}
                  editable={!saving}
                  onEdit={() => {}}
                  onCommit={async (next) => update(next)}
                  onPreview={(next) => {
                    if (next) update(next);
                  }}
                  onError={setError}
                />
              </div>
            </>
          )}
        </section>
        {step < 2 && (
          <aside
            className="cw-stage-move-monitor"
            data-collapsed={collapsed}
            aria-busy={previewPending}
          >
            <header>
              <span>
                ⠿　
                {t(
                  placed
                    ? "cameraMove.monitor"
                    : "cameraMove.previewPlaceholder",
                )}
              </span>
              <button
                aria-label={t("cameraMove.togglePreview")}
                aria-expanded={!collapsed}
                onClick={() => setCollapsed((v) => !v)}
              >
                {collapsed ? "⌄" : "⌃"}
              </button>
            </header>
            {!collapsed &&
              (placed && pictures.camera ? (
                <img
                  data-move-view="camera"
                  src={pictures.camera}
                  draggable={false}
                  alt={t("cameraMove.camera")}
                />
              ) : (
                <p>{t("cameraMove.previewPlaceholder")}</p>
              ))}
          </aside>
        )}
        <div className="cw-stage-move-feedback">
          {seams.length > 0 && (
            <section aria-label={t("cameraMove.seams")}>
              <p>{t("cameraMove.alignDisclosure")}</p>
              {seams.map((seam) => (
                <div key={`${seam.clipId}:${seam.channel}`}>
                  <p>
                    {t("cameraMove.seamDetail", {
                      clip:
                        camera.moveClips?.find((c) => c.id === seam.clipId)
                          ?.name || seam.clipId,
                      time: seam.time.toFixed(9),
                      channel: t(`cameraMove.channel.${seam.channel}` as never),
                      actual: JSON.stringify(seam.actual),
                      expected: JSON.stringify(seam.expected),
                    })}
                  </p>
                  {seam.alignedClip && (
                    <button
                      disabled={replacementApproved}
                      onClick={() => {
                        const aligned = seam.alignedClip;
                        if (!aligned) return;
                        if (seam.clipId === draft.id) {
                          setAlignmentOnly(true);
                          setDraft(aligned);
                        } else
                          setAlignedNeighbors((neighbors) => [
                            ...neighbors.filter((c) => c.id !== seam.clipId),
                            aligned,
                          ]);
                      }}
                    >
                      {t("cameraMove.align", {
                        clip:
                          camera.moveClips?.find((c) => c.id === seam.clipId)
                            ?.name || seam.clipId,
                      })}
                    </button>
                  )}
                </div>
              ))}
              <p>{t("cameraMove.transitionGuidance")}</p>
            </section>
          )}
          {alignedNeighbors.length > 0 && (
            <p role="status">
              {t("cameraMove.alignedNeighbors", {
                clips: alignedNeighbors.map((c) => c.name || c.id).join(", "),
              })}
            </p>
          )}
          {issue === "cameraMove.animation" && alignedNeighbors.length > 0 && (
            <p>{t("cameraMove.reviewClearsAlignment")}</p>
          )}
          {issue === "cameraMove.animation" && onReview && !validReview && (
            <button
              disabled={reviewing || saving}
              onClick={async () => {
                const key = JSON.stringify({
                  draft,
                  stage,
                  alignmentOnly,
                  alignedNeighbors: [],
                });
                setAlignedNeighbors([]);
                currentReviewKey.current = key;
                setReviewing(true);
                setError("");
                setApproved(false);
                try {
                  const result = await onReview(draft, compositionChanged);
                  if (currentReviewKey.current === key) {
                    setReview({ key, result });
                    setStaleReview(false);
                  }
                } catch (error) {
                  setError(
                    error instanceof Error ? error.message : String(error),
                  );
                } finally {
                  setReviewing(false);
                }
              }}
            >
              {t(reviewing ? "cameraMove.reviewing" : "cameraMove.review")}
            </button>
          )}
          {(staleReview || (review && !validReview)) && (
            <p role="status">{t("cameraMove.reviewStale")}</p>
          )}
          {validReview && validReview.impact.channels.length > 0 && (
            <section data-replacement-review>
              <p>
                {t("cameraMove.impact", {
                  camera: validReview.impact.cameraName,
                  version: validReview.version,
                  channels: validReview.impact.channels
                    .map((channel) =>
                      t(`cameraMove.channel.${channel}` as never),
                    )
                    .join(", "),
                  start: validReview.impact.affectedRange.start,
                  end: validReview.impact.affectedRange.end,
                })}
              </p>
              <p>{t("cameraMove.expansion")}</p>
              <p>{t("cameraMove.reviewDraftHint")}</p>
              <ul>
                {validReview.impact.reasons.map((reason) => (
                  <li key={reason}>
                    {t(`cameraMove.reason.${reason}` as never)}
                  </li>
                ))}
              </ul>
              <button
                onClick={() => {
                  setStep(2);
                  setApproved(false);
                }}
              >
                {t("cameraMove.adjustRange")}
              </button>
              <label>
                <input
                  type="checkbox"
                  checked={replacementApproved}
                  disabled={!validReview.replacement.canApply}
                  onChange={(event) => setApproved(event.target.checked)}
                />
                {t("cameraMove.approveReplacement")}
              </label>
              {!validReview.replacement.canApply && (
                <p role="alert">{t("cameraMove.replacementUnavailable")}</p>
              )}
            </section>
          )}
          {feedbackIssue && <p role="alert">{t(feedbackIssue as never)}</p>}
          {previewError && <p role="alert">{previewError}</p>}
          {error && <p role="alert">{error}</p>}
          {placed && maximumDuration + 1e-8 < draft.duration && (
            <p role="alert">
              {t("cameraMove.maximumDuration", {
                duration: maximumDuration.toFixed(2),
              })}
            </p>
          )}
          {step === 2 && (onDelete || onConvert) && (
            <div>
              {onConvert && (
                <button
                  disabled={saving}
                  onClick={() => void perform(onConvert)}
                >
                  {t("cameraMove.convert")}
                </button>
              )}
              {onDelete && (
                <button
                  disabled={saving}
                  onClick={() => void perform(onDelete)}
                >
                  {t("cameraMove.delete")}
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
