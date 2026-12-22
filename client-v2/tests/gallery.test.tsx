import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { iconNames } from "../src/design-system/icon-names";
import { brandVariants } from "../src/design-system/identity";

test("isolated studio renders the five marks, both themes and every licensed icon by name", async () => {
  assert.ok(existsSync("gallery/app/page.tsx"), "gallery page missing");
  const Page = (await import("../gallery/app/page")).default;
  const studio = renderToStaticMarkup(<Page />);
  for (const name of iconNames)
    assert.ok(studio.includes(`/span/icons/${name}.svg`));
  for (const name of brandVariants)
    assert.ok(studio.includes(`/span/Brand-${name}.svg`));
  assert.match(studio, /Light/);
  assert.match(studio, /Dark/);
  assert.equal(iconNames.length, 53);
  assert.equal(brandVariants.length, 5);
});
test("all Figma child fixtures mount their component with unique IDs", async () => {
  const groups = (await import("../design/variants.json")).default;
  assert.ok(
    existsSync("gallery/app/components/page.tsx"),
    "specimen view missing",
  );
  const Page = (await import("../gallery/app/components/page")).default;
  const { JSDOM } = await import("jsdom");
  const doc = new JSDOM(renderToStaticMarkup(<Page />)).window.document;
  const ids = Array.from(doc.querySelectorAll("[id]"), (el) => el.id);
  assert.equal(ids.length, new Set(ids).size);
  for (const g of groups)
    for (const c of g.children) {
      const example = doc.getElementById(c.fixture);
      assert.ok(example?.querySelector(`[data-span="${g.family}"]`), c.fixture);
      assert.equal(example?.dataset.node, c.node);
    }
});
