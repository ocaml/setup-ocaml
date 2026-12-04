import * as github from "@actions/github";
import { retry } from "@octokit/plugin-retry";

/**
 * Builds an Octokit client that retries failed GitHub API requests.
 *
 * @param token - GitHub token sent with each API request.
 * @returns The Octokit client.
 */
export const createOctokit = (token: string) =>
  github.getOctokit(token, undefined, retry);

/** Octokit client returned by createOctokit. */
export type Octokit = ReturnType<typeof createOctokit>;
