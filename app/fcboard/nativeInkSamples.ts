/** NativeInkView uses float32 triples for dense contacts on both surfaces. */
export const decodeNativeInkSamples = async (contact: {
  points: [number, number, number][];
  pointsBinary?: string;
}) => {
  if (contact.pointsBinary) {
    const bytes = atob(contact.pointsBinary);
    if (bytes.length > 120000 * 12 || bytes.length % 12) {
      throw new Error("Invalid native stroke samples");
    }
    const values = new DataView(new ArrayBuffer(12));
    for (let offset = 0; offset < bytes.length; offset += 12) {
      for (let i = 0; i < 12; i++) {
        values.setUint8(i, bytes.charCodeAt(offset + i));
      }
      contact.points.push([
        values.getFloat32(0, true),
        values.getFloat32(4, true),
        values.getFloat32(8, true),
      ]);
      if (offset && offset % (4096 * 12) === 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    }
    delete contact.pointsBinary;
  }
};
