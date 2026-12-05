import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AdminGuard } from '../../common/guards/admin.guard';
import { Peer } from '../../common/entities/peer.entity';
import { SystemSetting } from '../settings/entities/system-setting.entity';
import { SettingsModule } from '../settings/settings.module';
import { DeviceGroupModule } from '../device-group/device-group.module';
import { RbacModule } from '../rbac/rbac.module';
import { ServerManagementModule } from '../server-management/server-management.module';
import { UserToken } from '../user/entities/user-token.entity';
import { WebClientAuthorizationService } from './web-client-authorization.service';
import { WebClientController } from './web-client.controller';
import { WebClientGateway } from './web-client.gateway';
import { WebClientProbeService } from './web-client-probe.service';
import { WebClientService } from './web-client.service';
import { WebClientSessionService } from './web-client-session.service';
import { WebClientSettingsController } from './web-client-settings.controller';
import { WebClientSettingsService } from './web-client-settings.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Peer, UserToken, SystemSetting]),
    SettingsModule,
    RbacModule,
    DeviceGroupModule,
    ServerManagementModule,
  ],
  controllers: [WebClientController, WebClientSettingsController],
  providers: [
    WebClientService,
    WebClientSettingsService,
    WebClientProbeService,
    WebClientAuthorizationService,
    WebClientSessionService,
    WebClientGateway,
    AdminGuard,
  ],
})
export class WebClientModule {}
