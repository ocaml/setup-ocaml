import * as core from "@actions/core";
import { exec } from "@actions/exec";

/** Installs the local package's opam dependencies, including tests and docs. */
export const installOpamPackages = async () => {
  await core.group("Installing opam dependencies", async () => {
    await exec("opam", [
      "install",
      "--deps-only",
      "--with-doc",
      "--with-test",
      ".",
    ]);
  });
};

/** Installs opam-dune-lint into the current opam switch. */
export const installOpamDuneLint = async () => {
  await core.group("Installing opam-dune-lint", async () => {
    await exec("opam", ["install", "opam-dune-lint"]);
  });
};
