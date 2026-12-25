export const MEDIAPIPE_ASSET_VERSION = 'v1.5.0'
export const MEDIAPIPE_BASE_PATH = `/mediapipe/${MEDIAPIPE_ASSET_VERSION}`
export const FACE_DETECTOR_CACHE_NAME = `lw-mediapipe-face-${MEDIAPIPE_ASSET_VERSION}`

export const FACE_DETECTOR_ASSETS: Array<{ url: string; label: string; approxBytes: number }> = [
  { url: `${MEDIAPIPE_BASE_PATH}/wasm/vision_wasm_internal.js`, label: 'WASM runtime', approxBytes: 354744 },
  { url: `${MEDIAPIPE_BASE_PATH}/wasm/vision_wasm_internal.wasm`, label: 'Vision engine (WASM)', approxBytes: 13793926 },
  { url: `${MEDIAPIPE_BASE_PATH}/models/blaze_face_short_range.tflite`, label: 'Face model (TFLite)', approxBytes: 229746 },
]

export interface FacePreloadProgress {
  status: 'idle' | 'loading' | 'ready' | 'error'
  percent: number
  loadedBytes: number
  totalBytes: number
  error: string | null
  cached: boolean
}

let inFlightPreload: Promise<FacePreloadProgress> | null = null

export async function preloadFaceDetectorAssets(
  onProgress?: (p: FacePreloadProgress) => void
): Promise<FacePreloadProgress> {
  const approxTotal = FACE_DETECTOR_ASSETS.reduce((s, a) => s + a.approxBytes, 0)
  const report = (p: FacePreloadProgress) => {
    try { onProgress?.(p) } catch { }
    return p
  }

  if (inFlightPreload) {
    return inFlightPreload
  }

  inFlightPreload = (async (): Promise<FacePreloadProgress> => {
    try {
      let cache: Cache | null = null
      try {
        if (typeof caches !== 'undefined') {
          cache = await caches.open(FACE_DETECTOR_CACHE_NAME)
        }
      } catch {
        cache = null
      }

      let downloadedTotal = 0
      let allCached = Boolean(cache)
      const knownTotal = approxTotal

      report({
        status: 'loading',
        percent: 0,
        loadedBytes: 0,
        totalBytes: knownTotal,
        error: null,
        cached: false,
      })

      for (const asset of FACE_DETECTOR_ASSETS) {
        if (cache) {
          const hit = await cache.match(asset.url)
          if (hit) {
            const len = Number(hit.headers.get('content-length')) || asset.approxBytes
            downloadedTotal += len
            report({
              status: 'loading',
              percent: Math.min(99, Math.round((downloadedTotal / knownTotal) * 100)),
              loadedBytes: downloadedTotal,
              totalBytes: Math.max(knownTotal, downloadedTotal),
              error: null,
              cached: true,
            })
            continue
          }
        }
        allCached = false

        const res = await fetch(asset.url, { cache: 'force-cache' })
        if (!res.ok) {
          throw new Error(`Failed to download ${asset.label} (HTTP ${res.status})`)
        }

        if (res.body && typeof res.body.getReader === 'function') {
          const reader = res.body.getReader()
          const chunks: Uint8Array[] = []
          let fileBytes = 0
          while (true) {
            const { done, value } = await reader.read()
            if (done) break
            if (value) {
              chunks.push(value)
              fileBytes += value.byteLength
              const cur = downloadedTotal + fileBytes
              report({
                status: 'loading',
                percent: Math.min(99, Math.round((cur / Math.max(knownTotal, cur)) * 100)),
                loadedBytes: cur,
                totalBytes: Math.max(knownTotal, cur),
                error: null,
                cached: false,
              })
            }
          }
          downloadedTotal += fileBytes
          if (cache) {
            const blob = new Blob(chunks as BlobPart[], { type: res.headers.get('content-type') || 'application/octet-stream' })
            await cache.put(asset.url, new Response(blob, { headers: { 'content-type': blob.type, 'content-length': String(fileBytes) } }))
          }
        } else {
          const buf = await res.arrayBuffer()
          downloadedTotal += buf.byteLength
          if (cache) {
            await cache.put(asset.url, new Response(buf, { headers: { 'content-length': String(buf.byteLength) } }))
          }
        }
      }

      return report({
        status: 'ready',
        percent: 100,
        loadedBytes: downloadedTotal,
        totalBytes: downloadedTotal,
        error: null,
        cached: allCached,
      })
    } catch (err: any) {
      return report({
        status: 'error',
        percent: 0,
        loadedBytes: 0,
        totalBytes: approxTotal,
        error: err?.message || 'Unable to load face detection files.',
        cached: false,
      })
    } finally {
      inFlightPreload = null
    }
  })()

  return inFlightPreload
}

export function formatMB(bytes: number): string {
  if (!bytes || bytes <= 0) return '0.0 MB'
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}
