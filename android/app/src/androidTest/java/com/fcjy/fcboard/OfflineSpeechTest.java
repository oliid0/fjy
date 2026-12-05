package com.fcjy.fcboard;

import static org.junit.Assert.assertTrue;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.InputStream;
import java.io.ByteArrayOutputStream;
import java.util.Arrays;
import org.json.JSONArray;
import org.junit.Test;
import org.junit.runner.RunWith;

/** Runs the actual bundled model/JNI on Android; no microphone or system STT service. */
@RunWith(AndroidJUnit4.class)
public class OfflineSpeechTest {
    @Test
    public void bundledChineseModelRecognizesSpeechAcrossIndependentStreams() throws Exception {
        byte[] bytes;
        try (InputStream input = InstrumentationRegistry.getInstrumentation().getContext().getAssets().open("chinese-circle-command.pcm")) {
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            byte[] buffer = new byte[8192];
            int count;
            while ((count = input.read(buffer)) != -1) { output.write(buffer, 0, count); }
            bytes = output.toByteArray();
        }
        try (BilingualSpeech.Model model = new BilingualSpeech.Model(InstrumentationRegistry.getInstrumentation().getTargetContext())) {
            BilingualSpeech first = new BilingualSpeech(model);
            BilingualSpeech second = new BilingualSpeech(model);
            try {
                String firstId = first.start(true).getString("session");
                String secondId = second.start(false).getString("session");
                StringBuilder firstText = new StringBuilder(), secondText = new StringBuilder();
                boolean identifiedSpeaker = false;
                for (int i = 0; i < bytes.length; i += 16000) {
                    byte[] part = java.util.Arrays.copyOfRange(bytes, i, Math.min(i + 16000, bytes.length));
                    JSONArray firstLines = first.push(firstId, part, 16000).getJSONArray("lines");
                    firstText.append(firstLines);
                    identifiedSpeaker |= hasSpeakerEmbedding(firstLines);
                    secondText.append(second.push(secondId, part, 16000).getJSONArray("lines"));
                }
                JSONArray tail = first.stop(firstId).getJSONArray("lines");
                firstText.append(tail);
                secondText.append(second.stop(secondId).getJSONArray("lines"));
                assertTrue(firstText.toString(), firstText.indexOf("画") >= 0 && firstText.indexOf("圆") >= 0);
                assertTrue(secondText.toString(), secondText.indexOf("画") >= 0 && secondText.indexOf("圆") >= 0);
                assertTrue("Recording speech should emit a 192-value speaker embedding", identifiedSpeaker || hasSpeakerEmbedding(tail));
                assertTrue("Ordinary dictation should not emit speaker data", secondText.indexOf("speakerEmbedding") == -1);
            } finally {
                first.release();
                second.release();
            }
        }
    }

    private static boolean hasSpeakerEmbedding(JSONArray lines) throws Exception {
        for (int i = 0; i < lines.length(); i++) {
            JSONArray vector = lines.getJSONObject(i).optJSONArray("speakerEmbedding");
            if (vector != null && vector.length() == 192) return true;
        }
        return false;
    }
}
