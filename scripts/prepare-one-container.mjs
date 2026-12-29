import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(fileURLToPath(new URL("..", import.meta.url)));

const targets = {
	web: {
		dir: "apps/web",
		outDir: "apps/web/.one-container",
		prepare() {
			runPnpm(["--filter", "web", "build"]);
			runPnpm(["--filter", "web", "deploy", "--prod", "--legacy", this.outDir]);

			const standalone = join(root, this.outDir, "standalone");
			mkdirSync(standalone, { recursive: true });
			copy("apps/web/.next/standalone", standalone);
			copy("apps/web/.next/static", join(standalone, "apps/web/.next/static"));
			copy("apps/web/public", join(standalone, "apps/web/public"));
		},
	},
	api: {
		dir: "services/api",
		outDir: "services/api/.one-container",
		prepare() {
			runPnpm(["--filter", "api", "build"]);
			runPnpm(["--filter", "api", "deploy", "--prod", "--legacy", this.outDir]);
			copy("services/api/dist", join(root, this.outDir, "dist"));
			copy("services/api/drizzle/migrations", join(root, this.outDir, "drizzle/migrations"));
		},
	},
};

function run(command, args) {
	const result = spawnSync(command, args, {
		cwd: root,
		env: {
			...process.env,
			HUSKY: "0",
			NEXT_TELEMETRY_DISABLED: "1",
		},
		encoding: "utf8",
		shell: process.platform === "win32",
		stdio: "inherit",
	});

	if (result.status !== 0) {
		throw new Error(`${command} ${args.join(" ")} failed with exit code ${result.status}`);
	}
}

function runPnpm(args) {
	run(process.execPath, ["scripts/run-pnpm.cjs", ...args]);
}

function clean(relativePath) {
	const absolutePath = join(root, relativePath);
	if (!absolutePath.startsWith(root)) {
		throw new Error(`Refusing to remove outside workspace: ${absolutePath}`);
	}
	// Native Next binaries can remain briefly locked on Windows immediately
	// after a build. Retry the bounded, workspace-local cleanup instead of
	// leaving an opaque EPERM failure for container dry-runs.
	rmSync(absolutePath, {
		recursive: true,
		force: true,
		maxRetries: 4,
		retryDelay: 250,
	});
}

function copy(fromRelativePath, toAbsolutePath) {
	const fromAbsolutePath = join(root, fromRelativePath);
	if (!existsSync(fromAbsolutePath)) {
		throw new Error(`Missing build artifact: ${fromRelativePath}`);
	}
	mkdirSync(toAbsolutePath, { recursive: true });
	cpSync(fromAbsolutePath, toAbsolutePath, {
		dereference: true,
		force: true,
		recursive: true,
	});
}

for (const target of Object.values(targets)) {
	clean(target.outDir);
}

runPnpm(["--filter", "@ai-novel-diagnosis/ai-core", "build"]);
targets.web.prepare();
targets.api.prepare();

console.log("Prepared One container contexts in apps/web/.one-container and services/api/.one-container.");
