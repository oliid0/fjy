package com.fcjy.fcboard;

import static com.fcjy.fcboard.QuickShareWire.message;

import java.io.IOException;
import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.security.interfaces.ECPublicKey;
import java.security.spec.ECFieldFp;
import java.security.spec.ECGenParameterSpec;
import java.security.spec.ECParameterSpec;
import java.security.spec.ECPoint;
import java.security.spec.ECPublicKeySpec;
import java.util.Arrays;
import java.util.Locale;
import javax.crypto.Cipher;
import javax.crypto.KeyAgreement;
import javax.crypto.Mac;
import javax.crypto.spec.IvParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/** UKEY2 P256_SHA512 and SecureMessage v1 as used by Google's Nearby Share. */
final class QuickShareKeys {
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final int P256_SHA512 = 100;
    private static final int CLIENT_INIT = 2, SERVER_INIT = 3, CLIENT_FINISH = 4;
    private static final String NEXT_PROTOCOL = "AES_256_CBC-HMAC_SHA256";
    private final byte[] sendEncryption, receiveEncryption, sendMac, receiveMac;
    final String pin;
    private int sendSequence, receiveSequence;

    private QuickShareKeys(byte[] shared, byte[] transcript, boolean server) throws GeneralSecurityException {
        byte[] next = hkdf(ascii("UKEY2 v1 next"), shared, transcript);
        byte[] auth = hkdf(ascii("UKEY2 v1 auth"), shared, transcript);
        byte[] d2dSalt = hash("SHA-256", ascii("D2D"));
        byte[] secureSalt = hash("SHA-256", ascii("SecureMessage"));
        byte[] client = hkdf(d2dSalt, next, ascii("client"));
        byte[] remote = hkdf(d2dSalt, next, ascii("server"));
        byte[] own = server ? remote : client;
        byte[] peer = server ? client : remote;
        sendEncryption = hkdf(secureSalt, own, ascii("ENC:2"));
        receiveEncryption = hkdf(secureSalt, peer, ascii("ENC:2"));
        sendMac = hkdf(secureSalt, own, ascii("SIG:1"));
        receiveMac = hkdf(secureSalt, peer, ascii("SIG:1"));
        int hash = 0;
        int multiplier = 1;
        for (byte value : auth) {
            hash = (hash + value * multiplier) % 9973;
            multiplier = (multiplier * 31) % 9973;
        }
        pin = String.format(Locale.ROOT, "%04d", Math.abs(hash));
    }

    static QuickShareKeys client(QuickShareWire wire) throws IOException, GeneralSecurityException {
        KeyPair own = keyPair();
        byte[] finish = envelope(CLIENT_FINISH, new QuickShareWire.Builder()
            .bytes(1, encodeKey((ECPublicKey) own.getPublic())).data());
        byte[] commitment = new QuickShareWire.Builder().number(1, P256_SHA512)
            .bytes(2, hash("SHA-512", finish)).data();
        byte[] hello = envelope(CLIENT_INIT, new QuickShareWire.Builder().number(1, 1)
            .bytes(2, random(32)).bytes(3, commitment).text(4, NEXT_PROTOCOL).data());
        wire.write(hello);
        byte[] response = wire.read();
        QuickShareWire.Message init = body(response, SERVER_INIT);
        if (init.number(1, 0) != 1 || init.bytes(2).length != 32 || init.number(3, 0) != P256_SHA512) {
            throw new IOException("Unsupported UKEY2 server parameters");
        }
        ECPublicKey peer = decodeKey(init.bytes(4), ((ECPublicKey) own.getPublic()).getParams());
        wire.write(finish);
        return derive(own, peer, hello, response, false);
    }

    static QuickShareKeys server(QuickShareWire wire) throws IOException, GeneralSecurityException {
        byte[] hello = wire.read();
        QuickShareWire.Message init = body(hello, CLIENT_INIT);
        if (init.number(1, 0) != 1 || init.bytes(2).length != 32 || !NEXT_PROTOCOL.equals(init.text(4))) {
            throw new IOException("Unsupported UKEY2 client parameters");
        }
        byte[] commitment = new byte[0];
        for (byte[] field : init.all(3)) {
            QuickShareWire.Message parsed = message(field);
            if (parsed.number(1, 0) == P256_SHA512) commitment = parsed.bytes(2);
        }
        if (commitment.length != 64) throw new IOException("Missing UKEY2 commitment");
        KeyPair own = keyPair();
        ECPublicKey publicKey = (ECPublicKey) own.getPublic();
        byte[] response = envelope(SERVER_INIT, new QuickShareWire.Builder().number(1, 1)
            .bytes(2, random(32)).number(3, P256_SHA512).bytes(4, encodeKey(publicKey)).data());
        wire.write(response);
        byte[] finish = wire.read();
        if (!MessageDigest.isEqual(commitment, hash("SHA-512", finish))) throw new IOException("UKEY2 commitment mismatch");
        ECPublicKey peer = decodeKey(body(finish, CLIENT_FINISH).bytes(1), publicKey.getParams());
        return derive(own, peer, hello, response, true);
    }

