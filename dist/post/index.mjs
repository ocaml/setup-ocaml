import * as process from "node:process";
import { d as current, n as post, v as error } from "../dune.mjs";

// src/post.ts
const runBestEffort = async () => {
	try {
		const host = current();
		await post(host);
	} catch (error$1) {
		error(error$1 instanceof Error ? error$1.message : String(error$1));
	}
	process.exit(0);
};
runBestEffort();

export {  };