import childProcess, { ChildProcess, type SpawnOptions } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { PassThrough } from "node:stream";
import { after, before } from "node:test";

// Test files have separate Node processes. Intercept only async Git calls from run(),
// leaving synchronous fixture creation and all unhandled commands on the real Git.
export function interceptGit(handle: (args: readonly string[], env: NodeJS.ProcessEnv) =>
  { code: number; stdout?: string } | "hang" | undefined) {
  const spawn = childProcess.spawn;
  before(() => {
    childProcess.spawn = ((command: string, args: string[], options: SpawnOptions) => {
      if (command === "git") {
        const reply = handle(args, options.env ?? process.env);
        if (reply === "hang") return spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], options);
        if (reply) {
          const child = new ChildProcess();
          const stdout = new PassThrough();
          child.stdout = stdout;
          queueMicrotask(() => {
            stdout.end(reply.stdout);
            child.emit("close", reply.code, null);
          });
          return child;
        }
      }
      return spawn(command, args, options);
    }) as typeof spawn;
    syncBuiltinESMExports();
  });
  after(() => {
    childProcess.spawn = spawn;
    syncBuiltinESMExports();
  });
}
