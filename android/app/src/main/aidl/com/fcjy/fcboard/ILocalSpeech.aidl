package com.fcjy.fcboard;

interface ILocalSpeech {
    void prepare();
    String start(boolean separateSpeakers);
    String push(String session, in byte[] pcm, int sampleRate);
    String stop(String session, boolean pause);
    void discard(String session);
    void releaseIdle();
    void openRecording(String storedId, String mime, long size, String playbackId);
    String readRecording();
}
