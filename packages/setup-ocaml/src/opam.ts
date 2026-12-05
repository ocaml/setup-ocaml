import * as fs from "node:fs/promises";
import * as os from "node:os";
import path from "node:path";

import * as core from "@actions/core";
import { exec, getExecOutput } from "@actions/exec";
import * as toolCache from "@actions/tool-cache";
import * as semver from "semver";

import type * as environment from "./environment.js";
import type * as githubClient from "./github-client.js";
import type * as inputs from "./inputs.js";
import * as paths from "./paths.js";
import * as systemPackages from "./system-packages.js";

interface Release {
  readonly binaryUrl: string;
  readonly signatureUrl: string;
  readonly version: string;
}

const stableVersionRange = "<2.7.0";
const executableMode = 0o700;
const allSwitchesFlag = "--all-switches";
const devPublicKeyUrl = "https://opam.ocaml.org/opam-dev-pubkey.pgp";
const devPublicKeyFingerprint = "92C526AE50DF39470EB2911BED4CF1CA67CBAA92";

const findValidSigFingerprint = (stdout: string) => {
  const line = stdout
    .split(/\r?\n/u)
    .find((entry) => entry.startsWith("[GNUPG:] VALIDSIG "));

  return line?.trim().split(/\s+/u).at(-1) ?? null;
};

