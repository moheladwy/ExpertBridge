import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const clientRoot = new URL("../", import.meta.url);

function routerPackageFrom(fromPath) {
	const resolved = require.resolve("react-router/package.json", { paths: [fromPath] });
	return { path: resolved, version: JSON.parse(readFileSync(resolved, "utf8")).version };
}

// #453: react-router and react-router-dom must share one react-router copy.
// Two copies mean two router contexts: <Outlet /> imported from one package
// cannot see a router created by the other and silently renders nothing.
test("react-router-dom resolves the same react-router copy as the app", () => {
	const app = routerPackageFrom(clientRoot.pathname);
	const domDir = require.resolve("react-router-dom/package.json", { paths: [clientRoot.pathname] });
	const fromDom = routerPackageFrom(domDir.replace(/package\.json$/, ""));

	assert.equal(fromDom.path, app.path, `react-router-dom uses react-router ${fromDom.version}, the app uses ${app.version}`);
});

test("package.json keeps react-router and react-router-dom on the same major version", () => {
	const { dependencies } = JSON.parse(readFileSync(new URL("package.json", clientRoot), "utf8"));
	const major = (range) => range.replace(/^[^\d]*/, "").split(".")[0];

	assert.equal(major(dependencies["react-router"]), major(dependencies["react-router-dom"]));
});
