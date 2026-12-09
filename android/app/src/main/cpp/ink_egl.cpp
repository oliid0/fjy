#include <EGL/egl.h>
#include <EGL/eglext.h>
#include <cstdint>
#include <jni.h>

extern "C" JNIEXPORT jboolean JNICALL
Java_com_fcjy_fcboard_NativeInkOutput_swapBuffersWithDamage(
        JNIEnv*, jclass, jlong display, jlong surface,
        jint left, jint bottom, jint width, jint height) {
    static const auto swapWithDamage = reinterpret_cast<PFNEGLSWAPBUFFERSWITHDAMAGEKHRPROC>(
        eglGetProcAddress("eglSwapBuffersWithDamageKHR"));
    if (swapWithDamage == nullptr) return JNI_FALSE;

    EGLint rectangle[] = {left, bottom, width, height};
    return swapWithDamage(reinterpret_cast<EGLDisplay>(static_cast<std::uintptr_t>(display)),
        reinterpret_cast<EGLSurface>(static_cast<std::uintptr_t>(surface)), rectangle, 1) == EGL_TRUE;
}
