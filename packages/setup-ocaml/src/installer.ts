import { promises as fs } from "node:fs";
import * as os from "node:os";
import path from "node:path";
import * as process from "node:process";

import * as cache from "@actions/cache";
import * as core from "@actions/core";
import { exec } from "@actions/exec";
import * as glob from "@actions/glob";

import { restoreDuneCache, restoreOpamCache, saveOpamCache } from "./cache.js";
import type { ActionsCache } from "./cache.js";
import {
  CYGWIN_BASH_ENV,
  CYGWIN_ROOT_BIN,
  DUNE_CACHE_ROOT,
  GITHUB_WORKSPACE,
  OPAM_ROOT,
  PLATFORM,
} from "./constants.js";
import { installDune } from "./dune.js";
import { createOctokit } from "./github-client.js";
import type { Inputs } from "./inputs.js";
import {
  findLatestOpamRelease,
  installOcaml,
  pin,
  repositoryAddAll,
  repositoryRemoveAll,
  setupOpam,
  update,
} from "./opam.js";
import { resolveCompiler } from "./version.js";

const OPAM_SOLVER_TIMEOUT = 600;

const pathExists = async (filePath: string) => {
  try {
    await fs.access(filePath);

    return true;
  } catch {
    return false;
  }
};

interface OpamState {
  readonly cacheRestored: boolean;
  readonly rootInitialized: boolean;
  readonly switchInitialized: boolean;
}

type RepositorySync = "add-remaining" | "replace-all" | "update";

interface OpamSetupPlan {
  readonly initialiseWithFirstRepository: boolean;
  readonly repositories: RepositorySync;
  readonly createSwitch: boolean;
}

const planOpamSetup = ({
  cacheRestored,
  rootInitialized,
  switchInitialized,
}: OpamState) => {
  if (cacheRestored) {
    return {
      createSwitch: false,
      initialiseWithFirstRepository: false,
      repositories: "update",
    } satisfies OpamSetupPlan;
  }

  return {
    createSwitch: !switchInitialized,
    initialiseWithFirstRepository: !rootInitialized,
    repositories:
      rootInitialized || switchInitialized ? "replace-all" : "add-remaining",
  } satisfies OpamSetupPlan;
};

const syncRepositories = async (
  sync: RepositorySync,
  repositories: Inputs["opamRepositoriesLowestPriorityFirst"]
) => {
  switch (sync) {
    case "add-remaining": {
      await repositoryAddAll(repositories.slice(1));
      break;
    }

    case "replace-all": {
      await repositoryRemoveAll();
      await repositoryAddAll(repositories);
      break;
    }

    case "update": {
      await update();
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
 * @param inputs - Action inputs that select the compiler, repositories, and caches.
 * @param actionsCache - Cache client. Production uses the GitHub Actions cache.
 */
export const installer = async (
  inputs: Inputs,
  actionsCache: ActionsCache = cache
) => {
  const octokit = createOctokit(inputs.githubToken);

  const [opamRelease, ocamlCompiler] = await Promise.all([
    findLatestOpamRelease(octokit, inputs.allowPrereleaseOpam),
    resolveCompiler(octokit, inputs.ocamlCompiler),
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
  core.exportVariable("OPAMROOT", OPAM_ROOT);
  core.exportVariable("OPAMSOLVERTIMEOUT", OPAM_SOLVER_TIMEOUT);
  core.exportVariable("OPAMYES", 1);

  if (PLATFORM === "windows") {
    core.exportVariable("HOME", process.env.USERPROFILE);
    core.exportVariable("MSYS", "winsymlinks:native");

    if (inputs.windowsEnvironment === "cygwin") {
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

  const cacheKey = inputs.cache
    ? await restoreOpamCache(
        inputs,
        opamRelease.version,
        ocamlCompiler,
        actionsCache
      )
    : null;

  const [rootInitialized, switchInitialized] = await Promise.all([
    pathExists(path.join(OPAM_ROOT, "config")),
    pathExists(
      path.join(GITHUB_WORKSPACE, "_opam", ".opam-switch", "switch-config")
    ),
  ]);

  const plan = planOpamSetup({
    cacheRestored: cacheKey !== null,
    rootInitialized,
    switchInitialized,
  });

  await setupOpam(
    inputs,
    opamRelease,
    plan.initialiseWithFirstRepository
      ? inputs.opamRepositoriesLowestPriorityFirst[0]
      : undefined
  );

  if (PLATFORM === "windows" && inputs.windowsEnvironment === "cygwin") {
    await fs.writeFile(CYGWIN_BASH_ENV, "set -o igncr");
    core.exportVariable("BASH_ENV", CYGWIN_BASH_ENV);
    core.addPath(CYGWIN_ROOT_BIN);
  }

  await syncRepositories(
    plan.repositories,
    inputs.opamRepositoriesLowestPriorityFirst
  );

  if (plan.createSwitch) {
    await installOcaml(ocamlCompiler, inputs.windowsCompiler);

    if (inputs.cache) {
      await saveOpamCache(
        inputs,
        opamRelease.version,
        ocamlCompiler,
        actionsCache
      );
    }
  }

  if (inputs.duneCache) {
    await restoreDuneCache(inputs.cachePrefix, ocamlCompiler, actionsCache);
    await installDune();
    core.exportVariable("DUNE_CACHE_ROOT", DUNE_CACHE_ROOT);
  }

  core.exportVariable("CLICOLOR_FORCE", "1");

  if (inputs.opamPin) {
    const globber = await glob.create(inputs.opamLocalPackages);
    const fnames = await globber.glob();
    await pin(fnames);
  }

  await exec("opam", ["config", "report"]);
};
