import * as fs from "node:fs/promises";
import * as os from "node:os";
import path from "node:path";
import * as process from "node:process";

import * as core from "@actions/core";
import { exec } from "@actions/exec";
import * as glob from "@actions/glob";
import {
  Snapshot,
  submitSnapshot,
} from "@github/dependency-submission-toolkit";

import * as opamDetector from "./opam-detector.js";

const nonEmpty = (value: string | undefined) =>
  value !== undefined && value !== "" ? value : undefined;

const workspaceOfEnv = () =>
  nonEmpty(process.env.GITHUB_WORKSPACE) ?? process.cwd();

const installDependencies = async () => {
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

const installDune = async () => {
  await core.group("Installing dune", async () => {
    await exec("opam", ["install", "dune"]);
  });
};

const manifestOfFile = async ({
  filePath,
  workspace,
}: {
  readonly filePath: string;
  readonly workspace: string;
}) => {
  const tmpDir = await fs.mkdtemp(
    path.join(os.tmpdir(), "setup-ocaml-opam-tree-")
  );

  try {
    const tmpJson = path.join(tmpDir, "tmp.json");
    const { name } = path.parse(filePath);

    await exec(
      "opam",
      [
        "tree",
        "--with-dev-setup",
        "--with-doc",
        "--with-test",
        `--json=${tmpJson}`,
        name,
      ],
      { silent: true }
    );

    const output = opamDetector.outputSchema.parse(
      JSON.parse(await fs.readFile(tmpJson, "utf-8"))
    );

    const relPath = path.normalize(path.relative(workspace, filePath));

    return opamDetector.toBuildTargetExn(output, { filePath: relPath });
  } finally {
    await fs.rm(tmpDir, { force: true, recursive: true });
  }
};

/** Installs opam dependencies and submits dependency snapshots for `*.opam` files. */
export const run = async () => {
  await installDependencies();
  await installDune();

  const snapshot = new Snapshot({
    name: "ocaml/setup-ocaml/analysis",
    url: "https://github.com/ocaml/setup-ocaml/tree/master/analysis",
    version: "0.0.0",
  });

  const globber = await glob.create("*.opam");
  const files = await globber.glob();
  const workspace = workspaceOfEnv();

  for (const filePath of files) {
    // oxlint-disable-next-line no-await-in-loop -- run opam for one package at a time
    snapshot.addManifest(await manifestOfFile({ filePath, workspace }));
  }

  await submitSnapshot(snapshot);
};
