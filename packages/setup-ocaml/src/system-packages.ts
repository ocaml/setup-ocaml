import { Buffer } from "node:buffer";
import * as fs from "node:fs/promises";
import path from "node:path";

import * as core from "@actions/core";
import type { ExecOptions } from "@actions/exec";
import { exec, getExecOutput } from "@actions/exec";

import type * as environment from "./environment.js";
import type * as inputs from "./inputs.js";

const findInstallableApt = async (pkgs: readonly string[]) => {
  const { stdout } = await getExecOutput("apt-cache", [
    "show",
    "--no-all-versions",
    ...pkgs,
  ]);

  const available = new Set(
    stdout
      .split("\n")
      .filter((line) => line.startsWith("Package: "))
      .map((line) => line.slice("Package: ".length).trim())
  );

  return pkgs.filter((pkg) => available.has(pkg));
};

const isContainer = async () => {
  try {
    await fs.access("/.dockerenv", fs.constants.R_OK);

    return true;
  } catch {
    return false;
  }
};

const execBestEffort = async (
  command: string,
  args: string[],
  options?: ExecOptions
) => {
  try {
    await exec(command, args, options);
  } catch (error) {
    if (error instanceof Error) {
      core.info(error.message);
    }
  }
};

const disableManDbAutoUpdate = async () => {
  await execBestEffort("sudo", ["debconf-communicate"], {
    input: Buffer.from("set man-db/auto-update false"),
  });
  await execBestEffort("sudo", ["dpkg-reconfigure", "man-db"]);
};

const installUnix = async (platform: environment.UnixPlatform) => {
  switch (platform) {
    case "linux": {
      await disableManDbAutoUpdate();

      const optional = await findInstallableApt([
        "darcs",
        "g++-multilib",
        "gcc-multilib",
        "mercurial",
      ]);

      await exec("sudo", [
        "apt-get",
        "--yes",
        "install",
        "bubblewrap",
        "musl-tools",
        "rsync",
        ...optional,
      ]);
      break;
    }

    case "macos": {
      await exec("brew", ["install", "darcs", "mercurial"]);
      break;
    }

    default: {
      const unreachable: never = platform;
      throw new Error(`Unhandled platform: ${String(unreachable)}`);
    }
  }
};

const updateUnixIndex = async (platform: environment.UnixPlatform) => {
  switch (platform) {
    case "linux": {
      await exec("sudo", ["apt-get", "update"]);
      break;
    }

    case "macos": {
      await exec("brew", ["update"]);
      break;
    }

    default: {
      const unreachable: never = platform;
      throw new Error(`Unhandled platform: ${String(unreachable)}`);
    }
  }
};

/**
 * Installs system packages required by opam for the target platform.
 *
 * @param target - Resolved host and platform setup target.
 */
export const install = async (target: inputs.Target) => {
  if (target.platform === "windows") {
    if (target.windowsEnv === "msys2") {
      const pkgs = ["make", "tar", "unzip", "rsync"];

      if (target.windowsCompiler === "mingw") {
        pkgs.push("mingw-w64-x86_64-gcc");
      }

      await exec(
        path.win32.join(target.msys2Root, "usr", "bin", "pacman.exe"),
        ["-S", "--noconfirm", "--needed", ...pkgs]
      );
    }

    return;
  }

  if (target.runner === "self-hosted" || (await isContainer())) {
    return;
  }

  try {
    await installUnix(target.platform);
  } catch (error) {
    if (error instanceof Error) {
      core.notice(
        `System package installation failed. Re-synchronizing package index files and retrying installation. Error details: ${error.message.toLocaleLowerCase()}`
      );
    }

    await updateUnixIndex(target.platform);
    await installUnix(target.platform);
  }
};
