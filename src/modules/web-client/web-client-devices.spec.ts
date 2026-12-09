jest.mock('uuid', () => ({ v4: () => '00000000-0000-4000-8000-000000000000' }));

import {
  BadRequestException,
  ForbiddenException,
  ServiceUnavailableException,
  ValidationPipe,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { Peer, PeerStatus, Sysinfo } from '../../common/entities';
import { DATABASE_ENTITIES } from '../../database/entities';
import { DeviceGroup } from '../device-group/entities/device-group.entity';
import { PeerService } from '../device-group/peer.service';
import type { PermissionScope } from '../rbac/services/rbac-authorization.service';
import { Strategy } from '../strategy/entities/strategy.entity';
import { User } from '../user/entities/user.entity';
import { WebClientDevicesDto } from './dto/web-client.dto';
import { WebClientController } from './web-client.controller';

describe('Web client device filtering, sorting, and device-groups API (SQLite)', () => {
  let dataSource: DataSource;
  let peerService: PeerService;

  beforeAll(async () => {
    dataSource = new DataSource({
      type: 'sqlite',
      database: ':memory:',
      entities: DATABASE_ENTITIES,
      synchronize: true,
    });
    await dataSource.initialize();

    await dataSource.getRepository(DeviceGroup).save([
      { guid: 'grp-prod', name: 'Prod_Alpha' },
      { guid: 'grp-lab', name: 'Beta Lab' },
      { guid: 'grp-other', name: 'Secret Ops' },
      { guid: 'grp-os', name: 'OS Matrix' },
    ]);
    await dataSource.getRepository(User).save([
      { guid: 'user-owner', username: 'alice' },
      { guid: 'user-other', username: 'bob' },
    ]);

    const recent = new Date(Date.now() - 10_000);
    const stale = new Date(Date.now() - 10 * 60_000);

    await dataSource.getRepository(Sysinfo).save([
      {
        uuid: 'u-1',
        hostname: 'office_win-01',
        username: 'CORP\\alice',
        os: 'Windows 11 Pro',
      },
      {
        uuid: 'u-2',
        hostname: 'linux-node-02',
        username: 'ops_bot',
        os: 'Ubuntu 24.04 Linux',
      },
      {
        uuid: 'u-3',
        hostname: 'mac-studio',
        username: 'design',
        os: 'macOS 15',
      },
      {
        uuid: 'u-disabled',
        hostname: 'office_win-disabled',
        username: 'CORP\\alice',
        os: 'Windows 11 Pro',
      },
      {
        uuid: 'u-dup-a',
        hostname: 'office_win-dup',
        username: 'CORP\\alice',
        os: 'Windows 11 Pro',
      },
      {
        uuid: 'u-dup-b',
        hostname: 'office_win-dup',
        username: 'CORP\\alice',
        os: 'Windows 11 Pro',
      },
      {
        uuid: 'u-other-group',
        hostname: 'office_win-secret',
        username: 'CORP\\alice',
        os: 'Windows 11 Pro',
      },
      {
        uuid: 'u-darwin',
        hostname: 'macbook-darwin',
        username: 'dev',
        os: 'Darwin 24.1.0',
      },
      {
        uuid: 'u-osx',
        hostname: 'imac-osx',
        username: 'dev',
        os: 'osx / OS X 10.15',
      },
      {
        uuid: 'u-ubuntu',
        hostname: 'ubuntu-node',
        username: 'ops',
        os: 'Ubuntu iostat 24.04',
      },
      {
        uuid: 'u-android-linux',
        hostname: 'pixel-phone',
        username: 'mobile',
        os: 'Android Linux 14',
      },
      {
        uuid: 'u-ios',
        hostname: 'ipad-pro',
        username: 'mobile',
        os: 'ios / iOS 18.1',
      },
    ]);

    await dataSource.getRepository(Peer).save([
      {
        uuid: 'u-1',
        id: '100100100',
        userGuid: 'user-owner',
        deviceGroupGuid: 'grp-prod',
        status: PeerStatus.ACTIVE,
        ver: 10503,
        modifiedAt: 1,
        lastHeartbeat: recent,
        note: '100% primary box',
      },
      {
        uuid: 'u-2',
        id: '200200200',
        userGuid: 'user-other',
        deviceGroupGuid: 'grp-prod',
        status: PeerStatus.ACTIVE,
        ver: 10503,
        modifiedAt: 1,
        lastHeartbeat: stale,
        note: 'rack-2',
      },
      {
        uuid: 'u-3',
        id: '300300300',
        userGuid: 'user-owner',
        deviceGroupGuid: 'grp-lab',
        status: PeerStatus.ACTIVE,
        ver: 10503,
        modifiedAt: 1,
        lastHeartbeat: null,
        note: 'studio',
      },
      {
        uuid: 'u-ungrouped',
        id: '400400400',
        userGuid: 'user-owner',
        deviceGroupGuid: null,
        status: PeerStatus.ACTIVE,
        ver: 10503,
        modifiedAt: 1,
        lastHeartbeat: recent,
        note: 'standalone',
      },
      {
        uuid: 'u-disabled',
        id: '500500500',
        userGuid: 'user-owner',
        deviceGroupGuid: 'grp-prod',
        status: PeerStatus.DISABLED,
        ver: 10503,
        modifiedAt: 1,
        lastHeartbeat: recent,
        note: 'disabled peer',
      },
      {
        uuid: 'u-dup-a',
        id: '600600600',
        userGuid: 'user-owner',
        deviceGroupGuid: 'grp-prod',
        status: PeerStatus.ACTIVE,
        ver: 10503,
        modifiedAt: 1,
        lastHeartbeat: recent,
        note: 'dup-a',
      },
      {
        uuid: 'u-dup-b',
        id: '600600600',
        userGuid: 'user-owner',
        deviceGroupGuid: 'grp-prod',
        status: PeerStatus.ACTIVE,
        ver: 10503,
        modifiedAt: 1,
        lastHeartbeat: recent,
        note: 'dup-b',
      },
      {
        uuid: 'u-other-group',
        id: '700700700',
        userGuid: 'user-other',
        deviceGroupGuid: 'grp-other',
        status: PeerStatus.ACTIVE,
        ver: 10503,
        modifiedAt: 1,
        lastHeartbeat: recent,
        note: 'secret peer',
      },
      {
        uuid: 'u-darwin',
        id: '800800801',
        userGuid: 'user-owner',
        deviceGroupGuid: 'grp-os',
        status: PeerStatus.ACTIVE,
        ver: 10503,
        modifiedAt: 1,
        lastHeartbeat: recent,
        note: 'darwin host',
      },
      {
        uuid: 'u-osx',
        id: '800800802',
        userGuid: 'user-owner',
        deviceGroupGuid: 'grp-os',
        status: PeerStatus.ACTIVE,
        ver: 10503,
        modifiedAt: 1,
        lastHeartbeat: recent,
        note: 'osx host',
      },
      {
        uuid: 'u-ubuntu',
        id: '800800803',
        userGuid: 'user-owner',
        deviceGroupGuid: 'grp-os',
        status: PeerStatus.ACTIVE,
        ver: 10503,
        modifiedAt: 1,
        lastHeartbeat: recent,
        note: 'ubuntu host',
      },
      {
        uuid: 'u-android-linux',
        id: '800800804',
        userGuid: 'user-owner',
        deviceGroupGuid: 'grp-os',
        status: PeerStatus.ACTIVE,
        ver: 10503,
        modifiedAt: 1,
        lastHeartbeat: recent,
        note: 'android host',
      },
      {
        uuid: 'u-ios',
        id: '800800805',
        userGuid: 'user-owner',
        deviceGroupGuid: 'grp-os',
        status: PeerStatus.ACTIVE,
        ver: 10503,
        modifiedAt: 1,
        lastHeartbeat: recent,
        note: 'ios host',
      },
    ]);

    peerService = new PeerService(
      dataSource.getRepository(Peer),
      dataSource.getRepository(Sysinfo),
      dataSource.getRepository(User),
      dataSource.getRepository(Strategy),
      { enrich: jest.fn().mockResolvedValue({ byUuid: new Map() }) } as never,
    );
  });

  afterAll(async () => {
    await dataSource?.destroy();
  });

  it('validates WebClientDevicesDto through ValidationPipe and rejects non-whitelisted fields', async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    });
    const metadata = { type: 'query' as const, metatype: WebClientDevicesDto };

    const valid = await pipe.transform(
      {
        current: '1',
        pageSize: '12',
        keyword: 'office-pc',
        is_online: '1',
        os: 'Windows',
        os_family: 'macos',
        device_group_guid: 'grp-prod',
        sort_by: 'last_online',
        sort_order: 'desc',
      },
      metadata,
    );
    expect(valid).toMatchObject({
      current: 1,
      pageSize: 12,
      keyword: 'office-pc',
      os_family: 'macos',
      sort_by: 'last_online',
      sort_order: 'desc',
    });

    // Must reject admin/private PeerQueryDto fields like status or user_name
    await expect(
      pipe.transform({ status: '0' }, metadata),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      pipe.transform({ user_name: 'admin' }, metadata),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      pipe.transform(
        { sort_by: 'drop_table', sort_order: 'sideways', os: 'x'.repeat(260) },
        metadata,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      pipe.transform({ os_family: 'solaris' }, metadata),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('matches all 5 keyword fields with escaped LIKE wildcards and never breaks webClientScope or non-admin ACLs', async () => {
    const scoped: PermissionScope = {
      global: false,
      deviceGroupGuids: new Set(['grp-prod']),
    };

    // Matches Windows DOMAIN\user backslash, literal %, and literal _ without escaping bugs or wildcard over-matching
    const byOsUser = await peerService.getAccessiblePeers(
      'user-owner',
      { current: 1, pageSize: 12, keyword: 'CORP\\alice' },
      false,
      scoped,
    );
    expect(byOsUser.data.map((d) => d.id)).toEqual(['100100100']);

    const byPercent = await peerService.getAccessiblePeers(
      'user-owner',
      { current: 1, pageSize: 12, keyword: '100%' },
      false,
      scoped,
    );
    expect(byPercent.data.map((d) => d.id)).toEqual(['100100100']);

    // Literal underscore in 'Prod_Alpha' must NOT match 'ProdXAlpha' or unrelated peers
    const byGroup = await peerService.getAccessiblePeers(
      'user-owner',
      { current: 1, pageSize: 12, keyword: 'Prod_Alpha' },
      false,
      scoped,
    );
    expect(byGroup.data.map((d) => d.id)).toEqual(['100100100', '200200200']);

    // Keyword matching out-of-scope, disabled, or duplicate peers cannot bypass webClientScope
    const cannotLeak = await peerService.getAccessiblePeers(
      'user-owner',
      { current: 1, pageSize: 12, keyword: 'office_win' },
      false,
      scoped,
    );
    expect(cannotLeak.data.map((d) => d.id)).toEqual(['100100100']);

    // Passing out-of-scope device_group_guid or device_group_name returns 0 rows
    const outOfScopeGuid = await peerService.getAccessiblePeers(
      'user-owner',
      { current: 1, pageSize: 12, device_group_guid: 'grp-other' },
      false,
      scoped,
    );
    expect(outOfScopeGuid.total).toBe(0);

    const outOfScopeName = await peerService.getAccessiblePeers(
      'user-owner',
      { current: 1, pageSize: 12, device_group_name: 'Secret' },
      false,
      scoped,
    );
    expect(outOfScopeName.total).toBe(0);

    // Non-admin /api/peers + keyword must still stay confined to user-owner's accessible peers
    const nonAdmin = await peerService.getAccessiblePeers(
      'user-owner',
      { current: 1, pageSize: 12, keyword: 'secret' },
      false,
    );
    expect(nonAdmin.data.map((d) => d.id)).not.toContain('700700700');

    // Combined OS + last_online DESC ordering
    const combined = await peerService.getAccessiblePeers(
      'user-owner',
      {
        current: 1,
        pageSize: 12,
        os: 'Linux',
        sort_by: 'last_online',
        sort_order: 'desc',
      },
      false,
      scoped,
    );
    expect(combined.data.map((d) => d.id)).toEqual(['200200200']);
  });

  it('lists distinct accessible device groups in SQLite, excluding disabled/duplicate/ungrouped/out-of-scope peers', async () => {
    // Empty scope returns []
    await expect(
      peerService.getAccessibleDeviceGroups({
        global: false,
        deviceGroupGuids: new Set(),
      }),
    ).resolves.toEqual([]);

    // Scoped to grp-prod only (2 active peers in grp-prod -> deduplicated to 1)
    await expect(
      peerService.getAccessibleDeviceGroups({
        global: false,
        deviceGroupGuids: new Set(['grp-prod']),
      }),
    ).resolves.toEqual([{ guid: 'grp-prod', name: 'Prod_Alpha' }]);

    // Global scope returns all groups with active non-duplicate peers, ordered by name ASC
    await expect(
      peerService.getAccessibleDeviceGroups({
        global: true,
        deviceGroupGuids: new Set(),
      }),
    ).resolves.toEqual([
      { guid: 'grp-lab', name: 'Beta Lab' },
      { guid: 'grp-os', name: 'OS Matrix' },
      { guid: 'grp-prod', name: 'Prod_Alpha' },
      { guid: 'grp-other', name: 'Secret Ops' },
    ]);
  });

  it('matches canonical os_family consistently (including Darwin/OS X and distros) while keeping legacy os fuzzy semantics', async () => {
    const scope: PermissionScope = {
      global: true,
      deviceGroupGuids: new Set(),
    };

    // macos family includes macOS, Darwin, and osx / OS X
    const macFamily = await peerService.getAccessiblePeers(
      'user-owner',
      {
        current: 1,
        pageSize: 20,
        os_family: 'macos',
        sort_by: 'id',
        sort_order: 'asc',
      },
      false,
      scope,
    );
    expect(macFamily.data.map((d) => d.id)).toEqual([
      '300300300',
      '800800801',
      '800800802',
    ]);

    // windows family matches Windows and never false-matches Darwin
    const winFamily = await peerService.getAccessiblePeers(
      'user-owner',
      {
        current: 1,
        pageSize: 20,
        os_family: 'windows',
        sort_by: 'id',
        sort_order: 'asc',
      },
      false,
      scope,
    );
    expect(winFamily.data.map((d) => d.id)).toEqual(['100100100', '700700700']);

    // linux family matches Ubuntu even without the word "Linux", and excludes Android Linux
    const linuxFamily = await peerService.getAccessiblePeers(
      'user-owner',
      {
        current: 1,
        pageSize: 20,
        os_family: 'linux',
        sort_by: 'id',
        sort_order: 'asc',
      },
      false,
      scope,
    );
    expect(linuxFamily.data.map((d) => d.id)).toEqual([
      '200200200',
      '800800803',
    ]);

    const androidFamily = await peerService.getAccessiblePeers(
      'user-owner',
      { current: 1, pageSize: 20, os_family: 'android' },
      false,
      scope,
    );
    expect(androidFamily.data.map((d) => d.id)).toEqual(['800800804']);

    const iosFamily = await peerService.getAccessiblePeers(
      'user-owner',
      { current: 1, pageSize: 20, os_family: 'ios' },
      false,
      scope,
    );
    expect(iosFamily.data.map((d) => d.id)).toEqual(['800800805']);

    // Legacy `os` parameter preserves original substring matching (does not rewrite caller semantics)
    const legacyMac = await peerService.getAccessiblePeers(
      'user-owner',
      { current: 1, pageSize: 20, os: 'Mac' },
      false,
      scope,
    );
    expect(legacyMac.data.map((d) => d.id)).toEqual(['300300300']);

    // Verify Peer entity declares the non-unique IDX_peers_id index used by NOT EXISTS duplicate checks
    const indexes = await dataSource.query(
      "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'peers' AND name = 'IDX_peers_id'",
    );
    expect(indexes).toHaveLength(1);
    expect(indexes[0].sql).not.toContain('UNIQUE');
  });

  it('enforces configuration and scope checks in WebClientController.getDeviceGroups', async () => {
    const scope: PermissionScope = {
      global: true,
      deviceGroupGuids: new Set(),
    };
    const requireConfiguration = jest.fn();
    const requireScope = jest.fn().mockResolvedValue(scope);
    const getAccessibleDeviceGroups = jest
      .fn()
      .mockResolvedValue([{ guid: 'g1', name: 'Prod' }]);

    const controller = new WebClientController(
      { requireConfiguration } as never,
      { requireScope } as never,
      { getAccessibleDeviceGroups } as never,
      {} as never,
      {} as never,
    );

    await expect(controller.getDeviceGroups('actor-1')).resolves.toEqual({
      data: [{ guid: 'g1', name: 'Prod' }],
    });
    expect(requireConfiguration).toHaveBeenCalledTimes(1);
    expect(requireScope).toHaveBeenCalledWith('actor-1');
    expect(getAccessibleDeviceGroups).toHaveBeenCalledWith(scope);

    // Unconfigured web-client short-circuits before authorization/query
    getAccessibleDeviceGroups.mockClear();
    requireScope.mockClear();
    requireConfiguration.mockImplementationOnce(() => {
      throw new ServiceUnavailableException('disabled');
    });
    await expect(controller.getDeviceGroups('actor-1')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(requireScope).not.toHaveBeenCalled();
    expect(getAccessibleDeviceGroups).not.toHaveBeenCalled();

    // Missing scope short-circuits before querying groups
    requireScope.mockRejectedValueOnce(new ForbiddenException('denied'));
    await expect(controller.getDeviceGroups('actor-1')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(getAccessibleDeviceGroups).not.toHaveBeenCalled();
  });

  it('computes per-device can_view_camera across web-client and general peer lists', async () => {
    const connectScope: PermissionScope = {
      global: false,
      deviceGroupGuids: new Set(['grp-prod', 'grp-lab']),
    };
    const cameraScope: PermissionScope = {
      global: false,
      deviceGroupGuids: new Set(['grp-prod']),
    };

    const webDevices = await peerService.getAccessiblePeers(
      'user-owner',
      { current: 1, pageSize: 20, sort_by: 'id', sort_order: 'asc' },
      false,
      connectScope,
      cameraScope,
    );
    const byId = new Map(
      webDevices.data.map((item) => [item.id, item.can_view_camera]),
    );
    expect(byId.get('100100100')).toBe(true); // grp-prod
    expect(byId.get('200200200')).toBe(true); // grp-prod
    expect(byId.get('300300300')).toBe(false); // grp-lab (connect-only, no camera)

    // General /api/device-group/peers list: disabled and duplicate IDs must report can_view_camera=false
    const generalPeers = await peerService.getAccessiblePeers(
      'user-owner',
      { current: 1, pageSize: 20, sort_by: 'id', sort_order: 'asc' },
      true,
      undefined,
      cameraScope,
    );
    const generalByUuid = new Map(
      generalPeers.data.map((item) => [item.guid, item.can_view_camera]),
    );
    expect(generalByUuid.get('u-1')).toBe(true); // active, unique, grp-prod
    expect(generalByUuid.get('u-3')).toBe(false); // grp-lab
    expect(generalByUuid.get('u-disabled')).toBe(false); // disabled in grp-prod
    expect(generalByUuid.get('u-dup-a')).toBe(false); // duplicate ID in grp-prod
    expect(generalByUuid.get('u-dup-b')).toBe(false); // duplicate ID in grp-prod

    // WebClientController.getDevices forwards both connect and camera scopes
    const requireConfiguration = jest.fn();
    const requireScope = jest.fn().mockResolvedValue(connectScope);
    const getCameraScope = jest.fn().mockResolvedValue(cameraScope);
    const getAccessiblePeers = jest
      .fn()
      .mockResolvedValue({ data: [], total: 0 });
    const controller = new WebClientController(
      { requireConfiguration } as never,
      { requireScope, getCameraScope } as never,
      { getAccessiblePeers } as never,
      {} as never,
      {} as never,
    );
    await controller.getDevices('actor-1', { current: 1, pageSize: 20 });
    expect(getCameraScope).toHaveBeenCalledWith('actor-1');
    expect(getAccessiblePeers).toHaveBeenCalledWith(
      'actor-1',
      { current: 1, pageSize: 20 },
      false,
      connectScope,
      cameraScope,
    );
  });
});