    byte[] encrypt(byte[] payload) throws IOException, GeneralSecurityException {
        byte[] iv = random(16);
        byte[] packet = new QuickShareWire.Builder().bytes(1, payload).number(2, ++sendSequence).data();
        byte[] metadata = new QuickShareWire.Builder().number(1, 13).number(2, 1).data();
        byte[] header = new QuickShareWire.Builder().number(1, 1).number(2, 2)
            .bytes(5, iv).bytes(6, metadata).data();
        byte[] signed = new QuickShareWire.Builder().bytes(1, header)
            .bytes(2, crypt(Cipher.ENCRYPT_MODE, sendEncryption, iv, packet)).data();
        return new QuickShareWire.Builder().bytes(1, signed).bytes(2, hmac(sendMac, signed)).data();
    }

    byte[] decrypt(byte[] payload) throws IOException, GeneralSecurityException {
        QuickShareWire.Message secure = message(payload);
        byte[] signed = secure.bytes(1);
        if (!MessageDigest.isEqual(hmac(receiveMac, signed), secure.bytes(2))) {
            throw new IOException("Invalid Nearby message authentication");
        }
        QuickShareWire.Message body = message(signed);
        QuickShareWire.Message header = body.nested(1);
        byte[] iv = header.bytes(5);
        if (header.number(1, 0) != 1 || header.number(2, 0) != 2 || iv.length != 16) {
            throw new IOException("Unsupported Nearby message encryption");
        }
        QuickShareWire.Message data = message(crypt(Cipher.DECRYPT_MODE, receiveEncryption, iv, body.bytes(2)));
        if (data.number(2, -1) != receiveSequence + 1L) throw new IOException("Unexpected Nearby sequence number");
        receiveSequence++;
        return data.bytes(1);
    }

    private static QuickShareKeys derive(KeyPair own, ECPublicKey peer, byte[] hello, byte[] response,
                                        boolean server) throws GeneralSecurityException {
        KeyAgreement agreement = KeyAgreement.getInstance("ECDH");
        agreement.init(own.getPrivate());
        agreement.doPhase(peer, true);
        return new QuickShareKeys(hash("SHA-256", agreement.generateSecret()), concat(hello, response), server);
    }

    private static ECPublicKey decodeKey(byte[] bytes, ECParameterSpec params) throws IOException, GeneralSecurityException {
        QuickShareWire.Message generic = message(bytes);
        QuickShareWire.Message key = generic.nested(2);
        byte[] x = key.bytes(1), y = key.bytes(2);
        if (generic.number(1, 0) != 1 || x.length == 0 || x.length > 33 || y.length == 0 || y.length > 33) {
            throw new IOException("Invalid UKEY2 public key");
        }
        BigInteger px = new BigInteger(1, x), py = new BigInteger(1, y);
        BigInteger p = ((ECFieldFp) params.getCurve().getField()).getP();
        var curve = params.getCurve();
        if (px.compareTo(p) >= 0 || py.compareTo(p) >= 0 ||
                !py.multiply(py).mod(p).equals(px.pow(3).add(curve.getA().multiply(px)).add(curve.getB()).mod(p))) {
            throw new IOException("UKEY2 point is outside P-256");
        }
        return (ECPublicKey) KeyFactory.getInstance("EC").generatePublic(new ECPublicKeySpec(new ECPoint(px, py), params));
    }

    private static byte[] encodeKey(ECPublicKey key) throws IOException {
        return new QuickShareWire.Builder().number(1, 1).bytes(2, new QuickShareWire.Builder()
            .bytes(1, key.getW().getAffineX().toByteArray()).bytes(2, key.getW().getAffineY().toByteArray()).data()).data();
    }

    private static KeyPair keyPair() throws GeneralSecurityException {
        KeyPairGenerator generator = KeyPairGenerator.getInstance("EC");
        generator.initialize(new ECGenParameterSpec("secp256r1"), RANDOM);
        return generator.generateKeyPair();
    }

    private static byte[] envelope(int type, byte[] payload) throws IOException {
        return new QuickShareWire.Builder().number(1, type).bytes(2, payload).data();
    }

    private static QuickShareWire.Message body(byte[] packet, int expectedType) throws IOException {
        QuickShareWire.Message frame = message(packet);
        if (frame.number(1, 0) != expectedType) throw new IOException("Unexpected UKEY2 message");
        return frame.nested(2);
    }

    private static byte[] crypt(int mode, byte[] key, byte[] iv, byte[] input) throws GeneralSecurityException {
        Cipher cipher = Cipher.getInstance("AES/CBC/PKCS5Padding");
        cipher.init(mode, new SecretKeySpec(key, "AES"), new IvParameterSpec(iv));
        return cipher.doFinal(input);
    }

    private static byte[] hmac(byte[] key, byte[] input) throws GeneralSecurityException {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(key, "HmacSHA256"));
        return mac.doFinal(input);
    }

    private static byte[] hkdf(byte[] salt, byte[] input, byte[] info) throws GeneralSecurityException {
        return hmac(hmac(salt, input), concat(info, new byte[] {1}));
    }

    private static byte[] hash(String algorithm, byte[] value) throws GeneralSecurityException {
        return MessageDigest.getInstance(algorithm).digest(value);
    }

    static byte[] random(int length) {
        byte[] output = new byte[length];
        RANDOM.nextBytes(output);
        return output;
    }

    private static byte[] ascii(String value) {
        return value.getBytes(StandardCharsets.US_ASCII);
    }

    private static byte[] concat(byte[] first, byte[] second) {
        byte[] result = Arrays.copyOf(first, first.length + second.length);
        System.arraycopy(second, 0, result, first.length, second.length);
        return result;
    }
}
