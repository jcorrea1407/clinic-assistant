import type { BuildOptions } from "esbuild";

/** Bundles widget/ into one classic script, public/widget.js, which Vercel serves as a static file. */
export const widgetBuild: BuildOptions = {
  entryPoints: ["widget/index.ts"],
  outfile: "public/widget.js",
  bundle: true,
  format: "iife",
  // Safari 15.4 brought <dialog>; older browsers aren't supported.
  target: ["es2020", "safari15.4"],
  minify: true,
  legalComments: "none",
};

