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

const inspectState = async (target: inputs.Target, cacheRestored: boolean) => {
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
  repos: inputs.Repositories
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

const syncRepositories = async (sync: RepoSync, repos: inputs.Repositories) => {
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
    opam.findLatestReleaseExn(client, config.allowPrereleaseOpam, target),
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

  if (target.platform === "windows") {
    core.exportVariable("HOME", target.userProfile);
    core.exportVariable("MSYS", "winsymlinks:native");

    if (target.windowsEnv === "cygwin") {
      core.exportVariable("CYGWIN", "winsymlinks:native");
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
  }

  const opamCache =
    config.cache.kind === "enabled"
      ? await cache.restoreOpam({
          compiler,
          target,
          client: cacheClient,
          opamVersion: release.version,
          prefix: config.cache.prefix,
          repos: config.opamRepositories,
        })
      : null;

  const state = await inspectState(
    target,
    opamCache !== null && opamCache.hit !== null
  );

  const plan = planOfState(state, config.opamRepositories);

  await opam.setup(target, release, plan.initialRepo);

  if (target.platform === "windows" && target.windowsEnv === "cygwin") {
    await fs.writeFile(target.cygwinBashEnv, "set -o igncr");
    core.exportVariable("BASH_ENV", target.cygwinBashEnv);
    core.addPath(target.cygwinRootBin);
  }

  await syncRepositories(plan.repoSync, config.opamRepositories);

  if (plan.createSwitch) {
    await opam.installCompiler(target, compiler);

    if (opamCache !== null) {
      await cache.saveOpam(opamCache.spec, cacheClient);
    }
  }

  if (config.cache.kind === "enabled" && config.cache.dune) {
    await cache.restoreDune(target, config.cache.prefix, compiler, cacheClient);
    await dune.install();
    core.exportVariable("DUNE_CACHE_ROOT", target.duneCacheRoot);
  }

  core.exportVariable("CLICOLOR_FORCE", "1");

  if (config.opamPin.kind === "enabled") {
    const globber = await glob.create(config.opamPin.localPackages);
    const files = await globber.glob();
    await opam.pin(files);
  }

  await exec("opam", ["config", "report"]);
};
