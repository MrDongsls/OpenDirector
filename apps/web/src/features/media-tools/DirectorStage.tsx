import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { clone as cloneSkinnedObject } from "three/addons/utils/SkeletonUtils.js";
import type { Asset, AssetRef } from "../../contracts/generated.ts";
import { assetReference, resolveMediaSource } from "../../backend/creationClient.ts";
import { useAssetMedia } from "../library/useAssetMedia.tsx";
import { StageDragNumber } from "./StageDragNumber.tsx";
import { InspectorSection, InspectorPropertyList, InspectorPropertyRow, InspectorColorProperty, InspectorToggleProperty, InspectorCompoundProperty } from "../canvas/inspector/InspectorPrimitives.tsx";
import { STAGE_ENVIRONMENT_PRESETS, STAGE_GROUND_NAME, STAGE_LIGHT_NAMES, projectStageEnvironment } from "./stageEnvironment.ts";
import { applyStageEnvironment, disposeObject, applyTransform, vector, type LoadedStageAsset } from "./stageThreeScene.ts";
import { applyStageBackground, cloneImportedAsset } from "./stageVideo.ts";
import { stageErrorMessage } from "./stageErrorMessage.ts";
import { groundedPositionY, STAGE_GROUND_LEVEL } from "./stageGrounding.ts";
import { defaultStageObjectColor, stageObjectDefaults } from "./stageObjectDefaults.ts";
import { STAGE_ASSET_MAX_BYTES, probeStageAsset, type StageAssetRole } from "./stageDocument.ts";
import { useEditorCommit, type EditorApplyResult } from "./useEditorCommit";
import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { CanvasNode } from "../providers/model";
import { ControlSlider } from "../canvas/ControlSlider";
import {
  createLocalStage,
  parseLocalStageValue,
  sampleStage,
  editStageObjectAt,
  editStageCameraAt,
  stageOutputSize,
  defaultStageCamera,
  STAGE_RATIOS,
} from "./stageDocument";
import type {
  LocalStageDocument,
  StageCamera,
  StageSample,
  StageSampleObject,
  StageObject,
  StageTransform,
  Vector3Value,
} from "./stageDocument";
import {
  commitStageHistory,
  createStageHistory,
  navigateStageHistory,
  type StageHistory,
} from "./stageHistory";
import { useId } from "react";
import { CanvasIcon } from "../canvas/CanvasIcon";
import { cycleTabFocus } from "../canvas/cycleTabFocus";
import { StagePanelHeading, StagePanelSearch } from "./DirectorStageChrome";
import "./director-stage.css";
import { sampleJointPose } from "./stageMotion";
import { encodeMp4 } from "../timeline/mp4Export";
import { downloadFile, downloadFilename } from "../library/assets";
import { withMediaDuration } from "./editorMedia";
import { mediaBlobDataUrl } from "./localMediaRuntime";
import type { LinkedMediaResult } from "../canvas/linkedResults";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import type { MessageKey } from "../../i18n/types.ts";

export interface DirectorStageProps {
  backgroundAssets: readonly Asset[];
  resolveAssetUrl: (asset: AssetRef) => Promise<string>;
  onImportBackground: (file: File) => Promise<AssetRef>;
  node: CanvasNode;
  onApply: (
    stage: LocalStageDocument,
    screenshot?: string,
  ) => EditorApplyResult;
  onClose: () => void;
  onRender: (result: LinkedMediaResult) => boolean | Promise<boolean>;
  onPrepareRender?: (
    stage: LocalStageDocument,
  ) => Promise<(result: LinkedMediaResult) => Promise<boolean>>;
}
interface StageRuntime {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  root: THREE.Group;
  grid: THREE.GridHelper;
  assetCache: Map<string, Promise<LoadedStageAsset>>;
}
const axes = ["x", "y", "z"] as const;
const titles: Record<StageObject["kind"], MessageKey> = {
  gltf: "editors.stage.ui.objectGltf",
  person: "editors.stage.ui.objectPerson",
  box: "editors.stage.ui.objectBox",
  sphere: "editors.stage.ui.objectSphere",
};
const THUMBNAIL_RENDER_SIZE = { width: 256, height: 192 } as const;
const THUMBNAIL_CROP_SIZE = { width: 192, height: 112 } as const;
const THUMBNAIL_ZERO_TRANSFORM: StageTransform = {
  position: { x: 0, y: 0, z: 0 },
  rotation: { x: 0, y: 0, z: 0 },
  scale: { x: 1, y: 1, z: 1 },
};

function cropStageThumbnail(renderer: THREE.WebGLRenderer): string {
  const source = renderer.domElement;
  const canvas = document.createElement("canvas");
  canvas.width = THUMBNAIL_CROP_SIZE.width;
  canvas.height = THUMBNAIL_CROP_SIZE.height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Stage thumbnail canvas is unavailable");
  const cropX = Math.max(
    0,
    Math.floor((source.width - THUMBNAIL_CROP_SIZE.width) / 2),
  );
  const cropY = Math.max(
    0,
    Math.floor((source.height - THUMBNAIL_CROP_SIZE.height) / 2),
  );
  context.drawImage(
    source,
    cropX,
    cropY,
    THUMBNAIL_CROP_SIZE.width,
    THUMBNAIL_CROP_SIZE.height,
    0,
    0,
    THUMBNAIL_CROP_SIZE.width,
    THUMBNAIL_CROP_SIZE.height,
  );
  return canvas.toDataURL("image/png");
}

function renderStageObjectModelThumbnail(
  model: THREE.Group,
  modelSharesAssetResources: boolean,
  frontPortrait = false,
): string | null {
  let renderer: THREE.WebGLRenderer | null = null;
  let ground: THREE.Mesh | null = null;
  try {
    renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      preserveDrawingBuffer: true,
    });
    renderer.setPixelRatio(1);
    const frameSize = frontPortrait ? THUMBNAIL_CROP_SIZE : THUMBNAIL_RENDER_SIZE;
    renderer.setSize(frameSize.width, frameSize.height, false);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.outputColorSpace = THREE.SRGBColorSpace;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#171717");
    scene.add(new THREE.HemisphereLight("#d9e5ff", "#222222", 1.6));
    const keyLight = new THREE.DirectionalLight("#ffffff", 3.2);
    keyLight.position.set(3, 5, 4);
    keyLight.castShadow = true;
    scene.add(keyLight);
    const fillLight = new THREE.DirectionalLight("#7190c8", 1.1);
    fillLight.position.set(-3, 2, -2);
    scene.add(fillLight);

    ground = new THREE.Mesh(
      new THREE.PlaneGeometry(8, 8),
      new THREE.MeshStandardMaterial({ color: "#242424", roughness: 0.92 }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    ground.name = STAGE_GROUND_NAME;
    scene.add(ground);

    scene.add(model);
    scene.updateMatrixWorld(true);

    const bounds = new THREE.Box3().setFromObject(model);
    if (frontPortrait) {
      // Keep the person centered over the origin with its lowest point on y=0.
      model.position.y -= bounds.min.y;
      bounds.translate(new THREE.Vector3(0, -bounds.min.y, 0));
    }
    const center = bounds.getCenter(new THREE.Vector3());
    const size = bounds.getSize(new THREE.Vector3());
    const extent = Math.max(size.x, size.y, size.z, 0.5);
    const camera = new THREE.PerspectiveCamera(
      32,
      frameSize.width / frameSize.height,
      0.01,
      100,
    );
    const verticalHalfAngle = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    if (frontPortrait) {
      // Fit the full bounds on the final image, with room around head and feet.
      const fit = Math.max(size.y, size.x / camera.aspect);
      const distance = size.z / 2 + (fit * 1.2) / (2 * verticalHalfAngle);
      camera.position.set(center.x, center.y, center.z + distance);
    } else {
      const distance = extent / (2 * verticalHalfAngle);
      camera.position.set(
        center.x + distance * 0.85,
        center.y + extent * 0.25,
        center.z + distance * 1.15,
      );
    }
    camera.lookAt(center);
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);
    return frontPortrait
      ? renderer.domElement.toDataURL("image/png")
      : cropStageThumbnail(renderer);
  } catch {
    return null;
  } finally {
    if (ground) {
      ground.geometry.dispose();
      if (ground.material instanceof THREE.Material) ground.material.dispose();
    }
    if (!modelSharesAssetResources) disposeObject(model);
    renderer?.forceContextLoss();
    renderer?.dispose();
  }
}

