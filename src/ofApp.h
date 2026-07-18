#pragma once
#include "ofMain.h"

// P2PM Field — an autonomous adaptive-diffusion-with-memory field, run entirely
// on the GPU. A scalar field phi is advected by, and diffuses through, a
// conductance tensor D that remembers where flux has flowed. No discrete
// particles: the field is the whole simulation.
class ofApp : public ofBaseApp {
public:
    void setup() override;
    void update() override;
    void draw() override;
    void keyPressed(int key) override;
    void mouseDragged(int x, int y, int button) override;
    void mousePressed(int x, int y, int button) override;
    void mouseReleased(int x, int y, int button) override;

    void allocField(int q, float aspect); // (re)allocate grid from quality + aspect
    void seedFractal();       // reseed with a fresh random seed (captured in `seed`)
    void seedFractal(unsigned int s); // reseed from a specific seed (reproducible)
    glm::vec2 toField(int x, int y) const;

    // Reproducible seeding: one 32-bit `seed` drives the noise offsets, so the
    // same seed regenerates an identical field. Shown on the HUD; stored in save
    // slots so loading a slot returns to its exact field.
    unsigned int seed = 0;    // current field seed (shown on HUD)
    glm::vec2 seedOff = {0,0}; // per-seed offset for the ambient source (derived
                              // from `seed`); shifts the persistent attractor so the
                              // large-scale shape changes with the seed, not just the
                              // initial phi. Passed to the shader as uSeedOff.

    // Settings save/load: 9 numbered slots written next to the exe as
    // bin/data/slot_N.txt. Shift+F1..F9 saves, F1..F9 loads (restores every
    // tunable AND reseeds to the slot's seed for an exact reproduction).
    void saveSlot(int n);     // write all tunables + seed to slot n (1..9)
    bool loadSlot(int n);     // restore from slot n; returns false if absent

    int   quality = 2048;     // cells along the long edge (uncapped; users adjust)
    float aspect  = 1.0f;     // width/height: 1 square, 16/9 wide, 9/16 portrait...
    int w = 2048, h = 2048;
    // One RGBA32F ping-pong pair. Channels:
    //   R = phi        the wave field
    //   G = phiVel     its velocity (INERTIA — phi is a damped WAVE, not pure diffusion)
    //   B,A = Cx,Cy    directional memory = the flux direction, scaled by strength.
    //                  Stored as a 2-vector (which way the flux went); each step an
    //                  anisotropic conductance tensor D = D0*I + DANI*|C|*(Ĉ Ĉᵀ) is
    //                  built from it to drive the transport.
    ofFbo ping, pong;
    ofShader shader;         // simulation pass
    ofShader display;        // visualisation
    GLuint vao = 0;

    glm::vec2 mouse = {-1e4f, -1e4f};
    glm::vec2 mousePrev = {-1e4f, -1e4f};
    bool mouseDown = false;

    // Live-tunable aesthetics (adjust with keys; printed to console on change).
    // Defaults baked from a dialed-in look (2026-07).
    float ambAmp    = 0.232f;   // ambient activity  [ , . ]
    float ambSpeed  = 0.15f;    // ambient drift speed  [ ; ' ]
    float ambBias   = 0.35f;    // one-flow bias  [ k l ]  (0 = two competing, higher = one coherent)
    float gLim      = 0.03f;    // reinforcement cap  [ n m ]  (lower = no threads, softer channels)
    // Wave dynamics (the inertia model) — defaults from a dialed-in look.
    float uWave     = 4.66f;    // wave stiffness / liveliness  [ z x ]
    float uDamp     = 0.52f;    // wave damping  [ c v ]  (lower = more energetic, rings longer)
    float uFlow     = 130.8f;   // memory advection flow  [ b g ]
    float pulse     = 1.0f;     // global pulse/breathing rate  [ o p ]  (lower = slower)
    float mouseStr  = 0.6f;     // mouse injection strength  [ j J ]
    float zoom      = 2.0f;     // display zoom  [ - = ]
    float hueShift  = 0.12f;    // palette hue  [ [ ] ]
    float phiBright = 0.0f;     // flow-layer brightness  [ 9 0 ]  (0 = memory-glow only)
    float exposure  = 2.15f;    // master brightness before tone-map  [ e E ]  (baked bright look)
    float whitePoint= 4.0f;     // highlight rolloff / white point  [ r R ]  (1 = tightest/punchiest;
                                //   higher engages the extended-Reinhard shoulder so exposure/E can
                                //   brighten without clipping to white. At 1.0 the tone-map is an
                                //   identity and highlights hard-clip — 4.0 gives real headroom.)
    // Multi-scale forcing + anisotropic memory smoothing (baked into the look).
    float uFractal  = 0.6f;     // continuous multi-scale forcing  [ f F ]  (0 = single-scale)
    float uMemAniso = 0.5f;     // memory smoothing along the groove  [ a A ]  (0 = isotropic)
    bool  showHud   = true;     // res/fps overlay  [ h ]
    int   fpsCap    = 60;       // frame-rate cap  [ 3 lower, 4 higher, 5 uncapped ]  (0 = uncapped)
    void printSettings();
};
