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


---

## Demos

### 1. Hola, mundo

```csharp
class Main {
    static void main() {
        System.println("Hola, mundo!");
    }
}
```

```
Hola, mundo!
```

---

### 2. Variables y operadores

```csharp
class Main {
    static void main() {
        int a = 10;
        int b = 3;
        System.println(a + b);   // 13
        System.println(a - b);   // 7
        System.println(a * b);   // 30
        System.println(a / b);   // 3
        System.println(a % b);   // 1
        System.println(a > b);   // true
        System.println("Suma: " + (a + b));   // Suma: 13
    }
}
```

---

### 3. Control de flujo

```csharp
class Main {
    static void main() {
        for (int i = 0; i < 5; i++) {
            if (i % 2 == 0) {
                System.println(i);   // 0, 2, 4
            }
        }
        int j = 0;
        while (j < 3) {
            System.println("j = " + j);
            j++;
        }
        int k = 0;
        switch (k) {
            case 0: System.println("cero"); break;
            case 1: System.println("uno");  break;
            default: System.println("otro"); break;
        }
    }
}
```

---

### 4. Funciones y recursión

```csharp
class Main {
    static int factorial(int n) {
        if (n <= 1) return 1;
        return n * factorial(n - 1);
    }
    static void main() {
        System.println(factorial(10));   // 3628800
    }
}
```

---

### 5. Structs (value types)

```csharp
struct Punto {
    int x;
    int y;
}

class Main {
    static int distanciaCuadrada(Punto a, Punto b) {
        int dx = a.x - b.x;
        int dy = a.y - b.y;
        return dx * dx + dy * dy;
    }
    static void main() {
        Punto p = { x = 3, y = 4 };
        Punto q = { x = 0, y = 0 };
        System.println(p.x);                          // 3
        System.println(distanciaCuadrada(p, q));      // 25

        Punto copia = p;      // semántica de valor: copia, no alias
        copia.x = 99;
        System.println(p.x);                          // 3 (sin cambios)
    }
}
```

---

### 6. Clases, constructores y métodos

```csharp
class Persona {
    string nombre;
    int edad;

    Persona(string nombre, int edad) {
        this.nombre = nombre;
        this.edad = edad;
    }

    string saludar() {
        return "Hola, soy " + this.nombre;
    }
}

class Main {
    static void main() {
        Persona p = new Persona("Ada", 36);
        System.println(p.saludar());   // Hola, soy Ada
        System.println(p.edad);        // 36
    }
}
```

---

### 7. Herencia y polimorfismo

```csharp
class Animal {
    string nombre;
    public Animal(string n) { this.nombre = n; }
    virtual string sonido() { return "..."; }
    string presentar() {
        return this.nombre + " dice " + this.sonido();
    }
}

class Perro : Animal {
    public Perro(string n) { super(n); }
    override string sonido() { return "Guau"; }
}

class Gato : Animal {
    public Gato(string n) { super(n); }
    override string sonido() { return "Miau"; }
}

class Main {
    static void main() {
        Animal a = new Perro("Rex");
        Animal b = new Gato("Michi");
        System.println(a.presentar());   // Rex dice Guau
        System.println(b.presentar());   // Michi dice Miau
    }
}
```

---

### 8. Enums

```csharp
enum Color { ROJO, VERDE, AZUL }

class Main {
    static void main() {
        Color c = Color.VERDE;
        switch (c) {
            case Color.ROJO:  System.println("rojo");  break;
            case Color.VERDE: System.println("verde"); break;
            case Color.AZUL:  System.println("azul");  break;
        }
    }
}
```

---

### 9. Arrays

```csharp
class Main {
    static void main() {
        int[] numeros = new int[5];
        for (int i = 0; i < numeros.length; i++) {
            numeros[i] = i * i;
        }
        int suma = 0;
        for (int i = 0; i < numeros.length; i++) {
            suma = suma + numeros[i];
        }
        System.println(suma);   // 30
    }
}
```

---

### 10. Punteros y memoria manual (Unsafe)

```csharp
class Main {
    static void main() {
        ptr bloque = Unsafe.memory.alloc(8);
        Unsafe.pointer.write32(bloque, 42);
        Unsafe.pointer.write32(Unsafe.pointer.offset(bloque, 4), 99);

        System.println(Unsafe.pointer.read32(bloque));                          // 42
        System.println(Unsafe.pointer.read32(Unsafe.pointer.offset(bloque, 4))); // 99

        Unsafe.memory.free(bloque);
    }
}
```

---

### 11. Archivos y Math

```csharp
class Main {
    static void main() {
        File.writeAll("saludo.txt", "Hola desde Amulet");
        string contenido = File.readAll("saludo.txt");
        System.println(contenido);        // Hola desde Proton
        System.println(Math.sqrt(16.0));  // 4
        System.println(Math.max(3.0, 7.0)); // 7
    }
}
```

Para ejecutarlo con acceso a archivos: `wasmtime run --dir=.::readonly programa.wasm`

---

### 12. ⚠️ El arena: cómo funciona y cuándo se agota

Los structs y las clases declaradas sin `new` viven en un **arena** (bump allocator) **por función**. Se libera automáticamente al salir de la función.

