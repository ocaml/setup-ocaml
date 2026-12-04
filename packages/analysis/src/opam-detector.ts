import type { Package } from "@github/dependency-submission-toolkit";
import {
  BuildTarget,
  PackageCache,
} from "@github/dependency-submission-toolkit";
import { PackageURL } from "packageurl-js";
import { z } from "zod";

const OpamDependencySchema = z.object({
  get dependencies() {
    return z.array(OpamDependencySchema);
  },
  name: z.string(),
  version: z.string(),
});

type OpamDependency = z.infer<typeof OpamDependencySchema>;

export const OpamOutputSchema = z.object({
  tree: z.array(OpamDependencySchema),
});

type OpamOutput = z.infer<typeof OpamOutputSchema>;

const parseDependencies = (
  cache: PackageCache,
  dependencies: OpamDependency[]
) => {
  const packages: Package[] = dependencies.map((dependency) => {
    const purl = new PackageURL(
      "opam",
      undefined,
      dependency.name,
      dependency.version,
      undefined,
      undefined
    );

    if (cache.hasPackage(purl)) {
      return cache.package(purl);
    }

    const nested: Package[] = parseDependencies(cache, dependency.dependencies);
    const pkgs = new Set(nested);

    return cache.package(purl).dependsOnPackages(pkgs.values().toArray());
  });

  return packages;
};

/**
 * Builds a dependency-submission target from one opam tree.
 *
 * @param output - Parsed opam tree for a single package file.
 * @param filePath - Package file path relative to the workspace.
 * @returns The build target and its direct dependencies.
 */
export const createBuildTarget = (output: OpamOutput, filePath: string) => {
  const opamPackage = output.tree.at(0);

  if (!opamPackage) {
    throw new Error(
      "No opam dependencies were found. Please ensure the opam file is valid and contains dependencies."
    );
  }

  const cache = new PackageCache();

  const topLevelDependencies = parseDependencies(
    cache,
    opamPackage.dependencies
  );

  const buildTarget = new BuildTarget(opamPackage.name, filePath);

  for (const topLevelDependency of topLevelDependencies) {
    buildTarget.addBuildDependency(topLevelDependency);
  }

  return buildTarget;
};
