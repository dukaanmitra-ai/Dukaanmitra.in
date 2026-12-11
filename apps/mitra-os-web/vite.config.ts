import path from 'path';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';
import { validateEnv } from './lib/env';

export default defineConfig(({ mode }) => {
    const env = loadEnv(mode, '.', '');
    
    // Validate environment variables at build/dev startup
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
      optimizeDeps: { exclude: ['@dimforge/rapier3d-compat', '@mediapipe/tasks-vision'] },
      test: {
        globals: true,
        environment: 'jsdom',
        setupFiles: './src/test/setup.ts',
      },
      define: {
        'process.env.API_KEY': JSON.stringify(env.GEMINI_API_KEY),
        'process.env.GEMINI_API_KEY': JSON.stringify(env.GEMINI_API_KEY)
      },
      resolve: {
        alias: {
          '@': path.resolve(__dirname, '.'),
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
