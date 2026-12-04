import * as crypto from "node:crypto";
import path from "node:path";

import type { DownloadOptions } from "@actions/cache";
import * as cache from "@actions/cache";
import * as core from "@actions/core";
import { exec, getExecOutput } from "@actions/exec";
import * as github from "@actions/github";
import * as system from "systeminformation";

import {
  ARCHITECTURE,
  DUNE_CACHE_ROOT,
  GITHUB_WORKSPACE,
  OPAM_ROOT,
  PLATFORM,
} from "./constants.js";
import type { Inputs, WindowsEnvironment } from "./inputs.js";
import { toCygwinPath, toMsysPath } from "./paths.js";

/** Client that restores and saves GitHub Actions cache entries. */
export type ActionsCache = Pick<
  typeof cache,
  "isFeatureAvailable" | "restoreCache" | "saveCache"
>;

export const DUNE_CACHE_KEY_STATE = "dune-cache-key";

const composeDuneCacheKeys = (cachePrefix: string, ocamlCompiler: string) => {
  const { workflow, job, runId } = github.context;
  const plainKey = [ocamlCompiler, workflow, job].join(",");
  const hash = crypto.createHash("sha256").update(plainKey).digest("hex");
  const key = `${cachePrefix}-setup-ocaml-dune-${PLATFORM}-${ARCHITECTURE}-${hash}-${runId}`;

  const restoreKeys = [
    key,
    `${cachePrefix}-setup-ocaml-dune-${PLATFORM}-${ARCHITECTURE}-${hash}-`,
    `${cachePrefix}-setup-ocaml-dune-${PLATFORM}-${ARCHITECTURE}-`,
  ];

  core.debug(`dune cache key: ${plainKey}`);

  return { key, restoreKeys };
};

const getMsvcVersion = async () => {
  const { stdout } = await getExecOutput(
    "vswhere",
    ["-latest", "-property", "installationVersion"],
    { silent: true }
  );

  return stdout.trim();
};

const composeOpamCacheKeys = async (
  inputs: Inputs,
  opamVersion: string,
  ocamlCompiler: string
) => {
  const sandbox = inputs.opamDisableSandboxing ? "nosandbox" : "sandbox";

  const repositoryUrls = inputs.opamRepositoriesLowestPriorityFirst
    .map(([, value]) => value)
    .join(",");

  const osInfo = await system.osInfo();

  const components = [
    PLATFORM,
    osInfo.release,
    ARCHITECTURE,
    opamVersion,
    ocamlCompiler,
    repositoryUrls,
    sandbox,
  ];

  if (PLATFORM === "windows") {
    components.push(inputs.windowsEnvironment, inputs.windowsCompiler);

    if (inputs.windowsCompiler === "msvc") {
      const msvcVersion = await getMsvcVersion();
      components.push(msvcVersion);
    }
  }

  const plainKey = components.join(",");
  const hash = crypto.createHash("sha256").update(plainKey).digest("hex");
  const key = `${inputs.cachePrefix}-setup-ocaml-opam-${hash}`;
  const restoreKeys = [key];
  core.debug(`opam cache key: ${plainKey}`);

  return { key, restoreKeys };
};

const composeDuneCachePaths = () => [DUNE_CACHE_ROOT];

const composeOpamCachePaths = (windowsEnvironment: WindowsEnvironment) => {
  const opamLocalCachePath = path.join(GITHUB_WORKSPACE, "_opam");
  const paths = [OPAM_ROOT, opamLocalCachePath];

  if (PLATFORM === "windows") {
    if (windowsEnvironment === "msys2") {
      paths.push(toMsysPath(opamLocalCachePath));
    }

    if (windowsEnvironment === "cygwin") {
      paths.push(toCygwinPath(opamLocalCachePath));
    }
  }

  return paths;
};

