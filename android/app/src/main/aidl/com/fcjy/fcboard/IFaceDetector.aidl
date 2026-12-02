package com.fcjy.fcboard;
import android.os.ParcelFileDescriptor;
interface IFaceDetector {
    int[] detect(in ParcelFileDescriptor nv21, int width, int height, int rotation);
}
