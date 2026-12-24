# Rime Cabin

Source for the cabin page at https://sanderblue.com/mountain-house/: a 3D model, cost estimate, build schedule and 20-sheet drawing set, all generated from one data model.

The page ships as a single self-contained file, `public/mountain-house/index.html`, next to the drawing set `public/mountain-house/rime-cabin-drawings.pdf` and the realistic view's textures in `public/mountain-house/assets/`. All three are build outputs of this folder and are committed. The site's normal deploy (push to `main`) publishes them.

## Commands

| Command | What it does |
|---|---|
| `npm run cabin:build` | Assembles `src/` into `public/mountain-house/index.html` and copies `src/assets/` to `public/mountain-house/assets/`. |
| `npm run cabin:build -- --check` | Exits 1 if the committed page or assets don't match `src/`. |
| `npm run cabin:check` | Runs the engine in Node with the default choices and prints the total, parts count and design checks. Exits 1 on a failed check or a parts-list problem. `-- --lean` runs the "Lean build" preset; `-- --set heat=propane --set loft=true` changes single choices. |
| `npm run cabin:test` | Runs the built page in headless Chrome and checks the 3D viewer's Realistic view: the page opens in it, and in the plain view with `?plain`; turning it on and off (also with a season change, design changes, see-through, a selected part, or snow depth, snowfall and a walk on the way) leaves the plain view's renders identical; the season buttons swap snow and grass; the snow depth moves the ground, roof and walk height together; snow builds up at the rate it falls; the weather sets the sky, sun and falling snow or rain; the walk view stands at eye height and stops at walls; textures load once; no shader or console errors through the viewer controls; the frame-rate guard waits for the textures and steps down in order on desktop and phones. About a minute. Needs Google Chrome (or `CHROME_PATH`) and a built page. |
| `npm run cabin:pdf` | Prints every sheet (default choices) to `public/mountain-house/rime-cabin-drawings.pdf` with the installed Google Chrome. `-- --out <file>` writes elsewhere. Set `CHROME_PATH` if Chrome isn't in `/Applications`. Needs network access for the Google Fonts. |

## Making a change

1. Edit files in `src/`. Design data (sizes, rooms, openings, catalog and prices, rates) is in `src/model.json`. How parts, prices and checks are generated is in `src/engine/`. Sheets are in `src/drawings/`.
2. `npm run cabin:check`, and the same with `-- --lean`.
3. `npm run cabin:build`, then `npm run cabin:test`, then look at the page: `npm run build`, serve `out/` (e.g. `python3 -m http.server --directory out`), open `/mountain-house/`. `next dev` won't serve the folder's index.
4. If anything on the drawings could have changed, `npm run cabin:pdf`. Each new PDF adds about 14 MB to git history, so skip it for page-only changes.
5. Commit `cabin/` and `public/mountain-house/` together.

## Layout

```
src/page.html        page shell: head, markup, and the include list (load order)
src/styles.css       page styles
src/model.json       the data model, exposed to the page as MODEL
src/vendor/          three.js r147 (MIT) and its OrbitControls, as they were in the page
src/engine/          ENG: geometry, parts, structure, pricing, checks, schedule (no DOM; also runs in Node)
src/scene.js         SCN: engine parts to three.js meshes
src/real.js          REAL: the Realistic view (sky light, textures, terrain, trees, grass, snow, weather, footprints, post pass)
src/assets/          files the page loads at run time: the Realistic view's textures
src/viewer.js        startViewer(): renderer, camera views, walk view, sun, layers, section cut
src/plan.js          PLAN: the page's floor plan
src/drawings/        DWG: the drawing set, one SVG per sheet
src/page/            APP, COST, BUILD, DWGUI: the page UI
build.mjs, check.mjs, test.mjs, print-pdf.mjs, lib.mjs   the scripts above
prompts/             price-check.md, a prompt for re-checking the estimate's prices against 2026 sources, and
                     price-check.mjs, which refreshes that prompt's appendix from model.json (not part of the build)
```

