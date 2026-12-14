#include <EGL/egl.h>
#include <EGL/eglext.h>
#include <GLES2/gl2.h>
#include <GLES2/gl2ext.h>
#include <android/bitmap.h>
#include <cstring>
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

    static thread_local std::vector<EGLint> region;
    region.resize(count * 4);
    env->GetIntArrayRegion(rectangles, 0, region.size(), region.data());
    if (env->ExceptionCheck()) return JNI_FALSE;
    return swapWithDamage(reinterpret_cast<EGLDisplay>(static_cast<std::uintptr_t>(display)),
        reinterpret_cast<EGLSurface>(static_cast<std::uintptr_t>(surface)), region.data(), count) == EGL_TRUE;
}

extern "C" JNIEXPORT jboolean JNICALL
Java_com_fcjy_fcboard_NativeInkOutput_uploadPatch(
        JNIEnv* env, jclass, jobject bitmap, jint x, jint y, jint width, jint height, jboolean unpackRows) {
    AndroidBitmapInfo info{};
    if (AndroidBitmap_getInfo(env, bitmap, &info) != ANDROID_BITMAP_RESULT_SUCCESS ||
        info.format != ANDROID_BITMAP_FORMAT_RGBA_8888 || x < 0 || y < 0 || width <= 0 || height <= 0 ||
        uint64_t(x) + width > info.width || uint64_t(y) + height > info.height) return JNI_FALSE;

    // Keep the GLES2 packed path for panels without strided uploads.
    const bool contiguous = height == 1 || info.stride == uint32_t(width) * 4;
    const bool strided = !contiguous && unpackRows && info.stride % 4 == 0;
    static thread_local std::vector<uint32_t> pixels;
    if (!contiguous && !strided) pixels.resize(size_t(width) * height);
    void* data = nullptr;
    if (AndroidBitmap_lockPixels(env, bitmap, &data) != ANDROID_BITMAP_RESULT_SUCCESS) return JNI_FALSE;
    auto* row = static_cast<const uint8_t*>(data) + size_t(y) * info.stride + x * 4;
    if (contiguous || strided) {
        if (strided) glPixelStorei(GL_UNPACK_ROW_LENGTH_EXT, info.stride / 4);
        glTexSubImage2D(GL_TEXTURE_2D, 0, x, y, width, height, GL_RGBA, GL_UNSIGNED_BYTE, row);
        // Subsequent full-tile uploads expect tightly packed pixels.
        if (strided) glPixelStorei(GL_UNPACK_ROW_LENGTH_EXT, 0);
        AndroidBitmap_unlockPixels(env, bitmap);
        return JNI_TRUE;
    }
    for (int i = 0; i < height; ++i) {
        std::memcpy(pixels.data() + i * width, row + size_t(i) * info.stride, width * 4);
    }
    AndroidBitmap_unlockPixels(env, bitmap);
    glTexSubImage2D(GL_TEXTURE_2D, 0, x, y, width, height, GL_RGBA, GL_UNSIGNED_BYTE, pixels.data());
    return JNI_TRUE;
}
