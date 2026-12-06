package com.fcjy.fcboard;

import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothManager;
import android.bluetooth.le.AdvertiseCallback;
import android.bluetooth.le.AdvertiseData;
import android.bluetooth.le.AdvertiseSettings;
import android.bluetooth.le.BluetoothLeAdvertiser;
import android.content.Context;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.ParcelUuid;
import android.util.Log;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import java.io.IOException;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.util.ArrayDeque;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Consumer;

/** DNS-SD and Android BLE Fast Initiation for Quick Share over the active LAN. */
final class AndroidQuickShare {
    static final String PEER = "quickshare:";
    static final String REQUEST = "quickshare-request:";
    private static final String TAG = "FcboardQuickShare";
    private static final String SERVICE_TYPE = "_FC9F5ED42C8A._tcp.";
    private static final ParcelUuid FAST_INIT = ParcelUuid.fromString("0000fe2c-0000-1000-8000-00805f9b34fb");
    // Nearby's Fast Initiation model ID FC128E, silent type and TX calibration.
    private static final byte[] FAST_INIT_PAYLOAD = {(byte) 0xfc, 0x12, (byte) 0x8e, 0x04, 0x42};

    private final NsdManager nsd;
    private final WifiManager.MulticastLock multicast;
    private final BluetoothAdapter bluetooth;
    private final QuickShareSocketTransfer transfer;
    private final String address;
    private final Map<String, Device> peers = new HashMap<>();
    private final Map<String, Integer> services = new HashMap<>();
    private final ArrayDeque<NsdServiceInfo> unresolved = new ArrayDeque<>();
    private Browse browse;
    private NsdManager.RegistrationListener advertisement;
    private BluetoothLeAdvertiser advertiser;
    private AdvertiseCallback fastInitiation;
    private boolean resolving;
    private boolean closed;
    private int generation;
    private String ownInstance = "";

    private static final class Device {
        final String id, name, address;
        final int port;

        Device(String id, String name, String address, int port) {
            this.id = id;
            this.name = name;
            this.address = address;
            this.port = port;
        }
    }

    AndroidQuickShare(Context context, String address, QuickTransferStore store,
                      Consumer<JSObject> events) throws IOException {
        this.address = address;
        nsd = context.getSystemService(NsdManager.class);
        if (nsd == null) throw new IOException("System DNS-SD unavailable");
        WifiManager wifi = context.getApplicationContext().getSystemService(WifiManager.class);
        multicast = wifi == null ? null : wifi.createMulticastLock(TAG);
        BluetoothManager manager = context.getSystemService(BluetoothManager.class);
        bluetooth = manager == null ? null : manager.getAdapter();
        transfer = new QuickShareSocketTransfer(address, "Fcboard · " + Build.MODEL, store, events);
    }

    synchronized void configure(boolean receiving, boolean discovering, boolean allowBluetooth) throws Exception {
        if (closed) throw new IOException("Quick Share stopped");
        if (multicast != null && (receiving || discovering) && !multicast.isHeld()) multicast.acquire();
        if (receiving && advertisement == null) {
            int port = transfer.listen();
            ownInstance = transfer.instanceName();
            NsdServiceInfo service = new NsdServiceInfo();
            service.setServiceType(SERVICE_TYPE);
            service.setServiceName(ownInstance);
            service.setPort(port);
            service.setAttribute("n", transfer.endpointInfo());
            service.setAttribute("IPv4", address);
            advertisement = new Registration();
            try {
                nsd.registerService(service, NsdManager.PROTOCOL_DNS_SD, advertisement);
            } catch (RuntimeException failed) {
                unpublish();
                throw failed;
            }
        } else if (!receiving && advertisement != null) {
            unpublish();
        }
        if (discovering && browse == null) {
            browse = new Browse();
            try {
                nsd.discoverServices(SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, browse);
            } catch (RuntimeException failed) {
                stopBrowse();
                throw failed;
            }
        } else if (!discovering && browse != null) {
            stopBrowse();
        }
        if (discovering && allowBluetooth) startFastInitiation();
        else stopFastInitiation();
        if (multicast != null && !receiving && !discovering && multicast.isHeld()) multicast.release();
    }

    private final class Registration implements NsdManager.RegistrationListener {
        @Override public void onServiceRegistered(NsdServiceInfo service) {
            synchronized (AndroidQuickShare.this) {
                if (advertisement == this) ownInstance = service.getServiceName();
            }
        }
        @Override public void onRegistrationFailed(NsdServiceInfo service, int error) {
            synchronized (AndroidQuickShare.this) {
                if (advertisement == this) unpublish();
            }
            Log.w(TAG, "Quick Share announcement failed: " + error);
        }
        @Override public void onServiceUnregistered(NsdServiceInfo service) {}
        @Override public void onUnregistrationFailed(NsdServiceInfo service, int error) {
            Log.w(TAG, "Quick Share announcement unregistration failed: " + error);
        }
    }

    private final class Browse implements NsdManager.DiscoveryListener {
        @Override public void onDiscoveryStarted(String type) {}
        @Override public void onDiscoveryStopped(String type) {}
        @Override public void onStartDiscoveryFailed(String type, int error) {
            synchronized (AndroidQuickShare.this) {
                if (browse == this) stopBrowse();
            }
            Log.w(TAG, "Quick Share discovery failed: " + error);
        }
        @Override public void onStopDiscoveryFailed(String type, int error) {
            Log.w(TAG, "Quick Share discovery stop failed: " + error);
        }
        @Override public void onServiceFound(NsdServiceInfo service) {
            synchronized (AndroidQuickShare.this) {
                String instance = service.getServiceName();
                if (browse != this || ownInstance.equals(instance) || services.containsKey(instance)) return;
                if (services.size() >= 128) return;
                services.put(instance, ++generation);
                unresolved.add(service);
                resolveNext();
            }
        }
        @Override public void onServiceLost(NsdServiceInfo service) {
            synchronized (AndroidQuickShare.this) {
                if (browse != this) return;
                String instance = service.getServiceName();
                services.remove(instance);
                peers.remove(instance);
                unresolved.removeIf(next -> instance.equals(next.getServiceName()));
            }
        }
    }

