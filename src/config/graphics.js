/**
 * AAA Graphics Quality Presets (LOW / HIGH / ULTRA) with automatic hardware
 * capability detection so weaker devices run smoothly while desktop GPUs push
 * full post-processing, contact AO, puddles, and high-res shadows.
 */
export const GRAPHICS_PRESETS = {
  LOW: {
    id: 'LOW',
    label: 'LOW',
    targetFps: 60,
    maxPixelRatio: 1.0,
    minAdaptiveRatio: 0.72,
    shadowMapSize: 0,
    shadowsEnabled: false,
    useComposer: false,
    msaaSamples: 0,
    useSMAA: false,
    useBloom: false,
    useColorGrade: false,
    bloomStrengthScale: 0,
    motionBlurStrength: 0,
    fogDensityScale: 1.12,
    envMapSize: 128,
    foliageRatio: 0.35,
    trafficRatio: 0.5,
    drawDistance: 1250,
    lodDistanceScale: 0.65,
    anisotropyCap: 4,
  },
  MEDIUM: {
    id: 'MEDIUM',
    label: 'MEDIUM',
    targetFps: 60,
    maxPixelRatio: 1.5,
    minAdaptiveRatio: 0.75,
    shadowMapSize: 1024,
    shadowsEnabled: true,
    useComposer: true,
    msaaSamples: 4,
    useSMAA: false,
    useBloom: false,
    useColorGrade: true,
    bloomStrengthScale: 0,
    motionBlurStrength: 0.12,
    fogDensityScale: 1.04,
    envMapSize: 192,
    foliageRatio: 0.6,
    trafficRatio: 0.7,
    drawDistance: 1650,
    lodDistanceScale: 0.85,
    anisotropyCap: 4,
  },
  HIGH: {
    id: 'HIGH',
    label: 'HIGH',
    targetFps: 55,
    maxPixelRatio: 2.0,
    minAdaptiveRatio: 0.8,
    shadowMapSize: 1024,
    shadowsEnabled: true,
    useComposer: true,
    msaaSamples: 4,
    useSMAA: false,
    useBloom: true,
    useColorGrade: true,
    bloomStrengthScale: 0.82,
    motionBlurStrength: 0.2,
    fogDensityScale: 1.0,
    envMapSize: 256,
    foliageRatio: 0.72,
    trafficRatio: 0.78,
    drawDistance: 1850,
    lodDistanceScale: 1.0,
    anisotropyCap: 8,
  },
  ULTRA: {
    id: 'ULTRA',
    label: 'ULTRA',
    targetFps: 45,
    maxPixelRatio: 2.0,
    minAdaptiveRatio: 0.82,
    shadowMapSize: 2048,
    shadowsEnabled: true,
    useComposer: true,
    msaaSamples: 4,
    useSMAA: false,
    useBloom: true,
    useColorGrade: true,
    bloomStrengthScale: 1.0,
    motionBlurStrength: 0.3,
    fogDensityScale: 0.92,
    envMapSize: 512,
    foliageRatio: 1.0,
    trafficRatio: 1.0,
    drawDistance: 2600,
    lodDistanceScale: 1.2,
    anisotropyCap: 16,
  },
  EXTREME: {
    id: 'EXTREME',
    label: 'EXTREME',
    targetFps: 30,
    maxPixelRatio: 2.0,
    minAdaptiveRatio: 0.85,
    shadowMapSize: 4096,
    shadowsEnabled: true,
    useComposer: true,
    msaaSamples: 4,
    useSMAA: false,
    useBloom: true,
    useColorGrade: true,
    bloomStrengthScale: 1.1,
    motionBlurStrength: 0.35,
    fogDensityScale: 0.86,
    envMapSize: 512,
    foliageRatio: 1.0,
    trafficRatio: 1.0,
    drawDistance: 3200,
    lodDistanceScale: 1.4,
    anisotropyCap: 16,
  },
};

/**
 * Pixel ratio the renderer draws at. Desktop presets (everything above LOW)
 * follow the screen's own pixel ratio up to their cap, so a Retina MacBook
 * (devicePixelRatio 2) or a Windows laptop at 125-150 % scaling renders at the
 * screen's resolution instead of being stretched up from ~1x, which looked
 * blurry. `adaptiveScale` is the quality governor's load-shedding factor; the
 * result never drops below the preset's `minAdaptiveRatio`.
 */
export function pixelRatioFor(preset, devicePixelRatio = 1, adaptiveScale = 1) {
  const dpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  const target = Math.min(dpr, preset.maxPixelRatio) * (Number.isFinite(adaptiveScale) && adaptiveScale > 0 ? adaptiveScale : 1);
  return Math.max(preset.minAdaptiveRatio || 0.85, Math.min(preset.maxPixelRatio, target));
}

export function detectRecommendedQuality(renderer = null) {
  const saved = localStorage.getItem('nitrox_quality');
  if (saved && GRAPHICS_PRESETS[saved]) return saved;

  // iPads on iPadOS 13+ request desktop sites and send a Macintosh user
  // agent, slipping past the mobile UA check — and with deviceMemory
  // unavailable in Safari they could be handed a desktop-class preset and
  // overheat. A multi-touch Macintosh UA is an iPad (real Macs report
  // maxTouchPoints === 0), so treat it as mobile: phones and tablets
  // always start on the thermally safe LOW preset.
  const ua = navigator.userAgent;
  const isIPadDesktopUA = /Macintosh/i.test(ua) && (navigator.maxTouchPoints || 0) > 1;
  const isMobile = /Mobi|Android|iPhone|iPad/i.test(ua) || isIPadDesktopUA;
  if (isMobile) return 'LOW';

  const cores = navigator.hardwareConcurrency || 4;
  const mem = navigator.deviceMemory || 8;
  let maxTex = 4096;
  if (renderer?.capabilities) {
    maxTex = renderer.capabilities.maxTextureSize || 4096;
  }

  if (cores >= 8 && mem >= 8 && maxTex >= 8192) {
    return 'ULTRA';
  }
  if (cores >= 4 && mem >= 4) {
    return 'HIGH';
  }
  return 'LOW';
}
