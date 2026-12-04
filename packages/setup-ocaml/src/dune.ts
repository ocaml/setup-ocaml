import * as core from "@actions/core";
import { exec } from "@actions/exec";
import * as github from "@actions/github";

import * as cache from "./cache.js";
import type * as environment from "./environment.js";
import * as githubClient from "./github-client.js";

const totalCacheSizeMb = 5000;

/** Installs dune into the current opam switch. */
export const install = async () => {
  await core.group("Installing dune", async () => {
    await exec("opam", ["install", "dune"]);
  });
};

const trimCache = async (client: githubClient.T) => {
  await core.group("Clearing old dune cache files to save space", async () => {
    const {
      repo: { owner, repo },
      runId,
    } = github.context;

    const {
      data: { total_count: totalCount },
    } = await client.rest.actions.listJobsForWorkflowRun({
      owner,
      repo,
      run_id: runId,
    });

    const sizeMb = Math.floor(totalCacheSizeMb / Math.max(1, totalCount));

    await exec("opam", [
      "exec",
      "--",
      "dune",
      "cache",
      "trim",
      `--size=${sizeMb}MB`,
    ]);
  });
};

/**
 * Trims and saves the Dune cache when the main step recorded a cache key.
 *
 * @param host - Host environment supplying the Dune cache directory.
 * @param options - Optional cache client override.
 */
export const post = async (
  host: Pick<environment.T, "duneCacheRoot">,
  { cacheClient }: { readonly cacheClient?: cache.Backend } = {}
) => {
  const key = core.getState(cache.duneKeyState);

  if (key === "") {
    return;
  }

  const client = githubClient.create(core.getInput("github-token"));
  await trimCache(client);
  await cache.saveDune(host, { key, client: cacheClient });
};
