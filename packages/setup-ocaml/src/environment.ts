import * as os from "node:os";
import path from "node:path";
import * as process from "node:process";

import { z } from "zod";

type Arch = "arm64" | "armhf" | "riscv64" | "s390x" | "x86_64";

/** Supported host operating systems. */
export type Platform = "linux" | "macos" | "windows";

/** Supported Unix host operating systems. */
export type UnixPlatform = Exclude<Platform, "windows">;

type Runner = "github-hosted" | "self-hosted";

interface Runtime {
  readonly arch: string;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly homedir: string;
  readonly platform: string;
}

interface Base {
  readonly arch: Arch;
  readonly duneCacheRoot: string;
  readonly opamRoot: string;
  readonly runner: Runner;
  readonly workspace: string;
}

/** Detected host environment and resolved runner directories. */
export type T =
  | (Base & {
      readonly platform: UnixPlatform;
    })
  | (Base & {
      readonly cygwinBashEnv: string;
      readonly cygwinRootBin: string;
      readonly msys2Root: string;
      readonly platform: "windows";
      readonly userProfile: string;
    });

const runnerSchema = z.enum(["github-hosted", "self-hosted"]);

const archs = new Map<string, Arch>([
  ["arm", "armhf"],
  ["arm64", "arm64"],
  ["riscv64", "riscv64"],
  ["s390x", "s390x"],
  ["x64", "x86_64"],
]);

const platforms = new Map<string, Platform>([
  ["darwin", "macos"],
  ["linux", "linux"],
  ["win32", "windows"],
]);

const currentRuntime = () =>
  ({
    arch: process.arch,
    cwd: process.cwd(),
    env: process.env,
    homedir: os.homedir(),
    platform: process.platform,
  }) satisfies Runtime;

const nonEmpty = (value: string | undefined) =>
  value !== undefined && value !== "" ? value : undefined;

const archOfStringExn = (raw: string) => {
  const value = archs.get(raw);

  if (value === undefined) {
    throw new Error(
      `'${raw}' is not supported. Supported architectures: ${[...archs.keys()].join(", ")}`
    );
  }

  return value;
};

const platformOfStringExn = (raw: string) => {
  const value = platforms.get(raw);

  if (value === undefined) {
    throw new Error(
      `'${raw}' is not supported. Supported platforms: ${[...platforms.keys()].join(", ")}`
    );
  }

  return value;
};

const runnerOfEnvExn = (env: Runtime["env"]) => {
  if (nonEmpty(env.ImageOS) !== undefined) {
    return "github-hosted" satisfies Runner;
  }

  const raw = nonEmpty(env.RUNNER_ENVIRONMENT);

  if (raw === undefined) {
    return "self-hosted" satisfies Runner;
  }

  return runnerSchema.parse(raw) satisfies Runner;
};

/**
 * Joins path segments using the path convention of the target platform.
 *
 * @param targetPlatform - Target host platform.
 * @param segments - Path segments to join.
 * @returns The joined path.
 */
export const joinPath = (targetPlatform: Platform, ...segments: string[]) => {
  switch (targetPlatform) {
    case "windows": {
      return path.win32.join(...segments);
    }

    case "linux":
    case "macos": {
      return path.posix.join(...segments);
    }

    default: {
      const unreachable: never = targetPlatform;
      throw new Error(`Unhandled platform: ${String(unreachable)}`);
    }
  }
};

/**
 * Detects the host platform, architecture, runner environment, and tool paths.
 *
 * @returns The resolved host environment.
 */
export const current = () => {
  const rt = currentRuntime();
  const hostArch = archOfStringExn(rt.arch);
  const hostPlatform = platformOfStringExn(rt.platform);
  const hostRunner = runnerOfEnvExn(rt.env);
  const workspace = nonEmpty(rt.env.GITHUB_WORKSPACE) ?? rt.cwd;
  const xdgCacheHome = nonEmpty(rt.env.XDG_CACHE_HOME);

  switch (hostPlatform) {
    case "windows": {
      const msys2Root = path.win32.join("C:", "msys64");
      const opamRoot = path.win32.join("C:", ".opam");
      const cygwinRoot = path.win32.join(opamRoot, ".cygwin", "root");
      const cygwinBashEnv = path.win32.join(cygwinRoot, "bash_env");
      const cygwinRootBin = path.win32.join(cygwinRoot, "bin");
      const userProfile = nonEmpty(rt.env.USERPROFILE) ?? rt.homedir;

      const duneCacheRoot =
        xdgCacheHome === undefined
          ? path.win32.join("C:", "dune")
          : path.win32.join(xdgCacheHome, "dune");

      return {
        cygwinBashEnv,
        cygwinRootBin,
        duneCacheRoot,
        msys2Root,
        opamRoot,
        userProfile,
        workspace,
        arch: hostArch,
        platform: hostPlatform,
        runner: hostRunner,
      } satisfies T;
    }

    case "linux":
    case "macos": {
      const opamRoot = path.posix.join(rt.homedir, ".opam");

      const duneCacheRoot =
        xdgCacheHome === undefined
          ? path.posix.join(rt.homedir, ".cache", "dune")
          : path.posix.join(xdgCacheHome, "dune");

      return {
        duneCacheRoot,
        opamRoot,
        workspace,
        arch: hostArch,
        platform: hostPlatform,
        runner: hostRunner,
      } satisfies T;
    }

    default: {
      const unreachable: never = hostPlatform;
      throw new Error(`Unhandled platform: ${String(unreachable)}`);
    }
  }
};
