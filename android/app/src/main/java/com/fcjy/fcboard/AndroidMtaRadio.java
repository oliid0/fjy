package com.fcjy.fcboard;

import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattDescriptor;
import android.bluetooth.BluetoothGattServer;
import android.bluetooth.BluetoothGattServerCallback;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothStatusCodes;
import android.bluetooth.BluetoothProfile;
import android.bluetooth.le.AdvertiseCallback;
import android.bluetooth.le.AdvertiseData;
import android.bluetooth.le.AdvertiseSettings;
import android.bluetooth.le.BluetoothLeAdvertiser;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanFilter;
import android.bluetooth.le.ScanRecord;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.Context;
import android.os.Build;
import android.os.ParcelUuid;
import android.os.SystemClock;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;

/** Android GATT and advertising for the MTA v2 LAN handshake. */
@SuppressLint("MissingPermission") // QuickTransferPlugin owns Android's runtime grants.
final class AndroidMtaRadio {
    private static final UUID DISCOVER = uuid(0x8881);
    private static final UUID SERVICE = uuid(0x9999);
    private static final UUID RECEIVER = uuid(0x9898);
    private static final UUID PEER = uuid(0x9897);
    private static final UUID ROUTE = uuid(0x9896);
    private static final UUID NOTIFY = uuid(0x9895);
    private static final UUID NOTIFY_RESERVED = uuid(0x9984);
    private static final UUID EMPTY = uuid(0x9998);
    private static final UUID SUBSCRIBE = uuid(0x2902);
    private static final ParcelUuid IDENTITY = new ParcelUuid(uuid(0x3333));
    private static final ParcelUuid NAME = new ParcelUuid(uuid(0x3334));
    private static final int ATT_MAX = 512;
    private static final long PEER_TTL = 16000;

    interface Receiver {
        byte[] state();
        void request(BluetoothDevice device, byte[] value);
        void advertisementFailed();
    }

    private final Context context;
    private final BluetoothManager manager;
    private final BluetoothAdapter adapter;
    private final Receiver receiver;
    private final String name;
    private final Map<String, PeerInfo> peers = new ConcurrentHashMap<>();
    private final Map<BluetoothDevice, Link> links = new ConcurrentHashMap<>();
    private volatile BluetoothGattServer server;
    private BluetoothLeAdvertiser advertiser;
    private BluetoothLeScanner scanner;
    private BluetoothGattCharacteristic status;
    private boolean published;

    private static final class Link {
        final ByteArrayOutputStream prepared = new ByteArrayOutputStream();
        volatile int mtu = 23;
        volatile boolean updates;
    }

    private static final class PeerInfo {
        final BluetoothDevice device;
        final String name;
        final long seen = SystemClock.elapsedRealtime();

        PeerInfo(BluetoothDevice device, String name) {
            this.device = device;
            this.name = name;
        }
    }

    AndroidMtaRadio(Context context, String name, Receiver receiver) throws IOException {
        this.context = context;
        this.name = name;
        manager = context.getSystemService(BluetoothManager.class);
        adapter = manager == null ? null : manager.getAdapter();
        if (adapter == null || !adapter.isEnabled()) throw new IOException("Bluetooth is unavailable");
        this.receiver = receiver;
    }

    private static UUID uuid(int value) {
        return new UUID(((long) value << 32) | 0x1000L, 0x800000805f9b34fbL);
    }

    private final AdvertiseCallback advertisement = new AdvertiseCallback() {
        @Override public void onStartFailure(int code) { receiver.advertisementFailed(); }
    };

