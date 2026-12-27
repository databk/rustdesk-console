import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { ValidationPipe, Logger } from '@nestjs/common';
import cookieParser from 'cookie-parser';
import type { Request, Response, NextFunction } from 'express';
import { businessWritesAllowed } from './updater/maintenance';
import { rbacRequestScopeMiddleware } from './modules/rbac/rbac-request-scope.middleware';
import {
  REQUEST_ID_HEADER,
  requestIdMiddleware,
} from './common/middleware/request-id.middleware';
import { createAppLogger } from './common/logging/create-app-logger';
import {
  isValidLogLevel,
  resolveLogLevels,
} from './common/logging/log-level.util';
import { requestLoggingMiddleware } from './common/logging/request-logging.middleware';
import {
  createStaticFrontendMiddleware,
  resolveStaticFrontendDir,
} from './common/static/static-frontend';

export async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    logger: createAppLogger(),
  });
  const logger = new Logger('Bootstrap');

  if (!isValidLogLevel(process.env.LOG_LEVEL)) {
    logger.warn(
      `Unknown LOG_LEVEL "${process.env.LOG_LEVEL}", falling back to "log". ` +
        'Use one of: verbose, debug, log (info), warn, error, fatal.',
    );
  }

  const minimumLevel = resolveLogLevels(process.env.LOG_LEVEL)[0];
  logger.log(
    minimumLevel === 'verbose' || minimumLevel === 'debug'
      ? `Log level: ${minimumLevel}`
      : `Log level: ${minimumLevel} (set LOG_LEVEL=debug for diagnostic output)`,
  );

  app.enableShutdownHooks();

  // Assign the correlation ID first so every response, including maintenance
  // rejections, carries it and all audit records of a request share it.
  app.use(requestIdMiddleware);
  // Log every finished request, including responses produced by the
  // middleware below (such as the maintenance 503).
  app.use(requestLoggingMiddleware);
  // Bind the request-scoped RBAC cache before the remaining middleware so
  // guards, interceptors and handlers all share one authorization snapshot.
  app.use(rbacRequestScopeMiddleware);
  // Optional single-origin frontend hosting. API requests pass through, and
  // serving static assets before the maintenance fence keeps the SPA usable
  // while API writes are paused.
  const publicDirSetting = process.env.PUBLIC_DIR?.trim();
  if (publicDirSetting) {
    const publicDir = resolveStaticFrontendDir(publicDirSetting);
    if (publicDir) {
      app.use(createStaticFrontendMiddleware(publicDir));
      logger.log(`Serving frontend static files from: ${publicDir}`);
    } else {
      logger.warn(
        `PUBLIC_DIR "${publicDirSetting}" is not a directory; static frontend hosting is disabled`,
      );
    }
  }
  // Direct backend clients must also respect the persistent maintenance fence.
  app.use((request: Request, response: Response, next: NextFunction) => {
    const isSystemUpdateStatusRequest =
      request.method === 'GET' &&
      (request.path === '/api/system-update/jobs/current' ||
        /^\/api\/system-update\/jobs\/[^/]+$/.test(request.path));

    if (
      !businessWritesAllowed() &&
      request.path !== '/api/system-update/health' &&
      !isSystemUpdateStatusRequest
    ) {
      response.status(503).setHeader('Retry-After', '5');
      response.json({
        code: 'SYSTEM_MAINTENANCE',
        message: 'System update maintenance is in progress.',
      });
      return;
    }
    next();
  });

  // Configure cookie parsing middleware
  app.use(cookieParser());

  // Set global route prefix
  app.setGlobalPrefix('api');

  // Enable CORS
  app.enableCors({
    origin: true,
    credentials: true,
    exposedHeaders: [REQUEST_ID_HEADER],
  });

  // Global validation pipe
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );

  const port = process.env.PORT ?? 3000;
  const host = process.env.HOST;
  if (host) await app.listen(port, host);
  else await app.listen(port);
  logger.log(`Application is running on: http://localhost:${port}/api`);
}
