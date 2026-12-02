fcboard_product_dir := $(call my-dir)
PRODUCT_PACKAGES += Fcboard
PRODUCT_COPY_FILES += \
    $(fcboard_product_dir)/privapp-permissions-com.fcjy.fcboard.xml:$(TARGET_COPY_OUT_SYSTEM)/etc/permissions/privapp-permissions-com.fcjy.fcboard.xml \
    $(fcboard_product_dir)/default-permissions-com.fcjy.fcboard.xml:$(TARGET_COPY_OUT_SYSTEM)/etc/default-permissions/default-permissions-com.fcjy.fcboard.xml
