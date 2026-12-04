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

type WindowsTarget = Extract<inputs.Target, { readonly platform: "windows" }>;

export const duneKeyState = "dune-cache-key";

const duneKeys = (
  host: Pick<environment.T, "arch" | "platform">,
  { compiler, prefix }: { readonly compiler: string; readonly prefix: string }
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

const windowsSwitchPath = (
  env: WindowsTarget["windowsEnv"],
  localSwitch: string
) => {
  switch (env) {
    case "msys2": {
      return paths.toMsys(localSwitch);
    }

    case "cygwin": {
      return paths.toCygwin(localSwitch);
    }

    default: {
      const unreachable: never = env;
      throw new Error(`Unhandled Windows environment: ${String(unreachable)}`);
    }
  }
};

const windowsKeyParts = async (target: WindowsTarget) => {
  switch (target.windowsCompiler) {
    case "mingw": {
      return [target.windowsEnv, target.windowsCompiler] as const;
    }

    case "msvc": {
      return [
        target.windowsEnv,
        target.windowsCompiler,
        await msvcVersion(),
      ] as const;
    }

    default: {
      const unreachable: never = target.windowsCompiler;
      throw new Error(`Unhandled Windows compiler: ${String(unreachable)}`);
    }
  }
};

const targetKeyParts = async (target: inputs.Target) => {
  switch (target.platform) {
    case "windows": {
      return ["sandbox", ...(await windowsKeyParts(target))] as const;
    }

    case "linux":
    case "macos": {
      return [target.disableSandboxing ? "nosandbox" : "sandbox"] as const;
    }

    default: {
      const unreachable: never = target;
      throw new Error(`Unhandled platform: ${String(unreachable)}`);
    }
  }
};

const opamPaths = (target: inputs.Target) => {
  const localSwitch = environment.joinPath(
    target.platform,
    target.workspace,
    "_opam"
  );

  switch (target.platform) {
    case "windows": {
      return [
        target.opamRoot,
        localSwitch,
        windowsSwitchPath(target.windowsEnv, localSwitch),
      ] as const satisfies readonly string[];
    }

    case "linux":
    case "macos": {
      return [
        target.opamRoot,
        localSwitch,
      ] as const satisfies readonly string[];
    }

    default: {
      const unreachable: never = target;
      throw new Error(`Unhandled platform: ${String(unreachable)}`);
    }
  }
};

const createOpamSpec = async (
  target: inputs.Target,
  {
    compiler,
    opamVersion,
    prefix,
    repos,
  }: {
    readonly compiler: string;
    readonly opamVersion: string;
    readonly prefix: string;
    readonly repos: inputs.Repositories;
  }
) => {
  const repoUrls = repos.map(([, url]) => url).join(",");

  const [{ release: osRelease }, suffixParts] = await Promise.all([
    system.osInfo(),
    targetKeyParts(target),
  ]);

  const plainKey = [
    target.platform,
    osRelease,
    target.arch,
    opamVersion,
    compiler,
    repoUrls,
    ...suffixParts,
  ].join(",");

  const hash = crypto.createHash("sha256").update(plainKey).digest("hex");

  return {
    plainKey,
    key: `${prefix}-setup-ocaml-opam-${hash}`,
    paths: opamPaths(target),
  } satisfies Spec;
};

const restore = async (
  client: Backend,
  {
    cachePaths,
    key,
    options,
    restoreKeys,
  }: {
    readonly cachePaths: string[];
    readonly key: string;
    readonly options?: DownloadOptions;
    readonly restoreKeys: string[];
  }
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

const save = async (
  client: Backend,
  { cachePaths, key }: { readonly cachePaths: string[]; readonly key: string }
) => {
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
 * @param params - Cache prefix, compiler package, and optional cache client override.
 */
export const restoreDune = async (
  host: Pick<environment.T, "arch" | "duneCacheRoot" | "platform">,
  {
    client = actionsCache,
    compiler,
    prefix,
  }: {
    readonly client?: Backend;
    readonly compiler: string;
    readonly prefix: string;
  }
) => {
  await core.group("Restoring dune cache", async () => {
    const { key, restoreKeys } = duneKeys(host, { compiler, prefix });
    core.saveState(duneKeyState, key);
    await restore(client, {
      key,
      restoreKeys,
      cachePaths: [host.duneCacheRoot],
    });
  });
};

/**
 * Restores the opam root and local switch from the Actions cache and returns the computed cache specification.
 *
 * @param target - Resolved host and platform setup target.
 * @param params - Cache parameters and optional cache client override.
 * @returns The restored cache key (or null on miss) together with the reusable cache specification.
 */
export const restoreOpam = async (
  target: inputs.Target,
  {
    client = actionsCache,
    compiler,
    opamVersion,
    prefix,
    repos,
  }: {
    readonly client?: Backend;
    readonly compiler: string;
    readonly opamVersion: string;
    readonly prefix: string;
    readonly repos: inputs.Repositories;
  }
) =>
  await core.group("Restoring opam cache", async () => {
    const spec = await createOpamSpec(target, {
      compiler,
      opamVersion,
      prefix,
      repos,
    });

    core.debug(`opam cache key: ${spec.plainKey}`);

    const hit = await restore(client, {
      cachePaths: [...spec.paths],
      key: spec.key,
      restoreKeys: [],
    });

    return { hit, spec };
  });

/**
 * Saves the dune cache under the key recorded during setup.
 *
 * @param host - Host environment supplying the Dune cache directory.
 * @param params - Cache key stored in action state and optional cache client override.
 */
export const saveDune = async (
  host: Pick<environment.T, "duneCacheRoot">,
  {
    client = actionsCache,
    key,
  }: { readonly client?: Backend | undefined; readonly key: string }
) => {
  await core.group("Saving dune cache", async () => {
    await save(client, { cachePaths: [host.duneCacheRoot], key });
  });
};

/**
 * Saves the opam root and local switch when this key is not already cached.
 *
 * @param spec - Opam cache specification computed during restore.
 * @param options - Optional cache client override.
 */
export const saveOpam = async (
  spec: Spec,
  { client = actionsCache }: { readonly client?: Backend } = {}
) => {
  await core.group("Saving opam cache", async () => {
    core.debug(`opam cache key: ${spec.plainKey}`);

    const hit = await restore(client, {
      cachePaths: [...spec.paths],
      key: spec.key,
      options: { lookupOnly: true },
      restoreKeys: [],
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
      await save(client, { cachePaths: [...spec.paths], key: spec.key });
    } else {
      core.info(
        "Cache entry with the same key, version, and scope already exists"
      );
    }
  });
};
