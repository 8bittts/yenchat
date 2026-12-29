import assert from "node:assert/strict";
import { provideShare } from "./lib/app-share";

assert.equal(process.argv.length, 2, "Expected no arguments");
console.log("App resources verified", await provideShare());
