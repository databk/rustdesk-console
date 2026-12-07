import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AdminGuard } from '../../common/guards/admin.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ConsoleAuditAction } from '../rbac/decorators/console-audit-action.decorator';
import {
  ProbeWebClientSettingsDto,
  UpdateWebClientSettingsDto,
} from './dto/web-client-settings.dto';
import { WebClientProbeService } from './web-client-probe.service';
import { WebClientSettingsService } from './web-client-settings.service';

/**
 * Web client settings controller
 *
 * Number of endpoints: 3
 * - GET /api/settings/web-client - Get web client configuration
 * - PUT /api/settings/web-client - Create or update web client configuration (Upsert)
 * - POST /api/settings/web-client/probe - Probe connectivity and issue a single-use gateway WS probe ticket
 *
 * All endpoints require administrator permission
 */
@UseGuards(AdminGuard)
@Controller('settings/web-client')
export class WebClientSettingsController {
  constructor(
    private readonly settings: WebClientSettingsService,
    private readonly probeService: WebClientProbeService,
  ) {}

  /**
   * Get web client configuration
   * Returns 404 if the configuration does not exist
   */
  @Get()
  @Header('Cache-Control', 'no-store')
  getSettings() {
    return this.settings.getSettings();
  }

  /**
   * Create or update web client configuration (Upsert semantics)
   * The merged configuration must be valid when enabled
   */
  @Put()
  @Header('Cache-Control', 'no-store')
  @ConsoleAuditAction('settings.web_client.update', {
    includeBody: false,
    afterState: (request) => {
      const body =
        request.body && typeof request.body === 'object'
          ? (request.body as Record<string, unknown>)
          : {};
      return {
        ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
        ...(body.webrtcEnabled !== undefined
          ? { webrtcEnabled: body.webrtcEnabled }
          : {}),
        ...(body.iceServers !== undefined
          ? {
              iceServersConfigured:
                typeof body.iceServers === 'string' &&
                body.iceServers.trim().length > 0,
            }
          : {}),
        updatedFields: Object.keys(body).sort(),
      };
    },
  })
  @HttpCode(HttpStatus.OK)
  updateSettings(@Body() dto: UpdateWebClientSettingsDto) {
    return this.settings.updateSettings(dto);
  }

  /**
   * Probe draft or stored web client configuration connectivity.
   * Performs real WebSocket handshakes against hbbs/hbbr and issues a
   * short-lived single-use gateway probe ticket for reverse-proxy verification.
   */
  @Post('probe')
  @Throttle({ default: { ttl: 60_000, limit: 30 } })
  @Header('Cache-Control', 'no-store')
  @ConsoleAuditAction('settings.web_client.probe', { includeBody: false })
  @HttpCode(HttpStatus.OK)
  probeSettings(
    @Body() dto: ProbeWebClientSettingsDto,
    @CurrentUser('id') actorGuid?: string,
  ) {
    return this.probeService.probe(dto, actorGuid);
  }
}
