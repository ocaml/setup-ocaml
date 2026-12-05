import * as fs from "node:fs";
import * as os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import * as ocamlformat from "./ocamlformat.js";

describe("ocamlformat.findVersion", () => {
  let dir = "";

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "lint-fmt-test-"));
  });

  afterEach(() => {
    fs.rmSync(dir, { force: true, recursive: true });
  });

  it("reads the version while ignoring comments, blank lines, and CRLF endings", async () => {
    fs.writeFileSync(
      path.join(dir, ".ocamlformat"),
      "# version = 0.25.0\r\n\r\nprofile = default\r\nversion = 0.27.0\r\n"
    );

    await expect(ocamlformat.findVersion(dir)).resolves.toBe("0.27.0");
  });

  it("returns null when .ocamlformat is missing or has no version", async () => {
    await expect(ocamlformat.findVersion(dir)).resolves.toBeNull();

    fs.writeFileSync(
      path.join(dir, ".ocamlformat"),
      "profile = default\nversion =\n"
    );

    await expect(ocamlformat.findVersion(dir)).resolves.toBeNull();
  });
});