    synchronized void publish(boolean enabled) throws IOException {
        if (enabled == published) return;
        if (!enabled) {
            published = false;
            if (advertiser != null) advertiser.stopAdvertising(advertisement);
            advertiser = null;
            BluetoothGattServer current = server;
            server = null;
            if (current != null) current.close();
            links.clear();
            return;
        }
        BluetoothLeAdvertiser output = adapter.getBluetoothLeAdvertiser();
        if (output == null) throw new IOException("Bluetooth advertising is unavailable");
        BluetoothGattServer pending = manager.openGattServer(context, serverEvents);
        if (pending == null) throw new IOException("Cannot create the Bluetooth service");
        server = pending;
        advertiser = output;
        published = true;
        BluetoothGattService service = new BluetoothGattService(SERVICE, BluetoothGattService.SERVICE_TYPE_PRIMARY);
        service.addCharacteristic(readable(RECEIVER));
        service.addCharacteristic(readable(PEER));
        service.addCharacteristic(readable(EMPTY));
        service.addCharacteristic(new BluetoothGattCharacteristic(ROUTE,
            BluetoothGattCharacteristic.PROPERTY_WRITE | BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE,
            BluetoothGattCharacteristic.PERMISSION_WRITE));
        status = notifying(NOTIFY);
        service.addCharacteristic(status);
        service.addCharacteristic(notifying(NOTIFY_RESERVED));
        if (!pending.addService(service)) {
            publish(false);
            throw new IOException("Cannot publish the Bluetooth service");
        }
    }

    private static BluetoothGattCharacteristic readable(UUID uuid) {
        return new BluetoothGattCharacteristic(uuid, BluetoothGattCharacteristic.PROPERTY_READ,
            BluetoothGattCharacteristic.PERMISSION_READ);
    }

    private static BluetoothGattCharacteristic notifying(UUID uuid) {
        BluetoothGattCharacteristic characteristic = new BluetoothGattCharacteristic(uuid,
            BluetoothGattCharacteristic.PROPERTY_NOTIFY, 0);
        characteristic.addDescriptor(new BluetoothGattDescriptor(SUBSCRIBE,
            BluetoothGattDescriptor.PERMISSION_READ | BluetoothGattDescriptor.PERMISSION_WRITE));
        return characteristic;
    }

