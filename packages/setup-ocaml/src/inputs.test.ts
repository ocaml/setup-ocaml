import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { setInputs } from "../test/runner.js";
import * as inputs from "./inputs.js";

describe("inputs.ofEnvExn", () => {
  beforeEach(() => {
    setInputs();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("parses the default inputs", () => {
    expect(inputs.ofEnvExn("linux")).toMatchInlineSnapshot(`
      {
        "allowPrereleaseOpam": false,
        "cache": {
          "dune": false,
          "kind": "enabled",
          "prefix": "v3",
        },
        "githubToken": "token",
        "ocamlCompiler": "5.5",
        "opamDisableSandboxing": false,
        "opamPin": {
          "kind": "enabled",
          "localPackages": "*.opam",
        },
        "opamRepositories": [
          [
            "default",
            "https://opam.ocaml.org",
          ],
        ],
        "windowsCompiler": "mingw",
        "windowsEnv": "cygwin",
      }
    `);
  });

  it("orders repositories from lowest to highest priority", () => {
    setInputs({
      "opam-repositories":
        "overlay: https://example.com/overlay\ndefault: https://opam.ocaml.org",
    });
    expect(inputs.ofEnvExn("linux").opamRepositories).toMatchInlineSnapshot(`
      [
        [
          "default",
          "https://opam.ocaml.org",
        ],
        [
          "overlay",
          "https://example.com/overlay",
        ],
      ]
    `);
  });

  it("ignores dune-cache when cache is disabled", () => {
    setInputs({ cache: "false", "dune-cache": "true" });
    expect(inputs.ofEnvExn("linux").cache).toStrictEqual({ kind: "disabled" });
  });

  it("disables local package pinning when opam-pin is false", () => {
    setInputs({ "opam-pin": "false" });
    expect(inputs.ofEnvExn("linux").opamPin).toStrictEqual({
      kind: "disabled",
    });
  });

  it("ignores opam-disable-sandboxing on Windows while honouring it on Unix", () => {
    setInputs({ "opam-disable-sandboxing": "true" });
    expect({
      linux: inputs.ofEnvExn("linux").opamDisableSandboxing,
      macos: inputs.ofEnvExn("macos").opamDisableSandboxing,
      windows: inputs.ofEnvExn("windows").opamDisableSandboxing,
    }).toStrictEqual({
      linux: true,
      macos: true,
      windows: false,
    });
  });

  it("normalises Windows compiler and environment names case-insensitively", () => {
    setInputs({
      "windows-compiler": "MSVC",
      "windows-environment": "MSYS2",
    });

    const parsed = inputs.ofEnvExn("windows");
    expect(parsed.windowsCompiler).toBe("msvc");
    expect(parsed.windowsEnv).toBe("msys2");
  });

  it("reports invalid inputs", () => {
    const output = [
      { "windows-environment": "wsl" },
      { "windows-compiler": "clang" },
      { "opam-repositories": "- https://opam.ocaml.org" },
      { "opam-repositories": "{}" },
      { "opam-pin": "maybe" },
    ]
      .map((overrides) => {
        setInputs(overrides);
        const [[name, value] = []] = Object.entries(overrides);

        try {
          inputs.ofEnvExn("linux");

          return `${name}: ${value}\n  accepted`;
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);

          return `${name}: ${value}\n  ${message.replaceAll("\n", "\n  ")}`;
        }
      })
      .join("\n");

    expect(output).toMatchInlineSnapshot(`
      windows-environment: wsl
        Invalid windows-environment value 'wsl'. Supported values: cygwin, msys2
      windows-compiler: clang
        Invalid windows-compiler value 'clang'. Supported values: mingw, msvc
      opam-repositories: - https://opam.ocaml.org
        opam-repositories input must be a YAML mapping of name: URL pairs
      opam-repositories: {}
        opam-repositories input must not be empty
      opam-pin: maybe
        Input does not meet YAML 1.2 "Core Schema" specification: opam-pin
        Support boolean input list: \`true | True | TRUE | false | False | FALSE\`
    `);
  });
});
