import path from 'path';
import { createRequire } from 'module';
import { defineConfig, loadEnv } from 'vite';

const require = createRequire(import.meta.url);
const reactDir = path.dirname(require.resolve('react/package.json'));
const reactDomDir = path.dirname(require.resolve('react-dom/package.json'));
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';
import { validateAnalyticsEnv, validateEnv } from './lib/env';

export default defineConfig(({ mode }) => {
    const env = loadEnv(mode, '.', '');

    // Validate analytics environment variables (strict format check + missing warnings)
    validateAnalyticsEnv(env, mode);

    // Validate full environment variables at build/dev startup
    try {
      validateEnv(env);
    } catch {
      console.warn('⚠️ Environment validation failed. Some features may not work.');
    }

    return {
      base: '/',
      server: {
        port: 3000,
        host: '0.0.0.0',
      },
      plugins: [
        react(),
        tailwindcss(),
        VitePWA({
          registerType: 'autoUpdate',
          manifest: false,
          includeAssets: ['favicon.svg', 'logo.svg', 'manifest.json'],
          workbox: {
            globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}'],
            maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
            navigateFallback: '/index.html',
            navigateFallbackDenylist: [/^\/api\//],
            runtimeCaching: [
              {
                // Never cache Razorpay checkout scripts
                urlPattern: /^https:\/\/checkout\.razorpay\.com\/.*/i,
                handler: 'NetworkOnly',
              },
              {
                // Never cache authenticated API calls or mutations
                urlPattern: ({ url }) => url.pathname.startsWith('/api/'),
                handler: 'NetworkOnly',
              },
            ],
          },
        }),
      ],
      build: {
        rollupOptions: {
          output: {
            manualChunks(id) {
              const normalizedId = id.replace(/\\/g, '/');
              if (!normalizedId.includes('/node_modules/')) return;
              if (
                normalizedId.includes('/node_modules/react/') ||
                normalizedId.includes('/node_modules/react-dom/') ||
                normalizedId.includes('/node_modules/react-router/') ||
                normalizedId.includes('/node_modules/react-router-dom/') ||
                normalizedId.includes('/node_modules/scheduler/') ||
                normalizedId.includes('/node_modules/clsx/')
              ) {
                return 'react-vendor';
              }
              if (
                normalizedId.includes('/node_modules/firebase/') ||
                normalizedId.includes('/node_modules/@firebase/')
              ) {
                return 'firebase-vendor';
              }
              if (
                normalizedId.includes('/node_modules/recharts/') ||
                normalizedId.includes('/node_modules/d3-') ||
                normalizedId.includes('/node_modules/victory-vendor/')
              ) {
                return 'charts-vendor';
              }
              if (
                normalizedId.includes('/node_modules/motion/') ||
                normalizedId.includes('/node_modules/motion-dom/') ||
                normalizedId.includes('/node_modules/motion-utils/') ||
                normalizedId.includes('/node_modules/framer-motion/')
              ) {
                return 'motion-vendor';
              }
              if (normalizedId.includes('/node_modules/@google/genai/')) {
                return 'genai-vendor';
              }
            },
          },
        },
      },
      optimizeDeps: { exclude: ['@dimforge/rapier3d-compat', '@mediapipe/tasks-vision'] },
      test: {
        globals: true,
        environment: 'jsdom',
        setupFiles: './src/test/setup.ts',
        deps: {
          optimizer: {
            client: {
              enabled: true,
              include: [
                'react',
                'react-dom',
                'react-dom/client',
                '@testing-library/react',
                '@radix-ui/react-dialog',
                'react-router',
                'react-router-dom',
                'react-error-boundary',
                'react-helmet-async',
              ],
            },
          },
        },
        server: {
          deps: {
            inline: [/@testing-library\/react/],
          },
        },
      },
      define: {
        'process.env.API_KEY': JSON.stringify(env.GEMINI_API_KEY),
        'process.env.GEMINI_API_KEY': JSON.stringify(env.GEMINI_API_KEY)
      },
      resolve: {
        alias: {
          '@': path.resolve(__dirname, '.'),
          react: reactDir,
          'react-dom': reactDomDir,
        },
        dedupe: [
          'react',
          'react-dom',
          'react-router',
          'react-router-dom',
          'three',
          '@react-three/fiber',
          '@react-three/drei'
        ]
      }
    };
});
