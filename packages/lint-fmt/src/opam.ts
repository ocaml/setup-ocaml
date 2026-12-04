import * as core from "@actions/core";
import { exec } from "@actions/exec";

/**
 * Installs dune and, when requested, the ocamlformat version from .ocamlformat.
 *
 * @param ocamlformatVersion - ocamlformat version to install, or null to skip it.
 */
export const installFormattingDependencies = async (
  ocamlformatVersion: string | null
) => {
  await core.group("Installing formatting dependencies", async () => {
    const packages = ["dune"];

    if (ocamlformatVersion !== null) {
      packages.push(`ocamlformat=${ocamlformatVersion}`);
    }

    await exec("opam", ["install", ...packages]);
  });
};