`page.html` pulls files in with `<!--@include path-->`, which is replaced by that file's text minus one trailing newline, so files end in a newline and the shell's line breaks separate them. Scripts share globals (`MODEL`, `ENG`, `DWG`, ...) in that order, so a new file goes into the include list after what it uses.

## Realistic view

The 3D model opens in the Realistic view, `src/real.js`. The Realistic chip turns it off, and `?plain` in the address (`/mountain-house/?plain`) opens the page in the plain view. The plain view, the flyby and the drawing set cover render exactly as they did before the Realistic view existed: the PDF's cover is still drawn from the plain view, and turning Realistic off puts the plain view back exactly. While it is on, it adds:

- A sky and the light it gives: a blue sky with a sun glow and fair-weather clouds, the same sky as an environment map, and a haze that matches the horizon.
- The building's own materials, upgraded and put back when it turns off. Paint colors are treated as sRGB, the siding and seams get normal maps, and wood and gravel get photo textures (the drive with wheel ruts). On desktop the glass and metal reflect the real surroundings, from a cube captured once the sun or season settles.
- Rolling ground beyond the lot and a ring of peaks, and the leach field as a low grassy rise in place of the plain view's placeholder. The peaks are shaded per pixel from one small noise texture: forest below the treeline, rock on the steep faces, snow where the slope holds it, and thicker haze low down.
- Engelmann spruce, lodgepole pine and aspen where the plain view's trees stand. Beyond the lot and up the lower slopes, the forest is baked impostors: each kind of tree is drawn once into an atlas (colors, and normals with how much snow it holds), and every far tree is two crossed quads lit with those normals, in one draw. On the slopes they grow in clumps with open snow between. A forest map drawn from the trees' own positions shades the ground under them and casts their shadows, so they stand on the ground rather than over it.
- Summer grass and wildflowers.
- Winter snow: a rounded roof blanket that curls over the north eave, drifts, tree wells, and plowed gravel with windrows.
- Weather, from the Weather card beside the model (see below).
- A post pass for ambient occlusion and filmic tone.

### Snow depth, weather and walking

The Weather card shows while the Realistic view is on.

