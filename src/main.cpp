#include "ofMain.h"
#include "ofApp.h"

#ifdef _WIN32
#include <windows.h>
#endif

int main() {
#ifdef _WIN32
    SetProcessDPIAware();
#endif
    ofSetupOpenGL(800, 800, OF_WINDOW);
    ofRunApp(new ofApp());
}