**✅ Esto funciona**: 100 000 iteraciones, sin agotar el arena.

```csharp
struct Punto { int x; int y; }

class Main {
    static int extraer(int n) {
        Punto p = { x = n, y = 0 };   // arena de 'extraer'
        return p.x;                    // se libera al retornar
    }
    static void main() {
        int64 total = 0;
        for (int i = 0; i < 100_000; i++) {
            total = total + extraer(i);   // arena de 'extraer' se resetea
        }
        System.println(total);            // 4999950000
    }
}
```

**❌ Esto revienta**: el arena de `main` se acumula iteración a iteración.

```csharp
struct Punto { int x; int y; }

class Main {
    static void main() {
        for (int i = 0; i < 100_000; i++) {
            Punto p = { x = i, y = 0 };   // ¡arena de main, se acumula!
        }
        System.println("done");   // trap en ~8192 iteraciones
    }
}
```

Salida (esperada):

```
Error: wasm trap: wasm `unreachable` instruction executed
```

**Workaround**: subir el límite del arena con `--arena-limit`. El default es **64 KB**.

```bash
bun run proton/src/main.ts programa.cyn -o programa.wasm --arena-limit=1048576
```

> ⚠️ **Advertencia**: subir `--arena-limit` por encima de `ENUM_BASE` (0x20000) hace que el arena pise la **tabla de enums**, las **vtables** y el **heap**. Solo es seguro si el programa **no usa enums, ni métodos `virtual`, ni `new`**. El compilador te avisará con un warning. Soporte para layouts dinámicos está planificado.


### 13. Interfaces

```csharp
interface IAnimal {
    string sonido();
}

class Perro : IAnimal {
    public Perro() {}
    public override string sonido() { return "Guau"; }
}

class Gato : IAnimal {
    public Gato() {}
    public override string sonido() { return "Miau"; }
}

class Main {
    static void presentar(IAnimal a) {
        System.println(a.sonido());
    }
    static void main() {
        IAnimal x = new Perro();
        IAnimal y = new Gato();
        presentar(x);
        presentar(y);
    }
}
```
### 14. Otro demo de Interfaces

```csharp
interface IFigura {
    double area();
}

class Circulo : IFigura {
    double r;
    public Circulo(double r) { this.r = r; }
    public override double area() { return 3.14159 * this.r * this.r; }
}

class Cuadrado : IFigura {
    double lado;
    public Cuadrado(double lado) { this.lado = lado; }
    public override double area() { return this.lado * this.lado; }
}

class Main {
    static void main() {
        IFigura c = new Circulo(2.0);
        IFigura q = new Cuadrado(3.0);
        System.println(c.area());   // 12.56636
        System.println(q.area());   // 9
    }
}
```
---

## Estado del proyecto

Protón es un lenguaje **en desarrollo activo**. El compilador funciona
end-to-end para los casos documentados, pero la sintaxis y las APIs pueden
cambiar sin previo aviso. **No usar en producción.** Reporta bugs con el
código mínimo reproducible.

## Limitaciones actuales

- **Arena de 64 KB por defecto** para structs y clases declaradas sin `new`.
  Se agota rápido si declaras structs dentro de loops. Ver demo 12.
- **Heap de 2.8 MB** fijo. Sin `memory.grow` dinámico todavía.
- **Sin garbage collector**. Las clases creadas con `new` deben liberarse
  con `delete`. Los structs y stack-objects se liberan solos.
- **Sin excepciones**. No hay `try`/`catch`/`throw`/`finally`.
- **Sin `do-while`**, ni `switch` con fall-through (cada `case` debe
  terminar en `break` o `return`).
- **Structs sin métodos**, sin herencia, sin constructores. Solo campos.
- **Genéricos limitados** (monomorfización básica).
- **Arena se resetea por función**, no por scope de bloque. Una variable
  declarada dentro de un `if` no libera su espacio hasta que retorna la
  función.
- **Interfaces**: soportan métodos abstractos y polimorfismo básico, pero
  solo una interface por clase (no hay `implements` múltiple) y no
  heredan entre sí. Los métodos implementados deben marcarse `public override`.

## Qué se puede construir hoy

- **Herramientas CLI**: conversores, calculadoras, procesadores de texto.
- **Juegos de consola**: adivinanzas, tres en raya, blackjack, snake.
- **Interpretadores de lenguajes pequeños** (toy languages, JSON parsers).
- **Scripts de automatización de archivos** (con `--dir` en wasmtime).
- **Demos educativos**: algoritmos, estructuras de datos, ejemplos de OOP.

## Roadmap (orden de prioridad)

1. Layout dinámico de memoria (mover heap/enums/vtables según `--arena-limit`).
2. Heap con `memory.grow` (eliminar el techo de 2.8 MB).
3. Structs con métodos y constructores.
4. Excepciones (`try`/`catch`/`throw`).
5. Pasar structs por referencia con `ref` explícito.
6. `do-while` y `switch` con fall-through.
7. Overflow guard para el string pool estático.

## Cómo reportar bugs

Incluye:
- Código `.cyn` mínimo que reproduce el problema.
- Comando exacto de compilación.
- Salida de `wasmtime run`.
- Versión de Proton (`git rev-parse HEAD`).
