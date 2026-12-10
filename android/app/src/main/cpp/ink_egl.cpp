#include <EGL/egl.h>
#include <EGL/eglext.h>
#include <cstdint>
#include <jni.h>
#include <vector>

extern "C" JNIEXPORT jboolean JNICALL
Java_com_fcjy_fcboard_NativeInkOutput_swapBuffersWithDamage(
        JNIEnv* env, jclass, jlong display, jlong surface, jintArray rectangles, jint count) {
    static const auto swapWithDamage = reinterpret_cast<PFNEGLSWAPBUFFERSWITHDAMAGEKHRPROC>(
        eglGetProcAddress("eglSwapBuffersWithDamageKHR"));
    if (swapWithDamage == nullptr || count <= 0 || count > env->GetArrayLength(rectangles) / 4)
        return JNI_FALSE;

    std::vector<EGLint> region(count * 4);
    env->GetIntArrayRegion(rectangles, 0, region.size(), region.data());
    if (env->ExceptionCheck()) return JNI_FALSE;
    return swapWithDamage(reinterpret_cast<EGLDisplay>(static_cast<std::uintptr_t>(display)),
        reinterpret_cast<EGLSurface>(static_cast<std::uintptr_t>(surface)), region.data(), count) == EGL_TRUE;
}

extern "C" JNIEXPORT jboolean JNICALL
Java_com_fcjy_fcboard_NativeInkOutput_setDamageRegion(
        JNIEnv* env, jclass, jlong display, jlong surface, jintArray rectangles, jint count) {
    static const auto setDamageRegion = reinterpret_cast<PFNEGLSETDAMAGEREGIONKHRPROC>(
        eglGetProcAddress("eglSetDamageRegionKHR"));
    if (setDamageRegion == nullptr || count <= 0 || count > env->GetArrayLength(rectangles) / 4)
        return JNI_FALSE;

    std::vector<EGLint> region(count * 4);
    env->GetIntArrayRegion(rectangles, 0, region.size(), region.data());
    if (env->ExceptionCheck()) return JNI_FALSE;
    return setDamageRegion(reinterpret_cast<EGLDisplay>(static_cast<std::uintptr_t>(display)),
        reinterpret_cast<EGLSurface>(static_cast<std::uintptr_t>(surface)), region.data(), count) == EGL_TRUE;
}
