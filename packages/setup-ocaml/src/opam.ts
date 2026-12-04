import { promises as fs } from "node:fs";
import * as os from "node:os";
import path from "node:path";

import * as core from "@actions/core";
import { exec, getExecOutput } from "@actions/exec";
import * as toolCache from "@actions/tool-cache";
import * as semver from "semver";

import { ARCHITECTURE, MSYS2_ROOT, PLATFORM } from "./constants.js";
import type { Octokit } from "./github-client.js";
import type { Inputs, OpamRepository, WindowsCompiler } from "./inputs.js";
import { toMsysPath } from "./paths.js";
import {
  installMsys2Packages,
  installUnixSystemPackages,
  updateUnixPackageIndexFiles,
} from "./system-packages.js";

const OPAM_STABLE_VERSION_RANGE = "<2.7.0";

const EXECUTABLE_PERMISSION = 0o700;

const OPAM_ALL_SWITCHES = "--all-switches";

const OPAM_DEV_PUBLIC_KEY_URL = "https://opam.ocaml.org/opam-dev-pubkey.pgp";

const OPAM_DEV_PUBLIC_KEY_FINGERPRINT =
  "92C526AE50DF39470EB2911BED4CF1CA67CBAA92";

const toGpgPath = (filePath: string) =>
  PLATFORM === "windows" ? toMsysPath(filePath) : filePath;

const verifyOpamSignature = async (
  binaryPath: string,
  signaturePath: string,
  publicKeyPath: string
) => {
  const gpgHome = await fs.mkdtemp(path.join(os.tmpdir(), "setup-ocaml-gpg-"));

  const gpg =
    PLATFORM === "windows"
      ? path.join(MSYS2_ROOT, "usr", "bin", "gpg.exe")
      : "gpg";

  try {
    await exec(gpg, [
      "--batch",
      "--homedir",
      toGpgPath(gpgHome),
      "--import",
      toGpgPath(publicKeyPath),
    ]);

    const verification = await getExecOutput(
      gpg,
      [
        "--batch",
        "--homedir",
        toGpgPath(gpgHome),
        "--status-fd",
        "1",
        "--verify",
        toGpgPath(signaturePath),
        toGpgPath(binaryPath),
      ],
      { silent: true }
    );

    const validSignature = verification.stdout
      .split("\n")
      .find((line) => line.startsWith("[GNUPG:] VALIDSIG "));

    const primaryKeyFingerprint = validSignature?.split(" ").at(-1);

    if (primaryKeyFingerprint !== OPAM_DEV_PUBLIC_KEY_FINGERPRINT) {
      throw new Error(
        `The opam binary was not signed by the expected key '${OPAM_DEV_PUBLIC_KEY_FINGERPRINT}'.`
      );
    }

    core.info(
      `Verified opam signature with key ${OPAM_DEV_PUBLIC_KEY_FINGERPRINT}`
    );
  } finally {
    await fs.rm(gpgHome, { force: true, recursive: true });
  }
};

interface OpamRelease {
  readonly version: string;
  readonly browserDownloadUrl: string;
  readonly signatureBrowserDownloadUrl: string;
}

/**
 * Selects the newest opam release that has a signed binary for this runner. A newer match without a signature throws.
 *
 * @param octokit - GitHub client used to list ocaml/opam releases.
 * @param allowPrerelease - When true, any release is eligible, including pre-releases. When false, only stable releases before 2.7.0 are eligible.
 * @returns The selected opam version and its binary and signature URLs.
 */
