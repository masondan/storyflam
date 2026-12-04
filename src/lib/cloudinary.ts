const CLOUD_NAME = import.meta.env.VITE_CLOUDINARY_CLOUD_NAME
const UPLOAD_PRESET = import.meta.env.VITE_CLOUDINARY_UPLOAD_PRESET

const MAX_IMAGE_FILE_SIZE = 10 * 1024 * 1024 // 10MB client limit
const COMPRESSED_IMAGE_MAX = 5 * 1024 * 1024 // 5MB after compression
const VIDEO_CHUNK_SIZE = 8 * 1024 * 1024 // 8MB chunks for video upload
const MAX_CAROUSEL_IMAGES = 8 // Max images per carousel (mobile data consideration)

const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp']
const ALLOWED_VIDEO_TYPES = ['video/mp4', 'video/webm']

export interface UploadResult {
  url: string
  width: number
  height: number
  publicId: string
  error?: string
}

export interface ChunkedUploadState {
  uploadId: string
  totalChunks: number
  uploadedChunks: number
  lastSuccessfulChunk: number
}

/**
 * Compress image using Canvas API
 * Converts to JPEG at 75% quality, maintains dimensions
 */
export async function compressImage(file: File): Promise<File> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()

    reader.onload = (e) => {
      const img = new Image()

      img.onload = () => {
        const canvas = document.createElement('canvas')
        canvas.width = img.width
        canvas.height = img.height

        const ctx = canvas.getContext('2d')
        if (!ctx) {
          reject(new Error('Could not get canvas context'))
          return
        }

        ctx.drawImage(img, 0, 0)

        // Convert to JPEG at 75% quality
        canvas.toBlob(
          (blob) => {
            if (!blob) {
              reject(new Error('Could not compress image'))
              return
            }
            const compressedFile = new File([blob], file.name, {
              type: 'image/jpeg',
              lastModified: Date.now()
            })
            resolve(compressedFile)
          },
          'image/jpeg',
          0.75
        )
      }

      img.onerror = () => {
        reject(new Error('Could not load image'))
      }

      img.src = e.target?.result as string
    }

    reader.onerror = () => {
      reject(new Error('Could not read file'))
    }

    reader.readAsDataURL(file)
  })
}

export { MAX_IMAGE_FILE_SIZE, COMPRESSED_IMAGE_MAX, ALLOWED_IMAGE_TYPES, ALLOWED_VIDEO_TYPES, MAX_CAROUSEL_IMAGES }

export async function uploadImage(file: File): Promise<UploadResult> {
  const formData = new FormData()
  formData.append('file', file)
  formData.append('upload_preset', UPLOAD_PRESET)
  formData.append('folder', 'storyflam/images')

  try {
    const response = await fetch(
      `https://api.cloudinary.com/v1_1/${CLOUD_NAME}/image/upload`,
      { method: 'POST', body: formData }
    )

    if (!response.ok) {
      return { url: '', width: 0, height: 0, publicId: '', error: 'Failed to upload image' }
    }

    const data = await response.json() as Record<string, unknown>

    return {
      url: data.secure_url as string,
      width: data.width as number,
      height: data.height as number,
      publicId: data.public_id as string
    }
  } catch (err) {
    console.error('Upload error:', err)
    return { url: '', width: 0, height: 0, publicId: '', error: 'Upload failed' }
  }
}

export function getOptimizedUrl(url: string, width: number = 800): string {
  if (!url.includes('cloudinary.com')) return url
  return url.replace('/upload/', `/upload/w_${width},q_auto,f_auto/`)
}

export function getThumbnailUrl(url: string, size: number = 300): string {
  if (!url.includes('cloudinary.com')) return url
  return url.replace('/upload/', `/upload/w_${size},h_${size},c_fill,q_auto,f_auto/`)
}

export async function uploadVideo(file: File): Promise<UploadResult> {
  const formData = new FormData()
  formData.append('file', file)
  formData.append('upload_preset', UPLOAD_PRESET)
  formData.append('folder', 'storyflam/videos')

  try {
    const response = await fetch(
      `https://api.cloudinary.com/v1_1/${CLOUD_NAME}/video/upload`,
      { method: 'POST', body: formData }
    )

    if (!response.ok) {
      return { url: '', width: 0, height: 0, publicId: '', error: 'Failed to upload video' }
    }

    const data = await response.json() as Record<string, unknown>

    return {
      url: data.secure_url as string,
      width: data.width as number,
      height: data.height as number,
      publicId: data.public_id as string
    }
  } catch (err) {
    console.error('Upload error:', err)
    return { url: '', width: 0, height: 0, publicId: '', error: 'Upload failed' }
  }
}

/**
 * Chunked video upload with smooth progress tracking and retry capability
 * Uses XMLHttpRequest for sub-chunk progress events (smooth % updates)
 * Splits large files into 8MB chunks and uploads sequentially
 * Supports resuming from last successful chunk on failure
 */
