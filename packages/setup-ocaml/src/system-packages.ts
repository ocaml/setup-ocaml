import * as fs from "node:fs/promises";
import path from "node:path";

import * as core from "@actions/core";
import { exec, getExecOutput } from "@actions/exec";

import type { PLATFORM } from "./constants.js";
import { MSYS2_ROOT, RUNNER_ENVIRONMENT } from "./constants.js";
import type { WindowsCompiler } from "./inputs.js";

type UnixPlatform = Exclude<typeof PLATFORM, "windows">;

const retrieveInstallableAptPackages = async (packages: string[]) => {
  const output = await getExecOutput("apt-cache", [
    "show",
    "--no-all-versions",
    ...packages,
  ]);

  const installablePackages = new Set(
    output.stdout
      .split("\n")
      .filter((line) => line.startsWith("Package: "))
      .map((line) => line.slice("Package: ".length))
  );

  return packages.filter((packageName) => installablePackages.has(packageName));
};

const skipPackageManagement = async () => {
  let isContainerRunner = false;

  try {
    await fs.access("/.dockerenv", fs.constants.R_OK);
    isContainerRunner = true;
  } catch {
    isContainerRunner = false;
  }

  return RUNNER_ENVIRONMENT === "self-hosted" || isContainerRunner;
};

const disableManDbAutoUpdate = async () => {
  try {
    await exec("sudo", ["debconf-communicate"], {
      input: Buffer.from("set man-db/auto-update false"),
    });
  } catch (error) {
    if (error instanceof Error) {
      core.info(error.message);
    }
  }

  try {
    await exec("sudo", ["dpkg-reconfigure", "man-db"]);
  } catch (error) {
    if (error instanceof Error) {
      core.info(error.message);
    }
  }
};

/**
 * Installs system packages opam needs on Linux or macOS.
 *
 * @param platform - Host platform, excluding Windows.
 */
export const installUnixSystemPackages = async (platform: UnixPlatform) => {
  if (await skipPackageManagement()) {
    return;
  }

  switch (platform) {
    case "linux": {
      await disableManDbAutoUpdate();

      const optionalDependencies = await retrieveInstallableAptPackages([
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
        ...optionalDependencies,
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

/**
 * Installs the MSYS2 packages a Windows opam root needs before init.
 *
 * @param windowsCompiler - Compiler toolchain that decides whether GCC is installed.
 */
export const installMsys2Packages = async (
  windowsCompiler: WindowsCompiler
) => {
  // WARNING: These packages install under C:\msys64, which the Actions opam cache does not contain.
  const packages = ["make", "tar", "unzip", "rsync"];

  if (windowsCompiler === "mingw") {
    packages.push("mingw-w64-x86_64-gcc");
  }

  await exec(path.join(MSYS2_ROOT, "usr", "bin", "pacman.exe"), [
    "-S",
    "--noconfirm",
    "--needed",
    ...packages,
  ]);
};

/**
 * Refreshes the system package index before retrying an installation.
 *
 * @param platform - Host platform, excluding Windows.
 */
export const updateUnixPackageIndexFiles = async (platform: UnixPlatform) => {
  if (await skipPackageManagement()) {
    return;
  }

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
