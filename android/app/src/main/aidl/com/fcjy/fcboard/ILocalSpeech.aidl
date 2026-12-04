package com.fcjy.fcboard;

interface ILocalSpeech {
    String inspectWindow();
    boolean accessibilityAction(String command);
    boolean wakeSpeech(in byte[] pcm);
    void prepare();
    String start();
    String push(String session, in byte[] pcm, int sampleRate);
    String stop(String session);
}
