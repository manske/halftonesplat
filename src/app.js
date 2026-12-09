import { GIFEncoder, applyPalette, quantize } from "gifenc";
import {
  BufferTarget,
  CanvasSource,
  Mp4OutputFormat,
  Output,
  Quality,
  WebMOutputFormat,
  getFirstEncodableVideoCodec,
} from "mediabunny";
import * as THREE from "three";
import { analyzeImageDefaults, sampleImage } from "./sampling.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import "./style.css";

const COLORS = {
  blue: new THREE.Color("#0d42f0"),
};
const SCREEN_BLUE = COLORS.blue.clone().convertLinearToSRGB();

const IMAGE_SOURCES = {
  // Local-only: the photo lives in public/images/local/, which is gitignored.
  // When the file isn't there the preset hides itself and the app falls back
  // to FALLBACK_IMAGE.
  portrait: {
    id: "portrait",
    label: "Portrait",
    path: "/images/local/portrait-cutout-feathered.png",
    optional: true,
    // A cut-out head on a transparent background (edge feathered a few px so
    // the dots fade out instead of stopping on a hard line), tuned for the face. With
    // no background shadows, Stretch tone only clips the darkest hair (about
    // 4% of dots to one front plane) and gives the features more contrast.
    cellSize: 3,
    depth: 1.2,
    dotScale: 1,
    sizeFloor: 0.12,
    depthScale: 1,
    refineDetail: true,
    // Edge detail only on the strongest dark lines (lashes, lips, nostrils).
    // Looser thresholds also caught hair edges and laid pale bands of tiny
    // fine-grid dots along the hairline and jaw.
    refineLuma: 0.25,
    refineContrast: 0.2,
    refineScale: 0.3,
    skipLuma: 0.97,
    skipChroma: 0.03,
    minNeighbors: 1,
    minInk: 0.05,
    invert: false,
    toneGamma: 0.8,
    stretchTone: true,
    keepAll: false,
    softCurve: true,
  },
  shiba: {
    id: "shiba",
    label: "Cheems",
    path: "/images/shiba.png",
    cellSize: 3,
    depth: 2.3,
    refineDetail: true,
    refineLuma: 0.05,
    refineContrast: 0.12,
    skipLuma: 0.73,
    skipChroma: 0.012,
    refineScale: 0.28,
    sizeFloor: 0.05,
    toneGamma: 0.82,
    keepAll: true,
    softCurve: true,
    depthScale: 0.8,
  },
  flower: {
    id: "flower",
    label: "Flower color",
    path: "/images/flower-color.png",
    cellSize: 2,
    depth: 1.8,
    dotScale: 1,
    dotColor: "#0d42f0",
    background: "#f3f3f3",
    invert: false,
    refineDetail: true,
    refineLuma: 0.05,
    refineContrast: 0.09,
    skipLuma: 0.2,
    skipChroma: 0.05,
    refineScale: 0.1,
    sizeFloor: 0.05,
    toneGamma: 0.3,
    minInk: 0.017,
    minNeighbors: 3,
    stretchTone: true,
    keepAll: false,
    softCurve: true,
    depthScale: 1,
  },
};

const DEFAULT_IMAGE = "portrait";
const FALLBACK_IMAGE = "flower";
const userSources = new Map();
const thumbnailUrlCache = new Map();
const thumbnailPromiseCache = new Map();
const UPLOAD_DB_NAME = "image-relief";
const UPLOAD_STORE = "uploads";
const ACTIVE_IMAGE_KEY = "image-relief:active-image";
const SETTINGS_KEY = "image-relief:settings";
const MAX_UPLOAD_EDGE = 2048;
const THUMBNAIL_SIZE = 72;
const THUMBNAIL_PADDING = 6;
const THUMBNAIL_SAMPLE_SCALE = 5;
const THUMBNAIL_MIN_CELL = 8;
const VIEW_HEIGHT = 5.4;
const PAGE_CREAM = "#fafafa";
const VIEWER_FILL = "#f3f3f3";
const VIDEO_EXPORT = {
  fps: 30,
  duration: 14,
  maxEdge: 2560,
  gifMaxEdge: 1280,
  format: "webm",
};
const EXPORT_SIZES = {
  square: { id: "square", width: 1080, height: 1080 },
  wide: { id: "wide", width: 1130, height: 600 },
  // Open Graph / link-preview size, so the dots are drawn at the final
  // resolution instead of being resampled from another size afterwards.
  og: { id: "og", width: 1200, height: 630 },
  // The same frame at 2×, for link-preview video. H.264/VP9 store colour at
  // half resolution, which greys out dots only 1–3px wide; at 2× the colour
  // planes are 1200×630, so each dot keeps its colour once scaled down.
  // fieldHeight keeps the dot layout identical to the 1200×630 still.
  og2x: { id: "og2x", width: 2400, height: 1260, fieldHeight: 630 },
};
const BANNER_EXPORT = {
  dpi: 150,
  longEdgeInches: 72,
  maxPixels: 90_000_000,
  fallbackEdges: [10800, 8192, 6144, 4096],
};
const EXPORT_FORMATS = {
  gif: {
    id: "gif",
    mime: "image/gif",
    extension: "gif",
  },
  webm: {
    id: "webm",
    mime: "video/webm",
    extension: "webm",
    format: () => new WebMOutputFormat(),
    codecs: ["vp9", "vp8"],
  },
  mp4: {
    id: "mp4",
    mime: "video/mp4",
    extension: "mp4",
    format: () => new Mp4OutputFormat({ fastStart: "in-memory" }),
    codecs: ["avc", "hevc"],
  },
  png: {
    id: "png",
    mime: "image/png",
    extension: "png",
    still: true,
  },
};
const RELIEF_DEFAULTS = {
  "cell-size": 3,
  depth: 1.6,
  "dot-scale": 1.0,
  "refine-contrast": 0.11,
  "refine-scale": 0.22,
  "skip-chroma": 0.03,
  "min-ink": 0.006,
  "show-metrics": false,
  "front-cull": 0,
  "back-cull": 0.9,
  "export-duration": 14,
  "export-fps": 30,
  "orbit-swing": 180,
  "dot-color": "#0d42f0",
  background: VIEWER_FILL,
};
const ORBIT_EASE = {
  holdSeconds: 1.6,
  halfTurnSeconds: 6.5,
};

const sceneElement = document.querySelector("#scene");
const loadingElement = document.querySelector("#loading");
const reliefControls = document.querySelector(".light-controls");
const performancePanel = document.querySelector(".performance-panel");
const exportVideoButton = document.querySelector("[data-export-video]");
const exportLabel = document.querySelector("[data-export-label]");
const exportCopy = document.querySelector("[data-export-copy]");
const exportStatus = document.querySelector("[data-export-status]");
const exportPercent = document.querySelector("[data-export-percent]");
const exportBar = document.querySelector("[data-export-bar]");
const exportFill = document.querySelector("[data-export-fill]");

function setExportProgress(percent, active, copy = "Exporting") {
  const amount = THREE.MathUtils.clamp(Math.round(percent), 0, 100);
  if (exportStatus) {
    exportStatus.hidden = !active;
    exportStatus.classList.toggle("is-active", active);
  }
  if (exportCopy) {
    exportCopy.innerHTML = `${copy}<span class="light-controls__ellipsis" aria-hidden="true"></span>`;
  }
  if (exportPercent) exportPercent.textContent = `${amount}%`;
  if (exportBar) exportBar.setAttribute("aria-valuenow", String(amount));
  if (exportFill) exportFill.style.width = `${amount}%`;
}
const imageOptions = document.querySelector("#image-options");
const compactImageOptions = document.querySelector("#compact-image-options");
const uploadImageButton = document.querySelector("[data-upload-image]");
const uploadImageInput = document.querySelector("[data-upload-input]");
const metricPoints = document.querySelector("#metric-points");
const metricGrid = document.querySelector("#metric-grid");
const metricRotation = document.querySelector("#metric-rotation");
const metricFps = document.querySelector("#metric-fps");
const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

const scene = new THREE.Scene();
scene.background = null;

const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 80);
camera.position.set(0, 0, 16);
scene.add(camera);

