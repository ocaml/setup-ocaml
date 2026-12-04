import { exec } from "@actions/exec";

/** Checks formatting with `dune build @fmt`. */
export const checkFmt = async () => {
  await exec("opam", ["exec", "--", "dune", "build", "@fmt"]);
};
