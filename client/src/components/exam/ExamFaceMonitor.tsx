import { useEffect, useRef, useState } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { FilesetResolver, FaceDetector as MpFaceDetector } from '@mediapipe/tasks-vision'
import { MEDIAPIPE_BASE_PATH } from '../../utils/faceDetectorPreload'

export type FaceStatus =
  | 'ok'
  | 'no_face'
  | 'multiple'
  | 'looking_away'
  | 'camera_movement'
  | 'camera_covered'
  | 'camera_disabled'
  | 'detector_error'
  | 'loading'

// Module-level cached WASM resolver so MediaPipe initializes rapidly without re-downloading WASM
let cachedVisionPromise: ReturnType<typeof FilesetResolver.forVisionTasks> | null = null
function getVisionWasm() {
  if (!cachedVisionPromise) {
    cachedVisionPromise = FilesetResolver.forVisionTasks(`${MEDIAPIPE_BASE_PATH}/wasm`).catch((err) => {
      cachedVisionPromise = null
      throw err
    })
  }
  return cachedVisionPromise
}

interface ExamFaceMonitorProps {
  onStatusChange?: (status: FaceStatus) => void
  size?: number
  width?: number
  height?: number
  shape?: 'circle' | 'card'
  className?: string
  active?: boolean
  retryKey?: number
}

/**
 * ExamFaceMonitor — High-efficiency webcam proctoring widget with 0% Three.js/WebGL overhead.
 * Supports enlarged rectangular 'card' view for accurate face framing as well as compact 'circle'.
 */
