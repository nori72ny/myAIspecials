import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'path';
import { fileURLToPath } from 'node:url';
import {defineConfig, type Plugin} from 'vite';
import {createOriginApp} from './src/server/createOriginApp';

const configDir = path.dirname(fileURLToPath(import.meta.url));

function originBrandRasterPlugin(): Plugin {
  return {
    name: 'origin-brand-raster',
    configResolved() {
      execFileSync(process.execPath, [path.resolve(configDir, 'scripts/generate-origin-brand-icons.mjs')], {
        cwd: configDir,
        stdio: 'inherit',
      });
    },
  };
}

function originPwaReleasePlugin(): Plugin {
  return {
    name: 'origin-pwa-release',
    async closeBundle() {
      const workerPath = path.resolve(configDir, 'dist/sw.js');
      const worker = await readFile(workerPath, 'utf8').catch(() => {
        throw new Error('ORIGIN_PWA_WORKER_MISSING');
      });

      const candidate = process.env.VERCEL_GIT_COMMIT_SHA ?? process.env.GITHUB_SHA ?? '';
      const releaseSha = /^[a-f0-9]{40}$/i.test(candidate) ? candidate.toLowerCase() : 'development';
      if (process.env.VERCEL === '1' && releaseSha === 'development') {
        throw new Error('ORIGIN_PWA_RELEASE_SHA_MISSING');
      }
      if (!worker.includes('__ORIGIN_RELEASE_SHA__')) {
        throw new Error('ORIGIN_PWA_RELEASE_PLACEHOLDER_MISSING');
      }
      await writeFile(workerPath, worker.replaceAll('__ORIGIN_RELEASE_SHA__', releaseSha), 'utf8');
    },
  };
}


function originGestureWasmPlugin(): Plugin {
  return {
    name: 'origin-gesture-wasm',
    async closeBundle() {
      const src = path.resolve(configDir, 'node_modules/@mediapipe/tasks-vision/wasm');
      const dst = path.resolve(configDir, 'dist/mediapipe-wasm');
      await mkdir(dst, { recursive: true });
      for (const file of ['vision_wasm_internal.js','vision_wasm_internal.wasm','vision_wasm_nosimd_internal.js','vision_wasm_nosimd_internal.wasm']) {
        await copyFile(path.join(src, file), path.join(dst, file));
      }
    },
  };
}

function originApiDevPlugin(): Plugin {
  return {
    name: 'origin-api-dev',
    configureServer(server) {
      server.middlewares.use(createOriginApp());
    },
  };
}

export default defineConfig(() => {
  return {
    // Hosted Coding verification mounts trusted dependencies read-only. Keep
    // Vite/Vitest caches in the sandbox tmpfs so repository checks never need
    // write access to node_modules.
    cacheDir: process.env.ORIGIN_ISOLATED_VERIFY === 'true' ? '/tmp/origin-vite-cache' : undefined,
    plugins: [originGestureWasmPlugin(), originBrandRasterPlugin(), originApiDevPlugin(), originPwaReleasePlugin(), react(), tailwindcss()],
    resolve: {
      alias: {
        '@': path.resolve(configDir, '.'),
        '@origin/domain': path.resolve(configDir, './packages/domain/src/index.ts')
      },
    },
    server: {
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
    test: {
      globals: true,
      environment: 'jsdom',
      exclude: [
        '**/node_modules/**',
        '**/dist/**',
        '**/tests/e2e/**',
        '**/tests/api/**',
      ],
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (!id.includes('node_modules') && (id.includes('/src/security/') || id.includes('/src/agent/'))) {
              return 'vendor-crypto';
            }
            if (id.includes('node_modules')) {
              if (id.includes('react-dom') || id.includes('/react/') || id.includes('react@') || id.includes('/scheduler/')) {
                return 'vendor-core';
              }
              if (id.includes('react-markdown') || id.includes('remark') || id.includes('rehype') || id.includes('unified') || id.includes('micromark') || id.includes('mdast') || id.includes('hast')) {
                return 'vendor-markdown';
              }
              // DOMPurify is used by the entry itself (App), so it
              // must not share the markdown chunk: that pinned
              // vendor-markdown into the initial modulepreload even
              // after the answer renderer became lazy (UI/UX
              // re-inspection fix, 2026-12-26, candidate 2).
              if (id.includes('dompurify')) {
                return 'vendor-libs';
              }
              return 'vendor-libs';
            }
          }
        }
      }
    },
  };
});
