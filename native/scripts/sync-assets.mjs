import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const destination = join(root, 'public', 'tldraw-assets');
mkdirSync(destination, { recursive: true });
for (const folder of ['fonts', 'icons', 'translations', 'embed-icons']) {
  cpSync(join(root, 'node_modules', '@tldraw', 'assets', folder), join(destination, folder), { recursive: true });
}

// Bundle the app SDK once. The sandbox can render an app without a network grant.
const { build } = await import('vite');
const app = await build({
  configFile: false, logLevel: 'silent', publicDir: false,
  build: { write: false, target: 'esnext', rollupOptions: {
    input: join(root, 'src/widgets/room-app-view.ts'), output: { format: 'es', codeSplitting: false },
  } },
});
const chunk = (Array.isArray(app) ? app[0] : app).output.find(item => item.type === 'chunk');
if (!chunk) throw new Error('Missing PRESENT room app bundle.');
writeFileSync(join(destination, 'present-app.js'), chunk.code);
