import { resolve } from "node:path";
const config = {
  turbopack: { root: resolve(import.meta.dirname, "..") },
  devIndicators: false,
  poweredByHeader: false,
};
export default config;
