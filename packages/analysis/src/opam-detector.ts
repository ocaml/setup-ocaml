import type { Package } from "@github/dependency-submission-toolkit";
import {
  BuildTarget,
  PackageCache,
} from "@github/dependency-submission-toolkit";
import { PackageURL } from "packageurl-js";
import { z } from "zod";

const dependencySchema = z.object({
  get dependencies() {
    return z.array(dependencySchema);
  },
  name: z.string(),
  version: z.string(),
});

type Dependency = z.infer<typeof dependencySchema>;

export const outputSchema = z.object({
  tree: z.array(dependencySchema),
});

type Output = z.infer<typeof outputSchema>;

const purlOfDependency = ({ name, version }: Dependency) =>
  new PackageURL("opam", undefined, name, version, undefined, undefined);

const collect = (
  cache: PackageCache,
  expanded: Set<string>,
  deps: readonly Dependency[]
) =>
  deps.map((dep) => {
    const pkg = cache.package(purlOfDependency(dep));
    const id = pkg.packageID();

    if (dep.dependencies.length === 0 || expanded.has(id)) {
      return pkg;
    }

    expanded.add(id);

    const nested: Package[] = collect(cache, expanded, dep.dependencies);

    return pkg.dependsOnPackages([...new Set(nested)]);
  });

/**
 * Builds a dependency-submission target from one opam tree.
 *
 * @param t - Parsed opam tree for a single package file.
 * @param filePath - Package file path relative to the workspace.
 * @returns The build target and its direct dependencies.
 */
export const toBuildTargetExn = (t: Output, filePath: string) => {
  const [root] = t.tree;

  if (root === undefined) {
    throw new Error(
      "No opam dependencies were found. Please ensure the opam file is valid and contains dependencies."
    );
  }

  const cache = new PackageCache();
  const expanded = new Set<string>();
  const directDeps = collect(cache, expanded, root.dependencies);
  const target = new BuildTarget(root.name, filePath);

  for (const dep of directDeps) {
    target.addBuildDependency(dep);
  }

  return target;
};
