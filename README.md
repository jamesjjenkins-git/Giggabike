# Giggabike

A retro motocross racer for the browser (and, eventually, iPhone). It's a side-scrolling 2.5D track with four lanes, jumps, mud, boost pads and an engine that overheats if you lean on the turbo for too long.

All the code, pixel art and sound are made from scratch. There are no image or audio files: everything is drawn and synthesised at runtime, and there are no build steps or dependencies.

## Play

Open `index.html` through any static web server. In HD the typefaces come from Google Fonts; offline it falls back to system fonts, for example:

```sh
python3 -m http.server 8000
# then visit http://localhost:8000
```

### Hosting on GitHub Pages

Go to **Settings → Pages**, pick **Deploy from a branch**, then choose `main` and `/ (root)`.

### Controls

| Action | Keyboard | Touch |
| --- | --- | --- |
| Go (throttle) | `Z` / `J` / `Space` | **GO** |
| Turbo (faster, but heats the engine) | `X` / `K` / `Shift` | **TURBO** |
| Change lane | `↑` / `↓` | D-pad up/down |
| Lean back / forward (wheelie, or pitch in the air) | `←` / `→` | D-pad left/right |
| Pause | `P` / `Esc` | **II** |
| Mute | `M` | – |
| Menus | arrows + `Enter` | tap |

## Giggabike 2084 (3D)

`ride3d.html` (or **GIGGABIKE 2084** on the title menu) is the first track in full 3D, with a chase camera behind the bike. It runs the same track and bike physics as the 2D game, so jumps, mud, boost pads, heat, flips and crashes all behave the same. Modes are Race (5 CPU riders) and Time Trial.

The default **2084** style is the track a century on: Neo Coast, a megacity at night.
- A glossy, reflective hex-grid deck with glowing lane lines, glass barriers and holographic arches overhead.
- Light-cycle bikes with glowing rims that leave light trails.
- Skyscrapers with neon edges, rooftop beacons, flying traffic and floating holograms.
- A ringed planet in a starry sky.
- Bloom, filmic tone mapping, chromatic aberration that grows with speed, speed streaks and a holographic HUD.

**STYLE** in the 3D menu switches between 2084, NEON and CLASSIC. If the frame rate stays low, the render resolution drops automatically.

Because the camera is behind you, the controls are turned round:

| Action | Keyboard |
| --- | --- |
| Go / Turbo | `Z` / `X` (as in 2D) |
| Change lane | `←` / `→` |
| Lean back (wheelie, backflip) | `↓` |
| Lean forward (frontflip) | `↑` |

On touch, the d-pad works the same way. The 3D mode loads three.js (pinned to 0.160.0) from the jsDelivr CDN, so it needs a network connection the first time it loads.

## Styles and modes (menu)

- **STYLE: NEON / CLASSIC.** Neon is a retro neon-coast look: a synthwave sunset with a striped sun over the sea, a night city with vertical neon signs, palm trees, glowing billboards and neon ramps. Classic is the original stadium look. Each track has both looks.
- **GRAPHICS: HD / PIXEL.** HD (the default) draws at your screen's full resolution with smooth vector art, a real typeface, gradients and soft shadows. PIXEL is the original 384×216 chunky pixel look.
- **RADIO.** Three synthwave stations generated in code (no audio files), or OFF.
- **CRT FX.** Scanlines, vignette and a neon glow (bloom).
- **MODE:**
  - **Race:** race against 5 CPU riders.
  - **Time Trial:** beat the qualifying time.
  - **Stunt Run:** one lap to score points from airtime, flips, clean landings, wheelies and cash. Chain tricks to build a combo multiplier of up to x8. A crash or a sloppy landing loses the combo.
  - **Hot Pursuit:** a police cruiser chases you, and its HEAT level (1 to 5) rises every 10 seconds. It gets faster than your turbo, so you need boost pads, cooling arrows and flips to stay ahead. Crash or overheat and you get caught. Grab cash on the way.

**Flips (all modes):** in the air, tap left/right to line up your landing. Keep holding and the bike winds up into a full backflip or frontflip. Landing one cools your engine and gives you a speed boost (with slow-mo), but under-rotate and you crash.

## How it plays

- **Turbo and temperature:** holding TURBO raises your top speed, but the TEMP gauge climbs. If it fills up the engine overheats and you sit still for 3 seconds.
- **Cooling arrows:** ride over the yellow arrows on the track to reset the engine temperature straight away.
- **Landings:** in the air, lean (left/right) so the bike matches the slope you're landing on. A good landing on a downslope gives you a speed bonus. A bit off costs you speed. Way off and you crash.
- **Crashes:** you lose a couple of seconds. Mash GO to get back on the bike faster.
- **Wheelies:** lean back on the ground to pop a wheelie. This gets you through mud faster, but hold it too long and you'll loop out.
- **Mud** slows you right down. **Boost pads** (cyan) shoot you forward.
- **Rear wheels:** ride into the back wheel of a rider ahead of you and you go down.
- **Gap jumps:** you need speed to clear these. If you come up short you hit the face of the landing ramp.

### Modes

- **Time Trial:** ride solo and try to beat the qualifying time.
- **Race:** race against 5 CPU riders.

There are three tracks, each with its own look: Dustbowl (easy), Canyon Run (medium) and Thunder Ridge (hard, at night). Best times are saved in your browser.

## Code layout

```
index.html, style.css     page shell + on-screen touch controls
js/config.js              resolution, projection, physics constants
js/track.js               track generator, ramp height profiles, palettes
js/bike.js                bike physics (lanes, heat, air, landings, crashes) + CPU riders
js/render.js              2.5D oblique renderer, stands, HUD
js/sprites.js             procedural pixel-art bike/rider
js/font.js                5x7 bitmap font
js/audio.js               WebAudio engine + sound effects
js/input.js               keyboard + multi-touch
js/main.js                game states, menus, main loop
ride3d.html, ride3d.css   3D mode page shell + HUD
js/ride3d.js              3D renderer (three.js + post-processing), chase camera, 3D game loop
```

## Toward iPhone

- The game already runs full-screen and landscape when you add it to the home screen. The canvas has a fixed 384×216 logical resolution and is scaled up with nearest-neighbour filtering.
- The on-screen controls are multi-touch, so you can steer and hold GO or TURBO at the same time.
- To make a native app, wrap the folder with Capacitor (`npx cap add ios`) or a WKWebView shell. No code changes should be needed.
