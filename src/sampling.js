// HalftoneSplat sampling core.
//
// Turns an image into a field of halftone marks: a flat list of positions
// (x, y, z in world units) and mark sizes, ready to upload as point
// attributes. Nothing here touches the renderer or the page, apart from an
// offscreen canvas used to read the image's pixels.
//
// Two modes:
// - sampleImage: a 3D relief. Small, light marks sit further back and big,
//   dark marks come forward, so the field reads as a surface when it turns.
// - sampleAmHalftone (flatHalftone: true): a flat print-style AM screen on a
//   45° grid, with each dot's area matching the ink at that spot.

/** Height of the field in world units; width follows the image's aspect. */
export const WORLD_HEIGHT = 4.6;

// Small numeric helpers (same behaviour as THREE.MathUtils) so this module
// has no dependencies and can be used outside the Three.js viewer.
function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function lerp(from, to, amount) {
  return from + (to - from) * amount;
}

function smootherstep(value, min, max) {
  if (value <= min) return 0;
  if (value >= max) return 1;
  const x = (value - min) / (max - min);
  return x * x * x * (x * (x * 6 - 15) + 10);
}

export function percentile(values, amount) {
  if (values.length === 0) return 0;
  const index = (values.length - 1) * amount;
  const low = Math.floor(index);
  const high = Math.ceil(index);
  return values[low] + (values[high] - values[low]) * (index - low);
}

export function snapRange(value, min, max, step) {
  const snapped = Math.round((value - min) / step) * step + min;
  return clamp(Number(snapped.toFixed(4)), min, max);
}

