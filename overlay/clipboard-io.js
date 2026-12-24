const crypto = require('crypto');

// nativeImage can only decode these two; PNG first because it is lossless.
const DECODABLE_IMAGE_TYPES = ['image/png', 'image/jpeg'];

/**
 * The one place that talks to Electron's clipboard module. Since Electron 44 every call returns a
 * Promise and pictures arrive as ClipboardItem blobs instead of a NativeImage, so callers go through
 * these awaited helpers rather than risk treating a Promise as text.
 */
function createClipboardIo({ clipboard, nativeImage }) {
  return {
    // Resolves null when the clipboard could not be read. That says nothing about what is on it.
    async readText() {
      try {
        return String((await clipboard.readText()) || '');
      } catch {
        return null;
      }
    },

    async writeText(text) {
      try {
        await clipboard.writeText(String(text || ''));
        return true;
      } catch {
        return false;
      }
    },

    // Resolves null when the clipboard holds no picture; rejects when it could not be read at all.
    async readImage() {
      for (const item of await clipboard.read()) {
        const type = DECODABLE_IMAGE_TYPES.find((candidate) => item.types.includes(candidate));
        if (!type) continue;
        const blob = await item.getType(type);
        const bytes = Buffer.from(await blob.arrayBuffer());
        const image = nativeImage.createFromBuffer(bytes);
        if (image.isEmpty()) continue;
        return { image, sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
      }
      return null;
    },
  };
}

module.exports = { createClipboardIo };
