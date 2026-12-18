import Image from "next/image";
import type { iconNames } from "./icon-names";

export const brandVariants = [
  "Lockup",
  "Reverse",
  "Mark-Tide",
  "Mark-Ink",
  "Mark-Sun",
] as const;
export type BrandVariant = (typeof brandVariants)[number];
export function Brand({
  variant = "Lockup",
  decorative = false,
}: {
  variant?: BrandVariant;
  decorative?: boolean;
}) {
  const reverse = variant === "Reverse" || variant === "Mark-Sun";
  return (
    <span
      data-artwork={variant}
      className={`span-brand ${reverse ? "span-ink" : "span-paper"}`}
    >
      <Image
        src={`/span/Brand-${variant}.svg`}
        alt={decorative ? "" : "ExpertBridge"}
        width={variant.startsWith("Mark-") ? 36 : 194}
        height={36}
        unoptimized
      />
    </span>
  );
}

export type IconName = (typeof iconNames)[number];
export function Icon({ name, label }: { name: IconName; label?: string }) {
  // A mask lets the current text color paint the exact local SVG strokes.
  return (
    <span
      className="span-icon"
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      style={{ maskImage: `url(/span/icons/${name}.svg)` }}
    />
  );
}

/** Each scheme uses its own original artwork. CSS picks the visible one before hydration. */
export function NavigationBrand() {
  return (
    <span className="span-nav-brand">
      <Brand variant="Mark-Tide" />
      <Brand variant="Mark-Sun" />
      <Brand variant="Lockup" />
      <Brand variant="Reverse" />
    </span>
  );
}
