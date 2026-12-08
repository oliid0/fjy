#include <jni.h>
#include <dirent.h>
#include <fcntl.h>
#include <linux/input.h>
#include <poll.h>
#include <sys/ioctl.h>
#include <sys/system_properties.h>
#include <cstring>
#include <unistd.h>

#include <algorithm>
#include <array>
#include <string>
#include <vector>

namespace {

constexpr size_t kBytes = (KEY_MAX + 8) / 8;
using KeyBits = std::array<unsigned char, kBytes>;
bool bit(const KeyBits &bits, int key) { return bits[key / 8] & (1u << (key % 8)); }

struct Device {
    int fd;
    std::string path;
    std::string name;
    input_id id;
    bool bsd;
    bool vendorKeys;
    bool keyEvents;
    bool pointer;
    KeyBits keys{};
    bool inSync = true;
};

using Devices = std::vector<Device>;

const char *label(int code) {
    switch (code) {
        case KEY_0: return "0";
        case KEY_3: return "3";
        case KEY_4: return "4";
        case KEY_7: return "7";
        case KEY_8: return "8";
        case KEY_9: return "9";
        case KEY_A: return "A";
        case KEY_B: return "B";
        case KEY_C: return "C";
        case KEY_D: return "D";
        case KEY_PAGEUP: return "PAGE_UP";
        case KEY_PAGEDOWN: return "PAGE_DOWN";
        default: return nullptr;
    }
}

void sampleKeys(Device &device) {
    device.keys.fill(0);
    ioctl(device.fd, EVIOCGKEY(device.keys.size()), device.keys.data());
}

void openBoard(const std::string &path, Devices &devices) {
    const int fd = open(path.c_str(), O_RDONLY | O_NONBLOCK | O_CLOEXEC | O_NOFOLLOW);
    if (fd < 0) return;
    char name[256]{};
    input_id id{};
    KeyBits keys{};
    if (ioctl(fd, EVIOCGNAME(sizeof(name) - 1), name) < 0 ||
        ioctl(fd, EVIOCGID, &id) < 0 ||
        ioctl(fd, EVIOCGBIT(EV_KEY, keys.size()), keys.data()) < 0) {
        close(fd);
        return;
    }
    const std::string deviceName(name);
    const bool bsd = (id.vendor == 0 && id.product == 0 && deviceName == "BSD_UartTouch") ||
        (id.vendor == 0x003f && id.product == 0 && deviceName == "BSD_TouchScreen") ||
        (deviceName == "qwerty" && bit(keys, 198) && (bit(keys, 206) || bit(keys, 209)));
    const bool knownUsb = id.vendor == 0x0483 && (id.product == 0xba50 || id.product == 0xba51);
    const bool touchPlanet = deviceName.rfind("TouchPlanet ETDV3", 0) == 0 &&
        (knownUsb || (id.vendor == 0 && id.product == 0));
    const bool boardFamily = touchPlanet ||
        (knownUsb && deviceName.rfind("InfraredMultiTouch-61 Touch Device,", 0) == 0);
    const bool hid = boardFamily && bit(keys, KEY_LEFTCTRL) && bit(keys, KEY_LEFTALT) && bit(keys, KEY_LEFTMETA);
    const bool vendorKeys = bsd || (touchPlanet && bit(keys, 198) && (bit(keys, 206) || bit(keys, 209)));
    KeyBits axes{};
    KeyBits relative{};
    const bool absolute = ioctl(fd, EVIOCGBIT(EV_ABS, axes.size()), axes.data()) >= 0 &&
        ((bit(axes, ABS_MT_POSITION_X) && bit(axes, ABS_MT_POSITION_Y)) ||
         (bit(axes, ABS_X) && bit(axes, ABS_Y) &&
          (bit(keys, BTN_TOUCH) || bit(keys, BTN_TOOL_PEN))));
    const bool mouse = ioctl(fd, EVIOCGBIT(EV_REL, relative.size()), relative.data()) >= 0 &&
        bit(relative, REL_X) && bit(relative, REL_Y) && bit(keys, BTN_LEFT);
    const bool pointer = boardFamily && (absolute || mouse);
    if (!hid && !vendorKeys && !pointer) {
        close(fd);
        return;
    }
    devices.push_back({fd, path, deviceName, id, bsd, vendorKeys, hid || vendorKeys, pointer});
    if (hid || vendorKeys) sampleKeys(devices.back());
}

}  // namespace

extern "C" JNIEXPORT jboolean JNICALL
Java_com_fcjy_fcboard_BoardEvdev_readVendorDualScreen(JNIEnv *, jclass) {
    const prop_info *property = __system_property_find("persist.sys.customer.hw");
    if (property == nullptr) return JNI_FALSE;
    bool dualScreen = false;
    __system_property_read_callback(property, [](void *result, const char *, const char *value, uint32_t) {
        *static_cast<bool *>(result) = std::strcmp(value, "14") == 0;
    }, &dualScreen);
    return dualScreen ? JNI_TRUE : JNI_FALSE;
}

extern "C" JNIEXPORT jlong JNICALL
Java_com_fcjy_fcboard_BoardEvdev_create(JNIEnv *, jclass) {
    return reinterpret_cast<jlong>(new Devices);
}