export default function ExamFaceMonitor({
  onStatusChange,
  size = 52,
  width,
  height,
  shape = 'circle',
  className = '',
  active = true,
  retryKey = 0,
}: ExamFaceMonitorProps) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [status, setStatus] = useState<FaceStatus>('loading')
  const statusRef = useRef<FaceStatus>('loading')
  const muteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const animRef = useRef<number | undefined>(undefined)
  const frameRef = useRef(0)
  const lastSampleTimeRef = useRef(0)
  const darkFramesRef = useRef(0)
  const noFaceFramesRef = useRef(0)
  const multiFaceFramesRef = useRef(0)
  const hasDeliveredLiveFrameRef = useRef(false)
  const sampleCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const prevLumaBytesRef = useRef<Float32Array | null>(null)
  const prevFacePosRef = useRef<{ cx: number; cy: number; t: number } | null>(null)
  const movementScoreRef = useRef(0)

  const renderW = width ?? size
  const renderH = height ?? size
  const isCard = shape === 'card'

  const getStatusConfig = (s: FaceStatus) => {
    switch (s) {
      case 'ok':
        return { color: '#10B981', label: '1 Face Verified', glow: 'rgba(16,185,129,0.35)' }
      case 'no_face':
        return { color: '#F59E0B', label: 'Face Not Visible (3s = Warning)', glow: 'rgba(245,158,11,0.35)' }
      case 'multiple':
        return { color: '#EF4444', label: 'Multiple Faces (1 Violation)', glow: 'rgba(239,68,68,0.45)' }
      case 'looking_away':
        return { color: '#F97316', label: 'Look at Screen', glow: 'rgba(249,115,22,0.35)' }
      case 'camera_movement':
        return { color: '#EF4444', label: 'Camera / Head Movement!', glow: 'rgba(239,68,68,0.5)' }
      case 'camera_covered':
        return { color: '#EF4444', label: 'Camera Covered!', glow: 'rgba(239,68,68,0.55)' }
      case 'camera_disabled':
        return { color: '#EF4444', label: 'Camera Disabled!', glow: 'rgba(239,68,68,0.55)' }
      case 'detector_error':
        return { color: '#EF4444', label: 'Face Detection Error', glow: 'rgba(239,68,68,0.6)' }
      case 'loading':
      default:
        return { color: '#2B7FFF', label: 'Camera Active', glow: 'rgba(43,127,255,0.35)' }
    }
  }

  const onStatusChangeRef = useRef(onStatusChange)
  useEffect(() => {
    onStatusChangeRef.current = onStatusChange
  }, [onStatusChange])

  useEffect(() => {
    const fn = onStatusChangeRef.current
    if (!fn) return
    const id = setTimeout(() => {
      fn(status)
    }, 0)
    return () => clearTimeout(id)
  }, [status])

  useEffect(() => {
    let cancelled = false

    let mpDetector: MpFaceDetector | null = null
    const stopStreamNow = () => {
      if (animRef.current) {
        cancelAnimationFrame(animRef.current)
        animRef.current = undefined
      }
      if (mpDetector) {
        try { mpDetector.close() } catch { }
        mpDetector = null
      }
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => {
          try { t.stop() } catch { }
        })
        streamRef.current = null
      }
      if (videoRef.current) {
        try {
          videoRef.current.pause()
          videoRef.current.srcObject = null
        } catch { }
      }
    }

    if (!active) {
      stopStreamNow()
      return
    }

    const analyzeFrameLightAndMotion = (video: HTMLVideoElement): { isOccluded: boolean; motionDelta: number } => {
      try {
        if (!sampleCanvasRef.current) {
          const c = document.createElement('canvas')
          c.width = 32
          c.height = 24
          sampleCanvasRef.current = c
        }
        const ctx = sampleCanvasRef.current.getContext('2d', { willReadFrequently: true })
        if (!ctx) return { isOccluded: false, motionDelta: 0 }
        ctx.drawImage(video, 0, 0, 32, 24)
        const pixels = ctx.getImageData(0, 0, 32, 24).data
        let sumLuma = 0
        let sumSqLuma = 0
        const totalPx = 32 * 24
        const currLuma = new Float32Array(totalPx)
        const prevLuma = prevLumaBytesRef.current
        let diffSum = 0
        let edgeSum = 0
        let edgeCount = 0
        for (let i = 0, p = 0; i < pixels.length; i += 4, p++) {
          const luma = 0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2]
          currLuma[p] = luma
          sumLuma += luma
          sumSqLuma += luma * luma
          if (p % 32 > 0) {
            edgeSum += Math.abs(luma - currLuma[p - 1])
            edgeCount += 1
          }
          if (p >= 32) {
            edgeSum += Math.abs(luma - currLuma[p - 32])
            edgeCount += 1
          }
          if (prevLuma) diffSum += Math.abs(luma - prevLuma[p])
        }
        const motionDelta = prevLuma ? diffSum / totalPx : 0
        prevLumaBytesRef.current = currLuma
        const mean = sumLuma / totalPx
        const variance = Math.max(0, sumSqLuma / totalPx - mean * mean)
        const edgeEnergy = edgeCount > 0 ? edgeSum / edgeCount : 0
        // Blocked / lens-capped / palm-or-phone-covered frame has near-zero brightness or flat uniform edges
        const isOccluded =
          (mean < 13 && variance < 8) ||
          (mean < 22 && variance < 2.2 && edgeEnergy < 1.2)
        return { isOccluded, motionDelta, mean, variance } as any
      } catch {
        return { isOccluded: false, motionDelta: 0, mean: 128, variance: 50 } as any
      }
    }

    const setFaceStatusSafe = (updater: FaceStatus | ((prev: FaceStatus) => FaceStatus)) => {
      setStatus((prev) => {
        const next = typeof updater === 'function' ? updater(prev) : updater
        statusRef.current = next
        return next
      })
    }

    const clearMuteTimer = () => {
      if (muteTimerRef.current) {
        clearTimeout(muteTimerRef.current)
        muteTimerRef.current = null
      }
    }

    let permStatusObj: PermissionStatus | null = null
    const handlePermissionChange = () => {
      if (cancelled) return
      if (permStatusObj && permStatusObj.state === 'denied') {
        clearMuteTimer()
        setFaceStatusSafe('camera_disabled')
      }
    }
    try {
      if (navigator.permissions && navigator.permissions.query) {
        navigator.permissions.query({ name: 'camera' as PermissionName }).then((ps) => {
          if (cancelled) return
          permStatusObj = ps
          ps.onchange = handlePermissionChange
          if (ps.state === 'denied') {
            setFaceStatusSafe('camera_disabled')
          }
        }).catch(() => { })
      }
    } catch { }

    const init = async (hasRetried = false) => {
      try {
        clearMuteTimer()
        hasDeliveredLiveFrameRef.current = false
        darkFramesRef.current = 0
        noFaceFramesRef.current = 0
        multiFaceFramesRef.current = 0
        if (!cancelled) setFaceStatusSafe('loading')
        let stream: MediaStream
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: { width: { ideal: 480 }, height: { ideal: 360 }, facingMode: 'user' },
          })
        } catch (err: any) {
          if (!cancelled && !hasRetried && err?.name !== 'NotAllowedError' && err?.name !== 'PermissionDeniedError') {
            await new Promise((r) => setTimeout(r, 350))
            if (!cancelled) return init(true)
          }
          throw err
        }
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop())
          return
        }
        streamRef.current = stream
        const acquiredAt = Date.now()
        const videoTrack = stream.getVideoTracks()[0]
        const attachTrackHandlers = (vt: MediaStreamTrack | undefined) => {
          if (!vt) return
          vt.onended = () => {
            clearMuteTimer()
            if (cancelled) return
            const rw = videoRef.current?.videoWidth || 0
            // Retry once if a webcam ends transiently right after startup before delivering a real frame (e.g. Instructions check release race)
            if (!hasRetried && rw <= 2 && Date.now() - acquiredAt < 2500) {
              setTimeout(() => {
                if (!cancelled) void init(true)
              }, 350)
              return
            }
            setFaceStatusSafe('camera_disabled')
          }
          vt.onmute = () => {
            clearMuteTimer()
            muteTimerRef.current = setTimeout(() => {
              if (!cancelled && streamRef.current?.getVideoTracks()[0]?.muted) {
                setFaceStatusSafe('camera_disabled')
              }
            }, 1000)
          }
          vt.onunmute = () => {
            clearMuteTimer()
            if (!cancelled) {
              darkFramesRef.current = 0
              setFaceStatusSafe('loading')
            }
          }
        }
        attachTrackHandlers(videoTrack)

        if (videoRef.current) {
          videoRef.current.srcObject = stream
          await videoRef.current.play().catch(() => { })
        }

        // Wait briefly for slow cameras whose first track ends during startup before starting MediaPipe loop
        if (videoTrack && videoTrack.readyState !== 'live' && !hasRetried) {
          await new Promise((r) => setTimeout(r, 350))
          if (!cancelled) return init(true)
        }

        let mpDetectorReady = false
        try {
          const vision = await getVisionWasm()
          mpDetector = await MpFaceDetector.createFromOptions(vision, {
            baseOptions: {
              modelAssetPath: `${MEDIAPIPE_BASE_PATH}/models/blaze_face_short_range.tflite`,
            },
            runningMode: 'VIDEO',
            minDetectionConfidence: 0.25,
          })
          mpDetectorReady = true
        } catch (detErr) {
          console.error('[ExamFaceMonitor] Bundled MediaPipe FaceDetector failed to load:', detErr)
          if (!cancelled) setStatus('detector_error')
          stopStreamNow()
          return
        }

        if (cancelled) {
          try { mpDetector.close() } catch { }
          stopStreamNow()
          return
        }

        const detectLoop = async () => {
          if (cancelled) return
          frameRef.current++
          const now = Date.now()

          if (mpDetectorReady && now - lastSampleTimeRef.current >= 300) {
            lastSampleTimeRef.current = now

            const currentTrack = streamRef.current?.getVideoTracks()[0]
            if (!currentTrack || currentTrack.readyState !== 'live' || !currentTrack.enabled) {
              if (hasDeliveredLiveFrameRef.current || now - acquiredAt > 1500) {
                setFaceStatusSafe('camera_disabled')
              }
            } else if (currentTrack.muted) {
              // Handled via vt.onmute 1000ms debounce
            } else if (videoRef.current && videoRef.current.readyState >= 2 && videoRef.current.videoWidth > 0) {
              const { isOccluded, motionDelta, mean, variance } = analyzeFrameLightAndMotion(videoRef.current) as any
              const frameLooksBlank = Number(mean ?? 0) < 5 && Number(variance ?? 0) < 2
              if (frameLooksBlank && !hasDeliveredLiveFrameRef.current) {
                // Keep loading briefly until camera hardware outputs first illuminated frame; never flash NOT VISIBLE on blank feed
                if (now - acquiredAt > 4500) {
                  setFaceStatusSafe('camera_disabled')
                }
              } else if (isOccluded && (hasDeliveredLiveFrameRef.current || now - acquiredAt > 3000)) {
                darkFramesRef.current += 1
                noFaceFramesRef.current = 0
                multiFaceFramesRef.current = 0
                if (darkFramesRef.current >= 3) {
                  setFaceStatusSafe('camera_covered')
                }
              } else {
                hasDeliveredLiveFrameRef.current = true
                darkFramesRef.current = 0
                if (mpDetector && videoRef.current.readyState >= 2) {
                  try {
                    const result = mpDetector.detectForVideo(videoRef.current, performance.now())
                    const detections = result?.detections || []
                    const count = detections.length
                    let newStatus: FaceStatus = 'ok'
                    if (count === 0) {
                      multiFaceFramesRef.current = 0
                      noFaceFramesRef.current += 1
                      if (noFaceFramesRef.current < 3) {
                        newStatus = statusRef.current === 'loading' ? 'loading' : statusRef.current
                      } else {
                        newStatus = 'no_face'
                      }
                    } else if (count >= 2) {
                      noFaceFramesRef.current = 0
                      multiFaceFramesRef.current += 1
                      newStatus = multiFaceFramesRef.current >= 2 ? 'multiple' : 'ok'
                    } else {
                      noFaceFramesRef.current = 0
                      multiFaceFramesRef.current = 0
                      newStatus = 'ok'
                    }

                    if (count === 1) {
                      const d = detections[0]
                      const box = d?.boundingBox
                      const vw = videoRef.current.videoWidth || 320
                      const vh = videoRef.current.videoHeight || 240
                      // Keypoint yaw check: MediaPipe keypoints = [rightEye, leftEye, noseTip, mouth, rightEar, leftEar]
                      const kps = d?.keypoints || []
                      let yawAway = false
                      if (kps.length >= 3) {
                        const rightEye = kps[0]
                        const leftEye = kps[1]
                        const nose = kps[2]
                        const eyeDist = Math.abs((leftEye.x ?? 0) - (rightEye.x ?? 0))
                        const eyeMidX = ((rightEye.x ?? 0) + (leftEye.x ?? 0)) / 2
                        if (eyeDist > 0.02 && Math.abs((nose.x ?? eyeMidX) - eyeMidX) > eyeDist * 0.52) {
                          yawAway = true
                        }
                      }
                      const boxAway = Boolean(
                        box && Math.abs((box.originX + box.width / 2) - vw / 2) > vw * 0.43
                      )
                      // Track rapid or large camera / head movement across frames (tolerating normal seated micro-movements)
                      let rapidMovement = motionDelta > 45
                      if (box) {
                        const cx = box.originX + box.width / 2
                        const cy = box.originY + box.height / 2
                        const prevPos = prevFacePosRef.current
                        if (prevPos && now - prevPos.t < 1200) {
                          const dxFrac = Math.abs(cx - prevPos.cx) / vw
                          const dyFrac = Math.abs(cy - prevPos.cy) / vh
                          if (dxFrac > 0.22 || dyFrac > 0.18) {
                            rapidMovement = true
                          }
                        }
                        prevFacePosRef.current = { cx, cy, t: now }
                      }
                      if (rapidMovement) {
                        movementScoreRef.current = Math.min(4, movementScoreRef.current + 1)
                      } else {
                        movementScoreRef.current = Math.max(0, movementScoreRef.current - 0.5)
                      }

                      if (count === 1 && !yawAway && !boxAway && (movementScoreRef.current >= 3 || motionDelta > 55)) {
                        newStatus = 'camera_movement'
                      } else if (count === 1 && (yawAway || boxAway)) {
                        newStatus = 'looking_away'
                      }
                    } else if (count === 1 && motionDelta > 55) {
                      newStatus = 'camera_movement'
                    }

                    setFaceStatusSafe((prev) => (prev !== newStatus ? newStatus : prev))
                  } catch {
                    setFaceStatusSafe('detector_error')
                  }
                }
              }
            }
          }

          if (canvasRef.current && videoRef.current && videoRef.current.readyState >= 2) {
            const ctx = canvasRef.current.getContext('2d')
            if (ctx) {
              const vw = videoRef.current.videoWidth || renderW
              const vh = videoRef.current.videoHeight || renderH
              // Letterbox full camera frame without cropping face edges
              const scale = Math.min(renderW / vw, renderH / vh)
              const drawW = vw * scale
              const drawH = vh * scale
              const offsetX = (renderW - drawW) / 2
              const offsetY = (renderH - drawH) / 2
              ctx.fillStyle = '#050814'
              ctx.fillRect(0, 0, renderW, renderH)
              ctx.save()
              ctx.translate(renderW, 0)
              ctx.scale(-1, 1)
              ctx.drawImage(videoRef.current, offsetX, offsetY, drawW, drawH)
              ctx.restore()
            }
          }

          animRef.current = requestAnimationFrame(detectLoop)
        }

        animRef.current = requestAnimationFrame(detectLoop)
      } catch {
        if (!cancelled) setFaceStatusSafe('camera_disabled')
      }
    }

    init()

    return () => {
      cancelled = true
      if (permStatusObj) {
        try { permStatusObj.onchange = null } catch { }
      }
      clearMuteTimer()
      stopStreamNow()
    }
  }, [renderW, renderH, active, retryKey])

  const cfg = getStatusConfig(status)

  const isInlineCompact = isCard && renderW <= 220
  const isTinyCard = isCard && renderW <= 110

  if (isCard) {
    return (
      <div
        className={className}
        title={isInlineCompact ? `Proctor Camera: ${cfg.label}` : undefined}
        style={{
          width: isInlineCompact ? renderW : '100%',
          flexShrink: 0,
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
        }}
      >
        <div
          data-face-status={status}
          title={cfg.label}
          style={{
            position: 'relative',
            width: '100%',
            height: renderH,
            borderRadius: isTinyCard ? 8 : 12,
            overflow: 'hidden',
            background: '#050814',
            border: `2.5px solid ${cfg.color}`,
            boxShadow: `0 0 ${isTinyCard ? 12 : 20}px ${cfg.glow}`,
            transition: 'border-color 0.25s ease, box-shadow 0.25s ease',
          }}
        >
          <video
            ref={videoRef}
            data-proctor-video="true"
            autoPlay
            muted
            playsInline
            style={{
              width: '100%',
              height: '100%',
              objectFit: 'cover',
              transform: 'scaleX(-1)',
              display: 'block',
              background: '#050814',
            }}
          />
          <canvas
            ref={canvasRef}
            data-proctor-canvas="true"
            width={renderW}
            height={renderH}
            style={{ position: 'absolute', width: 1, height: 1, opacity: 0, pointerEvents: 'none' }}
          />
        </div>
      </div>
    )
  }

  return (
    <div
      className={className}
      style={{
        position: 'relative',
        width: size,
        height: size,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <div
        style={{
          width: size,
          height: size,
          borderRadius: '50%',
          overflow: 'hidden',
          border: `2px solid ${cfg.color}`,
          boxShadow: `0 0 12px ${cfg.glow}`,
          position: 'relative',
          transition: 'border-color 0.3s ease, box-shadow 0.3s ease',
        }}
      >
        <video
          ref={videoRef}
          data-proctor-video="true"
          autoPlay
          muted
          playsInline
          style={{
            width: size,
            height: size,
            objectFit: 'cover',
            transform: 'scaleX(-1)',
            display: 'block',
          }}
        />
        <canvas
          ref={canvasRef}
          data-proctor-canvas="true"
          width={size}
          height={size}
          style={{ position: 'absolute', width: 1, height: 1, opacity: 0, pointerEvents: 'none' }}
        />
        <div
          style={{
            position: 'absolute',
            inset: 0,
            background: `radial-gradient(circle at center, transparent 40%, ${cfg.color}15 100%)`,
            pointerEvents: 'none',
          }}
        />
      </div>

      <AnimatePresence mode="wait">
        <motion.div
          key={status}
          initial={{ opacity: 0, scale: 0.8 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.8 }}
          transition={{ duration: 0.2 }}
          style={{
            position: 'absolute',
            bottom: -22,
            left: '50%',
            transform: 'translateX(-50%)',
            padding: '2px 8px',
            borderRadius: 999,
            background: `${cfg.color}20`,
            border: `1px solid ${cfg.color}55`,
            fontSize: '0.6rem',
            fontWeight: 700,
            letterSpacing: '0.04em',
            color: cfg.color,
            whiteSpace: 'nowrap',
          }}
        >
          {cfg.label}
        </motion.div>
      </AnimatePresence>
    </div>
  )
}
