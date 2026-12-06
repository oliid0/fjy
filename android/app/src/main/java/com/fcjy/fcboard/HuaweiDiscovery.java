package com.fcjy.fcboard;

import java.io.IOException;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.nio.ByteBuffer;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONObject;

/** iShare discovery over CoAP POST /device_discover on the selected LAN. */
final class HuaweiDiscovery {
    static final int PORT = 5684;
    private static final String GROUP_NAME = "224.0.0.1";
    private static final String PATH = "device_discover";
    private static final Pattern PORT_FIELD = Pattern.compile("(?:^|,)port:([0-9]{1,5})(?=,|$)");
    final Inet4Address local, broadcast;
    final InetAddress group;
    private final int mask;

    HuaweiDiscovery(String host, int prefix) throws IOException {
        if (prefix < 1 || prefix > 32) throw new IOException("Invalid Huawei Share subnet");
        InetAddress address = InetAddress.getByName(host);
        if (!(address instanceof Inet4Address)) throw new IOException("Huawei Share requires IPv4");
        local = (Inet4Address) address;
        mask = -1 << (32 - prefix);
        int network = integer(local) & mask;
        broadcast = (Inet4Address) InetAddress.getByAddress(ByteBuffer.allocate(4).putInt(network | ~mask).array());
        group = InetAddress.getByName(GROUP_NAME);
    }

    private static int integer(InetAddress address) {
        return ByteBuffer.wrap(address.getAddress()).getInt();
    }

    boolean contains(InetAddress peer) {
        return peer instanceof Inet4Address && !peer.equals(local) && !peer.isAnyLocalAddress()
            && !peer.isLoopbackAddress() && !peer.isMulticastAddress()
            && (integer(local) & mask) == (integer(peer) & mask);
    }

    static final class Peer {
        final Inet4Address address;
        final int port;
        final String id, name;
        final long seen;
        final byte[] ack;

        Peer(Inet4Address address, int port, String id, String name, byte[] ack) {
            this.address = address;
            this.port = port;
            this.id = id;
            this.name = name;
            this.ack = ack;
            this.seen = System.nanoTime();
        }
    }

    byte[] advertise(int port, String identity, String name, boolean detecting) throws Exception {
        byte[] token = HuaweiShareWire.random(4);
        JSONObject record = new JSONObject().put("deviceId", new JSONObject().put("UDID", identity).toString())
            .put("devicename", name).put("type", 12).put("hicomversion", "").put("mode", detecting ? 1 : 10)
            .put("deviceHash", "").put("serviceData", "port:" + port + ",")
            .put("extendServiceData", "osType:2,nbVer:9,rssi:-58,abl:8")
            .put("wlanIp", local.getHostAddress()).put("capabilityBitmap", new JSONArray().put(256))
            .put("bType", 5).put("seqNo", ByteBuffer.wrap(token).getShort() & 65535);
        if (detecting) record.put("coapUri", "coap://" + local.getHostAddress() + ":" + PORT + "/" + PATH);
        return HuaweiShareWire.join(new byte[] {0x42, 2}, token, new byte[] {(byte) 0xbd, 2},
            HuaweiShareWire.ascii(PATH), new byte[] {0x11, 0x32, (byte) 0xff}, HuaweiShareWire.ascii(record.toString()));
    }

    Peer parse(byte[] bytes, InetAddress sender) throws Exception {
        if (!contains(sender) || bytes.length < 5 || bytes.length > 8192) throw new IOException("Invalid LAN discovery source");
        ByteBuffer input = ByteBuffer.wrap(bytes);
        int type = input.get() & 255;
        int tokens = type & 15;
        if (type >> 6 != 1 || (type & 0x30) > 0x10 || tokens > 8 || input.get() != 2) throw new IOException("Unsupported CoAP format");
        short message = input.getShort();
        HuaweiShareWire.take(input, tokens);
        Map<Integer, String> options = new HashMap<>();
        int number = 0;
        boolean payload = false;
        while (input.hasRemaining()) {
            int descriptor = input.get() & 255;
            if (descriptor == 255) {
                payload = true;
                break;
            }
            number += extended(input, descriptor >>> 4);
            String value = HuaweiShareWire.text(HuaweiShareWire.take(input, extended(input, descriptor & 15)));
            if ((number != 3 && number != 11 && number != 12) || options.putIfAbsent(number, value) != null) {
                throw new IOException("Unsupported CoAP discovery option");
            }
        }
        String expected = sender.getHostAddress();
        String host = options.getOrDefault(3, local.getHostAddress());
        if (!payload || !PATH.equals(options.get(11)) || !"2".equals(options.getOrDefault(12, "2")) ||
                !Arrays.asList(expected, local.getHostAddress(), broadcast.getHostAddress(), GROUP_NAME).contains(host)) {
            throw new IOException("Invalid CoAP discovery route");
        }
        JSONObject record = new JSONObject(HuaweiShareWire.text(HuaweiShareWire.take(input, input.remaining())));
        int mode = record.optInt("mode", -1), kind = record.optInt("type", -1);
        JSONArray caps = record.optJSONArray("capabilityBitmap");
        if (!expected.equals(record.optString("wlanIp")) || record.optInt("bType") != 5 || caps == null
                || caps.length() < 1 || caps.length() > 4 || (mode != 0 && mode != 1 && mode != 2 && mode != 10)
                || ((caps.optLong(0) & 256) == 0 && kind != 14 && kind != 17)) {
            throw new IOException("Not a Huawei Share advertisement");
        }
        for (int i = 0; i < caps.length(); i++) {
            Object value = caps.opt(i);
            if (!(value instanceof Number) || ((Number) value).longValue() < 0 || ((Number) value).longValue() > 0xffffffffL) {
                throw new IOException("Invalid Huawei Share capability");
            }
        }
        String data = record.optString("serviceData");
        Matcher field = PORT_FIELD.matcher(data);
        if (data.length() > 256 || !field.find()) throw new IOException("Missing Huawei Share port");
        int port = Integer.parseInt(field.group(1));
        if (port < 1 || port > 65535 || field.find()) throw new IOException("Invalid Huawei Share port");
        String identity = record.optString("deviceId"), name = record.optString("devicename", "Huawei");
        if (identity.isEmpty() || identity.length() > 512 || name.isEmpty() || name.length() > 100) {
            throw new IOException("Invalid Huawei Share identity");
        }
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(HuaweiShareWire.ascii(expected + "\0" + identity));
        byte[] ack = (type & 0x30) == 0 ? ByteBuffer.allocate(4).put((byte) 0x60).put((byte) 0).putShort(message).array() : null;
        return new Peer((Inet4Address) sender, port, AndroidHuaweiShare.PEER + HuaweiShareSession.hex(digest, 32),
            QuickTransferStore.name(name), ack);
    }

    private static int extended(ByteBuffer buffer, int value) throws IOException {
        if (value < 13) return value;
        if (value == 13 && buffer.hasRemaining()) return 13 + (buffer.get() & 255);
        if (value == 14 && buffer.remaining() >= 2) return 269 + (buffer.getShort() & 65535);
        throw new IOException("Invalid CoAP option");
    }
}
