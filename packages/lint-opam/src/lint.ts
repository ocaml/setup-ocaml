import { exec } from "@actions/exec";

/** Runs `opam lint` in the current directory. */
export const opamLint = async () => {
  await exec("opam", ["lint"]);
};

/** Runs `opam-dune-lint` in the current directory. */
export const opamDuneLint = async () => {
  await exec("opam", ["exec", "--", "opam-dune-lint"]);
};
