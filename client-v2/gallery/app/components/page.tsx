import Link from "next/link";
import sets from "../../../design/variants.json";
import { Brand } from "../../../src/design-system/identity";
import { ThemeChoice } from "../../../src/design-system/theme";
import { Specimen, Playground } from "./specimen";
export default function Components() {
  return (
    <>
      <a href="#overview" className="skip">
        Skip to library
      </a>
      <header className="bar">
        <div>
          <Brand variant="Reverse" />
          <span>Design library</span>
          <ThemeChoice />
        </div>
      </header>
      <div className="catalog">
        <nav aria-label="Library sections">
          <Link href="/">← Foundations</Link>
          <a href="#overview">Playground</a>
          {sets.map(({ family }) => (
            <a key={family} href={"#" + family}>
              {family}
            </a>
          ))}
        </nav>
        <main id="overview" tabIndex={-1}>
          <section>
            <p className="kicker">Span / Interaction</p>
            <h1>Components</h1>
            <p>
              Try the controls here or{" "}
              <Link href="/navigation">
                open the responsive navigation demo
              </Link>
              . Each example below links to its Figma source. Hover, pressed and
              focus are pinned for comparison.
            </p>
            <Playground />
          </section>
          {sets.map(({ family, children }, i) => (
            <section key={family} id={family} className="family">
              <p className="kicker">
                {String(i + 1).padStart(2, "0")} / {children.length} variants
              </p>
              <h2>{family}</h2>
              <div className="specimens">
                {children.map(
                  ({ fixture, node, properties: { Theme, State } }) => (
                    <div
                      id={fixture}
                      key={node}
                      className={"specimen " + Theme.toLowerCase()}
                      data-node={node}
                      data-preview={State}
                    >
                      <a
                        href={`https://www.figma.com/design/HvfmixKD8swRqucbFpgVkd/ExpertBridge?node-id=${node.replace(":", "-")}`}
                        aria-label={`${family} ${Theme} ${State} in Figma`}
                      >
                        {Theme} / {State} ↗
                      </a>
                      <div className="sample" inert>
                        <Specimen family={family} theme={Theme} state={State} />
                      </div>
                    </div>
                  ),
                )}
              </div>
            </section>
          ))}
        </main>
      </div>
    </>
  );
}
