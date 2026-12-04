import * as process from "node:process";

import { exec } from "@actions/exec";

/** Builds documentation with `dune build @doc` and fails on odoc warnings. */
export const lintOdoc = async () => {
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
