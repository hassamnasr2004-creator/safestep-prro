import QRCode from 'qrcode';
import { BAND_STYLE_MAP } from '../data/safestepData';
import { BandStyleId } from '../types/safestep';

export function buildParentTrackingUrl(bandId: string): string {
  const origin =
    typeof window !== 'undefined' && window.location.origin
      ? window.location.origin
      : 'https://safestep.app';
  const pathname = typeof window !== 'undefined' ? window.location.pathname : '/';
  return `${origin}${pathname}?p=${encodeURIComponent(bandId)}`;
}

export function buildWristbandUnitUrl(bandId: string): string {
  const origin =
    typeof window !== 'undefined' && window.location.origin
      ? window.location.origin
      : 'https://safestep.app';
  const pathname = typeof window !== 'undefined' ? window.location.pathname : '/';
  return `${origin}${pathname}?w=${encodeURIComponent(bandId)}`;
}

export function parseRouteMode(): { mode: 'parent' | 'wristband' | 'booth'; bandId?: string } {
  if (typeof window === 'undefined') return { mode: 'booth' };
  const params = new URLSearchParams(window.location.search);
  const parentBand = params.get('p');
  if (parentBand && parentBand.trim()) {
    return { mode: 'parent', bandId: parentBand.trim() };
  }
  const wristBand = params.get('w');
  if (wristBand && wristBand.trim()) {
    return { mode: 'wristband', bandId: wristBand.trim() };
  }
  return { mode: 'booth' };
}

export async function generateQrDataUrl(
  url: string,
  options?: { width?: number; darkColor?: string; lightColor?: string }
): Promise<string> {
  return QRCode.toDataURL(url, {
    errorCorrectionLevel: 'H',
    margin: 2,
    width: options?.width ?? 600,
    color: {
      dark: options?.darkColor ?? '#1D1D1F',
      light: options?.lightColor ?? '#FFFFFF',
    },
  });
}

export async function downloadStickerPng(config: {
  bandId: string;
  childName: string;
  styleId: BandStyleId;
  cardType: 'sticker' | 'card';
}): Promise<void> {
  const { bandId, childName, styleId, cardType } = config;
  const style = BAND_STYLE_MAP[styleId] || BAND_STYLE_MAP.midnight;
  const url = buildParentTrackingUrl(bandId);

  const width = cardType === 'sticker' ? 826 : 1004;
  const height = cardType === 'sticker' ? 826 : 650;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, width, height);

  ctx.strokeStyle = '#E5E5EA';
  ctx.lineWidth = 4;
  ctx.strokeRect(20, 20, width - 40, height - 40);

  const qrSize = cardType === 'sticker' ? 500 : 410;
  const qrDataUrl = await generateQrDataUrl(url, { width: qrSize });
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = reject;
    el.src = qrDataUrl;
  });

  if (cardType === 'sticker') {
    ctx.fillStyle = '#1D1D1F';
    ctx.font = '700 34px Alexandria, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('SafeStep', width / 2, 82);

    ctx.drawImage(img, (width - qrSize) / 2, 114, qrSize, qrSize);

    ctx.fillStyle = '#1D1D1F';
    ctx.font = '700 42px Alexandria, sans-serif';
    ctx.fillText(childName || style.name, width / 2, 686);

    ctx.fillStyle = '#6E6E73';
    ctx.font = '500 28px Alexandria, sans-serif';
    ctx.fillText(bandId, width / 2, 744);
  } else {
    ctx.drawImage(img, 64, (height - qrSize) / 2, qrSize, qrSize);

    const rightX = width - 68;
    ctx.textAlign = 'right';

    ctx.fillStyle = '#007AFF';
    ctx.font = '600 26px Alexandria, sans-serif';
    ctx.fillText('SafeStep', rightX, 170);

    ctx.fillStyle = '#1D1D1F';
    ctx.font = '700 48px Alexandria, sans-serif';
    ctx.fillText(childName || 'سوار أمان الطفل', rightX, 248);

    ctx.fillStyle = '#6E6E73';
    ctx.font = '500 28px Alexandria, sans-serif';
    ctx.fillText(style.name, rightX, 304);

    ctx.fillStyle = '#1D1D1F';
    ctx.font = '600 32px Alexandria, sans-serif';
    ctx.fillText(bandId, rightX, 384);

    ctx.fillStyle = '#6E6E73';
    ctx.font = '500 24px Alexandria, sans-serif';
    ctx.fillText('امسح الكود لبدء التتبع المباشر', rightX, 466);
  }

  const link = document.createElement('a');
  link.download = `SafeStep-${bandId}.png`;
  link.href = canvas.toDataURL('image/png');
  link.click();
}
