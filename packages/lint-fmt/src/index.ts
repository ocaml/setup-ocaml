import path from "node:path";
import * as process from "node:process";

import * as core from "@actions/core";
import { exec } from "@actions/exec";

import * as ocamlformat from "./ocamlformat.js";

const nonEmpty = (value: string | undefined) =>
  value !== undefined && value !== "" ? value : undefined;

const workingDirOfEnv = () => {
  const dir = core.getInput("working-directory");
  const base = nonEmpty(process.env.GITHUB_WORKSPACE) ?? process.cwd();

  return path.resolve(base, dir);
};

const installDependencies = async (version: string | null) => {
  await core.group("Installing formatting dependencies", async () => {
    const pkgs =
      version === null ? ["dune"] : ["dune", `ocamlformat=${version}`];

    await exec("opam", ["install", ...pkgs]);
  });
};

const run = async () => {
  try {
    process.chdir(workingDirOfEnv());
    const version = await ocamlformat.findVersion();
    await installDependencies(version);
    await exec("opam", ["exec", "--", "dune", "build", "@fmt"]);
    process.exit(0);
  } catch (error) {
    core.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
};

void run();