export const findLatestOpamRelease = async (
  octokit: Octokit,
  allowPrerelease: boolean
) => {
  const semverRange = allowPrerelease ? "*" : OPAM_STABLE_VERSION_RANGE;

  const data = await octokit.paginate(octokit.rest.repos.listReleases, {
    owner: "ocaml",
    per_page: 100,
    repo: "opam",
  });

  if (data.length === 0) {
    throw new Error(
      "The GitHub API returned no releases for ocaml/opam. Retry the workflow and check GitHub's status if the problem persists."
    );
  }

  const releases = data
    .filter((release) =>
      semver.satisfies(release.tag_name, semverRange, {
        includePrerelease: allowPrerelease,
        loose: true,
      })
    )
    .toSorted(({ tag_name: v1 }, { tag_name: v2 }) =>
      semver.rcompare(v1, v2, { loose: true })
    );

  if (releases.length === 0) {
    throw new Error(
      `No opam release matched the built-in range '${semverRange}' (allow-prerelease-opam: ${allowPrerelease}, releases received: ${data.length}). Check opam releases and your setup-ocaml version.`
    );
  }

  const binarySuffix =
    PLATFORM === "windows"
      ? `${ARCHITECTURE}-${PLATFORM}.exe`
      : `${ARCHITECTURE}-${PLATFORM}`;

  for (const release of releases) {
    const asset = release.assets.find((a) => a.name.endsWith(binarySuffix));

    if (asset) {
      const signature = release.assets.find(
        (candidate) => candidate.name === `${asset.name}.sig`
      );

      if (!signature) {
        throw new Error(
          `Failed to find the signature '${asset.name}.sig' in the opam ${release.tag_name} release. Refusing to install an unsigned opam binary.`
        );
      }

      return {
        browserDownloadUrl: asset.browser_download_url,
        signatureBrowserDownloadUrl: signature.browser_download_url,
        version: release.tag_name,
      } satisfies OpamRelease;
    }
  }

  throw new Error(
    `Failed to find opam binary for '${PLATFORM}' and '${ARCHITECTURE}'. Please check if this combination is supported by opam.`
  );
};

const acquireOpam = async ({
  version,
  browserDownloadUrl,
  signatureBrowserDownloadUrl,
}: OpamRelease) => {
  await core.group("Installing opam", async () => {
    const cachedPath = toolCache.find("opam", version, ARCHITECTURE);
    const opam = PLATFORM === "windows" ? "opam.exe" : "opam";

    if (cachedPath === "") {
      const [downloadedPath, signaturePath, publicKeyPath] = await Promise.all([
        toolCache.downloadTool(browserDownloadUrl),
        toolCache.downloadTool(signatureBrowserDownloadUrl),
        toolCache.downloadTool(OPAM_DEV_PUBLIC_KEY_URL),
      ]);

      core.info(`Downloaded opam ${version} from ${browserDownloadUrl}`);
      await verifyOpamSignature(downloadedPath, signaturePath, publicKeyPath);

      const newlyCachedPath = await toolCache.cacheFile(
        downloadedPath,
        opam,
        "opam",
        version,
        ARCHITECTURE
      );

      core.info(`Successfully cached opam to ${newlyCachedPath}`);
      await fs.chmod(path.join(newlyCachedPath, opam), EXECUTABLE_PERMISSION);
      core.addPath(newlyCachedPath);
      core.info("Added opam to the path");
    } else {
      core.addPath(cachedPath);
      core.info("Added cached opam to the path");
    }
  });
};

const initializeOpam = async (
  inputs: Inputs,
  initialRepository?: OpamRepository
) => {
  await core.group("Initialising opam state", async () => {
    if (PLATFORM === "windows" && inputs.windowsEnvironment === "msys2") {
      await installMsys2Packages(inputs.windowsCompiler);
    }

    if (PLATFORM !== "windows") {
      try {
        await installUnixSystemPackages(PLATFORM);
      } catch (error) {
        if (error instanceof Error) {
          core.notice(
            `System package installation failed. Re-synchronizing package index files and retrying installation. Error details: ${error.message.toLocaleLowerCase()}`
          );
        }

        await updateUnixPackageIndexFiles(PLATFORM);
        await installUnixSystemPackages(PLATFORM);
      }
    }

    const extraOptions = [];

    if (PLATFORM === "windows") {
      if (inputs.windowsEnvironment === "msys2") {
        extraOptions.push(`--cygwin-location=${MSYS2_ROOT}`);
      }

      if (inputs.windowsEnvironment === "cygwin") {
        extraOptions.push("--cygwin-internal-install");
      }
    }

    if (inputs.opamDisableSandboxing) {
      extraOptions.push("--disable-sandboxing");
    }

    await exec("opam", [
      "init",
      "--auto-setup",
      "--bare",
      ...extraOptions,
      "--enable-shell-hook",
      ...(initialRepository ?? []),
    ]);
  });
};

