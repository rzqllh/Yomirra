import { spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const project = "demo-yomirra-release";
const appOrigin = "http://localhost:3137";
const authOrigin = "http://127.0.0.1:9099";
const fixture = fileURLToPath(import.meta.url);
const repo = path.resolve(path.dirname(fixture), "..");

export default function recoveryLoader(source) {
  if (this.resourcePath.endsWith("firebase.ts")) {
    const authInit = "authInstance = getAuth(appInstance);";
    const firestoreInit = "isInitialized = true;\n    return { app: appInstance, auth: authInstance, db: dbInstance };";
    source = source.replaceAll("\r\n", "\n");
    if (!source.includes(authInit) || !source.includes(firestoreInit)) {
      throw new Error("Review browser Firebase emulator wiring after initializer changes.");
    }
    return source.replace(authInit, `${authInit}
      if (location.origin !== ${JSON.stringify(appOrigin)} || appInstance.options.projectId !== ${JSON.stringify(project)}) {
        throw new Error("Auth recovery fixture only runs on its loopback app and demo project.");
      }
      const { connectAuthEmulator, signInWithEmailAndPassword } = await import("firebase/auth");
      if (!authInstance.emulatorConfig) connectAuthEmulator(authInstance, ${JSON.stringify(authOrigin)});
      Object.assign(window, {
        // Simulate auth loss at the SDK boundary without invoking the application logout handler.
        __recoverySessionLost: () => authInstance!.signOut(),
        __recoveryRead: async (mangaId: string, pageIndex: number) => {
          const { useHistoryStore } = await import("@/shared/store/history-store");
          useHistoryStore.getState().upsertHistory({
            sourceId: "mangadex", mangaId, mangaTitle: mangaId, chapterId: "chapter",
            pageIndex, totalPages: 12, readAt: Date.now(),
          });
        },
        __recoverySignIn: (email: string, password: string) =>
        signInWithEmailAndPassword(authInstance!, email, password).then(() => undefined) });`
    ).replace(firestoreInit, `
      const { connectFirestoreEmulator } = await import("firebase/firestore");
      if (!isInitialized) connectFirestoreEmulator(dbInstance!, "127.0.0.1", 8080);
      ${firestoreInit}`);
  }
  return source.replace('import { Inter, JetBrains_Mono, Plus_Jakarta_Sans } from "next/font/google";', 'const Inter = () => ({ variable: "" }), JetBrains_Mono = Inter, Plus_Jakarta_Sans = Inter;');
}

export const config = {
  serverExternalPackages: ["firebase-admin", "ioredis", "@huggingface/transformers", "onnxruntime-node"],
  devIndicators: false,
  webpack(config, { isServer }) {
    config.module.rules.push({
      test: isServer ? /\(web\)[\\/]layout\.tsx$/ : /(?:\(web\)[\\/]layout\.tsx|shared[\\/]lib[\\/]firebase\.ts)$/,
      enforce: "pre",
      use: fixture,
    });
    return config;
  },
};

if (process.argv[1] && path.resolve(process.argv[1]) === fixture) {
  if (process.env.YOMIRRA_AUTH_RECOVERY_E2E !== "1") throw new Error("Run via the dedicated Playwright config.");
  const output = path.join(repo, "out");
  fs.mkdirSync(output, { recursive: true });
  const app = fs.mkdtempSync(path.join(output, ".yomirra-auth-recovery-"));
  for (const name of ["src", "public"]) {
    fs.cpSync(path.join(repo, name), path.join(app, name), { recursive: true });
  }
  for (const name of ["package.json", "tsconfig.json", "postcss.config.mjs"]) {
    fs.copyFileSync(path.join(repo, name), path.join(app, name));
  }
  fs.writeFileSync(path.join(app, "next.config.mjs"), 'export { config as default } from "../../e2e/auth-recovery-app.mjs";\n');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(path|pathext|systemroot|systemdrive|windir|comspec|appdata|localappdata|temp|tmp|home|userprofile|programfiles(?:\(x86\))?|programdata|number_of_processors)$/i.test(key)
  ));
  const next = createRequire(import.meta.url).resolve("next/dist/bin/next");
  const child = spawn(process.execPath, [next, "dev", "--webpack", "-H", "127.0.0.1", "-p", "3137"], {
    cwd: app,
    stdio: "inherit",
    env: {
      ...env,
      NEXT_TELEMETRY_DISABLED: "1",
      NEXT_PUBLIC_APP_URL: appOrigin,
      NEXT_PUBLIC_FIREBASE_API_KEY: "demo-api-key",
      NEXT_PUBLIC_FIREBASE_PROJECT_ID: project,
      FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
      FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
      GCLOUD_PROJECT: project,
      REDIS_URL: "redis://127.0.0.1:6397",
    },
  });
  child.on("exit", (code) => { process.exitCode = code ?? 1; });
}