    private final BluetoothGattServerCallback serverEvents = new BluetoothGattServerCallback() {
        @Override public void onServiceAdded(int result, BluetoothGattService service) {
            synchronized (AndroidMtaRadio.this) {
                if (!published || server == null) return;
                if (result != BluetoothGatt.GATT_SUCCESS) {
                    receiver.advertisementFailed();
                    return;
                }
                if (SERVICE.equals(service.getUuid())) {
                    if (!server.addService(new BluetoothGattService(DISCOVER, BluetoothGattService.SERVICE_TYPE_PRIMARY))) {
                        receiver.advertisementFailed();
                    }
                    return;
                }
                if (!DISCOVER.equals(service.getUuid())) return;
                String label = name;
                while (label.getBytes(StandardCharsets.UTF_8).length > 22) {
                    label = label.substring(0, label.offsetByCodePoints(label.length(), -1));
                }
                AdvertiseSettings settings = new AdvertiseSettings.Builder()
                    .setConnectable(true).setAdvertiseMode(AdvertiseSettings.ADVERTISE_MODE_LOW_LATENCY)
                    .setTxPowerLevel(AdvertiseSettings.ADVERTISE_TX_POWER_MEDIUM).build();
                AdvertiseData data = new AdvertiseData.Builder()
                    .addServiceUuid(new ParcelUuid(DISCOVER)).addServiceUuid(new ParcelUuid(SERVICE)).build();
                AdvertiseData response = new AdvertiseData.Builder()
                    .addServiceData(NAME, label.getBytes(StandardCharsets.UTF_8)).build();
                advertiser.startAdvertising(settings, data, response, advertisement);
            }
        }

        @Override public void onConnectionStateChange(BluetoothDevice device, int result, int state) {
            if (state == BluetoothProfile.STATE_CONNECTED && links.size() < 8) {
                links.put(device, new Link());
            } else if (state == BluetoothProfile.STATE_DISCONNECTED) {
                links.remove(device);
            }
        }

        @Override public void onMtuChanged(BluetoothDevice device, int mtu) {
            Link link = links.get(device);
            if (link != null) link.mtu = mtu;
        }

        @Override public void onCharacteristicReadRequest(BluetoothDevice device, int id, int offset,
                BluetoothGattCharacteristic characteristic) {
            Link link = links.get(device);
            if (link == null) {
                answer(device, id, BluetoothGatt.GATT_FAILURE, offset, null);
                return;
            }
            UUID uuid = characteristic.getUuid();
            byte[] value = EMPTY.equals(uuid) ? new byte[0] : receiver.state();
            if (offset < 0 || offset > value.length) {
                answer(device, id, BluetoothGatt.GATT_INVALID_OFFSET, offset, null);
                return;
            }
            answer(device, id, BluetoothGatt.GATT_SUCCESS, offset,
                Arrays.copyOfRange(value, offset, Math.min(value.length, offset + link.mtu - 1)));
        }

        @Override public void onCharacteristicWriteRequest(BluetoothDevice device, int id,
                BluetoothGattCharacteristic characteristic, boolean prepared, boolean reply, int offset, byte[] value) {
            Link link = links.get(device);
            if (link == null || !ROUTE.equals(characteristic.getUuid()) || value.length > ATT_MAX) {
                if (reply) answer(device, id, BluetoothGatt.GATT_FAILURE, offset, null);
                return;
            }
            if (prepared) {
                synchronized (link) {
                    if (offset == 0) link.prepared.reset();
                    if (link.prepared.size() != offset || offset + value.length > ATT_MAX) {
                        link.prepared.reset();
                        if (reply) answer(device, id, BluetoothGatt.GATT_INVALID_OFFSET, offset, null);
                        return;
                    }
                    link.prepared.write(value, 0, value.length);
                }
            } else if (offset != 0) {
                if (reply) answer(device, id, BluetoothGatt.GATT_INVALID_OFFSET, offset, null);
                return;
            }
            if (reply) answer(device, id, BluetoothGatt.GATT_SUCCESS, offset, prepared ? value : null);
            if (!prepared) receiver.request(device, value);
        }

        @Override public void onExecuteWrite(BluetoothDevice device, int id, boolean execute) {
            Link link = links.get(device);
            if (link == null) {
                answer(device, id, BluetoothGatt.GATT_FAILURE, 0, null);
                return;
            }
            byte[] data;
            synchronized (link) {
                data = link.prepared.toByteArray();
                link.prepared.reset();
            }
            answer(device, id, BluetoothGatt.GATT_SUCCESS, 0, null);
            if (execute && data.length > 0) receiver.request(device, data);
        }

        @Override public void onDescriptorReadRequest(BluetoothDevice device, int id, int offset,
                BluetoothGattDescriptor descriptor) {
            Link link = links.get(device);
            answer(device, id, BluetoothGatt.GATT_SUCCESS, 0, link != null && link.updates
                ? BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE : BluetoothGattDescriptor.DISABLE_NOTIFICATION_VALUE);
        }

        @Override public void onDescriptorWriteRequest(BluetoothDevice device, int id, BluetoothGattDescriptor descriptor,
                boolean prepared, boolean reply, int offset, byte[] data) {
            Link link = links.get(device);
            if (link == null || prepared || offset != 0 || !SUBSCRIBE.equals(descriptor.getUuid()) || data.length != 2) {
                if (reply) answer(device, id, BluetoothGatt.GATT_FAILURE, offset, null);
                return;
            }
            link.updates = NOTIFY.equals(descriptor.getCharacteristic().getUuid()) &&
                Arrays.equals(data, BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE);
            if (reply) answer(device, id, BluetoothGatt.GATT_SUCCESS, 0, null);
            if (link.updates) message(device, "ready");
        }
    };

    private void answer(BluetoothDevice device, int id, int status, int offset, byte[] value) {
        BluetoothGattServer current = server;
        if (current != null) current.sendResponse(device, id, status, offset, value);
    }

