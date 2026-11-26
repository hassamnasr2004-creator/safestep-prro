import React, { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import {
  CheckCircle2,
  Crosshair,
  DoorOpen,
  LocateFixed,
  Minus,
  Navigation,
  Plus,
} from 'lucide-react';
import { BAND_STYLE_MAP } from '../data/safestepData';
import { BandStyleId, ExitGatePoint, GpsPoint } from '../types/safestep';
import { computeBearingDegrees, formatDistanceArabic } from '../utils/geo';

interface LiveGpsMapProps {
  parentPos: GpsPoint | null;
  childPos: GpsPoint | null;
  childName?: string;
  childStyleId?: BandStyleId;
  safeRadiusMeters: number;
  distanceMeters: number | null;
  isAlertActive: boolean;
  guidanceActive?: boolean;
  exitGates: ExitGatePoint[];
  canAddGate?: boolean;
  onAddExitGate?: (lat: number, lng: number) => void;
  onCalibrateNow?: () => void;
  onArrivedAtChild?: () => void;
}

const DEFAULT_FALLBACK_CENTER: [number, number] = [30.0292, 31.4085];

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export const LiveGpsMap: React.FC<LiveGpsMapProps> = ({
  parentPos,
  childPos,
  childName,
  childStyleId = 'midnight',
  safeRadiusMeters,
  distanceMeters,
  isAlertActive,
  guidanceActive = false,
  exitGates,
  canAddGate = false,
  onAddExitGate,
  onCalibrateNow,
  onArrivedAtChild,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const parentMarkerRef = useRef<L.Marker | null>(null);
  const childMarkerRef = useRef<L.Marker | null>(null);
  const lineRef = useRef<L.Polyline | null>(null);
  const arrowMarkerRef = useRef<L.Marker | null>(null);
  const distanceMarkerRef = useRef<L.Marker | null>(null);
  const safeCircleRef = useRef<L.Circle | null>(null);
  const gateLayerRef = useRef<L.LayerGroup | null>(null);
  const hasCenteredRef = useRef(false);

  const [placingGate, setPlacingGate] = useState(false);
  const placingGateRef = useRef(false);
  const onAddExitGateRef = useRef(onAddExitGate);

  useEffect(() => {
    placingGateRef.current = placingGate;
  }, [placingGate]);

  useEffect(() => {
    onAddExitGateRef.current = onAddExitGate;
  }, [onAddExitGate]);

  // Initialize Leaflet map once
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = L.map(containerRef.current, {
      center: DEFAULT_FALLBACK_CENTER,
      zoom: 17,
      zoomControl: false,
      attributionControl: true,
    });

    const primaryTiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxNativeZoom: 19,
      maxZoom: 22,
      attribution: '&copy; OSM',
    }).addTo(map);

    let fallbackLoaded = false;
    primaryTiles.on('tileerror', () => {
      if (fallbackLoaded || !mapRef.current) return;
      fallbackLoaded = true;
      L.tileLayer(
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
        {
          maxNativeZoom: 19,
          maxZoom: 22,
          attribution: '&copy; Esri',
        }
      ).addTo(map);
    });

    gateLayerRef.current = L.layerGroup().addTo(map);

    map.on('click', (e: L.LeafletMouseEvent) => {
      if (placingGateRef.current && onAddExitGateRef.current) {
        onAddExitGateRef.current(e.latlng.lat, e.latlng.lng);
        setPlacingGate(false);
      }
    });

    mapRef.current = map;

    return () => {
      map.remove();
      mapRef.current = null;
      parentMarkerRef.current = null;
      childMarkerRef.current = null;
      lineRef.current = null;
      arrowMarkerRef.current = null;
      distanceMarkerRef.current = null;
      safeCircleRef.current = null;
      gateLayerRef.current = null;
      hasCenteredRef.current = false;
    };
  }, []);

  // Auto-zoom cleanly onto both pins when entering guidance mode ("الرجوع للطفل")
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !guidanceActive) return;
    if (parentPos && childPos) {
      const bounds = L.latLngBounds(
        [parentPos.lat, parentPos.lng],
        [childPos.lat, childPos.lng]
      );
      map.fitBounds(bounds.pad(0.45), { maxZoom: 20, animate: true });
    } else if (childPos) {
      map.setView([childPos.lat, childPos.lng], 19, { animate: true });
    }
  }, [guidanceActive, parentPos, childPos]);

  // Update Parent Pin & Safe Zone Circle
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (!parentPos) {
      if (parentMarkerRef.current) {
        parentMarkerRef.current.remove();
        parentMarkerRef.current = null;
      }
      if (safeCircleRef.current) {
        safeCircleRef.current.remove();
        safeCircleRef.current = null;
      }
      return;
    }

    const latLng: [number, number] = [parentPos.lat, parentPos.lng];

    const parentHtml = `
      <div style="position:relative;display:flex;flex-direction:column;align-items:center;pointer-events:none;">
        <div style="position:relative;width:22px;height:22px;display:flex;align-items:center;justify-content:center;">
          <span class="ios-parent-pulse" style="position:absolute;inset:0;border-radius:9999px;background:rgba(0,122,255,0.35);"></span>
          <span style="position:relative;width:16px;height:16px;border-radius:9999px;background:#007AFF;border:3px solid #FFFFFF;box-shadow:0 3px 10px rgba(0,122,255,0.45);"></span>
        </div>
        <span style="margin-top:4px;padding:2px 8px;border-radius:9999px;background:rgba(255,255,255,0.92);color:#1D1D1F;font-size:11px;font-weight:600;white-space:nowrap;box-shadow:0 2px 10px rgba(0,0,0,0.08);">موقعي</span>
      </div>
    `;

    const icon = L.divIcon({
      html: parentHtml,
      className: '',
      iconSize: [72, 48],
      iconAnchor: [36, 11],
    });

    if (!parentMarkerRef.current) {
      parentMarkerRef.current = L.marker(latLng, { icon, zIndexOffset: 200 }).addTo(map);
    } else {
      parentMarkerRef.current.setLatLng(latLng);
      parentMarkerRef.current.setIcon(icon);
    }

    const circleColor = isAlertActive ? '#FF3B30' : '#007AFF';
    if (!safeCircleRef.current) {
      safeCircleRef.current = L.circle(latLng, {
        radius: safeRadiusMeters,
        color: circleColor,
        weight: 1.5,
        opacity: 0.45,
        fillColor: circleColor,
        fillOpacity: 0.08,
      }).addTo(map);
    } else {
      safeCircleRef.current.setLatLng(latLng);
      safeCircleRef.current.setRadius(safeRadiusMeters);
      safeCircleRef.current.setStyle({
        color: circleColor,
        fillColor: circleColor,
      });
    }

    if (!hasCenteredRef.current) {
      hasCenteredRef.current = true;
      map.setView(latLng, 19, { animate: true });
    }
  }, [parentPos, safeRadiusMeters, isAlertActive]);

  // Update Child Pin
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (!childPos || !childName) {
      if (childMarkerRef.current) {
        childMarkerRef.current.remove();
        childMarkerRef.current = null;
      }
      return;
    }

    const latLng: [number, number] = [childPos.lat, childPos.lng];
    const style = BAND_STYLE_MAP[childStyleId] || BAND_STYLE_MAP.midnight;
    const badgeColor = isAlertActive ? '#FF3B30' : style.color;
    const initial = escapeHtml(childName.trim().charAt(0) || 'ط');
    const safeName = escapeHtml(childName);

    const childHtml = `
      <div style="position:relative;display:flex;flex-direction:column;align-items:center;pointer-events:none;">
        <div style="width:36px;height:36px;border-radius:9999px;background:${badgeColor};border:3px solid #FFFFFF;color:${badgeColor === '#E5E5EA' ? '#1D1D1F' : '#FFFFFF'};display:flex;align-items:center;justify-content:center;font-size:14px;font-weight:700;box-shadow:0 6px 18px rgba(0,0,0,0.18);">
          ${initial}
        </div>
        <span style="margin-top:4px;padding:2px 9px;border-radius:9999px;background:rgba(255,255,255,0.95);color:${isAlertActive ? '#FF3B30' : '#1D1D1F'};font-size:11px;font-weight:700;white-space:nowrap;box-shadow:0 3px 12px rgba(0,0,0,0.1);">${safeName}</span>
      </div>
    `;

    const icon = L.divIcon({
      html: childHtml,
      className: '',
      iconSize: [96, 62],
      iconAnchor: [48, 18],
    });

    if (!childMarkerRef.current) {
      childMarkerRef.current = L.marker(latLng, { icon, zIndexOffset: 300 }).addTo(map);
    } else {
      childMarkerRef.current.setLatLng(latLng);
      childMarkerRef.current.setIcon(icon);
    }

    if (!hasCenteredRef.current) {
      hasCenteredRef.current = true;
      map.setView(latLng, 19, { animate: true });
    }
  }, [childPos, childName, childStyleId, isAlertActive]);

  // Update Connection Line, Directional Guidance Arrow, & Distance Pill
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (!parentPos || !childPos || distanceMeters === null) {
      if (lineRef.current) {
        lineRef.current.remove();
        lineRef.current = null;
      }
      if (distanceMarkerRef.current) {
        distanceMarkerRef.current.remove();
        distanceMarkerRef.current = null;
      }
      if (arrowMarkerRef.current) {
        arrowMarkerRef.current.remove();
        arrowMarkerRef.current = null;
      }
      return;
    }

    const pts: [number, number][] = [
      [parentPos.lat, parentPos.lng],
      [childPos.lat, childPos.lng],
    ];
    const strokeColor = guidanceActive
      ? '#007AFF'
      : isAlertActive
      ? '#FF3B30'
      : '#007AFF';

    if (lineRef.current) {
      lineRef.current.remove();
    }
    lineRef.current = L.polyline(pts, {
      color: strokeColor,
      weight: guidanceActive ? 4.5 : 3,
      opacity: guidanceActive ? 0.92 : 0.78,
      dashArray: guidanceActive ? '10 8' : undefined,
      className: guidanceActive ? 'guidance-path-animated' : '',
      lineCap: 'round',
    }).addTo(map);

    const midLat = (parentPos.lat + childPos.lat) / 2;
    const midLng = (parentPos.lng + childPos.lng) / 2;
    const distLabel = formatDistanceArabic(distanceMeters);

    const pillHtml = `
      <div style="display:inline-flex;align-items:center;justify-content:center;padding:3px 10px;border-radius:9999px;background:${isAlertActive && !guidanceActive ? '#FF3B30' : 'rgba(255,255,255,0.95)'};color:${isAlertActive && !guidanceActive ? '#FFFFFF' : '#1D1D1F'};font-size:11px;font-weight:700;white-space:nowrap;box-shadow:0 4px 14px rgba(0,0,0,0.12);border:1px solid ${isAlertActive && !guidanceActive ? 'rgba(255,255,255,0.4)' : 'rgba(0,0,0,0.06)'};font-variant-numeric:tabular-nums;">
        ${distLabel}
      </div>
    `;

    const distIcon = L.divIcon({
      html: pillHtml,
      className: '',
      iconSize: [70, 26],
      iconAnchor: [35, 13],
    });

    if (!distanceMarkerRef.current) {
      distanceMarkerRef.current = L.marker([midLat, midLng], {
        icon: distIcon,
        interactive: false,
        zIndexOffset: 250,
      }).addTo(map);
    } else {
      distanceMarkerRef.current.setLatLng([midLat, midLng]);
      distanceMarkerRef.current.setIcon(distIcon);
    }

    // Directional Arrow pointing from Parent toward Child when guidanceActive
    if (guidanceActive && distanceMeters >= 1) {
      const bearing = computeBearingDegrees(parentPos, childPos);
      // Place arrow 72% of the way toward the child so it clearly points into the target
      const arrowLat = parentPos.lat + (childPos.lat - parentPos.lat) * 0.72;
      const arrowLng = parentPos.lng + (childPos.lng - parentPos.lng) * 0.72;

      const arrowHtml = `
        <div style="width:28px;height:28px;border-radius:9999px;background:#007AFF;border:2.5px solid #FFFFFF;display:flex;align-items:center;justify-content:center;box-shadow:0 4px 14px rgba(0,122,255,0.42);transform:rotate(${bearing}deg);">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 19V5" />
            <path d="M5 12l7-7 7 7" />
          </svg>
        </div>
      `;

      const arrowIcon = L.divIcon({
        html: arrowHtml,
        className: '',
        iconSize: [28, 28],
        iconAnchor: [14, 14],
      });

      if (!arrowMarkerRef.current) {
        arrowMarkerRef.current = L.marker([arrowLat, arrowLng], {
          icon: arrowIcon,
          interactive: false,
          zIndexOffset: 280,
        }).addTo(map);
      } else {
        arrowMarkerRef.current.setLatLng([arrowLat, arrowLng]);
        arrowMarkerRef.current.setIcon(arrowIcon);
      }
    } else if (arrowMarkerRef.current) {
      arrowMarkerRef.current.remove();
      arrowMarkerRef.current = null;
    }
  }, [parentPos, childPos, distanceMeters, isAlertActive, guidanceActive]);

  // Update Clean Minimal Exit Gate Pins
  useEffect(() => {
    const group = gateLayerRef.current;
    if (!group) return;
    group.clearLayers();

    exitGates.forEach((gate) => {
      const gateHtml = `
        <div style="display:flex;align-items:center;gap:4px;padding:3px 8px;border-radius:9999px;background:rgba(255,255,255,0.88);border:1px solid rgba(255,149,0,0.35);color:#1D1D1F;font-size:10px;font-weight:600;white-space:nowrap;box-shadow:0 2px 8px rgba(0,0,0,0.07);">
          <span style="width:6px;height:6px;border-radius:9999px;background:#FF9500;display:inline-block;"></span>
          <span>${escapeHtml(gate.name)}</span>
        </div>
      `;
      const icon = L.divIcon({
        html: gateHtml,
        className: '',
        iconSize: [76, 24],
        iconAnchor: [38, 12],
      });
      L.marker([gate.lat, gate.lng], { icon, interactive: false, zIndexOffset: 100 }).addTo(group);
    });
  }, [exitGates]);

  const handleRecenter = () => {
    const map = mapRef.current;
    if (!map) return;
    if (parentPos && childPos) {
      const bounds = L.latLngBounds(
        [parentPos.lat, parentPos.lng],
        [childPos.lat, childPos.lng]
      );
      map.fitBounds(bounds.pad(0.45), { maxZoom: 20, animate: true });
    } else if (parentPos) {
      map.setView([parentPos.lat, parentPos.lng], 19, { animate: true });
    } else if (childPos) {
      map.setView([childPos.lat, childPos.lng], 19, { animate: true });
    }
  };

  const handleCalibrateAndCenter = () => {
    onCalibrateNow?.();
    handleRecenter();
  };

  const bearingDeg =
    parentPos && childPos ? computeBearingDegrees(parentPos, childPos) : 0;

  return (
    <div className="relative w-full h-full">
      <div
        ref={containerRef}
        className={`relative z-0 isolate w-full h-full ${placingGate ? 'cursor-crosshair' : ''}`}
      />

      {/* Top Floating Live Guidance Card when "الرجوع للطفل" is active */}
      {guidanceActive && childName && (
        <div className="no-print fixed top-16 left-1/2 -translate-x-1/2 z-[1180] w-[calc(100vw-2rem)] max-w-md ios-glass rounded-[28px] p-3.5 sm:p-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-full bg-[#007AFF] text-white flex items-center justify-center shrink-0 shadow-[0_6px_16px_rgba(0,122,255,0.3)]">
              <Navigation
                className="w-4 h-4 fill-current transition-transform duration-300"
                style={{ transform: `rotate(${bearingDeg}deg)` }}
                strokeWidth={2}
              />
            </div>
            <div className="min-w-0">
              <p className="text-xs sm:text-sm font-bold text-[#1D1D1F] truncate">
                اتجه نحو طفلك — المسافة المتبقية{' '}
                <span className="text-[#007AFF] tabular-nums">
                  {distanceMeters !== null ? formatDistanceArabic(distanceMeters) : '—'}
                </span>
              </p>
              <p className="text-[11px] text-[#6E6E73] truncate">{childName}</p>
            </div>
          </div>

          {onArrivedAtChild && (
            <button
              type="button"
              onClick={onArrivedAtChild}
              className="px-3.5 py-2.5 rounded-full bg-[#34C759] hover:bg-[#2EB350] text-white text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 shadow-[0_6px_16px_rgba(52,199,89,0.32)] transition-transform active:scale-95"
            >
              <CheckCircle2 className="w-4 h-4" strokeWidth={2.2} />
              <span>تم الوصول للطفل</span>
            </button>
          )}
        </div>
      )}

      {/* Minimal Floating iOS Map Controls (left side in RTL) */}
      <div className="no-print fixed left-4 top-20 z-[1100] flex flex-col gap-2">
        <button
          type="button"
          onClick={handleRecenter}
          title="توسيط الموقع"
          aria-label="توسيط الموقع"
          className="ios-glass w-11 h-11 rounded-full flex items-center justify-center text-[#007AFF] hover:bg-white transition-transform active:scale-95"
        >
          <LocateFixed className="w-5 h-5" strokeWidth={1.85} />
        </button>

        {onCalibrateNow && (
          <button
            type="button"
            onClick={handleCalibrateAndCenter}
            title="تحديث ومطابقة الموقع الحالي"
            aria-label="تحديث ومطابقة الموقع الحالي"
            className="ios-glass w-11 h-11 rounded-full flex items-center justify-center text-[#34C759] hover:bg-white transition-transform active:scale-95"
          >
            <Crosshair className="w-5 h-5" strokeWidth={1.85} />
          </button>
        )}

        <div className="ios-glass rounded-full flex flex-col overflow-hidden">
          <button
            type="button"
            onClick={() => mapRef.current?.zoomIn()}
            title="تكبير"
            aria-label="تكبير"
            className="w-11 h-10 flex items-center justify-center text-[#1D1D1F] hover:bg-white/70 transition-colors"
          >
            <Plus className="w-4 h-4" strokeWidth={2} />
          </button>
          <div className="h-px bg-[#E5E5EA] mx-2" />
          <button
            type="button"
            onClick={() => mapRef.current?.zoomOut()}
            title="تصغير"
            aria-label="تصغير"
            className="w-11 h-10 flex items-center justify-center text-[#1D1D1F] hover:bg-white/70 transition-colors"
          >
            <Minus className="w-4 h-4" strokeWidth={2} />
          </button>
        </div>

        {canAddGate && onAddExitGate && (
          <button
            type="button"
            onClick={() => setPlacingGate((prev) => !prev)}
            title="تحديد بوابة خروج على الخريطة"
            aria-label="تحديد بوابة خروج"
            className={`w-11 h-11 rounded-full flex items-center justify-center transition-all active:scale-95 ${
              placingGate
                ? 'bg-[#FF9500] text-white shadow-[0_6px_18px_rgba(255,149,0,0.35)]'
                : 'ios-glass text-[#1D1D1F] hover:bg-white'
            }`}
          >
            <DoorOpen className="w-5 h-5" strokeWidth={1.85} />
          </button>
        )}
      </div>

      {placingGate && (
        <div className="no-print fixed top-16 left-1/2 -translate-x-1/2 z-[1100] ios-glass rounded-full px-4 py-1.5 text-xs font-semibold text-[#FF9500]">
          اضغط على موقع البوابة في الخريطة
        </div>
      )}
    </div>
  );
};
