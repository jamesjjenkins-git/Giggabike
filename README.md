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

`ride3d.html` (or **GIGGABIKE 2084** on the title menu) is a 3D racer on **Neo Coast**: a long, flowing course (about two and a half minutes) on a raised neon highway that swoops, climbs and banks through a megacity at night. It still uses the shared bike physics (jumps, landings, engine heat, boost pads), on a course built for flow.

- **Smooth course:** rolling crests, dips, whoops, table-tops and launch ramps that ease up to a lip and land you on a long downslope. There are no walls or gap jumps.
- **Drift handling:** lanes are a guide, not rails. The bike slides across with momentum, and bends push you to the outside, so you steer into them.
- **Pack racing:** the bike accelerates on its own, and the CPU riders run at your pace. You boost to *pass*, not to keep up.
- **Slipstream:** tuck in behind a rider in the same lane to get a higher top speed while your engine cools. Then pull out and boost past. Rear-ending someone knocks your speed off, and only a hard hit crashes you.
- **Looks:** bloom, a glossy reflective hex-grid deck, light-cycle bikes with light trails, holographic arches, skyscrapers, flying traffic, a ringed planet and a holographic HUD. If the frame rate stays low, the render resolution drops automatically.

Modes are Race (5 CPU riders) and Time Trial, and the HUD shows the sector (1–3) and your position.

**Control style:** DRIFT for now. The CONTROLS menu option is hidden; set `SHOW_CONTROLS` in `js/ride3d.js` to bring back HEAT and BURNOUT. In multiplayer, the host's choice applies to everyone.
- **HEAT:** hold X to boost. It builds engine heat, and you overheat if you overdo it.
- **DRIFT:** Farmyard Rally's nitro and drift.
  - **Nitro:** you start with 2 nitro charges. Tap Space or NITRO for a 1.6 s burst, with no heat. You hold up to 5 charges. You earn more by:
    - riding over yellow pads (+1 each)
    - drifting while turning (+1 per 2.5 s)
    - slipstreaming (+1 per 3 s)
    - not leading: a steady catch-up trickle (+1 per 5 s)

    The NITRO bar shows the next charge filling.
  - **Drift:** hold X, Shift or DRIFT. You carry your speed and line through bends (without drifting, a bend lowers your top speed and pushes you wide), and change lane faster. Steer the other way to swing into the opposite slide. Let go after 0.35 s or more for a speed kick: the longer you drifted, the bigger it is (a 1 s drift takes you from about 235 to 350).
  - **Slipstream:** tucked in behind a rider in the same lane, you're pulled toward them. Your top speed rises to 12% above theirs, and you pick up speed 2.5× faster.
  - **CPU riders** drift some bends and save nitro for overtakes.
- **BURNOUT:** a boost meter you earn by racing hard, in the style of Burnout. There's no engine heat.
  - **The meter** has 3 bars, and you start with 1. X (BOOST) fires a bar as a 2.8 s burst. Hold it to chain into the next bar, and a takedown mid-burst adds time to it.
  - **Earning it:** a takedown (spinning someone out) is worth a full bar. Shoves, clean big-air landings, yellow pads, cyan boost pads and slipstreaming add smaller amounts. Riders further back earn faster.
  - **Losing it:** getting spun out costs half a bar.
  - **Seeing it:** your helmet glows by how many bars you have (white while one is burning). Every bike's underglow brightens as its meter fills, so you can see who's dangerous.
  - **Balance** (scripted riders, average of 8 races): auto throttle 6th, boosting every bar about 4th, boosting plus takedowns about 2nd with 5 wins in 8.

**Camera:** choose 45° (the default), SIDE or CHASE in the menu, or press `C` during a race. CHASE adds a small live side-cam window.

**Controls:** the keys are the same in every camera view.

| Action | Keys |
| --- | --- |
| Brake | `Z` |
| Boost (faster, heats the engine) | `X` |
| Steer left / right | `←` / `→` |

