/**
 * Artwork dominant color extractor for dynamic Obsidian ambient gradients.
 * Samples cover art onto a 4x4 canvas with in-memory LRU caching and clamps luminance
 * so foreground text always preserves accessible contrast against Syncy's #06060e surface.
 */

const colorCache = new Map();
const MAX_CACHE = 80;

const DEFAULT_THEME = {
  rgb: '245, 158, 11',
  hex: '#f59e0b',
  tint: 'rgba(245, 158, 11, 0.24)',
  tintSoft: 'rgba(245, 158, 11, 0.10)',
  gradient: 'linear-gradient(180deg, rgba(245, 158, 11, 0.26) 0%, rgba(12, 12, 24, 0.85) 58%, var(--bg0) 100%)',
};

function remember(url, result) {
  if (colorCache.size >= MAX_CACHE) {
    const oldest = colorCache.keys().next().value;
    if (oldest) colorCache.delete(oldest);
  }
  colorCache.set(url, result);
  return result;
}

function clampColorForDarkBg(r, g, b) {
  // Ensure vibrant accent without washing out white text
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const sat = max === 0 ? 0 : (max - min) / max;

  // If image is nearly monochrome/very dark, warm slightly toward Syncy amber
  if (max < 45 || sat < 0.12) {
    return [
      Math.max(90, Math.min(220, Math.round(r * 0.6 + 115))),
      Math.max(60, Math.min(165, Math.round(g * 0.6 + 72))),
      Math.max(30, Math.min(120, Math.round(b * 0.6 + 24))),
    ];
  }

  // Normalize brightness into a rich mid-tone (max channel between 155 and 235)
  const scale = max > 235 ? 235 / max : max < 140 ? 155 / max : 1;
  return [
    Math.min(245, Math.round(r * scale)),
    Math.min(235, Math.round(g * scale)),
    Math.min(235, Math.round(b * scale)),
  ];
}

function toHex(n) {
  return Math.max(0, Math.min(255, n)).toString(16).padStart(2, '0');
}

export async function extractCoverColor(imageUrl) {
  if (!imageUrl || typeof document === 'undefined') return DEFAULT_THEME;
  if (colorCache.has(imageUrl)) return colorCache.get(imageUrl);

  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const timer = setTimeout(() => resolve(DEFAULT_THEME), 2200);

    img.onload = () => {
      clearTimeout(timer);
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 4;
        canvas.height = 4;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return resolve(DEFAULT_THEME);
        ctx.drawImage(img, 0, 0, 4, 4);
        const { data } = ctx.getImageData(0, 0, 4, 4);

        let rSum = 0;
        let gSum = 0;
        let bSum = 0;
        let weightSum = 0;

        for (let i = 0; i < data.length; i += 4) {
          const a = data[i + 3];
          if (a < 128) continue;
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          const max = Math.max(r, g, b);
          const min = Math.min(r, g, b);
          const satWeight = 1 + (max > 0 ? ((max - min) / max) * 2.5 : 0);
          rSum += r * satWeight;
          gSum += g * satWeight;
          bSum += b * satWeight;
          weightSum += satWeight;
        }

        if (!weightSum) return resolve(remember(imageUrl, DEFAULT_THEME));
        const [r, g, b] = clampColorForDarkBg(
          rSum / weightSum,
          gSum / weightSum,
          bSum / weightSum
        );
        const rgb = `${r}, ${g}, ${b}`;
        const result = {
          rgb,
          hex: `#${toHex(r)}${toHex(g)}${toHex(b)}`,
          tint: `rgba(${rgb}, 0.28)`,
          tintSoft: `rgba(${rgb}, 0.11)`,
          gradient: `linear-gradient(180deg, rgba(${rgb}, 0.32) 0%, rgba(12, 12, 24, 0.88) 60%, var(--bg0) 100%)`,
        };
        resolve(remember(imageUrl, result));
      } catch {
        resolve(remember(imageUrl, DEFAULT_THEME));
      }
    };

    img.onerror = () => {
      clearTimeout(timer);
      resolve(DEFAULT_THEME);
    };

    img.src = imageUrl;
  });
}

export { DEFAULT_THEME };

