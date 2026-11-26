import mqtt, { MqttClient } from 'mqtt';
import { BandSession, CalibrationState, ExitGatePoint, GpsPoint } from '../types/safestep';

const BROKER_URLS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
];

const TOPIC_PREFIX = 'safestep/v2/band';
const BROADCAST_CHANNEL_NAME = 'safestep_realtime_channel_v2';

export type MqttConnectionStatus = 'connecting' | 'connected' | 'offline';

export interface BandMetaPayload {
  bandId: string;
  childName: string;
  styleId: BandSession['styleId'];
  returnPin: string;
  safeRadiusMeters: number;
  createdAt: number;
  status: BandSession['status'];
  returnedAt?: number;
  exitGates: ExitGatePoint[];
}

export interface TamperPayload {
  active: boolean;
  ts: number;
}

export interface SyncCallbacks {
  onStatusChange?: (status: MqttConnectionStatus) => void;
  onMeta?: (bandId: string, meta: BandMetaPayload) => void;
  onChildPos?: (bandId: string, pos: GpsPoint, fromSelf: boolean) => void;
  onParentPos?: (bandId: string, pos: GpsPoint, fromSelf: boolean) => void;
  onTamper?: (bandId: string, tamper: TamperPayload) => void;
  onCalibration?: (bandId: string, calibration: CalibrationState, fromSelf: boolean) => void;
}

type TopicKind = 'meta' | 'child' | 'parent' | 'tamper' | 'calibration';

export class SafeStepRealtimeSync {
  private client: MqttClient | null = null;
  private brokerIndex = 0;
  private subscribedBands = new Set<string>();
  private callbacks: SyncCallbacks = {};
  private channel: BroadcastChannel | null = null;
  private disposed = false;
  private status: MqttConnectionStatus = 'connecting';
  public readonly senderId = `dev_${Math.random().toString(16).slice(2, 10)}`;

  constructor(callbacks: SyncCallbacks) {
    this.callbacks = callbacks;

    if (typeof BroadcastChannel !== 'undefined') {
      this.channel = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
      this.channel.onmessage = (event) => {
        const msg = event.data as {
          kind: TopicKind;
          bandId: string;
          senderId?: string;
          payload: unknown;
        };
        if (!msg || !msg.bandId) return;
        this.dispatchMessage(msg.bandId, msg.kind, msg.payload, msg.senderId === this.senderId);
      };
    }

    this.connectNextBroker();
  }

  private setStatus(next: MqttConnectionStatus) {
    if (this.status === next) return;
    this.status = next;
    this.callbacks.onStatusChange?.(next);
  }

  private connectNextBroker() {
    if (this.disposed) return;
    const url = BROKER_URLS[this.brokerIndex % BROKER_URLS.length];
    this.setStatus('connecting');

    if (this.client) {
      try {
        this.client.removeAllListeners();
        this.client.end(true);
      } catch {
        // Ignore
      }
    }

    const clientId = `ss_${Math.random().toString(16).slice(2, 10)}`;
    const client = mqtt.connect(url, {
      clientId,
      clean: true,
      connectTimeout: 6000,
      reconnectPeriod: 4000,
      keepalive: 30,
    });

    this.client = client;

    client.on('connect', () => {
      if (this.disposed) return;
      this.setStatus('connected');
      this.subscribedBands.forEach((bandId) => {
        client.subscribe(`${TOPIC_PREFIX}/${bandId}/#`, { qos: 1 });
      });
    });

    client.on('reconnect', () => {
      if (this.disposed) return;
      this.setStatus('connecting');
    });

    client.on('error', () => {
      if (this.disposed) return;
      this.brokerIndex += 1;
      if (this.brokerIndex < BROKER_URLS.length * 2) {
        this.connectNextBroker();
      } else {
        this.setStatus('offline');
      }
    });

    client.on('offline', () => {
      if (this.disposed) return;
      this.setStatus('offline');
    });

    client.on('message', (topic, message) => {
      if (this.disposed) return;
      const parts = topic.split('/');
      if (parts.length < 5) return;
      const bandId = parts[3];
      const kind = parts[4] as TopicKind;
      try {
        const parsed = JSON.parse(message.toString()) as {
          _senderId?: string;
          data?: unknown;
        };
        const isWrapped = parsed && typeof parsed === 'object' && 'data' in parsed;
        const fromSelf = isWrapped ? parsed._senderId === this.senderId : false;
        const inner = isWrapped ? parsed.data : parsed;
        this.dispatchMessage(bandId, kind, inner, fromSelf);
      } catch {
        // Ignore malformed payloads
      }
    });
  }

  private dispatchMessage(
    bandId: string,
    kind: TopicKind,
    payload: unknown,
    fromSelf: boolean
  ) {
    if (kind === 'meta') {
      this.callbacks.onMeta?.(bandId, payload as BandMetaPayload);
    } else if (kind === 'child') {
      this.callbacks.onChildPos?.(bandId, payload as GpsPoint, fromSelf);
    } else if (kind === 'parent') {
      this.callbacks.onParentPos?.(bandId, payload as GpsPoint, fromSelf);
    } else if (kind === 'tamper') {
      this.callbacks.onTamper?.(bandId, payload as TamperPayload);
    } else if (kind === 'calibration') {
      this.callbacks.onCalibration?.(bandId, payload as CalibrationState, fromSelf);
    }
  }

  public subscribeBand(bandId: string) {
    if (!bandId || this.subscribedBands.has(bandId)) return;
    this.subscribedBands.add(bandId);
    if (this.client && this.client.connected) {
      this.client.subscribe(`${TOPIC_PREFIX}/${bandId}/#`, { qos: 1 });
    }
  }

  private publish(bandId: string, kind: TopicKind, payload: unknown) {
    if (this.channel) {
      try {
        this.channel.postMessage({ kind, bandId, senderId: this.senderId, payload });
      } catch {
        // Ignore
      }
    }
    if (this.client && this.client.connected) {
      this.client.publish(
        `${TOPIC_PREFIX}/${bandId}/${kind}`,
        JSON.stringify({ _senderId: this.senderId, data: payload }),
        { qos: 1, retain: true }
      );
    }
  }

  public publishMeta(session: BandSession) {
    const meta: BandMetaPayload = {
      bandId: session.bandId,
      childName: session.childName,
      styleId: session.styleId,
      returnPin: session.returnPin,
      safeRadiusMeters: session.safeRadiusMeters,
      createdAt: session.createdAt,
      status: session.status,
      returnedAt: session.returnedAt,
      exitGates: session.exitGates,
    };
    this.publish(session.bandId, 'meta', meta);
  }

  public publishChildPos(bandId: string, pos: GpsPoint) {
    this.publish(bandId, 'child', pos);
  }

  public publishParentPos(bandId: string, pos: GpsPoint) {
    this.publish(bandId, 'parent', pos);
  }

  public publishTamper(bandId: string, active: boolean) {
    this.publish(bandId, 'tamper', { active, ts: Date.now() } satisfies TamperPayload);
  }

  public publishCalibration(bandId: string, calibration: CalibrationState) {
    this.publish(bandId, 'calibration', calibration);
  }

  public destroy() {
    this.disposed = true;
    if (this.channel) {
      this.channel.close();
      this.channel = null;
    }
    if (this.client) {
      try {
        this.client.end(true);
      } catch {
        // Ignore
      }
      this.client = null;
    }
  }
}