    private void resolveNext() {
        if (resolving || browse == null) return;
        NsdServiceInfo service = unresolved.poll();
        if (service == null) return;
        String instance = service.getServiceName();
        Integer version = services.get(instance);
        resolving = true;
        try {
            nsd.resolveService(service, new NsdManager.ResolveListener() {
                @Override public void onResolveFailed(NsdServiceInfo info, int error) { complete(null); }
                @Override public void onServiceResolved(NsdServiceInfo info) { complete(info); }

                private void complete(NsdServiceInfo info) {
                    synchronized (AndroidQuickShare.this) {
                        resolving = false;
                        if (version != null && version.equals(services.get(instance))) {
                            Device peer = info == null ? null : readDevice(info);
                            if (peer == null) services.remove(instance);
                            else peers.put(instance, peer);
                        }
                        resolveNext();
                    }
                }
            });
        } catch (RuntimeException failure) {
            resolving = false;
            services.remove(instance);
            Log.w(TAG, "Quick Share service resolution failed", failure);
        }
    }

    private Device readDevice(NsdServiceInfo info) {
        try {
            List<InetAddress> hosts = Build.VERSION.SDK_INT >= 34
                ? info.getHostAddresses() : Collections.singletonList(info.getHost());
            InetAddress host = hosts.stream().filter(candidate -> candidate instanceof Inet4Address)
                .findFirst().orElse(null);
            byte[] txt = info.getAttributes().get("n");
            if (host == null || host.isAnyLocalAddress() || host.isLoopbackAddress() || host.isMulticastAddress()
                    || address.equals(host.getHostAddress()) || txt == null || info.getPort() < 1) return null;
            String id = QuickShareSocketTransfer.peerId(info.getServiceName());
            String name = QuickShareSocketTransfer.peerName(txt);
            return new Device(PEER + id, QuickTransferStore.name(name), host.getHostAddress(), info.getPort());
        } catch (Exception invalid) {
            return null;
        }
    }

    private void unpublish() {
        NsdManager.RegistrationListener previous = advertisement;
        advertisement = null;
        if (previous != null) {
            try { nsd.unregisterService(previous); } catch (IllegalArgumentException ignored) { }
        }
        transfer.stopListening();
    }

    private void stopBrowse() {
        Browse previous = browse;
        browse = null;
        unresolved.clear();
        services.clear();
        peers.clear();
        if (previous != null) {
            try { nsd.stopServiceDiscovery(previous); } catch (IllegalArgumentException ignored) { }
        }
    }

    @android.annotation.SuppressLint("MissingPermission")
    private void startFastInitiation() {
        if (fastInitiation != null || bluetooth == null) return;
        try {
            advertiser = bluetooth.getBluetoothLeAdvertiser();
            if (advertiser == null) return;
            fastInitiation = new AdvertiseCallback() {
                @Override public void onStartFailure(int error) {
                    synchronized (AndroidQuickShare.this) {
                        if (fastInitiation == this) fastInitiation = null;
                    }
                    Log.w(TAG, "Quick Share BLE Fast Initiation failed: " + error);
                }
            };
            advertiser.startAdvertising(new AdvertiseSettings.Builder().setConnectable(false)
                .setAdvertiseMode(AdvertiseSettings.ADVERTISE_MODE_LOW_LATENCY).build(),
                new AdvertiseData.Builder().addServiceData(FAST_INIT, FAST_INIT_PAYLOAD).build(), fastInitiation);
        } catch (RuntimeException error) {
            fastInitiation = null;
            Log.d(TAG, "Quick Share BLE Fast Initiation unavailable", error);
        }
    }

    @android.annotation.SuppressLint("MissingPermission")
    private void stopFastInitiation() {
        if (fastInitiation != null && advertiser != null) {
            try { advertiser.stopAdvertising(fastInitiation); } catch (RuntimeException ignored) { }
        }
        fastInitiation = null;
        advertiser = null;
    }

    synchronized JSArray peers() {
        Map<String, Device> distinct = new HashMap<>();
        for (Device device : peers.values()) distinct.put(device.id, device);
        JSArray result = new JSArray();
        for (Device device : distinct.values()) {
            result.put(new JSObject().put("id", device.id).put("name", device.name).put("protocol", "Quick Share"));
        }
        return result;
    }

    boolean answer(String request, boolean accept) {
        return transfer.answer(request, accept);
    }

    synchronized void send(String peer, List<QuickTransferStore.Item> files, Consumer<Exception> finish) throws IOException {
        Device device = peers.values().stream().filter(candidate -> candidate.id.equals(peer)).findFirst().orElse(null);
        if (device == null) throw new IOException("Quick Share device is no longer available");
        transfer.send(peer, device.address, device.port, files, finish);
    }

    synchronized void stop() {
        closed = true;
        try {
            stopFastInitiation();
            stopBrowse();
            unpublish();
        } finally {
            try {
                transfer.close();
            } finally {
                if (multicast != null && multicast.isHeld()) multicast.release();
            }
        }
    }
}