    synchronized void message(BluetoothDevice device, String payload) {
        Link link = links.get(device);
        if (server == null || link == null || !link.updates) return;
        byte[] bytes = payload.getBytes(StandardCharsets.UTF_8);
        if (Build.VERSION.SDK_INT >= 33) {
            server.notifyCharacteristicChanged(device, status, false, bytes);
        } else {
            status.setValue(bytes);
            server.notifyCharacteristicChanged(device, status, false);
        }
    }

    synchronized void look(boolean enabled) throws IOException {
        if (enabled == (scanner != null)) return;
        if (!enabled) {
            BluetoothLeScanner current = scanner;
            scanner = null;
            if (current != null) current.stopScan(discovery);
            peers.clear();
            return;
        }
        BluetoothLeScanner next = adapter.getBluetoothLeScanner();
        if (next == null) throw new IOException("Bluetooth scanning is unavailable");
        List<ScanFilter> filters = new ArrayList<>();
        filters.add(new ScanFilter.Builder().setServiceData(NAME, new byte[0]).build());
        ScanSettings settings = new ScanSettings.Builder()
            .setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).setLegacy(!adapter.isLeExtendedAdvertisingSupported()).build();
        next.startScan(filters, settings, discovery);
        scanner = next;
    }

    private final ScanCallback discovery = new ScanCallback() {
        @Override public void onScanFailed(int error) {
            synchronized (AndroidMtaRadio.this) { scanner = null; }
        }

        @Override public void onScanResult(int type, ScanResult result) {
            ScanRecord record = result.getScanRecord();
            if (record == null || !result.isConnectable()) return;
            byte[] label = record.getServiceData(NAME);
            if (label == null || label.length == 0) return;
            String name = QuickTransferStore.name(new String(label, StandardCharsets.UTF_8).replace(String.valueOf((char)0), "").trim());
            byte[] id = record.getServiceData(IDENTITY);
            String identity = id == null ? "" : new String(id, StandardCharsets.US_ASCII).split("-", 2)[0];
            if (!identity.matches("[a-fA-F0-9]{12}") || identity.equals("000000000000")) {
                identity = name.toLowerCase(Locale.ROOT);
            }
            try {
                byte[] digest = MessageDigest.getInstance("SHA-256").digest(identity.getBytes(StandardCharsets.UTF_8));
                String key = android.util.Base64.encodeToString(Arrays.copyOf(digest, 12), android.util.Base64.NO_WRAP | android.util.Base64.URL_SAFE);
                if (peers.size() < 96 || peers.containsKey(key)) {
                    peers.put(key, new PeerInfo(result.getDevice(), name));
                }
            } catch (java.security.NoSuchAlgorithmException unexpected) {
                throw new IllegalStateException(unexpected);
            }
        }
    };

    JSArray peers() {
        long now = SystemClock.elapsedRealtime();
        peers.values().removeIf(peer -> now - peer.seen > PEER_TTL);
        JSArray result = new JSArray();
        peers.forEach((key, peer) -> result.put(new JSObject().put("id", "mta:" + key)
            .put("name", peer.name).put("protocol", "MTA v2")));
        return result;
    }

    Client connect(String id) throws Exception {
        PeerInfo peer = peers.get(id.substring("mta:".length()));
        if (peer == null || SystemClock.elapsedRealtime() - peer.seen > PEER_TTL) throw new IOException("Nearby device disappeared");
        Client client = new Client(peer.device);
        try {
            client.open();
            return client;
        } catch (Exception error) {
            client.close();
            throw error;
        }
    }

    final class Client implements AutoCloseable {
        private final BluetoothDevice device;
        private final CompletableFuture<Void> connected = new CompletableFuture<>();
        private final CompletableFuture<Void> mtu = new CompletableFuture<>();
        private final CompletableFuture<Void> discovered = new CompletableFuture<>();
        private final CompletableFuture<byte[]> read = new CompletableFuture<>();
        private volatile CompletableFuture<Void> write;
        private BluetoothGatt gatt;
        private BluetoothGattCharacteristic route;

        Client(BluetoothDevice device) { this.device = device; }

        void open() throws Exception {
            gatt = device.connectGatt(context, false, events, BluetoothDevice.TRANSPORT_LE);
            if (gatt == null) throw new IOException("Cannot connect to the device");
            connected.get(12, TimeUnit.SECONDS);
            if (gatt.requestMtu(ATT_MAX + 3)) {
                try { mtu.get(4, TimeUnit.SECONDS); } catch (java.util.concurrent.TimeoutException ignored) { }
            }
            if (!gatt.discoverServices()) throw new IOException("Cannot discover device services");
            discovered.get(10, TimeUnit.SECONDS);
        }

        byte[] state() throws Exception {
            BluetoothGattService service = gatt.getService(SERVICE);
            if (service == null) throw new IOException("Device does not offer MTA v2");
            BluetoothGattCharacteristic key = service.getCharacteristic(PEER);
            route = service.getCharacteristic(ROUTE);
            if (key == null || route == null || !gatt.readCharacteristic(key)) throw new IOException("Cannot read MTA v2 session");
            return read.get(10, TimeUnit.SECONDS);
        }

        void write(byte[] bytes) throws Exception {
            if (write != null || bytes.length > ATT_MAX) throw new IOException("Invalid Bluetooth transfer message");
            CompletableFuture<Void> result = new CompletableFuture<>();
            write = result;
            try {
                boolean started;
                if (Build.VERSION.SDK_INT >= 33) {
                    started = gatt.writeCharacteristic(route, bytes, BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT)
                        == BluetoothStatusCodes.SUCCESS;
                } else {
                    route.setWriteType(BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
                    route.setValue(bytes);
                    started = gatt.writeCharacteristic(route);
                }
                if (!started) throw new IOException("Cannot send the MTA v2 route");
                result.get(10, TimeUnit.SECONDS);
            } finally { write = null; }
        }

        @Override public void close() {
            BluetoothGatt current = gatt;
            gatt = null;
            if (current != null) {
                current.disconnect();
                current.close();
            }
        }

        private final BluetoothGattCallback events = new BluetoothGattCallback() {
            @Override public void onConnectionStateChange(BluetoothGatt gatt, int status, int state) {
                if (state == BluetoothProfile.STATE_CONNECTED && status == BluetoothGatt.GATT_SUCCESS) {
                    connected.complete(null);
                } else if (state == BluetoothProfile.STATE_DISCONNECTED) {
                    IOException error = new IOException("Bluetooth connection ended");
                    connected.completeExceptionally(error);
                    discovered.completeExceptionally(error);
                    read.completeExceptionally(error);
                    CompletableFuture<Void> current = write;
                    if (current != null) current.completeExceptionally(error);
                }
            }

            @Override public void onMtuChanged(BluetoothGatt gatt, int value, int status) { mtu.complete(null); }

            @Override public void onServicesDiscovered(BluetoothGatt gatt, int status) {
                complete(discovered, status);
            }

            @Override public void onCharacteristicRead(BluetoothGatt gatt, BluetoothGattCharacteristic characteristic,
                    byte[] value, int status) {
                if (status == BluetoothGatt.GATT_SUCCESS) read.complete(value);
                else read.completeExceptionally(new IOException("Cannot read device session"));
            }

            @Override public void onCharacteristicRead(BluetoothGatt gatt, BluetoothGattCharacteristic characteristic, int status) {
                onCharacteristicRead(gatt, characteristic, characteristic.getValue(), status);
            }

            @Override public void onCharacteristicWrite(BluetoothGatt gatt, BluetoothGattCharacteristic characteristic, int status) {
                CompletableFuture<Void> current = write;
                if (current != null) complete(current, status);
            }
        };

        private void complete(CompletableFuture<Void> result, int status) {
            if (status == BluetoothGatt.GATT_SUCCESS) result.complete(null);
            else result.completeExceptionally(new IOException("Bluetooth operation failed"));
        }
    }
}