function renderStageObjectThumbnailNow(
  value: StageObject,
  loaded?: LoadedStageAsset,
): string | null {
  const normalized: StageObject = {
    ...value,
    ...THUMBNAIL_ZERO_TRANSFORM,
  };
  if (loaded) {
    normalized.source = value.source;
    return renderStageObjectModelThumbnail(
      cloneImportedAsset(normalized, loaded),
      true,
    );
  }
  return renderStageObjectModelThumbnail(
    buildObject(normalized),
    false,
    value.kind === "person",
  );
}

async function loadStageAsset(source: string): Promise<LoadedStageAsset> {
  const resolved = await resolveMediaSource(source);
  if (!resolved) throw new Error("Stage asset source is missing.");
  const loaded = await new GLTFLoader().loadAsync(resolved);
  return { scene: loaded.scene, animations: loaded.animations };
}
const stageNumberStep = 0.01;
const stagePositionMin = -20;
const stagePositionMax = 20;
const formatStageNumber = (value: number) => {
  const rounded = Number(value.toFixed(2));
  return Object.is(rounded, -0) ? "0" : String(rounded);
};

type StageEdit = (operation: (current: LocalStageDocument) => LocalStageDocument) => void;
type StageEnvironmentSelectValue = (typeof STAGE_ENVIRONMENT_PRESETS)[number]["preset"] | "custom";

function currentEnvironmentPreset(stage: LocalStageDocument): StageEnvironmentSelectValue {
  const preset = STAGE_ENVIRONMENT_PRESETS.find((candidate) =>
    stage.background === candidate.background &&
    stage.environment.groundColor === candidate.groundColor &&
    stage.environment.groundVisible === candidate.groundVisible &&
    stage.environment.exposure === candidate.exposure &&
    stage.lights.every((light) => {
      const expected = candidate.lights[light.id];
      return light.color === expected.color &&
        light.intensity === expected.intensity &&
        light.castShadow === expected.castShadow &&
        light.position.x === expected.position.x &&
        light.position.y === expected.position.y &&
        light.position.z === expected.position.z;
    }),
  );
  return preset?.preset ?? "custom";
}

function StageEnvironmentControls({
  stage,
  backgroundAssets,
  includeBackgroundAsset = false,
  onApplyPreset,
  onEdit,
  onPreview,
  onValueDragStart,
  onValueDragCancel,
}: {
  stage: LocalStageDocument;
  backgroundAssets: readonly Asset[];
  includeBackgroundAsset?: boolean;
  onApplyPreset: (preset: (typeof STAGE_ENVIRONMENT_PRESETS)[number]["preset"]) => void;
  onEdit: StageEdit;
  onPreview?: StageEdit;
  onValueDragStart?: () => void;
  onValueDragCancel?: () => void;
}) {
  const { t } = useI18n();
  const activePreset = currentEnvironmentPreset(stage);
  const editEnvironment = (patch: Partial<LocalStageDocument["environment"]>) =>
    onEdit((current) => ({
      ...current,
      environment: { ...current.environment, ...patch },
    }));
  const previewEnvironment = (patch: Partial<LocalStageDocument["environment"]>) =>
    (onPreview ?? onEdit)((current) => ({
      ...current,
      environment: { ...current.environment, ...patch },
    }));
  return (
    <>
      <InspectorPropertyList>
      <InspectorPropertyRow label={t("editors.stage.ui.environmentPreset")}>
        <select aria-label={t("editors.stage.ui.environmentPreset")} value={activePreset}
          onChange={(event) => {
            const preset = STAGE_ENVIRONMENT_PRESETS.find((candidate) => candidate.preset === event.target.value);
            if (preset) onApplyPreset(preset.preset);
          }}>
          <option value="custom" disabled>{t("editors.stage.ui.environmentPreset.custom")}</option>
          {STAGE_ENVIRONMENT_PRESETS.map((preset) => (
            <option key={preset.preset} value={preset.preset}>
              {t(`editors.stage.ui.environmentPreset.${preset.preset}` as never)}
            </option>
          ))}
        </select>
      </InspectorPropertyRow>
      <InspectorColorProperty label={t("editors.stage.ui.background")}
        value={stage.background}
        onChange={(background) => onEdit((current) => ({ ...current, background }))} />
      {includeBackgroundAsset && (
        <InspectorPropertyRow label={t("editors.stage.ui.backgroundAsset")}>
          <select aria-label={t("editors.stage.ui.backgroundAsset")}
            value={stage.environment.backgroundAsset?.assetId ?? ""}
            onChange={(event) => {
              const selected = backgroundAssets.find((asset) => asset.id === event.target.value);
              editEnvironment({ backgroundAsset: selected ? assetReference(selected) : null });
            }}>
            <option value="">{t("editors.stage.ui.backgroundAssetFallback")}</option>
            {backgroundAssets.map((asset) => <option key={asset.id} value={asset.id}>{asset.name}</option>)}
          </select>
        </InspectorPropertyRow>
      )}
      <InspectorColorProperty label={t("editors.stage.ui.groundColor")}
        value={stage.environment.groundColor}
        onChange={(groundColor) => editEnvironment({ groundColor })} />
      <InspectorToggleProperty label={t("editors.stage.ui.groundVisible")}
        checked={stage.environment.groundVisible}
        onChange={(groundVisible) => editEnvironment({ groundVisible })} />
      <StageDragNumber
        label={t("editors.stage.ui.exposure")}
        ariaLabel={t("editors.stage.ui.exposure")}
        value={stage.environment.exposure}
        min={0}
        max={4}
        step={stageNumberStep}
        formatValue={formatStageNumber}
        onDragStart={onValueDragStart}
        onDragCancel={onValueDragCancel}
        onPreview={(exposure) => previewEnvironment({ exposure })}
        onCommit={(exposure) => editEnvironment({ exposure })}
      />
      </InspectorPropertyList>
      {stage.lights.map((light) => {
        const roleLabel = t(`editors.stage.ui.light.${light.id}` as never);
        const updateLight = (patch: Partial<typeof light>, preview = false) =>
          (preview ? onPreview ?? onEdit : onEdit)((current) => ({
            ...current,
            lights: current.lights.map((candidate) =>
              candidate.id === light.id ? { ...candidate, ...patch } : candidate,
            ),
          }));
        const updateLightPosition = (
          axis: keyof Vector3Value,
          value: number,
          preview = false,
        ) => updateLight({ position: { ...light.position, [axis]: value } }, preview);
        return (
          <InspectorSection key={light.id} title={roleLabel} defaultExpanded={false}>
            <InspectorPropertyList>
            <InspectorColorProperty label={t("editors.stage.ui.lightColor", { role: roleLabel })}
              value={light.color} onChange={(color) => updateLight({ color })} />
            <StageDragNumber
              label={t("editors.stage.ui.lightIntensity", { role: roleLabel })}
              ariaLabel={t("editors.stage.ui.lightIntensity", { role: roleLabel })}
              value={light.intensity}
              min={0}
              max={10}
              step={0.1}
              formatValue={formatStageNumber}
              onDragStart={onValueDragStart}
              onDragCancel={onValueDragCancel}
              onPreview={(intensity) => updateLight({ intensity }, true)}
              onCommit={(intensity) => updateLight({ intensity })}
            />
            <InspectorCompoundProperty label={t("editors.stage.ui.lightPosition", { role: roleLabel })}>
            <div className="cw-stage-vector">
              {(["x", "y", "z"] as const).map((axis) => (
                <StageDragNumber
                  key={axis}
                  label={axis.toUpperCase()}
                  ariaLabel={t("editors.stage.ui.lightPositionAxis", {
                    role: roleLabel,
                    axis: axis.toUpperCase(),
                  })}
                  value={light.position[axis]}
                  min={stagePositionMin}
                  max={stagePositionMax}
                  step={stageNumberStep}
                  formatValue={formatStageNumber}
                  unit={t("editors.stage.ui.unit.metres")}
                  valueAlign="start"
                  onDragStart={onValueDragStart}
                  onDragCancel={onValueDragCancel}
                  onPreview={(value) => updateLightPosition(axis, value, true)}
                  onCommit={(value) => updateLightPosition(axis, value)}
                />
              ))}
            </div>
            </InspectorCompoundProperty>
            <InspectorToggleProperty label={t("editors.stage.ui.lightCastShadow", { role: roleLabel })}
              checked={light.castShadow} disabled={light.id === "hemisphere"}
              onChange={(castShadow) => updateLight({ castShadow })} />
            </InspectorPropertyList>
          </InspectorSection>
        );
      })}
      <InspectorPropertyList>
        <InspectorToggleProperty label={t("editors.stage.ui.grid")}
          checked={stage.grid}
          onChange={(grid) => onEdit((current) => ({ ...current, grid }))} />
      </InspectorPropertyList>
    </>
  );
}

