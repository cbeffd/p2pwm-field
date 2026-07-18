#include "ofApp.h"
#include <GL/gl.h>
#include <cmath>     // std::lround for the res-invariance substep count
#include <fstream>   // settings save/load slots

// Adaptive-diffusion-with-memory, plus an advection term so phi flows (stays
// active) instead of only smoothing to rest. All dynamics run in the shader.
// phi = a scalar field with inertia (a damped wave); C = a directional memory
// from which an anisotropic conductance tensor is built each step. A gentle
// ambient source keeps it self-running; the mouse can inject extra phi.

//--------------------------------------------------------------
void ofApp::setup() {
    ofSetWindowShape(1000, 1000);   // on-screen window (display size)
    ofSetVerticalSync(false);       // off so uncapped fps runs free
    ofSetFrameRate(fpsCap);
    ofEnableArbTex();
    ofDisableAlphaBlending();

    shader.load("shaders/p2pwm.vert", "shaders/p2pwm.frag");
    display.load("shaders/display.vert", "shaders/display.frag");
    if (!shader.isLoaded() || !display.isLoaded())
        ofLogError() << "Shader failed to load!";

    allocField(quality, aspect);   // allocate the simulation grid

    glGenVertexArrays(1, &vao);
    seedFractal();
    ofLogNotice() << "Adaptive diffusion + advection. SPACE reseeds. Drag to inject phi.";
}

//--------------------------------------------------------------
// Allocate the sim grid from a QUALITY (cells along the long edge, uncapped) and
// an ASPECT ratio (width/height). w,h derived from them. Reseeds. All spatial
// constants scale with `quality` so the LOOK is identical at any resolution.
void ofApp::allocField(int q, float aspect) {
    quality = std::max(256, q);
    if (aspect >= 1.0f) { w = quality; h = (int)(quality / aspect); }   // landscape/square
    else                { h = quality; w = (int)(quality * aspect); }   // portrait
    w = std::max(64, w); h = std::max(64, h);
    ping.allocate(w, h, GL_RGBA32F);
    pong.allocate(w, h, GL_RGBA32F);
    // Match the on-screen window to the field's aspect (fit within a sane size).
    int winLong = std::min(1200, quality);
    if (aspect >= 1.0f) ofSetWindowShape(winLong, (int)(winLong / aspect));
    else                ofSetWindowShape((int)(winLong * aspect), winLong);
    seedFractal();
    ofLogNotice() << "field = " << w << " x " << h << "  (quality " << quality
                  << ", aspect " << aspect << ")";
}

//--------------------------------------------------------------
// Seed: a fractal spread of phi disturbances at multiple scales (so there is
// structure to flow and diffuse), and conductance at faint organic baseline.
// Noise frequencies scale by (800/res) so structure is the same PHYSICAL size at
// any resolution.
// Pick a fresh random seed and reseed. SPACE calls this; the chosen seed is
// captured in `seed` (shown on the HUD) so the field can be reproduced later.
void ofApp::seedFractal() {
    seedFractal((unsigned int)ofRandom(1, 2000000000));
}

// Reproducible reseed: `s` deterministically drives the three noise offsets, so
// the same seed always regenerates an identical field regardless of resolution.
void ofApp::seedFractal(unsigned int s) {
    seed = s;
    ofFloatPixels px;
    px.allocate(w, h, 4);
    float k = 800.0f / (float)quality;   // frequency scale so the look is res-independent
    // Seed openFrameworks' RNG from `s`, then draw the three noise offsets from it.
    // Deterministic per seed (same seed -> same field) AND genuinely different
    // between seeds. Distinct X/Y offsets per octave so different seeds sample
    // completely different regions of the Perlin field (not just a diagonal walk).
    ofSetRandomSeed(s);
    float s1x = ofRandom(0,4096), s1y = ofRandom(0,4096);
    float s2x = ofRandom(0,4096), s2y = ofRandom(0,4096);
    float s3x = ofRandom(0,4096), s3y = ofRandom(0,4096);
    // Offset for the ambient source (the self-running forcing that shapes the
    // PERSISTENT attractor). Large range so different seeds land in uncorrelated
    // noise regions -> the coarse void/vein layout actually changes with the seed.
    seedOff = { ofRandom(0,10000), ofRandom(0,10000) };
    for (int y = 0; y < h; ++y)
        for (int x = 0; x < w; ++x) {
            float p = 0.0f;
            p += 1.0f * (ofNoise(x*0.006f*k+s1x, y*0.006f*k+s1y) - 0.5f);
            p += 0.5f * (ofNoise(x*0.02f *k+s2x, y*0.02f *k+s2y) - 0.5f);
            p += 0.25f* (ofNoise(x*0.05f *k+s3x, y*0.05f *k+s3y) - 0.5f);
            // R=phi (seeded structure), G=phiVel=0, B,A = Cx,Cy = 0 (no memory yet)
            px.setColor(x, y, ofFloatColor(p * 2.0f, 0.0f, 0.0f, 0.0f));
        }
    ping.getTexture().loadData(px);
    pong.getTexture().loadData(px);
    ofLogNotice() << "seed = " << seed;
}

