// main.ts
import * as path from 'node:path';
import { readFile, writeFile, stat } from 'node:fs/promises';
import { Lexer } from './lexer';
import { Parser } from './parser';
import { SemanticAnalyzer } from './semantic';
import { WasmCodeGen } from './wasm-codegen';

const isDeno = typeof (globalThis as any).Deno !== 'undefined';
const rawArgs = isDeno ? (globalThis as any).Deno.args : process.argv.slice(2);

const mode = rawArgs.includes('--ast') ? 'ast' : 'wasm';

let outputFile = 'out.wasm';
const oIndex = rawArgs.indexOf('-o') !== -1 ? rawArgs.indexOf('-o') : rawArgs.indexOf('--output');
if (oIndex !== -1 && oIndex + 1 < rawArgs.length) {
    outputFile = rawArgs[oIndex + 1];
}

// ── NUEVO: --arena-limit=N ─────────────────────────────────────
let arenaLimit: number | undefined = undefined;
for (const arg of rawArgs) {
    if (arg.startsWith('--arena-limit=')) {
        const raw = arg.slice('--arena-limit='.length);
        const n = parseInt(raw, 10);
        if (!Number.isFinite(n)) {
            console.error(`Error: --arena-limit='${raw}' no es un número válido.`);
            process.exit(1);
        }
        arenaLimit = n;
    }
}

if (arenaLimit !== undefined) {
    if (arenaLimit <= WasmCodeGen.LOCAL_ARENA_START) {
        console.error(`Error: --arena-limit debe ser > LOCAL_ARENA_START (${WasmCodeGen.LOCAL_ARENA_START}).`);
        process.exit(1);
    }
    if (arenaLimit > WasmCodeGen.ENUM_BASE) {
        console.warn(
            `[warning] --arena-limit=${arenaLimit} > ENUM_BASE (${WasmCodeGen.ENUM_BASE}): ` +
            `el arena pisará la tabla de enums, las vtables y el heap. ` +
            `Los enums, métodos 'virtual' y 'new' devolverán basura o crashearán. ` +
            `Úsalo solo en programas sin enums, sin polimorfismo y sin heap.`,
        );
    }
}

const positionalArgs: string[] = [];
for (let i = 0; i < rawArgs.length; i++) {
    if (rawArgs[i] === '-o' || rawArgs[i] === '--output') {
        i++;
        continue;
    }
    if (rawArgs[i].startsWith('-')) {
        continue;
    }
    positionalArgs.push(rawArgs[i]);
}

if (positionalArgs.length < 1) {
    console.error('Uso: [bun|node|deno] main.ts <archivo> [-o | --output <salida>] [--ast] [--arena-limit=N]');
    console.error('');
    console.error('  Por defecto: compila el .cyn a .wasm.');
    console.error('  --ast             : imprime el AST en JSON en lugar de compilar.');
    console.error('  --arena-limit=N   : tamaño máximo del arena local (default = HEAP_START).');
    console.error('');
    console.error('  Para ejecutar el .wasm, usa un runtime WASI externo:');
    console.error('    wasmtime run <salida.wasm> [args...]');
    console.error('    wasmtime run --dir=<dir>::readonly <salida.wasm>');
    process.exit(1);
}

const filePath = positionalArgs[0];

async function fileExists(targetPath: string): Promise<boolean> {
    try {
        await stat(targetPath);
        return true;
    } catch {
        return false;
    }
}

try {
    const seen = new Set<string>();

    async function parseWithIncludes(absPath: string): Promise<any[]> {
        const abs = path.resolve(absPath);
        if (seen.has(abs)) return [];
        seen.add(abs);

        const src = await readFile(abs, 'utf-8');
        const tokens = Lexer(src);
        const parser = new Parser(tokens, abs);
        const ast = parser.parseProgram();

        if (parser.errors.length > 0) {
            console.error(`--- Errores de Sintaxis en ${absPath} ---`);
            for (const e of parser.errors) console.error(e.message);
            process.exit(1);
        }

        const result: any[] = [];
        for (const node of ast.body) {
            if (node.kind === 'IncludeDecl' || node.kind === 'ImportDecl') {
                let inc = node.path;
                if (!inc.endsWith('.cyn')) inc += '.cyn';
                const incAbs = path.resolve(path.dirname(abs), inc);

                if (!await fileExists(incAbs)) {
                    console.error(`Error: '${node.path}' desde ${absPath} no existe (buscado en ${incAbs})`);
                    process.exit(1);
                }
                const includedBody = await parseWithIncludes(incAbs);
                result.push(...includedBody);

                if (node.kind === 'ImportDecl') {
                    for (const imp of node.imports) {
                        result.push({
                            kind: 'UsingDecl',
                            name: imp.parts.join('::'),
                            parts: imp.parts,
                            isWildcard: imp.parts.length === 1,
                        });
                    }
                }
            } else {
                result.push(node);
            }
        }
        return result;
    }

    let preludeBody: any[] = [];
    if (await fileExists('stdlib.cyn')) {
        preludeBody = await parseWithIncludes(path.resolve('stdlib.cyn'));
    }

    const mainBody = await parseWithIncludes(filePath);
    const ast = { kind: 'Program', body: [...preludeBody, ...mainBody] };

    const semantic = new SemanticAnalyzer(ast);
    semantic.analyze();

    if (mode === 'ast') {
        console.log(JSON.stringify(ast, null, 2));
        process.exit(0);
    }

    // NUEVO: pasar arenaLimit al codegen
    const cg = new WasmCodeGen({ arenaLimit });
    const specializations = semantic.getSpecializedNodes();
    const wasmBytes = cg.compile(ast, specializations);
// if (arenaLimit !== undefined) {
    await writeFile(outputFile, wasmBytes);
    console.log(`✓ Compilado: ${outputFile} (${wasmBytes.length} bytes)`);
    if (arenaLimit !== undefined) {
        console.log(`  Arena limit:     ${arenaLimit} bytes (0x${arenaLimit.toString(16)})`);
    }
    console.log(`  Ejecutar:        wasmtime run ${outputFile}`);
    console.log(`  Con aislamiento: wasmtime run --dir=<dir>::readonly ${outputFile}`);

} catch (error) {
    console.error((error as Error).message);
    process.exit(1);
}