function buildObject(value: StageObject): THREE.Group {
  const group = new THREE.Group();
  group.userData.objectId = value.id;
  const material = new THREE.MeshStandardMaterial({
    color: value.color,
    roughness: 0.58,
    metalness: 0.08,
  });
  const add = (
    geometry: THREE.BufferGeometry,
    x: number,
    y: number,
    z: number,
  ) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  };
  if (value.kind === "box") add(new THREE.BoxGeometry(1, 1, 1), 0, 0.5, 0);
  else if (value.kind === "sphere")
    add(new THREE.SphereGeometry(0.6, 32, 24), 0, 0.6, 0);
  else {
    const bone = (
      parent: THREE.Object3D,
      name: string,
      x: number,
      y: number,
      z = 0,
    ) => {
      const joint = new THREE.Bone();
      joint.name = name;
      joint.position.set(x, y, z);
      parent.add(joint);
      return joint;
    };
    const mesh = (
      parent: THREE.Object3D,
      geometry: THREE.BufferGeometry,
      y: number,
    ) => {
      const part = new THREE.Mesh(geometry, material);
      part.position.y = y;
      part.castShadow = true;
      part.receiveShadow = true;
      parent.add(part);
    };
    const hips = bone(group, "hips", 0, 0.9);
    mesh(hips, new THREE.CylinderGeometry(0.23, 0.19, 0.55, 16), 0.28);
    mesh(hips, new THREE.SphereGeometry(0.22, 24, 16), 0.8);
    for (const [side, sign] of [
      ["left", -1],
      ["right", 1],
    ] as const) {
      const hip = bone(hips, `${side}Hip`, sign * 0.13, 0);
      mesh(hip, new THREE.CapsuleGeometry(0.085, 0.25, 6, 12), -0.21);
      const knee = bone(hip, `${side}Knee`, 0, -0.42);
      mesh(knee, new THREE.CapsuleGeometry(0.075, 0.28, 6, 12), -0.22);
      const shoulder = bone(hips, `${side}Shoulder`, sign * 0.3, 0.5);
      mesh(shoulder, new THREE.CapsuleGeometry(0.065, 0.2, 6, 12), -0.16);
      const elbow = bone(shoulder, `${side}Elbow`, 0, -0.32);
      mesh(elbow, new THREE.CapsuleGeometry(0.055, 0.2, 6, 12), -0.15);
    }
  }
  applyTransform(group, value);
  return group;
}
function poseJoints(group: THREE.Object3D, value: StageSampleObject) {
  if (value.kind !== "person") return;
  const pose = sampleJointPose(value.motion, value.motionTime);
  const hips = group.getObjectByName("hips");
  if (hips) hips.position.y = 0.9 + pose.hipsY;
  for (const side of ["left", "right"] as const) {
    const hip = group.getObjectByName(`${side}Hip`),
      knee = group.getObjectByName(`${side}Knee`);
    const shoulder = group.getObjectByName(`${side}Shoulder`),
      elbow = group.getObjectByName(`${side}Elbow`);
    if (hip) hip.rotation.x = pose[`${side}Hip`];
    if (knee) knee.rotation.x = pose[`${side}Knee`];
    if (shoulder)
      shoulder.rotation.set(
        pose[`${side}ShoulderX`],
        0,
        side === "right" ? pose.rightShoulderZ : 0,
      );
    if (elbow) elbow.rotation.x = pose[`${side}Elbow`];
  }
}
function setCamera(runtime: StageRuntime, value: StageCamera) {
  runtime.camera.position.set(
    value.position.x,
    value.position.y,
    value.position.z,
  );
  runtime.camera.fov = value.fov;
  runtime.camera.updateProjectionMatrix();
  runtime.controls.target.set(value.target.x, value.target.y, value.target.z);
  runtime.controls.update();
}
function displayPose(runtime: StageRuntime, pose: StageSample) {
  setCamera(runtime, pose.camera);
  for (const child of runtime.root.children) {
    const data = pose.objects.find(
      (item) => item.id === child.userData.objectId,
    );
    if (data) {
      applyTransform(child, data);
      poseJoints(child, data);
    }
  }
}
const focalLength = (fov: number) =>
  35 / (16 / 9) / (2 * Math.tan(THREE.MathUtils.degToRad(fov) / 2));
const fovFromFocal = (focal: number) =>
  THREE.MathUtils.radToDeg(2 * Math.atan(35 / (16 / 9) / (2 * focal)));

function StageThumbnail({ source, color }: { source?: string; color: string }) {
  const { src: url } = useAssetMedia(source);
  return url ? <img alt="" src={url} width="48" height="28" /> : <span style={{background: color}} />;
}
function VectorFields({
  label,
  value,
  onChange,
  rotation = false,
  min,
}: {
  label: string;
  value: Vector3Value;
  onChange: (value: Vector3Value) => void;
  rotation?: boolean;
  min?: number;
}) {
  const { t } = useI18n();
  return (
    <fieldset className="cw-stage-vector">
      <legend>
        {label}
        {rotation ? t("editors.stage.ui.degreesSuffix") : ""}
      </legend>
      {axes.map((axis) => (
        <label key={axis}>
          {axis.toUpperCase()}
          <input
            aria-label={`${label} ${axis.toUpperCase()}`}
            type="number"
            step={rotation ? 5 : 0.1}
            min={min}
            value={Number(
              (rotation
                ? THREE.MathUtils.radToDeg(value[axis])
                : value[axis]
              ).toFixed(3),
            )}
            onChange={(event) => {
              const raw = Number(event.target.value);
              if (Number.isFinite(raw) && (min === undefined || raw >= min))
                onChange({
                  ...value,
                  [axis]: rotation ? THREE.MathUtils.degToRad(raw) : raw,
                });
            }}
          />
        </label>
      ))}
    </fieldset>
  );
}

