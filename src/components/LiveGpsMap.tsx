import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  CheckCircle2,
  Compass,
  Crosshair,
  DoorOpen,
  Eye,
  EyeOff,
  Footprints,
  Loader2,
  LocateFixed,
  Map as MapIcon,
  Minus,
  Navigation,
  Play,
  Plus,
  RotateCcw,
  Satellite,
  ShieldCheck,
  X,
} from 'lucide-react';
import { BandStyleId, ExitGatePoint, GpsPoint } from '../types/safestep';
import { BAND_STYLE_MAP } from '../data/safestepData';
import {
  bearingToArabicDirection,
  computeBearingDegrees,
  formatDistanceArabic,
  haversineMeters,
} from '../utils/geo';

export interface ChildMapMarker {
  bandId: string;
  childName: string;
  styleId: BandStyleId;
  pos: GpsPoint;
  distanceMeters: number | null;
  isAlertActive: boolean;
  isSelected: boolean;
}

interface LiveGpsMapProps {
  parentPos: GpsPoint | null;
  childPos: GpsPoint | null;
  childName?: string;
  childStyleId?: BandStyleId;
  childrenMarkers?: ChildMapMarker[];
  onSelectChild?: (bandId: string) => void;
  safeRadiusMeters: number;
  distanceMeters: number | null;
  isAlertActive: boolean;
  guidanceActive?: boolean;
  exitGates: ExitGatePoint[];
  canAddGate?: boolean;
  onAddExitGate?: (lat: number, lng: number) => void;
  onCalibrateNow?: () => void;
  onRefreshGps?: () => Promise<GpsPoint | null> | void;
  onMoveChildToLocation?: (bandId: string, lat: number, lng: number) => void;
  onMoveChildDirection?: (northMeters: number, eastMeters: number) => void;
  onReturnChildToParent?: () => void;
  onMoveParentDirection?: (northMeters: number, eastMeters: number) => void;
  onStepTowardChild?: () => void;
  onResetParentMovement?: () => void;
  isParentManualMoving?: boolean;
  onArrivedAtChild?: () => void;
  stepCount?: number;
  walkingSensorEnabled?: boolean;
  onStartLiveTracking?: () => void;
  onToggleWalkingSensor?: () => void;
  showStartTrackingCta?: boolean;
  hideBottomStatusOnMobile?: boolean;
  hasActiveChild?: boolean;
  bottomBarOffsetClass?: string;
}

type MapStyleMode = 'day' | 'satellite';

const DEFAULT_FALLBACK_CENTER: [number, number] = [30.0292, 31.4085];

const DAY_TILES_URL = 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png';
const DAY_NOLABELS_TILES_URL =
  'https://{s}.basemaps.cartocdn.com/rastertiles/voyager_nolabels/{z}/{x}/{y}{r}.png';
const SAT_TILES_URL =
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
const SAT_ROADS_OVERLAY_URL =
  'https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}';
