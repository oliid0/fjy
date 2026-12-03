package com.fcjy.fcboard;
import android.os.ParcelFileDescriptor;
interface IAiRequest {
    void start(in ParcelFileDescriptor channel, String endpoint, String authorization, String idempotencyKey);
    void cancel();
}
