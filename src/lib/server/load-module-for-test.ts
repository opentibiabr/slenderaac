import { readFileSync } from 'node:fs';
import { runInThisContext } from 'node:vm';

import { ModuleKind, ScriptTarget, transpileModule } from 'typescript';

// Run one server module with chosen imports. Modules that use `$env` or start
// background work cannot be imported directly by the test runner.
export function loadModuleForTest<T>(
	path: string,
	imports: Record<string, unknown>,
): T {
	const { outputText } = transpileModule(
		readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8'),
		{
			compilerOptions: {
				esModuleInterop: true,
				module: ModuleKind.CommonJS,
				target: ScriptTarget.ES2022,
			},
		},
	);
	const run = runInThisContext(
		`(function (exports, require) {${outputText}\n})`,
		{ filename: path },
	) as (exports: T, require: (name: string) => unknown) => void;
	const module = {} as T;
	run(module, (name) => {
		if (!(name in imports)) throw new Error(`${path} imports ${name}`);
		return imports[name];
	});
	return module;
}