export function analyzeImageDefaults(image) {
  const maxEdge = Math.max(image.naturalWidth, image.naturalHeight, 1);
  const scale = Math.min(1, 160 / maxEdge);
  const width = Math.max(1, Math.round(image.naturalWidth * scale));
  const height = Math.max(1, Math.round(image.naturalHeight * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) {
    return { refineDetail: true };
  }

  context.drawImage(image, 0, 0, width, height);
  const pixels = context.getImageData(0, 0, width, height).data;
  const lumas = [];
  const cornerLumas = [];
  let opaque = 0;
  let transparent = 0;
  let light = 0;
  let dark = 0;
  let mid = 0;
  let chromaSum = 0;
  const inset = Math.max(2, Math.round(Math.min(width, height) * 0.12));

  const inCorner = (x, y) =>
    (x < inset && y < inset) ||
    (x >= width - inset && y < inset) ||
    (x < inset && y >= height - inset) ||
    (x >= width - inset && y >= height - inset);

  for (let y = 0, index = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1, index += 4) {
      const alpha = pixels[index + 3] / 255;
      if (alpha < 0.08) {
        transparent += 1;
        continue;
      }

      const red = pixels[index] / 255;
      const green = pixels[index + 1] / 255;
      const blue = pixels[index + 2] / 255;
      const luma = red * 0.2126 + green * 0.7152 + blue * 0.0722;
      const chroma = Math.max(red, green, blue) - Math.min(red, green, blue);
      lumas.push(luma);
      chromaSum += chroma;
      opaque += 1;
      if (luma > 0.9) light += 1;
      else if (luma < 0.1) dark += 1;
      else mid += 1;
      if (inCorner(x, y)) cornerLumas.push(luma);
    }
  }

  lumas.sort((left, right) => left - right);
  cornerLumas.sort((left, right) => left - right);

  const median = percentile(lumas, 0.5);
  const p05 = percentile(lumas, 0.05);
  const p10 = percentile(lumas, 0.1);
  const p90 = percentile(lumas, 0.9);
  const p95 = percentile(lumas, 0.95);
  const lightFrac = opaque ? light / opaque : 0;
  const darkFrac = opaque ? dark / opaque : 0;
  const midFrac = opaque ? mid / opaque : 0;
  const meanChroma = opaque ? chromaSum / opaque : 0;
  const cornerMedian = cornerLumas.length ? percentile(cornerLumas, 0.5) : median;
  const hasAlphaBg = transparent / Math.max(transparent + opaque, 1) > 0.18;
  const invert = !hasAlphaBg && (
    (darkFrac > 0.28 && darkFrac > lightFrac * 1.25 && cornerMedian < 0.35) ||
    (cornerMedian < 0.4 && median < 0.45 && lightFrac < 0.2)
  );
  const isDiagram =
    hasAlphaBg ||
    ((lightFrac + darkFrac > 0.55 || p95 - p05 > 0.7) && midFrac < 0.38 && meanChroma < 0.14);
  const isPhoto = !isDiagram && (midFrac > 0.42 || meanChroma > 0.1);

  let cellSize = 5;
  if (isPhoto && maxEdge >= 1600) cellSize = 3;
  else if (isPhoto || (isDiagram && maxEdge >= 1400)) cellSize = 4;

  return {
    cellSize,
    depth: snapRange(isPhoto ? (p95 - p05 > 0.55 ? 2.1 : 1.8) : 1.6, 0, 3.2, 0.05),
    dotScale: 1,
    refineDetail: true,
    refineLuma: invert ? 0.22 : 0.38,
    skipLuma: invert
      ? snapRange(p10 + 0.02, 0, 1, 0.005)
      : snapRange(isPhoto ? p90 - 0.02 : Math.max(0.94, p90), 0, 1, 0.005),
    sizeFloor: snapRange(isDiagram ? 0.28 : isPhoto ? 0.18 : 0.34, 0.05, 0.8, 0.01),
    toneGamma: snapRange(invert ? 0.74 : isPhoto ? 0.9 : 1.02, 0.3, 2, 0.02),
    depthScale: snapRange(isPhoto ? 0.85 : 1, 0.2, 2, 0.05),
    stretchTone: true,
    invert,
    minNeighbors: isDiagram || invert ? 3 : isPhoto ? 1 : 0,
    refineContrast: 0.11,
    refineScale: invert ? 0.55 : isPhoto ? 0.3 : 0.22,
    skipChroma: isPhoto ? 0.03 : invert ? 0.05 : 0.03,
    minInk: invert ? 0.02 : isPhoto ? 0.01 : 0.006,
    keepAll: isPhoto,
    softCurve: isPhoto || invert,
  };
}

function readPixel(pixels, width, height, x, y, invert = false) {
  const column = clamp(Math.floor(x), 0, width - 1);
  const row = clamp(Math.floor(y), 0, height - 1);
  const index = (row * width + column) * 4;
  const red = pixels[index] / 255;
  const green = pixels[index + 1] / 255;
  const blue = pixels[index + 2] / 255;
  const luma = red * 0.2126 + green * 0.7152 + blue * 0.0722;
  const peak = Math.max(red, green, blue);
  const value = clamp(luma * 0.45 + peak * 0.55, 0, 1);
  const alpha = pixels[index + 3] / 255;
  return {
    column,
    row,
    alpha,
    luma,
    chroma: peak - Math.min(red, green, blue),
    // Ink fades with opacity, so a cut-out's soft edge gives smaller dots
    // instead of a ragged rim of full-size ones. Opaque images are unchanged.
    dark: (invert ? value : 1 - value) * alpha,
  };
}

export function hashUnit(i, j, salt) {
  const value = Math.sin((i + 0.71) * 12.9898 + (j + 0.13) * 78.233 + salt) * 43758.5453;
  return value - Math.floor(value);
}

function sampleJitter(i, j, cell, sizeRatio) {
  const amount = cell * lerp(
    0.4,
    0.05,
    Math.pow(clamp(sizeRatio, 0, 1), 0.7),
  );
  return {
    x: (hashUnit(i, j, 0) * 2 - 1) * amount,
    y: (hashUnit(i, j, 19.17) * 2 - 1) * amount,
  };
}

