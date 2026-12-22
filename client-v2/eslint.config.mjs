import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTS from "eslint-config-next/typescript";
export default defineConfig([
  ...nextVitals,
  ...nextTS,
  { settings: { next: { rootDir: ["./", "gallery/"] } } },
  globalIgnores([
    "**/.next/**",
    "**/next-env.d.ts",
    "public/**",
    "gallery/public/**",
  ]),
  {
    files: ["src/**/*.ts", "src/**/*.tsx"],
    rules: {
      "no-restricted-imports": [
        "error",
        { patterns: ["**/client/**", "react-router", "react-router-dom"] },
      ],
    },
  },
]);