const renderer = new THREE.WebGLRenderer({
  antialias: true,
  alpha: true,
  powerPreference: "high-performance",
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(sceneElement.clientWidth, sceneElement.clientHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.setClearColor(0x000000, 0);
sceneElement.append(renderer.domElement);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.enablePan = false;
controls.minZoom = 0.7;
controls.maxZoom = 2.4;
controls.minPolarAngle = Math.PI * 0.45;
controls.maxPolarAngle = Math.PI * 0.55;
controls.target.set(0, 0, -0.8);
const pageParams = new URLSearchParams(window.location.search);
const orbitEnabled = !prefersReducedMotion.matches && !pageParams.has("still");
controls.autoRotate = false;
controls.addEventListener("start", () => {
  userOrbiting = true;
});
controls.addEventListener("end", () => {
  userOrbiting = false;
  if (orbitEnabled) syncOrbitFromCamera();
});
const field = new THREE.Group();
scene.add(field);
let isExportingVideo = false;

const pointMaterial = new THREE.ShaderMaterial({
  transparent: false,
  depthTest: true,
  depthWrite: true,
  uniforms: {
    uColor: { value: SCREEN_BLUE },
    uDotScale: { value: RELIEF_DEFAULTS["dot-scale"] },
    uMinPointSize: { value: 1.2 },
    uPixelRatio: { value: renderer.getPixelRatio() },
    uViewportHeight: { value: 1 },
    uZoom: { value: 1 },
  },
  vertexShader: `
    attribute float aSize;
    uniform float uDotScale;
    uniform float uMinPointSize;
    uniform float uPixelRatio;
    uniform float uViewportHeight;
    uniform float uZoom;

    void main() {
      vec4 viewPosition = modelViewMatrix * vec4(position, 1.0);
      float pixelSize = aSize * uDotScale * uPixelRatio * uViewportHeight * uZoom;
      if (pixelSize < uMinPointSize) {
        gl_PointSize = 0.0;
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        return;
      }
      gl_PointSize = pixelSize;
      gl_Position = projectionMatrix * viewPosition;
    }
  `,
  fragmentShader: `
    uniform vec3 uColor;

    void main() {
      vec2 offset = gl_PointCoord * 2.0 - 1.0;
      if (dot(offset, offset) > 0.92) discard;
      gl_FragColor = vec4(uColor, 1.0);
    }
  `,
});

const clock = new THREE.Clock();
const pointFormatter = new Intl.NumberFormat("en-US");
const imageCache = new Map();
let activeImageId = null;
let sourceImage = null;
let loadToken = 0;
let pointCount = 0;
let gridLabel = "—";
let fpsFrameCount = 0;
let fpsElapsed = 0;
let displayedFps = 0;
let displayedRotation = null;
let points = null;
let userOrbiting = false;
let orbitMode = "hold";
let orbitHoldRemaining = ORBIT_EASE.holdSeconds;
let orbitMoveElapsed = 0;
let orbitFrom = 0;
let orbitTo = -Math.PI;
const orbitDirection = -1;

function getSource(imageId) {
  return IMAGE_SOURCES[imageId] ?? userSources.get(imageId) ?? null;
}

function hasSource(imageId) {
  return Boolean(imageId && getSource(imageId));
}

function rememberActiveImage(imageId) {
  try {
    window.localStorage.setItem(ACTIVE_IMAGE_KEY, imageId);
  } catch {
    // Private mode or a full quota should not block the viewer.
  }
}

function readRememberedImage() {
  try {
    return window.localStorage.getItem(ACTIVE_IMAGE_KEY);
  } catch {
    return null;
  }
}

function loadSavedSettingsMap() {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(SETTINGS_KEY) ?? "");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function savedSettingsFor(imageId) {
  if (!imageId) return null;
  const entry = loadSavedSettingsMap()[imageId];
  return entry && typeof entry === "object" ? entry : null;
}

function persistSettingsMap(map) {
  try {
    window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(map));
  } catch {
    // Private mode or a full quota should not block the viewer.
  }
}

function persistActiveSettings() {
  if (!activeImageId) return;
  persistSettingsMap({
    ...loadSavedSettingsMap(),
    [activeImageId]: readCurrentSettings(),
  });
}

function clearSavedSettings(imageId) {
  if (!imageId) return;
  const map = loadSavedSettingsMap();
  if (!(imageId in map)) return;
  delete map[imageId];
  persistSettingsMap(map);
}

function idbRequest(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function openUploadsDb() {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) {
      reject(new Error("IndexedDB is not available"));
      return;
    }
    const request = window.indexedDB.open(UPLOAD_DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(UPLOAD_STORE)) {
        db.createObjectStore(UPLOAD_STORE, { keyPath: "id" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function listUploadedImages() {
  const db = await openUploadsDb();
  try {
    return (await idbRequest(db.transaction(UPLOAD_STORE, "readonly").objectStore(UPLOAD_STORE).getAll())) ?? [];
  } finally {
    db.close();
  }
}

async function putUploadedImage(record) {
  const db = await openUploadsDb();
  try {
    await idbRequest(db.transaction(UPLOAD_STORE, "readwrite").objectStore(UPLOAD_STORE).put(record));
  } finally {
    db.close();
  }
}

async function deleteUploadedImage(imageId) {
  const db = await openUploadsDb();
  try {
    await idbRequest(db.transaction(UPLOAD_STORE, "readwrite").objectStore(UPLOAD_STORE).delete(imageId));
  } finally {
    db.close();
  }
}

async function getUploadedImage(imageId) {
  const db = await openUploadsDb();
  try {
    return await idbRequest(db.transaction(UPLOAD_STORE, "readonly").objectStore(UPLOAD_STORE).get(imageId));
  } finally {
    db.close();
  }
}

function pickSourceDefaults(source) {
  return {
    cellSize: source.cellSize,
    depth: source.depth,
    dotScale: source.dotScale,
    dotColor: source.dotColor,
    background: source.background,
    refineDetail: source.refineDetail,
    refineLuma: source.refineLuma,
    refineContrast: source.refineContrast,
    refineScale: source.refineScale,
    skipLuma: source.skipLuma,
    skipChroma: source.skipChroma,
    sizeFloor: source.sizeFloor,
    toneGamma: source.toneGamma,
    depthScale: source.depthScale,
    stretchTone: source.stretchTone,
    invert: source.invert,
    minNeighbors: source.minNeighbors,
    minInk: source.minInk,
    keepAll: source.keepAll,
    softCurve: source.softCurve,
    frontCull: source.frontCull,
    backCull: source.backCull,
  };
}

async function persistUploadDefaults(source) {
  try {
    const record = await getUploadedImage(source.id);
    if (!record) return;
    record.defaults = pickSourceDefaults(source);
    await putUploadedImage(record);
  } catch (error) {
    console.warn("Could not persist image defaults", error);
  }
}

function registerUserSource(record) {
  const existing = userSources.get(record.id);
  if (existing?.path.startsWith("blob:")) URL.revokeObjectURL(existing.path);
  if (existing?.thumbPath?.startsWith("blob:")) URL.revokeObjectURL(existing.thumbPath);
  const defaults = record.defaults && typeof record.defaults === "object" ? record.defaults : {};
  userSources.set(record.id, {
    id: record.id,
    label: record.name,
    path: URL.createObjectURL(record.blob),
    thumbPath: record.thumbBlob ? URL.createObjectURL(record.thumbBlob) : null,
    uploaded: true,
    refineDetail: defaults.refineDetail !== false,
    ...defaults,
    hasDefaults: Boolean(record.defaults),
  });
}

function renderImageLibrary() {
  if (!imageOptions && !compactImageOptions) return;

  const addItem = (container, source, removable) => {
    const row = document.createElement("div");
    row.className = removable
      ? "light-controls__library-row"
      : "light-controls__library-row light-controls__library-row--solo";

    const button = document.createElement("button");
    button.type = "button";
    button.className = "light-controls__library-item";
    button.dataset.image = source.id;
    button.setAttribute("aria-label", source.label);
    button.title = source.label;
    button.setAttribute("aria-pressed", String(source.id === activeImageId));

    const thumb = document.createElement("img");
    thumb.className = "light-controls__library-thumb";
    thumb.alt = "";
    thumb.draggable = false;
    thumb.addEventListener("error", () => {
      thumb.classList.add("is-missing");
      thumb.removeAttribute("src");
    });

    const name = document.createElement("span");
    name.className = "light-controls__library-name";
    name.textContent = source.label;

    button.append(thumb, name);
    row.append(button);
    resolveThumbnailUrl(source)
      .then((url) => {
        if (!url) {
          thumb.classList.add("is-missing");
          return;
        }
        thumb.src = url;
        thumb.classList.remove("is-missing");
      })
      .catch(() => {
        if (source.optional) {
          button.remove();
          return;
        }
        thumb.classList.add("is-missing");
      });

    if (removable) {
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "light-controls__library-remove";
      remove.dataset.removeImage = source.id;
      remove.setAttribute("aria-label", `Remove ${source.label}`);
      remove.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.2 4.2 11.8 11.8M11.8 4.2 4.2 11.8" /></svg>';
      row.append(remove);
    }

    container.append(row);
  };

  const renderInto = (container, compact = false) => {
    if (!container) return;
    container.replaceChildren();
    Object.values(IMAGE_SOURCES).forEach((source) => {
      addItem(container, source, false);
    });
    userSources.forEach((source) => {
      addItem(container, source, !compact);
    });
  };

  renderInto(imageOptions);
  renderInto(compactImageOptions, true);
}

async function blobFromFile(file) {
  const bitmap = await createImageBitmap(file);
  const maxEdge = Math.max(bitmap.width, bitmap.height);
  if (maxEdge <= MAX_UPLOAD_EDGE && file.size <= 4 * 1024 * 1024) {
    bitmap.close();
    return file;
  }

  const scale = Math.min(1, MAX_UPLOAD_EDGE / maxEdge);
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) {
    bitmap.close();
    throw new Error("Could not read image");
  }
  context.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();

  const type = file.type === "image/png" ? "image/png" : "image/jpeg";
  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob(
      (result) => (result ? resolve(result) : reject(new Error("Could not encode image"))),
      type,
      0.92,
    );
  });
  return blob;
}

function displayNameFromFile(file) {
  return file.name.replace(/\.[^.]+$/, "").trim() || "Untitled";
}

function renderThumbnailCanvas(sampled) {
  const canvas = document.createElement("canvas");
  canvas.width = THUMBNAIL_SIZE;
  canvas.height = THUMBNAIL_SIZE;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Could not create thumbnail canvas");

  context.fillStyle = PAGE_CREAM;
  context.fillRect(0, 0, THUMBNAIL_SIZE, THUMBNAIL_SIZE);

  if (!sampled.positions.length) return canvas;

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let index = 0; index < sampled.positions.length; index += 3) {
    const x = sampled.positions[index];
    const y = sampled.positions[index + 1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }

  const width = Math.max(maxX - minX, 0.001);
  const height = Math.max(maxY - minY, 0.001);
  const scale = Math.min(
    (THUMBNAIL_SIZE - THUMBNAIL_PADDING * 2) / width,
    (THUMBNAIL_SIZE - THUMBNAIL_PADDING * 2) / height,
  );
  const offsetX = (THUMBNAIL_SIZE - width * scale) * 0.5;
  const offsetY = (THUMBNAIL_SIZE - height * scale) * 0.5;

  context.fillStyle = `#${COLORS.blue.getHexString()}`;
  for (let index = 0, sizeIndex = 0; index < sampled.positions.length; index += 3, sizeIndex += 1) {
    const x = sampled.positions[index];
    const y = sampled.positions[index + 1];
    const radius = Math.max(0.95, sampled.sizes[sizeIndex] * scale * 0.34);
    const px = offsetX + (x - minX) * scale;
    const py = offsetY + (maxY - y) * scale;
    context.beginPath();
    context.arc(px, py, radius, 0, Math.PI * 2);
    context.fill();
  }

  return canvas;
}

function canvasToBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("Could not encode thumbnail"))),
      "image/png",
    );
  });
}

