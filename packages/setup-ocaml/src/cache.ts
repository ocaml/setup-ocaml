import * as crypto from "node:crypto";

import type { DownloadOptions } from "@actions/cache";
import * as actionsCache from "@actions/cache";
import * as core from "@actions/core";
import { exec, getExecOutput } from "@actions/exec";
import * as github from "@actions/github";
import * as system from "systeminformation";

import * as environment from "./environment.js";
import type * as inputs from "./inputs.js";
import * as paths from "./paths.js";

/** Client that restores and saves GitHub Actions cache entries. */
export type Backend = Pick<
  typeof actionsCache,
  "isFeatureAvailable" | "restoreCache" | "saveCache"
>;

/** Computed key and paths for an opam cache entry. */
export interface Spec {
  readonly key: string;
  readonly paths: readonly string[];
  readonly plainKey: string;
}

/** Parameters required to compute and restore an opam cache entry. */
export interface RestoreOpamOptions {
  readonly client?: Backend;
  readonly compiler: string;
  readonly opamVersion: string;
  readonly prefix: string;
  readonly repos: inputs.Repositories;
  readonly target: inputs.Target;
}

export const duneKeyState = "dune-cache-key";

const duneKeys = (
  host: Pick<environment.T, "arch" | "platform">,
  prefix: string,
  compiler: string
) => {
  const { workflow, job, runId } = github.context;
  const plainKey = [compiler, workflow, job].join(",");
  const hash = crypto.createHash("sha256").update(plainKey).digest("hex");
  const key = `${prefix}-setup-ocaml-dune-${host.platform}-${host.arch}-${hash}-${runId}`;

  const restoreKeys = [
    `${prefix}-setup-ocaml-dune-${host.platform}-${host.arch}-${hash}-`,
    `${prefix}-setup-ocaml-dune-${host.platform}-${host.arch}-`,
  ];

  core.debug(`dune cache key: ${plainKey}`);

  return { key, restoreKeys };
};

const msvcVersion = async () => {
  const { stdout } = await getExecOutput(
    "vswhere",
    ["-latest", "-property", "installationVersion"],
    { silent: true }
  );

  return stdout.trim();
};

const opamPaths = (target: inputs.Target) => {
  const localSwitch = environment.joinPath(
    target.platform,
    target.workspace,
    "_opam"
  );

  const cachePaths = [target.opamRoot, localSwitch];

  if (target.platform === "windows") {
    cachePaths.push(
      target.windowsEnv === "msys2"
        ? paths.toMsys(localSwitch)
        : paths.toCygwin(localSwitch)
    );
  }

  return cachePaths;
};

const createOpamSpec = async ({
  compiler,
  opamVersion,
  prefix,
  repos,
  target,
}: Omit<RestoreOpamOptions, "client">) => {
  const repoUrls = repos.map(([, url]) => url).join(",");

  const [{ release: osRelease }, msvc] = await Promise.all([
    system.osInfo(),
    target.platform === "windows" && target.windowsCompiler === "msvc"
      ? msvcVersion()
      : null,
  ]);

  const sandbox =
    target.platform !== "windows" && target.disableSandboxing
      ? "nosandbox"
      : "sandbox";

  const components = [
    target.platform,
    osRelease,
    target.arch,
    opamVersion,
    compiler,
    repoUrls,
    sandbox,
  ];

  if (target.platform === "windows") {
    components.push(target.windowsEnv, target.windowsCompiler);

    if (msvc !== null) {
      components.push(msvc);
    }
  }

  const plainKey = components.join(",");
  const hash = crypto.createHash("sha256").update(plainKey).digest("hex");

  return {
    plainKey,
    key: `${prefix}-setup-ocaml-opam-${hash}`,
    paths: opamPaths(target),
  } satisfies Spec;
};

