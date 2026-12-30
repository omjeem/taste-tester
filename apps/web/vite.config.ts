import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

// While developing, the API runs on its own port: PORT in the .env file of the project.
const { PORT = '3000' } = loadEnv('development', `${import.meta.dirname}/../..`, 'PORT');
const target = `http://localhost:${PORT}`;
// The API only accepts changes that come from its own address.
const api = { target, headers: { origin: target } };

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { port: 5173, proxy: { '/api': api, '/auth': api, '/cli.tgz': api } },
});
