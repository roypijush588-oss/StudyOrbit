// Vercel rejects request bodies over 4.5 MB before the API runs, and base64 makes
// files about a third bigger. These limits keep every upload under that.
export const MAX_UPLOAD_BYTES = 2.7 * 1024 * 1024; // all images and PDFs in one message
export const MAX_AUDIO_BYTES = 3 * 1024 * 1024;

const SMALL_IMAGE_BYTES = 600 * 1024;
const MAX_IMAGE_EDGE = 1800;

/** Re-encodes large photos so they fit, keeping text in them readable. */
export async function shrinkImage(file: File, mimeType: string): Promise<{ blob: Blob; mimeType: string }> {
  const original = { blob: file as Blob, mimeType };
  // GIFs would lose their animation.
  if (file.size <= SMALL_IMAGE_BYTES || mimeType === 'image/gif') return original;

  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return original;
    // JPEG has no transparency; without this, clear areas turn black.
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82));
    return blob && blob.size < file.size ? { blob, mimeType: 'image/jpeg' } : original;
  } catch {
    // Formats the browser cannot decode (some HEIC files) are sent unchanged.
    return original;
  } finally {
    URL.revokeObjectURL(url);
  }
}
