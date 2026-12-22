import assert from "node:assert/strict";
import childProcess, { spawnSync } from "node:child_process";
import fs, {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { registerHooks, syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

export let chromium;

// Preload only in the child: run the real CLI and filesystem operations without Docker.
if (process.env.HOSTING_SWITCH_FAILURES) {
  const failures = JSON.parse(process.env.HOSTING_SWITCH_FAILURES);
  function record(event, failure = event) {
    console.log("EVENT " + event);
    if (failures.includes(failure)) throw new Error("injected " + failure);
  }
  let config;
  let viteChecks = 0;
  const mode = (name = "active.conf") =>
    readFileSync(join(config, name), "utf8").match(
      /X-Proof-Host (vite|next)/,
    )[1];
  process.getuid = () => 1000;
  const remove = fs.rmSync;
  fs.rmSync = (...args) => {
    record("rm work");
    return remove(...args);
  };
  chromium = {
    launch: async () => ({
      close: async () => record("close browser"),
      newPage: async () => ({
        route: async () => {},
        goto: async () => record("browser verify"),
        getByRole: () => ({ isVisible: async () => true }),
      }),
    }),
  };
  registerHooks({
    resolve(specifier, context, next) {
      return specifier === "playwright"
        ? { url: import.meta.url, shortCircuit: true }
        : next(specifier, context);
    },
  });
  childProcess.execFileSync = (command, args) => {
    if (command === "openssl") {
      for (const flag of ["-out", "-keyout"])
        writeFileSync(args[args.indexOf(flag) + 1], "fixture\n");
      return;
    }
    assert.equal(command, "docker");
    const [action, ...options] = args;
    switch (action) {
      case "inspect":
        return "healthy";
      case "run": {
        const mount = options.find((opt) => opt.endsWith(":/proof:ro"));
        if (!mount) return "app";
        config = mount.slice(0, -":/proof:ro".length);
        return "proxy";
      }
      case "exec":
        if (options[0] === "app") {
          const target = options.at(-1);
          const event = "verify " + target;
          record(
            event,
            target === "vite" && ++viteChecks === 2
              ? "verify restored vite"
              : event,
          );
          return target === "next" ? "DOCUMENT Zml4dHVyZQ==" : "";
        } else {
          assert.deepEqual(options.slice(0, 4), ["proxy", "nginx", "-t", "-c"]);
          const conf = readFileSync(
            join(config, options[4].slice("/proof/".length)),
            "utf8",
          );
          const include = conf.match(/include \/proof\/([^;]+);/)[1];
          const event = "test " + mode(include);
          record(event + " with active " + mode(), event);
        }
        return "";
      case "kill":
        record("reload " + mode());
        return "";
      case "logs":
      case "rm":
        record(action + " " + options.at(-1));
        return "";
      default:
        assert.fail("Unexpected Docker command: " + args.join(" "));
    }
  };
  syncBuiltinESMExports();
} else {
  test("restores and verifies Vite after Next verification fails", () => {
    const { status, stdout, stderr, events } = rehearse("verify next");
    assert.equal(status, 1, stderr);
    assert.match(stderr, /injected verify next/);
    assert.doesNotMatch(stdout, /PASS isolated Vite -> Next -> Vite/);
    assert.deepEqual(
      events.filter((event) => /^(verify|reload)/.test(event)),
      [
        "verify vite",
        "reload next",
        "verify next",
        "reload vite",
        "verify vite",
      ],
    );
  });

  test("rejects invalid Next syntax without replacing the active Vite config", () => {
    const { status, stderr, events } = rehearse("test next");
    assert.equal(status, 1, stderr);
    assert.match(stderr, /injected test next/);
    assert.deepEqual(
      events.filter((event) => /^(test|verify|reload)/.test(event)),
      [
        "verify vite",
        "test next with active vite",
        "test vite with active vite",
        "reload vite",
        "verify vite",
      ],
    );
  });

  test("keeps the original error when rollback fails and still verifies Vite", () => {
    const { status, stdout, stderr, events } = rehearse(
      "verify next",
      "reload vite",
      "verify restored vite",
    );
    assert.equal(status, 1, stderr);
    assert.match(stderr, /\[cause\]: Error: injected verify next/);
    assert.match(stderr, /injected reload vite/);
    assert.match(stderr, /injected verify restored vite/);
    assert.doesNotMatch(stdout, /PASS isolated Vite -> Next -> Vite/);
    assert.deepEqual(
      events.filter((event) => /^(verify|reload)/.test(event)),
      [
        "verify vite",
        "reload next",
        "verify next",
        "reload vite",
        "verify vite",
      ],
    );
  });

  test("keeps the original error and attempts every diagnostic and cleanup", () => {
    const { status, stderr, events } = rehearse(
      "verify next",
      "logs proxy",
      "rm proxy",
      "rm work",
    );
    assert.equal(status, 1, stderr);
    assert.deepEqual(
      events.filter((event) => /^(logs|rm)/.test(event)),
      ["logs proxy", "logs app", "rm proxy", "rm app", "rm work"],
    );
    assert.match(stderr, /\[cause\]: Error: injected verify next/);
    assert.match(stderr, /injected logs proxy/);
    assert.match(stderr, /injected rm proxy/);
    assert.match(stderr, /injected rm work/);
  });

  test("validates, reloads and verifies both switches before reporting success", () => {
    const { status, stdout, stderr, events } = rehearse();
    assert.equal(status, 0, stderr);
    assert.deepEqual(events, [
      "verify vite",
      "test next with active vite",
      "reload next",
      "verify next",
      "browser verify",
      "close browser",
      "test vite with active next",
      "reload vite",
      "verify vite",
      "rm proxy",
      "rm app",
      "rm work",
    ]);
    assert.match(stdout, /PASS isolated Vite -> Next -> Vite/);
  });

  test("does not report success when cleanup alone fails", () => {
    const { status, stdout, stderr, events } = rehearse("rm proxy");
    assert.equal(status, 1, stderr);
    assert.match(stderr, /injected rm proxy/);
    assert.doesNotMatch(stdout, /PASS isolated Vite -> Next -> Vite/);
    assert.deepEqual(events.slice(-3), ["rm proxy", "rm app", "rm work"]);
  });

  test("keeps the browser verification error when browser cleanup also fails", () => {
    const { status, stderr, events } = rehearse(
      "browser verify",
      "close browser",
    );
    assert.equal(status, 1, stderr);
    assert.match(stderr, /\[cause\]: Error: injected browser verify/);
    assert.match(stderr, /injected close browser/);
    assert.deepEqual(events.slice(4, 9), [
      "browser verify",
      "close browser",
      "test vite with active next",
      "reload vite",
      "verify vite",
    ]);
  });
}

function rehearse(...failures) {
  const work = mkdtempSync(join(tmpdir(), "hosting-switch-test-"));
  try {
    const vite = join(work, "vite");
    mkdirSync(join(vite, "assets"), { recursive: true });
    writeFileSync(join(vite, "assets/main.js"), "// fixture\n");
    writeFileSync(
      join(vite, "index.html"),
      '<script src="/assets/main.js"></script>',
    );
    const result = spawnSync(
      process.execPath,
      ["--import", import.meta.url, "tests/hosting/rehearse.mjs"],
      {
        cwd: new URL("..", import.meta.url),
        env: {
          ...process.env,
          TMPDIR: work,
          VITE_DIST: vite,
          PROOF_IMAGE: "sha256:" + "a".repeat(64),
          HOSTING_SWITCH_FAILURES: JSON.stringify(failures),
        },
        encoding: "utf8",
        timeout: 10000,
      },
    );
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    return {
      ...result,
      events: [...result.stdout.matchAll(/^EVENT (.*)$/gm)].map(
        ([, event]) => event,
      ),
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