async function createReliefThumbnailBlob(source, image) {
  const defaults = sourceSampleDefaults(source);
  const sampled = sampleImage(image, Math.max(defaults["cell-size"], THUMBNAIL_MIN_CELL), defaults.depth, {
    refineDetail: false,
    refineLuma: defaults["refine-luma"],
    refineContrast: defaults["refine-contrast"],
    invert: defaults.invert === true,
    skipLuma: defaults["skip-luma"],
    skipChroma: defaults["skip-chroma"],
    sampleScale: THUMBNAIL_SAMPLE_SCALE,
    refineScale: defaults["refine-scale"],
    sizeFloor: defaults["size-floor"],
    toneGamma: defaults["tone-gamma"],
    minInk: defaults["min-ink"],
    softCurve: defaults["soft-curve"] === true,
    keepAll: defaults["keep-all"] === true,
    depthScale: defaults["depth-scale"],
    minNeighbors: defaults["min-neighbors"],
    stretchTone: defaults["stretch-tone"],
    frontCull: defaults["front-cull"],
    backCull: defaults["back-cull"],
  });
  const canvas = renderThumbnailCanvas(sampled);
  return canvasToBlob(canvas);
}

async function resolveThumbnailUrl(source) {
  if (!source) return null;

  const cachedUrl = thumbnailUrlCache.get(source.id);
  if (cachedUrl) return cachedUrl;

  let pending = thumbnailPromiseCache.get(source.id);
  if (!pending) {
    pending = loadImage(source.path)
      .then((image) => createReliefThumbnailBlob(source, image))
      .then((blob) => {
        const url = URL.createObjectURL(blob);
        thumbnailUrlCache.set(source.id, url);
        if (source.uploaded) {
          source.thumbPath = url;
        }
        return url;
      })
      .finally(() => {
        thumbnailPromiseCache.delete(source.id);
      });
    thumbnailPromiseCache.set(source.id, pending);
  }

  return pending;
}

async function handleImageUpload(file) {
  if (!file || !file.type.startsWith("image/")) {
    window.alert("Choose a PNG, JPEG, WebP, or GIF image.");
    return;
  }

  const blob = await blobFromFile(file);
  const tempPath = URL.createObjectURL(blob);
  const tempSource = {
    id: `upload-${crypto.randomUUID()}`,
    label: displayNameFromFile(file),
    path: tempPath,
    uploaded: true,
  };

  let thumbBlob = null;
  let defaults = null;
  try {
    const image = await loadImage(tempPath);
    defaults = analyzeImageDefaults(image);
    Object.assign(tempSource, defaults);
    thumbBlob = await createReliefThumbnailBlob(tempSource, image);
  } finally {
    URL.revokeObjectURL(tempPath);
  }

  const record = {
    id: tempSource.id,
    name: tempSource.label,
    createdAt: Date.now(),
    blob,
    thumbBlob,
    defaults,
  };

  try {
    await putUploadedImage(record);
  } catch (error) {
    console.warn("Could not persist uploaded image", error);
  }

  registerUserSource(record);
  renderImageLibrary();
  loadSource(record.id);
}

async function removeUserSource(imageId) {
  const source = userSources.get(imageId);
  if (!source) return;

  if (source.path.startsWith("blob:")) URL.revokeObjectURL(source.path);
  if (source.thumbPath?.startsWith("blob:")) URL.revokeObjectURL(source.thumbPath);
  userSources.delete(imageId);
  imageCache.delete(imageId);
  clearSavedSettings(imageId);

  try {
    await deleteUploadedImage(imageId);
  } catch (error) {
    console.warn("Could not delete uploaded image", error);
  }

  renderImageLibrary();
  if (activeImageId === imageId) {
    activeImageId = null;
    loadSource(DEFAULT_IMAGE);
    return;
  }
  setActiveImageOption(activeImageId);
}

async function hydrateUploadedImages() {
  try {
    const records = await listUploadedImages();
    records
      .sort((left, right) => (left.createdAt ?? 0) - (right.createdAt ?? 0))
      .forEach((record) => {
        if (record?.id && record.blob) registerUserSource(record);
      });
  } catch (error) {
    console.warn("Could not restore uploaded images", error);
  }
  renderImageLibrary();
}

function controlValue(name) {
  const input = reliefControls?.querySelector(`[name="${name}"]`);
  return Number(input?.value ?? RELIEF_DEFAULTS[name]);
}

function controlChecked(name, fallback = false) {
  const input = reliefControls?.querySelector(`[name="${name}"]`);
  return input ? input.checked : fallback;
}

function sourceSampleDefaults(source) {
  const invert = source?.invert === true;
  return {
    "cell-size": source?.cellSize ?? RELIEF_DEFAULTS["cell-size"],
    depth: source?.depth ?? RELIEF_DEFAULTS.depth,
    "dot-scale": source?.dotScale ?? RELIEF_DEFAULTS["dot-scale"],
    "refine-luma": source?.refineLuma ?? 0.4,
    "refine-contrast": source?.refineContrast ?? RELIEF_DEFAULTS["refine-contrast"],
    "refine-scale": source?.refineScale ?? RELIEF_DEFAULTS["refine-scale"],
    "skip-luma": source?.skipLuma ?? (invert ? 0.06 : 0.97),
    "skip-chroma": source?.skipChroma ?? (invert ? 0.05 : RELIEF_DEFAULTS["skip-chroma"]),
    "size-floor": source?.sizeFloor ?? 0.34,
    "tone-gamma": source?.toneGamma ?? 1.08,
    "depth-scale": source?.depthScale ?? 1,
    "stretch-tone": source?.stretchTone !== false,
    "refine-detail": source?.refineDetail === true,
    invert,
    "min-neighbors": source?.minNeighbors ?? 0,
    "min-ink": source?.minInk ?? RELIEF_DEFAULTS["min-ink"],
    "keep-all": source?.keepAll === true,
    "fill-paper": source?.fillPaper === true,
    "soft-curve": source?.softCurve === true,
    "front-cull": source?.frontCull ?? RELIEF_DEFAULTS["front-cull"],
    "back-cull": source?.backCull ?? RELIEF_DEFAULTS["back-cull"],
    orbit: source?.orbit === true,
    "show-metrics": RELIEF_DEFAULTS["show-metrics"],
    "dot-color": source?.dotColor ?? RELIEF_DEFAULTS["dot-color"],
    background: source?.background ?? RELIEF_DEFAULTS.background,
    "export-duration": VIDEO_EXPORT.duration,
    "export-fps": VIDEO_EXPORT.fps,
    "export-format": VIDEO_EXPORT.format,
    "export-size": "square",
    "snap-blue": true,
  };
}

function settingsForImage(source) {
  const defaults = sourceSampleDefaults(source);
  return {
    ...defaults,
    ...savedSettingsFor(source?.id),
    orbit: source?.orbit === true,
  };
}

function readCurrentSettings() {
  const settings = {};
  reliefControls?.querySelectorAll("input[name]").forEach((input) => {
    if (input.type === "checkbox") {
      settings[input.name] = input.checked;
      return;
    }
    if (input.type === "radio") {
      if (input.checked) settings[input.name] = input.value;
      return;
    }
    if (input.type === "color") {
      settings[input.name] = input.value;
      return;
    }
    settings[input.name] = Number(input.value);
  });
  return settings;
}

function controlText(name, fallback = "") {
  const checked = reliefControls?.querySelector(`[name="${name}"]:checked`);
  if (checked) return checked.value;
  const input = reliefControls?.querySelector(`[name="${name}"]`);
  return input?.value ?? fallback;
}

function controlHex(name, fallback) {
  const value = reliefControls?.querySelector(`[name="${name}"]`)?.value;
  return /^#[0-9a-fA-F]{6}$/.test(value ?? "") ? value : fallback;
}