export function DirectorStage({
  backgroundAssets, resolveAssetUrl, onImportBackground,
  node,
  onApply,
  onClose,
  onRender,
  onPrepareRender,
}: DirectorStageProps) {
  const { t } = useI18n();
  const [historyState, setHistoryState] = useState(() =>
    createStageHistory(
      node.data.localStage
        ? parseLocalStageValue(node.data.localStage, t)
        : createLocalStage(t),
    ),
  );
  const ownedAssetUrls = useRef(new Set<string>());
  const [assetRole, setAssetRole] = useState<StageAssetRole>("character");
  const [assetNotice, setAssetNotice] = useState("");
  const [assetImporting, setAssetImporting] = useState(false);
  const [modelsReady, setModelsReady] = useState(false);
  const [backgroundReady, setBackgroundReady] = useState(false);
  const [backgroundImporting, setBackgroundImporting] = useState(false);
  const [backgroundNotice, setBackgroundNotice] = useState("");
  const commit = useEditorCommit(onClose);
  const stage = historyState.present;
  const history = useRef(historyState);
  const [selected, setSelected] = useState<string | null>(
      () => stage.objects[0]?.id ?? null,
    ),
    [error, setError] = useState(""),
    [playing, setPlaying] = useState(false),
    [time, setTime] = useState(0),
    [ready, setReady] = useState(false);
  const [inserted, setInserted] = useState(false);
  const [renderProgress, setRenderProgress] = useState<number | null>(null);
  const renderPublisher = useRef<
    ((result: LinkedMediaResult) => boolean | Promise<boolean>) | null
  >(null);
  const [rendered, setRendered] = useState<Blob | null>(null);
  const exporting = useRef<AbortController | null>(null);
  const mount = useRef<HTMLDivElement>(null),
    runtime = useRef<StageRuntime | null>(null),
    stageRef = useRef(stage),
    timeRef = useRef(time),
    playingRef = useRef(playing),
    active = useRef(true);
  stageRef.current = stage;
  timeRef.current = time;
  playingRef.current = playing;
  const sampled = sampleStage(stage, time);
  const object = sampled.objects.find((item) => item.id === selected);
  const cameraValue = sampled.camera;
  const outputSize = stageOutputSize(stage.aspectRatio);
  const installHistory = (next: StageHistory) => {
    if (next === history.current) return;
    history.current = next;
    stageRef.current = next.present;
    setHistoryState(next);
    setTime((current) => Math.min(current, next.present.duration));
    setPlaying(false);
    setRendered(null);
    setInserted(false);
    setError("");
  };
  const edit = (
    operation: (value: LocalStageDocument) => LocalStageDocument,
  ) => {
    try {
      installHistory(
        commitStageHistory(history.current, operation(stageRef.current)),
      );
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : t("editors.stage.ui.editFailed"),
      );
    }
  };
  const navigate = (direction: "undo" | "redo") => {
    if (renderProgress !== null) return;
    installHistory(navigateStageHistory(history.current, direction));
  };
  const editObject = (patch: Partial<StageObject>) => {
    if (selected)
      edit((current) =>
        editStageObjectAt(current, selected, timeRef.current, patch),
      );
  };
  const editCamera = (patch: Partial<StageCamera>) =>
    edit((current) =>
      editStageCameraAt(
        current,
        sampleStage(current, timeRef.current).cameraId,
        timeRef.current,
        patch,
      ),
    );
  const addCamera = () =>
    edit((current) => {
      const id = crypto.randomUUID();
      return {
        ...current,
        activeCameraId: id,
        cameraSource: "camera",
        cameras: [
          ...current.cameras,
          {
            id,
            name: t("editors.stage.ui.cameraName", {
              number: current.cameras.length + 1,
            }),
            pose: sampleStage(current, timeRef.current).camera,
            keyframes: [],
          },
        ],
      };
    });
  const removeCamera = () =>
    edit((current) => {
      if (current.cameras.length === 1)
        throw new Error(t("editors.stage.ui.keepCamera"));
      const id = current.activeCameraId;
      if (current.shots.some((shot) => shot.cameraId === id))
        throw new Error(t("editors.stage.ui.cameraInUse"));
      const cameras = current.cameras.filter((camera) => camera.id !== id);
      return { ...current, cameras, activeCameraId: cameras[0]!.id };
    });
  const gestureEdit = useRef(edit);
  gestureEdit.current = edit;
  const shortcut = useRef(navigate);
  shortcut.current = navigate;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target;
      if (
        !(target instanceof HTMLElement) ||
        !target.closest(".cw-stage-console") ||
        target.matches(
          "input:not([type=range]),textarea,select,[contenteditable=true]",
        )
      )
        return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
        event.preventDefault();
        event.stopPropagation();
        shortcut.current(event.shiftKey ? "redo" : "undo");
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  useEffect(() => {
    active.current = true;
    const container = mount.current;
    if (!container) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        preserveDrawingBuffer: true,
      });
    } catch (reason) {
      setError(
        t("editors.stage.ui.webglInit", {
          reason: reason instanceof Error ? reason.message : String(reason),
        }),
      );
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.append(renderer.domElement);
    const scene = new THREE.Scene(),
      camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.05, 1000),
      controls = new OrbitControls(camera, renderer.domElement),
      root = new THREE.Group();
    controls.enableDamping = false;
    controls.minDistance = 0.2;
    controls.maxDistance = 200;
    root.name = "stage-objects";
    scene.add(root);
    const grid = new THREE.GridHelper(30, 30, 0x535b76, 0x2b344b);
    scene.add(grid);
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(200, 200),
      new THREE.MeshStandardMaterial({ color: 0x202737, roughness: 1 }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.01;
    ground.receiveShadow = true;
    ground.name = STAGE_GROUND_NAME;
    scene.add(ground);
    const hemisphere = new THREE.HemisphereLight(0xffffff, 0x3c3354, 2.4);
    hemisphere.name = STAGE_LIGHT_NAMES.hemisphere;
    scene.add(hemisphere);
    const light = new THREE.DirectionalLight(0xffffff, 3.5);
    light.position.set(5, 10, 6);
    light.castShadow = true;
    light.shadow.mapSize.set(2048, 2048);
    light.name = STAGE_LIGHT_NAMES.key;
    scene.add(light);
    const fill = new THREE.DirectionalLight(0x8d88ff, 1.8);
    fill.position.set(-6, 5, -5);
    fill.name = STAGE_LIGHT_NAMES.fill;
    scene.add(fill);
    const current: StageRuntime = { renderer, scene, camera, controls, root, grid, assetCache: new Map() };
    runtime.current = current;
    setCamera(current, sampleStage(stageRef.current, timeRef.current).camera);
    const resize = () => {
      const width = container.clientWidth;
      if (!width) return;
      const size = stageOutputSize(stageRef.current.aspectRatio);
      renderer.setSize(width, (width * size.height) / size.width, false);
      camera.aspect = size.width / size.height;
      camera.updateProjectionMatrix();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(container);
    resize();
    let gestureCameraId: string | null = null;
    const orbitStart = () => {
      setPlaying(false);
      playingRef.current = false;
      gestureCameraId = sampleStage(stageRef.current, timeRef.current).cameraId;
    };
    const orbitEnd = () => {
      if (!gestureCameraId) return;
      const id = gestureCameraId;
      gestureCameraId = null;
      const pose = {
        position: vector(camera.position),
        target: vector(controls.target),
        fov: camera.fov,
      };
      gestureEdit.current((current) =>
        editStageCameraAt(current, id, timeRef.current, pose),
      );
    };
    controls.addEventListener("start", orbitStart);
    controls.addEventListener("end", orbitEnd);
    const raycaster = new THREE.Raycaster(),
      pointer = new THREE.Vector2();
    let start: { x: number; y: number; pointerId: number } | null = null;
    const pointerDown = (event: PointerEvent) => {
      start =
        event.isPrimary && event.button === 0
          ? { x: event.clientX, y: event.clientY, pointerId: event.pointerId }
          : null;
    };
    const pointerUp = (event: PointerEvent) => {
      const down = start;
      start = null;
      if (
        !down ||
        down.pointerId !== event.pointerId ||
        Math.hypot(event.clientX - down.x, event.clientY - down.y) > 4
      )
        return;
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.set(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        (-(event.clientY - rect.top) / rect.height) * 2 + 1,
      );
      raycaster.setFromCamera(pointer, camera);
      let found: THREE.Object3D | undefined = raycaster.intersectObjects(
        root.children,
        true,
      )[0]?.object;
      while (found && !found.userData.objectId)
        found = found.parent ?? undefined;
      if (found) setSelected(found.userData.objectId as string);
    };
    const pointerCancel = () => {
      start = null;
    };
    renderer.domElement.addEventListener("pointercancel", pointerCancel);
    window.addEventListener("blur", pointerCancel);
    renderer.domElement.addEventListener("pointerdown", pointerDown);
    renderer.domElement.addEventListener("pointerup", pointerUp);
    const contextLost = (event: Event) => {
      event.preventDefault();
      setPlaying(false);
      setError(t("editors.stage.ui.webglLost"));
    };
    renderer.domElement.addEventListener("webglcontextlost", contextLost);
    let frame = 0;
    const render = () => {
      renderer.render(scene, camera);
      frame = requestAnimationFrame(render);
    };
    render();
    setReady(true);
    return () => {
      active.current = false;
      exporting.current?.abort();
      setReady(false);
      cancelAnimationFrame(frame);
      observer.disconnect();
      controls.removeEventListener("start", orbitStart);
      controls.removeEventListener("end", orbitEnd);
      controls.dispose();
      renderer.domElement.removeEventListener("pointercancel", pointerCancel);
      window.removeEventListener("blur", pointerCancel);
      renderer.domElement.removeEventListener("pointerdown", pointerDown);
      renderer.domElement.removeEventListener("pointerup", pointerUp);
      renderer.domElement.removeEventListener("webglcontextlost", contextLost);
      for (const child of [...root.children])
        if (child.userData.objectKind === "gltf") root.remove(child);
      for (const pending of current.assetCache.values())
        void pending.then(({scene}) => {
          scene.traverse((node) => {
            if (node instanceof THREE.Mesh)
              for (const material of [node.material].flat())
                for (const value of Object.values(material))
                  if (value instanceof THREE.Texture) value.dispose();
          });
          disposeObject(scene);
        }, () => {});
      ownedAssetUrls.current.forEach((url) => URL.revokeObjectURL(url));
      ownedAssetUrls.current.clear();
      if (scene.background instanceof THREE.Texture) scene.background.dispose();
      disposeObject(scene);
      fill.shadow.dispose();
      light.shadow.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      runtime.current = null;
    };
  }, []);

  useEffect(() => {
    const current = runtime.current;
    if (!current) return;
    let cancelled = false;
    setModelsReady(false);
    for (const child of [...current.root.children]) {
      current.root.remove(child);
      if (child.userData.objectKind !== "gltf") disposeObject(child);
    }
    const pending = stage.objects.map(async (item) => {
      if (item.kind !== "gltf") {
        current.root.add(buildObject(item));
        return;
      }
      const source = item.source;
      if (!source) throw new Error(t("editors.stage.ui.assetUnavailable"));
      const load = current.assetCache.get(source) ?? loadStageAsset(source);
      current.assetCache.set(source, load);
      const loaded = await load;
      if (cancelled) return;
      current.root.add(cloneImportedAsset(item, loaded));
    });
    void Promise.all(pending).then(() => {
      if (!cancelled) setModelsReady(true);
    }, () => {
      if (!cancelled) setError(t("editors.stage.ui.assetUnavailable"));
    });
    return () => { cancelled = true; };
  }, [stage.objects, ready]);
  useEffect(() => {
    const current = runtime.current;
    if (!current) return;
    const descriptor = projectStageEnvironment(stage);
    const texture = current.scene.background;
    applyStageEnvironment(current.scene, descriptor, descriptor.ground.visible, current.renderer);
    current.grid.visible = stage.grid;
    if (texture instanceof THREE.Texture) {
      if (texture.userData.stageBackgroundAssetId === descriptor.backgroundAsset?.assetId) {
        current.scene.background = texture;
        setBackgroundReady(true);
        return;
      }
      texture.dispose();
    }
    if (!descriptor.backgroundAsset) {
      setBackgroundReady(true);
      return;
    }
    setBackgroundReady(false);
    let cancelled = false;
    void applyStageBackground(current.scene, descriptor, resolveAssetUrl, () => !cancelled)
      .then((loaded) => {
        if (cancelled) return;
        setBackgroundReady(true);
        if (!loaded) setBackgroundNotice(t("editors.stage.ui.backgroundAssetUnavailable"));
      });
    return () => { cancelled = true; };
  }, [stage.background, stage.environment, stage.grid, stage.lights, resolveAssetUrl, ready]);
  useEffect(() => {
    const current = runtime.current;
    if (!current) return;
    current.root.traverse((child) => {
      if (child instanceof THREE.Mesh) {
        const material = child.material as THREE.MeshStandardMaterial;
        let owner: THREE.Object3D | null = child;
        while (owner && !owner.userData.objectId) owner = owner.parent;
        if (owner?.userData.objectKind === "gltf" || !material.emissive) return;
        material.emissive.set(
          owner?.userData.objectId === selected ? "#1e1536" : "#000000",
        );
      }
    });
  }, [selected, stage.objects, ready]);
  useEffect(() => {
    if (!runtime.current) return;
    runtime.current.controls.enabled = renderProgress === null;
  }, [renderProgress, ready]);
  useEffect(() => {
    if (!runtime.current) return;
    const size = stageOutputSize(stage.aspectRatio);
    runtime.current.camera.aspect = size.width / size.height;
    const width = mount.current?.clientWidth ?? size.width;
    runtime.current.renderer.setSize(
      width,
      (width * size.height) / size.width,
      false,
    );
    displayPose(runtime.current, sampleStage(stage, time));
  }, [stage, time, ready]);
  useEffect(() => {
    if (!playing) return;
    const initial = timeRef.current,
      start = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const next = Math.min(
        stageRef.current.duration,
        initial + (now - start) / 1000,
      );
      setTime(next);
      if (next >= stageRef.current.duration) {
        setPlaying(false);
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing]);

  const addObject = (kind: StageObject["kind"]) => {
    const id = crypto.randomUUID();
    edit((current) => ({
      ...current,
      objects: [
        ...current.objects,
        {
          id,
          kind,
          name: `${t(titles[kind])} ${current.objects.length + 1}`,
          color:
            kind === "person"
              ? "#a09af9"
              : kind === "box"
                ? "#80c9c0"
                : "#e6aa6b",
          position: { x: current.objects.length * 1.3, y: 0, z: 0 },
          ...stageObjectDefaults(),
        },
      ],
    }));
    setSelected(id);
  };
  const removeObject = () => {
    if (!selected) return;
    edit((current) => ({
      ...current,
      objects: current.objects.filter((item) => item.id !== selected),
    }));
    setSelected(null);
  };
  const applyEnvironmentPreset = (presetId: (typeof STAGE_ENVIRONMENT_PRESETS)[number]["preset"]) => {
    const preset = STAGE_ENVIRONMENT_PRESETS.find((candidate) => candidate.preset === presetId);
    if (!preset) return;
    edit((current) => ({
      ...current,
      background: preset.background,
      environment: {
        ...current.environment,
        preset: preset.preset,
        groundColor: preset.groundColor,
        groundVisible: preset.groundVisible,
        exposure: preset.exposure,
        backgroundAsset: current.environment.backgroundAsset,
      },
      lights: current.lights.map((light) => ({ ...light, ...preset.lights[light.id] })),
    }));
  };
  const importAsset = async (file: File) => {
    setAssetImporting(true);
    setAssetNotice("");
    const lowerName = file.name.toLowerCase();
    let source: string | undefined;
    try {
      const staticModel = lowerName.endsWith(".obj") || lowerName.endsWith(".fbx");
      if (!staticModel && !lowerName.endsWith(".glb") && !lowerName.endsWith(".gltf"))
        throw new Error(t("editors.stage.ui.assetUnsupported"));
      if (file.size > STAGE_ASSET_MAX_BYTES)
        throw new Error(
          t("editors.stage.ui.assetTooLarge", {
            name: file.name,
            size: STAGE_ASSET_MAX_BYTES / 1024 / 1024,
          }),
        );
      let bytes = await file.arrayBuffer();
      if (staticModel) {
        try {
          const { staticModelGlb } = await import("./stageStaticModel.ts");
          bytes = await staticModelGlb(bytes, lowerName.endsWith(".fbx"));
        } catch {
          throw new Error(t("editors.stage.ui.assetLoadFailed", { name: file.name }));
        }
        if (bytes.byteLength > STAGE_ASSET_MAX_BYTES)
          throw new Error(t("editors.stage.ui.assetTooLarge", { name: file.name, size: STAGE_ASSET_MAX_BYTES / 1024 / 1024 }));
      }
      const probed = probeStageAsset(bytes);
      if (probed === "corrupt")
        throw new Error(t("editors.stage.ui.assetCorrupt", { name: file.name }));
      if (!probed)
        throw new Error(
          t("editors.stage.ui.assetLoadFailed", { name: file.name }),
        );
      if (probed.external)
        throw new Error(t("editors.stage.ui.assetUnsupported"));
      if (!active.current) return;
      const url = URL.createObjectURL(staticModel ? new Blob([bytes], {type:"model/gltf-binary"}) : file);
      source = url;
      ownedAssetUrls.current.add(url);
      let loaded: LoadedStageAsset;
      try {
        // Seed the shared cache so the effect run that follows this edit
        // reuses this load instead of parsing the same blob twice.
        const current = runtime.current;
        const pending = loadStageAsset(url);
        if (current) {
          current.assetCache.set(url, pending);
          pending.catch(() => {
            if (current.assetCache.get(url) === pending)
              current.assetCache.delete(url);
          });
        }
        loaded = await pending;
        if (!active.current) return;
      } catch (reason) {
        console.debug("stage asset import failed", reason);
        throw new Error(
          t("editors.stage.ui.assetLoadFailed", { name: file.name }),
        );
      }
      const id = crypto.randomUUID();
      const name = file.name.replace(/\.(?:glb|gltf|obj|fbx)$/i, "") || file.name;
      const importedGroundY = groundedPositionY(
        loaded.scene,
        0,
        STAGE_GROUND_LEVEL,
      );
      const importedObject: StageObject = {
        id,
        kind: "gltf",
        name,
        color: defaultStageObjectColor("gltf"),
        role: assetRole,
        format: probed.format,
        source,
        animationNames: loaded.animations.map(
          // Fallback must match the backend probe's animation_{index}.
          (clip, index) => clip.name.trim() || `animation_${index}`,
        ),
        hasAnimation: loaded.animations.length > 0,
        position: { x: 0, y: importedGroundY, z: 0 },
        ...stageObjectDefaults(),
      };
      const thumbnailCapture = renderStageObjectThumbnailNow(
        importedObject,
        loaded,
      );
      edit((current) => ({
        ...current,
        objects: [
          ...current.objects,
          {
            ...importedObject,
            position: {
              x: current.objects.length * 1.3,
              y: importedGroundY,
              z: 0,
            },
            ...stageObjectDefaults(),
            ...(thumbnailCapture ? { thumbnailCapture } : {}),
          },
        ],
      }));
      setSelected(id);
      setAssetNotice(
        thumbnailCapture
          ? loaded.animations.length
            ? t("editors.stage.ui.assetImported", {
                name,
                animationCount: loaded.animations.length,
              })
            : t("editors.stage.ui.assetImportedStatic", { name })
          : t("editors.stage.ui.thumbnailFailed", { name }),
      );
    } catch (reason) {
      if (source) {
        URL.revokeObjectURL(source);
        ownedAssetUrls.current.delete(source);
      }
      setError(
        stageErrorMessage(reason, () => t("editors.stage.ui.assetLoadFailed", { name: file.name })),
      );
    } finally {
      if (active.current) setAssetImporting(false);
    }
  };

  const importBackground = async (file: File) => {
    if (backgroundImporting) return;
    setBackgroundImporting(true);
    setBackgroundNotice(t("editors.stage.ui.backgroundImporting"));
    try {
      const asset = await onImportBackground(file);
      if (!active.current) return;
      edit((current) => ({
        ...current,
        environment: { ...current.environment, backgroundAsset: asset },
      }));
      setBackgroundNotice(
        t("editors.stage.ui.backgroundImported", { name: file.name }),
      );
    } catch (reason) {
      if (!active.current) return;
      setBackgroundNotice(
        stageErrorMessage(reason, () => t("editors.stage.ui.backgroundImportFailed", { name: file.name })),
      );
    } finally {
      if (active.current) setBackgroundImporting(false);
    }
  };
  const screenshot = () => {
    const current = runtime.current;
    if (!current) throw new Error(t("editors.stage.ui.rendererNotReady"));
    displayPose(current, sampleStage(stageRef.current, timeRef.current));
    current.renderer.render(current.scene, current.camera);
    return current.renderer.domElement.toDataURL("image/png");
  };
  const renderVideo = async () => {
    if (!runtime.current) return;
    const basis = stageRef.current;
    const controller = new AbortController();
    exporting.current?.abort();
    exporting.current = controller;
    const snapshot = parseLocalStageValue(
      { ...basis, cameraSource: "camera" },
      t,
    );
    setPlaying(false);
    setError("");
    setRendered(null);
    setInserted(false);
    setRenderProgress(0);
    const scene = cloneSkinnedObject(runtime.current.scene) as THREE.Scene;
    const root = scene.getObjectByName("stage-objects")!;
    const materials = new Map<THREE.Material, THREE.Material>();
    scene.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return;
      let owner: THREE.Object3D | null = child;
      while (owner && !owner.userData.objectId) owner = owner.parent;
      if (owner?.userData.objectKind === "gltf") return;
      const clone = (source: THREE.Material) => {
        let material = materials.get(source);
        if (!material) {
          material = source.clone();
          if (material instanceof THREE.MeshStandardMaterial)
            material.emissive.set("#000000");
          materials.set(source, material);
        }
        return material;
      };
      child.material = Array.isArray(child.material)
        ? child.material.map(clone)
        : clone(child.material);
    });
    let renderer: THREE.WebGLRenderer | undefined;
    try {
      renderPublisher.current = onPrepareRender
        ? await onPrepareRender(snapshot)
        : onRender;
      controller.signal.throwIfAborted();
      renderer = new THREE.WebGLRenderer({ antialias: true });
      const size = stageOutputSize(snapshot.aspectRatio);
      renderer.setSize(size.width, size.height);
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.shadowMap.enabled = true;
      const background = scene.background;
      applyStageEnvironment(scene, projectStageEnvironment(snapshot), snapshot.environment.groundVisible, renderer);
      if (background instanceof THREE.Texture) scene.background = background;
      const camera = new THREE.PerspectiveCamera(
        45,
        size.width / size.height,
        0.05,
        1000,
      );
      const blob = await encodeMp4({
        canvas: renderer.domElement,
        duration: snapshot.duration,
        fps: 30,
        signal: controller.signal,
        progress: setRenderProgress,
        draw: (at) => {
          const pose = sampleStage(snapshot, at);
          camera.position.set(
            pose.camera.position.x,
            pose.camera.position.y,
            pose.camera.position.z,
          );
          camera.fov = pose.camera.fov;
          camera.updateProjectionMatrix();
          camera.lookAt(
            pose.camera.target.x,
            pose.camera.target.y,
            pose.camera.target.z,
          );
          for (const child of root.children) {
            const object = pose.objects.find(
              (item) => item.id === child.userData.objectId,
            );
            if (object) {
              applyTransform(child, object);
              poseJoints(child, object);
            }
          }
          renderer!.render(scene, camera);
        },
      });
      if (active.current && !controller.signal.aborted && stageRef.current === basis) setRendered(blob);
    } catch (reason) {
      if (active.current && !controller.signal.aborted)
        setError(
          reason instanceof Error
            ? reason.message
            : t("editors.stage.ui.exportFailed"),
        );
    } finally {
      // Geometry stays shared with the preview; cloned materials, renderer and shadows are export-owned.
      scene.traverse((child) => {
        if (child instanceof THREE.DirectionalLight) child.shadow.dispose();
      });
      if (scene.background instanceof THREE.Texture) scene.background.dispose();
      materials.forEach((material) => material.dispose());
      renderer?.dispose();
      if (active.current && exporting.current === controller)
        setRenderProgress(null);
    }
  };
  const insertRender = async () => {
    if (!rendered) return;
    const controller = new AbortController();
    exporting.current = controller;
    setRenderProgress(1);
    try {
      const src = await mediaBlobDataUrl(rendered, controller.signal);
      const media = await withMediaDuration(
        { id: "rendered", kind: "video", title: node.data.title, src },
        controller.signal,
      );
      if (active.current && !controller.signal.aborted) {
        setInserted(
          await (renderPublisher.current ?? onRender)({
            kind: "video",
            src,
            mimeType: "video/mp4",
            title: t("editors.stage.ui.motionTitle", {
              title: node.data.title,
            }),
            media: {
              width: media.width,
              height: media.height,
              durationSeconds: media.durationSeconds,
            },
          }),
        );
      }
    } catch (reason) {
      if (active.current && !controller.signal.aborted)
        setError(
          reason instanceof Error
            ? reason.message
            : t("editors.stage.ui.addCanvasFailed"),
        );
    } finally {
      if (active.current) setRenderProgress(null);
    }
  };
  const loading = !ready || !modelsReady || !backgroundReady || assetImporting || backgroundImporting;
  const consoleId = useId();
  const consoleRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  useEffect(() => {
    const previous = document.activeElement;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    consoleRef.current?.focus({ preventScroll: true });
    return () => {
      document.body.style.overflow = overflow;
      if (previous instanceof HTMLElement && previous.isConnected)
        previous.focus({ preventScroll: true });
    };
  }, []);
  return (
    <div className="cw-domain-overlay">
      <div
        ref={consoleRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={consoleId}
        tabIndex={-1}
        className="cw-stage-console"
        data-preview-mode="dynamic"
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Escape") {
            event.preventDefault();
            commit.close();
          }
          cycleTabFocus(event, consoleRef.current, renderProgress === null ? undefined : ".cw-render-status button");
        }}
      >
        <div className="cw-stage-center">
          <div
            className="cw-stage-scene"
            style={{
              aspectRatio: String(outputSize.width / outputSize.height),
              width: `min(100%, ${100 * outputSize.width / outputSize.height}cqh)`,
            }}
            ref={mount}
            role="img"
            aria-label={t("editors.stage.ui.stageAria")}
          />
        </div>
        {(commit.error || error) && (
          <div className="cw-stage-error" role="alert">{commit.error || error}</div>
        )}
        {renderProgress !== null && (
          <div className="cw-render-status" role="status">
            <progress value={renderProgress} max={1} />
            <span>
              {t("editors.stage.ui.renderProgress", {
                percent: Math.round(renderProgress * 100),
              })}
            </span>
            <button autoFocus onClick={() => exporting.current?.abort()}>
              {t("editors.stage.ui.cancelRender")}
            </button>
          </div>
        )}
        {rendered && (
          <div className="cw-render-status" role="status">
            <span>
              {t("editors.stage.ui.renderDone", {
                width: outputSize.width,
                height: outputSize.height,
              })}
            </span>
            <button
              disabled={renderProgress !== null}
              onClick={() =>
                downloadFile(
                  rendered,
                  downloadFilename(
                    `${node.data.title}-${t("editors.stage.ui.previewSuffix")}`,
                    "video/mp4",
                  ),
                )
              }
            >
              {t("editors.stage.ui.downloadMp4")}
            </button>
            <button
              disabled={renderProgress !== null || node.locked || inserted}
              onClick={() => void insertRender()}
            >
              {inserted
                ? t("editors.stage.ui.addedToCanvas")
                : t("editors.stage.ui.addToCanvas")}
            </button>
          </div>
        )}
        <fieldset className="cw-stage-panels" disabled={renderProgress !== null} inert={renderProgress !== null}>
          <header className="cw-stage-topbar">
            <div className="cw-stage-identity">
              <h2 id={consoleId} title={node.data.title}>{t("editors.stage.ui.brand")}</h2>
            </div>
            <div className="cw-stage-toolbar">
              {(["undo", "redo"] as const).map((action) => (
                <button
                  key={action}
                  title={t(`editors.stage.ui.${action}`)}
                  aria-label={t(`editors.stage.ui.${action}`)}
                  disabled={!history.current[action === "undo" ? "past" : "future"].length}
                  onClick={() => navigate(action)}
                >
                  <CanvasIcon name={action} />
                </button>
              ))}
            </div>
            <button disabled={loading} onClick={() => void renderVideo()}>
              {t("editors.stage.ui.renderMp4")}
            </button>
            <div className="cw-stage-topactions">
              <button onClick={commit.close}>{t("common.cancel")}</button>
              <button
                className="cw-domain-primary"
                disabled={loading || node.locked || commit.saving}
                onClick={() => commit.apply(() => onApply(
                  parseLocalStageValue(stageRef.current, t),
                  runtime.current ? screenshot() : undefined,
                ))}
              >
                {t("editors.modal.apply")}
              </button>
              <button aria-label={t("editors.modal.closeAria")} onClick={commit.close}>×</button>
            </div>
          </header>
          <aside className="cw-stage-left cw-stage-objects">
            <StagePanelHeading icon={<CanvasIcon name="rail-stage" />}>
              {t("editors.stage.ui.assetLibrary")}
            </StagePanelHeading>
            <div className="cw-stage-add">
              {(["person", "box", "sphere"] as const).map((kind) => (
                <button key={kind} onClick={() => addObject(kind)}>
                  + {t(titles[kind])}
                </button>
              ))}
            </div>
            <label className="cw-domain-field">
              {t("editors.stage.ui.assetRole")}
              <select aria-label={t("editors.stage.ui.assetRole")} value={assetRole} onChange={(event) => setAssetRole(event.target.value as StageAssetRole)}>
                <option value="character">{t("editors.stage.ui.assetCharacter")}</option>
                <option value="scene">{t("editors.stage.ui.assetScene")}</option>
              </select>
            </label>
            <label className="cw-stage-upload">
              + {t("editors.stage.ui.importAsset")}
              <input type="file" accept=".glb,.gltf,.obj,.fbx" disabled={assetImporting}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file) void importAsset(file);
                }} />
            </label>
            {assetNotice && <p className="cw-domain-note" role="status">{assetNotice}</p>}
            <label className="cw-stage-upload">
              + {t("editors.stage.ui.backgroundAdd")}
              <input type="file" accept="image/*" disabled={backgroundImporting}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file) void importBackground(file);
                }} />
            </label>
            {backgroundNotice && <p className="cw-domain-note" role="status">{backgroundNotice}</p>}
            <StageEnvironmentControls stage={stage} backgroundAssets={backgroundAssets}
              includeBackgroundAsset onApplyPreset={applyEnvironmentPreset} onEdit={edit} />
            <p className="cw-domain-note">
              {t("editors.stage.ui.orbitHint")}
              <br />
              {t("editors.stage.ui.selectHint")}
            </p>
          </aside>
          <aside className="cw-stage-right">
            <section className="cw-stage-right-tree-panel">
              <StagePanelHeading icon={<CanvasIcon name="layers" />}>
                {t("editors.stage.ui.objectTreeTitle")}
              </StagePanelHeading>
              <StagePanelSearch
                className="cw-stage-tree-search"
                label={t("editors.stage.ui.objectSearchAria")}
                placeholder={t("editors.stage.ui.objectSearchPlaceholder")}
                value={query}
                onChange={setQuery}
              />
              <div className="cw-stage-object-list">
                {stage.objects
                  .filter((item) => item.name.toLowerCase().includes(query.trim().toLowerCase()))
                  .map((item) => (
                  <button
                    key={item.id}
                    aria-pressed={selected === item.id}
                    onClick={() => setSelected(item.id)}
                  >
                    <StageThumbnail source={item.thumbnailCapture ?? item.thumbnailSource} color={item.color} />
                    {item.name}
                  </button>
                ))}
              </div>
            </section>
            <section className="cw-stage-inspector">
              <StagePanelHeading icon={<CanvasIcon name="settings" />}>
                {t("editors.stage.ui.properties")}
              </StagePanelHeading>
              <h3>
                {object
                  ? t("editors.stage.ui.transform")
                  : t("editors.stage.ui.camera")}
              </h3>
              {object && (
                <>
                  <label className="cw-domain-field">
                    {t("editors.stage.ui.name")}
                    <input
                      value={object.name}
                      onChange={(event) =>
                        editObject({ name: event.target.value })
                      }
                    />
                  </label>
                  {object.kind !== "gltf" && <label className="cw-domain-field">
                    {t("editors.stage.ui.material")}
                    <input
                      type="color"
                      value={object.color}
                      onChange={(event) =>
                        editObject({ color: event.target.value })
                      }
                    />
                  </label>}
                  <VectorFields
                    label={t("editors.stage.ui.position")}
                    value={object.position}
                    onChange={(position) => editObject({ position })}
                  />
                  <VectorFields
                    label={t("editors.stage.ui.rotation")}
                    value={object.rotation}
                    rotation
                    onChange={(rotation) => editObject({ rotation })}
                  />
                  <VectorFields
                    label={t("editors.stage.ui.scale")}
                    value={object.scale}
                    min={0.01}
                    onChange={(scale) => editObject({ scale })}
                  />
                  <button onClick={removeObject}>
                    {t("editors.stage.ui.deleteObject")}
                  </button>
                </>
              )}
              <h3>
                {t("editors.stage.ui.cameraLabel")}{" "}
                {
                  stage.cameras.find((camera) => camera.id === sampled.cameraId)
                    ?.name
                }
              </h3>
              <label className="cw-domain-field">
                {t("editors.stage.ui.editCamera")}
                <select
                  aria-label={t("editors.stage.ui.editCamera")}
                  value={sampled.cameraId}
                  onChange={(event) =>
                    edit((current) => ({
                      ...current,
                      activeCameraId: event.target.value,
                      cameraSource: "camera",
                    }))
                  }
                >
                  {stage.cameras.map((camera) => (
                    <option value={camera.id} key={camera.id}>
                      {camera.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="cw-domain-field">
                {t("editors.stage.ui.cameraNameAria")}
                <input
                  aria-label={t("editors.stage.ui.cameraNameAria")}
                  value={
                    stage.cameras.find(
                      (camera) => camera.id === sampled.cameraId,
                    )?.name ?? ""
                  }
                  onChange={(event) =>
                    edit((current) => ({
                      ...current,
                      cameras: current.cameras.map((camera) =>
                        camera.id === sampled.cameraId
                          ? { ...camera, name: event.target.value }
                          : camera,
                      ),
                    }))
                  }
                />
              </label>
              <div className="cw-stage-camera-actions">
                <button onClick={addCamera}>
                  {t("editors.stage.ui.copyCamera")}
                </button>
                <button
                  disabled={
                    stage.cameras.length === 1 ||
                    stage.cameraSource === "storyboard"
                  }
                  onClick={removeCamera}
                >
                  {t("editors.stage.ui.deleteCamera")}
                </button>
              </div>
              <label className="cw-domain-field">
                {t("editors.stage.ui.outputAspect")}
                <select
                  aria-label={t("editors.stage.ui.outputAspectAria")}
                  value={stage.aspectRatio}
                  onChange={(event) =>
                    edit((current) => ({
                      ...current,
                      aspectRatio: event.target
                        .value as LocalStageDocument["aspectRatio"],
                    }))
                  }
                >
                  {STAGE_RATIOS.map((ratio) => (
                    <option key={ratio} value={ratio}>
                      {ratio}
                    </option>
                  ))}
                </select>
              </label>
              <VectorFields
                label={t("editors.stage.ui.cameraShort")}
                value={cameraValue.position}
                onChange={(position) => editCamera({ position })}
              />
              <VectorFields
                label={t("editors.stage.ui.target")}
                value={cameraValue.target}
                onChange={(target) => editCamera({ target })}
              />
              <label className="cw-domain-field">
                {t("editors.stage.ui.focal")}
                <input
                  type="number"
                  min={1}
                  step={1}
                  value={Number(focalLength(cameraValue.fov).toFixed(1))}
                  onChange={(event) => {
                    const focal = Number(event.target.value);
                    if (focal > 0) editCamera({ fov: fovFromFocal(focal) });
                  }}
                />
              </label>
              <label className="cw-domain-field">
                {t("editors.stage.ui.verticalFov", {
                  value: cameraValue.fov.toFixed(1),
                })}
                <input
                  type="range"
                  min={10}
                  max={120}
                  step={0.1}
                  value={cameraValue.fov}
                  onChange={(event) =>
                    editCamera({ fov: Number(event.target.value) })
                  }
                />
              </label>
              <button
                onClick={() => {
                  setSelected(null);
                  editCamera(defaultStageCamera());
                }}
              >
                {t("editors.stage.ui.resetCamera")}
              </button>
            </section>
          </aside>
          <footer className="cw-stage-bottom">
              <div className="cw-stage-transport">
                <strong className="cw-stage-timeline-title">
                  <span aria-hidden="true">▦</span>
                  {t("editors.stage.ui.timelineTitle")}
                </strong>
                <button
                  aria-label={playing ? t("editors.stage.ui.pause") : t("editors.stage.ui.playAction")}
                  disabled={!ready}
                  onClick={() => {
                    if (time >= stage.duration) setTime(0);
                    setPlaying((current) => !current);
                  }}
                >
                  {playing ? "Ⅱ" : "▶"}
                </button>
                <output>
                  {t("editors.stage.ui.time", {
                    time: time.toFixed(2),
                    duration: stage.duration.toFixed(2),
                  })}
                </output>
                <label>
                  {t("editors.stage.ui.totalDuration")}
                  <input
                    aria-label={t("editors.stage.ui.stageDurationAria")}
                    type="number"
                    min={0.1}
                    step={0.5}
                    value={stage.duration}
                    onChange={(event) =>
                      edit((current) => ({
                        ...current,
                        duration: Number(event.target.value),
                      }))
                    }
                  />
                </label>
              </div>
            <div className="cw-stage-track">
              <span>{stage.cameras.find((camera) => camera.id === sampled.cameraId)?.name}</span>
              <input
                type="range"
                aria-label={t("editors.stage.ui.playheadAria")}
                min={0}
                max={stage.duration}
                step="any"
                value={time}
                onChange={(event) => {
                  setPlaying(false);
                  setTime(event.target.valueAsNumber);
                }}
              />
            </div>
          </footer>
        </fieldset>
      </div>
    </div>
  );
}
export default DirectorStage;
