import * as core from "@actions/core";
import * as yaml from "yaml";
import { z } from "zod";

import * as environment from "./environment.js";

const repositoriesSchema = z.record(z.string(), z.string());
const windowsEnvSchema = z.enum(["cygwin", "msys2"]);
const windowsCompilerSchema = z.enum(["mingw", "msvc"]);

/** One opam repository name and its URL. */
export type Repository = readonly [name: string, url: string];

/** Non-empty list of opam repositories ordered from lowest to highest priority. */
export type Repositories = readonly [Repository, ...Repository[]];

type WindowsEnv = z.infer<typeof windowsEnvSchema>;

/** Windows C toolchain selected for the OCaml compiler. */
export type WindowsCompiler = z.infer<typeof windowsCompilerSchema>;

type Cache =
  | { readonly kind: "disabled" }
  | {
      readonly dune: boolean;
      readonly kind: "enabled";
      readonly prefix: string;
    };

type Pin =
  | { readonly kind: "disabled" }
  | {
      readonly kind: "enabled";
      readonly localPackages: string;
    };

/** Values read from the setup-ocaml action inputs. */
export interface T {
  readonly allowPrereleaseOpam: boolean;
  readonly cache: Cache;
  readonly githubToken: string;
  readonly ocamlCompiler: string;
  readonly opamDisableSandboxing: boolean;
  readonly opamPin: Pin;
  readonly opamRepositories: Repositories;
  readonly windowsCompiler: WindowsCompiler;
  readonly windowsEnv: WindowsEnv;
}

/** Combined host environment and platform-specific action configuration. */
export type Target =
  | (Extract<environment.T, { readonly platform: environment.UnixPlatform }> & {
      readonly disableSandboxing: boolean;
    })
  | (Extract<environment.T, { readonly platform: "windows" }> & {
      readonly windowsCompiler: WindowsCompiler;
      readonly windowsEnv: WindowsEnv;
    });

const repositoriesOfYamlExn = (raw: string) => {
  const parsed = repositoriesSchema.safeParse(
    yaml.parse(raw, { schema: "failsafe" })
  );

  if (!parsed.success) {
    throw new Error(
      "opam-repositories input must be a YAML mapping of name: URL pairs",
      {
        cause: parsed.error,
      }
    );
  }

  const [lowest, ...rest] = Object.entries(parsed.data).toReversed();

  if (lowest === undefined) {
    throw new Error("opam-repositories input must not be empty");
  }

  return [lowest, ...rest] as const satisfies Repositories;
};

const enumOfStringExn = <const V extends string>(
  schema: z.ZodEnum<Record<V, V>>,
  { name, raw }: { readonly name: string; readonly raw: string }
) => {
  const value = raw.toLowerCase();
  const parsed = schema.safeParse(value);

  if (!parsed.success) {
    throw new Error(
      `Invalid ${name} value '${value}'. Supported values: ${schema.options.join(", ")}`
    );
  }

  return parsed.data;
};

/**
 * Reads and validates the setup-ocaml action inputs from the environment.
 *
 * @param platform - Target host platform used to decide whether sandboxing applies.
 * @returns The parsed action inputs.
 */
export const ofEnvExn = (
  platform: environment.Platform = environment.current().platform
) => {
  const ocamlCompiler = core.getInput("ocaml-compiler", { required: true });

  const opamRepositories = repositoriesOfYamlExn(
    core.getInput("opam-repositories")
  );

  const opamPin: Pin = core.getBooleanInput("opam-pin")
    ? {
        kind: "enabled",
        localPackages: core.getInput("opam-local-packages"),
      }
    : { kind: "disabled" };

  const opamDisableSandboxing =
    platform !== "windows" && core.getBooleanInput("opam-disable-sandboxing");

  const cache: Cache = core.getBooleanInput("cache")
    ? {
        dune: core.getBooleanInput("dune-cache"),
        kind: "enabled",
        prefix: core.getInput("cache-prefix"),
      }
    : { kind: "disabled" };

  const windowsEnv = enumOfStringExn(windowsEnvSchema, {
    name: "windows-environment",
    raw: core.getInput("windows-environment"),
  });

  const windowsCompiler = enumOfStringExn(windowsCompilerSchema, {
    name: "windows-compiler",
    raw: core.getInput("windows-compiler"),
  });

  const allowPrereleaseOpam = core.getBooleanInput("allow-prerelease-opam");
  const githubToken = core.getInput("github-token");

  return {
    allowPrereleaseOpam,
    cache,
    githubToken,
    ocamlCompiler,
    opamDisableSandboxing,
    opamPin,
    opamRepositories,
    windowsCompiler,
    windowsEnv,
  } satisfies T;
};

/**
 * Combines the parsed inputs with the detected host environment into a setup target.
 *
 * @param t - Parsed action inputs.
 * @param host - Detected host environment.
 * @returns The platform-narrowed setup target.
 */
export const toTarget = (t: T, host: environment.T) => {
  switch (host.platform) {
    case "windows": {
      return {
        ...host,
        windowsCompiler: t.windowsCompiler,
        windowsEnv: t.windowsEnv,
      } satisfies Target;
    }

    case "linux":
    case "macos": {
      return {
        ...host,
        disableSandboxing: t.opamDisableSandboxing,
      } satisfies Target;
    }

    default: {
      const unreachable: never = host;
      throw new Error(`Unhandled platform: ${String(unreachable)}`);
    }
  }
};
