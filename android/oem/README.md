# 系统镜像集成

使用与目标 ROM 匹配的平台证书签名的 `systemRelease`，按设备 ABI 选一个 APK 放入 `/system/app/Fcboard/Fcboard.apk`。保持应用独立 UID，主进程中的 WebView 不能用系统 UID。镜像构建时保留 APK 原签名。普通调试包不能作为系统升级包。

将本目录的 `etc/default-permissions/default-permissions-fcboard.xml` 复制到镜像的 `/system/etc/default-permissions/`。这是预装应用初始的相机、麦克风和附近设备授权，用户可撤回。Android 15 及以上如要允许未预装的平台签名版调用对应控制接口，还需将 `etc/permissions/signature-permissions-fcboard.xml` 放入 `/system/etc/permissions/`。签名白名单不会为普通安装授予运行时权限。无障碍、投屏和特殊访问按系统流程授权。

## 外部更新

后续用安装器分发相同包名、签名和 ABI 的独立 UID 版本。每次发布设置递增的 `FCBOARD_VERSION_CODE`，默认使用 GitHub 工作流序号加 5，本地未指定时为 5。首次预装和后续更新要用同一套版本序列。系统镜像无需随 APK 一起升级。已经用 `android.uid.system` 安装的旧版无法直接覆盖迁移，需先备份并通过设备厂商的镜像迁移流程切换。

## 验收

1. 用 `adb shell dumpsys package com.fcjy.fcboard` 核查 UID、路径、版本和运行时授权。检查麦克风与摄像头拒绝授权时的语音和白板行为。
2. 冷启动后立即书写并操作工具栏，确认 WebView、内置浏览器与文档窗口可用。检查设置直控的实际状态以及无权限时系统控制页的回退。
3. 保存白板，用 `adb install -r` 安装新版本，再次检查版本、签名、UID、授权与已保存白板。应用数据和系统预装身份应该保留。
