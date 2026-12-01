import { useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  cameraMoveIssue,
  sampleCameraMove,
  type CameraMoveClip,
} from "./stageCameraMoves.ts";
import { sampleStage, type LocalStageDocument } from "./stageDocument.ts";

export function StageCameraMoveEditor({
  stage,
  cameraId,
  clip,
  onApply,
  onClose,
  capture,
  onDelete,
}: {
  stage: LocalStageDocument;
  cameraId: string;
  clip: CameraMoveClip;
  onApply: (clip: CameraMoveClip) => Promise<void>;
  onClose: () => void;
  onDelete?: () => Promise<void>;
  capture: (
    stage: LocalStageDocument,
    cameraId: string,
    time: number,
  ) => string;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(() => structuredClone(clip));
  const [at, setAt] = useState(clip.start);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [picture, setPicture] = useState("");
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    root.current?.focus();
    return () => {
      if (previous instanceof HTMLElement && document.contains(previous))
        previous.focus();
    };
  }, []);
  const candidate = useMemo(
    () => ({
      ...stage,
      cameras: stage.cameras.map((camera) =>
        camera.id !== cameraId
          ? camera
          : {
              ...camera,
              moveClips: [
                ...(camera.moveClips ?? []).filter(
                  (value) => value.id !== draft.id,
                ),
                draft,
              ],
            },
      ),
    }),
    [stage, cameraId, draft],
  );
  const camera = candidate.cameras.find((c) => c.id === cameraId)!;
  const issue = cameraMoveIssue(camera, stage.duration, stage.fps);
  useEffect(() => {
    if (issue) return;
    try {
      setPicture(capture(candidate, cameraId, at));
      setError("");
    } catch {
      setError(t("editors.stage.ui.rendererNotReady"));
    }
  }, [candidate, cameraId, at, capture, issue, t]);
  const end = sampleCameraMove(draft, 1);
  const sample = !issue
    ? sampleStage(
        { ...candidate, activeCameraId: cameraId, cameraSource: "camera" },
        at,
      )
    : null;
  const points = [
    draft.startingPose.position,
    end.position,
    draft.startingPose.target,
    ...(sample?.objects.map((o) => o.position) ?? []),
  ];
  const bound =
    Math.max(1, ...points.flatMap((p) => [Math.abs(p.x), Math.abs(p.z)])) * 1.2;
  const point = (p: { x: number; z: number }) =>
    `${100 + (p.x / bound) * 90},${100 + (p.z / bound) * 90}`;
  const numeric = (key: "start" | "duration", label: string) => (
    <label>
      {label}
      <input
        type="number"
        step={1 / stage.fps}
        value={draft[key]}
        onChange={(event) => {
          const value = Number(event.target.value);
          setDraft((d) => ({ ...d, [key]: Math.round(value * 1e9) / 1e9 }));
          if (key === "start") setAt(value);
        }}
      />
    </label>
  );
  return (
    <div
      className="cw-stage-move-backdrop"
      onPointerDown={(event) => event.stopPropagation()}
    >
      <div
        className="cw-stage-move-editor"
        ref={root}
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
        }}
      >
        <h3>
          {t("cameraMove.title")} · {camera.name}
        </h3>
        <>
          <label>
            {t("cameraMove.name")}
            <input
              value={draft.name}
              onChange={(e) =>
                setDraft((d) => ({ ...d, name: e.target.value }))
              }
            />
          </label>
          <label>
            {t("cameraMove.path")}
            <select
              value={draft.presetId}
              onChange={(e) =>
                setDraft((d) => ({
                  ...d,
                  presetId: e.target.value as CameraMoveClip["presetId"],
                }))
              }
            >
              <option value="push-in">{t("cameraMove.push-in")}</option>
              <option value="pull-out">{t("cameraMove.pull-out")}</option>
            </select>
          </label>
          <label>
            {t("cameraMove.distance")}
            <input
              type="number"
              min="0.001"
              max="10000"
              step="0.1"
              value={draft.parameters.distance}
              onChange={(e) =>
                setDraft((d) => ({
                  ...d,
                  parameters: { distance: Number(e.target.value) },
                }))
              }
            />
          </label>
        </>
        <>
          {numeric("start", t("cameraMove.start"))}
          {numeric("duration", t("cameraMove.duration"))}
          <label>
            {t("cameraMove.easing")}
            <select
              value={draft.easing.kind}
              onChange={(e) =>
                setDraft((d) => ({
                  ...d,
                  easing:
                    e.target.value === "linear"
                      ? { kind: "linear" }
                      : { kind: "bezier", controlPoints: [0.42, 0, 0.58, 1] },
                }))
              }
            >
              <option value="linear">{t("cameraMove.linear")}</option>
              <option value="bezier">{t("cameraMove.ease")}</option>
            </select>
          </label>
          <div className="cw-stage-move-previews">
            <figure>
              <figcaption>{t("cameraMove.scene")}</figcaption>
              <svg viewBox="0 0 200 200" aria-label={t("cameraMove.scene")}>
                <line
                  x1={100 + (draft.startingPose.position.x / bound) * 90}
                  y1={100 + (draft.startingPose.position.z / bound) * 90}
                  x2={100 + (end.position.x / bound) * 90}
                  y2={100 + (end.position.z / bound) * 90}
                  stroke="#bda0ff"
                  strokeWidth="3"
                />
                {points.map((p, index) => (
                  <circle
                    key={index}
                    cx={point(p).split(",")[0]}
                    cy={point(p).split(",")[1]}
                    r="4"
                    fill={index < 2 ? "#bda0ff" : "#e5c583"}
                  />
                ))}
                {sample && (
                  <circle
                    cx={100 + (sample.camera.position.x / bound) * 90}
                    cy={100 + (sample.camera.position.z / bound) * 90}
                    r="6"
                    fill="white"
                  />
                )}
              </svg>
            </figure>
            <figure>
              <figcaption>{t("cameraMove.camera")}</figcaption>
              {picture && (
                <img
                  src={picture}
                  draggable={false}
                  alt={t("cameraMove.preview")}
                />
              )}
            </figure>
          </div>
          <label>
            {t("cameraMove.time")}
            <input
              aria-label={t("cameraMove.time")}
              type="range"
              min={draft.start}
              max={draft.start + draft.duration}
              step={1 / stage.fps}
              value={at}
              onChange={(e) => setAt(Number(e.target.value))}
            />
            <output>{at.toFixed(2)}</output>
          </label>
        </>
        {(issue || error) && (
          <p role="alert">{issue ? t(issue as never) : error}</p>
        )}
        <footer>
          {onDelete && (
            <button
              disabled={saving}
              onClick={async () => {
                setSaving(true);
                try {
                  await onDelete();
                } catch (reason) {
                  setError(String(reason));
                } finally {
                  setSaving(false);
                }
              }}
            >
              {t("cameraMove.delete")}
            </button>
          )}
          <button disabled={saving} onClick={onClose}>
            {t("cameraMove.cancel")}
          </button>
          <button
            disabled={!!issue || saving}
            onClick={async () => {
              setSaving(true);
              try {
                await onApply(draft);
              } catch (reason) {
                setError(
                  reason instanceof Error ? reason.message : String(reason),
                );
              } finally {
                setSaving(false);
              }
            }}
          >
            {t("cameraMove.apply")}
          </button>
        </footer>
      </div>
    </div>
  );
}
