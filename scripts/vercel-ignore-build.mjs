import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

// Vercel skips a build on exit 0. Compare the entire push, including both
// sides of renames, against the last successful deployment of this branch.
export function docsOnly(previous, cwd = process.cwd()) {
  if (!/^[a-f0-9]{40}$/i.test(previous ?? "")) return false;
  const git = (...args) => execFileSync("git", args, {
    cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    git("merge-base", "--is-ancestor", previous, "HEAD");
    const paths = git("diff", "--name-only", "--no-renames", "-z", previous, "HEAD", "--")
      .split("\0").filter(Boolean);
    return paths.length > 0 && paths.every(path => path.startsWith("docs/") || /^[^/]+\.md$/i.test(path));
  } catch {
    // A shallow clone, missing base or failed Git command must still build.
    return false;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const skip = docsOnly(process.env.VERCEL_GIT_PREVIOUS_SHA);
  console.log(skip ? "Skipping documentation-only deployment" : "Proceeding with deployment");
  process.exitCode = skip ? 0 : 1;
}
