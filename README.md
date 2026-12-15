# Bulk Image Cropper

Crop a batch of images to any size in one go, with each crop centred on the subject automatically.

- **You set the size each time.** Type a width and height, and save sizes you reuse (for example "Homepage hero 1600×600" or "Profile 400×400"). Saved sizes are stored in your browser.
- **It finds the subject.** It looks for faces first, then people or other objects, then the most eye-catching area. Each image is labelled with what it found.
- **You can fix any crop.** Click an image to drag the crop box or zoom. Use Previous and Next to work through the batch.
- **Export.** Download as JPG, WebP or PNG with your own file-name pattern. A batch downloads as one zip.
- **Private.** Images are processed in your browser and never uploaded. The only downloads are the open-source detection models, which come from public CDNs.

## Run it locally

This is a static site, so there's no build step. Browsers won't load the JavaScript from a double-clicked file, so start a local web server in this folder:

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000.

## Deploy

### Vercel
1. Push this folder to a GitHub repository.
2. In Vercel, choose **Add New → Project** and import the repository.
3. Set **Framework Preset** to **Other**, leave **Build Command** empty, and set **Output Directory** to `.` (the repository root).
4. Click **Deploy**. Every push to the main branch then updates the live site.

Note: Vercel's free Hobby plan is for personal, non-commercial use. Using the tool for university work may need the Pro plan.

### GitHub Pages (free)
1. Push this folder to a GitHub repository.
2. Go to **Settings → Pages**, choose **Deploy from a branch**, then pick `main` and `/ (root)`.
3. The site appears at `https://<your-username>.github.io/<repository-name>/` within a minute or two.

## How the automatic crop works

| Step | What it looks for | Tool | Where the crop goes |
|---|---|---|---|
| 1 | Faces | MediaPipe face detector | Face centre on a line 40% down the frame (room above the head). Small background faces are ignored. |
| 2 | People | MediaPipe object detector | Person centred. If the person is taller than the frame, the crop keeps their head. |
| 3 | Other objects | MediaPipe object detector | Main object centred. Furniture and vehicles are ignored. |
| 4 | Eye-catching area | smartcrop.js | Centred on the area that draws the eye. |
| 5 | Nothing found | none | Centre of the image. |

**Zoom in on faces (headshots)** tightens the crop so the face fills about 38% of the frame height.

A crop never goes outside the original image. If the original is smaller than the output size, the image gets an **Upscaled** warning, because it may look soft.

## Files

```
index.html      page structure
styles.css      styling
js/app.js       interface, batch queue, crop editor, export
js/crop.js      crop geometry (no browser dependencies)
js/detect.js    subject detection (MediaPipe + smartcrop)
```

To change the face position or headshot tightness, edit `FACE_LINE` and `HEADSHOT_FACE_SHARE` at the top of `js/crop.js`.

## Limits

- HEIC (iPhone) photos open in Safari but not in Chrome. Convert them to JPG first.
- The face model works best when faces are reasonably large in the frame. In group photos where faces are tiny, it falls back to person detection.
- Library versions are pinned (MediaPipe tasks-vision 1.4.0, smartcrop 2.0.5, JSZip 3.10.1), so a library update can't break the site unexpectedly.
