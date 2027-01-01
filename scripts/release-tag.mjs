#!/usr/bin/env node
/**
 * Which npm label does a release get? Says it on stdout, or stops the release before anything is published.
 *
 *   node scripts/release-tag.mjs <git tag> <package.json>...
 *
 * The whole tag must be "v" and the version of every package that is published. Only a version without a suffix gets `latest`,
 * which is what everybody installs. A preview of Principal v4 gets `principal-v4`, and no other suffix is known.
 */
import { readFileSync } from "node:fs";

function stop(why) {
  console.error(`Nothing is published: ${why}`);
  process.exit(1);
}

const [tag, ...files] = process.argv.slice(2);
if (!tag || !files.length) stop("say the tag and every package.json that is published.");
for (const file of files) {
  const { name, version } = JSON.parse(readFileSync(file, "utf8"));
  if (tag !== `v${version}`) stop(`the tag is ${tag}, but ${name} in ${file} is ${version}.`);
}
if (/^v\d+\.\d+\.\d+$/.test(tag)) console.log("latest");
else if (/^v\d+\.\d+\.\d+-v4\.\d+$/.test(tag)) console.log("principal-v4");
else stop(`no npm label is known for ${tag}.`);