//--------------------------------------------------------------
void ofApp::update() {
    // Mouse injection is done IN THE SHADER (uniforms below) — no per-frame CPU
    // readback, so holding the mouse no longer stalls the GPU at high resolution.

    // Res invariance: all cell-unit dynamics are corrected to physical units by
    // uSimScale = quality/2048 (1.0 at the tuned res -> everything below is a
    // no-op there). Propagation is measured in cells/step, so to cover the same
    // PHYSICAL distance per frame at higher res we take proportionally more
    // substeps (4 at 2048, 8 at 4096, ...). The shader scales advection, memory
    // decay and the gradient clamp by the same factor. Together the look holds:
    // same coarse veins, just finer — not a wall of new hair-thin filaments.
    const float simScale = (float)quality / 2048.0f;
    const int SUBSTEPS = std::max(1, (int)std::lround(4.0f * simScale));
    for (int s = 0; s < SUBSTEPS; ++s) {
        pong.begin();
        shader.begin();
        shader.setUniformTexture("fieldTex", ping.getTexture(), 0);
        shader.setUniform2f("resolution", w, h);
        shader.setUniform1f("time", ofGetElapsedTimef());
        shader.setUniform1f("ambAmp", ambAmp);
        shader.setUniform1f("ambSpeed", ambSpeed);
        shader.setUniform1f("ambBias", ambBias);
        shader.setUniform1f("gLim", gLim);
        shader.setUniform1f("uWave", uWave);
        shader.setUniform1f("uDamp", uDamp);
        shader.setUniform1f("uFlow", uFlow);
        shader.setUniform1f("pulse", pulse);   // global time-scale (breathing rate)
        // mouse injection (in-shader, no readback)
        shader.setUniform2f("mouse", mouse);
        shader.setUniform1f("mouseDown", (mouseDown && mouse.x > -1000.0f) ? 1.0f : 0.0f);
        shader.setUniform1f("mouseR", 60.0f * quality / 800.0f);
        shader.setUniform1f("mouseStr", mouseStr);
        shader.setUniform1f("uFractal", uFractal);     // multi-scale forcing
        shader.setUniform1f("uMemAniso", uMemAniso);   // anisotropic memory smoothing
        shader.setUniform1f("uSimScale", simScale);    // res invariance (see above)
        shader.setUniform2f("uSeedOff", seedOff.x, seedOff.y); // per-seed ambient offset
        glBindVertexArray(vao);
        glDrawArrays(GL_TRIANGLES, 0, 3);
        glBindVertexArray(0);
        shader.end();
        pong.end();
        std::swap(ping, pong);
    }
}

//--------------------------------------------------------------
void ofApp::draw() {
    display.begin();
    display.setUniformTexture("fieldTex", ping.getTexture(), 0);
    display.setUniform2f("resolution", w, h);
    display.setUniform1f("zoom", zoom);
    display.setUniform1f("hueShift", hueShift);
    display.setUniform1f("phiBright", phiBright);
    display.setUniform1f("exposure", exposure);
    display.setUniform1f("whitePoint", whitePoint);
    glBindVertexArray(vao);
    glDrawArrays(GL_TRIANGLES, 0, 3);
    glBindVertexArray(0);
    display.end();

    // Small HUD: resolution + fps + cap, so you can push res/fps on your system.
    if (showHud) {
        ofSetColor(255);
        std::string capStr = (fpsCap == 0) ? "uncapped" : (ofToString(fpsCap) + " cap");
        ofDrawBitmapStringHighlight(
            ofToString(w) + "x" + ofToString(h)
          + "   " + ofToString((int)ofGetFrameRate()) + " fps (" + capStr + ")"
          + "   seed " + ofToString(seed)
          + "   [1/2 res  6/7/8/w aspect  3/4/5 fps  h hide]", 14, 24,
            ofColor(0,140), ofColor(255));
        ofDrawBitmapStringHighlight(
            "SPACE reseed (random)   F1-F9 load slot   Shift+F1-F9 save slot", 14, 46,
            ofColor(0,140), ofColor(255));
        ofSetColor(255);
    }
}

//--------------------------------------------------------------
glm::vec2 ofApp::toField(int x, int y) const {
    // window pixel -> field-space screen position (bottom-left origin, like vUV)
    float sx = (float)w / std::max(1, ofGetWindowWidth());
    float sy = (float)h / std::max(1, ofGetWindowHeight());
    glm::vec2 screenUV = { x * sx, h - y * sy };
    // apply the SAME zoom transform the display uses (magnified central crop),
    // so the cursor lands on the field cell actually shown under it.
    glm::vec2 ctr = { 0.5f * w, 0.5f * h };
    return ctr + (screenUV - ctr) / zoom;
}

