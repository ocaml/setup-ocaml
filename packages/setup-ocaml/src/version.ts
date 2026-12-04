import path from "node:path";

import * as semver from "semver";

import type * as githubClient from "./github-client.js";

const compilerPackagePrefix = "ocaml-base-compiler.";

const normalisePrerelease = (version: string) =>
  version.replaceAll(/(?<=[0-9A-Za-z])~/gu, "-");

const isValidRange = (range: string) =>
  semver.validRange(range, { loose: true }) !== null;

const ofPackagePath = (pkgPath: string) => {
  const base = path.posix.basename(pkgPath);

  if (!base.startsWith(compilerPackagePrefix)) {
    return null;
  }

  const opamVersion = base.slice(compilerPackagePrefix.length);

  const parsed = semver.parse(normalisePrerelease(opamVersion), {
    loose: true,
  });

  if (parsed === null) {
    return null;
  }

  return [parsed.version, opamVersion] as const;
};

const fetchVersions = async (
  client: githubClient.T,
  { repo }: { readonly repo: string }
) => {
  const { data: entries } = await client.rest.repos.getContent({
    owner: "ocaml",
    path: "packages/ocaml-base-compiler",
    repo,
  });

  if (!Array.isArray(entries)) {
    return new Map<string, string>();
  }

  return new Map(
    entries
      .values()
      .map(({ path: pkgPath }) => ofPackagePath(pkgPath))
      .filter((entry) => entry !== null)
  );
};

const findMatch = (
  versions: ReadonlyMap<string, string>,
  { range }: { readonly range: string }
) => {
  const keys = [...versions.keys()];

  const match =
    semver.maxSatisfying(keys, range, { loose: true }) ??
    semver.maxSatisfying(keys, range, {
      includePrerelease: true,
      loose: true,
    });

  return match === null ? null : (versions.get(match) ?? null);
};

const resolveVersionExn = async (
  client: githubClient.T,
  { range }: { readonly range: string }
) => {
  const versions = await fetchVersions(client, { repo: "opam-repository" });
  const match = findMatch(versions, { range });

  if (match !== null) {
    return match;
  }

  const archived = await fetchVersions(client, {
    repo: "opam-repository-archive",
  });

  const merged = new Map([...archived, ...versions]);
  const archivedMatch = findMatch(merged, { range });

  if (archivedMatch !== null) {
    return archivedMatch;
  }

  throw new Error(
    `Could not find any OCaml compiler version matching '${range}' in the opam-repository or opam-repository-archive. Please check if you specified a valid version number or version range.`
  );
};

/**
 * Resolves the ocaml-compiler input to an opam compiler package name.
 *
 * @param client - GitHub client used to read opam-repository.
 * @param spec - Version, version range, or explicit compiler package.
 * @returns An opam package name such as ocaml-base-compiler.5.5.0.
 */
export const resolveExn = async (client: githubClient.T, spec: string) => {
  const range = normalisePrerelease(spec);

  if (isValidRange(range)) {
    const version = await resolveVersionExn(client, { range });

    return `${compilerPackagePrefix}${version}`;
  }

  return spec;
};
