import { Navigation } from "../../../src/design-system/navigation";
import { NavigationBrand } from "../../../src/design-system/identity";
import { ThemeChoice } from "../../../src/design-system/theme";
export default function Demo() {
  return (
    <Navigation
      brand={<NavigationBrand />}
      actions={<ThemeChoice />}
      currentPath="#home"
      items={[
        { href: "#home", label: "Home" },
        { href: "#projects", label: "Projects" },
        { href: "/components", label: "Components", secondary: true },
      ]}
    >
      <h1 id="home">Navigation</h1>
      <p>
        Resize the window to compare the menu, tablet rail and desktop
        navigation.
      </p>
      <h2 id="projects">Projects</h2>
      <p dir="auto" lang="ar">
        نجارة وترميم الأثاث
      </p>
    </Navigation>
  );
}
