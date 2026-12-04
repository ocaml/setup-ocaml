import { describe, expect, it } from "vite-plus/test";

import * as opamDetector from "./opam-detector.js";

describe("opamDetector.toBuildTargetExn", () => {
  it("lists the dependencies of an opam package by package URL", () => {
    const output = opamDetector.outputSchema.parse({
      tree: [
        {
          dependencies: [
            { dependencies: [], name: "conf-g++", version: "1.0" },
            {
              dependencies: [
                {
                  dependencies: [],
                  name: "ocaml-base-compiler",
                  version: "5.5.0",
                },
              ],
              name: "ocaml",
              version: "5.5.0",
            },
          ],
          name: "example",
          version: "dev",
        },
      ],
    });

    const target = opamDetector.toBuildTargetExn(output, {
      filePath: "example.opam",
    });

    const lines = [
      ...target
        .directDependencies()
        .map(({ packageURL }) => `direct    ${packageURL.toString()}`),
      ...target
        .indirectDependencies()
        .map(({ packageURL }) => `indirect  ${packageURL.toString()}`),
    ];

    expect(lines.join("\n")).toMatchInlineSnapshot(`
      direct    pkg:opam/conf-g%2B%2B@1.0
      direct    pkg:opam/ocaml@5.5.0
      indirect  pkg:opam/ocaml-base-compiler@5.5.0
    `);
  });

  it("handles cyclic and repeated dependencies without recursing infinitely", () => {
    const output = opamDetector.outputSchema.parse({
      tree: [
        {
          dependencies: [
            {
              dependencies: [
                {
                  dependencies: [
                    { dependencies: [], name: "a", version: "1.0" },
                  ],
                  name: "b",
                  version: "1.0",
                },
              ],
              name: "a",
              version: "1.0",
            },
          ],
          name: "example",
          version: "dev",
        },
      ],
    });

    const target = opamDetector.toBuildTargetExn(output, {
      filePath: "example.opam",
    });

    expect(
      target.directDependencies().map(({ packageURL }) => packageURL.toString())
    ).toStrictEqual(["pkg:opam/a@1.0"]);
    expect(
      target
        .indirectDependencies()
        .map(({ packageURL }) => packageURL.toString())
    ).toStrictEqual(["pkg:opam/b@1.0"]);
  });

  it("throws when the opam tree is empty", () => {
    const output = opamDetector.outputSchema.parse({ tree: [] });

    expect(() =>
      opamDetector.toBuildTargetExn(output, { filePath: "example.opam" })
    ).toThrow("No opam dependencies were found.");
  });
});
