import ultracite from "ultracite/oxfmt";
import antiSlop from "ultracite/oxlint/anti-slop";
import core from "ultracite/oxlint/core";
import { jsPluginSettings, selectJsPlugins } from "ultracite/oxlint/js-plugins";
import landmines from "ultracite/oxlint/landmines";
import vitest from "ultracite/oxlint/vitest";
import { defineConfig } from "vite-plus";

const jsPlugins = selectJsPlugins([
  "github",
  "jsdoc-js",
  "react-doctor",
  "sonarjs",
  "tsdoc",
]);

export default defineConfig({
  fmt: ultracite,
  lint: {
    env: core.env,
    extends: [core, vitest, jsPlugins, antiSlop, landmines],
    ignorePatterns: core.ignorePatterns,
    jsPlugins: [...jsPlugins.jsPlugins, ...landmines.jsPlugins],
    options: {
      typeAware: true,
      typeCheck: true,
    },
    settings: jsPluginSettings,
  },
});