/**
 * Downloads opam when needed and initialises the opam root.
 *
 * @param inputs - Action inputs that select the Windows environment and sandbox.
 * @param release - Opam release whose binary is installed.
 * @param initialRepository - Repository passed to opam init, when the root is new.
 */
export const setupOpam = async (
  inputs: Inputs,
  release: OpamRelease,
  initialRepository?: OpamRepository
) => {
  await acquireOpam(release);
  await initializeOpam(inputs, initialRepository);
};

/**
 * Creates a local opam switch for the resolved compiler package.
 *
 * @param ocamlCompiler - Compiler package passed to opam switch create.
 * @param windowsCompiler - Windows toolchain that may add the system-msvc package.
 */
export const installOcaml = async (
  ocamlCompiler: string,
  windowsCompiler: WindowsCompiler
) => {
  await core.group("Installing OCaml compiler", async () => {
    const packages = [ocamlCompiler];

    if (PLATFORM === "windows" && windowsCompiler === "msvc") {
      packages.push("system-msvc");
    }

    await exec("opam", [
      "switch",
      "--no-install",
      `--packages=${packages.join(",")}`,
      "create",
      ".",
    ]);
  });
};

/**
 * Pins each local opam file at its directory so opam can see the VCS.
 *
 * @param fpaths - Absolute paths of the opam files to pin.
 */
export const pin = async (fpaths: string[]) => {
  if (fpaths.length === 0) {
    return;
  }

  await core.group("Pinning local packages", async () => {
    for (const fpath of fpaths) {
      const fname = path.basename(fpath, ".opam");
      const dname = path.dirname(fpath);
      // WARNING: A file URL pin makes opam use rsync and skip the VCS backend.
      // oxlint-disable-next-line no-await-in-loop -- opam pins one package at a time
      await exec("opam", ["pin", "--no-action", "add", `${fname}.dev`, "."], {
        cwd: dname,
      });
    }
  });
};

const repositoryAdd = async (name: string, address: string) => {
  await exec("opam", [
    "repository",
    OPAM_ALL_SWITCHES,
    "--set-default",
    "add",
    name,
    address,
  ]);
};

/**
 * Adds opam repositories in order, from lowest priority to highest.
 *
 * @param repositories - Repositories to add. The first entry has the lowest priority.
 */
export const repositoryAddAll = async (
  repositories: readonly OpamRepository[]
) => {
  if (repositories.length === 0) {
    return;
  }

  await core.group("Initialising opam repositories", async () => {
    for (const [name, address] of repositories) {
      // oxlint-disable-next-line no-await-in-loop -- the order of addition sets the priority
      await repositoryAdd(name, address);
    }
  });
};

const repositoryList = async () => {
  const { exitCode, stdout } = await getExecOutput(
    "opam",
    ["repository", OPAM_ALL_SWITCHES, "--short", "list"],
    { ignoreReturnCode: true, silent: true }
  );

  if (exitCode === 0) {
    return stdout
      .split("\n")
      .map((repository) => repository.trim())
      .filter((repository) => repository.length > 0);
  }

  return [];
};

/** Removes every repository currently registered with opam. */
export const repositoryRemoveAll = async () => {
  await core.group("Removing opam repositories", async () => {
    const repositories = await repositoryList();

    if (repositories.length > 0) {
      await exec("opam", [
        "repository",
        OPAM_ALL_SWITCHES,
        "remove",
        ...repositories,
      ]);
    }
  });
};

/** Updates the package lists of the configured opam repositories. */
export const update = async () => {
  await core.group("Updating opam repositories", async () => {
    await exec("opam", ["update"]);
  });
};
