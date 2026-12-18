import { Navigation } from "@/design-system/navigation";
import { NavigationBrand } from "@/design-system/identity";
import { ThemeChoice } from "@/design-system/theme";
import type { ReactNode } from "react";
export function Shell({
  items,
  children,
}: {
  items: { label: string; href: string }[];
  children: ReactNode;
}) {
  return (
    <Navigation
      brand={<NavigationBrand />}
      actions={<ThemeChoice />}
      items={items}
    >
      {children}
    </Navigation>
  );
}
