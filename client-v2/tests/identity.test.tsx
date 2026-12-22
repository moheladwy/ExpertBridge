import test from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { existsSync } from "node:fs";

test("marks and lockups use local originals; icons are decorative unless named", async () => {
  assert.ok(
    existsSync("src/design-system/identity.tsx"),
    "Span identity not installed",
  );
  const { Brand, Icon } = await import("../src/design-system/identity");
  const lockup = renderToStaticMarkup(<Brand />);
  assert.match(lockup, /src="\/span\/Brand-Lockup.svg"/);
  assert.match(lockup, /alt="ExpertBridge"/);
  assert.match(renderToStaticMarkup(<Brand variant="Mark-Sun" />), /span-ink/);
  assert.match(
    renderToStaticMarkup(<Icon name="bell" />),
    /aria-hidden="true"/,
  );
  assert.match(
    renderToStaticMarkup(<Icon name="bell" label="Alerts" />),
    /aria-label="Alerts"/,
  );
});
