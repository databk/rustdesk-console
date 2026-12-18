import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const repository = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const baseImage = process.env.DOCKER_UPDATER_TEST_IMAGE || 'databk/rustdesk-console:ci-test';

async function docker(...args) {
  const { stdout } = await execute('docker', args, {
    cwd: repository,
    timeout: 300_000,
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
  });
  return stdout.trim();
}

async function dockerQuiet(...args) {
  try {
    return await docker(...args);
  } catch {
    return '';
  }
}

async function waitForHttp(url, expectedStatus, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.status === expectedStatus) {
        return res;
      }
      lastErr = new Error(`HTTP ${res.status} from ${url}`);
    } catch (error) {
      lastErr = error;
    }
    await delay(500);
  }
  throw lastErr ?? new Error(`Timed out waiting for ${url}`);
}

async function buildDerivedImage(tag, dockerfileContent, workDir) {
  const df = join(workDir, `Dockerfile.${tag.replace(/[^a-zA-Z0-9.-]/g, '_')}`);
  await fs.writeFile(df, dockerfileContent, 'utf8');
  await docker('build', '-q', '-f', df, '-t', tag, workDir);
  return docker('image', 'inspect', '-f', '{{.Id}}', tag);
}

test('real Docker Engine: maintenance fence HTTP 503, contract guardrails, upgrade, rollback, and create-response-lost recovery', async (t) => {
  await docker('image', 'inspect', baseImage);

  const suffix = randomBytes(4).toString('hex');
  const project = `du-ci-${suffix}`;
  const netName = `${project}_default`;
  const stateVol = `${project}_updater-state`;
  const ipcVol = `${project}_updater-ipc`;
  const maintVol = `${project}_updater-maintenance`;
  const backendName = `${project}-rustdesk-console-1`;
  const webName = `${project}-rustdesk-console-web-1`;
  const updaterName = `${project}-updater-1`;
  const sidecarName = `${project}-sidecar-1`;
  const apiHostPort = 24000 + (parseInt(suffix.slice(0, 4), 16) % 10000);
  const workDir = await fs.mkdtemp(join(tmpdir(), `docker-updater-ci-${suffix}-`));
  const dataDir = join(workDir, 'data');
  await fs.mkdir(dataDir, { recursive: true, mode: 0o777 });

  const commit1 = '1'.repeat(40);
  const commit2 = '2'.repeat(40);
  const commit3 = '3'.repeat(40);
  const backendRepo = 'databk/rustdesk-console';
  const webRepo = 'databk/rustdesk-console-web';
  const tagsToClean = [
    `${backendRepo}:ci-v1-${suffix}`,
    `${backendRepo}:ci-v2-${suffix}`,
    `${backendRepo}:ci-v3-${suffix}`,
    `${webRepo}:ci-v1-${suffix}`,
    `${webRepo}:ci-v2-${suffix}`,
    `${webRepo}:ci-v3-${suffix}`,
    `${backendRepo}:latest`,
    `${webRepo}:latest`,
  ];

  // Snapshot any pre-existing :latest image IDs so cleanup leaves host tidy.
  const prevBackendLatest = await dockerQuiet('image', 'inspect', '-f', '{{.Id}}', `${backendRepo}:latest`);
  const prevWebLatest = await dockerQuiet('image', 'inspect', '-f', '{{.Id}}', `${webRepo}:latest`);
  let testInstallationId = null;

  t.after(async () => {
    const related = (
      await dockerQuiet('ps', '-a', '--format', '{{.Names}}')
    )
      .split(/\r?\n/)
      .filter((n) => n.startsWith(`${project}-`));
    for (const name of related) {
      await dockerQuiet('rm', '-f', name);
    }
    if (testInstallationId) {
      const ownedWorkers = (
        await dockerQuiet(
          'ps',
          '-a',
          '--filter',
          `label=io.rustdesk-console.installation=${testInstallationId}`,
          '--format',
          '{{.Names}}',
        )
      )
        .split(/\r?\n/)
        .filter((n) => n.startsWith('rustdesk-console-update-'));
      for (const name of ownedWorkers) {
        await dockerQuiet('rm', '-f', name);
      }
    }
    for (const vol of [stateVol, ipcVol, maintVol]) {
      await dockerQuiet('volume', 'rm', '-f', vol);
    }
    await dockerQuiet('network', 'rm', netName);
    for (const tag of tagsToClean) {
      if (tag.endsWith(':latest')) continue;
      await dockerQuiet('rmi', '-f', tag);
    }
    if (prevBackendLatest) {
      await dockerQuiet('tag', prevBackendLatest, `${backendRepo}:latest`);
    } else {
      await dockerQuiet('rmi', `${backendRepo}:latest`);
    }
    if (prevWebLatest) {
      await dockerQuiet('tag', prevWebLatest, `${webRepo}:latest`);
    } else {
      await dockerQuiet('rmi', `${webRepo}:latest`);
    }
    try {
      await fs.rm(workDir, { recursive: true, force: true });
    } catch {
      await dockerQuiet(
        'run',
        '--rm',
        '-v',
        `${workDir}:/cleanup`,
        '--entrypoint',
        'sh',
        baseImage,
        '-c',
        'rm -rf /cleanup/data',
      );
      await fs.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  // 1. Build lightweight derived v1/v2/v3 backend and web images from the already-built base image (no external pulls).
  const makeBackendDockerfile = (ver, commit, broken = false) => [
    `FROM ${baseImage}`,
    `RUN node -e 'require("fs").writeFileSync("/app/release-metadata.json", JSON.stringify({version:${JSON.stringify(ver)},sourceCommit:${JSON.stringify(commit)}}))'`,
    ...(broken
      ? [
          `ENTRYPOINT ["sh", "-c", "exit 1"]`,
          `CMD []`,
        ]
      : []),
  ].join('\n');

  const makeWebDockerfile = async (ver, commit, key) => {
    const webScript = [
      'const http = require("node:http");',
      'process.on("SIGTERM", () => process.exit(0));',
      'process.on("SIGINT", () => process.exit(0));',
      `const health = JSON.stringify({ component: "web", version: ${JSON.stringify(ver)}, sourceCommit: ${JSON.stringify(commit)}, ready: true, maintenanceProtocol: 1 });`,
      'http.createServer((req, res) => {',
      '  if (req.url === "/system-update-health.json") { res.setHeader("Content-Type", "application/json"); res.end(health); return; }',
      '  if (req.url === "/api/system-update/health") {',
      '    const p = http.get("http://rustdesk-console:3000/api/system-update/health", (up) => {',
      '      res.writeHead(up.statusCode || 502, { "Content-Type": "application/json" });',
      '      up.pipe(res);',
      '    });',
      '    p.on("error", () => { res.statusCode = 502; res.end("bad gateway"); });',
      '    return;',
      '  }',
      '  if (req.url === "/") { res.setHeader("Content-Type", "text/html"); res.end(\'<html><head><script src="/umi.12345678.js"></script></head></html>\'); return; }',
      '  if (req.url === "/umi.12345678.js") { res.end("ok"); return; }',
      '  res.statusCode = 404; res.end();',
      '}).listen(80, "0.0.0.0");',
      '',
    ].join('\n');
    const fileName = `ci-web-${key}.js`;
    await fs.writeFile(join(workDir, fileName), webScript, 'utf8');
    return [
      `FROM ${baseImage}`,
      `ENV PORT=80`,
      `EXPOSE 80`,
      `HEALTHCHECK NONE`,
      `COPY ${fileName} /app/ci-web.js`,
      `ENTRYPOINT ["node", "/app/ci-web.js"]`,
      `CMD []`,
    ].join('\n');
  };

  const backendV1Id = await buildDerivedImage(`${backendRepo}:ci-v1-${suffix}`, makeBackendDockerfile('1.12.1', commit1), workDir);
  const backendV2Id = await buildDerivedImage(`${backendRepo}:ci-v2-${suffix}`, makeBackendDockerfile('1.12.2', commit2), workDir);
  const backendV3Id = await buildDerivedImage(`${backendRepo}:ci-v3-${suffix}`, makeBackendDockerfile('1.12.3', commit3, true), workDir);
  const webV1Id = await buildDerivedImage(`${webRepo}:ci-v1-${suffix}`, await makeWebDockerfile('1.12.1', commit1, 'v1'), workDir);
  const webV2Id = await buildDerivedImage(`${webRepo}:ci-v2-${suffix}`, await makeWebDockerfile('1.12.2', commit2, 'v2'), workDir);
  const webV3Id = await buildDerivedImage(`${webRepo}:ci-v3-${suffix}`, await makeWebDockerfile('1.12.3', commit3, 'v3'), workDir);

  await docker('tag', backendV1Id, `${backendRepo}:latest`);
  await docker('tag', webV1Id, `${webRepo}:latest`);
  await docker('network', 'create', netName);
  await docker('volume', 'create', stateVol);
  await docker('volume', 'create', ipcVol);
  await docker('volume', 'create', maintVol);

  // 2. Start real backend (with --restart always to verify -previous- restart isolation & rollback restoration),
  //    web, and dedicated updater containers using Compose labels & read-only IPC/maintenance mounts.
  await docker(
    'run', '-d', '--name', backendName,
    '--restart', 'always',
    '--network', netName, '--network-alias', 'rustdesk-console',
    '-p', `127.0.0.1:${apiHostPort}:3000`,
    '-l', `com.docker.compose.project=${project}`,
    '-l', 'com.docker.compose.service=rustdesk-console',
    '-l', `com.docker.compose.image=${backendV1Id}`,
    '-e', 'JWT_SECRET=real-docker-ci-secret-12345',
    '-e', 'DB_TYPE=sqlite',
    '-e', 'DB_MIGRATE_ON_START=1',
    '-e', 'SYSTEM_UPDATE_SOCKET=/run/rustdesk-console-updater/control.sock',
    '-e', 'SYSTEM_UPDATE_MAINTENANCE_FILE=/var/lib/rustdesk-console-maintenance/maintenance.json',
    '-v', `${dataDir}:/data`,
    '-v', `${ipcVol}:/run/rustdesk-console-updater:ro`,
    '-v', `${maintVol}:/var/lib/rustdesk-console-maintenance:ro`,
    `${backendRepo}:latest`,
  );

  await docker(
    'run', '-d', '--name', webName,
    '--network', netName, '--network-alias', 'rustdesk-console-web',
    '-l', `com.docker.compose.project=${project}`,
    '-l', 'com.docker.compose.service=rustdesk-console-web',
    '-l', `com.docker.compose.image=${webV1Id}`,
    `${webRepo}:latest`,
  );

  await docker(
    'run', '-d', '--name', updaterName,
    '--network', netName, '--network-alias', 'updater',
    '-l', `com.docker.compose.project=${project}`,
    '-l', 'com.docker.compose.service=updater',
    '-l', `com.docker.compose.image=${backendV1Id}`,
    '-e', 'SYSTEM_UPDATE_ROLE=updater',
    '-e', 'SYSTEM_UPDATE_STATE_DIR=/var/lib/rustdesk-console-updater/state',
    '-e', 'SYSTEM_UPDATE_IPC_DIR=/run/rustdesk-console-updater',
    '-e', 'SYSTEM_UPDATE_MAINTENANCE_FILE=/var/lib/rustdesk-console-maintenance/maintenance.json',
    '-e', 'SYSTEM_UPDATE_SOCKET_GID=1000',
    '-v', '/var/run/docker.sock:/var/run/docker.sock',
    '-v', `${dataDir}:/data`,
    '-v', `${stateVol}:/var/lib/rustdesk-console-updater`,
    '-v', `${ipcVol}:/run/rustdesk-console-updater`,
    '-v', `${maintVol}:/var/lib/rustdesk-console-maintenance`,
    `${backendRepo}:latest`,
    '--system-update-mode=docker-daemon',
  );

  const healthRes = await waitForHttp(`http://127.0.0.1:${apiHostPort}/api/system-update/health`, 200, 60_000);
  const healthJson = await healthRes.json();
  assert.equal(healthJson.version, '1.12.1');
  assert.equal(healthJson.ready, true);

  const admin = {
    username: 'ci-admin',
    email: 'ci-admin@example.com',
    password: 'AdminCiPassword123!',
  };
  const setup = await fetch(`http://127.0.0.1:${apiHostPort}/api/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(admin),
  });
  assert.equal(
    setup.status,
    200,
    `Expected first-run setup to succeed, got ${setup.status}`,
  );

  // Wait for updater IPC to come up.
  let ipcReady = false;
  for (let i = 0; i < 60; i++) {
    try {
      await docker(
        'exec', '-u', '1000', backendName, 'node', '-e',
        `const http=require("http");const req=http.request({socketPath:"/run/rustdesk-console-updater/control.sock",method:"POST",path:"/"},res=>{process.exit(res.statusCode===200?0:1)});req.on("error",()=>process.exit(1));req.end(JSON.stringify({operation:"health",body:{}}));`,
      );
      ipcReady = true;
      break;
    } catch {
      await delay(500);
    }
  }
  assert.equal(ipcReady, true, 'Updater IPC socket did not become ready in time');

  // 3. REAL HTTP Maintenance Fence verification: writes blocked with 503 SYSTEM_MAINTENANCE, health stays 200!
  const fenceJobId = randomUUID();
  await docker(
    'exec', updaterName, 'node', '-e',
    `require("/app/dist/updater/maintenance").writeMaintenance("/var/lib/rustdesk-console-maintenance/maintenance.json", ${JSON.stringify(fenceJobId)}, true, true)`,
  );

  const blockedWrite = await fetch(`http://127.0.0.1:${apiHostPort}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: admin.username,
      password: admin.password,
    }),
  });
  assert.equal(blockedWrite.status, 503, 'Business requests must return 503 during maintenance');
  const blockedBody = await blockedWrite.json();
  assert.equal(blockedBody.code, 'SYSTEM_MAINTENANCE');

  const healthDuringMaint = await fetch(`http://127.0.0.1:${apiHostPort}/api/system-update/health`);
  assert.equal(healthDuringMaint.status, 200, 'Health endpoint must stay 200 during maintenance');

  // Clear maintenance fence and verify normal API access resumes.
  await docker(
    'exec', updaterName, 'node', '-e',
    `require("/app/dist/updater/maintenance").writeMaintenance("/var/lib/rustdesk-console-maintenance/maintenance.json", ${JSON.stringify(fenceJobId)}, false, true)`,
  );
  const normalLogin = await fetch(`http://127.0.0.1:${apiHostPort}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: admin.username,
      password: admin.password,
    }),
  });
  assert.equal(
    normalLogin.status,
    200,
    `Expected login to succeed after maintenance cleared, got ${normalLogin.status}`,
  );

  // 4. Verify live Docker Engine API version negotiation & clean discovery + cross-container ref guardrail!
  const discOut = await docker(
    'exec', updaterName, 'node', '-e',
    `(async()=>{
      const { DockerEngine } = require("/app/dist/updater/adapters/docker-engine");
      const { discoverDockerInstallation } = require("/app/dist/updater/adapters/docker");
      const apiVer = await new DockerEngine("/var/run/docker.sock").apiVersion();
      const ctx = await discoverDockerInstallation();
      console.log(JSON.stringify({ apiVer, blockers: ctx.discoveryBlockers, installation: ctx.installation }));
    })().catch(e=>{console.error(e);process.exit(1);})`,
  );
  const disc = JSON.parse(discOut);
  testInstallationId = disc.installation?.installationId ?? null;
  assert.match(disc.apiVer, /^1\.\d+$/, `Expected negotiated Docker API version, got ${disc.apiVer}`);
  assert.deepEqual(disc.blockers, [], `Expected zero blockers on healthy real stack, got ${JSON.stringify(disc.blockers)}`);

  // Attach a real sidecar container with `--network container:<backendName>` -> must block!
  await docker(
    'run', '-d', '--name', sidecarName,
    '--network', `container:${backendName}`,
    '--entrypoint', 'node',
    baseImage, '-e', 'setInterval(()=>{}, 60000)',
  );
  const sidecarDiscOut = await docker(
    'exec', updaterName, 'node', '-e',
    `(async()=>{
      const { discoverDockerInstallation } = require("/app/dist/updater/adapters/docker");
      const ctx = await discoverDockerInstallation();
      console.log(JSON.stringify(ctx.discoveryBlockers.map(b => b.code)));
    })().catch(e=>{console.error(e);process.exit(1);})`,
  );
  assert.ok(
    JSON.parse(sidecarDiscOut).includes('DEPLOYMENT_CONTAINER_REF_UNSUPPORTED'),
    `Expected DEPLOYMENT_CONTAINER_REF_UNSUPPORTED, got ${sidecarDiscOut}`,
  );
  await docker('rm', '-f', sidecarName);

  // Also verify real Docker discovery rejects a backend missing maintenance fence / mounting updater-state!
  const badBackendName = `${project}-bad-backend-1`;
  await docker(
    'run', '-d', '--name', badBackendName,
    '--network', netName,
    '-v', `${dataDir}:/data`,
    '-v', `${stateVol}:/data/leaked-state`,
    '--entrypoint', 'node',
    `${backendRepo}:ci-v1-${suffix}`,
    '-e', 'process.on("SIGTERM",()=>process.exit(0));setInterval(()=>{},60000)',
  );
  const badContractOut = await docker(
    'exec', '-e', `SYSTEM_UPDATE_BACKEND_CONTAINER=${badBackendName}`, updaterName, 'node', '-e',
    `(async()=>{
      const { discoverDockerInstallation } = require("/app/dist/updater/adapters/docker");
      const ctx = await discoverDockerInstallation();
      console.log(JSON.stringify(ctx.discoveryBlockers.map(b => b.code)));
    })().catch(e=>{console.error(e);process.exit(1);})`,
  );
  const badCodes = JSON.parse(badContractOut);
  assert.ok(badCodes.includes('DEPLOYMENT_MAINTENANCE_FENCE_UNSHARED'), `Expected DEPLOYMENT_MAINTENANCE_FENCE_UNSHARED, got ${badContractOut}`);
  assert.ok(badCodes.includes('STATE_NOT_ISOLATED'), `Expected STATE_NOT_ISOLATED, got ${badContractOut}`);
  await docker('rm', '-f', badBackendName);

  // 5. Real Docker Engine fault-injected `create` response-lost + crash BEFORE docker-created + real `--system-update-mode=recover`!
  const origBackendId = await docker('inspect', '-f', '{{.Id}}', backendName);
  const origWebId = await docker('inspect', '-f', '{{.Id}}', webName);

  // Plant sentinel row in SQLite DB before upgrade to verify real SQLite WAL backup + restore!
  await docker(
    'exec', updaterName, 'node', '-e',
    `const sqlite3=require("sqlite3");const db=new sqlite3.Database("/data/rustdesk-console.db");db.exec("CREATE TABLE IF NOT EXISTS ci_sentinel(k TEXT PRIMARY KEY, v TEXT); INSERT OR REPLACE INTO ci_sentinel VALUES ('phase','before-v2');",e=>{if(e){console.error(e);process.exit(1);}db.close();});`,
  );

  // Helper to run an in-container real-Docker UpdateWorker scenario (with local pre-staged images so zero external pulls occur).
  const runRealScenario = async (mode, targetVer, targetCommit, targetBackendId, targetWebId) => {
    const updaterId = await docker('inspect', '-f', '{{.Id}}', updaterName);
    const jobId = randomUUID();
    const script = `
      const { randomUUID } = require("node:crypto");
      const { join } = require("node:path");
      const { discoverDockerInstallation, DockerDeployment } = require("/app/dist/updater/adapters/docker");
      const { DockerEngine } = require("/app/dist/updater/adapters/docker-engine");
      const { createBackupAdapter } = require("/app/dist/updater/backups");
      const { UpdateStore } = require("/app/dist/updater/store");
      const { Planner } = require("/app/dist/updater/planner");
      const { UpdateWorker } = require("/app/dist/updater/worker");
      const { atomicWrite } = require("/app/dist/updater/io");

      (async () => {
        const ctx = await discoverDockerInstallation({ selfContainerId: ${JSON.stringify(updaterId)} });
        if (ctx.discoveryBlockers.length > 0) throw new Error("Blockers: " + JSON.stringify(ctx.discoveryBlockers));
        const store = new UpdateStore(ctx.installation.stateDir);
        await store.initialize();
        const mkManifest = (component, version, commit) => ({
          schemaVersion: 1,
          repository: component === "backend" ? "databk/rustdesk-console" : "databk/rustdesk-console-web",
          component,
          version,
          releaseId: version === "1.12.1" ? 1 : version === "1.12.2" ? 2 : 3,
          tag: "v" + version,
          sourceCommit: commit,
          publishedAt: "2026-12-01T00:00:00.000Z",
          peerVersionRange: ">=1.0.0",
          updaterProtocol: 1,
          maintenanceProtocol: 1,
          bundleFormat: 1,
          artifacts: [{
            kind: "oci",
            platform: ctx.installation.platform,
            name: component + "-oci",
            url: (component === "backend" ? "databk/rustdesk-console" : "databk/rustdesk-console-web") + "@sha256:" + "a".repeat(64),
            sha256: "a".repeat(64),
            size: 1000,
          }],
        });
        const catalog = {
          latest: async (c) => mkManifest(c, ${JSON.stringify(targetVer)}, ${JSON.stringify(targetCommit)}),
          exact: async (c) => mkManifest(c, ${JSON.stringify(targetVer)}, ${JSON.stringify(targetCommit)}),
        };
        const engine = new DockerEngine("/var/run/docker.sock");
        const jobId = ${JSON.stringify(jobId)};
        if (${JSON.stringify(mode)} === "drop-create-and-crash") {
          const origCreate = engine.create.bind(engine);
          engine.create = async (name, spec) => {
            const realId = await origCreate(name, spec);
            if (name === ${JSON.stringify(backendName)}) {
              // Real Docker Engine just created the replacement container!
              // Persist recovery_required BEFORE docker-created-<plan>.json is written so the
              // running updater daemon does not race with our explicit host recover invocation.
              const rec = await store.job(jobId);
              rec.view.status = "recovery_required";
              rec.view.resultCode = "RECOVERY_REQUIRED";
              await store.saveJob(rec);
              console.log(JSON.stringify({ crashedAfterCreateId: realId, jobId, planId: global.__ciPlanId }));
              process.exit(42);
            }
            return realId;
          };
        }
        const deployment = new DockerDeployment(ctx.installation, [], engine);
        deployment.prepare = async (plan) => {
          await atomicWrite(
            join(ctx.installation.stateDir, "docker-prepared-" + plan.view.planId.slice(0, 12) + ".json"),
            {
              backend: { imageId: ${JSON.stringify(targetBackendId)}, imageRef: ${JSON.stringify(`${backendRepo}:ci-v${targetVer.slice(-1)}-${suffix}`)} },
              web: { imageId: ${JSON.stringify(targetWebId)}, imageRef: ${JSON.stringify(`${webRepo}:ci-v${targetVer.slice(-1)}-${suffix}`)} },
            },
          );
        };
        const planner = new Planner(ctx.installation, deployment, createBackupAdapter(ctx.installation.database), catalog, store);
        const planView = await planner.create();
        if (!planView.executable) {
          throw new Error("Plan not executable: " + JSON.stringify(planView.blockers));
        }
        const plan = await store.plan(planView.planId);
        global.__ciPlanId = planView.planId;
        const now = new Date().toISOString();
        await store.saveJob({
          view: {
            protocolVersion: 1,
            installationId: ctx.installation.installationId,
            jobId,
            planId: planView.planId,
            status: "queued",
            phase: "preparing",
            components: planView.components,
            createdAt: now,
            updatedAt: now,
            finishedAt: null,
            resultCode: null,
            safeMessage: "Accepted",
            recoveryGuidance: null,
          },
          idempotencyKey: randomUUID(),
          requestDigest: "ci",
          actorId: "ci",
          plan,
          originalInstallation: structuredClone(ctx.installation),
          operations: {},
        });
        await new UpdateWorker(planner).run(jobId);
        const done = await store.job(jobId);
        console.log(JSON.stringify({ jobId, planId: planView.planId, status: done.view.status, resultCode: done.view.resultCode }));
      })().catch((e) => { console.error(e); process.exit(1); });
    `;
    const runArgs = [
      'run', '--rm',
      '--name', `rustdesk-console-update-${jobId}`,
      '-l', `io.rustdesk-console.update-job=${jobId}`,
      '-l', `io.rustdesk-console.installation=${disc.installation.installationId}`,
      '--network', netName,
      '-e', 'SYSTEM_UPDATE_ROLE=updater',
      '-e', 'SYSTEM_UPDATE_STATE_DIR=/var/lib/rustdesk-console-updater/state',
      '-e', 'SYSTEM_UPDATE_IPC_DIR=/run/rustdesk-console-updater',
      '-e', 'SYSTEM_UPDATE_MAINTENANCE_FILE=/var/lib/rustdesk-console-maintenance/maintenance.json',
      '-e', 'DATA_DIR=/data',
      '-v', '/var/run/docker.sock:/var/run/docker.sock',
      '-v', `${dataDir}:/data`,
      '-v', `${stateVol}:/var/lib/rustdesk-console-updater`,
      '-v', `${ipcVol}:/run/rustdesk-console-updater`,
      '-v', `${maintVol}:/var/lib/rustdesk-console-maintenance`,
      '--entrypoint', 'node',
      `${backendRepo}:ci-v1-${suffix}`,
      '-e', script,
    ];
    try {
      const stdout = await docker(...runArgs);
      const lines = stdout.trim().split(/\r?\n/);
      return { exitCode: 0, data: JSON.parse(lines[lines.length - 1]) };
    } catch (error) {
      const stdout = String(error.stdout ?? '').trim();
      const lines = stdout ? stdout.split(/\r?\n/) : [];
      if (error.code === 42 && lines.length > 0) {
        return { exitCode: 42, data: JSON.parse(lines[lines.length - 1]) };
      }
      throw new Error(`Real Docker scenario ${mode} failed: ${error.stderr || error.message}`);
    }
  };

  // Scenario A: Real Docker `create` response-lost + crash before `docker-created` -> real `--system-update-mode=recover`!
  const crashRes = await runRealScenario('drop-create-and-crash', '1.12.2', commit2, backendV2Id, webV2Id);
  assert.equal(crashRes.exitCode, 42, `Expected crash exit 42, got ${JSON.stringify(crashRes)}`);
  const { jobId: crashJobId, planId: crashPlanId, crashedAfterCreateId } = crashRes.data;
  const planPrefix = crashPlanId.slice(0, 12);

  // Prove the real Docker daemon has the orphaned new container occupying liveName, old container at -previous- with RestartPolicy=no, and NO backend entry in docker-created!
  assert.equal(await docker('inspect', '-f', '{{.Id}}', backendName), crashedAfterCreateId);
  assert.equal(await docker('inspect', '-f', '{{.Id}}', `${backendName}-previous-${planPrefix}`), origBackendId);
  assert.equal(
    await docker('inspect', '-f', '{{.HostConfig.RestartPolicy.Name}}', `${backendName}-previous-${planPrefix}`),
    'no',
    'Retained -previous- backend must have RestartPolicy set to no so daemon reboot cannot revive it',
  );
  const createdCheck = await docker(
    'run', '--rm', '-v', `${stateVol}:/var/lib/rustdesk-console-updater:ro`,
    '--entrypoint', 'node', baseImage, '-e',
    `const fs=require("fs");const p="/var/lib/rustdesk-console-updater/state/docker-created-${planPrefix}.json";console.log(fs.existsSync(p)?fs.readFileSync(p,"utf8"):"MISSING")`,
  );
  assert.ok(!createdCheck.includes(crashedAfterCreateId), 'crashed container ID must NOT be in docker-created before recover');

  // Now run the REAL documented `--system-update-mode=recover` host command!
  await docker(
    'run', '--rm',
    '-v', '/var/run/docker.sock:/var/run/docker.sock',
    '-v', `${dataDir}:/data`,
    '-v', `${stateVol}:/var/lib/rustdesk-console-updater`,
    '-v', `${ipcVol}:/run/rustdesk-console-updater`,
    '-v', `${maintVol}:/var/lib/rustdesk-console-maintenance`,
    '-e', 'SYSTEM_UPDATE_STATE_DIR=/var/lib/rustdesk-console-updater/state',
    '-e', 'SYSTEM_UPDATE_IPC_DIR=/run/rustdesk-console-updater',
    '-e', 'SYSTEM_UPDATE_MAINTENANCE_FILE=/var/lib/rustdesk-console-maintenance/maintenance.json',
    '-e', 'DATA_DIR=/data',
    `${backendRepo}:ci-v1-${suffix}`,
    '--system-update-mode=recover',
    `--job-id=${crashJobId}`,
  );

  // Wait for the spawned real recovery worker (`rustdesk-console-update-<crashJobId>`) to reach terminal `rolled_back`!
  let recoveredJob = null;
  for (let i = 0; i < 60; i++) {
    const raw = await docker(
      'run', '--rm', '-v', `${stateVol}:/var/lib/rustdesk-console-updater:ro`,
      '--entrypoint', 'node', baseImage, '-e',
      `console.log(require("fs").readFileSync("/var/lib/rustdesk-console-updater/state/jobs/${crashJobId}.json","utf8"))`,
    );
    recoveredJob = JSON.parse(raw);
    if (['rolled_back', 'succeeded', 'failed', 'recovery_required'].includes(recoveredJob.view.status)) {
      break;
    }
    await delay(1000);
  }
  assert.equal(recoveredJob?.view.status, 'rolled_back', `Expected rolled_back after create-lost recover, got ${JSON.stringify(recoveredJob?.view)}`);
  assert.equal(recoveredJob?.view.resultCode, 'RESTORED');
  assert.equal(await docker('inspect', '-f', '{{.Id}}', backendName), origBackendId);
  assert.equal(await docker('inspect', '-f', '{{.State.Running}}', backendName), 'true');
  assert.equal(
    await docker('inspect', '-f', '{{.HostConfig.RestartPolicy.Name}}', backendName),
    'always',
    'Original backend RestartPolicy must be restored to always after rollback',
  );
  assert.equal(await docker('inspect', '-f', '{{.Id}}', webName), origWebId);
  assert.equal(await docker('inspect', '-f', '{{.State.Running}}', webName), 'true');
  assert.equal(await dockerQuiet('inspect', '-f', '{{.Id}}', crashedAfterCreateId), '', 'Orphaned created container must be removed');
  for (let i = 0; i < 20; i++) {
    const running = await dockerQuiet('inspect', '-f', '{{.State.Running}}', `rustdesk-console-update-${crashJobId}`);
    if (running !== 'true') break;
    await delay(500);
  }
  const workerPolicyAfterExit = await dockerQuiet(
    'inspect',
    '-f',
    '{{.HostConfig.RestartPolicy.Name}}',
    `rustdesk-console-update-${crashJobId}`,
  );
  if (workerPolicyAfterExit) {
    assert.equal(
      workerPolicyAfterExit,
      'no',
      'Terminal recovery worker must disarm RestartPolicy to no before exit',
    );
  }
  await dockerQuiet('rm', '-f', `rustdesk-console-update-${crashJobId}`);

  // Scenario B: Real Docker Engine validation-failure rollback (`1.12.1 -> broken 1.12.3`)!
  const rollbackRes = await runRealScenario('normal', '1.12.3', commit3, backendV3Id, webV3Id);
  assert.equal(rollbackRes.data.status, 'rolled_back');
  assert.equal(rollbackRes.data.resultCode, 'RESTORED');
  assert.equal(await docker('inspect', '-f', '{{.Id}}', backendName), origBackendId);
  assert.equal(await docker('inspect', '-f', '{{.State.Running}}', backendName), 'true');
  assert.equal(
    await docker('inspect', '-f', '{{.HostConfig.RestartPolicy.Name}}', backendName),
    'always',
    'Original backend RestartPolicy must be restored to always after rollback',
  );
  const sentinelAfterRollback = await docker(
    'exec', updaterName, 'node', '-e',
    `const sqlite3=require("sqlite3");const db=new sqlite3.Database("/data/rustdesk-console.db",sqlite3.OPEN_READONLY);db.get("SELECT v FROM ci_sentinel WHERE k='phase'",(e,r)=>{if(e){console.error(e);process.exit(1);}console.log(r?.v||"");db.close();});`,
  );
  assert.equal(sentinelAfterRollback, 'before-v2');

  // Scenario C: Real Docker Engine full upgrade (`1.12.1 -> 1.12.2`), including real `updater` self-replacement and `:latest` sync!
  const upgradeRes = await runRealScenario('normal', '1.12.2', commit2, backendV2Id, webV2Id);
  assert.equal(upgradeRes.data.status, 'succeeded');
  assert.equal(upgradeRes.data.resultCode, 'UPDATED');
  assert.equal(await docker('inspect', '-f', '{{.Image}}', backendName), backendV2Id);
  assert.equal(await docker('inspect', '-f', '{{.Image}}', webName), webV2Id);
  assert.equal(await docker('inspect', '-f', '{{.Image}}', updaterName), backendV2Id);
  assert.equal(
    await docker('inspect', '-f', '{{.HostConfig.RestartPolicy.Name}}', backendName),
    'always',
    'Upgraded backend must preserve user restart: always policy',
  );
  const retainedPrevPolicy = await dockerQuiet(
    'inspect',
    '-f',
    '{{.HostConfig.RestartPolicy.Name}}',
    `${backendName}-previous-${upgradeRes.data.planId.slice(0, 12)}`,
  );
  if (retainedPrevPolicy) {
    assert.equal(retainedPrevPolicy, 'no');
  }
  assert.equal(await docker('image', 'inspect', '-f', '{{.Id}}', `${backendRepo}:latest`), backendV2Id);
  assert.equal(await docker('image', 'inspect', '-f', '{{.Id}}', `${webRepo}:latest`), webV2Id);

  const v2HealthRes = await waitForHttp(`http://127.0.0.1:${apiHostPort}/api/system-update/health`, 200, 30_000);
  assert.equal((await v2HealthRes.json()).version, '1.12.2');
});