function hexToRgb(hex) {
  const value = hex.replace("#", "");
  return {
    r: Number.parseInt(value.slice(0, 2), 16),
    g: Number.parseInt(value.slice(2, 4), 16),
    b: Number.parseInt(value.slice(4, 6), 16),
  };
}

function applyDotColor() {
  const hex = controlHex("dot-color", RELIEF_DEFAULTS["dot-color"]);
  pointMaterial.uniforms.uColor.value = new THREE.Color(hex).convertLinearToSRGB();
}

function applyBackground() {
  const hex = controlHex("background", RELIEF_DEFAULTS.background);
  document.querySelector(".shell")?.style.setProperty("background", hex);
}

function applyMetricsVisibility() {
  if (performancePanel) {
    performancePanel.hidden = !controlChecked("show-metrics", false);
  }
}

function normalizeHex(hex) {
  return (hex ?? "").trim().toLowerCase();
}

function syncColorPresets() {
  const ink = normalizeHex(controlHex("dot-color", RELIEF_DEFAULTS["dot-color"]));
  const fill = normalizeHex(controlHex("background", RELIEF_DEFAULTS.background));
  reliefControls?.querySelectorAll(".light-controls__preset").forEach((button) => {
    const selected =
      normalizeHex(button.dataset.ink) === ink && normalizeHex(button.dataset.fill) === fill;
    button.setAttribute("aria-selected", String(selected));
  });
}

function applyPair(ink, fill) {
  const dotInput = reliefControls?.querySelector('[name="dot-color"]');
  const backgroundInput = reliefControls?.querySelector('[name="background"]');
  if (dotInput) dotInput.value = ink;
  if (backgroundInput) backgroundInput.value = fill;
  applyDotColor();
  applyBackground();
  applyMetricsVisibility();
  syncColorPresets();
  persistActiveSettings();
}

function swapDotAndBackground() {
  const ink = controlHex("dot-color", RELIEF_DEFAULTS["dot-color"]);
  const fill = controlHex("background", RELIEF_DEFAULTS.background);
  applyPair(fill, ink);
}

function syncRefineControls() {
  const enabled = controlChecked("refine-detail", true);
  ["refine-luma", "refine-contrast", "refine-scale"].forEach((name) => {
    const input = reliefControls?.querySelector(`[name="${name}"]`);
    const label = input?.closest("label");
    if (input) input.disabled = !enabled;
    label?.classList.toggle("is-disabled", !enabled);
  });
}

function applyReliefSettings(settings) {
  Object.entries(settings).forEach(([name, value]) => {
    const inputs = reliefControls?.querySelectorAll(`[name="${name}"]`);
    if (!inputs?.length) return;
    inputs.forEach((input) => {
      if (input.type === "checkbox") {
        input.checked = Boolean(value);
        return;
      }
      if (input.type === "radio") {
        input.checked = input.value === String(value);
        return;
      }
      input.value = String(value);
    });
  });
  syncDepthRange();
  applyDotColor();
  applyBackground();
  syncColorPresets();
  syncRefineControls();
  updateControlLabels();
}

// The rotate button on the canvas mirrors View > Motion > Orbit.
const orbitToggle = document.querySelector("[data-toggle-orbit]");
function syncOrbitToggle() {
  if (!orbitToggle) return;
  const on = controlChecked("orbit");
  orbitToggle.setAttribute("aria-pressed", String(on));
  const label = on ? "Stop rotating" : "Rotate";
  orbitToggle.setAttribute("aria-label", label);
  orbitToggle.title = label;
  const text = orbitToggle.querySelector("[data-orbit-label]");
  if (text) text.textContent = on ? "Pause" : "Rotate";
}
orbitToggle?.addEventListener("click", () => {
  const input = reliefControls?.querySelector('[name="orbit"]');
  if (!input) return;
  input.checked = !input.checked;
  input.dispatchEvent(new Event("change", { bubbles: true }));
  input.dispatchEvent(new Event("input", { bubbles: true }));
});

function updateControlLabels() {
  syncOrbitToggle();
  reliefControls?.querySelectorAll("[data-relief-value]").forEach((output) => {
    const name = output.dataset.reliefValue;
    const value = controlValue(name);
    if (name === "cell-size") {
      output.value = `${Math.round(value)} px`;
      return;
    }
    if (name === "min-neighbors" || name === "export-fps") {
      output.value = String(Math.round(value));
      return;
    }
    if (name === "export-duration") {
      output.value = `${Math.round(value)} s`;
      return;
    }
    if (name === "orbit-swing") {
      output.value = `${Math.round(value)}°`;
      return;
    }
    if (name === "skip-chroma" || name === "min-ink") {
      output.value = value.toFixed(3);
      return;
    }
    if (
      name === "skip-luma" ||
      name === "refine-luma" ||
      name === "refine-contrast" ||
      name === "refine-scale" ||
      name === "size-floor" ||
      name === "tone-gamma" ||
      name === "front-cull" ||
      name === "back-cull"
    ) {
      output.value = value.toFixed(2);
      return;
    }
    output.value = value.toFixed(1);
  });
  syncExportFormatUi();
}

function syncDepthRange(changedName) {
  const frontInput = reliefControls?.querySelector('[name="front-cull"]');
  const backInput = reliefControls?.querySelector('[name="back-cull"]');
  if (!frontInput || !backInput) return;

  const step = 0.01;
  let front = Number(frontInput.value);
  let back = Number(backInput.value);
  if (front > back - step) {
    if (changedName === "back-cull") back = Math.min(1, front + step);
    else front = Math.max(0, back - step);
  }

  frontInput.value = front.toFixed(2);
  backInput.value = back.toFixed(2);
  frontInput.max = Math.max(0, back - step).toFixed(2);
  backInput.min = Math.min(1, front + step).toFixed(2);
}

function syncExportFormatUi() {
  const still = selectedExportFormat().still === true;
  if (reliefControls) reliefControls.dataset.exportKind = still ? "still" : "video";
  if (exportLabel) exportLabel.textContent = still ? "Export PNG" : "Export video";
  exportVideoButton?.setAttribute(
    "title",
    still
      ? "Still of the current view"
      : "Loop at the current view size",
  );
}

function reliefCenterZ(positions) {
  if (!positions?.length) {
    return -0.5 * controlValue("depth") * controlValue("depth-scale");
  }
  let min = Infinity;
  let max = -Infinity;
  for (let index = 2; index < positions.length; index += 3) {
    const z = positions[index];
    if (z < min) min = z;
    if (z > max) max = z;
  }
  return (min + max) * 0.5;
}

function updateOrbitTarget(positions) {
  controls.target.set(0, 0, reliefCenterZ(positions));
}

function disposePoints() {
  if (!points) return;
  field.remove(points);
  points.geometry.dispose();
  points = null;
}

// Set while exporting a size shorter than the viewer, so the export gets its
// own, proportionally coarser field (see exportCellScale).
let exportCellScale = 1;

function responsiveCellSize(baseCellSize) {
  const shortestEdge = Math.min(sceneElement?.clientWidth ?? 0, sceneElement?.clientHeight ?? 0);
  if (!shortestEdge || shortestEdge >= 1080) return baseCellSize;
  const amount = 1 - THREE.MathUtils.clamp((shortestEdge - 440) / 640, 0, 1);
  return baseCellSize * THREE.MathUtils.lerp(1, 3, amount);
}