- **On the ground** sets the snow depth in the open, 2 to 72 in (16 in when the page opens). The ground and the roof blanket are each built at 2, 16 and 72 in and blended between those shapes in the vertex shader (three.js morph targets, positions and normals), so the depth can change every frame and the shadows follow (the shadow pass blends the same shapes). `snowSite()` and `snowDepth()` in `real.js` give the depth at a point. At 16 in they give the site as it was first shaped; under more snow the drifts, plow banks and pile get wider as well as taller. The trees carry less snow under a thin cover.
- **Clear, Overcast, Snowing** (Rain in summer). Overcast swaps the sky for an even gray and takes away nearly all the direct sun. Snow and rain are a few thousand points or short lines in a box that travels with the camera, at real sizes and speeds (a flake about a third of an inch falling 3.4 ft a second, rain at 27), and the view closes in to a few hundred yards in the heaviest snow. Nothing falls under a roof. Rain darkens the ground.
- **Snowfall** is the rate, 0.25 to 3 in an hour. While it snows in winter the depth goes up at that rate, times the chosen speed: real time, an hour a minute, or an hour in 10 seconds (the default, since an inch an hour is too slow to see). New snow loads the branches, six inches for a full load, and they shed it over half a day. Turning snowfall on also turns on the Snow chip, which shows the roof blanket. While it snows the plowed drive, parking pad and walk fill too: the first dusting leaves the stones showing, then it covers them and builds up at the same rate (only falling snow, not the slider, and never deeper than the snow in the open). The card shows how much has built up there; Plow it clears it back to the gravel, prints and all. The windrows and the plow pile don't grow, the time of day does not move, and snow does not melt.
- **Walk** (with the camera views) puts the camera 5.5 ft above the snow, gravel or grass, at a 62 degree field of view. W, A, S, D or the arrow keys walk at 4.6 ft a second and Shift runs; a drag looks around; touch screens get a thumb pad. `REAL.ground(x, z)` gives the height and whether a building, post or trunk is in the way, from the same depth function as the mesh. Walking stops at the edge of the lot's own trees, since the forest beyond is flat pictures. Esc, the Walk chip or any view chip leaves.
- **Footprints.** In winter, walking puts a boot down every 2.4 ft covered (4.3 ft running), left and right of the line you walk, with the toes pointing the way you face. Stopping brings the feet together. A boot sinks about 3 in into settled snow and nearly all the way through new snow that hasn't settled (new snow settles over about a day), up to 20 in, and the eyes sink with it. There are no prints on bare plowed gravel or in summer; in the drive's new snow a boot sinks through it and a print lies on the gravel, filling in and rising with that snow, wherever it is a grid step in from the gravel's edge. Nor are there prints where the snow bends too sharply between the ground mesh's grid points (the plow pile's lumps, the edge of the plow's cut) for the mesh to keep from cutting into one. Elsewhere a print is drawn as if a quarter foot nearer, in depth only, so the mesh's straight segments don't clip it. Each print is a card lying on the snow and lit like it. The shader marches the view ray down into a boot-shaped height field (parallax occlusion): lug tread in packed snow, soft crumbled walls in powder, a slot dragged forward out of deep powder, a lumpy rim, spray past the toe when running, and the walls shading the floor from the sun on desktop. The card's corners carry their height under all three snow shapes, so it follows the snow at any depth and on any slope. Each print remembers how much snow had fallen when it was made. New snow since then softens the tread first, then slumps the walls, then makes the print shallower, and it is gone after about 1.7 times its depth. Adding snow with the slider counts as new snow. Up to 1,200 prints are kept (400 on phones), and a design change clears them.

Phones and other touch screens get a lighter version aimed at 60 fps on an iPhone 13 Pro. It drops the post pass, draws at 1.5 times the screen's pixels instead of 2, and uses smaller tree pictures, fewer distant trees and a coarser peak mesh, half the grass, a smaller shadow map and no reflection cube. That comes to about 0.6 million triangles a frame in summer, against 1.75 million before the trim.

On any device, a frame-rate guard watches the first seconds after the view turns on, starting once the textures are in (or after 6 seconds if they never arrive), so the page loading around it doesn't count against the device. If frames come slower than about 45 fps, it steps down in this order: half the grass and half the falling snow or rain, a lower pixel ratio, then no post pass on desktop, or a quarter of the grass and no tree shadows on phones. A browser that caps animation at 30 fps to save power also gets these steps.

The textures load from `assets/textures/` beside the page, about 2 MB, when the page opens (or when the view is first turned on, after `?plain`). Until they arrive, or if they can't load (a `file://` page), the same surfaces show in plain colors.

Textures are CC0 from [Poly Haven](https://polyhaven.com), resized to 1K or 512 px and saved as WebP:

| File prefix | Poly Haven asset | Authors |
|---|---|---|
| `snow_` | Snow 02 | Rob Tuytel |
| `meadow_` | Rocky Terrain 02 | Amal Kumar |
| `gravel_` | Gravel Floor 02 | Jenelle van Heerden, Dimitrios Savva |
| `bark_` | Pine Bark | Dimitrios Savva |
| `planks_` | Brown Planks 09 | Rob Tuytel |

The needles, leaves, flowers, aspen bark, siding and seam normal maps are drawn in the page.

The page keeps `<meta name="robots" content="noindex">` and the inline script that adds the trailing slash to `/mountain-house`; both are in `src/page.html`.

## History

The page was last generated in the claude.ai artifact "Rime Cabin" (https://claude.ai/artifact/LvR9hEkCPDjVfhYdDGtDNR). This folder was split out of the published page on 2026-10-13, after the budget was removed from it, and rebuilds that page byte for byte. The claude.ai artifact is retired: it still shows the budget and doesn't get later changes.
