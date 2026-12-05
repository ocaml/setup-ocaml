import * as process from "node:process";

import * as core from "@actions/core";

import * as environment from "./environment.js";
import * as inputs from "./inputs.js";
import * as installer from "./installer.js";

const run = async () => {
  try {
    const host = environment.current();
    const config = inputs.ofEnvExn(host.platform);
    await installer.run(config, { host });
    process.exit(0);
  } catch (error) {
    core.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
};

void run();
