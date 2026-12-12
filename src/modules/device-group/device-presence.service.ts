import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Peer, PeerStatus } from '../../common/entities/peer.entity';
import { DeviceTombstone } from './entities/device-tombstone.entity';
import { isolatedDeviceUuid } from '../../common/utils/device-identity.util';
import { normalizeDeviceUuid } from '../../common/utils/device-uuid.util';
import {
  HbbsPeerSnapshot,
  HbbsPeerSnapshotEntry,
  ServerManagementService,
} from '../server-management/server-management.service';

export type DevicePresenceAnomaly =
  'hbbs_online_console_offline' | 'console_online_hbbs_offline';

export interface DevicePresenceView {
  /** Whether hbbs currently has a registry entry for this device. */
  registered: boolean;
  /** Registration freshness reported by hbbs (30 second window). */
  online: boolean;
  ip: string;
  address: string | null;
  last_registration_age_seconds: number | null;
  banned: boolean;
  /**
   * Presence disagreement between the two independent sources. Console
   * heartbeat state remains authoritative for `is_online`.
   */
  anomaly: DevicePresenceAnomaly | null;
}

export interface DevicePresenceMismatch {
  count: number;
  device_ids: string[];
  /**
   * Present only for `hbbs_only`: ids that match a deleted-device tombstone.
   * The mismatch is still counted, but the deletion explains it and the
   * operator can restore the device instead of debugging the network.
   */
  tombstoned?: {
    count: number;
    device_ids: string[];
    /** Subset of `device_ids` whose tombstone recorded a protocol ban. */
    banned_device_ids: string[];
  };
}

export interface DevicePresenceReport {
  available: boolean;
  reason?: 'not_configured' | 'upstream_error';
  checked_at: string;
  hbbs: { registered: number; online: number };
  console: { total: number; online: number };
  mismatches: {
    /** Registered at hbbs, but no Console heartbeat for an active device. */
    hbbs_online_console_offline: DevicePresenceMismatch;
    /** Sent a Console heartbeat, but is not currently registered at hbbs. */
    console_online_hbbs_offline: DevicePresenceMismatch;
    /** Online at hbbs but absent from the Console inventory entirely. */
    hbbs_only: DevicePresenceMismatch;
  };
  anomaly_count: number;
}

export interface DevicePresenceEnrichment {
  available: boolean;
  reason?: 'not_configured' | 'upstream_error';
  checked_at: string;
  /** Lowercased hostname of the managed hbbs server supplying this presence data. */
  sourceHost?: string;
  /** Presence views keyed by the Console peer UUID. */
  byUuid: Map<string, DevicePresenceView>;
  /** Present only when the caller asked for a deployment-wide comparison. */
  report?: DevicePresenceReport;
}

type PresencePeer = Pick<Peer, 'uuid' | 'id' | 'status' | 'lastHeartbeat'>;

interface PeerIndex {
  /**
   * Legacy rows: the client UUID scoped by RustDesk ID. The ID is part of the
   * key because clones share one UUID, so a UUID-only lookup could attach the
   * other clone's registration to a legacy row.
   */
  byUuidAndId: Map<string, HbbsPeerSnapshotEntry>;
  /**
   * Clone-isolation keys derived from the client UUID and RustDesk ID. Indexing
   * the derived key keeps the match exact, so a shared RustDesk ID can never
   * attach another device's registration.
   */
  byIsolatedUuid: Map<string, HbbsPeerSnapshotEntry>;
}

function identityKey(uuid: string, id: string): string {
  return `${uuid}\u0000${id}`;
}

function sortIds(ids: Iterable<string>): string[] {
  return [...ids].sort((a, b) => a.localeCompare(b));
}

/**
 * Compares the hbbs peer registry with the heartbeat-backed Console inventory.
 *
 * The two sources are deliberately kept independent: hbbs knows who is
 * registered for remote connections, while Console knows which clients reached
 * the API. This service only enriches listings and reports disagreements; it
 * never rewrites `is_online` or creates/deletes devices.
 */
@Injectable()
export class DevicePresenceService {
  constructor(
    @InjectRepository(Peer)
    private readonly peerRepository: Repository<Peer>,
    @InjectRepository(DeviceTombstone)
    private readonly tombstoneRepository: Repository<DeviceTombstone>,
    private readonly serverManagement: ServerManagementService,
  ) {}