//--------------------------------------------------------------
void ofApp::mousePressed(int x, int y, int button) { mouse = mousePrev = toField(x,y); mouseDown = true; }
void ofApp::mouseDragged(int x, int y, int button) { mouse = toField(x,y); }
void ofApp::mouseReleased(int x, int y, int button) { mouseDown = false; }

//--------------------------------------------------------------
void ofApp::printSettings() {
    ofLogNotice() << "wave=" << uWave << " damp=" << uDamp << " flow=" << uFlow
                  << " pulse=" << pulse << " mouseStr=" << mouseStr
                  << "  ambAmp=" << ambAmp << " ambSpeed=" << ambSpeed
                  << " ambBias=" << ambBias << " gLim=" << gLim
                  << "  zoom=" << zoom << " hue=" << hueShift << " bright=" << phiBright
                  << "  [exp] fractal=" << uFractal << " memAniso=" << uMemAniso
                  << " exposure=" << exposure << " whitePoint=" << whitePoint
                  << "  seed=" << seed;
}

//--------------------------------------------------------------
// Settings slots. Written as plain `key value` lines to bin/data/slot_N.txt so
// they are human-readable and hand-editable. Saved: every live tunable, plus the
// current seed / quality / aspect so a slot reproduces the exact field + look.
static std::string slotPath(int n) { return "slot_" + ofToString(n) + ".txt"; }

void ofApp::saveSlot(int n) {
    std::ofstream f(ofToDataPath(slotPath(n)).c_str());
    if (!f) { ofLogError() << "could not write slot " << n; return; }
    f << "seed "       << seed       << "\n";
    f << "quality "    << quality    << "\n";
    f << "aspect "     << aspect     << "\n";
    f << "ambAmp "     << ambAmp     << "\n";
    f << "ambSpeed "   << ambSpeed   << "\n";
    f << "ambBias "    << ambBias    << "\n";
    f << "gLim "       << gLim       << "\n";
    f << "uWave "      << uWave      << "\n";
    f << "uDamp "      << uDamp      << "\n";
    f << "uFlow "      << uFlow      << "\n";
    f << "pulse "      << pulse      << "\n";
    f << "mouseStr "   << mouseStr   << "\n";
    f << "zoom "       << zoom       << "\n";
    f << "hueShift "   << hueShift   << "\n";
    f << "phiBright "  << phiBright  << "\n";
    f << "exposure "   << exposure   << "\n";
    f << "whitePoint " << whitePoint << "\n";
    f << "uFractal "   << uFractal   << "\n";
    f << "uMemAniso "  << uMemAniso  << "\n";
    ofLogNotice() << "saved slot " << n << " -> " << slotPath(n) << "  (seed " << seed << ")";
}

bool ofApp::loadSlot(int n) {
    std::ifstream f(ofToDataPath(slotPath(n)).c_str());
    if (!f) { ofLogNotice() << "slot " << n << " is empty"; return false; }
    unsigned int fileSeed = seed;
    int   fileQuality = quality;
    float fileAspect  = aspect;
    std::string key;
    float v;
    while (f >> key >> v) {
        if      (key == "seed")       fileSeed    = (unsigned int)v;
        else if (key == "quality")    fileQuality = (int)v;
        else if (key == "aspect")     fileAspect  = v;
        else if (key == "ambAmp")     ambAmp      = v;
        else if (key == "ambSpeed")   ambSpeed    = v;
        else if (key == "ambBias")    ambBias     = v;
        else if (key == "gLim")       gLim        = v;
        else if (key == "uWave")      uWave       = v;
        else if (key == "uDamp")      uDamp       = v;
        else if (key == "uFlow")      uFlow       = v;
        else if (key == "pulse")      pulse       = v;
        else if (key == "mouseStr")   mouseStr    = v;
        else if (key == "zoom")       zoom        = v;
        else if (key == "hueShift")   hueShift    = v;
        else if (key == "phiBright")  phiBright   = v;
        else if (key == "exposure")   exposure    = v;
        else if (key == "whitePoint") whitePoint  = v;
        else if (key == "uFractal")   uFractal    = v;
        else if (key == "uMemAniso")  uMemAniso   = v;
    }
    // Reallocate only if the grid changed, then reseed to the slot's exact seed
    // so the field itself is reproduced, not just the parameters.
    if (fileQuality != quality || fileAspect != aspect) allocField(fileQuality, fileAspect);
    seedFractal(fileSeed);
    ofLogNotice() << "loaded slot " << n << "  (seed " << fileSeed << ")";
    printSettings();
    return true;
}

