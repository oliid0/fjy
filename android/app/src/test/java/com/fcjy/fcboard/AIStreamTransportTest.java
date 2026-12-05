package com.fcjy.fcboard;

import static org.junit.Assert.*;
import fi.iki.elonen.NanoHTTPD;
import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.junit.Test;

public class AIStreamTransportTest {
    @Test
    public void runsEightRequestsConcurrentlyAndDispatchesTheNextWhenCapacityFrees() throws Exception {
        CountDownLatch entered = new CountDownLatch(8);
        CountDownLatch overflow = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        CountDownLatch finished = new CountDownLatch(9);
        java.util.concurrent.atomic.AtomicReference<Exception> failure = new java.util.concurrent.atomic.AtomicReference<>();
        NanoHTTPD server = new NanoHTTPD("127.0.0.1", 0) {
            @Override public Response serve(IHTTPSession session) {
                try {
                    session.parseBody(new HashMap<>());
                    if (session.getUri().equals("/overflow")) overflow.countDown();
                    else entered.countDown();
                    if (!release.await(10, TimeUnit.SECONDS)) throw new java.io.IOException("Test did not release the held responses");
                    return newFixedLengthResponse(Response.Status.OK, "application/json", "{}");
                } catch (Exception error) {
                    failure.set(error);
                    return newFixedLengthResponse(Response.Status.INTERNAL_ERROR, "text/plain", error.toString());
                }
            }
        };
        server.start();
        AIStreamTransport transport = new AIStreamTransport();
        AIStreamTransport.Callback callback = new AIStreamTransport.Callback() {
            public void chunk(String text) {}
            public void complete(int status, String data, boolean stream) {
                if (status != 200) failure.set(new Exception("HTTP " + status));
                finished.countDown();
            }
            public void failed(Exception error) { failure.set(error); finished.countDown(); }
        };
        try {
            String endpoint = "http://127.0.0.1:" + server.getListeningPort();
            for (int i = 0; i < 8; i++) {
                transport.start("concurrent-" + i, endpoint + "/chat", new HashMap<>(), "{}", callback);
            }
            assertTrue("Eight requests must reach HTTP before any response completes", entered.await(5, TimeUnit.SECONDS));
            transport.start("overflow", endpoint + "/overflow", new HashMap<>(), "{}", callback);
            assertFalse("The ninth request must wait for capacity", overflow.await(300, TimeUnit.MILLISECONDS));
            release.countDown();
            assertTrue("The queued request must start once capacity frees", overflow.await(5, TimeUnit.SECONDS));
            assertTrue(finished.await(5, TimeUnit.SECONDS));
            assertNull(failure.get());
        } finally { release.countDown(); transport.close(); server.stop(); }
    }

    @Test
    public void cancelsAStalledResponseWithoutHoldingTheBridgeOrSiblingRequests() throws Exception {
        CountDownLatch entered = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        CountDownLatch cancelled = new CountDownLatch(1);
        CountDownLatch sibling = new CountDownLatch(1);
        NanoHTTPD server = new NanoHTTPD("127.0.0.1", 0) {
            @Override public Response serve(IHTTPSession session) {
                try {
                    session.parseBody(new HashMap<>());
                    if (session.getUri().equals("/stalled")) {
                        entered.countDown();
                        release.await(10, TimeUnit.SECONDS);
                    }
                    return newFixedLengthResponse(Response.Status.OK, "application/json", "{}");
                } catch (Exception error) { return newFixedLengthResponse(Response.Status.INTERNAL_ERROR, "text/plain", error.toString()); }
            }
        };
        server.start();
        AIStreamTransport transport = new AIStreamTransport();
        try {
            String endpoint = "http://127.0.0.1:" + server.getListeningPort();
            transport.start("stalled", endpoint + "/stalled", new HashMap<>(), "{}", new AIStreamTransport.Callback() {
                public void chunk(String value) {}
                public void complete(int status, String data, boolean stream) {}
                public void failed(Exception error) { cancelled.countDown(); }
            });
            assertTrue(entered.await(5, TimeUnit.SECONDS));
            long before = System.nanoTime();
            transport.cancel("stalled");
            assertTrue("Cancellation must return without waiting for HTTP", System.nanoTime() - before < TimeUnit.MILLISECONDS.toNanos(500));
            transport.start("sibling", endpoint + "/next", new HashMap<>(), "{}", new AIStreamTransport.Callback() {
                public void chunk(String value) {}
                public void complete(int status, String data, boolean stream) { if (status == 200) sibling.countDown(); }
                public void failed(Exception error) {}
            });
            assertTrue(cancelled.await(5, TimeUnit.SECONDS));
            assertTrue(sibling.await(5, TimeUnit.SECONDS));
        } finally { release.countDown(); transport.close(); server.stop(); }
    }