function rebuildField() {
  if (!sourceImage) return;

  const cellSize = responsiveCellSize(controlValue("cell-size")) * exportCellScale;
  const depth = controlValue("depth");
  const source = getSource(activeImageId);
  const sampled = sampleImage(sourceImage, cellSize, depth, {
    refineDetail: controlChecked("refine-detail", source?.refineDetail === true),
    refineLuma: controlValue("refine-luma"),
    refineContrast: controlValue("refine-contrast"),
    invert: controlChecked("invert", source?.invert === true),
    skipLuma: controlValue("skip-luma"),
    skipChroma: controlValue("skip-chroma"),
    sampleScale: source?.sampleScale,
    refineScale: controlValue("refine-scale"),
    sizeFloor: controlValue("size-floor"),
    toneGamma: controlValue("tone-gamma"),
    minInk: controlValue("min-ink"),
    softCurve: controlChecked("soft-curve", source?.softCurve === true),
    keepAll: controlChecked("keep-all", source?.keepAll === true),
    fillPaper: controlChecked("fill-paper", source?.fillPaper === true),
    depthScale: controlValue("depth-scale"),
    minNeighbors: controlValue("min-neighbors"),
    stretchTone: controlChecked("stretch-tone", true),
    frontCull: controlValue("front-cull"),
    backCull: controlValue("back-cull"),
    flatHalftone: source?.flatHalftone === true,
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(sampled.positions, 3));
  geometry.setAttribute("aSize", new THREE.Float32BufferAttribute(sampled.sizes, 1));

  disposePoints();
  points = new THREE.Points(geometry, pointMaterial);
  field.add(points);
  updateOrbitTarget(sampled.positions);

  pointCount = sampled.positions.length / 3;
  gridLabel = `${sampled.columns} × ${sampled.rows}`;
  pointMaterial.uniforms.uDotScale.value = controlValue("dot-scale");
  updateControlLabels();
}

function setRenderSize(width, height, pixelRatio, updateStyle = true) {
  const aspect = width / Math.max(height, 1);
  const halfH = VIEW_HEIGHT * 0.5;
  camera.left = -halfH * aspect;
  camera.right = halfH * aspect;
  camera.top = halfH;
  camera.bottom = -halfH;
  camera.updateProjectionMatrix();
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(width, height, updateStyle);
  pointMaterial.uniforms.uPixelRatio.value = pixelRatio;
  pointMaterial.uniforms.uViewportHeight.value = height / VIEW_HEIGHT;
  pointMaterial.uniforms.uZoom.value = camera.zoom;
}

let reliefPanelAnimating = false;

function updateSize() {
  if (isExportingVideo) return;
  setRenderSize(
    sceneElement.clientWidth,
    sceneElement.clientHeight,
    Math.min(window.devicePixelRatio, 2),
  );
  if (sourceImage && !reliefPanelAnimating) rebuildField();
}

function updateMetrics(delta) {
  fpsFrameCount += 1;
  fpsElapsed += delta;
  if (fpsElapsed >= 0.45) {
    displayedFps = Math.round(fpsFrameCount / fpsElapsed);
    fpsFrameCount = 0;
    fpsElapsed = 0;
  }

  if (metricPoints) metricPoints.textContent = pointFormatter.format(pointCount);
  if (metricGrid) metricGrid.textContent = gridLabel;
  if (metricRotation) {
    const degrees = Math.round((orbitAzimuth() * 180) / Math.PI);
    if (displayedRotation !== degrees) {
      displayedRotation = degrees;
      metricRotation.textContent = `${degrees}°`;
    }
  }
  if (metricFps) metricFps.textContent = displayedFps ? String(displayedFps) : "—";
}

function orbitAzimuth() {
  return Math.atan2(camera.position.x - controls.target.x, camera.position.z - controls.target.z);
}

function wrapFaceAngle(theta) {
  const tau = Math.PI * 2;
  const normalized = ((theta % tau) + tau) % tau;
  return normalized > Math.PI * 1.5 || normalized < Math.PI * 0.5 ? 0 : Math.PI;
}

function easeInOutSine(amount) {
  return 0.5 - 0.5 * Math.cos(Math.PI * amount);
}

function setOrbitAzimuth(theta) {
  const offsetX = camera.position.x - controls.target.x;
  const offsetZ = camera.position.z - controls.target.z;
  const radius = Math.hypot(offsetX, offsetZ);
  camera.position.x = controls.target.x + Math.sin(theta) * radius;
  camera.position.z = controls.target.z + Math.cos(theta) * radius;
  camera.lookAt(controls.target);
}

function orbitCycleDuration() {
  return ORBIT_EASE.holdSeconds * 2 + ORBIT_EASE.halfTurnSeconds * 2;
}

// How far the orbit turns from the front, in radians. 180° (the default) is
// the half turn to the back and round again. Anything less rocks side to side
// instead, which keeps the drawing from going edge-on, where its dots crowd
// together and most of the colour disappears.
function orbitSwing() {
  return THREE.MathUtils.degToRad(THREE.MathUtils.clamp(controlValue("orbit-swing"), 5, 180));
}

function orbitIsRocking() {
  return orbitSwing() < Math.PI - 1e-3;
}

function orbitAzimuthAt(time) {
  const cycle = orbitCycleDuration();
  const elapsed = ((time % cycle) + cycle) % cycle;
  if (orbitIsRocking()) {
    // Starts face-on, out to one side, back through the front to the other
    // side, and home: one seamless loop per cycle.
    return orbitDirection * orbitSwing() * Math.sin((2 * Math.PI * elapsed) / cycle);
  }
  const hold = ORBIT_EASE.holdSeconds;
  const move = ORBIT_EASE.halfTurnSeconds;
  if (elapsed < hold) return 0;
  if (elapsed < hold + move) {
    return orbitDirection * Math.PI * easeInOutSine((elapsed - hold) / move);
  }
  if (elapsed < hold * 2 + move) return orbitDirection * Math.PI;
  return orbitDirection * Math.PI * (1 + easeInOutSine((elapsed - hold * 2 - move) / move));
}

function syncOrbitFromCamera() {
  const theta = orbitAzimuth();
  const toFront = Math.abs(Math.atan2(Math.sin(theta), Math.cos(theta)));
  const toBack = Math.abs(Math.atan2(Math.sin(theta - Math.PI), Math.cos(theta - Math.PI)));
  if (toFront < 0.12 || toBack < 0.12) {
    orbitFrom = toFront <= toBack ? 0 : Math.PI;
    orbitTo = orbitFrom + orbitDirection * Math.PI;
    orbitMode = "hold";
    orbitHoldRemaining = ORBIT_EASE.holdSeconds;
    setOrbitAzimuth(orbitFrom);
    return;
  }

  orbitFrom = theta;
  orbitTo = orbitFrom + orbitDirection * Math.PI;
  orbitMode = "move";
  orbitMoveElapsed = 0;
}

let orbitRockTime = 0;

function updateDrivenOrbit(delta) {
  if (!controlChecked("orbit", orbitEnabled) || userOrbiting || isExportingVideo) return;

  if (orbitIsRocking()) {
    orbitRockTime += delta;
    setOrbitAzimuth(orbitAzimuthAt(orbitRockTime));
    return;
  }

  if (orbitMode === "hold") {
    setOrbitAzimuth(orbitFrom);
    orbitHoldRemaining -= delta;
    if (orbitHoldRemaining > 0) return;
    orbitMode = "move";
    orbitMoveElapsed = 0;
    orbitTo = orbitFrom + orbitDirection * Math.PI;
    return;
  }

  orbitMoveElapsed += delta;
  const amount = Math.min(orbitMoveElapsed / ORBIT_EASE.halfTurnSeconds, 1);
  setOrbitAzimuth(orbitFrom + (orbitTo - orbitFrom) * easeInOutSine(amount));
  if (amount < 1) return;

  orbitFrom = wrapFaceAngle(orbitTo);
  orbitTo = orbitFrom + orbitDirection * Math.PI;
  orbitMode = "hold";
  orbitHoldRemaining = ORBIT_EASE.holdSeconds;
  setOrbitAzimuth(orbitFrom);
}

function easedOrbitAngles(frameCount) {
  const cycle = orbitCycleDuration();
  const angles = new Float64Array(frameCount);
  for (let frame = 0; frame < frameCount; frame += 1) {
    angles[frame] = orbitAzimuthAt((frame / frameCount) * cycle);
  }
  return angles;
}

function applyExportCamera(frame, startOffset, orbitAngles, xzRadius) {
  if (orbitAngles) {
    camera.position.set(
      controls.target.x + Math.sin(orbitAngles[frame]) * xzRadius,
      controls.target.y + startOffset.y,
      controls.target.z + Math.cos(orbitAngles[frame]) * xzRadius,
    );
  } else {
    camera.position.copy(controls.target).add(startOffset);
  }
  camera.lookAt(controls.target);
  camera.updateMatrixWorld();
}

function renderView() {
  renderer.render(scene, camera);
}

function animate() {
  const delta = Math.min(clock.getDelta(), 0.05);
  controls.update();
  updateDrivenOrbit(delta);
  pointMaterial.uniforms.uZoom.value = camera.zoom;
  renderView();
  updateMetrics(delta);
}

function loadImage(path) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`Could not load ${path}`));
    image.src = path;
  });
}

function setActiveImageOption(imageId) {
  document.querySelectorAll(".light-controls__library-item[data-image]").forEach((button) => {
    button.setAttribute("aria-pressed", String(button.dataset.image === imageId));
  });
}

function presentImage(image, imageId) {
  activeImageId = imageId;
  sourceImage = image;
  setActiveImageOption(imageId);
  rememberActiveImage(imageId);
  const source = getSource(imageId);
  if (source?.uploaded && !source.hasDefaults) {
    Object.assign(source, analyzeImageDefaults(image), { hasDefaults: true });
    persistUploadDefaults(source);
  }
  applyReliefSettings(settingsForImage(source));
  rebuildField();
  loadingElement.classList.remove("is-error");
  loadingElement.classList.add("is-hidden");
  renderer.setAnimationLoop(animate);
}

function loadSource(imageId) {
  const source = getSource(imageId);
  if (!source || imageId === activeImageId) return;

  const token = ++loadToken;
  setActiveImageOption(imageId);
  loadingElement.classList.remove("is-hidden", "is-error");

  const cached = imageCache.get(imageId);
  if (cached) {
    presentImage(cached, imageId);
    return;
  }

  loadImage(source.path)
    .then((image) => {
      if (token !== loadToken) return;
      imageCache.set(imageId, image);
      presentImage(image, imageId);
    })
    .catch((error) => {
      if (token !== loadToken) return;
      activeImageId = null;
      if (source.optional) {
        delete IMAGE_SOURCES[imageId];
        renderImageLibrary();
        loadSource(FALLBACK_IMAGE);
        return;
      }
      console.error(error);
      loadingElement.classList.add("is-error");
      loadingElement.classList.remove("is-hidden");
    });
}

function handleImageLibraryClick(event) {
  const remove = event.target.closest("[data-remove-image]");
  if (remove) {
    event.preventDefault();
    removeUserSource(remove.dataset.removeImage);
    return;
  }

  const button = event.target.closest("[data-image]");
  if (!button) return;
  loadSource(button.dataset.image);
}

