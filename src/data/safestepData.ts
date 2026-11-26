import { BandStyle, BandStyleId } from '../types/safestep';

export const DEFAULT_SAFE_RADIUS_METERS = 6;
export const DEFAULT_GATE_RADIUS_METERS = 8;

export const BAND_STYLES: BandStyle[] = [
  {
    id: 'midnight',
    name: 'فارس الظلام',
    color: '#1C1C1E',
    accent: '#FF9500',
    ring: '#3A3A3C',
    imageUrl: '/src/assets/images/band_midnight_product_1795732155467.jpg',
  },
  {
    id: 'crimson',
    name: 'البطل العنكبوتي',
    color: '#C92A2A',
    accent: '#007AFF',
    ring: '#E03131',
    imageUrl: '/src/assets/images/band_crimson_product_1795732156596.jpg',
  },
  {
    id: 'slate',
    name: 'مستكشف الفضاء',
    color: '#48484A',
    accent: '#34C759',
    ring: '#636366',
    imageUrl: '/src/assets/images/band_slate_product_1795732158082.jpg',
  },
  {
    id: 'pearl',
    name: 'أميرة الجليد',
    color: '#E5E5EA',
    accent: '#007AFF',
    ring: '#C7C7CC',
    imageUrl: '/src/assets/images/band_pearl_product_1795732157681.jpg',
  },
];

export const BAND_STYLE_MAP: Record<BandStyleId, BandStyle> = BAND_STYLES.reduce(
  (acc, item) => {
    acc[item.id] = item;
    return acc;
  },
  {} as Record<BandStyleId, BandStyle>
);

export function createNumericBandId(): string {
  const num = Math.floor(100000 + Math.random() * 900000);
  return String(num);
}

export function createReturnPin(): string {
  return String(Math.floor(1000 + Math.random() * 9000));
}
