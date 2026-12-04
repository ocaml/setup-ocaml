import * as fs from "node:fs";
import path from "node:path";
import * as process from "node:process";

import type { DownloadOptions } from "@actions/cache";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  vi,
  it,
} from "vite-plus/test";

import * as dune from "../src/dune.js";
import * as environment from "../src/environment.js";
import * as inputs from "../src/inputs.js";
import * as installer from "../src/installer.js";
import { githubRequests, runnerRoot, setInputs } from "./runner.js";

const { arch, platform } = environment.current();

const cacheEntries = new Set<string>();
const transcript: string[] = [];
let flushStdout = () => {};

const recordingCache = {
  isFeatureAvailable: () => true,
  // oxlint-disable-next-line require-await -- the Actions cache API returns a promise and this client only records
  restoreCache: async (
    paths: string[],
    key: string,
    restoreKeys: string[] = [],
    options: DownloadOptions = {}
  ) => {
    flushStdout();

    const hit = [key, ...restoreKeys].find((candidate) =>
      [...cacheEntries].some((entry) => entry.startsWith(candidate))
    );

    const mode = options.lookupOnly === true ? "look up" : "restore";
    transcript.push(
      `cache ${mode} ${key}: ${hit === undefined ? "miss" : "hit"}`,
      ...paths.map((cachePath) => `  ${cachePath}`)
    );

    return hit;
  },
  // oxlint-disable-next-line require-await -- the Actions cache API returns a promise and this client only records
  saveCache: async (paths: string[], key: string) => {
    flushStdout();
    cacheEntries.add(key);
    transcript.push(
      `cache save ${key}`,
      ...paths.map((cachePath) => `  ${cachePath}`)
    );

    return 1;
  },
};

const workspace = path.join(runnerRoot, "workspace");
const home = path.join(runnerRoot, "home");
const toolCache = path.join(runnerRoot, "tool-cache");

let savedEnvironment: NodeJS.ProcessEnv = {};

const normalise = (text: string) =>
  text
    .replaceAll(runnerRoot, "<runner>")
    .replaceAll(new RegExp(`\\b${platform}\\b`, "gu"), "<platform>")
    .replaceAll(new RegExp(`\\b${arch}\\b`, "gu"), "<arch>")
    .replaceAll(/\b[0-9a-f]{64}\b/gu, "<sha256>")
    .replaceAll(/(?<=opam cache key: <platform>,)[^,]+/gu, "<os-release>");

const resetRunner = () => {
  for (const entry of fs.readdirSync(runnerRoot)) {
    fs.rmSync(path.join(runnerRoot, entry), { force: true, recursive: true });
  }

  for (const directory of [home, workspace]) {
    fs.mkdirSync(directory, { recursive: true });
  }

  for (const file of [
    "github-env",
    "github-path",
    "github-state",
    "github-output",
  ]) {
    fs.writeFileSync(path.join(runnerRoot, file), "");
  }

  for (const version of ["2.6.1", "2.7.0-alpha1"]) {
    const directory = path.join(toolCache, "opam", version, arch);
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(`${directory}.complete`, "");
    fs.writeFileSync(
      path.join(directory, "opam"),
      [
        "#!/bin/sh",
        'if [ "$*" = "repository --all-switches --short list" ] && [ -e "$OPAMROOT/config" ]; then',
        "  echo default",
        "fi",
      ].join("\n"),
      { mode: 0o755 }
    );
  }
};