imageOptions?.addEventListener("click", handleImageLibraryClick);
compactImageOptions?.addEventListener("click", handleImageLibraryClick);

uploadImageButton?.addEventListener("click", () => {
  uploadImageInput?.click();
});

uploadImageInput?.addEventListener("change", () => {
  const file = uploadImageInput.files?.[0];
  uploadImageInput.value = "";
  if (file) handleImageUpload(file);
});

reliefControls?.addEventListener("input", (event) => {
  const name = event.target?.getAttribute("name") ?? document.activeElement?.getAttribute("name");
  if (name === "refine-detail") syncRefineControls();
  if (name === "front-cull" || name === "back-cull") syncDepthRange(name);
  if (name === "dot-scale") {
    pointMaterial.uniforms.uDotScale.value = controlValue("dot-scale");
    updateControlLabels();
    persistActiveSettings();
    return;
  }
  if (name === "dot-color") {
    applyDotColor();
    syncColorPresets();
    persistActiveSettings();
    return;
  }
  if (name === "background") {
    applyBackground();
    syncColorPresets();
    persistActiveSettings();
    return;
  }
  if (
    name === "orbit" ||
    name === "orbit-swing" ||
    name === "show-metrics" ||
    name === "export-duration" ||
    name === "export-fps" ||
    name === "export-format" ||
    name === "export-size" ||
    name === "snap-blue"
  ) {
    if (name === "show-metrics") applyMetricsVisibility();
    updateControlLabels();
    persistActiveSettings();
    return;
  }
  rebuildField();
  persistActiveSettings();
});

reliefControls?.querySelector("[data-swap-colors]")?.addEventListener("click", () => {
  swapDotAndBackground();
});

reliefControls?.querySelector(".light-controls__presets")?.addEventListener("click", (event) => {
  const preset = event.target.closest(".light-controls__preset");
  if (!preset?.dataset.ink || !preset.dataset.fill) return;
  applyPair(preset.dataset.ink, preset.dataset.fill);
});

function setSettingsTab(tabId) {
  reliefControls?.querySelectorAll("[data-settings-tab]").forEach((tab) => {
    const selected = tab.dataset.settingsTab === tabId;
    tab.setAttribute("aria-selected", String(selected));
  });
  reliefControls?.querySelectorAll("[data-settings-panel]").forEach((panel) => {
    const active = panel.dataset.settingsPanel === tabId;
    panel.classList.toggle("is-active", active);
    panel.hidden = !active;
  });
  window.requestAnimationFrame(updateReliefScrollHint);
}

reliefControls?.querySelector("[role='tablist']")?.addEventListener("click", (event) => {
  const tab = event.target.closest("[data-settings-tab]");
  if (!tab) return;
  setSettingsTab(tab.dataset.settingsTab);
});

const RELIEF_PANEL = {
  closedWidth: 0,
  openWidth: 248,
  openMs: 360,
  closeMs: 280,
};
const mobileReliefPanel = window.matchMedia("(max-width: 640px)");

function reliefPanelOpenWidth() {
  return mobileReliefPanel.matches
    ? Math.max(0, document.documentElement.clientWidth - 16)
    : RELIEF_PANEL.openWidth;
}

const reliefToggle = document.querySelector("[data-toggle-relief]");
const reliefStack = reliefControls?.querySelector(".light-controls__stack");
const reliefSheet = reliefControls?.querySelector(".light-controls__sheet");
let reliefPanelAnimation = null;
let reliefSheetAnimation = null;
let reliefPanelGeneration = 0;
let reliefPanelOpen = Boolean(reliefControls?.classList.contains("is-open"));

function activeSettingsPanel() {
  return reliefControls?.querySelector(".light-controls__panel.is-active") ?? null;
}

function updateReliefScrollHint() {
  const panel = activeSettingsPanel();
  if (!reliefControls || !panel || !reliefPanelOpen) {
    reliefControls?.classList.remove("has-scroll-overflow", "is-scrolled-end");
    return;
  }
  const hasOverflow = panel.scrollHeight - panel.clientHeight > 2;
  const isAtEnd = panel.scrollTop + panel.clientHeight >= panel.scrollHeight - 2;
  reliefControls.classList.toggle("has-scroll-overflow", hasOverflow);
  reliefControls.classList.toggle("is-scrolled-end", !hasOverflow || isAtEnd);
}

reliefSheet?.addEventListener("scroll", updateReliefScrollHint, { passive: true });
window.addEventListener("resize", updateReliefScrollHint, { passive: true });
reliefControls?.querySelectorAll(".light-controls__panel").forEach((panel) => {
  panel.addEventListener("scroll", updateReliefScrollHint, { passive: true });
});

function settleReliefPanel(open, width, height) {
  reliefControls.classList.toggle("is-revealed", open);
  reliefControls.inert = !open;
  reliefControls.setAttribute("aria-hidden", String(!open));
  reliefControls.style.width = `${width}px`;
  reliefControls.style.height = open ? "auto" : `${height}px`;
  reliefControls.style.transform = "";
  reliefControls.style.willChange = "auto";
  if (reliefSheet) {
    reliefSheet.style.opacity = "";
  }
  if (compactImageOptions) compactImageOptions.hidden = open;
  reliefPanelAnimating = false;
  updateSize();
  window.requestAnimationFrame(updateReliefScrollHint);
}

function lockReliefPanelSize(rect) {
  reliefControls.style.width = `${rect.width}px`;
  reliefControls.style.height = `${rect.height}px`;
}

function finishAnimation(holder) {
  return holder.finished.catch(() => {}).then(() => {
    holder.cancel();
  });
}

function animateReliefShell(from, toWidth, toHeight, open) {
  const fixedMobileWidth = mobileReliefPanel.matches
    ? (open ? toWidth : from.width)
    : null;
  const fromWidth = fixedMobileWidth ?? from.width;
  const animatedWidth = fixedMobileWidth ?? toWidth;
  lockReliefPanelSize({ width: fromWidth, height: from.height });
  reliefControls.style.willChange = "width, height";
  const animation = reliefControls.animate(
    [
      {
        width: `${fromWidth}px`,
        height: `${from.height}px`,
      },
      {
        width: `${animatedWidth}px`,
        height: `${toHeight}px`,
      },
    ],
    {
      duration: open ? RELIEF_PANEL.openMs : RELIEF_PANEL.closeMs,
      easing: "cubic-bezier(0.16, 1, 0.3, 1)",
      fill: "forwards",
    },
  );
  reliefPanelAnimation = animation;
  return finishAnimation(animation).then(() => {
    if (reliefPanelAnimation === animation) reliefPanelAnimation = null;
  });
}

function animateReliefSheet(open, fromOpacity) {
  if (!reliefSheet) return Promise.resolve();
  const animation = reliefSheet.animate(
    [
      { opacity: fromOpacity },
      { opacity: open ? 1 : 0 },
    ],
    {
      duration: open ? RELIEF_PANEL.openMs : RELIEF_PANEL.closeMs,
      easing: "cubic-bezier(0.16, 1, 0.3, 1)",
      fill: "forwards",
    },
  );
  reliefSheetAnimation = animation;
  return finishAnimation(animation).then(() => {
    if (reliefSheetAnimation === animation) reliefSheetAnimation = null;
  });
}

async function animateReliefPanel(open) {
  if (!reliefControls || !reliefStack) return;
  const generation = ++reliefPanelGeneration;
  const sheetStyle = reliefSheet ? getComputedStyle(reliefSheet) : null;
  const fromOpacity = sheetStyle ? Number(sheetStyle.opacity) : 0;
  reliefPanelAnimating = true;
  reliefPanelAnimation?.cancel();
  reliefSheetAnimation?.cancel();
  reliefToggle?.setAttribute("aria-expanded", String(open));
  reliefToggle?.setAttribute("aria-label", open ? "Minimize" : "Settings");
  reliefControls.inert = !open;
  reliefControls.setAttribute("aria-hidden", String(!open));
  if (compactImageOptions) compactImageOptions.hidden = open;

  const from = reliefControls.getBoundingClientRect();
  lockReliefPanelSize(from);
  reliefControls.classList.toggle("is-open", open);

  const toWidth = open ? reliefPanelOpenWidth() : RELIEF_PANEL.closedWidth;
  const toHeight = open ? (reliefSheet?.scrollHeight ?? reliefStack.scrollHeight) : 0;

  if (prefersReducedMotion.matches) {
    settleReliefPanel(open, toWidth, toHeight);
    return;
  }

  await Promise.all([
    animateReliefShell(from, toWidth, toHeight, open),
    animateReliefSheet(open, fromOpacity),
  ]);
  if (generation !== reliefPanelGeneration) return;
  settleReliefPanel(open, toWidth, toHeight);
}

reliefToggle?.addEventListener("click", () => {
  reliefPanelOpen = !reliefPanelOpen;
  animateReliefPanel(reliefPanelOpen);
});

reliefControls?.querySelector("[data-reset-relief]")?.addEventListener("click", () => {
  clearSavedSettings(activeImageId);
  applyReliefSettings(sourceSampleDefaults(getSource(activeImageId)));
  rebuildField();
});

function downloadBlob(blob, filename) {
  const href = URL.createObjectURL(blob);
  const download = document.createElement("a");
  download.download = filename;
  download.href = href;
  download.click();
  window.setTimeout(() => URL.revokeObjectURL(href), 1500);
}

function renderExportFrame() {
  renderView(true);
}

