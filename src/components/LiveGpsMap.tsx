import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  APILoadingStatus,
  APIProvider,
  AdvancedMarker,
  Circle,
  ColorScheme,
  Map as GoogleMap,
  MapMouseEvent,
  Polyline,
  useApiLoadingStatus,
  useMap,
} from '@vis.gl/react-google-maps';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Box,
  CheckCircle2,
  Compass,
  Crosshair,
  DoorOpen,
  Eye,
  EyeOff,
  Footprints,
  Landmark,
  Layers,
  Loader2,
  LocateFixed,
  Map as MapIcon,
  MapPin,
  Minus,
  Mountain,
  Navigation,
  Plus,
  RotateCcw,
  Satellite,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import { BAND_STYLE_MAP } from '../data/safestepData';
import { BandStyleId, ExitGatePoint, GpsPoint } from '../types/safestep';
import {
  bearingToArabicDirection,
  computeBearingDegrees,
  formatDistanceArabic,
  haversineMeters,
  isHighAccuracy,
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
  onRefreshGps?: (forceLive?: boolean) => Promise<GpsPoint | null> | void;
  onSetManualLocation?: (lat: number, lng: number) => void;
  onUnlockToLiveGps?: () => void;
  isLocationPinned?: boolean;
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
  motionPermNeeded?: boolean;
  onToggleWalkingSensor?: () => void;
  hideBottomStatusOnMobile?: boolean;
  hasActiveChild?: boolean;
  onPinModeChange?: (open: boolean) => void;
  bottomBarOffsetClass?: string;
}

type MapStyleMode = 'roadmap' | 'hybrid' | 'terrain';

const DEFAULT_FALLBACK_CENTER: google.maps.LatLngLiteral = {
  lat: 30.0292,
  lng: 31.4085,
};

const GOOGLE_MAPS_API_KEY = import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '';
const GOOGLE_MAPS_LIBRARIES: string[] = ['marker'];
const ATTRIBUTION_IDS: string[] = ['gmp_mcp_codeassist_v1_aistudio'];

const CLEAN_ROADMAP_ID = 'safestep_clean_roadmap';
const CLEAN_TERRAIN_ID = 'safestep_clean_terrain';