function isBackgroundPixel(pixel, invert, skipLuma, skipChroma) {
  if (pixel.alpha < 0.08) return true;
  return invert
    ? pixel.luma < skipLuma && pixel.chroma < skipChroma
    : pixel.luma > skipLuma && pixel.chroma < skipChroma;
}

function subjectNeighborCount(pixels, width, height, x, y, invert, skipLuma, skipChroma) {
  let count = 0;
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      if (dx === 0 && dy === 0) continue;
      const neighbor = readPixel(pixels, width, height, x + dx, y + dy, invert);
      if (!isBackgroundPixel(neighbor, invert, skipLuma, skipChroma)) count += 1;
    }
  }
  return count;
}

function localContrast(pixels, width, height, x, y, radius) {
  const center = readPixel(pixels, width, height, x, y).luma;
  const offsets = [
    [-1, 0], [1, 0], [0, -1], [0, 1],
    [-1, -1], [1, -1], [-1, 1], [1, 1],
  ];
  return offsets.reduce((range, [dx, dy]) => {
    const neighbor = readPixel(pixels, width, height, x + dx * radius, y + dy * radius).luma;
    return Math.max(range, Math.abs(center - neighbor));
  }, 0);
}

export function sampleAmHalftone(image, cellSize, {
  invert = false,
  skipLuma = invert ? 0.06 : 0.97,
  skipChroma = invert ? 0.05 : 0.03,
  toneGamma = 1.08,
  minInk = 0.006,
  sizeFloor = 0.18,
  softCurve = false,
  keepAll = false,
  stretchTone = true,
  fillPaper = false,
} = {}) {
  const width = image.naturalWidth;
  const height = image.naturalHeight;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.drawImage(image, 0, 0);
  const pixels = context.getImageData(0, 0, width, height).data;
  const aspect = width / height;
  const worldWidth = WORLD_HEIGHT * aspect;
  const sourceStep = Math.max(1, cellSize * (height / 1024));
  const worldCell = WORLD_HEIGHT * (sourceStep / height);
  const angle = Math.PI / 4;
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  const centerX = width * 0.5;
  const centerY = height * 0.5;
  const corners = [
    [0, 0],
    [width, 0],
    [0, height],
    [width, height],
  ].map(([x, y]) => {
    const dx = x - centerX;
    const dy = y - centerY;
    return [dx * cosine + dy * sine, -dx * sine + dy * cosine];
  });
  const uMin = Math.min(...corners.map((corner) => corner[0]));
  const uMax = Math.max(...corners.map((corner) => corner[0]));
  const vMin = Math.min(...corners.map((corner) => corner[1]));
  const vMax = Math.max(...corners.map((corner) => corner[1]));
  const u0 = uMin + sourceStep * 0.5;
  const v0 = vMin + sourceStep * 0.5;
  const uCount = Math.max(0, Math.floor((uMax - u0) / sourceStep) + 1);
  const vCount = Math.max(0, Math.floor((vMax - v0) / sourceStep) + 1);
  const samples = [];

  for (let v = v0, j = 0; v <= vMax; v += sourceStep, j += 1) {
    for (let u = u0, i = 0; u <= uMax; u += sourceStep, i += 1) {
      const x = centerX + u * cosine - v * sine;
      const y = centerY + u * sine + v * cosine;
      if (x < 0 || x >= width || y < 0 || y >= height) continue;
      const pixel = readPixel(pixels, width, height, x, y, invert);
      if (pixel.alpha < 0.08) continue;
      const paper = isBackgroundPixel(pixel, invert, skipLuma, skipChroma);
      if (paper && !fillPaper) continue;
      samples.push({ x, y, dark: pixel.dark, paper, i, j });
    }
  }

  const ranked = samples.map((sample) => sample.dark).sort((left, right) => left - right);
  const lift = percentile(ranked, 0.04);
  const shadow = Math.max(lift + 0.04, percentile(ranked, 0.96));
  const positions = [];
  const sizes = [];
  const marks = new Uint8Array(uCount * vCount);

  samples.forEach((sample) => {
    const stretched = stretchTone
      ? clamp((sample.dark - lift) / (shadow - lift), 0, 1)
      : clamp(sample.dark, 0, 1);
    const shaped = softCurve ? stretched : smootherstep(stretched, 0.02, 0.96);
    const ink = keepAll || fillPaper
      ? Math.max(minInk, Math.pow(shaped, toneGamma))
      : Math.pow(shaped, toneGamma);
    if (!keepAll && !fillPaper && ink < minInk) return;

    const floor = sample.paper ? Math.min(sizeFloor, 0.08) : sizeFloor;
    const markSize = Math.max(worldCell * floor, worldCell * 2 * Math.sqrt(ink / Math.PI));
    const jitter = sampleJitter(
      sample.i ?? 0,
      sample.j ?? 0,
      worldCell,
      clamp(markSize / worldCell, 0, 1),
    );
    positions.push(
      (sample.x / width - 0.5) * worldWidth + jitter.x,
      (0.5 - sample.y / height) * WORLD_HEIGHT + jitter.y,
      0,
    );
    sizes.push(markSize);
    if (!sample.paper && sample.i >= 0 && sample.i < uCount && sample.j >= 0 && sample.j < vCount) {
      marks[sample.j * uCount + sample.i] = 1;
    }
  });

  const x0 = centerX + u0 * cosine - v0 * sine;
  const y0 = centerY + u0 * sine + v0 * cosine;

  return {
    positions,
    sizes,
    columns: Math.ceil((uMax - uMin) / sourceStep),
    rows: Math.ceil((vMax - vMin) / sourceStep),
    grid: {
      originX: (x0 / width - 0.5) * worldWidth,
      originY: (0.5 - y0 / height) * WORLD_HEIGHT,
      duX: worldCell * cosine,
      duY: -worldCell * sine,
      dvX: -worldCell * sine,
      dvY: -worldCell * cosine,
      uCount,
      vCount,
      worldCell,
      subject: marks,
    },
  };
}