void ofApp::keyPressed(int key) {
    // Save/load slots on the function keys (collision-free): Shift+F1..F9 saves,
    // F1..F9 loads. Handled before the switch so modifiers can be checked.
    if (key >= OF_KEY_F1 && key <= OF_KEY_F9) {
        int n = (key - OF_KEY_F1) + 1;
        if (ofGetKeyPressed(OF_KEY_SHIFT)) saveSlot(n);
        else                               loadSlot(n);
        return;
    }
    switch (key) {
        case ' ': seedFractal(); return;
        case ',': ambAmp = std::max(0.0f, ambAmp - 0.002f); break;   // less active
        case '.': ambAmp += 0.002f; break;                            // more active
        case ';': ambSpeed = std::max(0.0f, ambSpeed - 0.15f); break; // slower drift
        case '\'':ambSpeed += 0.15f; break;                           // faster drift
        case 'k': ambBias = std::max(0.0f, ambBias - 0.05f); break;   // toward two competing
        case 'l': ambBias += 0.05f; break;                            // toward one coherent flow
        case 'n': gLim = std::max(0.01f, gLim - 0.01f); break;        // fewer threads / softer
        case 'm': gLim += 0.01f; break;                               // sharper channels (risk threads)
        // Wave dynamics:
        case 'z': uWave = std::max(0.0f, uWave - 0.02f); break;       // calmer waves
        case 'x': uWave += 0.02f; break;                              // livelier / faster ripples
        case 'c': uDamp = std::max(0.0f, uDamp - 0.01f); break;       // more energetic (rings longer)
        case 'v': uDamp += 0.01f; break;                              // more damped (settles sooner)
        case 'b': uFlow = std::max(0.0f, uFlow - 0.2f); break;        // less flow
        case 'g': uFlow += 0.2f; break;                               // more flow along memory
        case 'o': pulse = std::max(0.05f, pulse - 0.05f); break;      // slower pulse/breathing
        case 'p': pulse = std::min(2.0f, pulse + 0.05f); break;       // faster pulse
        case 't': mouseStr = std::max(0.0f, mouseStr - 0.2f); break;  // weaker mouse
        case 'y': mouseStr += 0.2f; break;                            // stronger mouse
        case '-': zoom = std::max(1.0f, zoom - 0.2f); break;          // zoom out
        case '=': zoom += 0.2f; break;                                // zoom in
        case '[': hueShift = fmodf(hueShift - 0.03f + 1.0f, 1.0f); break;  // rotate palette
        case ']': hueShift = fmodf(hueShift + 0.03f, 1.0f); break;
        case '9': phiBright = std::max(0.0f, phiBright - 0.1f); break; // dimmer flow
        case '0': phiBright += 0.1f; break;                           // brighter flow
        case 'e': exposure  = std::max(0.05f, exposure - 0.1f); break; // dimmer overall
        case 'E': exposure += 0.1f; break;                            // brighter overall (rolls off, no blow-out)
        case 'r': whitePoint= std::max(1.0f, whitePoint - 0.25f); break; // earlier highlight clip
        case 'R': whitePoint += 0.25f; break;                         // more highlight headroom
        case 'f': uFractal  = std::max(0.0f, uFractal - 0.1f); break;  // less multi-scale forcing
        case 'F': uFractal  = std::min(2.0f, uFractal + 0.1f); break;  // more multi-scale forcing
        case 'a': uMemAniso = std::max(0.0f, uMemAniso - 0.1f); break; // more isotropic memory
        case 'A': uMemAniso = std::min(1.0f, uMemAniso + 0.1f); break; // memory follows the groove
        // Resolution (adjust to your system): 1 lower, 2 higher. Cycles the grid.
        // Resolution / quality (UNCAPPED): 1 lower, 2 higher (steps of 256).
        case '1': allocField(quality - 256, aspect); return;
        case '2': allocField(quality + 256, aspect); return;
        // Aspect ratio presets.
        case '6': allocField(quality, 1.0f);        return;  // square
        case '7': allocField(quality, 16.0f/9.0f);  return;  // widescreen 16:9
        case '8': allocField(quality, 9.0f/16.0f);  return;  // portrait 9:16
        case 'w': allocField(quality, 21.0f/9.0f);  return;  // ultrawide 21:9
        case 'h': showHud = !showHud; return;
        // Frame-rate cap: 3 lower, 4 higher, 5 uncapped (see your true max fps).
        case '3': fpsCap = std::max(15, fpsCap - 15); ofSetFrameRate(fpsCap); return;
        case '4': fpsCap = std::min(1000, fpsCap + 15); ofSetFrameRate(fpsCap); return;
        case '5': fpsCap = 0; ofSetFrameRate(0); return;   // 0 = uncapped
        default: return;
    }
    printSettings();
}
