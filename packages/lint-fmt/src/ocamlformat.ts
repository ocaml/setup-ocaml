import * as fs from "node:fs/promises";
import path from "node:path";
import * as process from "node:process";

import * as core from "@actions/core";

const entryOfLine = (line: string) => {
  const trimmed = line.trim();

  if (trimmed === "" || trimmed.startsWith("#")) {
    return null;
  }

  const sep = trimmed.indexOf("=");

  if (sep === -1) {
    return null;
  }

  return [trimmed.slice(0, sep).trim(), trimmed.slice(sep + 1).trim()] as const;
};

const configOfString = (content: string) =>
  new Map(
    content
      .split(/\r?\n|\r/u)
      .values()
      .map(entryOfLine)
      .filter((entry) => entry !== null)
  );

const readConfigFile = async (dir: string) => {
  try {
    return await fs.readFile(path.join(dir, ".ocamlformat"), "utf-8");
  } catch {
    return null;
  }
};

/**
 * Reads the version key from `.ocamlformat` in the given directory.
 *
 * @param dir - Directory containing `.ocamlformat`. Defaults to the current working directory.
 * @returns The version value, or null when the file is missing, the key is missing, or the value is empty.
 */
export const findVersion = async (dir: string = process.cwd()) => {
  const content = await readConfigFile(dir);

  if (content === null) {
    core.warning(".ocamlformat file not found");

    return null;
  }

  const version = configOfString(content).get("version");

  if (version === undefined || version === "") {
    core.warning(
      "No ocamlformat version found in .ocamlformat file. It's recommended to specify the version in your .ocamlformat file for better consistency."
    );

    return null;
  }

  return version;
};
