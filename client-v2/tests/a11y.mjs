import assert from "node:assert/strict";
import { createRequire } from "node:module";
const axePath = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
export async function audit(page) {
  if (!(await page.evaluate(() => Boolean(window.axe))))
    await page.addScriptTag({ path: axePath });
  const errors = await page.evaluate(async () => {
    const report = await window.axe.run(document, {
      runOnly: {
        type: "tag",
        values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
      },
    });
    return report.violations.map((v) => [v.id, v.nodes.map((n) => n.target)]);
  });
  assert.deepEqual(errors, []);
}