  async enrich(
    peers: PresencePeer[],
    onlineAfter: Date,
    includeReport = false,
  ): Promise<DevicePresenceEnrichment> {
    const snapshot = await this.serverManagement.getPeerSnapshot();
    if (!snapshot.available)
      return {
        available: false,
        reason: snapshot.reason,
        checked_at: snapshot.checked_at,
        byUuid: new Map(),
      };

    const index = this.index(snapshot);
    const byUuid = new Map<string, DevicePresenceView>();
    for (const peer of peers)
      byUuid.set(
        peer.uuid,
        this.viewFor(peer, this.match(peer, index), onlineAfter),
      );

    return {
      available: true,
      checked_at: snapshot.checked_at,
      ...(snapshot.sourceHost ? { sourceHost: snapshot.sourceHost } : {}),
      byUuid,
      ...(includeReport
        ? { report: await this.buildReport(snapshot, onlineAfter) }
        : {}),
    };
  }

  private index(snapshot: HbbsPeerSnapshot): PeerIndex {
    const byUuidAndId = new Map<string, HbbsPeerSnapshotEntry>();
    const byIsolatedUuid = new Map<string, HbbsPeerSnapshotEntry>();
    for (const peer of snapshot.peers) {
      // hbbs reports the client UUID as standard base64: it re-encodes the
      // raw UUID bytes with standard base64 in `/v1/peers`, and desktop
      // clients send the base64 of the UUID text. Console stores the
      // canonical UUID text, so normalise the hbbs value before comparing.
      // Indexing the raw text as well keeps pre-migration rows working.
      if (!peer.uuid) continue;
      const canonical = normalizeDeviceUuid(peer.uuid);
      byUuidAndId.set(identityKey(canonical, peer.id), peer);
      if (canonical !== peer.uuid)
        byUuidAndId.set(identityKey(peer.uuid, peer.id), peer);
      byIsolatedUuid.set(isolatedDeviceUuid(peer.uuid, peer.id), peer);
    }
    return { byUuidAndId, byIsolatedUuid };
  }

  private match(
    peer: PresencePeer,
    index: PeerIndex,
  ): HbbsPeerSnapshotEntry | undefined {
    // Both keys are exact. Legacy rows match on UUID + ID because clones share
    // one UUID; clone-isolated rows match on the key derived from UUID + ID.
    // There is no ambiguous ID or UUID fallback, so neither a duplicate ID nor
    // a shared clone UUID can receive the other device's registration.
    return (
      index.byUuidAndId.get(identityKey(peer.uuid, peer.id)) ??
      index.byIsolatedUuid.get(peer.uuid)
    );
  }

  private viewFor(
    peer: PresencePeer,
    entry: HbbsPeerSnapshotEntry | undefined,
    onlineAfter: Date,
  ): DevicePresenceView {
    const consoleOnline =
      peer.lastHeartbeat !== null && peer.lastHeartbeat > onlineAfter;
    const hbbsOnline = entry?.online === true;
    // Disabled devices are intentionally kept out of the admission layer, so
    // their absence from hbbs is not an anomaly.
    const anomaly =
      peer.status === PeerStatus.ACTIVE
        ? hbbsOnline && !consoleOnline
          ? 'hbbs_online_console_offline'
          : consoleOnline && !hbbsOnline
            ? 'console_online_hbbs_offline'
            : null
        : null;
    return {
      registered: entry !== undefined,
      online: hbbsOnline,
      ip: entry?.ip ?? '',
      address: entry?.address ?? null,
      last_registration_age_seconds:
        entry?.last_registration_age_seconds ?? null,
      banned: entry?.banned === true,
      anomaly,
    };
  }