export function sampleImage(image, cellSize, depth, {
  refineDetail = false,
  refineLuma = 0.4,
  refineContrast = 0.1,
  invert = false,
  skipLuma = invert ? 0.06 : 0.97,
  skipChroma = invert ? 0.05 : 0.03,
  sampleScale = 1,
  refineScale = 0.22,
  sizeFloor = 0.34,
  toneGamma = 1.08,
  minInk = 0.006,
  softCurve = false,
  keepAll = false,
  fillPaper = false,
  flatHalftone = false,
  depthScale = 1,
  minNeighbors = 0,
  stretchTone = true,
  frontCull = 0,
  backCull = 0.9,
} = {}) {
  if (flatHalftone) {
    return sampleAmHalftone(image, cellSize, {
      invert,
      skipLuma,
      skipChroma,
      toneGamma,
      minInk,
      sizeFloor,
      softCurve,
      keepAll,
      stretchTone,
      fillPaper,
    });
  }

  const width = image.naturalWidth;
  const height = image.naturalHeight;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.drawImage(image, 0, 0);
  const pixels = context.getImageData(0, 0, width, height).data;
  const aspect = width / height;
  const worldWidth = WORLD_HEIGHT * aspect;
  const sourceStep = Math.max(1, cellSize * (height / 1024) * sampleScale);
  const fineStep = refineDetail ? sourceStep / 4 : sourceStep;
  const worldCell = WORLD_HEIGHT * (sourceStep / height);
  const samples = [];
  const columns = Math.ceil(width / fineStep);
  const rows = Math.ceil(height / fineStep);
  const subject = new Uint8Array(columns * rows);

  for (let rowIndex = 0; rowIndex < rows; rowIndex += 1) {
    for (let columnIndex = 0; columnIndex < columns; columnIndex += 1) {
      const x = (columnIndex + 0.5) * fineStep;
      const y = (rowIndex + 0.5) * fineStep;
      const pixel = readPixel(pixels, width, height, x, y, invert);
      if (pixel.alpha < 0.08) continue;
      const paper = isBackgroundPixel(pixel, invert, skipLuma, skipChroma);
      if (!paper) subject[rowIndex * columns + columnIndex] = 1;
      if (!fillPaper && paper) continue;
      if (
        !fillPaper &&
        minNeighbors > 0 &&
        subjectNeighborCount(pixels, width, height, x, y, invert, skipLuma, skipChroma) < minNeighbors
      ) {
        continue;
      }

      let cellScale = 1;
      if (refineDetail) {
        const onCoarse = columnIndex % 4 === 1 && rowIndex % 4 === 1;
        const contrast = localContrast(pixels, width, height, x, y, Math.max(2, fineStep * 1.5));
        const feature = invert
          ? pixel.luma > refineLuma && contrast > refineContrast
          : pixel.luma < refineLuma && contrast > refineContrast;
        if (!onCoarse && !feature) continue;
        if (feature) cellScale = refineScale;
      }

      samples.push({
        x,
        y,
        dark: pixel.dark,
        cellScale,
        column: columnIndex,
        row: rowIndex,
      });
    }
  }

  const ranked = samples.map((sample) => sample.dark).sort((a, b) => a - b);
  const lift = percentile(ranked, 0.04);
  const shadow = Math.max(lift + 0.04, percentile(ranked, 0.96));
  const positions = [];
  const sizes = [];

  samples.forEach((sample) => {
    const stretched = stretchTone
      ? clamp((sample.dark - lift) / (shadow - lift), 0, 1)
      : clamp(sample.dark, 0, 1);
    const shaped = softCurve ? stretched : smootherstep(stretched, 0.02, 0.96);
    const ink = keepAll
      ? Math.max(minInk, Math.pow(shaped, toneGamma))
      : Math.pow(shaped, toneGamma);
    if (!keepAll && ink < minInk) return;

    const sampleCell = worldCell * sample.cellScale;
    const sizeInk = !invert && sample.cellScale < 1 ? Math.min(ink, 0.58) : ink;
    const markSize = Math.max(sampleCell * sizeFloor, sizeInk * sampleCell * 0.9);
    const sizeRatio = clamp(markSize / worldCell, 0, 1);
    // Depth follows the tone, not the drawn size. Sizing it from markSize
    // stacked two kinds of dot on flat sheets at the back: everything clamped
    // to the size floor, and refined edge dots, which are drawn small on
    // purpose. For ordinary dots ink * 0.9 equals sizeRatio, so they don't move.
    const depthFactor = Math.pow(1 - clamp(ink * 0.9, 0, 1), 0.85);
    if (depthFactor < frontCull || depthFactor > backCull) return;

    const jitter = sampleJitter(
      sample.column ?? 0,
      sample.row ?? 0,
      sampleCell,
      sizeRatio,
    );
    positions.push(
      (sample.x / width - 0.5) * worldWidth + jitter.x,
      (0.5 - sample.y / height) * WORLD_HEIGHT + jitter.y,
      -depthFactor * depth * depthScale,
    );
    sizes.push(markSize);
  });

  return {
    positions,
    sizes,
    columns: Math.ceil(width / sourceStep),
    rows: Math.ceil(height / sourceStep),
    grid: {
      originX: ((0.5 * fineStep) / width - 0.5) * worldWidth,
      originY: (0.5 - (0.5 * fineStep) / height) * WORLD_HEIGHT,
      duX: (fineStep / width) * worldWidth,
      duY: 0,
      dvX: 0,
      dvY: -(fineStep / height) * WORLD_HEIGHT,
      uCount: columns,
      vCount: rows,
      worldCell: WORLD_HEIGHT * (fineStep / height),
      subject,
    },
  };
}
