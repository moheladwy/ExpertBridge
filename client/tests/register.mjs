// Minimal TypeScript loader for Node's test runner. No Vite env files or Firebase.
import { registerHooks } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
const src = fileURLToPath(new URL('../src/', import.meta.url));
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@/lib/util/config') return { url: 'test:config', shortCircuit: true };
    if (specifier === '@/lib/services/TokenManager') return { url: 'test:token', shortCircuit: true };
    if (specifier === '@/hooks/useIsUserLoggedIn') return { url: 'test:auth', shortCircuit: true };
    if (context.parentURL?.endsWith('/useIsUserLoggedIn.ts')) {
      const authMocks = {
        '@/lib/firebase': 'test:firebase',
        '@/lib/firebase/useSignOut': 'test:signout',
        './useCurrentAuthUser': 'test:auth-user',
        './useAuthReady': 'test:auth-ready',
      };
      if (authMocks[specifier]) return { url: authMocks[specifier], shortCircuit: true };
    }
    if (/\/(UpdateProfile|HiringModal)$/.test(specifier)) return { url: 'test:modal', shortCircuit: true };
    if (specifier === '@/app/hooks') return { url: 'test:hooks', shortCircuit: true };
    if (specifier === '@microsoft/signalr') return { url: 'test:signalr', shortCircuit: true };
    const path = specifier.startsWith('@/') ? src + specifier.slice(2)
      : specifier.startsWith('.') && /\.tsx?$/.test(context.parentURL ?? '')
        ? fileURLToPath(new URL(specifier, context.parentURL)) : undefined;
    if (path) {
      for (const suffix of ['', '.ts', '.tsx', '/index.ts']) {
        if (existsSync(path + suffix) && /\.tsx?$/.test(path + suffix))
          return { url: pathToFileURL(path + suffix).href, shortCircuit: true };
      }
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    const mocks = {
      'test:auth': 'export default () => [true, false, undefined, {uid: "synthetic-viewer"}, {id: "viewer"}]',
      'test:firebase': 'export const auth = {}',
      'test:signout': 'export default () => [() => {}]',
      'test:auth-user': 'export const useCurrentAuthUser = () => ({ uid: "synthetic-viewer", emailVerified: true })',
      'test:auth-ready': 'export const useAuthReady = () => ({ isAuthReady: true, isAuthenticated: true })',
      'test:modal': 'export default () => null',
      'test:config': 'export default {VITE_SERVER_URL: "https://synthetic.invalid/api"}',
      'test:token': 'export const tokenManager = {getToken: async () => null, clearCache() {}}',
      'test:hooks': 'export const useAppSelector = () => {throw new Error("Unexpected React hook in mutation")}',
      'test:signalr': 'export class HubConnectionBuilder { withUrl(url, options) { globalThis.__notificationHub?.onUrl?.(url, options); return this } withAutomaticReconnect() { return this } build() { return { start: async () => globalThis.__notificationHub?.onStart?.(), on(event, handler) { globalThis.__notificationHub?.setHandler?.(handler, event); }, stop: async () => { globalThis.__notificationHub?.onStop?.(); } } } }',
    };
    if (url in mocks) return { format: 'module', source: mocks[url], shortCircuit: true };
    if (url.endsWith('.svg')) return { format: 'module', source: 'export default "synthetic.svg"', shortCircuit: true };
    if (/\.tsx?$/.test(url)) return {
      format: 'module', shortCircuit: true,
      source: ts.transpileModule(readFileSync(fileURLToPath(url), 'utf8'), {
        fileName: fileURLToPath(url),
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
      }).outputText,
    };
    return next(url, context);
  },
});
