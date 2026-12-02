package com.fcjy.fcboard;
interface ISpeechSynthesis {
    void synthesize(String id, String text, String language);
    void cancel();
}
