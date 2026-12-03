/** The same vector mark is rasterised for the desktop and browser icons. */
export function LogoMark({ size = 22 }: { size?: number; glass?: "white" | "indigo" }) {
  return <img className="logo-mark" src="/grabonaut.svg" width={size} height={size} alt="" draggable={false} />;
}

export function BrandTile({ size = 28 }: { size?: number }) {
  return <LogoMark size={size} />;
}
