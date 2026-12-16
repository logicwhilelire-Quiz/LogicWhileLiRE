import { useEffect, useRef, useState } from 'react'
import { motion, AnimatePresence } from 'framer-motion'

export type FaceStatus =
  | 'ok'
  | 'no_face'
  | 'multiple'
  | 'looking_away'
  | 'camera_covered'
  | 'camera_disabled'
  | 'loading'

interface ExamFaceMonitorProps {
  onStatusChange?: (status: FaceStatus) => void
  size?: number
  width?: number
  height?: number
  shape?: 'circle' | 'card'
  className?: string
  active?: boolean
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
}: ExamFaceMonitorProps) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [status, setStatus] = useState<FaceStatus>('loading')
  const streamRef = useRef<MediaStream | null>(null)
  const animRef = useRef<number | undefined>(undefined)
  const frameRef = useRef(0)
  const lastSampleTimeRef = useRef(0)
  const darkFramesRef = useRef(0)
  const sampleCanvasRef = useRef<HTMLCanvasElement | null>(null)

  const renderW = width ?? size
  const renderH = height ?? size
  const isCard = shape === 'card'

  const getStatusConfig = (s: FaceStatus) => {
    switch (s) {
      case 'ok':
        return { color: '#10B981', label: '1 Face Verified', glow: 'rgba(16,185,129,0.35)' }
      case 'no_face':
        return { color: '#F59E0B', label: 'No Face Detected', glow: 'rgba(245,158,11,0.35)' }
      case 'multiple':
        return { color: '#EF4444', label: 'Multiple Faces', glow: 'rgba(239,68,68,0.45)' }
      case 'looking_away':
        return { color: '#F97316', label: 'Look at Screen', glow: 'rgba(249,115,22,0.35)' }
      case 'camera_covered':
        return { color: '#EF4444', label: 'Camera Covered!', glow: 'rgba(239,68,68,0.55)' }
      case 'camera_disabled':
        return { color: '#EF4444', label: 'Camera Disabled!', glow: 'rgba(239,68,68,0.55)' }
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

    const stopStreamNow = () => {
      if (animRef.current) {
        cancelAnimationFrame(animRef.current)
        animRef.current = undefined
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

    const checkFrameOcclusion = (video: HTMLVideoElement): boolean => {
      try {
        if (!sampleCanvasRef.current) {
          const c = document.createElement('canvas')
          c.width = 32
          c.height = 24
          sampleCanvasRef.current = c
        }
        const ctx = sampleCanvasRef.current.getContext('2d', { willReadFrequently: true })
        if (!ctx) return false
        ctx.drawImage(video, 0, 0, 32, 24)
        const pixels = ctx.getImageData(0, 0, 32, 24).data
        let sumLuma = 0
        let sumSqLuma = 0
        const totalPx = 32 * 24
        for (let i = 0; i < pixels.length; i += 4) {
          const luma = 0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2]
          sumLuma += luma
          sumSqLuma += luma * luma
        }
        const mean = sumLuma / totalPx
        const variance = Math.max(0, sumSqLuma / totalPx - mean * mean)
        // Blocked / lens-capped / covered frame has very low brightness and flat uniform pixels
        return (mean < 12 && variance < 18) || variance < 2.5
      } catch {
        return false
      }
    }

    const init = async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 480 }, height: { ideal: 360 }, facingMode: 'user' },
        })
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop())
          return
        }
        streamRef.current = stream
        const videoTrack = stream.getVideoTracks()[0]
        if (videoTrack) {
          videoTrack.onended = () => {
            if (!cancelled) setStatus('camera_disabled')
          }
          videoTrack.onmute = () => {
            if (!cancelled) setStatus('camera_disabled')
          }
          videoTrack.onunmute = () => {
            if (!cancelled) {
              darkFramesRef.current = 0
              setStatus('loading')
            }
          }
        }

        if (videoRef.current) {
          videoRef.current.srcObject = stream
          await videoRef.current.play()
        }

        let detector: { estimateFaces: (video: HTMLVideoElement) => Promise<Array<unknown>> } | null = null
        try {
          const tfPkg = '@tensorflow-models/' + 'face-detection'
          const tfBackend = '@tensorflow/' + 'tfjs-backend-webgl'
          // @ts-ignore
          const tfModule = await import(/* @vite-ignore */ tfPkg)
          // @ts-ignore
          await import(/* @vite-ignore */ tfBackend)
          detector = await tfModule.createDetector(tfModule.SupportedModels.MediaPipeFaceDetector, {
            runtime: 'mediapipe',
            solutionPath: 'https://cdn.jsdelivr.net/npm/@mediapipe/face_detection',
          })
        } catch {
          detector = null
        }

        const detectLoop = async () => {
          if (cancelled) return
          frameRef.current++
          const now = Date.now()

          if (now - lastSampleTimeRef.current >= 1200) {
            lastSampleTimeRef.current = now

            const currentTrack = streamRef.current?.getVideoTracks()[0]
            if (!currentTrack || currentTrack.readyState !== 'live' || !currentTrack.enabled || currentTrack.muted) {
              setStatus('camera_disabled')
            } else if (videoRef.current && videoRef.current.readyState >= 2) {
              const isOccluded = checkFrameOcclusion(videoRef.current)
              if (isOccluded) {
                darkFramesRef.current += 1
                if (darkFramesRef.current >= 2) {
                  setStatus('camera_covered')
                }
              } else {
                darkFramesRef.current = 0
                if (detector && videoRef.current.readyState === 4) {
                  try {
                    const faces = await detector.estimateFaces(videoRef.current)
                    const count = faces.length
                    let newStatus: FaceStatus = count === 0 ? 'no_face' : count === 1 ? 'ok' : 'multiple'

                    if (count === 1 && (faces[0] as any)?.box) {
                      const box = (faces[0] as any).box
                      const centerX = box.xMin + box.width / 2
                      const videoWidth = videoRef.current.videoWidth || 320
                      if (Math.abs(centerX - videoWidth / 2) > videoWidth * 0.35) {
                        newStatus = 'looking_away'
                      }
                    }

                    setStatus((prev) => (prev !== newStatus ? newStatus : prev))
                  } catch {
                    setStatus((prev) => (prev === 'camera_covered' || prev === 'camera_disabled' ? 'ok' : prev))
                  }
                } else {
                  setStatus((s) =>
                    s === 'loading' || s === 'camera_covered' || s === 'camera_disabled'
                      ? (frameRef.current > 20 ? 'ok' : s)
                      : s
                  )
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
        if (!cancelled) setStatus('camera_disabled')
      }
    }

    init()

    return () => {
      cancelled = true
      stopStreamNow()
    }
  }, [renderW, renderH, active])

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
          style={{
            position: 'relative',
            width: '100%',
            height: renderH,
            borderRadius: isTinyCard ? 8 : 12,
            overflow: 'hidden',
            background: '#050814',
            border: `2px solid ${cfg.color}`,
            boxShadow: `0 0 ${isTinyCard ? 10 : 18}px ${cfg.glow}`,
            transition: 'border-color 0.25s ease, box-shadow 0.25s ease',
          }}
        >
          <video ref={videoRef} style={{ display: 'none' }} muted playsInline />
          <canvas
            ref={canvasRef}
            width={renderW}
            height={renderH}
            style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block', background: '#050814' }}
          />
          {!isTinyCard && (
            <div
              aria-hidden="true"
              style={{
                position: 'absolute',
                inset: 12,
                border: `1px dashed ${cfg.color}55`,
                borderRadius: 10,
                pointerEvents: 'none',
              }}
            />
          )}
          {/* Live camera indicator badge */}
          <div
            style={{
              position: 'absolute',
              top: isTinyCard ? 3 : 8,
              left: isTinyCard ? 3 : 8,
              display: 'inline-flex',
              alignItems: 'center',
              gap: isTinyCard ? 3 : 5,
              padding: isTinyCard ? '1px 5px' : '2px 8px',
              borderRadius: 999,
              background: 'rgba(5, 8, 20, 0.82)',
              border: `1px solid ${cfg.color}66`,
              fontSize: isTinyCard ? '0.52rem' : '0.66rem',
              fontWeight: 800,
              color: cfg.color,
              letterSpacing: '0.03em',
            }}
          >
            <span style={{ width: isTinyCard ? 5 : 6, height: isTinyCard ? 5 : 6, borderRadius: '50%', background: cfg.color, boxShadow: `0 0 6px ${cfg.color}` }} />
            <span>{isTinyCard ? 'CAM' : 'CAM LIVE'}</span>
          </div>
          {!isTinyCard && (
            <div
              style={{
                position: 'absolute',
                bottom: 8,
                right: 8,
                padding: '2px 9px',
                borderRadius: 999,
                background: 'rgba(5, 8, 20, 0.82)',
                border: `1px solid ${cfg.color}66`,
                fontSize: '0.68rem',
                fontWeight: 700,
                color: cfg.color,
              }}
            >
              {cfg.label}
            </div>
          )}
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
        <video ref={videoRef} style={{ display: 'none' }} muted playsInline />
        <canvas
          ref={canvasRef}
          width={size}
          height={size}
          style={{ width: size, height: size, display: 'block' }}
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
