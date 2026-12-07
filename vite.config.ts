import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/hotel-api': {
        target: 'https://ai-interview.azzurrohotels.com:3007',
        changeOrigin: true,
        secure: false,
        rewrite: (path) => path.replace(/^\/hotel-api/, '/api/hotel/v1'),
      },
    },
  },
});