extern "C" JNIEXPORT jobjectArray JNICALL
Java_com_fcjy_fcboard_BoardEvdev_scan(JNIEnv *env, jclass, jlong handle) {
    auto &devices = *reinterpret_cast<Devices *>(handle);
    std::vector<std::string> paths;
    if (DIR *directory = opendir("/dev/input")) {
        while (dirent *entry = readdir(directory)) {
            const std::string name(entry->d_name);
            if (name.rfind("event", 0) == 0 && name.size() > 5 &&
                name.find_first_not_of("0123456789", 5) == std::string::npos) {
                paths.push_back("/dev/input/" + name);
            }
        }
        closedir(directory);
    }
    devices.erase(std::remove_if(devices.begin(), devices.end(), [&](const Device &device) {
        if (device.fd >= 0 && std::find(paths.begin(), paths.end(), device.path) != paths.end()) return false;
        if (device.fd >= 0) close(device.fd);
        return true;
    }), devices.end());
    for (const auto &path : paths) {
        if (std::none_of(devices.begin(), devices.end(), [&](const Device &device) { return device.path == path; })) {
            openBoard(path, devices);
        }
    }
    jclass stringClass = env->FindClass("java/lang/String");
    jobjectArray result = env->NewObjectArray(devices.size(), stringClass, nullptr);
    for (size_t i = 0; i < devices.size(); i++) {
        const auto &device = devices[i];
        const std::string signature = device.name + "\n" + std::to_string(device.id.vendor) +
            "\n" + std::to_string(device.id.product) + "\n" +
            (device.keyEvents ? "keys" : "") + (device.pointer ? "pointer" : "");
        jstring value = env->NewStringUTF(signature.c_str());
        env->SetObjectArrayElement(result, i, value);
        env->DeleteLocalRef(value);
    }
    return result;
}

extern "C" JNIEXPORT void JNICALL
Java_com_fcjy_fcboard_BoardEvdev_poll(JNIEnv *env, jobject reader, jlong handle) {
    auto &devices = *reinterpret_cast<Devices *>(handle);
    std::vector<pollfd> watched;
    for (const Device &device : devices) watched.push_back({device.keyEvents ? device.fd : -1, POLLIN, 0});
    if (poll(watched.data(), watched.size(), 100) <= 0) return;
    jmethodID deliver = env->GetMethodID(env->GetObjectClass(reader), "deliver", "(Ljava/lang/String;IILjava/lang/String;IZ)V");
    if (deliver == nullptr) return;
    for (size_t i = 0; i < devices.size(); i++) {
        auto &device = devices[i];
        if (watched[i].revents & (POLLHUP | POLLERR | POLLNVAL)) {
            close(device.fd);
            device.fd = -1;
            continue;
        }
        if (!(watched[i].revents & POLLIN)) continue;
        input_event events[64];
        const ssize_t bytes = read(device.fd, events, sizeof(events));
        if (bytes <= 0) continue;
        for (size_t index = 0; index < static_cast<size_t>(bytes) / sizeof(input_event); index++) {
            const input_event &event = events[index];
            if (event.type == EV_SYN && event.code == SYN_DROPPED) {
                device.inSync = false;
                continue;
            }
            if (!device.inSync) {
                if (event.type == EV_SYN && event.code == SYN_REPORT) {
                    sampleKeys(device);
                    device.inSync = true;
                }
                continue;
            }
            if (event.type != EV_KEY || event.code > KEY_MAX) continue;
            const auto mask = static_cast<unsigned char>(1u << (event.code % 8));
            if (event.value) device.keys[event.code / 8] |= mask;
            else device.keys[event.code / 8] &= ~mask;
            if (event.value != 1) continue;
            const bool chord = (bit(device.keys, KEY_LEFTCTRL) || bit(device.keys, KEY_RIGHTCTRL)) &&
                (bit(device.keys, KEY_LEFTALT) || bit(device.keys, KEY_RIGHTALT)) &&
                (bit(device.keys, KEY_LEFTMETA) || bit(device.keys, KEY_RIGHTMETA));
            const bool vendorKey = device.vendorKeys && ((event.code >= 198 && event.code <= 219) || event.code == 230);
            const char *key = device.bsd ? nullptr : label(event.code);
            if (key == nullptr ? !vendorKey
                               : !chord && event.code != KEY_PAGEUP && event.code != KEY_PAGEDOWN) continue;
            jstring name = env->NewStringUTF(device.name.c_str());
            jstring action = key == nullptr ? nullptr : env->NewStringUTF(key);
            env->CallVoidMethod(reader, deliver, name, static_cast<jint>(device.id.vendor),
                static_cast<jint>(device.id.product), action, static_cast<jint>(event.code),
                static_cast<jboolean>(chord));
            env->DeleteLocalRef(name);
            if (action != nullptr) env->DeleteLocalRef(action);
            if (env->ExceptionCheck()) return;
        }
    }
}

extern "C" JNIEXPORT void JNICALL
Java_com_fcjy_fcboard_BoardEvdev_destroy(JNIEnv *, jclass, jlong handle) {
    auto *devices = reinterpret_cast<Devices *>(handle);
    for (const auto &device : *devices) if (device.fd >= 0) close(device.fd);
    delete devices;
}
