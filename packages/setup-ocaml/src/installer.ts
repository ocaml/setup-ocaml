import * as fs from "node:fs/promises";
import * as os from "node:os";

import * as actionsCache from "@actions/cache";
import * as core from "@actions/core";
import { exec } from "@actions/exec";
import * as glob from "@actions/glob";

import * as cache from "./cache.js";
import * as dune from "./dune.js";
import * as environment from "./environment.js";
import * as githubClient from "./github-client.js";
import * as inputs from "./inputs.js";
import * as opam from "./opam.js";
import * as version from "./version.js";

interface State {
  readonly cacheRestored: boolean;
  readonly rootInitialized: boolean;
  readonly switchInitialized: boolean;
}

type RepoSync = "add-remaining" | "replace-all" | "update";

interface Plan {
  readonly createSwitch: boolean;
  readonly initialRepo: inputs.Repository | null;
  readonly repoSync: RepoSync;
}

/** Optional runtime and cache overrides for running the installer. */
export interface Options {
  readonly cacheClient?: cache.Backend;
  readonly host?: environment.T;
}

const solverTimeout = 600;

const exists = async (filePath: string) => {
  try {
    await fs.access(filePath);

    return true;
  } catch {
    return false;
  }
};

const inspectState = async (
  target: inputs.Target,
  { cacheRestored }: { readonly cacheRestored: boolean }
) => {
  const [rootInitialized, switchInitialized] = await Promise.all([
    exists(environment.joinPath(target.platform, target.opamRoot, "config")),
    exists(
      environment.joinPath(
        target.platform,
        target.workspace,
        "_opam",
        ".opam-switch",
        "switch-config"
      )
    ),
  ]);

  return {
    cacheRestored,
    rootInitialized,
    switchInitialized,
  } satisfies State;
};

const planOfState = (
  { cacheRestored, rootInitialized, switchInitialized }: State,
  { repos }: { readonly repos: inputs.Repositories }
) => {
  if (cacheRestored) {
    return {
      createSwitch: false,
      initialRepo: null,
      repoSync: "update",
    } satisfies Plan;
  }

  return {
    createSwitch: !switchInitialized,
    initialRepo: rootInitialized ? null : repos[0],
    repoSync:
      rootInitialized || switchInitialized ? "replace-all" : "add-remaining",
  } satisfies Plan;
};

const configureWindowsBeforeCache = async (
  target: Extract<inputs.Target, { readonly platform: "windows" }>
) => {
  core.exportVariable("HOME", target.userProfile);
  core.exportVariable("MSYS", "winsymlinks:native");

  switch (target.windowsEnv) {
    case "cygwin": {
      core.exportVariable("CYGWIN", "winsymlinks:native");
      break;
    }

    case "msys2": {
      break;
    }

    default: {
      const unreachable: never = target.windowsEnv;
      throw new Error(`Unhandled Windows environment: ${String(unreachable)}`);
    }
  }

  await core.group("Configuring Windows symlink settings", async () => {
    await exec("fsutil", ["behavior", "query", "SymlinkEvaluation"]);
    await exec("fsutil", [
      "behavior",
      "set",
      "symlinkEvaluation",
      "R2L:1",
      "R2R:1",
    ]);
    await exec("fsutil", ["behavior", "query", "SymlinkEvaluation"]);
  });
};

const configurePlatformBeforeCache = async (target: inputs.Target) => {
  switch (target.platform) {
    case "windows": {
      await configureWindowsBeforeCache(target);
      break;
    }

    case "linux":
    case "macos": {
      break;
    }

    default: {
      const unreachable: never = target;
      throw new Error(`Unhandled platform: ${String(unreachable)}`);
    }
  }
};

const configureWindowsAfterSetup = async (
  target: Extract<inputs.Target, { readonly platform: "windows" }>
) => {
  switch (target.windowsEnv) {
    case "cygwin": {
      await fs.writeFile(target.cygwinBashEnv, "set -o igncr");
      core.exportVariable("BASH_ENV", target.cygwinBashEnv);
      core.addPath(target.cygwinRootBin);
      break;
    }

    case "msys2": {
      break;
    }

    default: {
      const unreachable: never = target.windowsEnv;
      throw new Error(`Unhandled Windows environment: ${String(unreachable)}`);
    }
  }
};

const configurePlatformAfterSetup = async (target: inputs.Target) => {
  switch (target.platform) {
    case "windows": {
      await configureWindowsAfterSetup(target);
      break;
    }

    case "linux":
    case "macos": {
      break;
    }

    default: {
      const unreachable: never = target;
      throw new Error(`Unhandled platform: ${String(unreachable)}`);
    }
  }
};

const syncRepositories = async (
  sync: RepoSync,
  { repos }: { readonly repos: inputs.Repositories }
) => {
  switch (sync) {
    case "add-remaining": {
      await opam.addRepositories(repos.slice(1));
      break;
    }

    case "replace-all": {
      await opam.removeAllRepositories();
      await opam.addRepositories(repos);
      break;
    }

    case "update": {
      await opam.update();
      break;
    }

    default: {
      const unreachable: never = sync;
      throw new Error(`Unhandled repository sync: ${String(unreachable)}`);
    }
  }
};