function flattenExportFrame(context, width, height) {
  if (!controlChecked("snap-blue", true)) return;
  const ink = hexToRgb(controlHex("dot-color", RELIEF_DEFAULTS["dot-color"]));
  const fill = hexToRgb(controlHex("background", RELIEF_DEFAULTS.background));
  const stripHeight = Math.max(1, Math.min(height, Math.floor(4_000_000 / Math.max(width, 1))));
  for (let y = 0; y < height; y += stripHeight) {
    const rows = Math.min(stripHeight, height - y);
    const image = context.getImageData(0, y, width, rows);
    const data = image.data;
    for (let index = 0; index < data.length; index += 4) {
      const red = data[index] - fill.r;
      const green = data[index + 1] - fill.g;
      const blue = data[index + 2] - fill.b;
      const nearFill = red * red + green * green + blue * blue < 1600;
      const swatch = nearFill ? fill : ink;
      data[index] = swatch.r;
      data[index + 1] = swatch.g;
      data[index + 2] = swatch.b;
      data[index + 3] = 255;
    }
    context.putImageData(image, 0, y);
  }
}

function evenSize(value) {
  return Math.max(2, Math.round(value / 2) * 2);
}

function selectedExportFormat() {
  const id = controlText("export-format", VIDEO_EXPORT.format);
  return EXPORT_FORMATS[id] ?? EXPORT_FORMATS.webm;
}

function selectedExportSize() {
  const id = controlText("export-size", "square");
  return EXPORT_SIZES[id] ?? EXPORT_SIZES.square;
}

const EXPORT_SUPERSAMPLE = 2;

function exportSupersample(width, height) {
  return Math.max(1, Math.min(EXPORT_SUPERSAMPLE, maxGpuEdge() / Math.max(width, height)));
}

function exportDimensions() {
  const size = selectedExportSize();
  return {
    width: evenSize(size.width),
    height: evenSize(size.height),
    extra: 1,
  };
}

function currentViewExportSize() {
  const cssWidth = Math.max(1, sceneElement.clientWidth);
  const cssHeight = Math.max(1, sceneElement.clientHeight);
  const aspect = cssWidth / cssHeight;
  const liveLong = Math.max(cssWidth, cssHeight) * Math.min(window.devicePixelRatio || 1, 2);
  const longEdge = evenSize(Math.min(maxGpuEdge(), Math.max(liveLong, 2560)));
  if (aspect >= 1) {
    return {
      width: longEdge,
      height: evenSize(longEdge / aspect),
      cssWidth,
      cssHeight,
    };
  }
  return {
    width: evenSize(longEdge * aspect),
    height: longEdge,
    cssWidth,
    cssHeight,
  };
}

function waitForPaint() {
  return new Promise((resolve) => {
    requestAnimationFrame(() => window.setTimeout(resolve, 0));
  });
}

function maxGpuEdge() {
  const gl = renderer.getContext();
  const texture = renderer.capabilities.maxTextureSize;
  let renderbuffer = texture;
  let viewportMax = texture;
  try {
    renderbuffer = gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) || texture;
    const dims = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
    if (dims && dims.length >= 2) viewportMax = Math.min(dims[0], dims[1]);
  } catch {
    // Keep the texture cap if the extra limits are unavailable.
  }
  return Math.max(2048, Math.min(texture, renderbuffer, viewportMax, 16384));
}

function maxGpuPointSize() {
  try {
    const gl = renderer.getContext();
    const range = gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE);
    return range?.[1] ?? 64;
  } catch {
    return 64;
  }
}

function largestDotWorldSize() {
  const sizes = points?.geometry.getAttribute("aSize");
  if (!sizes) return 0;
  let largest = 0;
  for (let index = 0; index < sizes.count; index += 1) {
    largest = Math.max(largest, sizes.getX(index));
  }
  return largest * controlValue("dot-scale");
}

function fitBannerSize(longEdge) {
  const aspect = sceneElement.clientWidth / Math.max(sceneElement.clientHeight, 1);
  let width = aspect >= 1 ? longEdge : longEdge * aspect;
  let height = aspect >= 1 ? longEdge / aspect : longEdge;
  const pixels = width * height;
  if (pixels > BANNER_EXPORT.maxPixels) {
    const scale = Math.sqrt(BANNER_EXPORT.maxPixels / pixels);
    width *= scale;
    height *= scale;
  }
  return {
    width: evenSize(width),
    height: evenSize(height),
  };
}

function bannerSizeCandidates() {
  const target = BANNER_EXPORT.longEdgeInches * BANNER_EXPORT.dpi;
  const gpu = maxGpuEdge();
  const edges = [];
  for (const edge of [target, ...BANNER_EXPORT.fallbackEdges]) {
    const capped = Math.min(edge, gpu);
    if (capped >= 2048 && !edges.includes(capped)) edges.push(capped);
  }
  return edges.map(fitBannerSize);
}

function createExportCanvas(width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  if (canvas.width !== width || canvas.height !== height) return null;
  const context = canvas.getContext("2d", {
    alpha: false,
    colorSpace: "srgb",
  });
  if (!context) return null;
  context.imageSmoothingEnabled = false;
  return { canvas, context };
}

function canvasToPngBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("Could not encode PNG."));
    }, "image/png");
  });
}

function createPrintDots() {
  if (!points) return null;
  const position = points.geometry.getAttribute("position");
  const size = points.geometry.getAttribute("aSize");
  if (!position || !size) return null;

  const geometry = new THREE.CircleGeometry(0.5, 18);
  const material = new THREE.MeshBasicMaterial({
    color: controlHex("dot-color", RELIEF_DEFAULTS["dot-color"]),
    depthTest: true,
    depthWrite: true,
  });
  const mesh = new THREE.InstancedMesh(geometry, material, position.count);
  mesh.frustumCulled = false;
  const dummy = new THREE.Object3D();
  const scale = controlValue("dot-scale") * Math.sqrt(0.92);
  for (let index = 0; index < position.count; index += 1) {
    dummy.position.fromBufferAttribute(position, index);
    dummy.quaternion.copy(camera.quaternion);
    dummy.scale.setScalar(size.getX(index) * scale);
    dummy.updateMatrix();
    mesh.setMatrixAt(index, dummy.matrix);
  }
  mesh.instanceMatrix.needsUpdate = true;
  return mesh;
}

function disposePrintDots(mesh) {
  if (!mesh) return;
  field.remove(mesh);
  mesh.geometry.dispose();
  mesh.material.dispose();
}

function indexGifFrame(imageData, fill) {
  const index = new Uint8Array(imageData.width * imageData.height);
  const data = imageData.data;
  for (let pixel = 0, offset = 0; offset < data.length; pixel += 1, offset += 4) {
    const red = data[offset] - fill.r;
    const green = data[offset + 1] - fill.g;
    const blue = data[offset + 2] - fill.b;
    index[pixel] = red * red + green * green + blue * blue < 1600 ? 0 : 1;
  }
  return index;
}

async function exportReliefGif({
  compositeCanvas,
  compositeContext,
  width,
  height,
  frameCount,
  frameDuration,
  viewerFill,
  startTime,
  startOffset,
}) {
  const gif = GIFEncoder();
  const delay = Math.max(20, Math.round(frameDuration * 1000));
  const fill = hexToRgb(viewerFill);
  const ink = hexToRgb(controlHex("dot-color", RELIEF_DEFAULTS["dot-color"]));
  const snap = controlChecked("snap-blue", true);
  const palette = snap ? [[fill.r, fill.g, fill.b], [ink.r, ink.g, ink.b]] : null;
  const orbitAngles = controlChecked("orbit") ? easedOrbitAngles(frameCount) : null;
  const xzRadius = Math.hypot(startOffset.x, startOffset.z);

  for (let frame = 0; frame < frameCount; frame += 1) {
    applyExportCamera(frame, startOffset, orbitAngles, xzRadius);
    renderExportFrame(startTime + frame * frameDuration, width, height);
    compositeContext.fillStyle = viewerFill;
    compositeContext.fillRect(0, 0, width, height);
    compositeContext.drawImage(renderer.domElement, 0, 0, width, height);
    flattenExportFrame(compositeContext, width, height);
    const image = compositeContext.getImageData(0, 0, width, height);
    const framePalette = palette ?? quantize(image.data, 32);
    gif.writeFrame(
      palette ? indexGifFrame(image, fill) : applyPalette(image.data, framePalette),
      width,
      height,
      {
        palette: frame === 0 || !palette ? framePalette : undefined,
        delay,
        repeat: 0,
      },
    );
    setExportProgress(((frame + 1) / frameCount) * 100, true);
    if (frame % 4 === 3) await new Promise((resolve) => window.setTimeout(resolve, 0));
  }

  gif.finish();
  return gif.bytes();
}

