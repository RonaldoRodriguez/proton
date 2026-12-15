# Proton

Proton es un compilador en desarrollo para un lenguaje de sintaxis estilo C#, que genera WebAssembly. El compilador está en `src/` y las bibliotecas de apoyo escritas en el lenguaje están en `lib/`.

## Compilar y ejecutar

Requiere Bun, Node.js o Deno para ejecutar el compilador, y un runtime WASI como Wasmtime para ejecutar el módulo generado.

```powershell
bun run src/main.ts examples\top_level.cyn -o programa.wasm
wasmtime run programa.wasm
```

Con Deno:

```powershell
deno run --sloppy-imports --allow-read=. --allow-write src/main.ts examples\top_level.cyn -o programa.wasm
wasmtime run programa.wasm
```

Para programas que acceden al sistema de archivos, concede al runtime WASI acceso al directorio necesario, por ejemplo `wasmtime run --dir=. programa.wasm`.

## Ejemplos

Los archivos ejecutables y sus módulos auxiliares están en `examples/`:

| Ejemplo | Qué muestra |
| --- | --- |
| `top_level.cyn` y `top_level_library.cyn` | `include`, funciones top-level y valores de tipo función |
| `visibility_demo.cyn`, `visibility_core.cyn` y `visibility_helpers.cyn` | `private` por defecto, `internal`, `public`, namespace compartido y `final class` |
| `lifetime_demo.cyn` | Destructores y limpieza de objetos locales al iterar y salir de bucles |
| `ownership_demo.cyn` | Propiedad local `owned`, transferencia, `delete` y liberación automática |
| `wasm_export_demo.cyn` | Exportar una función con el atributo `[WasmExport("sum")]` |
| `math_demo.cyn` | Intrínsecos matemáticos `Math.sqrt` y `Math.max` |

Compila cualquiera de ellos con el comando anterior, cambiando la ruta de entrada. El ejemplo de exportación imprime `42` al ejecutarse; además, el módulo expone la función WASM `sum`.

Ejemplo mínimo:

```csharp
void main() {
    System.println("Hola, mundo");
}
```

## Guía rápida del lenguaje

Proton usa tipos estáticos y una sintaxis familiar a C#. Los tipos primitivos disponibles incluyen `bool`, `char`, `int`, `int64`, `uint8`, `uint16`, `uint32`, `uint64`, `float`, `double`, `string` y `ptr`; `void` se usa para funciones sin valor de retorno. Las variables locales se declaran con el tipo antes del nombre y terminan en `;`:

```csharp
int count = 3;
string label = "items";
bool enabled = true;
```

Las expresiones admiten aritmética, comparaciones, operadores lógicos y asignaciones compuestas como `+=`. El flujo de control incluye `if`/`else`, `while`, `for`, `switch`, `break` y `continue`. Cada `case` de un `switch` termina implícitamente al acabar sus sentencias: no hay fall-through. No hay sintaxis `do-while`.

Las funciones pueden declararse directamente en el archivo; no necesitan una clase contenedora. Se admiten parámetros tipados, retorno, recursión y valores de tipo función con la sintaxis `fn(int, int) -> int`:

```csharp
int add(int a, int b) { return a + b; }

void main() {
    fn(int, int) -> int operation = add;
    System.println(operation(20, 22));
}
```

También hay clases con campos, métodos, constructores, herencia (`class Child : Parent`), métodos `virtual`/`override`, clases `abstract` y `final`, interfaces, structs, enums y tipos genéricos (`Box<T>`). Los structs son tipos de valor y sus declaraciones contienen campos; las clases se crean en el heap con `new`. Los arrays son dinámicos (`new int[10]`) y exponen `.length`. `ptr`, `Unsafe.pointer.*` y `Unsafe.memory.*` permiten trabajar explícitamente con memoria lineal; úsalos solo cuando sea necesario.

Para propiedad única del heap, una variable local puede declararse `owned Tipo nombre = new Tipo(...)`. Su valor se puede transferir a otra variable `owned` del mismo tipo (`owned Tipo b = a`), lo que invalida `a`; también puede liberarse explícitamente con `delete nombre` y luego reutilizarse mediante una nueva asignación `new`. Si sigue siendo propietaria al salir de su ámbito léxico (bloque, iteración o función), el compilador ejecuta el destructor y `free`. El análisis rechaza usos después de `delete` o de transferir la propiedad, copias a variables no `owned`, y escapes por argumentos, retornos o capturas de lambda. También rechaza extraer referencias desde campos o métodos de un objeto `owned` y no permite sombrear una variable `owned`. Las ramas que dejan un valor posiblemente inválido se consideran inseguras. `owned` actualmente solo admite clases concretas, locales; no admite campos, parámetros, retornos, arrays, structs ni referencias compartidas. No es todavía un borrow checker completo: un método podría publicar `this` indirectamente (por ejemplo, guardándolo en un global), y los punteros ordinarios siguen fuera del análisis; ambos casos requieren disciplina manual.

La implementación está en desarrollo: las características presentes en la sintaxis no implican que cada combinación de tipos y construcciones esté libre de restricciones. Los ejemplos mantenidos en `examples/` son el punto de partida más fiable.

## Archivos, módulos y namespaces

`include "ruta.cyn";` carga otro archivo relativo al archivo que hace el include. Cada archivo se incorpora una sola vez; una dependencia circular produce un error con la ruta del ciclo. `import` también permite importar nombres explícitos desde un archivo.

Un archivo puede comenzar con `namespace Nombre;`, que establece el namespace file-scoped para sus declaraciones. Si no lo declara, el compilador le asigna un namespace automático derivado del archivo y su ruta; al incluirlo, ese namespace se pone en scope automáticamente. Los bloques `namespace Nombre { ... }` declaran namespaces explícitos con alcance delimitado.

