import * as process from "node:process";

import * as core from "@actions/core";
import { exec } from "@actions/exec";

const installDependencies = async () => {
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

const installOpamDuneLint = async () => {
  await core.group("Installing opam-dune-lint", async () => {
    await exec("opam", ["install", "opam-dune-lint"]);
  });
};

const run = async () => {
  try {
    await installDependencies();
    await installOpamDuneLint();
    await exec("opam", ["lint"]);
    await exec("opam", ["exec", "--", "opam-dune-lint"]);
    process.exit(0);
  } catch (error) {
    core.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
};

void run();
