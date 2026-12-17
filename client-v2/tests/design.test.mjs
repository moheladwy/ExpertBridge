import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
const read = (file) => readFileSync(file, "utf8");
const sha = (path) =>
  createHash("sha256").update(readFileSync(path)).digest("hex");
test("approved Span artwork is installed without external or active SVG content", () => {
  assert.ok(existsSync("design/span-manifest.json"), "missing Span manifest");
  const m = JSON.parse(read("design/span-manifest.json"));
  assert.equal(m.version, "2433227641823907119");
  assert.equal(
    m.sourceSHA256,
    "252a9144c65f5c5641039d83f275676527fa3020a4fd15a1d4f1fcbc9fabf3c4",
  );
  assert.equal(m.assets.length, 58);
  assert.equal(new Set(m.assets.map((a) => a.node)).size, 58);
  assert.equal(m.assets.filter((a) => a.path.includes("/icons/")).length, 53);
  for (const a of m.assets) {
    assert.match(a.node, /^\d+:\d+$/);
    assert.equal(sha(a.path), a.sha256);
    assert.doesNotMatch(
      read(a.path),
      /<(?:script|foreignObject|iframe|image)\b|\bon\w+\s*=|(?:href|src)\s*=\s*["'](?!#)|url\((?!#)/i,
    );
  }
  assert.match(read("public/span/icons/LICENSE.txt"), /Lucide/);
  for (const { path, sha256 } of m.inputs) assert.equal(sha(path), sha256);
  const t = JSON.parse(read("design/tokens.json"));
  const css = read("src/design-system/tokens.css");
  for (const mode of ["light", "dark"])
    for (const [k, v] of Object.entries(t[mode]))
      assert.ok(css.includes(`--${k}: ${v};`));
});
test("every Figma child has exactly one theme/state fixture in the correct component set", () => {
  const m = JSON.parse(read("design/span-manifest.json"));
  assert.ok(m.inventory, "unmapped Figma variants");
  assert.equal(sha(m.inventory.path), m.inventory.sha256);
  const groups = JSON.parse(read(m.inventory.path));
  assert.deepEqual(
    groups.map((s) => [
      `Span / ${s.family}`,
      s.node,
      s.children.map((c) => [
        c.node,
        `Theme=${c.properties.Theme}, State=${c.properties.State}`,
      ]),
    ]),
    JSON.parse(read("design/figma-children.json")),
  );
  const extras = {
    Field: "Invalid",
    Dropdown: "Expanded",
    Notification: "Unread",
    Dialog: "Destructive",
    Media: "Error",
  };
  const expected =
    "Button Field Dropdown Navigation Tabs Card List Table Media Notification Dialog Toast".split(
      " ",
    );
  assert.deepEqual(groups.map((s) => s.family).sort(), expected.sort());
  assert.equal(new Set(groups.map((s) => s.node)).size, 12);
  const ids = new Set(),
    fixtures = new Set();
  for (const group of groups) {
    const states = [
      "Default",
      "Hover",
      "Pressed",
      "Focus",
      "Disabled",
      "Loading",
    ];
    if (extras[group.family]) states.push(extras[group.family]);
    const pairs = new Set();
    for (const {
      node,
      properties: { Theme, State },
      fixture,
    } of group.children) {
      assert.match(node, /^1346:\d+$/);
      ids.add(node);
      fixtures.add(fixture);
      assert.equal(fixture, `${group.family}-${Theme}-${State}`);
      pairs.add(`${Theme}/${State}`);
    }
    assert.deepEqual(
      pairs,
      new Set(["Light", "Dark"].flatMap((t) => states.map((s) => `${t}/${s}`))),
    );
    assert.equal(pairs.size, group.children.length);
  }
  assert.equal(ids.size, 154);
  assert.equal(fixtures.size, 154);
});
