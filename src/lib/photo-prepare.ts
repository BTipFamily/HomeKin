/** Plenty for the largest place a profile photo is shown, at phone resolution. */
const MAX_EDGE = 1000

/**
 * Shrinks a photo to a JPEG in the browser, or null if the browser cannot read it.
 *
 * Phone photos are often over the bucket's 5MB limit, and re-drawing one also
 * drops the hidden details phones attach, such as where it was taken — which
 * matters because the profile-photos bucket is public.
 *
 * Null is mostly iPhone HEIC files outside Safari. Uploading those untouched
 * would give the family a picture most of their browsers cannot show either.
 */
export async function preparePhoto(file: File): Promise<Blob | null> {
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    await image.decode()

    const scale = Math.min(1, MAX_EDGE / Math.max(image.naturalWidth, image.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
    const context = canvas.getContext('2d')
    if (!context) return null

    // JPEG has no transparency; without this a see-through PNG turns black.
    context.fillStyle = '#fff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.imageSmoothingQuality = 'high'
    context.drawImage(image, 0, 0, canvas.width, canvas.height)

    return await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.88))
  } catch {
    return null
  } finally {
    URL.revokeObjectURL(url)
  }
}
