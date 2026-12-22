import Link from "next/link";
import { Brand, Icon, brandVariants } from "../../src/design-system/identity";
import { iconNames } from "../../src/design-system/icon-names";
import { ThemeChoice } from "../../src/design-system/theme";
import tokens from "../../design/tokens.json";
import manifest from "../../design/span-manifest.json";
export default function Page() {
  return (
    <>
      <a href="#main" className="skip">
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
          <Link href="/components">Components →</Link>
          <a href="#brand">Brand assets</a>
          <a href="#colour">Colour</a>
          <a href="#type">Typography</a>
          <a href="#icons">Icons</a>
        </nav>
        <main id="main" tabIndex={-1}>
          <section id="brand">
            <p className="kicker">01 / Identity</p>
            <h1>Span</h1>
            <p>
              Use the twin arrow at 24 px or larger. Keep a quarter of its width
              clear on every side.
            </p>
            <div className="marks">
              {brandVariants.map((variant) => (
                <figure
                  key={variant}
                  className={
                    variant === "Reverse" || variant === "Mark-Sun"
                      ? "span-ink"
                      : "span-paper"
                  }
                >
                  <Brand variant={variant} />
                  <figcaption>{variant.replace("-", " · ")}</figcaption>
                </figure>
              ))}
            </div>
          </section>
          <section id="colour">
            <p className="kicker">02 / Theme</p>
            <h2>Semantic colour</h2>
            <table>
              <thead>
                <tr>
                  <th>Role</th>
                  <th>Light</th>
                  <th>Dark</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(tokens.light).map(([role, light]) => (
                  <tr key={role}>
                    <th scope="row">{role}</th>
                    {[light, tokens.dark[role as keyof typeof tokens.dark]].map(
                      (tone, i) => (
                        <td key={i}>
                          <span
                            className="swatch"
                            style={{ background: tone }}
                          />
                          {tone}
                        </td>
                      ),
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
          <section id="type">
            <p className="kicker">03 / Type</p>
            <h2>Typography</h2>
            <dl>
              {[
                ["Manrope", "Build oak bookshelves"],
                ["Source Sans 3", "Nour sent you an offer."],
                ["IBM Plex Mono", "MAADI / CARPENTRY"],
                ["Noto Sans Arabic", "نجارة وترميم الأثاث"],
              ].map(([face, sample], i) => (
                <div key={face}>
                  <dt>{face}</dt>
                  <dd
                    style={{ fontFamily: face }}
                    lang={i === 3 ? "ar" : "en"}
                    dir="auto"
                  >
                    {sample}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
          <section id="icons">
            <p className="kicker">04 / Lucide</p>
            <h2>Icons</h2>
            <p>
              24 px with a 2 px stroke. Give icon-only buttons an accessible
              name.
            </p>
            <ul className="icons">
              {iconNames.map((name) => (
                <li key={name}>
                  <Icon name={name} />
                  {name}
                </li>
              ))}
            </ul>
          </section>
          <footer>
            Source:{" "}
            <a
              href={`https://www.figma.com/design/${manifest.fileKey}/ExpertBridge?node-id=1346-258`}
            >
              Span in Figma
            </a>{" "}
            · <a href="/span/icons/LICENSE.txt">Lucide license</a>
          </footer>
        </main>
      </div>
    </>
  );
}