const runAction = async (overrides: Record<string, string> = {}) => {
  setInputs(overrides);
  githubRequests.length = 0;
  transcript.length = 0;

  try {
    await installer.run(inputs.ofEnvExn(), { cacheClient: recordingCache });
  } catch (error) {
    flushStdout();
    transcript.push(
      `error: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  flushStdout();

  return normalise([...githubRequests.toSorted(), ...transcript].join("\n"));
};

const readCommandFile = (name: string) => {
  const text = fs.readFileSync(path.join(runnerRoot, name), "utf-8");

  return normalise(
    text
      .replaceAll(
        /^(?<name>.+)<<(?<delimiter>ghadelimiter_[\w-]+)\n(?<value>[\s\S]*?)\n\k<delimiter>$/gmu,
        "$<name>=$<value>"
      )
      .replace(
        /^OPAMDOWNLOADJOBS=\d+$/mu,
        "OPAMDOWNLOADJOBS=<available parallelism>"
      )
      .trimEnd()
  );
};

const givenOpamRoot = () => {
  fs.mkdirSync(path.join(home, ".opam"), { recursive: true });
  fs.writeFileSync(path.join(home, ".opam", "config"), "");
};

const givenLocalSwitch = () => {
  fs.mkdirSync(path.join(workspace, "_opam", ".opam-switch"), {
    recursive: true,
  });
  fs.writeFileSync(
    path.join(workspace, "_opam", ".opam-switch", "switch-config"),
    ""
  );
};

describe("setup-ocaml action", () => {
  beforeEach(() => {
    savedEnvironment = { ...process.env };
    cacheEntries.clear();
    transcript.length = 0;
    resetRunner();
    const stdoutWrite = vi.spyOn(process.stdout, "write");
    flushStdout = () => {
      for (const call of stdoutWrite.mock.calls) {
        for (const line of String(call[0]).split("\n")) {
          if (line.startsWith("[command]")) {
            transcript.push(line.replace(/^\[command\]\S*\//u, ""));
          } else if (
            /^::(?:error|warning|notice)::|^::debug::(?:opam|dune) cache key/u.test(
              line
            )
          ) {
            transcript.push(line);
          }
        }
      }

      stdoutWrite.mockClear();
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();

    for (const name of Object.keys(process.env)) {
      if (!(name in savedEnvironment)) {
        Reflect.deleteProperty(process.env, name);
      }
    }

    Object.assign(process.env, savedEnvironment);
  });

  it("sets up opam and the compiler on a fresh runner", async () => {
    await expect(runAction()).resolves.toMatchInlineSnapshot(`
    GET /repos/ocaml/opam-repository/contents/packages/ocaml-base-compiler
    GET /repos/ocaml/opam/releases
    ::debug::opam cache key: <platform>,<os-release>,<arch>,2.6.1,ocaml-base-compiler.5.5.0,https://opam.ocaml.org,sandbox
    cache restore v3-setup-ocaml-opam-<sha256>: miss
      <runner>/home/.opam
      <runner>/workspace/_opam
    opam init --auto-setup --bare --enable-shell-hook default https://opam.ocaml.org
    opam switch --no-install --packages=ocaml-base-compiler.5.5.0 create .
    ::debug::opam cache key: <platform>,<os-release>,<arch>,2.6.1,ocaml-base-compiler.5.5.0,https://opam.ocaml.org,sandbox
    cache look up v3-setup-ocaml-opam-<sha256>: miss
      <runner>/home/.opam
      <runner>/workspace/_opam
    opam clean --all-switches --download-cache --logs --repo-cache --untracked --unused-repositories
    cache save v3-setup-ocaml-opam-<sha256>
      <runner>/home/.opam
      <runner>/workspace/_opam
    opam config report
  `);
    expect(readCommandFile("github-env")).toMatchInlineSnapshot(`
    OPAMCOLOR=always
    OPAMCONFIRMLEVEL=unsafe-yes
    OPAMDOWNLOADJOBS=<available parallelism>
    OPAMERRLOGLEN=0
    OPAMEXTERNALSOLVER=builtin-0install
    OPAMPRECISETRACKING=1
    OPAMRETRIES=10
    OPAMROOT=<runner>/home/.opam
    OPAMSOLVERTIMEOUT=600
    OPAMYES=1
    CLICOLOR_FORCE=1
  `);
    expect(readCommandFile("github-path")).toMatchInlineSnapshot(
      `<runner>/tool-cache/opam/2.6.1/<arch>`
    );
  });

  it("restores the opam cache that an earlier run saved", async () => {
    await runAction();
    resetRunner();
    await expect(runAction()).resolves.toMatchInlineSnapshot(`
    GET /repos/ocaml/opam-repository/contents/packages/ocaml-base-compiler
    GET /repos/ocaml/opam/releases
    ::debug::opam cache key: <platform>,<os-release>,<arch>,2.6.1,ocaml-base-compiler.5.5.0,https://opam.ocaml.org,sandbox
    cache restore v3-setup-ocaml-opam-<sha256>: hit
      <runner>/home/.opam
      <runner>/workspace/_opam
    opam init --auto-setup --bare --enable-shell-hook
    opam update
    opam config report
  `);
  });

  it("adds repositories from the lowest to the highest priority", async () => {
    const opamRepositories =
      "overlay: https://example.com/overlay\ndefault: https://opam.ocaml.org";

    await expect(
      runAction({ cache: "false", "opam-repositories": opamRepositories })
    ).resolves.toMatchInlineSnapshot(`
    GET /repos/ocaml/opam-repository/contents/packages/ocaml-base-compiler
    GET /repos/ocaml/opam/releases
    opam init --auto-setup --bare --enable-shell-hook default https://opam.ocaml.org
    opam repository --all-switches --set-default add overlay https://example.com/overlay
    opam switch --no-install --packages=ocaml-base-compiler.5.5.0 create .
    opam config report
  `);
  });

  it("replaces the repositories of an existing opam root", async () => {
    givenOpamRoot();
    await expect(runAction({ cache: "false" })).resolves.toMatchInlineSnapshot(`
    GET /repos/ocaml/opam-repository/contents/packages/ocaml-base-compiler
    GET /repos/ocaml/opam/releases
    opam init --auto-setup --bare --enable-shell-hook
    opam repository --all-switches remove default
    opam repository --all-switches --set-default add default https://opam.ocaml.org
    opam switch --no-install --packages=ocaml-base-compiler.5.5.0 create .
    opam config report
  `);
  });

  it("keeps an existing local switch", async () => {
    givenLocalSwitch();
    await expect(runAction({ cache: "false" })).resolves.toMatchInlineSnapshot(`
    GET /repos/ocaml/opam-repository/contents/packages/ocaml-base-compiler
    GET /repos/ocaml/opam/releases
    opam init --auto-setup --bare --enable-shell-hook default https://opam.ocaml.org
    opam repository --all-switches --set-default add default https://opam.ocaml.org
    opam config report
  `);
  });

  it("keeps an existing opam root and local switch", async () => {
    givenOpamRoot();
    givenLocalSwitch();
    await expect(runAction({ cache: "false" })).resolves.toMatchInlineSnapshot(`
    GET /repos/ocaml/opam-repository/contents/packages/ocaml-base-compiler
    GET /repos/ocaml/opam/releases
    opam init --auto-setup --bare --enable-shell-hook
    opam repository --all-switches remove default
    opam repository --all-switches --set-default add default https://opam.ocaml.org
    opam config report
  `);
  });

  it("disables sandboxing on request", async () => {
    await expect(runAction({ "opam-disable-sandboxing": "true" })).resolves
      .toMatchInlineSnapshot(`
    GET /repos/ocaml/opam-repository/contents/packages/ocaml-base-compiler
    GET /repos/ocaml/opam/releases
    ::debug::opam cache key: <platform>,<os-release>,<arch>,2.6.1,ocaml-base-compiler.5.5.0,https://opam.ocaml.org,nosandbox
    cache restore v3-setup-ocaml-opam-<sha256>: miss
      <runner>/home/.opam
      <runner>/workspace/_opam
    opam init --auto-setup --bare --disable-sandboxing --enable-shell-hook default https://opam.ocaml.org
    opam switch --no-install --packages=ocaml-base-compiler.5.5.0 create .
    ::debug::opam cache key: <platform>,<os-release>,<arch>,2.6.1,ocaml-base-compiler.5.5.0,https://opam.ocaml.org,nosandbox
    cache look up v3-setup-ocaml-opam-<sha256>: miss
      <runner>/home/.opam
      <runner>/workspace/_opam
    opam clean --all-switches --download-cache --logs --repo-cache --untracked --unused-repositories
    cache save v3-setup-ocaml-opam-<sha256>
      <runner>/home/.opam
      <runner>/workspace/_opam
    opam config report
  `);
  });

  it("installs a pre-release opam on request", async () => {
    await expect(runAction({ "allow-prerelease-opam": "true" })).resolves
      .toMatchInlineSnapshot(`
    GET /repos/ocaml/opam-repository/contents/packages/ocaml-base-compiler
    GET /repos/ocaml/opam/releases
    ::debug::opam cache key: <platform>,<os-release>,<arch>,2.7.0-alpha1,ocaml-base-compiler.5.5.0,https://opam.ocaml.org,sandbox
    cache restore v3-setup-ocaml-opam-<sha256>: miss
      <runner>/home/.opam
      <runner>/workspace/_opam
    opam init --auto-setup --bare --enable-shell-hook default https://opam.ocaml.org
    opam switch --no-install --packages=ocaml-base-compiler.5.5.0 create .
    ::debug::opam cache key: <platform>,<os-release>,<arch>,2.7.0-alpha1,ocaml-base-compiler.5.5.0,https://opam.ocaml.org,sandbox
    cache look up v3-setup-ocaml-opam-<sha256>: miss
      <runner>/home/.opam
      <runner>/workspace/_opam
    opam clean --all-switches --download-cache --logs --repo-cache --untracked --unused-repositories
    cache save v3-setup-ocaml-opam-<sha256>
      <runner>/home/.opam
      <runner>/workspace/_opam
    opam config report
  `);
  });

  it("resolves the ocaml-compiler input to a compiler package", async () => {
    const lines = [];

    for (const ocamlCompiler of [
      "4.08",
      "4.14.x",
      "5",
      "5.6",
      "5.6.0~alpha1",
      "4.02",
      "~4.02.2",
      "3.12",
      "ocaml-variants.5.5.0+options,ocaml-option-flambda",
      "6",
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- the cases share one fake runner and must run one at a time
      const output = await runAction({
        cache: "false",
        "ocaml-compiler": ocamlCompiler,
      });

      const result =
        /(?<=--packages=)\S+/u.exec(output)?.[0] ??
        /(?<=^error: ).*$/mu.exec(output)?.[0] ??
        output;

      lines.push(ocamlCompiler, `  ${result}`);

      if (output.includes("opam-repository-archive")) {
        lines.push("  (looked up in opam-repository-archive)");
      }
    }

    expect(lines.join("\n")).toMatchInlineSnapshot(`
    4.08
      ocaml-base-compiler.4.08.1
    4.14.x
      ocaml-base-compiler.4.14.2
    5
      ocaml-base-compiler.5.5.0
    5.6
      ocaml-base-compiler.5.6.0~alpha1
    5.6.0~alpha1
      ocaml-base-compiler.5.6.0~alpha1
    4.02
      ocaml-base-compiler.4.02.3
      (looked up in opam-repository-archive)
    ~4.02.2
      ocaml-base-compiler.4.02.3
      (looked up in opam-repository-archive)
    3.12
      ocaml-base-compiler.3.12.1
      (looked up in opam-repository-archive)
    ocaml-variants.5.5.0+options,ocaml-option-flambda
      ocaml-variants.5.5.0+options,ocaml-option-flambda
    6
      Could not find any OCaml compiler version matching '6' in the opam-repository or opam-repository-archive. Please check if you specified a valid version number or version range.
      (looked up in opam-repository-archive)
  `);
  });

  it("restores the Dune cache and records its key for the post step", async () => {
    await expect(runAction({ "dune-cache": "true" })).resolves
      .toMatchInlineSnapshot(`
    GET /repos/ocaml/opam-repository/contents/packages/ocaml-base-compiler
    GET /repos/ocaml/opam/releases
    ::debug::opam cache key: <platform>,<os-release>,<arch>,2.6.1,ocaml-base-compiler.5.5.0,https://opam.ocaml.org,sandbox
    cache restore v3-setup-ocaml-opam-<sha256>: miss
      <runner>/home/.opam
      <runner>/workspace/_opam
    opam init --auto-setup --bare --enable-shell-hook default https://opam.ocaml.org
    opam switch --no-install --packages=ocaml-base-compiler.5.5.0 create .
    ::debug::opam cache key: <platform>,<os-release>,<arch>,2.6.1,ocaml-base-compiler.5.5.0,https://opam.ocaml.org,sandbox
    cache look up v3-setup-ocaml-opam-<sha256>: miss
      <runner>/home/.opam
      <runner>/workspace/_opam
    opam clean --all-switches --download-cache --logs --repo-cache --untracked --unused-repositories
    cache save v3-setup-ocaml-opam-<sha256>
      <runner>/home/.opam
      <runner>/workspace/_opam
    ::debug::dune cache key: ocaml-base-compiler.5.5.0,workflow,job
    cache restore v3-setup-ocaml-dune-<platform>-<arch>-<sha256>-123: miss
      <runner>/home/.cache/dune
    opam install dune
    opam config report
  `);
    expect(readCommandFile("github-state")).toMatchInlineSnapshot(
      `dune-cache-key=v3-setup-ocaml-dune-<platform>-<arch>-<sha256>-123`
    );
  });

  it("pins the local opam packages", async () => {
    for (const name of ["foo.opam", "bar.opam"]) {
      fs.writeFileSync(path.join(workspace, name), "");
    }

    await expect(
      runAction({
        cache: "false",
        "opam-local-packages": path.join(workspace, "*.opam"),
      })
    ).resolves.toMatchInlineSnapshot(`
    GET /repos/ocaml/opam-repository/contents/packages/ocaml-base-compiler
    GET /repos/ocaml/opam/releases
    opam init --auto-setup --bare --enable-shell-hook default https://opam.ocaml.org
    opam switch --no-install --packages=ocaml-base-compiler.5.5.0 create .
    opam pin --no-action add bar.dev .
    opam pin --no-action add foo.dev .
    opam config report
  `);
  });

  it("skips pinning local packages when opam-pin is false", async () => {
    fs.writeFileSync(path.join(workspace, "foo.opam"), "");

    await expect(
      runAction({
        cache: "false",
        "opam-local-packages": path.join(workspace, "*.opam"),
        "opam-pin": "false",
      })
    ).resolves.toMatchInlineSnapshot(`
    GET /repos/ocaml/opam-repository/contents/packages/ocaml-base-compiler
    GET /repos/ocaml/opam/releases
    opam init --auto-setup --bare --enable-shell-hook default https://opam.ocaml.org
    opam switch --no-install --packages=ocaml-base-compiler.5.5.0 create .
    opam config report
  `);
  });

  it("trims and saves the Dune cache in the post step when state is present", async () => {
    setInputs();
    githubRequests.length = 0;
    transcript.length = 0;
    process.env.PATH = `${path.join(toolCache, "opam", "2.6.1", arch)}${path.delimiter}${process.env.PATH ?? ""}`;
    process.env["STATE_dune-cache-key"] = "v3-setup-ocaml-dune-key";

    await dune.post(environment.current(), { cacheClient: recordingCache });
    flushStdout();

    expect(normalise([...githubRequests.toSorted(), ...transcript].join("\n")))
      .toMatchInlineSnapshot(`
      GET /repos/ocaml/example/actions/runs/123/jobs
      opam exec -- dune cache trim --size=2500MB
      cache save v3-setup-ocaml-dune-key
        <runner>/home/.cache/dune
    `);
  });

  it("skips the post step when no Dune cache key was recorded", async () => {
    setInputs();
    githubRequests.length = 0;
    transcript.length = 0;

    await dune.post(environment.current(), { cacheClient: recordingCache });
    flushStdout();

    expect([...githubRequests, ...transcript]).toStrictEqual([]);
  });
});
