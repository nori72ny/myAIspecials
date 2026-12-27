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

// Boot-load diet (2026-12-27): every @fontsource weight ships ~125
// unicode-range faces, each listing a woff2 AND a legacy woff URL.
// The woff fallback is dead weight in the render-blocking CSS for
// every browser this PWA targets (woff2 is universal since ~2016;
// Pixel/iPad/PC Chrome+Safari all take it), and it cost ~150KB raw /
// ~64KB gzip of the initial stylesheet. Strip only the woff source;
// the woff2 subsets and unicode ranges are untouched, so glyph
// coverage and font-display behaviour do not change.
function originFontCssDietPlugin(): Plugin {
  return {
    name: 'origin-font-css-diet',
    enforce: 'pre',
    transform(code, id) {
      if (!id.includes('@fontsource') || !id.split('?')[0].endsWith('.css')) return null;
      const stripped = code.replace(/,\s*url\([^)]*\.woff\)\s*format\(['"]woff['"]\)/g, '');
      return stripped === code ? null : { code: stripped, map: null };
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
    plugins: [originGestureWasmPlugin(), originBrandRasterPlugin(), originApiDevPlugin(), originPwaReleasePlugin(), originFontCssDietPlugin(), react(), tailwindcss()],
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
      // Boot-load diet (2026-12-27): never base64-inline font subsets
      // into the render-blocking CSS. Vite's default 4KB inline limit
      // embedded 48 small unicode-range subsets (~154KB raw) in the
      // initial stylesheet whether or not the page used those glyphs.
      // As separate files they download only when a matching glyph is
      // actually rendered, like every larger subset already does.
      assetsInlineLimit(filePath) {
        if (/\.(?:woff2?|ttf|otf)$/i.test(filePath)) return false;
        return undefined;
      },
      rollupOptions: {
        output: {
          // Boot-load diet (2026-12-27): pin ONLY React core. The
          // previous rule forced every other node_modules package into
          // one 'vendor-libs' chunk and src/security+src/agent into
          // 'vendor-crypto', which silently defeated every dynamic
          // import boundary: @mediapipe/tasks-vision (gesture camera,
          // dynamic import) and framer-motion/motion-dom (settings
          // modal only, lazy) were modulepreloaded on first paint,
          // and lazy-only agent/security modules rode along too.
          // Returning undefined lets Rollup split along the real
          // static/dynamic graph: entry-shared code stays initial,
          // lazy-only code leaves the initial transfer.
          manualChunks(id) {
            if (id.includes('node_modules') && (id.includes('react-dom') || id.includes('/react/') || id.includes('react@') || id.includes('/scheduler/'))) {
              return 'vendor-core';
            }
            return undefined;
          }
        }
      }
    },
  };
});
