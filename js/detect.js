// Subject detection, all in the browser. Order of preference:
// 1. faces (MediaPipe face detector)  2. people / objects (MediaPipe object detector)
// 3. smartcrop.js saliency  4. image centre.
// Images are never sent anywhere; only the model files are downloaded from public CDNs.

import { keepProminent, unionBox } from './crop.js';

const MP_VERSION = '1.4.0';
const MP_BASE = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}`;
const FACE_MODEL =
  'https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite';
const OBJECT_MODEL =
  'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/float16/1/efficientdet_lite0.tflite';

// Labels that are scenery or furniture rather than a subject worth centring on.
const IGNORED_LABELS = new Set(['dining table', 'bed', 'couch', 'chair', 'bench', 'potted plant', 'tv', 'car', 'truck', 'bus', 'train']);

let modelsPromise = null;

/** Load both models once. Resolves to { face, object }; either may be null if it failed to load. */
export function loadModels() {
  if (!modelsPromise) {
    modelsPromise = (async () => {
      try {
        const { FilesetResolver, FaceDetector, ObjectDetector } = await import(`${MP_BASE}/vision_bundle.mjs`);
        const fileset = await FilesetResolver.forVisionTasks(`${MP_BASE}/wasm`);
        const [face, object] = await Promise.all([
          FaceDetector.createFromOptions(fileset, {
            baseOptions: { modelAssetPath: FACE_MODEL, delegate: 'CPU' },
            runningMode: 'IMAGE',
            minDetectionConfidence: 0.5,
          }).catch((e) => (console.warn('Face model failed to load', e), null)),
          ObjectDetector.createFromOptions(fileset, {
            baseOptions: { modelAssetPath: OBJECT_MODEL, delegate: 'CPU' },
            runningMode: 'IMAGE',
            scoreThreshold: 0.4,
            maxResults: 10,
          }).catch((e) => (console.warn('Object model failed to load', e), null)),
        ]);
        return { face, object };
      } catch (e) {
        console.warn('Detection models unavailable; using smart crop only.', e);
        return { face: null, object: null };
      }
    })();
  }
  return modelsPromise;
}

const toBox = (bb, s) => ({ x: bb.originX / s, y: bb.originY / s, w: bb.width / s, h: bb.height / s });

/**
 * Find the subject in a working canvas.
 * canvas: the image drawn at `scale` × original size. Returns boxes in original-image pixels:
 * { faces: box[], person: box|null, object: box|null }
 */
export async function detectSubjects(canvas, scale) {
  const { face, object } = await loadModels();
  const result = { faces: [], person: null, object: null };

  if (face) {
    try {
      const dets = face.detect(canvas).detections || [];
      const boxes = dets.filter((d) => d.boundingBox).map((d) => toBox(d.boundingBox, scale));
      result.faces = keepProminent(boxes, 0.2);
    } catch (e) {
      console.warn('Face detection failed', e);
    }
  }

  if (!result.faces.length && object) {
    try {
      const dets = (object.detect(canvas).detections || []).filter((d) => d.boundingBox && d.categories?.length);
      const people = dets.filter((d) => d.categories[0].categoryName === 'person').map((d) => toBox(d.boundingBox, scale));
      if (people.length) {
        result.person = unionBox(keepProminent(people, 0.3));
      } else {
        const best = dets
          .filter((d) => !IGNORED_LABELS.has(d.categories[0].categoryName) && d.categories[0].score >= 0.5)
          .sort((a, b) => b.categories[0].score - a.categories[0].score)[0];
        if (best) result.object = toBox(best.boundingBox, scale);
      }
    } catch (e) {
      console.warn('Object detection failed', e);
    }
  }

  return result;
}

/**
 * Saliency crop with smartcrop.js for a given output aspect ratio.
 * Returns a box in original-image pixels, or null if smartcrop isn't available.
 */
export async function smartCrop(canvas, scale, outW, outH) {
  if (!window.smartcrop) return null;
  const ratio = outW / outH;
  const cw = canvas.width, ch = canvas.height;
  const w = cw / ch > ratio ? ch * ratio : cw;
  const h = w / ratio;
  try {
    const { topCrop } = await window.smartcrop.crop(canvas, { width: Math.round(w), height: Math.round(h), minScale: 1 });
    return { x: topCrop.x / scale, y: topCrop.y / scale, w: topCrop.width / scale, h: topCrop.height / scale };
  } catch (e) {
    console.warn('Smart crop failed', e);
    return null;
  }
}