async function exportReliefPng() {
  if (!exportVideoButton || exportVideoButton.disabled) return;
  if (!points) {
    window.alert("Load an image before exporting a PNG.");
    return;
  }

  const viewerFill = controlHex("background", RELIEF_DEFAULTS.background);
  const previousClear = {
    color: renderer.getClearColor(new THREE.Color()),
    alpha: renderer.getClearAlpha(),
  };
  const previousDamping = controls.enableDamping;
  const viewWidth = sceneElement.clientWidth;
  const viewHeight = sceneElement.clientHeight;
  const viewRatio = Math.min(window.devicePixelRatio || 1, 2);
  // The link-preview size renders exactly like a video frame at that size
  // (same field, supersampling and smoothing), so the still matches the video
  // without taking it from a chroma-subsampled video frame. Other sizes keep
  // the viewer-shaped capture.
  const matchVideoFrame = selectedExportSize().id === EXPORT_SIZES.og.id;
  const size = matchVideoFrame ? exportDimensions() : currentViewExportSize();
  let printDots = null;

  isExportingVideo = true;
  exportVideoButton.disabled = true;
  setExportProgress(8, true, "Capturing");
  renderer.setAnimationLoop(null);
  controls.autoRotate = false;
  controls.enableDamping = false;
  await waitForPaint();

  try {
    const surface = createExportCanvas(size.width, size.height);
    if (!surface) throw new Error("Could not allocate an export canvas.");

    renderer.setClearColor(viewerFill, 1);
    if (matchVideoFrame) {
      exportCellScale = Math.max(1, Math.max(1, viewHeight) / size.height);
      if (exportCellScale > 1) rebuildField();
      setRenderSize(size.width, size.height, exportSupersample(size.width, size.height), false);
      surface.context.imageSmoothingEnabled = true;
      surface.context.imageSmoothingQuality = "high";
    } else {
      setRenderSize(size.width, size.height, 1, false);
    }

    const estimatedDot = largestDotWorldSize() * (size.height / VIEW_HEIGHT) * camera.zoom;
    if (estimatedDot > maxGpuPointSize() * 0.95) {
      printDots = createPrintDots();
      if (printDots) {
        points.visible = false;
        field.add(printDots);
      }
    }

    setExportProgress(28, true, `${size.width}×${size.height}`);
    await waitForPaint();
    renderView();

    surface.context.fillStyle = viewerFill;
    surface.context.fillRect(0, 0, size.width, size.height);
    surface.context.drawImage(renderer.domElement, 0, 0, size.width, size.height);

    setExportProgress(62, true, "Flattening");
    await waitForPaint();
    flattenExportFrame(surface.context, size.width, size.height);

    setExportProgress(84, true, "Encoding");
    await waitForPaint();
    const blob = await canvasToPngBlob(surface.canvas);
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    downloadBlob(
      blob,
      `${activeImageId ?? "relief"}-${size.width}x${size.height}-${timestamp}.png`,
    );
    setExportProgress(100, true, "Done");
  } catch (error) {
    console.error(error);
    window.alert("PNG export failed.");
  } finally {
    if (printDots) disposePrintDots(printDots);
    if (points) points.visible = true;
    controls.enableDamping = previousDamping;
    controls.update();
    renderer.setClearColor(previousClear.color, previousClear.alpha);
    pointMaterial.uniforms.uMinPointSize.value = 1.2;
    isExportingVideo = false;
    const rebuildForViewer = exportCellScale !== 1;
    exportCellScale = 1;
    setRenderSize(viewWidth, viewHeight, viewRatio);
    if (rebuildForViewer) rebuildField();
    exportVideoButton.disabled = false;
    setExportProgress(0, false);
    renderer.setAnimationLoop(animate);
  }
}

async function exportReliefVideo() {
  if (!exportVideoButton || exportVideoButton.disabled) return;

  const format = selectedExportFormat();
  const { width, height } = exportDimensions();
  const quality = new Quality("very-high");
  const codec = format.codecs
    ? await getFirstEncodableVideoCodec(format.codecs, { width, height, quality })
    : null;
  if (format.codecs && (typeof VideoEncoder === "undefined" || !codec)) {
    window.alert(`${format.id.toUpperCase()} export needs a browser that can encode ${format.codecs.join(" or ")}.`);
    return;
  }

  const fps = Math.round(controlValue("export-fps"));
  const duration = Math.round(controlValue("export-duration"));
  const frameCount = fps * duration;
  const viewerFill = controlHex("background", RELIEF_DEFAULTS.background);
  const frameDuration = 1 / fps;
  const compositeCanvas = document.createElement("canvas");
  compositeCanvas.width = width;
  compositeCanvas.height = height;
  const compositeContext = compositeCanvas.getContext("2d", {
    alpha: false,
    colorSpace: "srgb",
  });
  if (!compositeContext) {
    window.alert("Could not create the export canvas.");
    return;
  }
  // Frames render at EXPORT_SUPERSAMPLE× (like the viewer on a 2× screen) and
  // are scaled down here, so dots smaller than uMinPointSize at the final size
  // still draw, and edges are anti-aliased instead of dropped or jagged.
  compositeContext.imageSmoothingEnabled = true;
  compositeContext.imageSmoothingQuality = "high";

  const previousPosition = camera.position.clone();
  const previousQuaternion = camera.quaternion.clone();
  const previousDamping = controls.enableDamping;
  const previousClear = {
    color: renderer.getClearColor(new THREE.Color()),
    alpha: renderer.getClearAlpha(),
  };
  const startOffset = camera.position.clone().sub(controls.target);
  const startTime = clock.elapsedTime;
  let output = null;

  isExportingVideo = true;
  exportVideoButton.disabled = true;
  setExportProgress(0, true);
  renderer.setAnimationLoop(null);
  controls.autoRotate = false;
  controls.enableDamping = false;

  try {
    renderer.setClearColor(viewerFill, 1);
    // Exports reuse the viewer's field, so an export shorter than the viewer
    // would squeeze the same dots into fewer pixels until they merge (e.g.
    // 1200×630 from an ~800px-tall viewer). Rebuild with a proportionally
    // larger cell so dot spacing in the file matches what's on screen.
    // Exports at least as tall as the viewer are unchanged.
    const viewerCssHeight = Math.max(1, sceneElement.clientHeight);
    const fieldHeight = selectedExportSize().fieldHeight ?? height;
    exportCellScale = Math.max(1, viewerCssHeight / fieldHeight);
    if (exportCellScale > 1) rebuildField();
    setRenderSize(width, height, exportSupersample(width, height), false);

    let file = null;
    if (format.id === "gif") {
      file = await exportReliefGif({
        compositeCanvas,
        compositeContext,
        width,
        height,
        frameCount,
        frameDuration,
        viewerFill,
        startTime,
        startOffset,
      });
    } else {
      const target = new BufferTarget();
      output = new Output({
        format: format.format(),
        target,
      });
      const videoSource = new CanvasSource(compositeCanvas, {
        codec,
        quality,
        keyFrameInterval: 2,
      });
      output.addVideoTrack(videoSource, { frameRate: fps });
      const orbitAngles = controlChecked("orbit") ? easedOrbitAngles(frameCount) : null;
      const xzRadius = Math.hypot(startOffset.x, startOffset.z);
      await output.start();

      for (let frame = 0; frame < frameCount; frame += 1) {
        applyExportCamera(frame, startOffset, orbitAngles, xzRadius);
        renderExportFrame(startTime + frame * frameDuration, width, height);
        compositeContext.fillStyle = viewerFill;
        compositeContext.fillRect(0, 0, width, height);
        compositeContext.drawImage(renderer.domElement, 0, 0, width, height);
        flattenExportFrame(compositeContext, width, height);
        await videoSource.add(frame * frameDuration, frameDuration);
        setExportProgress(((frame + 1) / frameCount) * 100, true);
      }

      videoSource.close();
      await output.finalize();
      if (!target.buffer) throw new Error("Export produced an empty file.");
      file = target.buffer;
    }

    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    downloadBlob(
      new Blob([file], { type: format.mime }),
      `${activeImageId ?? "relief"}-${width}x${height}-${timestamp}.${format.extension}`,
    );
  } catch (error) {
    console.error(error);
    try {
      await output?.cancel();
    } catch {
      // The output may already be finalized or canceled.
    }
    window.alert("Video export failed.");
  } finally {
    camera.position.copy(previousPosition);
    camera.quaternion.copy(previousQuaternion);
    camera.lookAt(controls.target);
    controls.enableDamping = previousDamping;
    controls.update();
    renderer.setClearColor(previousClear.color, previousClear.alpha);
    pointMaterial.uniforms.uMinPointSize.value = 1.2;
    isExportingVideo = false;
    const rebuildForViewer = exportCellScale !== 1;
    exportCellScale = 1;
    updateSize();
    if (rebuildForViewer && reliefPanelAnimating) rebuildField();
    exportVideoButton.disabled = false;
    setExportProgress(0, false);
    renderer.setAnimationLoop(animate);
  }
}

exportVideoButton?.addEventListener("click", () => {
  if (selectedExportFormat().still) {
    exportReliefPng();
    return;
  }
  exportReliefVideo();
});

const resizeObserver = new ResizeObserver(() => {
  updateSize();
  if (reliefPanelOpen && !reliefPanelAnimating && reliefControls) {
    reliefControls.style.width = `${reliefPanelOpenWidth()}px`;
  }
  updateReliefScrollHint();
});
resizeObserver.observe(sceneElement);
updateSize();
applyDotColor();
applyBackground();
applyMetricsVisibility();
syncRefineControls();
updateControlLabels();

const requestedImage = pageParams.get("image");
renderImageLibrary();

hydrateUploadedImages().then(() => {
  const startId = hasSource(requestedImage)
    ? requestedImage
    : hasSource(readRememberedImage())
      ? readRememberedImage()
      : DEFAULT_IMAGE;
  loadSource(startId);
});
