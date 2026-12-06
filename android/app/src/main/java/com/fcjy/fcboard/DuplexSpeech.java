package com.fcjy.fcboard;

import android.content.res.AssetManager;
import com.getcapacitor.JSObject;
import com.k2fsa.sherpa.onnx.Vad;
import com.k2fsa.sherpa.onnx.VadModelConfig;
import java.io.IOException;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import android.util.Base64;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;
import org.json.JSONObject;

/** Seeduplex 3.0 JSON protocol, separate from SAUC's binary ASR framing.
 * Reference: supplied speech PDF pp. 125–137 and the official web_duplex_demo. */
final class DuplexSpeech {
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final OkHttpClient client = new OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS).readTimeout(0, TimeUnit.SECONDS)
        .writeTimeout(10, TimeUnit.SECONDS).pingInterval(20, TimeUnit.SECONDS).build();
    private volatile Session active;
    private final java.util.Set<String> opening = java.util.concurrent.ConcurrentHashMap.newKeySet();
    private static final class Session {
        final String id;
        volatile boolean replyAllowed;
        volatile boolean suppliedAudio;
        volatile String suppliedResponseId;
        volatile String questionId;
        String unsolicitedResponseId;
        String dialogueResponseId;
        Vad vad;
        boolean localSpeech;
        volatile boolean playing;
        final CountDownLatch ready = new CountDownLatch(1);
        volatile boolean closed;
        volatile String error;
        volatile WebSocket socket;
        volatile NativeVoiceAudio audio;
        RecordingAudio microphone;
        Session(String id) { this.id = id; }
    }
    private final java.util.function.Consumer<JSObject> listener;
    private final AssetManager assets;
    private final android.content.Context context;
    private final android.media.AudioManager routing;
    DuplexSpeech(android.content.Context context, java.util.function.Consumer<JSObject> listener) {
        this.context = context.getApplicationContext();
        this.assets = context.getAssets();
        this.routing = context.getSystemService(android.media.AudioManager.class);
        this.listener = listener;
    }
    private void emit(Session session, JSONObject event) {
        if (!session.closed && active == session) {
            listener.accept(new JSObject().put("session", session.id).put("event", event));
        }
    }
    private void fail(Session session, String message) {
        if (session.closed || session.error != null) return;
        session.error = message;
        emit(session, new JSObject().put("type", "error").put("message", message));
        session.ready.countDown();
        if (session.socket != null) session.socket.cancel();
        if (session.audio != null) session.audio.close();
        closeMicrophone(session);
    }
    public void start(StreamingSpeechService.Call call) {
        String id = call.input.getString("session", "");
        if (id.isEmpty() || !opening.add(id)) { call.reject("Invalid or duplicate voice session"); return; }
        startSession(call);
    }
    private void startSession(StreamingSpeechService.Call call) {
        worker.execute(() -> {
            String id = call.input.getString("session", "");
            String key = call.input.getString("key", "").trim();
            JSObject configuration = call.input.getJSObject("configuration");
            if (id.isEmpty() || key.isEmpty() || key.contains("\n") || key.contains("\r")
                    || configuration == null || !"session.create".equals(configuration.optString("type"))) {
                opening.remove(id);
                call.reject("Enter a Doubao Speech API key with Seeduplex enabled"); return;
            }
            Session session = new Session(id);
            synchronized (this) {
                if (!opening.remove(id)) { call.reject("Native voice session cancelled"); return; }
                if (active != null && (active.closed || active.error != null)) release(active);
                if (active != null) { call.reject("A live speech session is already running"); return; }
                active = session;
            }
            try {
                NativeVoiceAudio nativeAudio = new NativeVoiceAudio(
                    routing,
                    (playing) -> {
                        session.playing = playing;
                        emit(session, new JSObject().put("type", "audio.playing").put("playing", playing));
                    },
                    (message) -> fail(session, message)
                );
                synchronized (this) {
                    if (session.closed) { nativeAudio.close(); throw new IOException("Native voice session cancelled"); }
                    session.audio = nativeAudio;
                }
                Request request = new Request.Builder()
                    .url("wss://openspeech.bytedance.com/api/v3/duplex/realtime/dialogue")
                    .header("X-Api-Key", key).build();
                WebSocket connected = client.newWebSocket(request, new WebSocketListener() {
                    @Override public void onOpen(WebSocket socket, Response response) {
                        if (session.closed) { socket.cancel(); return; }
                        if (!socket.send(configuration.toString())) fail(session, "Unable to send live speech configuration");
                    }
                    @Override public void onMessage(WebSocket socket, String text) {
                        if (session.closed) return;
                        try {
                            if (text.length() > 2 * 1024 * 1024) throw new IOException("Live speech response is too large");
                            JSONObject event = new JSONObject(text);
                            String type = event.optString("type");
                            String responseId = event.optString("response_id");
                            synchronized (session) {
                                if ("response.output_text.delta".equals(type) ||
                                        "response.output_text.done".equals(type)) {
                                    event.remove("agent_reply");
                                    if (matchesDialogue(session, event, responseId)) {
                                        session.dialogueResponseId = responseId;
                                    } else if (!session.replyAllowed && !responseId.equals(session.dialogueResponseId)) {
                                        session.unsolicitedResponseId = responseId;
                                    }
                                    if (responseId.equals(session.dialogueResponseId)) event.put("agent_reply", true);
                                }
                                if ("response.done".equals(type) && responseId.equals(session.dialogueResponseId)) {
                                    event.put("agent_reply", true);
                                }
                                if ("response.output_audio.started".equals(type)) {
                                    session.suppliedAudio = session.replyAllowed && (session.questionId == null
                                        ? "chat_tts_text".equals(event.optString("tts_type"))
                                        : matchesDialogue(session, event, responseId));
                                    session.suppliedResponseId = session.suppliedAudio ? responseId : null;
                                }
                                if ("response.output_audio.done".equals(type)) {
                                    if (!matchesAudioResponse(session.suppliedResponseId, responseId)) return;
                                    session.replyAllowed = false;
                                    session.suppliedAudio = false;
                                    session.suppliedResponseId = null;
                                }
                            }
                            if ("response.canceled".equals(type)) {
                                muteReply(session);
                            }
                            if (session.audio != null) {
                                if ("response.output_audio.delta".equals(type)) {
                                    synchronized (session) {
                                        if (session.replyAllowed && session.suppliedAudio && matchesAudioResponse(session.suppliedResponseId, responseId)) session.audio.play(Base64.decode(event.optString("audio", event.optString("delta", "")), Base64.DEFAULT));
                                    }
                                    return; // PCM is consumed natively; do not duplicate base64 traffic through WebView.
                                }
                            }
                            if ("error".equals(type)) {
                                JSONObject detail = event.optJSONObject("error");
                                String message = event.optString("message", detail == null ? "The live speech service returned an error" : detail.optString("message", "The live speech service returned an error"));
                                long code = event.optLong("status_code", event.optLong("code", detail == null ? 0 : detail.optLong("code", 0)));
                                fail(session, message + (code == 0 ? "" : " [" + code + "]")); return;
                            }
                            emit(session, event);
                            if ("session.created".equals(type)) session.ready.countDown();
                            if ("session.closed".equals(type)) fail(session, "The live speech session ended");
                        } catch (Exception error) { fail(session, error.getMessage()); }
                    }
                    @Override public void onFailure(WebSocket socket, Throwable error, Response response) {
                        fail(session, response == null ? "Live speech connection failed; check the network"
                            : "Live speech connection failed (HTTP " + response.code() + "); check the key and Seeduplex permissions");
                    }
                    @Override public void onClosing(WebSocket socket, int code, String reason) {
                        socket.close(code, null);
                        fail(session, "Live speech connection interrupted");
                    }
                });
                synchronized (this) {
                    if (session.closed) { connected.cancel(); throw new IOException("Native voice session cancelled"); }
                    session.socket = connected;
                }
                if (!session.ready.await(12, TimeUnit.SECONDS)) throw new IOException("Live speech connection timed out");
                if (session.error != null) throw new IOException(session.error);
                if (session.closed) throw new IOException("Native voice session cancelled");
                call.resolve(new JSObject().put("session", id));
            } catch (Exception error) { release(session); call.reject(error.getMessage()); }
        });
    }
    public void interruptAudio(StreamingSpeechService.Call call) {
        Session session = active;
        if (session != null && session.id.equals(call.input.getString("session"))) muteReply(session);
        call.resolve();
    }
    static boolean matchesAudioResponse(String activeResponse, String responseId) {
        // Seeduplex associates bare PCM chunks with the preceding authorized audio.started.
        return activeResponse != null && (responseId.isEmpty() || activeResponse.equals(responseId));
    }

    private static boolean matchesDialogue(Session session, JSONObject event, String responseId) {
        return session.replyAllowed && session.questionId != null && !responseId.isEmpty()
            && !responseId.equals(session.unsolicitedResponseId)
            && (session.questionId.isEmpty() || session.questionId.equals(event.optString("question_id")));
    }
    private void muteReply(Session session) {
        synchronized (session) {
            session.replyAllowed = false;
            session.questionId = null;
            session.dialogueResponseId = null;
            session.suppliedAudio = false;
            session.suppliedResponseId = null;
            if (session.audio != null) session.audio.interrupt();
        }
    }
    public void send(StreamingSpeechService.Call call) {
        worker.execute(() -> {
            try {
                Session session = active;
                if (session == null || session.closed || !session.id.equals(call.input.getString("session"))) throw new IOException("The live speech session ended");
                if (session.error != null) throw new IOException(session.error);
                JSObject event = call.input.getJSObject("event");
                if (event == null || event.toString().length() > 1024 * 1024) throw new IOException("Invalid live speech event");
                String type = event.optString("type");
                if (!("input_audio_mute.commit".equals(type) || "input_audio_unmute.commit".equals(type) ||
                      "input_audio_buffer.append".equals(type) || "input_audio_buffer.commit".equals(type) ||
                      "response.cancel".equals(type) ||
                      "conversation.item.create".equals(type) || "speech_text_buffer.commit".equals(type) ||
                      "speech_text_buffer.append".equals(type))) {
                    throw new IOException("Unsupported live speech event");
                }
                send(session, event); call.resolve();
            } catch (Exception | LinkageError error) { call.reject(error.toString()); }
        });
    }
    // Analyze the same microphone frames sent to Seeduplex. Only ASR can dispatch a command.
    private void detectSpeech(Session session, String audio) {
        byte[] bytes = Base64.decode(audio, Base64.DEFAULT);
        java.nio.ShortBuffer pcm = java.nio.ByteBuffer.wrap(bytes)
            .order(java.nio.ByteOrder.LITTLE_ENDIAN).asShortBuffer();
        float[] samples = new float[pcm.remaining()];
        for (int i = 0; i < samples.length; i++) samples[i] = pcm.get() / 32768f;
        synchronized (session) {
            if (session.closed || session.vad == null) return;
            session.vad.acceptWaveform(samples);
            while (!session.vad.empty()) session.vad.pop();
            boolean speaking = session.vad.isSpeechDetected();
            if (speaking == session.localSpeech) return;
            session.localSpeech = speaking;
            if (speaking && (session.replyAllowed || session.playing)) muteReply(session);
            emit(session, new JSObject().put("type", "audio.local_activity").put("speaking", speaking));
        }
    }
    private void send(Session session, JSONObject event) throws IOException {
        if (session != active || session.closed || session.error != null) throw new IOException("The live speech session ended");
        String type = event.optString("type");
        if ("input_audio_unmute.commit".equals(type)) {
            synchronized (session) {
                if (session.closed) throw new IOException("The live speech session ended");
                if (session.vad == null) {
                    VadModelConfig config = new VadModelConfig();
                    config.getSileroVadModelConfig().setModel("speech/vad/silero_vad.onnx");
                    config.getSileroVadModelConfig().setMinSpeechDuration(0.032f);
                    session.vad = new Vad(assets, config);
                }
            }
        }
        if ("input_audio_mute.commit".equals(type)) {
            synchronized (session) {
                if (session.vad != null) session.vad.reset();
                session.localSpeech = false;
            }
        }
        if ("response.cancel".equals(type)) {
            muteReply(session);
        }
        if ("conversation.item.create".equals(type)) {
            synchronized (session) {
                String question = event.optString("question_id", "");
                if (!question.equals(session.questionId)) {
                    session.dialogueResponseId = null;
                    session.suppliedResponseId = null;
                    session.suppliedAudio = false;
                }
                session.questionId = question;
                event.remove("question_id");
                // A second tool output for the same question continues the existing audio stream.
                session.replyAllowed = true;
            }
        }
        if ("speech_text_buffer.append".equals(type)) {
            synchronized (session) {
                session.questionId = null;
                session.dialogueResponseId = null;
                session.replyAllowed = true;
            }
        }
        if (session.socket.queueSize() > 320000 || !session.socket.send(event.toString())) throw new IOException("Live speech upload is too slow");
        if ("input_audio_buffer.append".equals(type)) detectSpeech(session, event.optString("audio"));
    }
    void microphone(StreamingSpeechService.Call call, boolean enabled) {
        worker.execute(() -> {
            Session session = active;
            if (session == null || !session.id.equals(call.input.getString("session"))) {
                if (enabled) call.reject("The live speech session ended"); else call.resolve();
                return;
            }
            try {
                if (enabled) {
                    synchronized (session) {
                        if (session.closed || session.error != null) throw new IOException("The live speech session ended");
                        if (session.microphone == null) {
                            session.microphone = new RecordingAudio(context, null, bytes -> {
                                if (session.closed || session.error != null) return;
                                try {
                                    send(session, new JSObject().put("type", "input_audio_buffer.append")
                                        .put("audio", Base64.encodeToString(bytes, Base64.NO_WRAP)));
                                } catch (IOException | RuntimeException failure) {
                                    worker.execute(() -> fail(session, failure.toString()));
                                }
                            }, failure -> worker.execute(() -> fail(session, failure.toString())));
                        }
                    }
                } else {
                    closeMicrophone(session);
                }
                call.resolve();
            } catch (IOException | RuntimeException error) { call.reject(error.toString()); }
        });
    }

    private static void closeMicrophone(Session session) {
        RecordingAudio input;
        synchronized (session) {
            input = session.microphone;
            session.microphone = null;
        }
        if (input != null) input.close();
    }

    private synchronized void release(Session session) {
        if (session.closed) return;
        synchronized (session) {
            session.closed = true;
            if (session.vad != null) { session.vad.release(); session.vad = null; }
        }
        session.ready.countDown();
        closeMicrophone(session);
        if (session.audio != null) session.audio.close();
        if (session.socket != null) session.socket.cancel();
        if (active == session) active = null;
    }
    public synchronized void stop(StreamingSpeechService.Call call) {
        String id = call.input.getString("session", "");
        opening.remove(id);
        Session session = active;
        if (session != null && session.id.equals(id)) {
            if (session.socket != null) session.socket.send("{\"type\":\"session.close\"}");
            release(session);
        }
        call.resolve();
    }
    void close() {
        opening.clear();
        if (active != null) release(active);
        worker.shutdownNow(); client.dispatcher().executorService().shutdown(); client.connectionPool().evictAll();
    }
}