    @Test
    public void streamsUtf8AndRetainsGatewayErrors() throws Exception {
        String frames = "data: {\"choices\":[{\"delta\":{\"content\":\"你好\"}}]}\n\ndata: [DONE]\n\n";
        NanoHTTPD server = new NanoHTTPD("127.0.0.1", 0) {
            @Override public Response serve(IHTTPSession session) {
                try { session.parseBody(new HashMap<>()); }
                catch (Exception error) { return newFixedLengthResponse(Response.Status.INTERNAL_ERROR, "text/plain", error.toString()); }
                if (session.getUri().equals("/error")) return newFixedLengthResponse(Response.Status.UNAUTHORIZED, "application/json", "{\"error\":{\"message\":\"invalid key\"}}");
                return newChunkedResponse(Response.Status.OK, "text/event-stream", new ByteArrayInputStream(frames.getBytes(StandardCharsets.UTF_8)));
            }
        };
        server.start();
        AIStreamTransport transport = new AIStreamTransport();
        try {
            StringBuilder text = new StringBuilder();
            CountDownLatch complete = new CountDownLatch(1);
            java.util.concurrent.atomic.AtomicReference<Exception> failure = new java.util.concurrent.atomic.AtomicReference<>();
            transport.start("one", "http://127.0.0.1:" + server.getListeningPort() + "/stream", new HashMap<>(), "{}", new AIStreamTransport.Callback() {
                public void chunk(String chunk) { text.append(chunk); }
                public void complete(int status, String data, boolean stream) { if (status != 200 || !stream) failure.set(new Exception("Not streamed")); complete.countDown(); }
                public void failed(Exception error) { failure.set(error); complete.countDown(); }
            });
            assertTrue(complete.await(5, TimeUnit.SECONDS));
            assertNull(failure.get()); assertEquals(frames, text.toString());
            CountDownLatch rejected = new CountDownLatch(1);
            transport.start("two", "http://127.0.0.1:" + server.getListeningPort() + "/error", new HashMap<>(), "{}", new AIStreamTransport.Callback() {
                public void chunk(String chunk) { failure.set(new Exception("Streamed an HTTP error")); }
                public void complete(int status, String data, boolean stream) { if (status != 401 || stream || !data.contains("invalid key")) failure.set(new Exception("Lost gateway error: HTTP " + status + " " + data)); rejected.countDown(); }
                public void failed(Exception error) { failure.set(error); rejected.countDown(); }
            });
            assertTrue(rejected.await(5, TimeUnit.SECONDS)); assertNull(failure.get());
        } finally { transport.close(); server.stop(); }
    }

    @Test
    public void rejectsUnsafeEndpointsBeforeSendingCredentials() throws Exception {
        assertEquals("192.168.1.2", AIStreamTransport.checkedURL("http://192.168.1.2:8080/chat").getHost());
        for (String url : new String[] {"http://public.example/chat", "https://key:secret@api.example/chat", "http://192.168.attacker.example/chat"}) {
            try { AIStreamTransport.checkedURL(url); fail("Accepted unsafe URL"); }
            catch (java.io.IOException expected) {}
        }
    }
}
