package com.fcjy.fcboard;

import static org.junit.Assert.assertTrue;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.InputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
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

    @Test public void streamsOnlyTheRecordingAudioThroughOfflineSpeechAndDrainsTheTail() throws Exception {
        android.content.Context target = InstrumentationRegistry.getInstrumentation().getTargetContext();
        File input = File.createTempFile("offline-recording-", ".mp4", target.getCacheDir());
        try (InputStream fixture = InstrumentationRegistry.getInstrumentation().getContext()
                .getAssets().open("chinese-circle-command-48k.mp4")) {
            Files.copy(fixture, input.toPath(), StandardCopyOption.REPLACE_EXISTING);
            try (RecordingAudioDecoder decoder = new RecordingAudioDecoder(input);
                 BilingualSpeech.Model model = new BilingualSpeech.Model(target)) {
                BilingualSpeech speech = new BilingualSpeech(model);
                String session = speech.start(true).getString("session");
                byte[] pcm = new byte[RecordingAudioDecoder.BLOCK_BYTES];
                StringBuilder transcript = new StringBuilder();
                int total = 0;
                try {
                    for (int count; (count = decoder.read(pcm)) != 0; ) {
                        assertTrue("Output should be whole 16-bit samples", count % 2 == 0);
                        total += count;
                        assertTrue("A four-second mono recording stays bounded", total <= 132000);
                        transcript.append(speech.push(session,
                            count == pcm.length ? pcm : Arrays.copyOf(pcm, count), RecordingAudioDecoder.RATE)
                            .getJSONArray("lines"));
                    }
                    transcript.append(speech.stop(session).getJSONArray("lines"));
                    assertTrue("Nearly four seconds of 16 kHz mono samples must survive the conversion", total >= 124000);
                    assertTrue(transcript.toString(), transcript.indexOf("画") >= 0 && transcript.indexOf("圆") >= 0);
                } finally { speech.release(); }
            }
        } finally { Files.deleteIfExists(input.toPath()); }
    }
}
