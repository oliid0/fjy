package com.fcjy.fcboard;

import org.junit.Test;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

public class DuplexSpeechAudioTest {
    @Test public void barePcmRequiresAnAuthorizedStart() {
        assertFalse(DuplexSpeech.matchesAudioResponse(null, ""));
        assertTrue(DuplexSpeech.matchesAudioResponse("current", ""));
        assertTrue(DuplexSpeech.matchesAudioResponse("current", "current"));
        assertFalse(DuplexSpeech.matchesAudioResponse("current", "previous"));
    }
}