Las funciones top-level son funciones reales del módulo, no métodos de una clase generada. Las funciones top-level y los tipos son privados por defecto. `private` limita el acceso al archivo, `internal` permite compartir entre archivos del mismo namespace explícito y `public` permite el acceso desde otros módulos. Los namespaces automáticos aíslan cada archivo, por lo que no comparten miembros `internal`.

En clases, `protected` aplica a miembros accesibles desde la clase y sus subclases. `final class Nombre` (también se acepta `class Nombre final`) impide heredar de esa clase; no determina el punto de entrada.

## Interoperabilidad WebAssembly

Las funciones top-level y los métodos estáticos pueden declarar imports/exports WASM mediante atributos. `extern` declara una función importada sin cuerpo y requiere `[WasmImport("módulo", "nombre")]`; `[WasmExport]` marca una función implementada para exportarla.

Ejemplo de exportación:

```csharp
[WasmExport("sum")]
public int add(int left, int right) {
    return left + right;
}
```

Ejemplo de importación:

```csharp
[WasmImport("host", "log_number")]
extern void logNumber(int value);

void main() {
    logNumber(42);
}
```

El host debe registrar la función `host.log_number` con firma `(i32) -> ()` al instanciar el módulo.

Las firmas externas aceptan tipos escalares representables en WASM, `string` y `ptr`; `void` puede ser tipo de retorno, pero no de parámetro. El runtime del host debe proporcionar los imports requeridos por el módulo.

El compilador también incorpora imports del ABI `wasi_snapshot_preview1` usados por las operaciones de consola, archivos y argumentos. `System.println`, `File.*`, `Unsafe.*` y algunas operaciones `Math.*` se implementan como intrínsecos del compilador/runtime; no son todos funciones ordinarias de la biblioteca Cyn.

## Biblioteca de apoyo

`lib/` contiene módulos Cyn con utilidades de strings/UTF-8, matemática y JSON. Estas fuentes están en evolución: no todas están integradas automáticamente ni todas sus APIs han sido verificadas con el compilador actual. Incluye la fuente explícitamente y comprueba el demo o caso de uso concreto antes de depender de una función.

## Memoria y alcance actual

- El compilador emite una memoria WebAssembly con 64 páginas iniciales (4 MiB) y un máximo de 256 páginas (16 MiB). La memoria WASM es lineal y direccionada por bytes; las direcciones se comparten entre el runtime, los objetos, los arrays y las regiones estáticas descritas abajo.

| Región | Direcciones | Tamaño / uso |
| --- | --- | --- |
| Arena de objetos locales | `0x010000`–`0x01FFFF` | 64 KiB por defecto; structs y objetos locales sin `new` |
| Datos estáticos de enums | `0x020000`–`0x027FFF` | Hasta 32 KiB reservados para valores de enum |
| Vtables | `0x028000`–`0x02FFFF` | 128 entradas de clase × 256 bytes |
| Heap administrado | `0x030000`–`0x2FFFFF` | 2,949,120 bytes (2.8125 MiB) para asignaciones dinámicas; incluye metadatos de bloques |
| Closures estáticos | `0x300000`–`0x31FFFF` | Hasta 128 KiB |

El heap tiene un asignador de bloques con alineación de 8 bytes, reutilización de bloques liberados y coalescencia de bloques vecinos. Sus límites son fijos y el runtime no usa `memory.grow` para ampliarlo. La tabla enum tiene un límite de 32 KiB; las vtables admiten hasta 128 clases según el layout actual. El área de closures estáticos también tiene límite.

Los structs y objetos locales no asignados con `new` usan un bump arena que empieza en `0x10000`. Al entrar en cada función se guarda el tope actual y se restaura al salir, por lo que asignaciones locales de llamadas anidadas se recuperan al retornar. También se restaura el tope al terminar cada iteración de `while` y `for`; antes del rewind se ejecutan los destructores de los objetos locales declarados en esa iteración. `continue` pasa por esta limpieza y `break` limpia el bucle que abandona, sin confundir el `break` de un `switch` anidado. Los structs locales inicializados también ocupan el arena. Al superar el límite se genera un trap WASM (`unreachable`), en vez de continuar escribiendo fuera de la región.

`--arena-limit=N` establece la **dirección final** del arena en decimal, no el número de bytes que se agregan. El valor predeterminado `131072` (`0x20000`) junto con el inicio `65536` (`0x10000`) da 65,536 bytes utilizables. Por ejemplo, `--arena-limit=196608` (`0x30000`) amplía la capacidad a 128 KiB, pero sobrepasa el inicio de la tabla enum y puede corromper enums, vtables y el heap. Mantén el límite en `0x20000` o menos si el programa usa esas regiones; el código advierte cuando el límite configurado es mayor.

`new` para clases y arrays reserva en el heap, separado del arena local. `delete` libera objetos/arrays dinámicos compatibles; `Unsafe.memory.alloc/free` permite solicitar y liberar bloques directamente. No existe un garbage collector. Liberar dos veces, usar una dirección después de liberarla o pasar un puntero inválido a `Unsafe` puede corromper memoria o provocar un trap. Los objetos locales con destructor reciben limpieza al salir de la función y al finalizar cada iteración de bucle en que se declaran; esto no equivale a recolección automática del heap.

Las características de clases, herencia, métodos virtuales, structs, enums, interfaces, arrays y genéricos están sujetas a las restricciones de la implementación actual.

Proton sigue en desarrollo y las APIs pueden cambiar. Para reportar un problema, incluye el `.cyn` mínimo que lo reproduce, el comando usado y la salida del compilador o del runtime.
