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

const binarySuffixOfHost = (host: Pick<environment.T, "arch" | "platform">) => {
  switch (host.platform) {
    case "windows": {
      return `${host.arch}-${host.platform}.exe`;
    }

    case "linux":
    case "macos": {
      return `${host.arch}-${host.platform}`;
    }

    default: {
      const unreachable: never = host.platform;
      throw new Error(`Unhandled platform: ${String(unreachable)}`);
    }
  }
};

const binaryNameOfPlatform = (platform: environment.Platform) => {
  switch (platform) {
    case "windows": {
      return "opam.exe";
    }

    case "linux":
    case "macos": {
      return "opam";
    }

    default: {
      const unreachable: never = platform;
      throw new Error(`Unhandled platform: ${String(unreachable)}`);
    }
  }
};

const gpgOfTarget = (target: inputs.Target) => {
  switch (target.platform) {
    case "windows": {
      return {
        command: path.win32.join(target.msys2Root, "usr", "bin", "gpg.exe"),
        toPath: paths.toMsys,
      };
    }

    case "linux":
    case "macos": {
      return {
        command: "gpg",
        toPath: (filePath: string) => filePath,
      };
    }

    default: {
      const unreachable: never = target;
      throw new Error(`Unhandled platform: ${String(unreachable)}`);
    }
  }
};

const findValidSigFingerprint = (stdout: string) => {
  const line = stdout
    .split(/\r?\n/u)
    .find((entry) => entry.startsWith("[GNUPG:] VALIDSIG "));

  return line?.trim().split(/\s+/u).at(-1) ?? null;
};

const windowsInitArgs = (
  target: Extract<inputs.Target, { readonly platform: "windows" }>
) => {
  switch (target.windowsEnv) {
    case "msys2": {
      return [`--cygwin-location=${target.msys2Root}`] as const;
    }

    case "cygwin": {
      return ["--cygwin-internal-install"] as const;
    }

    default: {
      const unreachable: never = target.windowsEnv;
      throw new Error(`Unhandled Windows environment: ${String(unreachable)}`);
    }
  }
};

const initArgsOfTarget = (target: inputs.Target) => {
  switch (target.platform) {
    case "windows": {
      return windowsInitArgs(target);
    }

    case "linux":
    case "macos": {
      return target.disableSandboxing
        ? (["--disable-sandboxing"] as const)
        : [];
    }

    default: {
      const unreachable: never = target;
      throw new Error(`Unhandled platform: ${String(unreachable)}`);
    }
  }
};

const windowsCompilerPackages = (
  windowsCompiler: inputs.WindowsCompiler,
  compiler: string
) => {
  switch (windowsCompiler) {
    case "msvc": {
      return [compiler, "system-msvc"] as const;
    }

    case "mingw": {
      return [compiler] as const;
    }

    default: {
      const unreachable: never = windowsCompiler;
      throw new Error(`Unhandled Windows compiler: ${String(unreachable)}`);
    }
  }
};

const compilerPackagesOfTarget = (
  target: inputs.Target,
  { compiler }: { readonly compiler: string }
) => {
  switch (target.platform) {
    case "windows": {
      return windowsCompilerPackages(target.windowsCompiler, compiler);
    }

    case "linux":
    case "macos": {
      return [compiler] as const;
    }

    default: {
      const unreachable: never = target;
      throw new Error(`Unhandled platform: ${String(unreachable)}`);
    }
  }
};

const verifySignatureExn = async (
  target: inputs.Target,
  {
    binaryPath,
    publicKeyPath,
    signaturePath,
  }: {
    readonly binaryPath: string;
    readonly publicKeyPath: string;
    readonly signaturePath: string;
  }
) => {
  const gpgHome = await fs.mkdtemp(path.join(os.tmpdir(), "setup-ocaml-gpg-"));
  const gpg = gpgOfTarget(target);

  try {
    await exec(gpg.command, [
      "--batch",
      "--homedir",
      gpg.toPath(gpgHome),
      "--import",
      gpg.toPath(publicKeyPath),
    ]);

    const { stdout } = await getExecOutput(
      gpg.command,
      [
        "--batch",
        "--homedir",
        gpg.toPath(gpgHome),
        "--status-fd",
        "1",
        "--verify",
        gpg.toPath(signaturePath),
        gpg.toPath(binaryPath),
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
 * @param params - Prerelease policy and target host platform and architecture.
 * @returns The selected opam version and its binary and signature URLs.
 */
export const findLatestReleaseExn = async (
  client: githubClient.T,
  {
    allowPrerelease,
    host,
  }: {
    readonly allowPrerelease: boolean;
    readonly host: Pick<environment.T, "arch" | "platform">;
  }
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

  const suffix = binarySuffixOfHost(host);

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

const acquire = async (
  target: inputs.Target,
  { release }: { readonly release: Release }
) => {
  await core.group("Installing opam", async () => {
    const { binaryUrl, signatureUrl, version } = release;
    const cachedDir = toolCache.find("opam", version, target.arch);
    const binName = binaryNameOfPlatform(target.platform);

    if (cachedDir !== "") {
      core.addPath(cachedDir);
      core.info("Added cached opam to the path");

      return;
    }

    const [binaryPath, signaturePath, publicKeyPath] = await Promise.all([
      toolCache.downloadTool(binaryUrl),
      toolCache.downloadTool(signatureUrl),
      toolCache.downloadTool(devPublicKeyUrl),
    ]);

    core.info(`Downloaded opam ${version} from ${binaryUrl}`);
    await verifySignatureExn(target, {
      binaryPath,
      publicKeyPath,
      signaturePath,
    });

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
  { initialRepo }: { readonly initialRepo: inputs.Repository | null }
) => {
  await core.group("Initialising opam state", async () => {
    await systemPackages.install(target);

    const extraArgs = initArgsOfTarget(target);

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
 * @param params - Opam release to install and optional initial repository for a new root.
 */
export const setup = async (
  target: inputs.Target,
  {
    initialRepo,
    release,
  }: {
    readonly initialRepo: inputs.Repository | null;
    readonly release: Release;
  }
) => {
  await acquire(target, { release });
  await init(target, { initialRepo });
};

/**
 * Creates a local opam switch for the resolved compiler package.
 *
 * @param target - Resolved setup target used to decide whether system-msvc is added.
 * @param params - Compiler package passed to opam switch create.
 */
export const installCompiler = async (
  target: inputs.Target,
  { compiler }: { readonly compiler: string }
) => {
  await core.group("Installing OCaml compiler", async () => {
    const pkgs = compilerPackagesOfTarget(target, { compiler });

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

const addRepository = async ({
  address,
  name,
}: {
  readonly address: string;
  readonly name: string;
}) => {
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
      await addRepository({ address, name });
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
