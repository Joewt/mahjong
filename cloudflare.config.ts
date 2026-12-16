import { bindings, defineConfig, exports } from 'cf/config';
import * as entrypoint from './worker/src/index.ts' with { type: 'cf-worker' };

const WORKER_NAME = 'henan-mahjong';

export default defineConfig({
  worker: {
    name: WORKER_NAME,
    compatibilityDate: '2026-12-16',
    entrypoint,
    domains: ['mahjong.joe.top'],
    assets: {
      notFoundHandling: 'single-page-application',
      runWorkerFirst: ['/api/*', '/admin/api/*', '/ws', '/healthz'],
    },
    observability: {
      enabled: true,
      logs: { enabled: true },
      traces: { enabled: true },
    },
    exports: {
      RoomDurableObject: exports.durableObject({
        storage: 'sqlite',
      }),
      AdminRegistryDurableObject: exports.durableObject({
        storage: 'sqlite',
      }),
    },
    env: {
      ROOMS: bindings.durableObject({
        worker: WORKER_NAME,
        exportName: 'RoomDurableObject',
      }),
      ADMIN_REGISTRY: bindings.durableObject({
        worker: WORKER_NAME,
        exportName: 'AdminRegistryDurableObject',
      }),
      CF_ACCESS_TEAM_DOMAIN: bindings.text('https://lingering-forest-e4c7.cloudflareaccess.com'),
      CF_ACCESS_AUD: bindings.text('94a198af40eabb46232368bc512fee43487c60630d199e18bcc5e08a60801a54'),
      TURNSTILE_SITE_KEY: bindings.text('0x4AAAAAAGyFAe8iyanIyw92'),
      TURNSTILE_HOSTNAMES: bindings.text('mahjong.joe.top'),
    },
  },
});