const restoreCache = async (
  key: string,
  restoreKeys: string[],
  paths: string[],
  actionsCache: ActionsCache,
  options?: DownloadOptions
) => {
  if (!actionsCache.isFeatureAvailable()) {
    core.info("Actions cache service feature is unavailable");

    return null;
  }

  try {
    const cacheKey = await actionsCache.restoreCache(paths, key, restoreKeys, {
      useAzureSdk: true,
      ...options,
    });

    if (cacheKey === undefined || cacheKey === "") {
      core.info(
        `Cache is not found for input keys: ${[key, ...restoreKeys].join(", ")}`
      );

      return null;
    }

    core.info(`Cache restored from key: ${cacheKey}`);

    return cacheKey;
  } catch (error) {
    core.warning(
      `Failed to restore cache: ${error instanceof Error ? error.message : String(error)}`
    );

    return null;
  }
};

const saveCache = async (
  key: string,
  paths: string[],
  actionsCache: ActionsCache
) => {
  if (!actionsCache.isFeatureAvailable()) {
    core.info("Actions cache service feature is unavailable");

    return;
  }

  try {
    await actionsCache.saveCache(paths, key, {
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
 * @param cachePrefix - Prefix shared by cache keys for this repository.
 * @param ocamlCompiler - Compiler package that distinguishes the dune cache.
 * @param actionsCache - Cache client. Production uses the GitHub Actions cache.
 */
export const restoreDuneCache = async (
  cachePrefix: string,
  ocamlCompiler: string,
  actionsCache: ActionsCache = cache
) => {
  await core.group("Restoring dune cache", async () => {
    const { key, restoreKeys } = composeDuneCacheKeys(
      cachePrefix,
      ocamlCompiler
    );

    core.saveState(DUNE_CACHE_KEY_STATE, key);
    const paths = composeDuneCachePaths();
    await restoreCache(key, restoreKeys, paths, actionsCache);
  });
};

/**
 * Restores the opam root and local switch from the Actions cache.
 *
 * @param inputs - Action inputs that choose the cache key.
 * @param opamVersion - Installed opam version included in the cache key.
 * @param ocamlCompiler - Compiler package included in the cache key.
 * @param actionsCache - Cache client. Production uses the GitHub Actions cache.
 * @returns Restored cache key, or null when the entry is missing or the cache is unavailable.
 */
export const restoreOpamCache = async (
  inputs: Inputs,
  opamVersion: string,
  ocamlCompiler: string,
  actionsCache: ActionsCache = cache
) =>
  await core.group("Restoring opam cache", async () => {
    const { key, restoreKeys } = await composeOpamCacheKeys(
      inputs,
      opamVersion,
      ocamlCompiler
    );

    const paths = composeOpamCachePaths(inputs.windowsEnvironment);

    return await restoreCache(key, restoreKeys, paths, actionsCache);
  });

/**
 * Saves the dune cache under the key recorded during setup.
 *
 * @param key - Cache key stored in the action state.
 * @param actionsCache - Cache client. Production uses the GitHub Actions cache.
 */
export const saveDuneCache = async (
  key: string,
  actionsCache: ActionsCache = cache
) => {
  await core.group("Saving dune cache", async () => {
    const paths = composeDuneCachePaths();
    await saveCache(key, paths, actionsCache);
  });
};

/**
 * Saves the opam root and local switch when this key is not already cached.
 *
 * @param inputs - Action inputs that choose the cache key.
 * @param opamVersion - Installed opam version included in the cache key.
 * @param ocamlCompiler - Compiler package included in the cache key.
 * @param actionsCache - Cache client. Production uses the GitHub Actions cache.
 */
export const saveOpamCache = async (
  inputs: Inputs,
  opamVersion: string,
  ocamlCompiler: string,
  actionsCache: ActionsCache = cache
) => {
  await core.group("Saving opam cache", async () => {
    const { key, restoreKeys } = await composeOpamCacheKeys(
      inputs,
      opamVersion,
      ocamlCompiler
    );

    const paths = composeOpamCachePaths(inputs.windowsEnvironment);

    const cacheHit = await restoreCache(key, restoreKeys, paths, actionsCache, {
      lookupOnly: true,
    });

    if (cacheHit === null) {
      await exec("opam", [
        "clean",
        "--all-switches",
        "--download-cache",
        "--logs",
        "--repo-cache",
        "--untracked",
        "--unused-repositories",
      ]);
      await saveCache(key, paths, actionsCache);
    } else {
      core.info(
        "Cache entry with the same key, version, and scope already exists"
      );
    }
  });
};