const restore = async (
  key: string,
  restoreKeys: string[],
  cachePaths: string[],
  client: Backend,
  options?: DownloadOptions
) => {
  if (!client.isFeatureAvailable()) {
    core.info("Actions cache service feature is unavailable");

    return null;
  }

  try {
    const hit = await client.restoreCache(cachePaths, key, restoreKeys, {
      useAzureSdk: true,
      ...options,
    });

    if (hit === undefined || hit === "") {
      core.info(
        `Cache is not found for input keys: ${[key, ...restoreKeys].join(", ")}`
      );

      return null;
    }

    core.info(`Cache restored from key: ${hit}`);

    return hit;
  } catch (error) {
    core.warning(
      `Failed to restore cache: ${error instanceof Error ? error.message : String(error)}`
    );

    return null;
  }
};

const save = async (key: string, cachePaths: string[], client: Backend) => {
  if (!client.isFeatureAvailable()) {
    core.info("Actions cache service feature is unavailable");

    return;
  }

  try {
    await client.saveCache(cachePaths, key, {
      useAzureSdk: true,
    });
  } catch (error) {
    core.warning(
      `Failed to save cache: ${error instanceof Error ? error.message : String(error)}`
    );
  }
};

/**
 * Restores the dune cache for this compiler and stores its key for the post step.
 *
 * @param host - Target host environment supplying platform, architecture, and Dune cache path.
 * @param prefix - Prefix shared by cache keys for this repository.
 * @param compiler - Compiler package that distinguishes the dune cache.
 * @param client - Cache client. Production uses the GitHub Actions cache.
 */
export const restoreDune = async (
  host: Pick<environment.T, "arch" | "duneCacheRoot" | "platform">,
  prefix: string,
  compiler: string,
  client: Backend = actionsCache
) => {
  await core.group("Restoring dune cache", async () => {
    const { key, restoreKeys } = duneKeys(host, prefix, compiler);
    core.saveState(duneKeyState, key);
    await restore(key, restoreKeys, [host.duneCacheRoot], client);
  });
};

/**
 * Restores the opam root and local switch from the Actions cache and returns the computed cache specification.
 *
 * @param options - Cache parameters, setup target, and optional cache client override.
 * @returns The restored cache key (or null on miss) together with the reusable cache specification.
 */
export const restoreOpam = async ({
  client = actionsCache,
  compiler,
  opamVersion,
  prefix,
  repos,
  target,
}: RestoreOpamOptions) =>
  await core.group("Restoring opam cache", async () => {
    const spec = await createOpamSpec({
      compiler,
      opamVersion,
      prefix,
      repos,
      target,
    });

    core.debug(`opam cache key: ${spec.plainKey}`);

    const hit = await restore(spec.key, [], [...spec.paths], client);

    return { hit, spec };
  });

/**
 * Saves the dune cache under the key recorded during setup.
 *
 * @param host - Host environment supplying the Dune cache directory.
 * @param key - Cache key stored in the action state.
 * @param client - Cache client. Production uses the GitHub Actions cache.
 */
export const saveDune = async (
  host: Pick<environment.T, "duneCacheRoot">,
  key: string,
  client: Backend = actionsCache
) => {
  await core.group("Saving dune cache", async () => {
    await save(key, [host.duneCacheRoot], client);
  });
};

/**
 * Saves the opam root and local switch when this key is not already cached.
 *
 * @param spec - Opam cache specification computed during restore.
 * @param client - Cache client. Production uses the GitHub Actions cache.
 */
export const saveOpam = async (spec: Spec, client: Backend = actionsCache) => {
  await core.group("Saving opam cache", async () => {
    core.debug(`opam cache key: ${spec.plainKey}`);

    const hit = await restore(spec.key, [], [...spec.paths], client, {
      lookupOnly: true,
    });

    if (hit === null) {
      await exec("opam", [
        "clean",
        "--all-switches",
        "--download-cache",
        "--logs",
        "--repo-cache",
        "--untracked",
        "--unused-repositories",
      ]);
      await save(spec.key, [...spec.paths], client);
    } else {
      core.info(
        "Cache entry with the same key, version, and scope already exists"
      );
    }
  });
};