const SAT_LABELS_OVERLAY_URL =
  'https://{s}.basemaps.cartocdn.com/rastertiles/voyager_only_labels/{z}/{x}/{y}{r}.png';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export const LiveGpsMap: React.FC<LiveGpsMapProps> = ({
  parentPos,
  childPos,
  childName,
  childStyleId = 'midnight',
  childrenMarkers,
  onSelectChild,
  safeRadiusMeters,
  distanceMeters,
  isAlertActive,
  guidanceActive = false,
  exitGates,
  canAddGate = false,
  onAddExitGate,
  onCalibrateNow,
  onRefreshGps,
  onMoveChildToLocation,
  onMoveChildDirection,
  onReturnChildToParent,
  onMoveParentDirection,
  onStepTowardChild,
  onResetParentMovement,
  isParentManualMoving = false,
  onArrivedAtChild,
  stepCount = 0,
  walkingSensorEnabled = false,
  onStartLiveTracking,
  onToggleWalkingSensor,
  showStartTrackingCta = false,
  hideBottomStatusOnMobile = false,
  hasActiveChild = true,
  bottomBarOffsetClass,
}) => {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileGroupRef = useRef<L.LayerGroup | null>(null);
  const circlesGroupRef = useRef<L.LayerGroup | null>(null);
  const linesGroupRef = useRef<L.LayerGroup | null>(null);
  const gatesGroupRef = useRef<L.LayerGroup | null>(null);
  const parentMarkerRef = useRef<L.Marker | null>(null);
  const childMarkersRef = useRef<Map<string, L.Marker>>(new Map());
  const userInteractedRef = useRef(false);
  const hasInitialCenteredRef = useRef(false);
  const lastCenteredPosRef = useRef<{ lat: number; lng: number } | null>(null);

  const [mapStyle, setMapStyle] = useState<MapStyleMode>('day');
  const [hideLandmarks, setHideLandmarks] = useState(false);
  const [placingGate, setPlacingGate] = useState(false);
  const [navPadOpen, setNavPadOpen] = useState(false);
  const [navTarget, setNavTarget] = useState<'child' | 'parent'>('child');
  const [autoWalking, setAutoWalking] = useState(false);
  const [isLocatingGps, setIsLocatingGps] = useState(false);

  // Build unified list of all active children at their exact live coordinates
  const renderedChildren = useMemo(() => {
    const rawList: ChildMapMarker[] =
      childrenMarkers && childrenMarkers.length > 0
        ? childrenMarkers
        : childPos
        ? [
            {
              bandId: 'primary-child',
              childName: childName || 'طفلي',
              styleId: childStyleId,
              pos: childPos,
              distanceMeters,
              isAlertActive,
              isSelected: true,
            },
          ]
        : [];

    return rawList.map((item) => {
      const exactPos = { lat: item.pos.lat, lng: item.pos.lng };
      const closeSiblings = rawList.filter((other) => haversineMeters(item.pos, other.pos) < 1.5);
      if (closeSiblings.length <= 1 || item.isSelected) {
        return { ...item, displayPos: exactPos, pixelOffset: { x: 0, y: 0 } };
      }

      const nonSelected = closeSiblings.filter((s) => !s.isSelected);
      const posInRing = nonSelected.findIndex((s) => s.bandId === item.bandId);
      const count = Math.max(1, nonSelected.length);
      const angle = (2 * Math.PI * posInRing) / count - Math.PI / 2;
      const pxRadius = count <= 2 ? 26 : 32;
      return {
        ...item,
        displayPos: exactPos,
        pixelOffset: {
          x: Math.round(Math.cos(angle) * pxRadius),
          y: Math.round(Math.sin(angle) * pxRadius * 0.72),
        },
      };
    });
  }, [childrenMarkers, childPos, childName, childStyleId, distanceMeters, isAlertActive]);

  // Keep latest callbacks in refs for Leaflet DOM event listeners
  const latestClickHandlersRef = useRef({
    placingGate,
    onAddExitGate,
    navPadOpen,
    navTarget,
    onMoveChildToLocation,
    renderedChildren,
  });
  latestClickHandlersRef.current = {
    placingGate,
    onAddExitGate,
    navPadOpen,
    navTarget,
    onMoveChildToLocation,
    renderedChildren,
  };

  // Initialize Leaflet Map ONCE (100% Free, Zero-API-Key, Zero Watermarks!)
  useEffect(() => {
    const container = mapContainerRef.current;
    if (!container || mapRef.current) return;

    const map = L.map(container, {
      center: parentPos ? [parentPos.lat, parentPos.lng] : DEFAULT_FALLBACK_CENTER,
      zoom: 19,
      minZoom: 3,
      maxZoom: 22,
      zoomControl: false,
      attributionControl: false,
      preferCanvas: false,
    });

    tileGroupRef.current = L.layerGroup().addTo(map);
    circlesGroupRef.current = L.layerGroup().addTo(map);
    linesGroupRef.current = L.layerGroup().addTo(map);
    gatesGroupRef.current = L.layerGroup().addTo(map);

    map.on('dragstart', () => {
      userInteractedRef.current = true;
    });

    map.on('click', (ev: L.LeafletMouseEvent) => {
      const {
        placingGate: isGateMode,
        onAddExitGate: addGate,
        navPadOpen: isNavOpen,
        navTarget: targetMode,
        onMoveChildToLocation: moveChild,
        renderedChildren: kids,
      } = latestClickHandlersRef.current;

      if (isGateMode && addGate) {
        addGate(ev.latlng.lat, ev.latlng.lng);
        setPlacingGate(false);
        return;
      }

      if (isNavOpen && targetMode === 'child' && moveChild) {
        const selected = kids.find((c) => c.isSelected) || kids[0];
        if (selected) {
          moveChild(selected.bandId, ev.latlng.lat, ev.latlng.lng);
        }
      }
    });

    mapRef.current = map;

    const resizeObserver = new ResizeObserver(() => {
      map.invalidateSize({ animate: false });
    });
    resizeObserver.observe(container);

    return () => {
      resizeObserver.disconnect();
      childMarkersRef.current.clear();
      parentMarkerRef.current = null;
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Switch cleanly between Carto Voyager Day Map and Esri World Imagery Satellite (+ street labels)
  useEffect(() => {
    const group = tileGroupRef.current;
    if (!group) return;
    group.clearLayers();

    if (mapStyle === 'satellite') {
      L.tileLayer(SAT_TILES_URL, {
        maxNativeZoom: 19,
        maxZoom: 22,
        crossOrigin: true,
      }).addTo(group);

      if (!hideLandmarks) {
        L.tileLayer(SAT_ROADS_OVERLAY_URL, {
          maxNativeZoom: 19,
          maxZoom: 22,
          opacity: 0.72,
          crossOrigin: true,
        }).addTo(group);

        L.tileLayer(SAT_LABELS_OVERLAY_URL, {
          subdomains: 'abcd',
          maxNativeZoom: 19,
          maxZoom: 22,
          opacity: 0.92,
          crossOrigin: true,
        }).addTo(group);
      }
    } else {
      L.tileLayer(hideLandmarks ? DAY_NOLABELS_TILES_URL : DAY_TILES_URL, {
        subdomains: 'abcd',
        maxNativeZoom: 19,
        maxZoom: 22,
        crossOrigin: true,
      }).addTo(group);
    }
  }, [mapStyle, hideLandmarks]);

  // Smooth Camera Auto-Center & Live Step Follow (NEVER frozen!)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (guidanceActive && parentPos && childPos) {
      const bounds = L.latLngBounds(
        [parentPos.lat, parentPos.lng],
        [childPos.lat, childPos.lng]
      );
      map.fitBounds(bounds, { padding: [90, 120], maxZoom: 20, animate: true });
      return;
    }

    const focus = parentPos || renderedChildren[0]?.pos || null;
    if (!focus || !Number.isFinite(focus.lat) || !Number.isFinite(focus.lng)) return;

    const prev = lastCenteredPosRef.current;
    const movedMeters = prev ? haversineMeters(prev, focus) : Infinity;

    if (!hasInitialCenteredRef.current) {
      hasInitialCenteredRef.current = true;
      lastCenteredPosRef.current = { lat: focus.lat, lng: focus.lng };
      map.setView([focus.lat, focus.lng], 19, { animate: false });
      return;
    }

    // Smoothly follow moving live pin on every real step or outdoor GPS progression
    if (!userInteractedRef.current && movedMeters >= 0.5) {
      lastCenteredPosRef.current = { lat: focus.lat, lng: focus.lng };
      map.panTo([focus.lat, focus.lng], { animate: true, duration: 0.35 });
    }
  }, [parentPos, childPos, renderedChildren, guidanceActive]);

  // Render Safe Zone Circles & Subtle GPS Accuracy Halo
  useEffect(() => {
    const group = circlesGroupRef.current;
    if (!group) return;
    group.clearLayers();
    if (!parentPos) return;

    const center: [number, number] = [parentPos.lat, parentPos.lng];

    // Subtle GPS accuracy aura when live outdoor/indoor GPS has small uncertainty
    if (Number.isFinite(parentPos.accuracy) && parentPos.accuracy > 2 && parentPos.accuracy <= 40) {
      L.circle(center, {
        radius: parentPos.accuracy,
        color: '#007AFF',
        opacity: 0.18,
        weight: 1,
        fillColor: '#007AFF',
        fillOpacity: 0.05,
        interactive: false,
      }).addTo(group);
    }

    // Outer soft safe-zone halo
    L.circle(center, {
      radius: safeRadiusMeters + 1.1,
      color: isAlertActive ? '#FF3B30' : '#34C759',
      opacity: 0.24,
      weight: 4,
      fillOpacity: 0,
      interactive: false,
    }).addTo(group);

    // Primary safe-zone boundary circle around Parent
    L.circle(center, {
      radius: safeRadiusMeters,
      color: isAlertActive ? '#FF3B30' : '#007AFF',
      opacity: 0.72,
      weight: 2.2,
      fillColor: isAlertActive ? '#FF3B30' : '#007AFF',
      fillOpacity: mapStyle === 'satellite' ? 0.16 : 0.08,
      interactive: false,
    }).addTo(group);
  }, [parentPos, safeRadiusMeters, isAlertActive, mapStyle]);

  // Render Stretching Live Connection Line, Midpoint Distance Pill, & Guidance Arrow
  useEffect(() => {
    const group = linesGroupRef.current;
    if (!group) return;
    group.clearLayers();

    if (!parentPos || !childPos || distanceMeters === null) return;
    if (distanceMeters < 0.25) return;

    const pLatLng: [number, number] = [parentPos.lat, parentPos.lng];
    const cLatLng: [number, number] = [childPos.lat, childPos.lng];

    // White high-contrast casing
    L.polyline([pLatLng, cLatLng], {
      color: '#FFFFFF',
      opacity: 0.8,
      weight: guidanceActive ? 9 : 7,
      interactive: false,
    }).addTo(group);

    // Colored active line (animated dash when guidance is active)
    L.polyline([pLatLng, cLatLng], {
      color: guidanceActive ? '#007AFF' : isAlertActive ? '#FF3B30' : '#007AFF',
      opacity: 0.95,
      weight: guidanceActive ? 4.5 : 3.8,
      dashArray: guidanceActive ? '10 10' : undefined,
      className: guidanceActive ? 'guidance-path-animated' : undefined,
      interactive: false,
    }).addTo(group);

    // Midpoint live distance pill
    const midLat = (parentPos.lat + childPos.lat) / 2;
    const midLng = (parentPos.lng + childPos.lng) / 2;
    const alertStyle = isAlertActive && !guidanceActive;
    const distHtml = `
      <div style="
        display:inline-flex;align-items:center;gap:6px;padding:4px 11px;border-radius:9999px;
        font-family:'Alexandria',sans-serif;font-size:11px;font-weight:700;white-space:nowrap;
        font-variant-numeric:tabular-nums;box-shadow:0 6px 16px rgba(0,0,0,0.18);
        border:1px solid ${alertStyle ? 'rgba(255,255,255,0.4)' : 'rgba(0,0,0,0.08)'};
        background:${alertStyle ? '#FF3B30' : 'rgba(255,255,255,0.96)'};
        color:${alertStyle ? '#FFFFFF' : '#1D1D1F'};
        transform:translate(-50%,-50%);
      ">
        <span style="width:6px;height:6px;border-radius:9999px;background:${alertStyle ? '#FFFFFF' : '#007AFF'};display:inline-block;"></span>
        <span>${escapeHtml(formatDistanceArabic(distanceMeters))}</span>
      </div>
    `;
    L.marker([midLat, midLng], {
      icon: L.divIcon({
        className: 'safestep-leaflet-div-icon',
        html: distHtml,
        iconSize: [0, 0],
        iconAnchor: [0, 0],
      }),
      interactive: false,
      zIndexOffset: 250,
    }).addTo(group);

    // Directional arrow along line during "الرجوع للطفل" guidance
    if (guidanceActive && distanceMeters >= 0.8) {
      const bearing = computeBearingDegrees(parentPos, childPos);
      const arrowLat = parentPos.lat + (childPos.lat - parentPos.lat) * 0.72;
      const arrowLng = parentPos.lng + (childPos.lng - parentPos.lng) * 0.72;
      const arrowHtml = `
        <div style="
          width:32px;height:32px;border-radius:9999px;background:#007AFF;
          border:2.5px solid #FFFFFF;display:flex;align-items:center;justify-content:center;
          box-shadow:0 6px 16px rgba(0,122,255,0.48);
          transform:translate(-50%,-50%) rotate(${bearing}deg);
        ">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 19V5" />
            <path d="M5 12l7-7 7 7" />
          </svg>
        </div>
      `;
      L.marker([arrowLat, arrowLng], {
        icon: L.divIcon({
          className: 'safestep-leaflet-div-icon',
          html: arrowHtml,
          iconSize: [0, 0],
          iconAnchor: [0, 0],
        }),
        interactive: false,
        zIndexOffset: 280,
      }).addTo(group);
    }
  }, [parentPos, childPos, distanceMeters, isAlertActive, guidanceActive]);

  // Render Exit Gate Markers
  useEffect(() => {
    const group = gatesGroupRef.current;
    if (!group) return;
    group.clearLayers();

    exitGates.forEach((gate) => {
      const gateHtml = `
        <div style="
          display:inline-flex;align-items:center;gap:6px;padding:4px 10px 4px 6px;border-radius:9999px;
          background:rgba(255,255,255,0.96);border:1px solid rgba(255,149,0,0.45);
          color:#1D1D1F;font-family:'Alexandria',sans-serif;font-size:10px;font-weight:700;
          white-space:nowrap;box-shadow:0 4px 12px rgba(0,0,0,0.12);
          transform:translate(-50%,-50%);
        ">
          <span style="width:16px;height:16px;border-radius:9999px;background:rgba(255,149,0,0.15);color:#FF9500;display:inline-flex;align-items:center;justify-content:center;font-size:9px;">●</span>
          <span>${escapeHtml(gate.name)}</span>
        </div>
      `;
      L.marker([gate.lat, gate.lng], {
        icon: L.divIcon({
          className: 'safestep-leaflet-div-icon',
          html: gateHtml,
          iconSize: [0, 0],
          iconAnchor: [0, 0],
        }),
        interactive: false,
        zIndexOffset: 100,
      }).addTo(group);
    });
  }, [exitGates]);

  // Render Live Moving Parent Pin ("موقعي" — NEVER frozen!)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (!parentPos) {
      if (parentMarkerRef.current) {
        parentMarkerRef.current.remove();
        parentMarkerRef.current = null;
      }
      return;
    }

    const parentHtml = `
      <div style="display:flex;flex-direction:column;align-items:center;transform:translate(-50%,-14px);pointer-events:none;">
        <div style="position:relative;width:28px;height:28px;display:flex;align-items:center;justify-content:center;">
          <span class="ios-parent-pulse" style="position:absolute;inset:0;border-radius:9999px;background:rgba(0,122,255,0.38);"></span>
          <span style="position:relative;width:18px;height:18px;border-radius:9999px;background:#007AFF;border:3px solid #FFFFFF;box-shadow:0 4px 14px rgba(0,122,255,0.5);"></span>
        </div>
        <span style="margin-top:4px;padding:2px 10px;border-radius:9999px;background:rgba(255,255,255,0.96);color:#1D1D1F;font-family:'Alexandria',sans-serif;font-size:11px;font-weight:700;white-space:nowrap;box-shadow:0 4px 12px rgba(0,0,0,0.14);border:1px solid rgba(0,0,0,0.06);">
          موقعي
        </span>
      </div>
    `;

    const icon = L.divIcon({
      className: 'safestep-leaflet-div-icon',
      html: parentHtml,
      iconSize: [0, 0],
      iconAnchor: [0, 0],
    });

    if (!parentMarkerRef.current) {
      parentMarkerRef.current = L.marker([parentPos.lat, parentPos.lng], {
        icon,
        interactive: false,
        zIndexOffset: 220,
      }).addTo(map);
    } else {
      parentMarkerRef.current.setLatLng([parentPos.lat, parentPos.lng]);
      parentMarkerRef.current.setIcon(icon);
    }
  }, [parentPos]);

  // Render All Active Children Wristband Markers (Draggable + Clickable + Live Pulsing Halo)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const currentIds = new Set(renderedChildren.map((c) => c.bandId));
    // Remove stale child markers
    childMarkersRef.current.forEach((marker, bandId) => {
      if (!currentIds.has(bandId)) {
        marker.remove();
        childMarkersRef.current.delete(bandId);
      }
    });

    renderedChildren.forEach((child) => {
      const style = BAND_STYLE_MAP[child.styleId] || BAND_STYLE_MAP.midnight;
      const ringColor = child.isAlertActive
        ? '#FF3B30'
        : child.isSelected
        ? '#007AFF'
        : '#FFFFFF';
      const dotColor = child.isAlertActive ? '#FF3B30' : '#34C759';
      const labelColor = child.isAlertActive
        ? '#FF3B30'
        : child.isSelected
        ? '#007AFF'
        : '#1D1D1F';
      const labelBorder = child.isAlertActive
        ? 'rgba(255,59,48,0.35)'
        : child.isSelected
        ? 'rgba(0,122,255,0.28)'
        : 'rgba(0,0,0,0.06)';
      const pulseClass = child.isAlertActive ? 'ios-child-alert-pulse' : 'ios-child-safe-pulse';
      const pulseBg = child.isAlertActive ? 'rgba(255,59,48,0.45)' : 'rgba(52,199,89,0.30)';
      const tx = child.pixelOffset.x;
      const ty = child.pixelOffset.y;

      const childHtml = `
        <div style="display:flex;flex-direction:column;align-items:center;transform:translate(calc(-50% + ${tx}px), calc(-56px + ${ty}px));cursor:${
          onMoveChildToLocation ? 'grab' : onSelectChild ? 'pointer' : 'default'
        };">
          <div style="position:relative;display:flex;align-items:center;justify-content:center;">
            <span class="${pulseClass}" style="position:absolute;inset:-6px;border-radius:9999px;background:${pulseBg};pointer-events:none;"></span>
            <div style="position:relative;width:48px;height:48px;border-radius:9999px;background:#FFFFFF;display:flex;align-items:center;justify-content:center;padding:6px;box-shadow:0 8px 24px rgba(0,0,0,0.22);border:3px solid ${ringColor};">
              <img src="${escapeHtml(style.imageUrl)}" alt="${escapeHtml(child.childName)}" referrerpolicy="no-referrer" draggable="false" style="width:100%;height:100%;object-fit:contain;mix-blend-mode:multiply;user-select:none;" />
              <span style="position:absolute;top:-2px;right:-2px;width:14px;height:14px;border-radius:9999px;border:2px solid #FFFFFF;background:${dotColor};"></span>
            </div>
          </div>
          <div style="width:0;height:0;margin-top:-2px;border-left:6px solid transparent;border-right:6px solid transparent;border-top:7px solid ${ringColor};filter:drop-shadow(0 2px 3px rgba(0,0,0,0.18));"></div>
          <span style="margin-top:4px;padding:2px 10px;border-radius:9999px;background:rgba(255,255,255,0.96);color:${labelColor};font-family:'Alexandria',sans-serif;font-size:11px;font-weight:700;white-space:nowrap;box-shadow:0 4px 14px rgba(0,0,0,0.16);border:1px solid ${labelBorder};">
            ${escapeHtml(child.childName)}
          </span>
        </div>
      `;

      const icon = L.divIcon({
        className: 'safestep-leaflet-div-icon',
        html: childHtml,
        iconSize: [0, 0],
        iconAnchor: [0, 0],
      });

      const existing = childMarkersRef.current.get(child.bandId);
      if (!existing) {
        const marker = L.marker([child.displayPos.lat, child.displayPos.lng], {
          icon,
          draggable: Boolean(onMoveChildToLocation),
          zIndexOffset: child.isSelected ? 340 : 300,
        }).addTo(map);

        marker.on('click', () => {
          onSelectChild?.(child.bandId);
        });

        marker.on('dragend', () => {
          const pos = marker.getLatLng();
          onMoveChildToLocation?.(child.bandId, pos.lat, pos.lng);
        });

        childMarkersRef.current.set(child.bandId, marker);
      } else {
        existing.setLatLng([child.displayPos.lat, child.displayPos.lng]);
        existing.setIcon(icon);
        existing.setZIndexOffset(child.isSelected ? 340 : 300);
      }
    });
  }, [renderedChildren, onMoveChildToLocation, onSelectChild]);

  // If user enters "الرجوع للطفل" guidance mode, focus directional pad on Parent
  useEffect(() => {
    if (guidanceActive && onMoveParentDirection) {
      setNavTarget('parent');
      setNavPadOpen(true);
    }
  }, [guidanceActive, onMoveParentDirection]);

  // Smooth auto-walk toward child when requested
  useEffect(() => {
    if (!autoWalking || !onStepTowardChild) return;
    if (distanceMeters !== null && distanceMeters <= 1.2) {
      setAutoWalking(false);
      return;
    }
    const timer = window.setInterval(() => {
      onStepTowardChild();
    }, 360);
    return () => {
      window.clearInterval(timer);
    };
  }, [autoWalking, onStepTowardChild, distanceMeters]);

  const handleRecenter = useCallback(async () => {
    const map = mapRef.current;
    userInteractedRef.current = false;

    if (onRefreshGps) {
      setIsLocatingGps(true);
      try {
        const fresh = await onRefreshGps();
        if (fresh && map) {
          map.setView([fresh.lat, fresh.lng], Math.max(map.getZoom(), 19), { animate: true });
          setIsLocatingGps(false);
          return;
        }
      } finally {
        setIsLocatingGps(false);
      }
    }

    if (!map) return;
    const pts: [number, number][] = [];
    if (parentPos) pts.push([parentPos.lat, parentPos.lng]);
    renderedChildren.forEach((c) => pts.push([c.displayPos.lat, c.displayPos.lng]));

    if (pts.length >= 2) {
      map.fitBounds(L.latLngBounds(pts), { padding: [90, 120], maxZoom: 20, animate: true });
    } else if (pts.length === 1) {
      map.setView(pts[0], 19, { animate: true });
    }
  }, [onRefreshGps, parentPos, renderedChildren]);

  const handleZoomIn = useCallback(() => {
    mapRef.current?.zoomIn();
  }, []);

  const handleZoomOut = useCallback(() => {
    mapRef.current?.zoomOut();
  }, []);

  const bearingDeg =
    parentPos && childPos ? computeBearingDegrees(parentPos, childPos) : 0;
  const arabicDirection = bearingToArabicDirection(bearingDeg);

  return (
    <div className="relative w-full h-full">
      {/* 100% Free Zero-Watermark Leaflet Map Container */}
      <div
        ref={mapContainerRef}
        className={`relative z-0 isolate w-full h-full ${
          placingGate || (navPadOpen && navTarget === 'child') ? 'cursor-crosshair' : ''
        }`}
      />

      {/* Sleek Floating iOS Pill Map-Style Toggle (قمر صناعي نقي vs خريطة نهارية نظيفة) */}
      <div className="no-print fixed top-[58px] left-1/2 -translate-x-1/2 z-[1145] ios-glass rounded-full p-1 flex items-center gap-1 shadow-[0_6px_20px_rgba(0,0,0,0.08)]">
        <button
          type="button"
          onClick={() => setMapStyle('day')}
          className={`px-3 py-1 rounded-full text-[11px] font-bold flex items-center gap-1.5 whitespace-nowrap transition-all ${
            mapStyle === 'day'
              ? 'bg-[#007AFF] text-white shadow-[0_4px_12px_rgba(0,122,255,0.3)]'
              : 'text-[#6E6E73] hover:text-[#1D1D1F]'
          }`}
        >
          <MapIcon className="w-3.5 h-3.5" strokeWidth={2} />
          <span>خريطة نهارية نظيفة</span>
        </button>
        <button
          type="button"
          onClick={() => setMapStyle('satellite')}
          className={`px-3 py-1 rounded-full text-[11px] font-bold flex items-center gap-1.5 whitespace-nowrap transition-all ${
            mapStyle === 'satellite'
              ? 'bg-[#007AFF] text-white shadow-[0_4px_12px_rgba(0,122,255,0.3)]'
              : 'text-[#6E6E73] hover:text-[#1D1D1F]'
          }`}
        >
          <Satellite className="w-3.5 h-3.5" strokeWidth={2} />
          <span>قمر صناعي نقي</span>
        </button>
      </div>

      {/* Top Floating Live Guidance Card when "الرجوع للطفل" is active */}
      {guidanceActive && childName && (
        <div className="no-print fixed top-[102px] left-1/2 -translate-x-1/2 z-[1180] w-[calc(100vw-2rem)] max-w-md ios-glass rounded-[28px] p-3.5 sm:p-4 flex items-center justify-between gap-3">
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
                اتجه {arabicDirection} نحو طفلك —{' '}
                <span className="text-[#007AFF] tabular-nums">
                  {distanceMeters !== null ? formatDistanceArabic(distanceMeters) : '0.0 م'}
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
              <span>تم الوصول</span>
            </button>
          )}
        </div>
      )}

      {/* Strictly Edge-Aligned Compact Left Side Control Rail */}
      <div
        dir="ltr"
        className="no-print fixed left-2.5 sm:left-4 top-[102px] z-[1140] flex flex-col items-start gap-2"
      >
        {/* 1. Live GPS / Recenter */}
        <button
          type="button"
          onClick={() => void handleRecenter()}
          title="تحديث وتوسيط موقعي الحي"
          aria-label="تحديث وتوسيط موقعي الحي"
          className="ios-glass w-10 h-10 rounded-full flex items-center justify-center text-[#007AFF] hover:bg-white transition-transform active:scale-95"
        >
          {isLocatingGps ? (
            <Loader2 className="w-[18px] h-[18px] animate-spin" strokeWidth={2.2} />
          ) : (
            <LocateFixed className="w-[18px] h-[18px]" strokeWidth={1.95} />
          )}
        </button>

        {/* 2. Hide / Show Map Landmarks */}
        <button
          type="button"
          onClick={() => setHideLandmarks((prev) => !prev)}
          title={hideLandmarks ? 'إظهار معالم الخريطة' : 'إخفاء معالم الخريطة'}
          aria-label={hideLandmarks ? 'إظهار معالم الخريطة' : 'إخفاء معالم الخريطة'}
          aria-pressed={hideLandmarks}
          className={`w-10 h-10 rounded-full flex items-center justify-center transition-all active:scale-95 ${
            hideLandmarks
              ? 'bg-[#1D1D1F] text-white shadow-[0_6px_18px_rgba(0,0,0,0.22)]'
              : 'ios-glass text-[#1D1D1F] hover:bg-white'
          }`}
        >
          {hideLandmarks ? (
            <Eye className="w-[18px] h-[18px]" strokeWidth={1.95} />
          ) : (
            <EyeOff className="w-[18px] h-[18px]" strokeWidth={1.95} />
          )}
        </button>

        {/* 3. Re-anchor & Zero Steps (0.0 م) */}
        {onCalibrateNow && (
          <button
            type="button"
            onClick={onCalibrateNow}
            title="تصفير الخطوات ومطابقة الموقع (0.0 م)"
            aria-label="تصفير الخطوات ومطابقة الموقع"
            className="ios-glass w-10 h-10 rounded-full flex items-center justify-center text-[#1E8E3E] hover:bg-white transition-transform active:scale-95"
          >
            <Crosshair className="w-[18px] h-[18px]" strokeWidth={2} />
          </button>
        )}

        {/* 4. Directional Movement Pad Toggle */}
        {(onMoveParentDirection || onMoveChildDirection) && (
          <button
            type="button"
            onClick={() => {
              setPlacingGate(false);
              setNavPadOpen((prev) => !prev);
            }}
            title="تحريك بالاتجاهات"
            aria-label="تحريك بالاتجاهات"
            aria-pressed={navPadOpen}
            className={`w-10 h-10 rounded-full flex items-center justify-center transition-all active:scale-95 ${
              navPadOpen || isParentManualMoving
                ? 'bg-[#007AFF] text-white shadow-[0_6px_18px_rgba(0,122,255,0.38)]'
                : 'ios-glass text-[#1D1D1F] hover:bg-white'
            }`}
          >
            <Compass className="w-[18px] h-[18px]" strokeWidth={1.95} />
          </button>
        )}

        {/* 5. Add Exit Gate Toggle */}
        {canAddGate && onAddExitGate && (
          <button
            type="button"
            onClick={() => {
              setNavPadOpen(false);
              setPlacingGate((prev) => !prev);
            }}
            title="تحديد بوابة خروج"
            aria-label="تحديد بوابة خروج"
            aria-pressed={placingGate}
            className={`w-10 h-10 rounded-full flex items-center justify-center transition-all active:scale-95 ${
              placingGate
                ? 'bg-[#FF9500] text-white shadow-[0_6px_18px_rgba(255,149,0,0.38)]'
                : 'ios-glass text-[#FF9500] hover:bg-white'
            }`}
          >
            <DoorOpen className="w-[18px] h-[18px]" strokeWidth={1.95} />
          </button>
        )}

        {/* 6. Desktop Zoom Controls */}
        <div className="hidden sm:flex ios-glass rounded-full flex-col overflow-hidden">
          <button
            type="button"
            onClick={handleZoomIn}
            title="تكبير"
            aria-label="تكبير"
            className="w-10 h-9 flex items-center justify-center text-[#1D1D1F] hover:bg-white/70 transition-colors"
          >
            <Plus className="w-4 h-4" strokeWidth={2} />
          </button>
          <div className="h-px bg-[#E5E5EA] mx-2" />
          <button
            type="button"
            onClick={handleZoomOut}
            title="تصغير"
            aria-label="تصغير"
            className="w-10 h-9 flex items-center justify-center text-[#1D1D1F] hover:bg-white/70 transition-colors"
          >
            <Minus className="w-4 h-4" strokeWidth={2} />
          </button>
        </div>
      </div>

      {/* Single Sleek iOS Floating CTA to Unlock Hardware Motion Sensors & Audio on First Open */}
      {showStartTrackingCta && onStartLiveTracking && !walkingSensorEnabled && (
        <div
          className={`no-print fixed ${
            bottomBarOffsetClass || 'bottom-[152px] sm:bottom-[170px]'
          } left-1/2 -translate-x-1/2 z-[1175] w-[calc(100vw-2rem)] max-w-sm flex justify-center`}
        >
          <button
            type="button"
            onClick={onStartLiveTracking}
            className="px-5 py-3 rounded-full bg-[#007AFF] hover:bg-[#0066D6] text-white text-xs sm:text-sm font-bold flex items-center gap-2 shadow-[0_12px_32px_rgba(0,122,255,0.42)] transition-transform active:scale-95 whitespace-nowrap"
          >
            <Play className="w-4 h-4 fill-current shrink-0" strokeWidth={2} />
            <span>بدء التتبع الحي وعدّ الخطوات</span>
          </button>
        </div>
      )}

      {/* Clean Floating Safe-Zone & Live Step Counter Status Pill (Above Dock, Zero Overlap) */}
      {hasActiveChild && parentPos && (
        <div
          className={`no-print fixed left-3 sm:left-4 bottom-[96px] sm:bottom-[116px] z-[1100] flex-col items-start gap-2 max-w-[calc(100vw-5.5rem)] ${
            hideBottomStatusOnMobile ? 'hidden sm:flex' : 'flex'
          }`}
        >
          <div className="flex items-center gap-1.5 sm:gap-2 ios-glass rounded-full pl-2 pr-3 sm:pr-3.5 py-1.5 text-[11px] font-semibold text-[#1D1D1F]">
            <ShieldCheck
              className={`w-3.5 h-3.5 shrink-0 ${
                isAlertActive ? 'text-[#FF3B30]' : 'text-[#34C759]'
              }`}
              strokeWidth={2.2}
            />
            <span className="tabular-nums whitespace-nowrap">النطاق {safeRadiusMeters} م</span>

            {onToggleWalkingSensor && (
              <>
                <span className="w-1 h-1 rounded-full bg-[#C7C7CC]" />
                <button
                  type="button"
                  onClick={onToggleWalkingSensor}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold tabular-nums whitespace-nowrap transition-all active:scale-95 ${
                    walkingSensorEnabled
                      ? 'bg-[#007AFF] text-white shadow-[0_4px_12px_rgba(0,122,255,0.3)]'
                      : 'bg-black/6 hover:bg-black/10 text-[#1D1D1F]'
                  }`}
                >
                  <Footprints className="w-3.5 h-3.5 shrink-0" strokeWidth={2.2} />
                  <span>
                    {walkingSensorEnabled
                      ? `الخطوات: ${stepCount}`
                      : 'بدء عدّ الخطوات'}
                  </span>
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Floating Directional Movement Pad */}
      {navPadOpen && (onMoveParentDirection || onMoveChildDirection) && (
        <div
          dir="rtl"
          className="no-print fixed right-3 bottom-[156px] sm:bottom-[116px] sm:right-20 z-[1170] ios-glass rounded-[28px] p-3.5 w-60 shadow-[0_14px_40px_rgba(0,0,0,0.14)] space-y-3"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <div className="w-6 h-6 rounded-full bg-[#007AFF]/12 text-[#007AFF] flex items-center justify-center shrink-0">
                <Navigation
                  className="w-3.5 h-3.5 fill-current transition-transform duration-300"
                  style={{ transform: `rotate(${bearingDeg}deg)` }}
                  strokeWidth={2}
                />
              </div>
              <div className="min-w-0">
                <p className="text-[11px] font-bold text-[#1D1D1F] truncate">
                  {navTarget === 'child' && onMoveChildDirection
                    ? `تحريك الطفل (${childName || 'الطفل'})`
                    : 'تحريك الأب بالاتجاهات'}
                </p>
                {childPos && distanceMeters !== null && (
                  <p
                    className={`text-[10px] font-bold truncate tabular-nums ${
                      distanceMeters > safeRadiusMeters ? 'text-[#FF3B30]' : 'text-[#007AFF]'
                    }`}
                  >
                    {`${formatDistanceArabic(distanceMeters)} / المسموح ${safeRadiusMeters} م`}
                  </p>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setAutoWalking(false);
                setNavPadOpen(false);
              }}
              aria-label="إغلاق لوحة الاتجاهات"
              className="w-6 h-6 rounded-full bg-black/5 hover:bg-black/10 text-[#6E6E73] flex items-center justify-center shrink-0"
            >
              <X className="w-3.5 h-3.5" strokeWidth={2.2} />
            </button>
          </div>

          {onMoveChildDirection && onMoveParentDirection && (
            <div className="grid grid-cols-2 gap-1 p-1 rounded-full bg-black/5">
              <button
                type="button"
                onClick={() => {
                  setAutoWalking(false);
                  setNavTarget('child');
                }}
                className={`py-1.5 rounded-full text-[11px] font-bold transition-all ${
                  navTarget === 'child'
                    ? 'bg-white text-[#007AFF] shadow-sm'
                    : 'text-[#6E6E73] hover:text-[#1D1D1F]'
                }`}
              >
                تحريك الطفل
              </button>
              <button
                type="button"
                onClick={() => {
                  setAutoWalking(false);
                  setNavTarget('parent');
                }}
                className={`py-1.5 rounded-full text-[11px] font-bold transition-all ${
                  navTarget === 'parent'
                    ? 'bg-white text-[#007AFF] shadow-sm'
                    : 'text-[#6E6E73] hover:text-[#1D1D1F]'
                }`}
              >
                تحريك الأب
              </button>
            </div>
          )}

          {childPos && distanceMeters !== null && (
            <div className="space-y-1">
              <div className="h-1.5 w-full rounded-full bg-black/8 overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${
                    distanceMeters > safeRadiusMeters
                      ? 'bg-[#FF3B30]'
                      : distanceMeters >= safeRadiusMeters * 0.75
                      ? 'bg-[#FF9500]'
                      : 'bg-[#007AFF]'
                  }`}
                  style={{
                    width: `${Math.min(100, Math.round((distanceMeters / Math.max(1, safeRadiusMeters)) * 100))}%`,
                  }}
                />
              </div>
              {navTarget === 'child' && onMoveChildToLocation && (
                <p className="text-[10px] text-[#6E6E73] text-center">
                  اضغط الأسهم أو انقر أي نقطة على الخريطة لتحريك الطفل
                </p>
              )}
            </div>
          )}

          <div className="grid grid-cols-3 gap-1.5 w-36 mx-auto" dir="ltr">
            <div />
            <button
              type="button"
              onClick={() => {
                setAutoWalking(false);
                if (navTarget === 'child' && onMoveChildDirection) {
                  onMoveChildDirection(1.5, 0);
                } else {
                  onMoveParentDirection?.(1.5, 0);
                }
              }}
              aria-label="تحرك شمالاً"
              className="h-10 rounded-2xl bg-white hover:bg-[#007AFF] hover:text-white text-[#1D1D1F] border border-black/8 shadow-sm flex items-center justify-center transition-all active:scale-90"
            >
              <ArrowUp className="w-4 h-4" strokeWidth={2.4} />
            </button>
            <div />

            <button
              type="button"
              onClick={() => {
                setAutoWalking(false);
                if (navTarget === 'child' && onMoveChildDirection) {
                  onMoveChildDirection(0, -1.5);
                } else {
                  onMoveParentDirection?.(0, -1.5);
                }
              }}
              aria-label="تحرك غرباً"
              className="h-10 rounded-2xl bg-white hover:bg-[#007AFF] hover:text-white text-[#1D1D1F] border border-black/8 shadow-sm flex items-center justify-center transition-all active:scale-90"
            >
              <ArrowLeft className="w-4 h-4" strokeWidth={2.4} />
            </button>

            <button
              type="button"
              onClick={() => {
                if (navTarget === 'child' && onReturnChildToParent) {
                  onReturnChildToParent();
                  return;
                }
                if (!childPos || !onStepTowardChild) return;
                setAutoWalking((prev) => !prev);
              }}
              disabled={
                navTarget === 'parent' &&
                (!childPos || !onStepTowardChild || (distanceMeters !== null && distanceMeters <= 1.2))
              }
              aria-label={navTarget === 'child' ? 'إرجاع الطفل' : 'التحرك تلقائياً نحو الطفل'}
              className={`h-10 rounded-2xl flex items-center justify-center transition-all active:scale-90 disabled:opacity-40 ${
                navTarget === 'child'
                  ? 'bg-[#34C759] text-white shadow-[0_4px_12px_rgba(52,199,89,0.35)]'
                  : autoWalking
                  ? 'bg-[#34C759] text-white shadow-[0_4px_12px_rgba(52,199,89,0.4)]'
                  : 'bg-[#007AFF] text-white shadow-[0_4px_12px_rgba(0,122,255,0.3)]'
              }`}
            >
              {navTarget === 'child' ? (
                <RotateCcw className="w-4 h-4" strokeWidth={2.2} />
              ) : (
                <Footprints className="w-4 h-4" strokeWidth={2.2} />
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                setAutoWalking(false);
                if (navTarget === 'child' && onMoveChildDirection) {
                  onMoveChildDirection(0, 1.5);
                } else {
                  onMoveParentDirection?.(0, 1.5);
                }
              }}
              aria-label="تحرك شرقاً"
              className="h-10 rounded-2xl bg-white hover:bg-[#007AFF] hover:text-white text-[#1D1D1F] border border-black/8 shadow-sm flex items-center justify-center transition-all active:scale-90"
            >
              <ArrowRight className="w-4 h-4" strokeWidth={2.4} />
            </button>

            <div />
            <button
              type="button"
              onClick={() => {
                setAutoWalking(false);
                if (navTarget === 'child' && onMoveChildDirection) {
                  onMoveChildDirection(-1.5, 0);
                } else {
                  onMoveParentDirection?.(-1.5, 0);
                }
              }}
              aria-label="تحرك جنوباً"
              className="h-10 rounded-2xl bg-white hover:bg-[#007AFF] hover:text-white text-[#1D1D1F] border border-black/8 shadow-sm flex items-center justify-center transition-all active:scale-90"
            >
              <ArrowDown className="w-4 h-4" strokeWidth={2.4} />
            </button>
            <div />
          </div>

          <div className="flex items-center gap-1.5 pt-1 border-t border-black/6">
            {navTarget === 'child' && onReturnChildToParent ? (
              <button
                type="button"
                onClick={onReturnChildToParent}
                className="flex-1 py-2 px-2.5 rounded-full text-[11px] font-bold bg-[#34C759]/14 text-[#1E8E3E] hover:bg-[#34C759]/22 transition-all active:scale-95"
              >
                إرجاع الطفل (0.0 م)
              </button>
            ) : (
              childPos &&
              onStepTowardChild && (
                <button
                  type="button"
                  onClick={() => setAutoWalking((prev) => !prev)}
                  disabled={distanceMeters !== null && distanceMeters <= 1.2}
                  className={`flex-1 py-2 px-2.5 rounded-full text-[11px] font-bold transition-all active:scale-95 disabled:opacity-45 ${
                    autoWalking
                      ? 'bg-[#34C759] text-white'
                      : 'bg-[#007AFF]/12 text-[#007AFF] hover:bg-[#007AFF]/20'
                  }`}
                >
                  {autoWalking ? 'إيقاف السير' : 'التوجه للطفل'}
                </button>
              )
            )}

            {onResetParentMovement && (
              <button
                type="button"
                onClick={() => {
                  setAutoWalking(false);
                  onResetParentMovement();
                }}
                title="تصفير الخطوات والمسافة (0.0 م)"
                aria-label="تصفير الخطوات والمسافة"
                className="w-8 h-8 rounded-full bg-black/5 hover:bg-black/10 text-[#1D1D1F] flex items-center justify-center shrink-0 transition-transform active:scale-95"
              >
                <RotateCcw className="w-3.5 h-3.5" strokeWidth={2.2} />
              </button>
            )}
          </div>
        </div>
      )}

      {placingGate && (
        <div className="no-print fixed top-[102px] left-1/2 -translate-x-1/2 z-[1100] ios-glass rounded-full px-4 py-1.5 text-xs font-semibold text-[#FF9500]">
          اضغط على موقع البوابة في الخريطة
        </div>
      )}
    </div>
  );
};
