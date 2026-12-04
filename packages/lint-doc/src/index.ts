import path from "node:path";
import * as process from "node:process";

import * as core from "@actions/core";
import { exec } from "@actions/exec";

const nonEmpty = (value: string | undefined) =>
  value !== undefined && value !== "" ? value : undefined;

const workingDirOfEnv = () => {
  const dir = core.getInput("working-directory");
  const base = nonEmpty(process.env.GITHUB_WORKSPACE) ?? process.cwd();

  return path.resolve(base, dir);
};

const installDependencies = async () => {
  await core.group("Installing opam dependencies", async () => {
    await exec("opam", ["install", "--deps-only", "--with-doc", "."]);
  });
};

const installOdoc = async () => {
  await core.group("Installing odoc", async () => {
    await exec("opam", ["install", "dune", "odoc>=1.5.0"]);
  });
};

const checkDocExn = async () => {
  const exitCode = await exec("opam", ["exec", "--", "dune", "build", "@doc"], {
    env: {
      ...process.env,
      ODOC_WARN_ERROR: "true",
    },
    ignoreReturnCode: true,
  });

  if (exitCode !== 0) {
    throw new Error(
      "Odoc build failed. The 'dune build @doc' command exited with a non-zero status. Please check your odoc comments for errors."
    );
  }
};

const run = async () => {
  try {
    process.chdir(workingDirOfEnv());
    await installDependencies();
    await installOdoc();
    await checkDocExn();
    process.exit(0);
  } catch (error) {
    core.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
};

void run();
