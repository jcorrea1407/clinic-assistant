import * as esbuild from "esbuild";
import { widgetBuild } from "./widget-build.js";

// npm run build:widget, part of npm run build.
await esbuild.build(widgetBuild);
