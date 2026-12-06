package com.airplay.util

import org.bouncycastle.asn1.ASN1Integer
import org.bouncycastle.asn1.DERBitString
import org.bouncycastle.asn1.DERNull
import org.bouncycastle.asn1.DERSequence
import org.bouncycastle.asn1.pkcs.PKCSObjectIdentifiers
import org.bouncycastle.asn1.x500.X500Name
import org.bouncycastle.asn1.x509.AlgorithmIdentifier
import org.bouncycastle.asn1.x509.SubjectPublicKeyInfo
import org.bouncycastle.asn1.x509.Time
import org.bouncycastle.asn1.x509.V3TBSCertificateGenerator
import java.math.BigInteger
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.SecureRandom
import java.security.Signature
import java.security.cert.CertificateFactory
import java.util.Date
import javax.net.ssl.KeyManagerFactory
import javax.net.ssl.SSLContext

/** TLS for one receiver instance. The key and its certificate live only in memory. */
internal class LocalTlsIdentity(commonName: String, validityDays: Long = 3) {
    private val pair = KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }.generateKeyPair()
    val certificate: ByteArray
    val keyManagers: Array<javax.net.ssl.KeyManager>
    val tls: SSLContext

    init {
        val name = X500Name("CN=$commonName")
        val algorithm = AlgorithmIdentifier(PKCSObjectIdentifiers.sha256WithRSAEncryption, DERNull.INSTANCE)
        val now = System.currentTimeMillis()
        val tbs = V3TBSCertificateGenerator().apply {
            setSerialNumber(ASN1Integer(BigInteger(128, SecureRandom()).setBit(127)))
            setIssuer(name)
            setSubject(name)
            setSignature(algorithm)
            setStartDate(Time(Date(now - 60_000)))
            setEndDate(Time(Date(now + validityDays * 86_400_000L)))
            setSubjectPublicKeyInfo(SubjectPublicKeyInfo.getInstance(pair.public.encoded))
        }.generateTBSCertificate()
        certificate = DERSequence(arrayOf(tbs, algorithm, DERBitString(sign(tbs.encoded, true)))).encoded
        val x509 = CertificateFactory.getInstance("X.509").generateCertificate(certificate.inputStream())
        val password = charArrayOf()
        val store = KeyStore.getInstance(KeyStore.getDefaultType()).apply {
            load(null, null)
            setKeyEntry("receiver", pair.private, password, arrayOf(x509))
        }
        val keys = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm()).apply { init(store, password) }
        keyManagers = keys.keyManagers
        tls = SSLContext.getInstance("TLS").apply { init(keyManagers, null, null) }
    }

    fun sign(bytes: ByteArray, sha256: Boolean): ByteArray =
        Signature.getInstance(if (sha256) "SHA256withRSA" else "SHA1withRSA").run {
            initSign(pair.private)
            update(bytes)
            sign()
        }
}

/** LocalSend uses a client certificate and verifies peers by the advertised fingerprint. */
class LocalSendTls {
    private val identity = LocalTlsIdentity("Fcboard LocalSend", validityDays = 3650)
    val certificate: ByteArray get() = identity.certificate
    val keyManagers: Array<javax.net.ssl.KeyManager> get() = identity.keyManagers
}

/** MTA uses certificate-pinned TLS only between nearby protocol peers. */
class MtaTls {
    private val identity = LocalTlsIdentity("Fcboard MTA")
    val socketFactory get() = identity.tls.serverSocketFactory
}
