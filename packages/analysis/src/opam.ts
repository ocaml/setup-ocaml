import * as core from "@actions/core";
import { exec } from "@actions/exec";

/** Installs the local package's opam dependencies, including tests and docs. */
export const installOpamPackages = async () => {
  await core.group("Installing opam dependencies", async () => {
    await exec("opam", [
      "install",
      "--deps-only",
      "--with-dev-setup",
      "--with-doc",
      "--with-test",
      ".",
    ]);
  });
};

/** Installs dune into the current opam switch. */
export const installDune = async () => {
  await core.group("Installing dune", async () => {
    await exec("opam", ["install", "dune"]);
  });
};