There is no lean in 3D. In the air the bike lines itself up for the landing.

On touch, the buttons read BRAKE and BOOST, and the d-pad's left and right steer. The 3D mode loads three.js (pinned to 0.160.0) from the jsDelivr CDN, so it needs a network connection the first time it loads.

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
js/course3d.js            3D course: smooth height profile + the banked curve it is laid along
js/ride3d.js              3D renderer (three.js + post-processing), drift handling, pack AI, cameras, game loop
```

## Race a friend (multiplayer)

Up to four iPhones nearby can race each other in Giggabike 2084. Pick **RACE A FRIEND**: one phone hosts, and the others join from the list of races nearby. Empty grid places go to CPU riders.

Phones find each other with Apple's Network framework (Bonjour, plus peer-to-peer Wi-Fi), so you don't need a router or the same Wi-Fi. The first time, iOS asks to allow finding devices on the local network. The lobby, race start and resyncs go over TCP, and race inputs over UDP.

This is ported from Farmyard Rally (`hay-roller`), and works the same way:
- **Lockstep:** every phone runs the same race from the host's seed, and only inputs travel. Your input is used a few frames after you make it, which hides the trip to the other phones. That delay is set from the round trip measured in the lobby, then adjusts itself during the race.
- **Prediction:** what's drawn is the confirmed race run on to your newest input, so your own bike answers at once. The race never freezes for a late packet unless a phone falls more than half a second behind.
- **Resync:** phones compare race fingerprints. If a guest drifts, the host sends it the whole race and it carries on from there.
- **Dropouts:** a player who leaves is taken over by a CPU rider on every phone at the same frame.
- **Finishing:** the race ends when every human is home, or 25 s after the first one.
- **Pause:** in multiplayer the race doesn't stop. II opens a menu with RESUME and LEAVE RACE (END RACE FOR EVERYONE on the host).

Code:
- `js/race3d.js` is the race as a pure, deterministic simulation: seeded random numbers, an input codec, `hashState`, `snapshot`/`restore` and `cloneRace`. Single player uses it too.
- `js/net/link.js` (transports), `js/net/party.js` (lobby) and `js/net/lockstep.js` (race netcode) are ported from Farmyard Rally.
- `plugins/giga-link` is the native iPhone side (Swift, Network framework). Its service is `_giggabike._tcp` / `_giggabike._udp`, which must match `NSBonjourServices` in `ios/App/App/Info.plist`.
- Bump `PROTOCOL` in `js/net/party.js` when anything phones say to each other changes. Phones also refuse to race a different build of the race sim.

Testing:
- `npm test` races 2–4 fake phones over a laggy, lossy network, and checks that every phone sees the same race. It also covers resyncs, dropouts and a whole race to the finish.
- In a browser, open `ride3d.html?link` in two tabs to race over a BroadcastChannel.
- For real phones, install on two iPhones. Simulators don't reliably receive the invitation.

## iPhone app

The `ios/` folder is a Capacitor app for Giggabike 2084 only (the 2D game isn't in the app). three.js is bundled, so it plays offline. Only the web fonts need a connection; without them it falls back to system fonts. It's landscape on iPhone, uses the scene lifecycle (needed on iOS 27, and for the foldable iPhone's two screen sizes), and is signed with automatic signing.

```sh
npm install          # Capacitor + three.js
npm run ios:sync     # build www/ and copy it into the iOS project
```

Then open `ios/App/App.xcodeproj` in Xcode and run it on your phone. Or, from the command line:

```sh
cd ios/App && xcodebuild -scheme App -destination 'id=<device-udid>' -derivedDataPath ../DerivedData -allowProvisioningUpdates build
xcrun devicectl device install app --device <device-udid> ../DerivedData/Build/Products/Debug-iphoneos/App.app
```

`scripts/build-www.mjs` makes the app's `www/`: `ride3d.html` becomes the start page, only the 3D game's modules are copied (plus `js/net`), and the three.js imports point at the bundled copy.