const restoreOpamCacheIfEnabled = async (
  target: inputs.Target,
  {
    cacheClient,
    cacheConfig,
    compiler,
    opamVersion,
    repos,
  }: {
    readonly cacheClient: cache.Backend;
    readonly cacheConfig: inputs.T["cache"];
    readonly compiler: string;
    readonly opamVersion: string;
    readonly repos: inputs.Repositories;
  }
) => {
  switch (cacheConfig.kind) {
    case "disabled": {
      return null;
    }

    case "enabled": {
      return await cache.restoreOpam(target, {
        compiler,
        opamVersion,
        repos,
        client: cacheClient,
        prefix: cacheConfig.prefix,
      });
    }

    default: {
      const unreachable: never = cacheConfig;
      throw new Error(`Unhandled cache config: ${String(unreachable)}`);
    }
  }
};

const setupDuneCacheIfEnabled = async (
  target: inputs.Target,
  {
    cacheClient,
    cacheConfig,
    compiler,
  }: {
    readonly cacheClient: cache.Backend;
    readonly cacheConfig: inputs.T["cache"];
    readonly compiler: string;
  }
) => {
  switch (cacheConfig.kind) {
    case "disabled": {
      break;
    }

    case "enabled": {
      if (!cacheConfig.dune) {
        break;
      }

      await cache.restoreDune(target, {
        compiler,
        client: cacheClient,
        prefix: cacheConfig.prefix,
      });
      await dune.install();
      core.exportVariable("DUNE_CACHE_ROOT", target.duneCacheRoot);
      break;
    }

    default: {
      const unreachable: never = cacheConfig;
      throw new Error(`Unhandled cache config: ${String(unreachable)}`);
    }
  }
};

const pinLocalPackagesIfEnabled = async (pinConfig: inputs.T["opamPin"]) => {
  switch (pinConfig.kind) {
    case "disabled": {
      break;
    }

    case "enabled": {
      const globber = await glob.create(pinConfig.localPackages);
      const files = await globber.glob();
      await opam.pin(files);
      break;
    }

    default: {
      const unreachable: never = pinConfig;
      throw new Error(`Unhandled pin config: ${String(unreachable)}`);
    }
  }
};

/**
 * Sets up opam and the requested compiler, and restores caches when they are enabled.
 *
 * @param config - Action inputs that select the compiler, repositories, and caches.
 * @param options - Optional host environment and cache client overrides.
 */
export const run = async (
  config: inputs.T,
  { cacheClient = actionsCache, host = environment.current() }: Options = {}
) => {
  const target = inputs.toTarget(config, host);
  const client = githubClient.create(config.githubToken);

  const [release, compiler] = await Promise.all([
    opam.findLatestReleaseExn(client, {
      allowPrerelease: config.allowPrereleaseOpam,
      host: target,
    }),
    version.resolveExn(client, config.ocamlCompiler),
  ]);

  if (core.isDebug()) {
    core.exportVariable("OPAMVERBOSE", 1);
  }

  core.exportVariable("OPAMCOLOR", "always");
  core.exportVariable("OPAMCONFIRMLEVEL", "unsafe-yes");
  core.exportVariable("OPAMDOWNLOADJOBS", os.availableParallelism());
  core.exportVariable("OPAMERRLOGLEN", 0);
  core.exportVariable("OPAMEXTERNALSOLVER", "builtin-0install");
  core.exportVariable("OPAMPRECISETRACKING", 1);
  core.exportVariable("OPAMRETRIES", 10);
  core.exportVariable("OPAMROOT", target.opamRoot);
  core.exportVariable("OPAMSOLVERTIMEOUT", solverTimeout);
  core.exportVariable("OPAMYES", 1);

  await configurePlatformBeforeCache(target);

  const opamCache = await restoreOpamCacheIfEnabled(target, {
    cacheClient,
    compiler,
    cacheConfig: config.cache,
    opamVersion: release.version,
    repos: config.opamRepositories,
  });

  const state = await inspectState(target, {
    cacheRestored: opamCache !== null && opamCache.hit !== null,
  });

  const plan = planOfState(state, { repos: config.opamRepositories });

  await opam.setup(target, { release, initialRepo: plan.initialRepo });
  await configurePlatformAfterSetup(target);
  await syncRepositories(plan.repoSync, { repos: config.opamRepositories });

  if (plan.createSwitch) {
    await opam.installCompiler(target, { compiler });

    if (opamCache !== null) {
      await cache.saveOpam(opamCache.spec, { client: cacheClient });
    }
  }

  await setupDuneCacheIfEnabled(target, {
    cacheClient,
    compiler,
    cacheConfig: config.cache,
  });

  core.exportVariable("CLICOLOR_FORCE", "1");
  await pinLocalPackagesIfEnabled(config.opamPin);
  await exec("opam", ["config", "report"]);
};
