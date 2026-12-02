package com.fcjy.fcboard;
import android.os.ParcelFileDescriptor;

interface IEnhancement {
    void load(in ParcelFileDescriptor pcm);
    int process(int frames, int phase, int nextFrames, int nextPhase, int nextCapacity,
        int channels, int rate, int level, boolean reset);
}
