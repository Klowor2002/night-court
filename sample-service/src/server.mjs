import { pathToFileURL } from "node:url";

function greeting(name) {
  return `Hello, ${name}!`;
}

function add(a, b) {
  return a + b;
}

const runningAsMainScript = process.argv[1] !== undefined
  && import.meta.url === pathToFileURL(process.argv[1]).href;

if (runningAsMainScript) {
  process.stdout.write(`${greeting("Night Court")}\n`);
}

export { add, greeting };
