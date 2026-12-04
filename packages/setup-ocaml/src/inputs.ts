import * as core from "@actions/core";
import * as yaml from "yaml";
import { z } from "zod";

import { PLATFORM } from "./constants.js";

const OpamRepositories = z.record(z.string(), z.string());

const SANDBOXING_SUPPORTED = PLATFORM !== "windows";

/** One opam repository name and its URL. */
export type OpamRepository = readonly [name: string, url: string];

/** Windows environment used to run the opam shell. */
export type WindowsEnvironment = "cygwin" | "msys2";

/** Windows C toolchain selected for the OCaml compiler. */
export type WindowsCompiler = "mingw" | "msvc";

/** Values read from the setup-ocaml action inputs. */
export interface Inputs {
  readonly ocamlCompiler: string;
  readonly opamRepositoriesLowestPriorityFirst: readonly OpamRepository[];
  readonly opamPin: boolean;
  readonly opamLocalPackages: string;
  readonly opamDisableSandboxing: boolean;
  readonly cache: boolean;
  readonly duneCache: boolean;
  readonly cachePrefix: string;
  readonly windowsEnvironment: WindowsEnvironment;
  readonly windowsCompiler: WindowsCompiler;
  readonly allowPrereleaseOpam: boolean;
  readonly githubToken: string;
}

const parseOpamRepositories = (input: string) => {
  const parsed = OpamRepositories.safeParse(
    yaml.parse(input, { schema: "failsafe" })
  );

  if (!parsed.success) {
    throw new Error(
      "opam-repositories input must be a YAML mapping of name: URL pairs",
      {
        cause: parsed.error,
      }
    );
  }

  const entries = Object.entries(parsed.data);

  if (entries.length === 0) {
    throw new Error("opam-repositories input must not be empty");
  }

  return entries.toReversed();
};

const parseWindowsEnvironment = (input: string) => {
  const value = input.toLowerCase();

  if (value !== "cygwin" && value !== "msys2") {
    throw new Error(
      `Invalid windows-environment value '${value}'. Supported values: cygwin, msys2`
    );
  }

  return value;
};

const parseWindowsCompiler = (input: string) => {
  const value = input.toLowerCase();

  if (value !== "mingw" && value !== "msvc") {
    throw new Error(
      `Invalid windows-compiler value '${value}'. Supported values: mingw, msvc`
    );
  }

  return value;
};

/**
 * Reads the setup-ocaml action inputs from the environment.
 *
 * @returns The parsed action inputs.
 */
export const readInputs = () => {
  const ocamlCompiler = core.getInput("ocaml-compiler", { required: true });

  const opamRepositoriesLowestPriorityFirst = parseOpamRepositories(
    core.getInput("opam-repositories")
  );

  const opamPin = core.getBooleanInput("opam-pin");
  const opamLocalPackages = core.getInput("opam-local-packages");

  const opamDisableSandboxing =
    SANDBOXING_SUPPORTED && core.getBooleanInput("opam-disable-sandboxing");

  const cache = core.getBooleanInput("cache");
  const duneCache = cache && core.getBooleanInput("dune-cache");
  const cachePrefix = core.getInput("cache-prefix");

  const windowsEnvironment = parseWindowsEnvironment(
    core.getInput("windows-environment")
  );

  const windowsCompiler = parseWindowsCompiler(
    core.getInput("windows-compiler")
  );

  const allowPrereleaseOpam = core.getBooleanInput("allow-prerelease-opam");
  const githubToken = core.getInput("github-token");

  return {
    allowPrereleaseOpam,
    cache,
    cachePrefix,
    duneCache,
    githubToken,
    ocamlCompiler,
    opamDisableSandboxing,
    opamLocalPackages,
    opamPin,
    opamRepositoriesLowestPriorityFirst,
    windowsCompiler,
    windowsEnvironment,
  } satisfies Inputs;
};
