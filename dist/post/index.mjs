import * as process from "node:process";
import { A as getState, E as error, i as DUNE_CACHE_KEY_STATE, k as getInput, r as trimDuneCache, s as saveDuneCache, t as createOctokit } from "../github-client.mjs";

// src/post.ts
const run = async () => {
	try {
		const duneCacheKey = getState(DUNE_CACHE_KEY_STATE);
		if (duneCacheKey) {
			const octokit = createOctokit(getInput("github-token"));
			await trimDuneCache(octokit);
			await saveDuneCache(duneCacheKey);
		}
		process.exit(0);
	} catch (error$1) {
		if (error$1 instanceof Error) error(error$1.message);
		process.exit(0);
	}
};
run();

export {  };