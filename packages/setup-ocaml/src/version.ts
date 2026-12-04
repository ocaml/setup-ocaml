import path from "node:path";

import * as semver from "semver";

import type { Octokit } from "./github-client.js";

const isSemverValidRange = (semverVersion: string) =>
  semver.validRange(semverVersion, { loose: true }) !== null;

const parseCompilerVersion = (packagePath: string) => {
  const opamVersion = path
    .basename(packagePath)
    .replace("ocaml-base-compiler.", "");

  const parsed = semver.parse(opamVersion.replace("~", "-"), { loose: true });

  if (parsed === null) {
    return null;
  }

  // WARNING: opam writes OCaml 4 minors below 10 as 4.00, and later minors as 4.14.
  const minor =
    parsed.major < 5 && parsed.minor < 10 ? `0${parsed.minor}` : parsed.minor;

  const prerelease =
    parsed.prerelease.length > 0 ? `-${parsed.prerelease.join(".")}` : "";

  const semverVersion = `${parsed.major}.${minor}.${parsed.patch}${prerelease}`;

  return [semverVersion, opamVersion] as const;
};

const retrieveCompilerVersions = async (octokit: Octokit, repo: string) => {
  const { data: packages } = await octokit.rest.repos.getContent({
    owner: "ocaml",
    path: "packages/ocaml-base-compiler",
    repo,
  });

  if (!Array.isArray(packages)) {
    return new Map<string, string>();
  }

  return new Map(
    packages
      .values()
      .map(({ path: packagePath }) => parseCompilerVersion(packagePath))
      .filter((entry) => entry !== null)
  );
};

const matchVersion = (versions: Map<string, string>, semverVersion: string) => {
  const semverVersions = versions.keys().toArray();

  const stableMatch = semver.maxSatisfying(semverVersions, semverVersion, {
    loose: true,
  });

  if (stableMatch !== null) {
    const opamVersion = versions.get(stableMatch);

    if (opamVersion !== undefined) {
      return opamVersion;
    }
  }

  const prereleaseMatch = semver.maxSatisfying(semverVersions, semverVersion, {
    includePrerelease: true,
    loose: true,
  });

  if (prereleaseMatch !== null) {
    const opamVersion = versions.get(prereleaseMatch);

    if (opamVersion !== undefined) {
      return opamVersion;
    }
  }

  return null;
};

const resolveVersion = async (octokit: Octokit, semverVersion: string) => {
  const versions = await retrieveCompilerVersions(octokit, "opam-repository");
  const match = matchVersion(versions, semverVersion);

  if (match !== null) {
    return match;
  }

  const archivedVersions = await retrieveCompilerVersions(
    octokit,
    "opam-repository-archive"
  );

  for (const [key, opamVersion] of archivedVersions) {
    if (!versions.has(key)) {
      versions.set(key, opamVersion);
    }
  }

  const archivedMatch = matchVersion(versions, semverVersion);

  if (archivedMatch !== null) {
    return archivedMatch;
  }

  throw new Error(
    `Could not find any OCaml compiler version matching '${semverVersion}' in the opam-repository or opam-repository-archive. Please check if you specified a valid version number or version range.`
  );
};

/**
 * Resolves the ocaml-compiler input to an opam compiler package name.
 *
 * @param octokit - GitHub client used to read opam-repository.
 * @param ocamlCompiler - Version, version range, or explicit compiler package.
 * @returns An opam package name such as ocaml-base-compiler.5.5.0.
 */
export const resolveCompiler = async (
  octokit: Octokit,
  ocamlCompiler: string
) => {
  const semverInput = ocamlCompiler.replace("~", "-");

  if (isSemverValidRange(semverInput)) {
    const opamVersion = await resolveVersion(octokit, semverInput);

    return `ocaml-base-compiler.${opamVersion}`;
  }

  return ocamlCompiler;
};