const HIDE_LANDMARKS_ROADMAP_STYLES: google.maps.MapTypeStyle[] = [
  { featureType: 'poi', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi.business', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi.attraction', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi.government', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi.medical', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi.place_of_worship', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi.school', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi.sports_complex', stylers: [{ visibility: 'off' }] },
  { featureType: 'transit', stylers: [{ visibility: 'off' }] },
  {
    featureType: 'landscape.man_made',
    elementType: 'labels',
    stylers: [{ visibility: 'off' }],
  },
  {
    featureType: 'administrative.land_parcel',
    elementType: 'labels',
    stylers: [{ visibility: 'off' }],
  },
  {
    featureType: 'administrative.neighborhood',
    elementType: 'labels',
    stylers: [{ visibility: 'off' }],
  },
];

const HIDE_LANDMARKS_TERRAIN_STYLES: google.maps.MapTypeStyle[] = [
  ...HIDE_LANDMARKS_ROADMAP_STYLES,
  {
    featureType: 'landscape.natural',
    elementType: 'geometry',
    stylers: [{ color: '#e9f2e6' }],
  },
  {
    featureType: 'poi.park',
    elementType: 'geometry',
    stylers: [{ visibility: 'on' }, { color: '#dcebd5' }],
  },
  {
    featureType: 'poi.park',
    elementType: 'labels',
    stylers: [{ visibility: 'off' }],
  },
];

interface MapBridgeProps {
  parentPos: GpsPoint | null;
  childPos: GpsPoint | null;
  guidanceActive: boolean;
  is3DView: boolean;
  mapTypeId: MapStyleMode;
  hideLandmarks: boolean;
  onMapReady: (map: google.maps.Map | null) => void;
}

const MapCameraAndStatusBridge: React.FC<MapBridgeProps> = ({
  parentPos,
  childPos,
  guidanceActive,
  is3DView,
  mapTypeId,
  hideLandmarks,
  onMapReady,
}) => {
  const map = useMap();
  const loadingStatus = useApiLoadingStatus();
  const centeredStateRef = useRef<{
    hasCentered: boolean;
    accuracy: number;
    lat: number;
    lng: number;
  }>({ hasCentered: false, accuracy: Infinity, lat: 0, lng: 0 });
  const userDraggedRef = useRef(false);
  const customTypesRegisteredRef = useRef(false);

  useEffect(() => {
    onMapReady(map);
    if (!map) return;
    const dragListener = map.addListener('dragstart', () => {
      userDraggedRef.current = true;
    });
    return () => {
      dragListener.remove();
      onMapReady(null);
    };
  }, [map, onMapReady]);

  // Tier 2 API loading auth-failure detection
  useEffect(() => {
    if (loadingStatus === APILoadingStatus.AUTH_FAILURE) {
      window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
    }
  }, [loadingStatus]);

  // Register custom clean map types (no POIs / landmarks) once and switch smoothly without remounting
  useEffect(() => {
    if (!map) return;

    if (!customTypesRegisteredRef.current && typeof google !== 'undefined' && google.maps?.StyledMapType) {
      const cleanRoadmap = new google.maps.StyledMapType(HIDE_LANDMARKS_ROADMAP_STYLES, {
        name: 'خريطة بدون معالم',
      });
      const cleanTerrain = new google.maps.StyledMapType(HIDE_LANDMARKS_TERRAIN_STYLES, {
        name: 'تضاريس بدون معالم',
      });
      map.mapTypes.set(CLEAN_ROADMAP_ID, cleanRoadmap);
      map.mapTypes.set(CLEAN_TERRAIN_ID, cleanTerrain);
      customTypesRegisteredRef.current = true;
    }

    if (hideLandmarks) {
      if (mapTypeId === 'hybrid') {
        map.setMapTypeId('satellite');
      } else if (mapTypeId === 'terrain' && customTypesRegisteredRef.current) {
        map.setMapTypeId(CLEAN_TERRAIN_ID);
      } else if (customTypesRegisteredRef.current) {
        map.setMapTypeId(CLEAN_ROADMAP_ID);
      } else {
        map.setMapTypeId(mapTypeId);
      }
    } else {
      map.setMapTypeId(mapTypeId);
    }
  }, [map, mapTypeId, hideLandmarks]);

  // Smoothly apply 3D tilt perspective on the vector map
  useEffect(() => {
    if (!map) return;
    map.setTilt(is3DView ? 45 : 0);
  }, [map, is3DView]);

  // Auto-center on first real GPS lock AND automatically re-center whenever GPS upgrades from coarse to true location
  useEffect(() => {
    if (!map) return;
    const target = parentPos || childPos;
    if (!target || !Number.isFinite(target.lat) || !Number.isFinite(target.lng)) return;

    const prev = centeredStateRef.current;
    const movedMeters = prev.hasCentered ? haversineMeters(prev, target) : Infinity;
    const upgradedFromCoarse = prev.hasCentered && prev.accuracy > 45 && target.accuracy <= 35;
    const majorRealCorrection =
      prev.hasCentered &&
      !userDraggedRef.current &&
      movedMeters > 40 &&
      target.accuracy <= prev.accuracy + 15;

    if (!prev.hasCentered || upgradedFromCoarse || majorRealCorrection) {
      centeredStateRef.current = {
        hasCentered: true,
        accuracy: target.accuracy,
        lat: target.lat,
        lng: target.lng,
      };
      map.panTo({ lat: target.lat, lng: target.lng });
      map.setZoom(target.accuracy <= 40 ? 19 : 17);
    }
  }, [map, parentPos, childPos]);

  // Auto-zoom cleanly onto both pins when entering guidance mode ("الرجوع للطفل")
  useEffect(() => {
    if (!map || !guidanceActive) return;

    if (parentPos && childPos) {
      const bounds = new google.maps.LatLngBounds();
      bounds.extend({ lat: parentPos.lat, lng: parentPos.lng });
      bounds.extend({ lat: childPos.lat, lng: childPos.lng });
      map.fitBounds(bounds, { top: 140, bottom: 140, left: 72, right: 72 });

      const listener = map.addListener('idle', () => {
        const z = map.getZoom();
        if (typeof z === 'number' && z > 20) {
          map.setZoom(20);
        }
        listener.remove();
      });
      return () => {
        listener.remove();
      };
    }

    if (childPos) {
      map.panTo({ lat: childPos.lat, lng: childPos.lng });
      map.setZoom(19);
    }
  }, [map, guidanceActive, parentPos, childPos]);

  return null;
};

interface GuidancePolylineProps {
  parentPos: GpsPoint;
  childPos: GpsPoint;
  isAlertActive: boolean;
  guidanceActive: boolean;
}

const LiveConnectionPolyline: React.FC<GuidancePolylineProps> = ({
  parentPos,
  childPos,
  isAlertActive,
  guidanceActive,
}) => {
  const polylineRef = useRef<google.maps.Polyline | null>(null);

  const path = useMemo<google.maps.LatLngLiteral[]>(
    () => [
      { lat: parentPos.lat, lng: parentPos.lng },
      { lat: childPos.lat, lng: childPos.lng },
    ],
    [parentPos.lat, parentPos.lng, childPos.lat, childPos.lng]
  );

  // Smooth flowing dash animation along guidance path when "الرجوع للطفل" is active
  useEffect(() => {
    if (!guidanceActive) return;
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReducedMotion) return;

    let step = 0;
    const timer = window.setInterval(() => {
      const line = polylineRef.current;
      if (!line) return;
      step = (step + 1) % 20;
      const icons = line.get('icons') as google.maps.IconSequence[] | undefined;
      if (icons && icons.length > 0) {
        icons[0].offset = `${step * 5}%`;
        line.set('icons', icons);
      }
    }, 80);

    return () => {
      window.clearInterval(timer);
    };
  }, [guidanceActive]);

  const guidanceIcons = useMemo<google.maps.IconSequence[] | undefined>(() => {
    if (!guidanceActive) return undefined;
    return [
      {
        icon: {
          path: 'M 0,-1 0,1',
          strokeOpacity: 0.95,
          strokeColor: '#007AFF',
          strokeWeight: 4.5,
          scale: 3.5,
        },
        offset: '0%',
        repeat: '18px',
      },
    ];
  }, [guidanceActive]);

  return (
    <>
      <Polyline
        path={path}
        geodesic={true}
        clickable={false}
        strokeColor="#FFFFFF"
        strokeOpacity={0.7}
        strokeWeight={guidanceActive ? 9 : 7}
        zIndex={145}
      />
      <Polyline
        ref={polylineRef}
        path={path}
        geodesic={true}
        clickable={false}
        strokeColor={guidanceActive ? '#007AFF' : isAlertActive ? '#FF3B30' : '#007AFF'}
        strokeOpacity={guidanceActive ? 0 : 0.9}
        strokeWeight={guidanceActive ? 4.5 : 3.8}
        icons={guidanceIcons}
        zIndex={150}
      />
    </>
  );
};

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
  onSetManualLocation,
  onUnlockToLiveGps,
  isLocationPinned = false,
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
  motionPermNeeded = false,
  onToggleWalkingSensor,
  hideBottomStatusOnMobile = false,
  hasActiveChild = true,
  onPinModeChange,
  bottomBarOffsetClass,
}) => {
  const mapRef = useRef<google.maps.Map | null>(null);
  const [placingGate, setPlacingGate] = useState(false);
  // Open Pin Placement Mode automatically on first launch until user pins their exact spot!
  const [pickingMyLocation, setPickingMyLocation] = useState<boolean>(
    () => !isLocationPinned && Boolean(onSetManualLocation)
  );
  const [navPadOpen, setNavPadOpen] = useState(false);
  const [layersOpen, setLayersOpen] = useState(false);
  const [navTarget, setNavTarget] = useState<'child' | 'parent'>('child');
  const [autoWalking, setAutoWalking] = useState(false);
  const [mapTypeId, setMapTypeId] = useState<MapStyleMode>('roadmap');
  const [is3DView, setIs3DView] = useState(false);
  const [hideLandmarks, setHideLandmarks] = useState(false);
  const [isLocatingGps, setIsLocatingGps] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [isSearchingPlace, setIsSearchingPlace] = useState(false);
  const [searchFeedback, setSearchFeedback] = useState<string | null>(null);

  useEffect(() => {
    onPinModeChange?.(pickingMyLocation);
  }, [pickingMyLocation, onPinModeChange]);

  // If user is in guidance mode ("الرجوع للطفل"), open directional pad focused on Parent walking to Child
  useEffect(() => {
    if (guidanceActive && onMoveParentDirection) {
      setNavTarget('parent');
      setNavPadOpen(true);
    }
  }, [guidanceActive, onMoveParentDirection]);

  // Smooth step-by-step auto-walk toward the child until safely reunited (<= 1.2m)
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

  const handleMapReady = useCallback((map: google.maps.Map | null) => {
    mapRef.current = map;
  }, []);

  // Build unified list of all active children at their EXACT true GPS coordinates
  // (Uses tiny screen-space pixel fan ONLY when co-located so children stay visually in the exact same spot!)
  const renderedChildren = useMemo(() => {
    const rawList: ChildMapMarker[] =
      childrenMarkers && childrenMarkers.length > 0
        ? childrenMarkers
        : childPos && childName
        ? [
            {
              bandId: 'primary-child',
              childName,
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
      if (rawList.length <= 1) {
        return { ...item, displayPos: exactPos, pixelOffset: { x: 0, y: 0 } };
      }

      const closeSiblings = rawList.filter(
        (other) => haversineMeters(item.pos, other.pos) < 1.5
      );
      if (closeSiblings.length <= 1) {
        return { ...item, displayPos: exactPos, pixelOffset: { x: 0, y: 0 } };
      }

      // Keep the selected child dead-center on the exact spot; fan siblings tightly in tiny screen pixels
      if (item.isSelected) {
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

  const handleConfirmCenterPin = useCallback(() => {
    const map = mapRef.current;
    if (!map || !onSetManualLocation) return;
    const center = map.getCenter();
    if (!center) return;
    onSetManualLocation(center.lat(), center.lng());
    setPickingMyLocation(false);
    map.panTo({ lat: center.lat(), lng: center.lng() });
    const z = map.getZoom() ?? 18;
    if (z < 19) map.setZoom(19);
  }, [onSetManualLocation]);

  const handleMapClick = useCallback(
    (ev: MapMouseEvent) => {
      const latLng = ev.detail.latLng;
      if (!latLng) return;

      if (pickingMyLocation && onSetManualLocation) {
        onSetManualLocation(latLng.lat, latLng.lng);
        setPickingMyLocation(false);
        mapRef.current?.panTo({ lat: latLng.lat, lng: latLng.lng });
        const z = mapRef.current?.getZoom() ?? 18;
        if (z < 19) mapRef.current?.setZoom(19);
        return;
      }

      if (placingGate && onAddExitGate) {
        onAddExitGate(latLng.lat, latLng.lng);
        setPlacingGate(false);
        return;
      }

      // 1-tap child positioning on touchscreen while Directional Pad is open in "تحريك الطفل" mode
      if (navPadOpen && navTarget === 'child' && onMoveChildToLocation) {
        const selectedMarker =
          renderedChildren.find((c) => c.isSelected) || renderedChildren[0];
        if (selectedMarker) {
          onMoveChildToLocation(selectedMarker.bandId, latLng.lat, latLng.lng);
        }
      }
    },
    [
      pickingMyLocation,
      onSetManualLocation,
      placingGate,
      onAddExitGate,
      navPadOpen,
      navTarget,
      onMoveChildToLocation,
      renderedChildren,
    ]
  );

  const handleSearchPlace = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      const query = searchQuery.trim();
      if (!query || isSearchingPlace) return;
      setIsSearchingPlace(true);
      setSearchFeedback(null);

      const flyToCoords = (lat: number, lng: number) => {
        const map = mapRef.current;
        if (map) {
          map.panTo({ lat, lng });
          map.setZoom(19);
        }
        setSearchFeedback(null);
      };

      try {
        // 1. Try Google Maps Geocoder first (built into core Maps JS API)
        if (typeof google !== 'undefined' && google.maps?.Geocoder) {
          const geocoder = new google.maps.Geocoder();
          const result = await new Promise<{ lat: number; lng: number } | null>((resolve) => {
            geocoder.geocode({ address: query, region: 'EG' }, (results, status) => {
              if (status === 'OK' && results && results[0]?.geometry?.location) {
                resolve({
                  lat: results[0].geometry.location.lat(),
                  lng: results[0].geometry.location.lng(),
                });
              } else {
                resolve(null);
              }
            });
          });
          if (result) {
            flyToCoords(result.lat, result.lng);
            setIsSearchingPlace(false);
            return;
          }
        }

        // 2. Clean Arabic fallback via Nominatim so search ALWAYS works even if Geocoding API isn't enabled
        const resp = await fetch(
          `https://nominatim.openstreetmap.org/search?format=json&limit=1&accept-language=ar&q=${encodeURIComponent(
            query
          )}`
        );
        if (resp.ok) {
          const rows = (await resp.json()) as Array<{ lat?: string; lon?: string }>;
          if (rows[0]?.lat && rows[0]?.lon) {
            const lat = Number(rows[0].lat);
            const lng = Number(rows[0].lon);
            if (Number.isFinite(lat) && Number.isFinite(lng)) {
              flyToCoords(lat, lng);
              setIsSearchingPlace(false);
              return;
            }
          }
        }

        setSearchFeedback('لم يتم العثور على المكان — جرّب اسم الشارع أو الجامعة');
      } catch {
        setSearchFeedback('تعذر البحث الآن — يمكنك تحريك الخريطة وتثبيت الدبوس');
      } finally {
        setIsSearchingPlace(false);
      }
    },
    [searchQuery, isSearchingPlace]
  );

  const handleLocateLiveGpsNow = useCallback(
    async (forceLive = false) => {
      if (!onRefreshGps) return;
      setIsLocatingGps(true);
      try {
        const res = await onRefreshGps(forceLive);
        const target = res || parentPos;
        const map = mapRef.current;
        if (map && target) {
          map.panTo({ lat: target.lat, lng: target.lng });
          map.setZoom(target.accuracy <= 35 ? 19 : 18);
        }
      } finally {
        setIsLocatingGps(false);
      }
    },
    [onRefreshGps, parentPos]
  );

  const handleRecenter = useCallback(() => {
    const map = mapRef.current;
    if (!isLocationPinned && onRefreshGps) {
      void handleLocateLiveGpsNow(false);
    }
    if (!map) return;

    const points: google.maps.LatLngLiteral[] = [];
    if (parentPos) points.push({ lat: parentPos.lat, lng: parentPos.lng });
    renderedChildren.forEach((c) => points.push(c.displayPos));

    if (points.length >= 2) {
      const bounds = new google.maps.LatLngBounds();
      points.forEach((p) => bounds.extend(p));
      map.fitBounds(bounds, { top: 140, bottom: 140, left: 64, right: 64 });

      const listener = map.addListener('idle', () => {
        const z = map.getZoom();
        if (typeof z === 'number' && z > 20) {
          map.setZoom(20);
        }
        listener.remove();
      });
    } else if (points.length === 1) {
      map.panTo(points[0]);
      map.setZoom(19);
    }
  }, [isLocationPinned, onRefreshGps, handleLocateLiveGpsNow, parentPos, renderedChildren]);

  const handleZoomIn = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    const current = map.getZoom() ?? 18;
    map.setZoom(Math.min(22, current + 1));
  }, []);

  const handleZoomOut = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    const current = map.getZoom() ?? 18;
    map.setZoom(Math.max(3, current - 1));
  }, []);

  const handleCalibrateAndCenter = useCallback(() => {
    onCalibrateNow?.();
    handleRecenter();
  }, [onCalibrateNow, handleRecenter]);

  const bearingDeg =
    parentPos && childPos ? computeBearingDegrees(parentPos, childPos) : 0;
  const arabicDirection = bearingToArabicDirection(bearingDeg);

  const showAccuracyHalo =
    parentPos &&
    Number.isFinite(parentPos.accuracy) &&
    parentPos.accuracy > 1.5 &&
    parentPos.accuracy <= 50;

  const midPoint =
    parentPos && childPos
      ? {
          lat: (parentPos.lat + childPos.lat) / 2,
          lng: (parentPos.lng + childPos.lng) / 2,
        }
      : null;

  const arrowPoint =
    parentPos && childPos && guidanceActive && distanceMeters !== null && distanceMeters >= 1
      ? {
          lat: parentPos.lat + (childPos.lat - parentPos.lat) * 0.72,
          lng: parentPos.lng + (childPos.lng - parentPos.lng) * 0.72,
        }
      : null;

  return (
    <div className="relative w-full h-full">
      <div
        className={`relative z-0 isolate w-full h-full ${
          placingGate || pickingMyLocation || (navPadOpen && navTarget === 'child')
            ? 'cursor-crosshair'
            : ''
        }`}
      >
        <APIProvider
          apiKey={GOOGLE_MAPS_API_KEY}
          libraries={GOOGLE_MAPS_LIBRARIES}
          language="ar"
          region="EG"
        >
          <GoogleMap
            mapId="DEMO_MAP_ID"
            internalUsageAttributionIds={ATTRIBUTION_IDS}
            defaultCenter={DEFAULT_FALLBACK_CENTER}
            defaultZoom={17}
            colorScheme={ColorScheme.LIGHT}
            gestureHandling="greedy"
            disableDefaultUI={true}
            clickableIcons={false}
            onClick={handleMapClick}
            style={{ width: '100%', height: '100%' }}
            className="w-full h-full"
          >
            <MapCameraAndStatusBridge
              parentPos={parentPos}
              childPos={childPos || renderedChildren[0]?.pos || null}
              guidanceActive={guidanceActive}
              is3DView={is3DView}
              mapTypeId={mapTypeId}
              hideLandmarks={hideLandmarks}
              onMapReady={handleMapReady}
            />

            {/* Subtle GPS Accuracy Aura around Parent */}
            {showAccuracyHalo && parentPos && (
              <Circle
                center={{ lat: parentPos.lat, lng: parentPos.lng }}
                radius={parentPos.accuracy}
                strokeColor="#007AFF"
                strokeOpacity={0.18}
                strokeWeight={1}
                fillColor="#007AFF"
                fillOpacity={0.05}
                clickable={false}
                zIndex={30}
              />
            )}

            {/* Outer Soft Safe-Zone Halo */}
            {parentPos && (
              <Circle
                center={{ lat: parentPos.lat, lng: parentPos.lng }}
                radius={safeRadiusMeters + 1.2}
                strokeColor={isAlertActive ? '#FF3B30' : '#34C759'}
                strokeOpacity={0.22}
                strokeWeight={4}
                fillOpacity={0}
                clickable={false}
                zIndex={45}
              />
            )}

            {/* Primary Safe Zone Boundary Circle around Parent */}
            {parentPos && (
              <Circle
                center={{ lat: parentPos.lat, lng: parentPos.lng }}
                radius={safeRadiusMeters}
                strokeColor={isAlertActive ? '#FF3B30' : '#007AFF'}
                strokeOpacity={0.62}
                strokeWeight={2}
                fillColor={isAlertActive ? '#FF3B30' : '#007AFF'}
                fillOpacity={mapTypeId === 'hybrid' ? 0.14 : 0.08}
                clickable={false}
                zIndex={50}
              />
            )}

            {/* Live Connection / Animated Guidance Polyline */}
            {parentPos && childPos && distanceMeters !== null && (
              <LiveConnectionPolyline
                parentPos={parentPos}
                childPos={childPos}
                isAlertActive={isAlertActive}
                guidanceActive={guidanceActive}
              />
            )}

            {/* Refined Exit Gate Markers */}
            {exitGates.map((gate) => (
              <AdvancedMarker
                key={gate.id}
                position={{ lat: gate.lat, lng: gate.lng }}
                anchorLeft="-50%"
                anchorTop="-50%"
                zIndex={100}
              >
                <div className="pointer-events-none flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 rounded-full bg-white/95 border border-[#FF9500]/45 text-[#1D1D1F] text-[10px] font-bold whitespace-nowrap shadow-[0_4px_12px_rgba(0,0,0,0.12)]">
                  <span className="w-4 h-4 rounded-full bg-[#FF9500]/15 text-[#FF9500] flex items-center justify-center">
                    <DoorOpen className="w-2.5 h-2.5" strokeWidth={2.4} />
                  </span>
                  <span>{gate.name}</span>
                </div>
              </AdvancedMarker>
            ))}

            {/* Upgraded Apple Find My Draggable & Pinnable Parent Live Pin ("موقعي") */}
            {parentPos && (
              <AdvancedMarker
                position={{ lat: parentPos.lat, lng: parentPos.lng }}
                anchorLeft="-50%"
                anchorTop="-24%"
                zIndex={200}
                draggable={Boolean(onSetManualLocation)}
                onDragEnd={(e) => {
                  if (e.latLng && onSetManualLocation) {
                    onSetManualLocation(e.latLng.lat(), e.latLng.lng());
                  }
                }}
              >
                <div
                  className={`flex flex-col items-center ${
                    onSetManualLocation ? 'cursor-grab active:cursor-grabbing' : 'pointer-events-none'
                  }`}
                >
                  <div className="relative w-7 h-7 flex items-center justify-center">
                    <span className="ios-parent-pulse absolute inset-0 rounded-full bg-[#007AFF]/35" />
                    <span className="relative w-[18px] h-[18px] rounded-full bg-[#007AFF] border-[3px] border-white shadow-[0_4px_14px_rgba(0,122,255,0.5)]" />
                  </div>
                  <span className="mt-1 px-2.5 py-0.5 rounded-full bg-white/95 text-[#1D1D1F] text-[11px] font-bold whitespace-nowrap shadow-[0_4px_12px_rgba(0,0,0,0.14)] border border-black/5 flex items-center gap-1">
                    {isLocationPinned && (
                      <MapPin className="w-3 h-3 text-[#007AFF] shrink-0" strokeWidth={2.4} />
                    )}
                    <span>{isLocationPinned ? 'موقعي مثبّت' : 'موقعي'}</span>
                  </span>
                </div>
              </AdvancedMarker>
            )}

            {/* Live Midpoint Distance Pill */}
            {midPoint && distanceMeters !== null && distanceMeters >= 1 && (
              <AdvancedMarker
                position={midPoint}
                anchorLeft="-50%"
                anchorTop="-50%"
                zIndex={250}
              >
                <div
                  className={`pointer-events-none inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold whitespace-nowrap tabular-nums shadow-[0_6px_16px_rgba(0,0,0,0.16)] border ${
                    isAlertActive && !guidanceActive
                      ? 'bg-[#FF3B30] text-white border-white/40'
                      : 'bg-white/95 text-[#1D1D1F] border-black/8'
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      isAlertActive && !guidanceActive ? 'bg-white' : 'bg-[#007AFF]'
                    }`}
                  />
                  <span>{formatDistanceArabic(distanceMeters)}</span>
                </div>
              </AdvancedMarker>
            )}

            {/* Directional Guidance Arrow pointing from Parent toward Child */}
            {arrowPoint && (
              <AdvancedMarker
                position={arrowPoint}
                anchorLeft="-50%"
                anchorTop="-50%"
                zIndex={280}
              >
                <div
                  className="pointer-events-none w-8 h-8 rounded-full bg-[#007AFF] border-[2.5px] border-white flex items-center justify-center shadow-[0_6px_16px_rgba(0,122,255,0.48)]"
                  style={{ transform: `rotate(${bearingDeg}deg)` }}
                >
                  <svg
                    width="15"
                    height="15"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="#FFFFFF"
                    strokeWidth="2.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M12 19V5" />
                    <path d="M5 12l7-7 7 7" />
                  </svg>
                </div>
              </AdvancedMarker>
            )}

            {/* All Added Children Live Draggable Drop-Pin Markers with Real Isolated Wristband Image */}
            {renderedChildren.map((child) => {
              const style = BAND_STYLE_MAP[child.styleId] || BAND_STYLE_MAP.midnight;
              const ringColor = child.isAlertActive
                ? '#FF3B30'
                : child.isSelected
                ? '#007AFF'
                : '#FFFFFF';
              const canDragChild = Boolean(onMoveChildToLocation);

              return (
                <AdvancedMarker
                  key={child.bandId}
                  position={child.displayPos}
                  anchorLeft="-50%"
                  anchorTop="-68%"
                  zIndex={child.isSelected ? 320 : 290}
                  draggable={canDragChild}
                  onDragEnd={(e) => {
                    if (e.latLng && onMoveChildToLocation) {
                      onMoveChildToLocation(child.bandId, e.latLng.lat(), e.latLng.lng());
                    }
                  }}
                  onClick={
                    onSelectChild ? () => onSelectChild(child.bandId) : undefined
                  }
                >
                  <div
                    className={`flex flex-col items-center transition-transform ${
                      canDragChild
                        ? 'cursor-grab active:cursor-grabbing hover:scale-105'
                        : onSelectChild
                        ? 'cursor-pointer hover:scale-105'
                        : 'pointer-events-none'
                    }`}
                    style={
                      child.pixelOffset.x !== 0 || child.pixelOffset.y !== 0
                        ? {
                            transform: `translate(${child.pixelOffset.x}px, ${child.pixelOffset.y}px)`,
                          }
                        : undefined
                    }
                  >
                    <div className="relative flex items-center justify-center">
                      <span
                        className={`absolute inset-[-6px] rounded-full ${
                          child.isAlertActive
                            ? 'ios-child-alert-pulse bg-[#FF3B30]/45'
                            : 'ios-child-safe-pulse bg-[#34C759]/30'
                        }`}
                      />
                      <div
                        className="relative w-12 h-12 rounded-full bg-white flex items-center justify-center p-1.5 shadow-[0_8px_24px_rgba(0,0,0,0.22)]"
                        style={{
                          border: `3px solid ${ringColor}`,
                        }}
                      >
                        <img
                          src={style.imageUrl}
                          alt={child.childName}
                          referrerPolicy="no-referrer"
                          draggable={false}
                          className="w-full h-full object-contain mix-blend-multiply select-none"
                        />
                        <span
                          className={`absolute -top-0.5 -right-0.5 w-3.5 h-3.5 rounded-full border-2 border-white ${
                            child.isAlertActive ? 'bg-[#FF3B30]' : 'bg-[#34C759]'
                          }`}
                        />
                      </div>
                    </div>
                    {/* Crisp drop-pin pointer tail */}
                    <div
                      className="w-0 h-0 -mt-0.5 border-l-[6px] border-l-transparent border-r-[6px] border-r-transparent border-t-[7px] drop-shadow-[0_2px_3px_rgba(0,0,0,0.18)]"
                      style={{ borderTopColor: ringColor }}
                    />
                    <span
                      className={`mt-1 px-2.5 py-0.5 rounded-full bg-white/95 text-[11px] font-bold whitespace-nowrap shadow-[0_4px_14px_rgba(0,0,0,0.16)] border ${
                        child.isAlertActive
                          ? 'text-[#FF3B30] border-[#FF3B30]/30'
                          : child.isSelected
                          ? 'text-[#007AFF] border-[#007AFF]/25'
                          : 'text-[#1D1D1F] border-black/5'
                      }`}
                    >
                      {child.childName}
                    </span>
                  </div>
                </AdvancedMarker>
              );
            })}
          </GoogleMap>
        </APIProvider>
      </div>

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
                اتجه {arabicDirection} نحو طفلك —{' '}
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
              <span>تم الوصول</span>
            </button>
          )}
        </div>
      )}

      {/* Strictly Edge-Aligned Compact Side Control Rail (Flush Left on Mobile & Desktop — NEVER middle of screen!) */}
      <div
        dir="ltr"
        className="no-print fixed left-2.5 sm:left-4 top-20 z-[1140] flex flex-col items-start gap-2"
      >
        {/* 1. Live GPS / Recenter */}
        <button
          type="button"
          onClick={handleRecenter}
          title="توسيط وموقعي الحقيقي"
          aria-label="توسيط وموقعي الحقيقي"
          className="ios-glass w-10 h-10 rounded-full flex items-center justify-center text-[#007AFF] hover:bg-white transition-transform active:scale-95"
        >
          {isLocatingGps ? (
            <Loader2 className="w-[18px] h-[18px] animate-spin" strokeWidth={2.2} />
          ) : (
            <LocateFixed className="w-[18px] h-[18px]" strokeWidth={1.95} />
          )}
        </button>

        {/* 2. Pin Exact Standing Location Toggle (Compact Icon with Green Locked Indicator Dot) */}
        {onSetManualLocation && (
          <button
            type="button"
            onClick={() => {
              setPlacingGate(false);
              setLayersOpen(false);
              setPickingMyLocation((prev) => !prev);
            }}
            title={isLocationPinned ? 'الموقع مثبّت • تعديل الدبوس' : 'تثبيت موقعي بالدبوس'}
            aria-label="تثبيت موقعي بالدبوس"
            aria-pressed={pickingMyLocation}
            className={`relative w-10 h-10 rounded-full flex items-center justify-center transition-all active:scale-95 ${
              pickingMyLocation
                ? 'bg-[#007AFF] text-white shadow-[0_6px_18px_rgba(0,122,255,0.42)]'
                : isLocationPinned
                ? 'ios-glass text-[#007AFF] hover:bg-white'
                : 'bg-[#007AFF] text-white shadow-[0_6px_18px_rgba(0,122,255,0.36)]'
            }`}
          >
            <MapPin className="w-[18px] h-[18px]" strokeWidth={2.1} />
            {isLocationPinned && !pickingMyLocation && (
              <span className="absolute -top-0.5 -right-0.5 w-3 h-3 rounded-full bg-[#34C759] border-2 border-white" />
            )}
          </button>
        )}

        {/* 3. Apple Maps Layers & Options Button (Opens compact side popover cleanly without cluttering phone screen) */}
        <div className="relative">
          <button
            type="button"
            onClick={() => setLayersOpen((prev) => !prev)}
            title="طبقات وإعدادات الخريطة"
            aria-label="طبقات وإعدادات الخريطة"
            aria-expanded={layersOpen}
            className={`w-10 h-10 rounded-full flex items-center justify-center transition-all active:scale-95 ${
              layersOpen || hideLandmarks || is3DView || mapTypeId !== 'roadmap'
                ? 'bg-[#1D1D1F] text-white shadow-[0_6px_18px_rgba(0,0,0,0.22)]'
                : 'ios-glass text-[#1D1D1F] hover:bg-white'
            }`}
          >
            <Layers className="w-[18px] h-[18px]" strokeWidth={1.95} />
          </button>

          {layersOpen && (
            <div
              dir="rtl"
              className="absolute left-12 top-0 w-52 ios-glass rounded-3xl p-3 shadow-[0_14px_40px_rgba(0,0,0,0.16)] space-y-2.5 z-[1180]"
            >
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold text-[#1D1D1F]">خيارات الخريطة</span>
                <button
                  type="button"
                  onClick={() => setLayersOpen(false)}
                  aria-label="إغلاق"
                  className="w-6 h-6 rounded-full bg-black/5 text-[#6E6E73] flex items-center justify-center"
                >
                  <X className="w-3.5 h-3.5" strokeWidth={2.2} />
                </button>
              </div>

              {/* Map Type Segmented Switcher */}
              <div className="grid grid-cols-3 gap-1 p-1 rounded-2xl bg-black/5">
                <button
                  type="button"
                  onClick={() => setMapTypeId('roadmap')}
                  className={`py-1.5 rounded-xl text-[10px] font-bold flex flex-col items-center gap-0.5 transition-all ${
                    mapTypeId === 'roadmap'
                      ? 'bg-white text-[#007AFF] shadow-sm'
                      : 'text-[#6E6E73]'
                  }`}
                >
                  <MapIcon className="w-3.5 h-3.5" strokeWidth={2} />
                  <span>خريطة</span>
                </button>
                <button
                  type="button"
                  onClick={() => setMapTypeId('hybrid')}
                  className={`py-1.5 rounded-xl text-[10px] font-bold flex flex-col items-center gap-0.5 transition-all ${
                    mapTypeId === 'hybrid'
                      ? 'bg-white text-[#007AFF] shadow-sm'
                      : 'text-[#6E6E73]'
                  }`}
                >
                  <Satellite className="w-3.5 h-3.5" strokeWidth={2} />
                  <span>قمر صناعي</span>
                </button>
                <button
                  type="button"
                  onClick={() => setMapTypeId('terrain')}
                  className={`py-1.5 rounded-xl text-[10px] font-bold flex flex-col items-center gap-0.5 transition-all ${
                    mapTypeId === 'terrain'
                      ? 'bg-white text-[#007AFF] shadow-sm'
                      : 'text-[#6E6E73]'
                  }`}
                >
                  <Mountain className="w-3.5 h-3.5" strokeWidth={2} />
                  <span>تضاريس</span>
                </button>
              </div>

              <div className="space-y-1.5 pt-1 border-t border-black/6">
                <button
                  type="button"
                  onClick={() => setHideLandmarks((prev) => !prev)}
                  className={`w-full px-2.5 py-2 rounded-2xl text-[11px] font-bold flex items-center justify-between transition-colors ${
                    hideLandmarks
                      ? 'bg-[#1D1D1F] text-white'
                      : 'bg-white/75 text-[#1D1D1F] hover:bg-white'
                  }`}
                >
                  <span className="flex items-center gap-1.5">
                    {hideLandmarks ? (
                      <Eye className="w-3.5 h-3.5" strokeWidth={2} />
                    ) : (
                      <EyeOff className="w-3.5 h-3.5 text-[#6E6E73]" strokeWidth={2} />
                    )}
                    <span>{hideLandmarks ? 'إظهار المعالم' : 'إخفاء المعالم'}</span>
                  </span>
                  <Landmark className="w-3.5 h-3.5 opacity-70" strokeWidth={2} />
                </button>

                <button
                  type="button"
                  onClick={() => setIs3DView((prev) => !prev)}
                  className={`w-full px-2.5 py-2 rounded-2xl text-[11px] font-bold flex items-center justify-between transition-colors ${
                    is3DView
                      ? 'bg-[#007AFF] text-white'
                      : 'bg-white/75 text-[#1D1D1F] hover:bg-white'
                  }`}
                >
                  <span>عرض ثلاثي الأبعاد 3D</span>
                  <Box className="w-3.5 h-3.5" strokeWidth={2} />
                </button>

                {onCalibrateNow && (
                  <button
                    type="button"
                    onClick={() => {
                      setLayersOpen(false);
                      handleCalibrateAndCenter();
                    }}
                    className="w-full px-2.5 py-2 rounded-2xl bg-white/75 hover:bg-white text-[#1E8E3E] text-[11px] font-bold flex items-center justify-between"
                  >
                    <span>مطابقة الموقع (0 م)</span>
                    <Crosshair className="w-3.5 h-3.5" strokeWidth={2} />
                  </button>
                )}

                {canAddGate && onAddExitGate && (
                  <button
                    type="button"
                    onClick={() => {
                      setLayersOpen(false);
                      setPickingMyLocation(false);
                      setPlacingGate((prev) => !prev);
                    }}
                    className={`w-full px-2.5 py-2 rounded-2xl text-[11px] font-bold flex items-center justify-between transition-colors ${
                      placingGate
                        ? 'bg-[#FF9500] text-white'
                        : 'bg-white/75 text-[#1D1D1F] hover:bg-white'
                    }`}
                  >
                    <span>تحديد بوابة خروج</span>
                    <DoorOpen className="w-3.5 h-3.5 text-[#FF9500]" strokeWidth={2} />
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        {/* 4. Directional Movement Pad Toggle (Move Child or Parent) */}
        {(onMoveParentDirection || onMoveChildDirection) && (
          <button
            type="button"
            onClick={() => {
              setPlacingGate(false);
              setPickingMyLocation(false);
              setLayersOpen(false);
              setNavPadOpen((prev) => !prev);
            }}
            title="تحريك الطفل أو الأب بالاتجاهات"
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

        {/* 5. Zoom Controls (Desktop / Tablet only; phones use native pinch-to-zoom) */}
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

      {/* Clean Floating Safe-Zone & Explicit Walking Sensor Toggle Pill (Only when an active child exists & Pin Bar is closed) */}
      {!pickingMyLocation && hasActiveChild && parentPos && (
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
                  title={
                    walkingSensorEnabled
                      ? 'إيقاف حساس المشي وتثبيت الموقع'
                      : 'تفعيل حساس المشي الحقيقي (بعد 3 خطوات منتظمة)'
                  }
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold tabular-nums whitespace-nowrap transition-all active:scale-95 ${
                    walkingSensorEnabled
                      ? 'bg-[#007AFF] text-white shadow-[0_4px_12px_rgba(0,122,255,0.3)]'
                      : 'bg-black/6 hover:bg-black/10 text-[#6E6E73]'
                  }`}
                >
                  <Footprints className="w-3.5 h-3.5 shrink-0" strokeWidth={2.2} />
                  <span>
                    {walkingSensorEnabled
                      ? stepCount === 0
                        ? 'المشي مفعّل'
                        : stepCount === 1
                        ? 'خطوة واحدة'
                        : stepCount === 2
                        ? 'خطوتان'
                        : stepCount <= 10
                        ? `${stepCount} خطوات`
                        : `${stepCount} خطوة`
                      : motionPermNeeded
                      ? 'تفعيل المشي'
                      : 'المشي متوقف'}
                  </span>
                </button>
              </>
            )}

            <span className="hidden sm:inline-block w-1 h-1 rounded-full bg-[#C7C7CC]" />
            <span
              className={`hidden sm:inline tabular-nums whitespace-nowrap ${
                isLocationPinned || parentPos.accuracy <= 10
                  ? 'text-[#1E8E3E]'
                  : isHighAccuracy(parentPos)
                  ? 'text-[#007AFF]'
                  : 'text-[#6E6E73]'
              }`}
            >
              {isLocationPinned
                ? 'موقع مثبّت 100%'
                : parentPos.accuracy <= 10
                ? `GPS فائق ${Math.max(1, Math.round(parentPos.accuracy))} م`
                : isHighAccuracy(parentPos)
                ? `ثبات ذكي (${Math.round(parentPos.accuracy)} م)`
                : 'ثبات داخلي (مثبّت)'}
            </span>
          </div>
        </div>
      )}

      {/* Floating Directional Movement Pad (Move Child away to test Meter Alert OR Move Parent toward Child) */}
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
                    {distanceMeters < 1
                      ? `آمن (0 م / ${safeRadiusMeters} م)`
                      : `${formatDistanceArabic(distanceMeters)} / الحد ${safeRadiusMeters} م`}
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

          {/* Child / Parent Toggle */}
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

          {/* Live Safe Distance Progress Bar */}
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

          {/* 4-Way Compass D-Pad (each press moves 1.5m accurately) */}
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
              title="شمال (1.5 م)"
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
              title="غرب (1.5 م)"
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
              title={
                navTarget === 'child' ? 'إرجاع الطفل لمكاني (0 م)' : 'التحرك تلقائياً نحو الطفل'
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
              title="شرق (1.5 م)"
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
              title="جنوب (1.5 م)"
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
                إرجاع الطفل عند الدبوس (0 م)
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
                title="تصفير المسافة والعودة للدبوس"
                aria-label="تصفير المسافة والعودة للدبوس"
                className="w-8 h-8 rounded-full bg-black/5 hover:bg-black/10 text-[#1D1D1F] flex items-center justify-center shrink-0 transition-transform active:scale-95"
              >
                <RotateCcw className="w-3.5 h-3.5" strokeWidth={2.2} />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Interactive Center Drop-Pin Crosshair & Compact Bottom Pin + Search Bar */}
      {pickingMyLocation && onSetManualLocation && (
        <>
          {/* Center Drop Pin hovering directly over exact map center */}
          <div className="no-print pointer-events-none fixed inset-0 z-[1120] flex items-center justify-center">
            <div className="relative flex flex-col items-center -translate-y-6">
              <div className="px-3 py-1 rounded-full bg-[#1D1D1F] text-white text-[11px] font-bold shadow-[0_6px_18px_rgba(0,0,0,0.28)] mb-1.5 whitespace-nowrap">
                موقعك هنا
              </div>
              <div className="w-11 h-11 rounded-full bg-[#007AFF] border-[3.5px] border-white text-white flex items-center justify-center shadow-[0_10px_28px_rgba(0,122,255,0.5)]">
                <MapPin className="w-5 h-5 fill-white/25" strokeWidth={2.4} />
              </div>
              <div className="w-0.5 h-4 bg-[#007AFF] -mt-0.5 shadow-sm" />
              <div className="w-3 h-3 rounded-full bg-[#007AFF]/35 border-2 border-[#007AFF] flex items-center justify-center">
                <div className="w-1.5 h-1.5 rounded-full bg-[#007AFF]" />
              </div>
            </div>
          </div>

          {/* Compact Bottom Pin & Place Search Card (Zero overlap with dock, FAB, or top icons!) */}
          <div
            dir="rtl"
            className={`no-print fixed ${
              bottomBarOffsetClass || 'bottom-[96px] sm:bottom-[116px]'
            } left-1/2 -translate-x-1/2 z-[1190] w-[calc(100vw-1.5rem)] max-w-md ios-glass rounded-[28px] p-3.5 shadow-[0_16px_44px_rgba(0,0,0,0.18)] border border-[#007AFF]/20 space-y-2.5`}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <div className="w-7 h-7 rounded-full bg-[#007AFF]/12 text-[#007AFF] flex items-center justify-center shrink-0">
                  <MapPin className="w-3.5 h-3.5" strokeWidth={2.3} />
                </div>
                <p className="text-xs font-bold text-[#1D1D1F] truncate">
                  ابحث عن مكانك أو حرّك الدبوس وثبّت
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPickingMyLocation(false)}
                aria-label="إغلاق"
                className="w-7 h-7 rounded-full bg-black/5 hover:bg-black/10 text-[#6E6E73] flex items-center justify-center shrink-0"
              >
                <X className="w-3.5 h-3.5" strokeWidth={2.2} />
              </button>
            </div>

            {/* Instant Arabic Place / Building Search */}
            <form onSubmit={handleSearchPlace} className="flex items-center gap-1.5">
              <div className="relative flex-1 min-w-0">
                <Search className="w-3.5 h-3.5 text-[#86868B] absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="ابحث عن جامعتك أو منطقتك أو شارعك..."
                  className="w-full h-9 pr-8 pl-3 rounded-full bg-white/90 border border-black/10 text-xs text-[#1D1D1F] placeholder:text-[#86868B] focus:outline-none focus:border-[#007AFF]"
                />
              </div>
              <button
                type="submit"
                disabled={isSearchingPlace || !searchQuery.trim()}
                className="h-9 px-3.5 rounded-full bg-[#1D1D1F] hover:bg-black text-white text-[11px] font-bold shrink-0 disabled:opacity-45 flex items-center gap-1 transition-transform active:scale-95"
              >
                {isSearchingPlace ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <span>بحث</span>
                )}
              </button>
            </form>

            {searchFeedback && (
              <p className="text-[11px] font-semibold text-[#FF3B30] px-1">{searchFeedback}</p>
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleConfirmCenterPin}
                className="flex-1 py-2.5 px-3.5 rounded-full bg-[#007AFF] hover:bg-[#0066D6] text-white text-xs font-bold flex items-center justify-center gap-1.5 shadow-[0_8px_20px_rgba(0,122,255,0.34)] transition-transform active:scale-95"
              >
                <CheckCircle2 className="w-4 h-4" strokeWidth={2.2} />
                <span>تثبيت الموقع هنا</span>
              </button>

              {onRefreshGps && (
                <button
                  type="button"
                  onClick={() => void handleLocateLiveGpsNow(true)}
                  disabled={isLocatingGps}
                  className="py-2.5 px-3 rounded-full bg-white hover:bg-[#F2F2F7] border border-black/10 text-[#007AFF] text-[11px] font-bold whitespace-nowrap flex items-center gap-1 transition-transform active:scale-95 disabled:opacity-60"
                >
                  {isLocatingGps ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <LocateFixed className="w-3.5 h-3.5" strokeWidth={2.2} />
                  )}
                  <span>موقعي GPS</span>
                </button>
              )}
            </div>
          </div>
        </>
      )}

      {placingGate && (
        <div className="no-print fixed top-16 left-1/2 -translate-x-1/2 z-[1100] ios-glass rounded-full px-4 py-1.5 text-xs font-semibold text-[#FF9500]">
          اضغط على موقع البوابة في الخريطة
        </div>
      )}
    </div>
  );
};