const verifySignatureExn = async (
  target: inputs.Target,
  binaryPath: string,
  signaturePath: string,
  publicKeyPath: string
) => {
  const gpgHome = await fs.mkdtemp(path.join(os.tmpdir(), "setup-ocaml-gpg-"));

  const gpg =
    target.platform === "windows"
      ? path.win32.join(target.msys2Root, "usr", "bin", "gpg.exe")
      : "gpg";

  const toGpgPath = (filePath: string) =>
    target.platform === "windows" ? paths.toMsys(filePath) : filePath;

  try {
    await exec(gpg, [
      "--batch",
      "--homedir",
      toGpgPath(gpgHome),
      "--import",
      toGpgPath(publicKeyPath),
    ]);

    const { stdout } = await getExecOutput(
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

    const fingerprint = findValidSigFingerprint(stdout);

    if (fingerprint !== devPublicKeyFingerprint) {
      throw new Error(
        `The opam binary was not signed by the expected key '${devPublicKeyFingerprint}'.`
      );
    }

    core.info(`Verified opam signature with key ${devPublicKeyFingerprint}`);
  } finally {
    await fs.rm(gpgHome, { force: true, recursive: true });
  }
};

/**
 * Selects the newest opam release that has a signed binary for this runner. A newer match without a signature throws.
 *
 * @param client - GitHub client used to list ocaml/opam releases.
 * @param allowPrerelease - When true, any release is eligible, including pre-releases. When false, only stable releases before 2.7.0 are eligible.
 * @param host - Target host platform and architecture.
 * @returns The selected opam version and its binary and signature URLs.
 */
export const findLatestReleaseExn = async (
  client: githubClient.T,
  allowPrerelease: boolean,
  host: Pick<environment.T, "arch" | "platform">
) => {
  const range = allowPrerelease ? "*" : stableVersionRange;

  const data = await client.paginate(client.rest.repos.listReleases, {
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
    .filter((item) =>
      semver.satisfies(item.tag_name, range, {
        includePrerelease: allowPrerelease,
        loose: true,
      })
    )
    .toSorted(({ tag_name: v1 }, { tag_name: v2 }) =>
      semver.rcompare(v1, v2, { loose: true })
    );

  if (releases.length === 0) {
    throw new Error(
      `No opam release matched the built-in range '${range}' (allow-prerelease-opam: ${allowPrerelease}, releases received: ${data.length}). Check opam releases and your setup-ocaml version.`
    );
  }

  const suffix =
    host.platform === "windows"
      ? `${host.arch}-${host.platform}.exe`
      : `${host.arch}-${host.platform}`;

  for (const item of releases) {
    const asset = item.assets.find((candidate) =>
      candidate.name.endsWith(suffix)
    );

    if (asset) {
      const signature = item.assets.find(
        (candidate) => candidate.name === `${asset.name}.sig`
      );

      if (!signature) {
        throw new Error(
          `Failed to find the signature '${asset.name}.sig' in the opam ${item.tag_name} release. Refusing to install an unsigned opam binary.`
        );
      }

      return {
        binaryUrl: asset.browser_download_url,
        signatureUrl: signature.browser_download_url,
        version: item.tag_name,
      } satisfies Release;
    }
  }

  throw new Error(
    `Failed to find opam binary for '${host.platform}' and '${host.arch}'. Please check if this combination is supported by opam.`
  );
};

const acquire = async (target: inputs.Target, release: Release) => {
  await core.group("Installing opam", async () => {
    const { binaryUrl, signatureUrl, version } = release;
    const cachedDir = toolCache.find("opam", version, target.arch);

    if (cachedDir !== "") {
      core.addPath(cachedDir);
      core.info("Added cached opam to the path");

      return;
    }

    const binName = target.platform === "windows" ? "opam.exe" : "opam";

    const [binaryPath, signaturePath, publicKeyPath] = await Promise.all([
      toolCache.downloadTool(binaryUrl),
      toolCache.downloadTool(signatureUrl),
      toolCache.downloadTool(devPublicKeyUrl),
    ]);

    core.info(`Downloaded opam ${version} from ${binaryUrl}`);
    await verifySignatureExn(target, binaryPath, signaturePath, publicKeyPath);

    const cached = await toolCache.cacheFile(
      binaryPath,
      binName,
      "opam",
      version,
      target.arch
    );

    core.info(`Successfully cached opam to ${cached}`);
    await fs.chmod(path.join(cached, binName), executableMode);
    core.addPath(cached);
    core.info("Added opam to the path");
  });
};

const init = async (
  target: inputs.Target,
  initialRepo: inputs.Repository | null
) => {
  await core.group("Initialising opam state", async () => {
    await systemPackages.install(target);

    const extraArgs: string[] = [];

    if (target.platform === "windows") {
      extraArgs.push(
        target.windowsEnv === "msys2"
          ? `--cygwin-location=${target.msys2Root}`
          : "--cygwin-internal-install"
      );
    } else if (target.disableSandboxing) {
      extraArgs.push("--disable-sandboxing");
    }

    await exec("opam", [
      "init",
      "--auto-setup",
      "--bare",
      ...extraArgs,
      "--enable-shell-hook",
      ...(initialRepo ?? []),
    ]);
  });
};

/**
 * Downloads opam when needed and initialises the opam root.
 *
 * @param target - Resolved host and platform setup target.
 * @param release - Opam release whose binary is installed.
 * @param initialRepo - Repository passed to opam init, or null when reusing an existing root.
 */
export const setup = async (
  target: inputs.Target,
  release: Release,
  initialRepo: inputs.Repository | null
) => {
  await acquire(target, release);
  await init(target, initialRepo);
};

/**
 * Creates a local opam switch for the resolved compiler package.
 *
 * @param target - Resolved setup target used to decide whether system-msvc is added.
 * @param compiler - Compiler package passed to opam switch create.
 */
export const installCompiler = async (
  target: inputs.Target,
  compiler: string
) => {
  await core.group("Installing OCaml compiler", async () => {
    const pkgs =
      target.platform === "windows" && target.windowsCompiler === "msvc"
        ? [compiler, "system-msvc"]
        : [compiler];

    await exec("opam", [
      "switch",
      "--no-install",
      `--packages=${pkgs.join(",")}`,
      "create",
      ".",
    ]);
  });
};

/**
 * Pins each local opam file at its directory so opam can see the VCS.
 *
 * @param files - Absolute paths of the opam files to pin.
 */
export const pin = async (files: readonly string[]) => {
  if (files.length === 0) {
    return;
  }

  await core.group("Pinning local packages", async () => {
    for (const file of files) {
      const name = path.basename(file, ".opam");
      const dir = path.dirname(file);
      // oxlint-disable-next-line no-await-in-loop -- opam pins one package at a time
      await exec("opam", ["pin", "--no-action", "add", `${name}.dev`, "."], {
        cwd: dir,
      });
    }
  });
};

const addRepository = async (name: string, address: string) => {
  await exec("opam", [
    "repository",
    allSwitchesFlag,
    "--set-default",
    "add",
    name,
    address,
  ]);
};

/**
 * Adds opam repositories in order, from lowest priority to highest.
 *
 * @param repos - Repositories to add. The first entry has the lowest priority.
 */
export const addRepositories = async (repos: readonly inputs.Repository[]) => {
  if (repos.length === 0) {
    return;
  }

  await core.group("Initialising opam repositories", async () => {
    for (const [name, address] of repos) {
      // oxlint-disable-next-line no-await-in-loop -- the order of addition sets the priority
      await addRepository(name, address);
    }
  });
};

const listRepositories = async () => {
  const { exitCode, stdout } = await getExecOutput(
    "opam",
    ["repository", allSwitchesFlag, "--short", "list"],
    { ignoreReturnCode: true, silent: true }
  );

  if (exitCode !== 0) {
    return [];
  }

  return stdout
    .split("\n")
    .map((repo) => repo.trim())
    .filter((repo) => repo.length > 0);
};

/** Removes every repository currently registered with opam. */
export const removeAllRepositories = async () => {
  await core.group("Removing opam repositories", async () => {
    const repos = await listRepositories();

    if (repos.length > 0) {
      await exec("opam", ["repository", allSwitchesFlag, "remove", ...repos]);
    }
  });
};

/** Updates the package lists of the configured opam repositories. */
export const update = async () => {
  await core.group("Updating opam repositories", async () => {
    await exec("opam", ["update"]);
  });
};
