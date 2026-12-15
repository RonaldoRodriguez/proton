// main.ts
import * as path from 'node:path';
import { readFile, writeFile, stat, realpath } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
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
    interface LoadedModule {
        nodes: any[];
        entryNode: any;
        namespaceName: string;
        hasExplicitNamespace: boolean;
    }

    const rootPath = path.resolve(filePath);
    const rootDirectory = path.dirname(rootPath);
    const loadedModules = new Map<string, LoadedModule>();
    const activeModules: string[] = [];
    const autoNamespaces = new Map<string, string>();

    function moduleNamespaceName(absPath: string): string {
        const relativePath = path.relative(rootDirectory, absPath).split(path.sep).join('/');
        const stem = path.basename(absPath, path.extname(absPath));
        let safeStem = stem.replace(/[^A-Za-z0-9_]/g, '_').replace(/_+/g, '_');
        if (!/^[A-Za-z_]/.test(safeStem)) safeStem = `_${safeStem}`;

        let hash = 2166136261;
        for (let i = 0; i < relativePath.length; i++) {
            hash ^= relativePath.charCodeAt(i);
            hash = Math.imul(hash, 16777619);
        }
        const namespaceName = `${safeStem}_${(hash >>> 0).toString(16).padStart(8, '0')}`;
        const collision = autoNamespaces.get(namespaceName);
        if (collision && collision !== absPath) {
            throw new Error(`Colisión al generar el namespace del módulo '${absPath}' y '${collision}'.`);
        }
        autoNamespaces.set(namespaceName, absPath);
        return namespaceName;
    }

    function makeUsing(name: string, parts: string[], isWildcard: boolean, source: any): any {
        return {
            kind: 'UsingDecl', name, parts, isWildcard,
            line: source.line, column: source.column,
            _sourceFile: source._sourceFile,
        };
    }

    async function loadModule(absPath: string): Promise<LoadedModule> {
        const canonicalPath = await realpath(path.resolve(absPath));
        const key = process.platform === 'win32' ? canonicalPath.toLowerCase() : canonicalPath;
        const activeIndex = activeModules.findIndex(active =>
            (process.platform === 'win32' ? active.toLowerCase() : active) === key);
        if (activeIndex !== -1) {
            const cycle = [...activeModules.slice(activeIndex), canonicalPath]
                .map(modulePath => path.relative(rootDirectory, modulePath) || path.basename(modulePath));
            throw new Error(`Inclusión circular detectada: ${cycle.join(' -> ')}`);
        }
        const loaded = loadedModules.get(key);
        if (loaded) return { ...loaded, nodes: [] };

        activeModules.push(canonicalPath);
        try {
            const src = await readFile(canonicalPath, 'utf-8');
            const parser = new Parser(Lexer(src), canonicalPath);
            const parsed = parser.parseProgram();
            if (parser.errors.length > 0) {
                const syntaxErrors = parser.errors.map(error => error.message).join('\n');
                throw new Error(`--- Errores de Sintaxis en ${canonicalPath} ---\n${syntaxErrors}`);
            }

            const fileScopedNamespaces: any[] = [];
            const findFileScopedNamespaces = (nodes: any[]) => {
                for (const node of nodes) {
                    if (node.kind !== 'NamespaceDecl') continue;
                    if (node.fileScoped) fileScopedNamespaces.push(node);
                    findFileScopedNamespaces(node.body);
                }
            };
            findFileScopedNamespaces(parsed.body);
            if (fileScopedNamespaces.length > 1 ||
                (fileScopedNamespaces.length === 1 && parsed.body[0] !== fileScopedNamespaces[0])) {
                throw new Error(`El namespace file-scoped debe ser único y la primera declaración de '${canonicalPath}'.`);
            }

            const explicitNamespace = fileScopedNamespaces[0] || null;
            const namespaceName = explicitNamespace?.name || moduleNamespaceName(canonicalPath);
            const moduleBody = explicitNamespace ? explicitNamespace.body : parsed.body;
            const dependencies: any[] = [];
            const injectedUsings: any[] = [];

            const expandIncludes = async (nodes: any[]): Promise<any[]> => {
                const expanded: any[] = [];
                for (const node of nodes) {
                    if (node.kind === 'IncludeDecl' || node.kind === 'ImportDecl') {
                        let includePath = node.path;
                        if (!includePath.endsWith('.cyn')) includePath += '.cyn';
                        const includeAbsPath = path.resolve(path.dirname(canonicalPath), includePath);
                        if (!await fileExists(includeAbsPath)) {
                            throw new Error(`El archivo '${node.path}' incluido desde '${canonicalPath}' no existe (buscado en '${includeAbsPath}').`);
                        }
                        const child = await loadModule(includeAbsPath);
                        dependencies.push(...child.nodes);

                        if (node.kind === 'IncludeDecl' && !child.hasExplicitNamespace) {
                            injectedUsings.push(makeUsing(child.namespaceName, [child.namespaceName], true, node));
                        } else if (node.kind === 'ImportDecl') {
                            for (const imported of node.imports) {
                                const target = [child.namespaceName, ...imported.parts].join('::');
                                injectedUsings.push(makeUsing(target, target.split('::'), false, node));
                            }
                        }
                    } else {
                        if (node.kind === 'NamespaceDecl') node.body = await expandIncludes(node.body);
                        expanded.push(node);
                    }
                }
                return expanded;
            };

            const expandedBody = await expandIncludes(moduleBody);
            let moduleNodes: any[];
            let moduleNode: any;
            if (explicitNamespace) {
                explicitNamespace.body = expandedBody;
                explicitNamespace.body.unshift(...injectedUsings);
                moduleNode = explicitNamespace;
                moduleNodes = [moduleNode];
            } else {
                const fileDeclarations = expandedBody.filter((node: any) => node.kind !== 'NamespaceDecl');
                const scopedNamespaces = expandedBody.filter((node: any) => node.kind === 'NamespaceDecl');
                moduleNode = {
                    kind: 'NamespaceDecl',
                    name: namespaceName,
                    body: [...injectedUsings, ...fileDeclarations],
                    _sourceFile: canonicalPath,
                    _generatedModule: true,
                };
                moduleNodes = [moduleNode, ...scopedNamespaces];
            }

            const result: LoadedModule = {
                nodes: [...dependencies, ...moduleNodes],
                entryNode: moduleNode,
                namespaceName,
                hasExplicitNamespace: !!explicitNamespace,
            };
            loadedModules.set(key, result);
            return result;
        } finally {
            activeModules.pop();
        }
    }

    let preludeNodes: any[] = [];
    const standardLibraryPath = path.resolve(
        path.dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'std.cyn',
    );
    if (await fileExists(standardLibraryPath)) {
        const prelude = await loadModule(standardLibraryPath);
        preludeNodes = prelude.nodes;
    }

    const mainModule = await loadModule(rootPath);
    const rootCanonicalPath = await realpath(rootPath);
    const rootKey = process.platform === 'win32' ? rootCanonicalPath.toLowerCase() : rootCanonicalPath;
    const rootRecord = loadedModules.get(rootKey);
    const rootModuleNode = rootRecord?.entryNode;
    if (!rootModuleNode) throw new Error(`No se pudo recuperar el módulo principal '${rootPath}'.`);
    rootModuleNode._entryModule = true;

    if (preludeNodes.length > 0) {
        const preludeModule = [...loadedModules.values()].find(module => module.nodes === preludeNodes);
        if (preludeModule) {
            rootModuleNode.body.unshift(makeUsing(preludeModule.namespaceName, [preludeModule.namespaceName], true, rootModuleNode));
        }
    }
    const ast = { kind: 'Program', body: [...preludeNodes, ...mainModule.nodes] };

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