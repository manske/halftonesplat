<img src="public/halftonesplat-logo.png" alt="HalftoneSplat" width="360">

Turn any image into a field of halftone dots you can orbit, tune and export. Drop in a photo, a diagram or a micrograph, and HalftoneSplat rebuilds it as thousands of points in 3D: dark areas come forward as big dots, light areas fall back as small ones, so the picture reads as a surface when it turns.

![A sample image rendered as halftone dots, turning a full circle](docs/rotate.gif)

![A botanical flower illustration rendered as red halftone dots, turning a full circle](docs/rotate-flower.gif)

Built with [Three.js](https://threejs.org/) and plain JavaScript, no framework.

## Run it

Needs Node 18+.

```bash
npm install
npm run dev       # http://localhost:5173
npm run build     # static site in dist/
```

## What it does

- **Image library**: two sample images, plus your own uploads. Uploads and per-image settings are kept in the browser (IndexedDB and localStorage).
- **Automatic starting settings**: each upload is classified as a photo, a diagram or a dark-background image, and gets a cell size, threshold and tone curve to match.
- **Rotate**: the play button in the corner of the canvas turns the field a full circle; drag to orbit it yourself.
- **Four settings tabs**: Field (dots and depth), Sample (background removal and edge detail), Tone (curve and faint dots) and View (motion, colour and video export).
- **Exports**: PNG, GIF, MP4 and WebM in square, 1130×600 and link-preview (1200×630) sizes. Videos loop seamlessly.

## How the sampling works

All the image-to-dots logic lives in [`src/sampling.js`](src/sampling.js). It has no dependencies, and returns flat position and size arrays ready to use as point attributes.

1. **Read**: the image is sampled on a grid. Each sample's ink value mixes brightness with the strongest colour channel, so saturated colours still print.
2. **Drop the paper**: samples that are both light and nearly colourless (or transparent) are treated as background and skipped, as are isolated specks.
3. **Refine edges**: the grid is read at 4× density, but only every fourth point is kept, plus points that are dark and sit on a sharp edge. Those get smaller dots, so edges stay crisp without filling the image with tiny marks.
4. **Shape the tone**: ink values are stretched between the 4th and 96th percentiles so every image uses the full range of dot sizes, then eased and gamma-adjusted.
5. **Lift into depth**: a dot's depth comes from its size. Small, light dots sit further back and big, dark ones come forward.
6. **Jitter**: a small, repeatable offset per dot (strongest on the smallest ones) breaks up the grid without flickering between frames.

There is also a flat mode, `sampleAmHalftone`, which lays the dots on a 45° screen with each dot's area matching the ink, like an offset-printing halftone. Pass `flatHalftone: true` to `sampleImage` to use it.

## Project layout

```
index.html          the app shell and controls
src/sampling.js     image → halftone dot field (no dependencies)
src/app.js          renderer, shaders, controls, uploads, exports
src/style.css       styles
public/images/      sample images
```