  private async buildReport(
    snapshot: HbbsPeerSnapshot,
    onlineAfter: Date,
  ): Promise<DevicePresenceReport> {
    const peers = await this.peerRepository.find({
      select: ['uuid', 'id', 'status', 'lastHeartbeat'],
    });
    const tombstones = await this.tombstoneRepository.find({
      select: ['uuid', 'deviceId', 'banned'],
    });
    // Use the same exact matching as the per-device views so clone isolation
    // (derived Console key) does not show up as a false mismatch.
    const index = this.index(snapshot);
    const tombstoneByUuid = new Map(
      tombstones.map((tombstone) => [tombstone.uuid, tombstone]),
    );
    // Legacy tombstones must be scoped to the ID they were written for:
    // a UUID-only match would mark a different clone or a replacement machine
    // that reused the freed ID as deleted.
    const tombstoneByIdentity = new Map(
      tombstones.map((tombstone) => [
        identityKey(tombstone.uuid, tombstone.deviceId),
        tombstone,
      ]),
    );
    const findTombstone = (entry: HbbsPeerSnapshotEntry) => {
      if (!entry.uuid) return undefined;
      return (
        // Clone-isolation key derived from the hbbs UUID and ID.
        tombstoneByUuid.get(isolatedDeviceUuid(entry.uuid, entry.id)) ??
        // Raw client UUID written before UUID normalization.
        tombstoneByIdentity.get(identityKey(entry.uuid, entry.id)) ??
        // Canonical UUID written after normalization but before isolation.
        tombstoneByIdentity.get(
          identityKey(normalizeDeviceUuid(entry.uuid), entry.id),
        )
      );
    };
    const consoleOnline = new Set(
      peers
        .filter(
          (peer) =>
            peer.status === PeerStatus.ACTIVE &&
            peer.lastHeartbeat !== null &&
            peer.lastHeartbeat > onlineAfter,
        )
        .map((peer) => peer.uuid),
    );
    const matchedHbbsIds = new Set<string>();
    const hbbsOnlineConsoleOffline = new Set<string>();
    const consoleOnlineHbbsOffline = new Set<string>();

    for (const peer of peers) {
      const entry = this.match(peer, index);
      if (entry) matchedHbbsIds.add(entry.id);
      const isActive = peer.status === PeerStatus.ACTIVE;
      if (!isActive) continue;
      const hbbsOnline = entry?.online === true;
      if (hbbsOnline && !consoleOnline.has(peer.uuid))
        hbbsOnlineConsoleOffline.add(peer.id);
      else if (!hbbsOnline && consoleOnline.has(peer.uuid))
        consoleOnlineHbbsOffline.add(peer.id);
    }

    const hbbsOnline = snapshot.peers.filter((peer) => peer.online);
    const hbbsOnlyEntries = hbbsOnline.filter(
      (peer) => !matchedHbbsIds.has(peer.id),
    );
    const hbbsOnly = new Set(hbbsOnlyEntries.map((peer) => peer.id));
    const tombstonedOnline = hbbsOnlyEntries.filter(
      (peer) => findTombstone(peer) !== undefined,
    );
    const bannedTombstonedOnline = tombstonedOnline.filter(
      (peer) => findTombstone(peer)?.banned === true,
    );

    const hbbsMismatch = {
      count: hbbsOnlineConsoleOffline.size,
      device_ids: sortIds(hbbsOnlineConsoleOffline),
    };
    const consoleMismatch = {
      count: consoleOnlineHbbsOffline.size,
      device_ids: sortIds(consoleOnlineHbbsOffline),
    };
    const hbbsOnlyMismatch: DevicePresenceMismatch = {
      count: hbbsOnly.size,
      device_ids: sortIds(hbbsOnly),
      ...(tombstonedOnline.length > 0
        ? {
            tombstoned: {
              count: tombstonedOnline.length,
              device_ids: sortIds(tombstonedOnline.map((peer) => peer.id)),
              banned_device_ids: sortIds(
                bannedTombstonedOnline.map((peer) => peer.id),
              ),
            },
          }
        : {}),
    };

    return {
      available: true,
      checked_at: snapshot.checked_at,
      hbbs: {
        registered: snapshot.peers.length,
        online: hbbsOnline.length,
      },
      console: {
        total: peers.length,
        online: consoleOnline.size,
      },
      mismatches: {
        hbbs_online_console_offline: hbbsMismatch,
        console_online_hbbs_offline: consoleMismatch,
        hbbs_only: hbbsOnlyMismatch,
      },
      anomaly_count:
        hbbsMismatch.count + consoleMismatch.count + hbbsOnlyMismatch.count,
    };
  }
}