export async function uploadVideoChunked(
  file: File,
  onProgress: (progress: number, chunkIndex: number, totalChunks: number) => void,
  uploadState?: ChunkedUploadState
): Promise<UploadResult> {
  const CHUNK_SIZE = VIDEO_CHUNK_SIZE
  const totalChunks = Math.ceil(file.size / CHUNK_SIZE)
  const uploadId = uploadState?.uploadId || `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`
  
  let uploadedChunks = uploadState?.uploadedChunks || 0
  let lastSuccessfulChunk = uploadState?.lastSuccessfulChunk ?? -1
  let finalUploadResult: UploadResult | null = null

  try {
    // Upload chunks sequentially
    for (let chunkIndex = uploadedChunks; chunkIndex < totalChunks; chunkIndex++) {
      const start = chunkIndex * CHUNK_SIZE
      const end = Math.min(start + CHUNK_SIZE, file.size)
      const chunk = file.slice(start, end)

      const formData = new FormData()
      formData.append('file', chunk)
      formData.append('upload_preset', UPLOAD_PRESET)
      formData.append('folder', 'storyflam/videos')
      formData.append('public_id', uploadId)
      formData.append('resource_type', 'video')

      try {
        // Use XMLHttpRequest for smooth sub-chunk progress events
        const uploadResult = await uploadChunkWithXHR(
          chunk,
          uploadId,
          start,
          end,
          file.size,
          (chunkProgress) => {
            // Smooth progress: combine chunk index + sub-chunk progress
            const baseProgress = (chunkIndex / totalChunks) * 100
            const chunkProgressAmount = (chunkProgress / totalChunks)
            const totalProgress = Math.round(baseProgress + chunkProgressAmount)
            onProgress(totalProgress, chunkIndex + 1, totalChunks)
          }
        )

        if (uploadResult.error) {
          console.error(`Chunk ${chunkIndex} upload failed:`, uploadResult.error)
          return {
            url: '',
            width: 0,
            height: 0,
            publicId: '',
            error: `Upload failed at chunk ${chunkIndex + 1}. Tap to retry.`
          }
        }

        lastSuccessfulChunk = chunkIndex
        uploadedChunks = chunkIndex + 1
        finalUploadResult = uploadResult

        // Report chunk completion
        const progressPercent = Math.round((uploadedChunks / totalChunks) * 100)
        onProgress(progressPercent, chunkIndex + 1, totalChunks)

        // Small delay between chunks to avoid rate limiting
        if (chunkIndex < totalChunks - 1) {
          await new Promise(resolve => setTimeout(resolve, 100))
        }
      } catch (chunkErr) {
        console.error(`Chunk ${chunkIndex} network error:`, chunkErr)
        return {
          url: '',
          width: 0,
          height: 0,
          publicId: '',
          error: `Upload interrupted at chunk ${chunkIndex + 1}. Tap to retry.`
        }
      }
    }

    // Return the final upload result from the last chunk
    // (Cloudinary returns the complete asset metadata on the last chunk)
    if (finalUploadResult && finalUploadResult.url) {
      return finalUploadResult
    }

    return { url: '', width: 0, height: 0, publicId: '', error: 'Upload completed but no URL returned' }
  } catch (err) {
    console.error('Chunked upload error:', err)
    return { url: '', width: 0, height: 0, publicId: '', error: 'Upload failed' }
  }
}

/**
 * Upload a single chunk using XMLHttpRequest for progress events
 */
function uploadChunkWithXHR(
  chunk: Blob,
  uploadId: string,
  start: number,
  end: number,
  fileSize: number,
  onProgress: (progress: number) => void
): Promise<UploadResult> {
  return new Promise((resolve) => {
    const formData = new FormData()
    formData.append('file', chunk)
    formData.append('upload_preset', UPLOAD_PRESET)
    formData.append('folder', 'storyflam/videos')
    formData.append('public_id', uploadId)
    formData.append('resource_type', 'video')

    const xhr = new XMLHttpRequest()

    // Track upload progress for this chunk
    xhr.upload.addEventListener('progress', (e) => {
      if (e.lengthComputable) {
        const chunkProgress = (e.loaded / e.total) * 100
        onProgress(chunkProgress)
      }
    })

    xhr.addEventListener('load', () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const data = JSON.parse(xhr.responseText) as Record<string, unknown>
          resolve({
            url: data.secure_url as string,
            width: data.width as number,
            height: data.height as number,
            publicId: data.public_id as string
          })
        } catch (err) {
          resolve({ url: '', width: 0, height: 0, publicId: '', error: 'Failed to parse response' })
        }
      } else {
        resolve({ url: '', width: 0, height: 0, publicId: '', error: `HTTP ${xhr.status}` })
      }
    })

    xhr.addEventListener('error', () => {
      resolve({ url: '', width: 0, height: 0, publicId: '', error: 'Network error' })
    })

    xhr.addEventListener('abort', () => {
      resolve({ url: '', width: 0, height: 0, publicId: '', error: 'Upload aborted' })
    })

    xhr.open('POST', `https://api.cloudinary.com/v1_1/${CLOUD_NAME}/video/upload`)
    xhr.setRequestHeader('X-Unique-Upload-Id', uploadId)
    xhr.setRequestHeader('Content-Range', `bytes ${start}-${end - 1}/${fileSize}`)
    xhr.send(formData)
  })
}

export function getOptimizedVideoUrl(url: string): string {
  if (!url.includes('cloudinary.com')) return url
  return url.replace('/upload/', '/upload/h_1280,c_limit,q_auto,f_auto/')
}
