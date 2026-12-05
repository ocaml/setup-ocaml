import * as process from "node:process";

import * as core from "@actions/core";

import * as analysis from "./analysis.js";

const run = async () => {
  try {
    await analysis.run();
    process.exit(0);
  } catch (error) {
    core.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
};

void run();
