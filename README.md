# P2PWM Field

**P2PWM — Point-to-Point Wave Memory.** Each point drives its neighbours, the
disturbance travels as a wave, and the medium remembers which way it flowed.

An OpenFrameworks/GLSL field shader whose memory is of a *wave's* grain: it carves,
remembers, and reuses its own channels. Running on the GPU, that makes it
self-growing — it behaves less like a simulation settling to rest and more like a
living tissue maintaining its own circulation: luminous branching filaments threading
the edges of dark, breathing voids. It runs on its own forever, responds to the mouse,
and is tuned entirely from the keyboard.

![P2PWM Field in motion](preview.gif)

**▶ [Try it live in your browser](https://cbeffd.github.io/p2pwm-field/)** — a
WebGL2 build of the same field, no install. Works on desktop and mobile.

```
# build with the OpenFrameworks makefiles or open p2pwm_field_demo.sln, then:
./bin/p2pwm_field_demo        # starts on its own
```

Jump to: [try it live](https://cbeffd.github.io/p2pwm-field/) ·
[what you see & controls](#what-you-see) · [the model](#the-model) ·
[build](#build--run)

Built with OpenFrameworks and GLSL. Runs at any resolution and aspect ratio.

---

## The model

The distinctive move is in the transport. Adaptive-conductance field models — the
Physarum / Cai–Hu / structure-tensor lineage this grows out of — move their driving
field by **diffusion**, or solve it from an elliptic (Darcy/Poisson) pressure: the
field is *dissipative*, first-order in time, and everything relaxes toward
equilibrium. Here the transported field is a **damped wave** instead — second order
in time, so a disturbance *propagates and overshoots* rather than smearing away, and
the conductance memory records the grain of that *wave* — the direction `∇φ` it leaves as it passes — rather than the grain a slow diffusion would leave.
Wave-driven adaptive conductance is the piece's technical core; the living-system
behaviour is what it produces.

Concretely, the rule is: **give a field momentum and a memory of its own flow.** Push
the field and the disturbance travels as a wave; wherever it flows it wears a
directional groove into the medium; and those grooves make it easier to flow the same
way again. Motion carves, the carving remembers, the memory steers the next motion.
Fed continuously by turbulence at several scales, that feedback never runs down — it
keeps building and maintaining a branching network of channels, the way a vascular
system holds its own shape. (There is no biology in here — just this flow rule, which
happens to grow tissue-like structure.)

In equations, two coupled fields evolve every frame, entirely in a fragment shader:

```
∂²φ/∂t² = c²·∇·(D∇φ)  −  β·∂φ/∂t  −  (u·∇)φ  +  s        (φ: a damped, advected wave)

∂C/∂t   = −γ·C  +  κ·∇φ                                   (C: directional memory — a
                                                          vector aligned with ∇φ,
                                                          |C| = strength)

D, u    derived from C                                    (D: an anisotropic conductance
                                                          TENSOR, higher along C's
                                                          direction; u: advection from C)
```

- **φ** is a scalar field with a **velocity** (`∂φ/∂t`), so a disturbance
  *propagates and overshoots* as a wave rather than monotonically relaxing. The
  restoring force is the anisotropic diffusion operator `∇·(D∇φ)`; `β` damps it so
  it doesn't ring forever; `(u·∇)φ` advects it along the flow.
- **C** is the **memory**: a conductance vector reinforced toward the gradient `∇φ`
  — the grain the wave leaves — with slow decay `−γC`. It records not just *that* the
  wave passed but *which way* — so the medium becomes easier to traverse along the directions it
  has been traversed before.
- **D** is an anisotropic **conductance tensor** built from `C` — it conducts more
  strongly *along* the remembered direction, and because it's a real tensor (not an
  axis-by-axis approximation) a groove running diagonally flows just as freely as one
  running straight across. **u** (the advection velocity) is taken from `C` too, so
  the memory drives the transport. Wherever the field has flowed, it flows more
  easily again, in that direction.
- The source `s` is **multi-scale**: biased, slowly-drifting noise injected at
  several scales at once, so turbulence keeps cascading and the field stays alive and
  fractal the whole time it runs — never relaxing to a uniform equilibrium.
- The memory is smoothed **along its own grain** (anisotropically), so channels stay
  sinuous and continuous instead of being rounded off — the network holds together.

Why it reads as alive: the popular field shaders are *memoryless* — a value diffuses,
reacts, and settles. The models that do carry memory (adaptive conductance — Physarum,
Cai–Hu) remember **diffusively**: the driving field still relaxes. Here the memory is
of a **wave's** grain — the field has momentum and overshoots, the medium keeps a
directional memory of how it moved, and that memory is reinforced along its own grain
and kept energised by multi-scale forcing. The result is a system that doesn't
converge — it grows, branches, and maintains a circulation, which is why it looks like
tissue rather than a settling fluid. The whole rule is still small enough to read in
the shader in one sitting.

## Implementation

- OpenFrameworks 0.12+, GLSL `#version 150`. One fragment-shader pass per substep
  over a fullscreen triangle; ping-pong `GL_RGBA32F` FBO. Alpha blending is
  disabled so all four channels carry data.
- **FBO layout:** `R = φ`, `G = ∂φ/∂t` (the wave velocity), `B,A = Cx,Cy` (the
  directional conductance memory).
- **Wave integration** is explicit (`vel += dt·accel; φ += dt·vel`); stability is a
  CFL condition on `c²·D·dt²`. Higher resolution relaxes the limit (each step is a
  smaller physical distance), which is why the field takes much higher stiffness
  and flow at large grids. The `pulse` control scales `dt`, so lowering it both
  slows the motion and increases stability.
- The memory is smoothed with a 9-point stencil that blends between **isotropic**
  and **along-the-grain** (directional) smoothing, so channels can be kept sinuous
  instead of rounded off. The reinforcement gradient is **limited** so steep fronts
  can't sharpen into numerical artifacts.
- The ambient source is **multi-scale**: several noise octaves at different spatial
  frequencies, each drifting independently, summed as continuous forcing.
- **Display** applies exposure before an extended-Reinhard tone-map with a white
  point (so brightness rolls highlights off instead of clipping), screen-blends the
  φ flow layer over the memory glow, and hue-rotates the palette.
- All spatial constants scale with resolution, so the look is identical at any
  size and aspect — just finer.
- Mouse injection is done in the shader (no per-frame CPU readback), so
  interaction never stalls the GPU even at very high resolution.

## Building on it

The sim is tiny (~100 lines of shader, no loops, a couple dozen samples per pixel,
one `RGBA32F` target) but its richness comes from **accumulated state and feedback**,
not per-frame compute. That makes it cheap enough to bolt onto heavier shaders as an
"add life" pre-pass — it's a **substrate, not a renderer**. Some directions it opens:

- a directional flow / displacement map to **domain-warp** raymarched SDF scenes
- an **evolving living texture** (albedo / emission) on 3D surfaces — never repeats
- **turbulence with history** for volumetrics (vs. stateless curl noise)
- a control field for **particle stigmergy** — particles steer along the grain and
  carve it further

Honest constraints if you go this way: it's a full simulation, so it needs its **own
ping-pong persistent-state pass** — you sample its output, you can't paste it into
another shader's `main()`. Its output is **2D** (you supply the 2D→3D mapping), and it
composes best with things that *want* to look alive — it fights hyper-realism. Its
unique value is **persistent, self-organizing directional structure**, which stateless
noise can't produce.

## Performance

Simulation resolution (`quality` = cells along the long edge) is uncapped and the
sim is entirely GPU-bound. Measured uncapped on an RTX 4070 Super:

| Resolution | Frame rate |
|---|---|
| 2048² | ~571 fps |
| 4096² | ~145 fps |
| 6912² (~48M cells) | ~51 fps |
| 10240² (~105M cells) | ~24 fps |

Use `1`/`2` to match your GPU and `3`/`4`/`5` to cap or uncap the frame rate.

## Build & run

Standard OpenFrameworks project (oF 0.12+).

1. Point the build at your OpenFrameworks install. The Visual Studio files use
   the placeholder `PATH_TO_OPENFRAMEWORKS` in **two files** — replace it with
   your OF root (e.g. `C:\of_v0.12.1`) in **both**:
   - `p2pwm_field_demo.vcxproj` — the two `openFrameworks{Release,Debug}.props`
     imports.
   - `p2pwm_field_demo.sln` — the `openframeworksLib` project reference.

   Or simply regenerate the project with the OpenFrameworks Project Generator,
   which fills these in for you. On makefile platforms, place this folder under
   `OF/apps/myApps/` as usual.
2. **Visual Studio 2022 (or newer)?** The project files ship targeting the
   VS2019 toolset (`v142`), and the referenced `openframeworksLib` project pins
   `v142` too. If you only have a newer toolset installed, either:
   - open the solution and choose **Project → Retarget Solution** (retargets to
     your installed toolset, e.g. `v143`), or
   - build from the command line forcing the toolset:
     `msbuild p2pwm_field_demo.sln /p:Configuration=Release /p:Platform=x64 /p:PlatformToolset=v143`

   (Built and verified with oF 0.12.1 + MSBuild 17, toolset `v143`.)
3. Open `p2pwm_field_demo.sln` (Windows) or build with the makefiles.
4. Source / data layout:
   ```
   src/ofApp.cpp   src/ofApp.h   src/main.cpp
   bin/data/shaders/p2pwm.vert    p2pwm.frag
   bin/data/shaders/display.vert  display.frag
   ```
5. Build and run — it starts on its own.

No external addons — pure oF + GLSL.

### Web build (WebGL2)

**Live: <https://cbeffd.github.io/p2pwm-field/>** — no install, runs in any
WebGL2 browser (desktop and mobile).

A browser port of the same field lives in `web/` — the same sim and display
shaders running in WebGL2, with touch controls and shareable-link state (the
whole look round-trips through the URL, and a "source ↗" link on the page points
back here). It's static: serve the folder over HTTP and open `index.html` (e.g.
`python -m http.server` from `web/`, then visit `localhost:8000`). No build step.
The `.github/workflows/pages.yml` workflow deploys it to GitHub Pages on push.

Add `?debug` to the URL for an on-screen diagnostic panel (device pixel ratio,
grid size, GL errors, live field ranges, and a stability readout) — handy for
reporting device-specific issues.

---

## What you see

The model is what makes the picture: motion carves the memory, the memory steers
the next motion, and the field never settles the same way twice. On screen it grows
a network of glowing channels around dark, slowly-breathing voids — vasculature,
mineral veins, tissue under a microscope, depending on how you tune it. Disturb it
with the mouse and the network reroutes; leave it alone and its own internal
turbulence keeps it building and reshaping, never repeating. Nothing here is a
recording — every run grows differently.

### Playing with it

It starts and runs on its own. But you can:

- **Drag the mouse** over it to inject energy and stir it.
- **Adjust the parameters** with the keys below. Every change prints the current
  values, so a look can be reproduced from the numbers.
- **Press SPACE** to reseed with a new random field. Each field has a **seed**
  (shown on the overlay); the same seed regenerates the same field.
- **Save a look** to a slot with `Shift`+`F1`–`F9`, and bring it back later with
  `F1`–`F9` — it restores every parameter and reseeds to the exact field.

### Controls

Each pair of keys nudges a setting down / up.

**Dynamics**

| Keys | Parameter |
|---|---|
| `z` `x` | wave energy — wave speed `c` (calmer ↔ livelier, faster ripples) |
| `c` `v` | damping `β` — how long ripples linger (energetic ↔ quick to settle) |
| `b` `g` | advection strength — how much φ streams along the memory `C` |
| `o` `p` | pulse / `dt` scale — overall rate (slower ↔ faster) |
| `,` `.` | ambient source amplitude `s` |
| `;` `'` | ambient source drift speed |
| `k` `l` | source structure — one current ↔ two currents in tension |
| `f` `F` | multi-scale forcing — single-scale ↔ fractal texture at every scale |
| `a` `A` | memory grain — isotropic ↔ smoothing follows the groove (more sinuous channels) |
| `t` `y` | mouse injection strength |

**Rendering**

| Keys | Parameter |
|---|---|
| `[` `]` | palette rotation through the spectrum |
| `e` `E` | exposure — overall brightness (highlights roll off, no blow-out) |
| `r` `R` | highlight rolloff / white point — earlier clip ↔ more headroom |
| `9` `0` | brightness of the φ flow layer (0 = show only the conductance channels) |
| `-` `=` | zoom in / out |
| `n` `m` | channel sharpness — softer ↔ sharper |

**Display**

| Keys | Parameter |
|---|---|
| `1` `2` | simulation resolution (up to what the GPU can take) |
| `6` `7` `8` `w` | aspect: square / widescreen / portrait / ultrawide |
| `3` `4` `5` | frame-rate cap: down / up / uncapped |
| `h` | hide/show the info overlay |
| `SPACE` | reseed with a new random field |

**Presets & seeds**

Every field grows from a single **seed**, shown on the overlay. The same seed
regenerates an identical field, so a look is reproducible from its number — and
the resolution scaling means a saved field looks the same at any grid size, just
finer.

| Keys | Action |
|---|---|
| `SPACE` | reseed with a new random field (its seed is shown on the overlay) |
| `Shift`+`F1`–`F9` | **save** the current look to a numbered slot |
| `F1`–`F9` | **load** a slot — restores every parameter *and* reseeds to its exact field |

Slots are written as plain-text `bin/data/slot_N.txt` (human-readable and
hand-editable), storing every tunable plus the seed, resolution and aspect.

## License

[MIT](LICENSE) © cbeffd.

Free to use, modify, and distribute — commercial or not — as long as the copyright
notice is preserved.

---

Built with [Claude Code](https://claude.com/claude-code).
