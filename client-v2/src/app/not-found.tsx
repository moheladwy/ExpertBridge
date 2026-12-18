import { NavigationBrand } from "@/design-system/identity";
export default function Missing() {
  return (
    <main className="notice">
      <NavigationBrand />
      <p className="kicker">404</p>
      <h1>Page not found</h1>
      <p>This link may be incorrect, or the page may have been removed.</p>
    </main>
  );
}
