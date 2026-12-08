## ProtonCompiler
# Demo rápido:
```shell
  deno run --sloppy-imports --allow-write --allow-read=. src/main.ts demo.cyn -o demo.wasm
```
# Deno + Wasmtime:
```shell
  deno run --sloppy-imports --allow-write --allow-read=. src/main.ts generic.cyn -o generic.wasm
  wasmtime run generic.wasm
```
# Mi recomendación:
```shell
  bun run src/main.ts demo.cyn
```

Para el caso de Deno, `--allow-read=.`, puede ser reemplazado por `deno run --sloppy-imports --allow-write --allow-read src/main.ts generic.cyn -o generic.wasm`
