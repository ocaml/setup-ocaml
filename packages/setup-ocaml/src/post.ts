import * as process from "node:process";

import * as core from "@actions/core";

import { DUNE_CACHE_KEY_STATE, saveDuneCache } from "./cache.js";
import { trimDuneCache } from "./dune.js";
import { createOctokit } from "./github-client.js";

const run = async () => {
  try {
    const duneCacheKey = core.getState(DUNE_CACHE_KEY_STATE);

    if (duneCacheKey) {
      const octokit = createOctokit(core.getInput("github-token"));
      await trimDuneCache(octokit);
      await saveDuneCache(duneCacheKey);
    }

    process.exit(0);
  } catch (error) {
    if (error instanceof Error) {
      core.error(error.message);
    }

    // WARNING: A cache error in the post step must not fail the job.
    process.exit(0);
  }
};

void run();
