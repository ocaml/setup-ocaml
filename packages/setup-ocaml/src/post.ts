import * as process from "node:process";

import * as core from "@actions/core";

import * as dune from "./dune.js";
import * as environment from "./environment.js";

const runBestEffort = async () => {
  try {
    const host = environment.current();
    await dune.post(host);
  } catch (error) {
    core.error(error instanceof Error ? error.message : String(error));
  }

  process.exit(0);
};

void runBestEffort();
