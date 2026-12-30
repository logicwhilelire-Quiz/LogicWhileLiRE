export interface FrameLuminanceStats {
  mean: number;
  variance: number;
  edgeEnergy: number;
  motionDelta: number;
  roiUpperEdge: number;
  roiLowerEdge: number;
  roiUpperVariance: number;
  roiLowerVariance: number;
  roiVariance: number;
  roiDiffMean: number;
  isOccluded: boolean;
}

export interface NormalizedFaceBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const SAMPLE_W = 32;
const SAMPLE_H = 24;

/**
 * Analyzes a downsampled 32x24 RGBA frame for true lens occlusion, overall motion,
 * and upper- vs lower-face region contrast (to distinguish masks/face covers from leaving the frame).
 */
export function computeFrameLuminanceStats(
  pixels: Uint8ClampedArray | ArrayLike<number>,
  prevLuma: Float32Array | null,
  faceBox?: NormalizedFaceBox | null
): { stats: FrameLuminanceStats; nextLuma: Float32Array } {
  const totalPx = SAMPLE_W * SAMPLE_H;
  const currLuma = new Float32Array(totalPx);

  const bx0 = faceBox ? Math.max(0, Math.min(SAMPLE_W - 4, Math.floor(faceBox.x0 * SAMPLE_W))) : 8;
  const bx1 = faceBox ? Math.max(bx0 + 4, Math.min(SAMPLE_W - 1, Math.ceil(faceBox.x1 * SAMPLE_W))) : 23;
  const by0 = faceBox ? Math.max(0, Math.min(SAMPLE_H - 4, Math.floor(faceBox.y0 * SAMPLE_H))) : 3;
  const by1 = faceBox ? Math.max(by0 + 4, Math.min(SAMPLE_H - 1, Math.ceil(faceBox.y1 * SAMPLE_H))) : 19;
  const byMid = by0 + Math.max(2, Math.floor((by1 - by0) * 0.45));

  let sumLuma = 0;
  let sumSqLuma = 0;
  let diffSum = 0;
  let edgeSum = 0;
  let edgeCount = 0;

  let roiUpperSum = 0;
  let roiUpperSq = 0;
  let roiUpperCount = 0;
  let roiUpperEdgeSum = 0;
  let roiUpperEdgeCount = 0;

  let roiLowerSum = 0;
  let roiLowerSq = 0;
  let roiLowerCount = 0;
  let roiLowerEdgeSum = 0;
  let roiLowerEdgeCount = 0;

  let roiAllSum = 0;
  let roiAllSq = 0;
  let roiAllCount = 0;

  for (let i = 0, p = 0; i < pixels.length && p < totalPx; i += 4, p++) {
    const luma = 0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2];
    currLuma[p] = luma;
    sumLuma += luma;
    sumSqLuma += luma * luma;

    const x = p % SAMPLE_W;
    const y = Math.floor(p / SAMPLE_W);
    const hEdge = x > 0 ? Math.abs(luma - currLuma[p - 1]) : 0;
    const vEdge = y > 0 ? Math.abs(luma - currLuma[p - SAMPLE_W]) : 0;
    if (x > 0) {
      edgeSum += hEdge;
      edgeCount += 1;
    }
    if (y > 0) {
      edgeSum += vEdge;
      edgeCount += 1;
    }
    if (prevLuma) diffSum += Math.abs(luma - prevLuma[p]);

    if (x >= bx0 && x <= bx1 && y >= by0 && y <= by1) {
      roiAllSum += luma;
      roiAllSq += luma * luma;
      roiAllCount += 1;
      if (y <= byMid) {
        roiUpperSum += luma;
        roiUpperSq += luma * luma;
        roiUpperCount += 1;
        if (x > bx0) {
          roiUpperEdgeSum += hEdge;
          roiUpperEdgeCount += 1;
        }
        if (y > by0) {
          roiUpperEdgeSum += vEdge;
          roiUpperEdgeCount += 1;
        }
      } else {
        roiLowerSum += luma;
        roiLowerSq += luma * luma;
        roiLowerCount += 1;
        if (x > bx0) {
          roiLowerEdgeSum += hEdge;
          roiLowerEdgeCount += 1;
        }
        if (y > byMid + 1) {
          roiLowerEdgeSum += vEdge;
          roiLowerEdgeCount += 1;
        }
      }
    }
  }

  const mean = sumLuma / totalPx;
  const variance = Math.max(0, sumSqLuma / totalPx - mean * mean);
  const edgeEnergy = edgeCount > 0 ? edgeSum / edgeCount : 0;
  const motionDelta = prevLuma ? diffSum / totalPx : 0;

  const roiUpperMean = roiUpperCount > 0 ? roiUpperSum / roiUpperCount : mean;
  const roiUpperVariance = roiUpperCount > 0 ? Math.max(0, roiUpperSq / roiUpperCount - roiUpperMean * roiUpperMean) : variance;
  const roiUpperEdge = roiUpperEdgeCount > 0 ? roiUpperEdgeSum / roiUpperEdgeCount : edgeEnergy;

  const roiLowerMean = roiLowerCount > 0 ? roiLowerSum / roiLowerCount : mean;
  const roiLowerVariance = roiLowerCount > 0 ? Math.max(0, roiLowerSq / roiLowerCount - roiLowerMean * roiLowerMean) : variance;
  const roiLowerEdge = roiLowerEdgeCount > 0 ? roiLowerEdgeSum / roiLowerEdgeCount : edgeEnergy;

  const roiAllMean = roiAllCount > 0 ? roiAllSum / roiAllCount : mean;
  const roiVariance = roiAllCount > 0 ? Math.max(0, roiAllSq / roiAllCount - roiAllMean * roiAllMean) : variance;
  const roiDiffMean = Math.abs(roiUpperMean - roiLowerMean);

  // Tight lens occlusion check (dark cap or covered lens), avoiding false positives on dim rooms or dark clothing
  const isOccluded =
    (mean < 10 && variance < 5) ||
    (mean < 18 && variance < 1.5 && edgeEnergy < 0.9);

  return {
    stats: {
      mean,
      variance,
      edgeEnergy,
      motionDelta,
      roiUpperEdge,
      roiLowerEdge,
      roiUpperVariance,
      roiLowerVariance,
      roiVariance,
      roiDiffMean,
      isOccluded,
    },
    nextLuma: currLuma,
  };
}

/**
 * Classifies 0-face frames when the camera is clearly lit/unoccluded:
 * - If a verified head/eyes silhouette remains in upper face ROI (e.g. mask, cloth, hand over mouth/nose),
 *   returns 'face_cover' so admins/inspectors can perform manual review without falsely kicking the student out.
 * - Otherwise returns 'no_face'.
 */
export function classifyZeroFaceFrame(params: {
  hadRecentFace: boolean;
  stats: FrameLuminanceStats;
}): 'face_cover' | 'no_face' {
  const { hadRecentFace, stats } = params;
  if (!hadRecentFace || stats.isOccluded || stats.mean < 18) {
    return 'no_face';
  }
  const hasUpperHeadDetail = stats.roiUpperEdge >= 2.2 && stats.roiUpperVariance >= 60;
  const hasLowerFaceMaskContrast =
    stats.roiLowerEdge < stats.roiUpperEdge * 0.92 ||
    stats.roiDiffMean >= 12 ||
    stats.roiVariance >= 160;
  if (hasUpperHeadDetail && hasLowerFaceMaskContrast) {
    return 'face_cover';
  }
  return 'no_face';
}
