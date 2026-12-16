// Runtime helpers injected into the generated WebAssembly module.

import { ModuleBuilder } from '../compiler.ts';

export function injectWasiRuntime(
    mod: ModuleBuilder,
    iovScratch: number,
    nwrittenScratch: number,
    fdWriteAlias: string,
): { writeBuf: string } {
    const WRITE_BUF = '__wasi_write_buf';
    mod.addFunction(WRITE_BUF, ['i32', 'i32'], null, (b) => {
        const ptr = 0;
        const len = 1;
        b.i32Const(iovScratch);
        b.getLocal(ptr);
        b.i32Store(0, 2);
        b.i32Const(iovScratch + 4);
        b.getLocal(len);
        b.i32Store(0, 2);
        b.i32Const(1);
        b.i32Const(iovScratch);
        b.i32Const(1);
        b.i32Const(nwrittenScratch);
        b.callByName(fdWriteAlias);
        b.drop();
    }, ['ptr', 'len']);
    return { writeBuf: WRITE_BUF };
}

// ─────────────────────────────────────────────────────────────
//  __i32_to_string(value: i32) -> len
// ─────────────────────────────────────────────────────────────
export function injectReadLine(
    mod: ModuleBuilder,
    mallocName: string,
    freeName: string,
    fdReadAlias: string,
): { readLine: string } {
    const READLINE = '__read_line';

    mod.addFunction(READLINE, [], 'i32', (b) => {
        const bufLoc = b.addLocal('buf', 'i32');
        const iovLoc = b.addLocal('iov', 'i32');
        const nreadLoc = b.addLocal('nread', 'i32');
        const maxLoc = b.addLocal('max', 'i32');
        const realLoc = b.addLocal('real', 'i32');
        const chLoc = b.addLocal('ch', 'i32');
        const resultLoc = b.addLocal('result', 'i32');
        const iLoc = b.addLocal('i', 'i32');
        const topL = 'rl_top', endL = 'rl_end';
        const copyTopL = 'rl_c_top', copyEndL = 'rl_c_end';

        b.i32Const(1024); b.callByName(mallocName); b.setLocal(bufLoc);
        b.i32Const(8);    b.callByName(mallocName); b.setLocal(iovLoc);
        b.i32Const(4);    b.callByName(mallocName); b.setLocal(nreadLoc);

        b.getLocal(iovLoc); b.getLocal(bufLoc); b.i32Store(0, 2);
        b.getLocal(iovLoc); b.i32Const(1024);   b.i32Store(4, 2);

        b.i32Const(0);
        b.getLocal(iovLoc);
        b.i32Const(1);
        b.getLocal(nreadLoc);
        b.callByName(fdReadAlias); b.drop();

        b.getLocal(nreadLoc); b.i32Load(0, 2); b.setLocal(maxLoc);

        b.i32Const(0); b.setLocal(realLoc);
        b.block('void', endL);
        b.loop('void', topL);
        b.getLocal(realLoc); b.getLocal(maxLoc); b.i32GeU(); b.brIfTo(endL);
        b.getLocal(bufLoc); b.getLocal(realLoc); b.i32Add(); b.i32Load8U(0, 0); b.setLocal(chLoc);
        b.getLocal(chLoc); b.i32Const(10); b.i32Eq(); b.if_('void'); b.brTo(endL); b.end();
        b.getLocal(chLoc); b.i32Const(13); b.i32Eq(); b.if_('void'); b.brTo(endL); b.end();
        b.getLocal(realLoc); b.i32Const(1); b.i32Add(); b.setLocal(realLoc);
        b.brTo(topL);
        b.end(); b.end();

        b.i32Const(4); b.getLocal(realLoc); b.i32Add();
        b.callByName(mallocName); b.setLocal(resultLoc);
        b.getLocal(resultLoc); b.getLocal(realLoc); b.i32Store(0, 2);

        b.i32Const(0); b.setLocal(iLoc);
        b.block('void', copyEndL);
        b.loop('void', copyTopL);
        b.getLocal(iLoc); b.getLocal(realLoc); b.i32GeU(); b.brIfTo(copyEndL);
        b.getLocal(resultLoc); b.i32Const(4); b.i32Add(); b.getLocal(iLoc); b.i32Add();
        b.getLocal(bufLoc); b.getLocal(iLoc); b.i32Add(); b.i32Load8U(0, 0);
        b.i32Store8(0, 0);
        b.getLocal(iLoc); b.i32Const(1); b.i32Add(); b.setLocal(iLoc);
        b.brTo(copyTopL);
        b.end(); b.end();

        b.getLocal(bufLoc);   b.callByName(freeName);
        b.getLocal(iovLoc);   b.callByName(freeName);
        b.getLocal(nreadLoc); b.callByName(freeName);

        b.getLocal(resultLoc); b.i32Const(4); b.i32Add();
    });

    return { readLine: READLINE };
}

// ─────────────────────────────────────────────────────────────
//  __parse_int(s: i32) -> i32
//  Interpreta el string como entero decimal (con signo opcional).
// ─────────────────────────────────────────────────────────────
export function injectParseInt(mod: ModuleBuilder): { parseInt: string } {
    const PARSE = '__parse_int';

    mod.addFunction(PARSE, ['i32'], 'i32', (b) => {
        const sLoc = 0;
        const nLoc = b.addLocal('n', 'i32');
        const iLoc = b.addLocal('i', 'i32');
        const signLoc = b.addLocal('sign', 'i32');
        const resultLoc = b.addLocal('result', 'i32');
        const chLoc = b.addLocal('ch', 'i32');
        const topL = 'pi_top', endL = 'pi_end';

        b.getLocal(sLoc); b.i32Const(4); b.i32Sub(); b.i32Load(0, 2); b.setLocal(nLoc);
        b.i32Const(1); b.setLocal(signLoc);
        b.i32Const(0); b.setLocal(iLoc);

        b.getLocal(nLoc); b.i32Const(0); b.i32GtS();
        b.if_('void');
            b.getLocal(sLoc); b.i32Load8U(0, 0); b.i32Const(45); b.i32Eq();
            b.if_('void');
                b.i32Const(-1); b.setLocal(signLoc);
                b.i32Const(1);  b.setLocal(iLoc);
            b.end();
        b.end();

        b.i32Const(0); b.setLocal(resultLoc);

        b.block('void', endL);
        b.loop('void', topL);
        b.getLocal(iLoc); b.getLocal(nLoc); b.i32GeU(); b.brIfTo(endL);
        b.getLocal(sLoc); b.getLocal(iLoc); b.i32Add(); b.i32Load8U(0, 0); b.setLocal(chLoc);
        b.getLocal(chLoc); b.i32Const(48); b.i32LtS(); b.if_('void'); b.brTo(endL); b.end();
        b.getLocal(chLoc); b.i32Const(57); b.i32GtS(); b.if_('void'); b.brTo(endL); b.end();
        b.getLocal(resultLoc); b.i32Const(10); b.i32Mul();
        b.getLocal(chLoc); b.i32Const(48); b.i32Sub(); b.i32Add();
        b.setLocal(resultLoc);
        b.getLocal(iLoc); b.i32Const(1); b.i32Add(); b.setLocal(iLoc);
        b.brTo(topL);
        b.end(); b.end();

        b.getLocal(resultLoc); b.getLocal(signLoc); b.i32Mul();
    }, ['s']);

    return { parseInt: PARSE };
}

// ─────────────────────────────────────────────────────────────
//  File I/O sobre WASI preview1.
//  Preopen fd = 3 (asume un único preopen: "." → ".").
// ─────────────────────────────────────────────────────────────
export function injectFileIO(
    mod: ModuleBuilder,
    mallocName: string,
    freeName: string,
    fdReadAlias: string,
    fdWriteAlias: string,
    pathOpenAlias: string,
    fdCloseAlias: string,
    fdSeekAlias: string,
): {
    fsOpenRead: string;
    fsOpenWrite: string;
    fsReadAll: string;
    fsWriteStr: string;
    fsExists: string;
} {
    const FS_OPEN_READ = '__fs_open_read';
    const FS_OPEN_WRITE = '__fs_open_write';
    const FS_READ_ALL = '__fs_read_all';
    const FS_WRITE_STR = '__fs_write_str';
    const FS_EXISTS = '__fs_exists';

    // Rights WASI (bits válidos: 0..29)
    //   FD_READ      = 1 << 1 = 2
    //   FD_SEEK      = 1 << 2 = 4
    //   FD_WRITE     = 1 << 6 = 64
    // Para readAll necesitamos READ + SEEK (hace fd_seek para obtener tamaño).
    // Para writeAll/append solo WRITE (APPEND flag maneja el seek-to-end).
    const RIGHTS_READ_BASE  = 6n;    // FD_READ | FD_SEEK
    const RIGHTS_WRITE_BASE = 64n;   // FD_WRITE
    const RIGHTS_INHERIT    = 0n;    // los archivos no heredan nada

    // __fs_open_read(path: i32) -> i32 (fd o -1)
    mod.addFunction(FS_OPEN_READ, ['i32'], 'i32', (b) => {
        const pathLoc = 0;
        const fdOutLoc = b.addLocal('fdOut', 'i32');
        const fdLoc = b.addLocal('fd', 'i32');
        const errLoc = b.addLocal('err', 'i32');

        b.i32Const(4); b.callByName(mallocName); b.setLocal(fdOutLoc);

        b.i32Const(3);
        b.i32Const(0);
        b.getLocal(pathLoc);
        b.getLocal(pathLoc); b.i32Const(4); b.i32Sub(); b.i32Load(0, 2);
        b.i32Const(0);
        b.i64Const(RIGHTS_READ_BASE);
        b.i64Const(RIGHTS_INHERIT);
        b.i32Const(0);
        b.getLocal(fdOutLoc);
        b.callByName(pathOpenAlias); b.setLocal(errLoc);

        b.getLocal(errLoc);
        b.if_('void');
            b.i32Const(-1); b.setLocal(fdLoc);
        b.else_();
            b.getLocal(fdOutLoc); b.i32Load(0, 2); b.setLocal(fdLoc);
        b.end();

        b.getLocal(fdOutLoc); b.callByName(freeName);
        b.getLocal(fdLoc);
    }, ['path']);

    // __fs_open_write(path: i32, mode: i32) -> i32
    //   mode 0 = write (crear + truncar)
    //   mode 1 = append (crear + append)
    mod.addFunction(FS_OPEN_WRITE, ['i32', 'i32'], 'i32', (b) => {
        const pathLoc = 0;
        const modeLoc = 1;
        const fdOutLoc = b.addLocal('fdOut', 'i32');
        const fdLoc = b.addLocal('fd', 'i32');
        const errLoc = b.addLocal('err', 'i32');
        const oflagsLoc = b.addLocal('oflags', 'i32');
        const fdflagsLoc = b.addLocal('fdflags', 'i32');

        b.i32Const(4); b.callByName(mallocName); b.setLocal(fdOutLoc);

        // oflags: CREAT=1, TRUNC=8 → write=9, append=1
        b.i32Const(1);
        b.getLocal(modeLoc); b.i32Const(0); b.i32Eq();
        b.if_('i32'); b.i32Const(8); b.else_(); b.i32Const(0); b.end();
        b.i32Add();
        b.setLocal(oflagsLoc);

        // fdflags: APPEND=1
        b.getLocal(modeLoc); b.i32Const(1); b.i32Eq();
        b.if_('i32'); b.i32Const(1); b.else_(); b.i32Const(0); b.end();
        b.setLocal(fdflagsLoc);

        b.i32Const(3);
        b.i32Const(0);
        b.getLocal(pathLoc);
        b.getLocal(pathLoc); b.i32Const(4); b.i32Sub(); b.i32Load(0, 2);
        b.getLocal(oflagsLoc);
        b.i64Const(RIGHTS_WRITE_BASE);
        b.i64Const(RIGHTS_INHERIT);
        b.getLocal(fdflagsLoc);
        b.getLocal(fdOutLoc);
        b.callByName(pathOpenAlias); b.setLocal(errLoc);

        b.getLocal(errLoc);
        b.if_('void');
            b.i32Const(-1); b.setLocal(fdLoc);
        b.else_();
            b.getLocal(fdOutLoc); b.i32Load(0, 2); b.setLocal(fdLoc);
        b.end();

        b.getLocal(fdOutLoc); b.callByName(freeName);
        b.getLocal(fdLoc);
    }, ['path', 'mode']);

    // __fs_read_all(fd: i32) -> i32 (string ptr)
    mod.addFunction(FS_READ_ALL, ['i32'], 'i32', (b) => {
        const fdLoc = 0;
        const newoffLoc = b.addLocal('newoff', 'i32');
        const sizeLoc = b.addLocal('size', 'i32');
        const bufLoc = b.addLocal('buf', 'i32');
        const iovLoc = b.addLocal('iov', 'i32');
        const nreadLoc = b.addLocal('nread', 'i32');
        const totalLoc = b.addLocal('total', 'i32');
        const errLoc = b.addLocal('err', 'i32');
        const topL = 'ra_top', endL = 'ra_end';

        b.i32Const(8); b.callByName(mallocName); b.setLocal(newoffLoc);
        b.i32Const(8); b.callByName(mallocName); b.setLocal(iovLoc);
        b.i32Const(4); b.callByName(mallocName); b.setLocal(nreadLoc);

        b.getLocal(newoffLoc); b.i64Const(0n); b.i64Store(0, 3);

        b.getLocal(fdLoc); b.i64Const(0n); b.i32Const(2); b.getLocal(newoffLoc);
        b.callByName(fdSeekAlias); b.setLocal(errLoc);

        b.getLocal(errLoc); b.i32Eqz();
        b.if_('void');
            b.getLocal(newoffLoc); b.i32Load(0, 2); b.setLocal(sizeLoc);
        b.else_();
            b.i32Const(0); b.setLocal(sizeLoc);
        b.end();

        b.getLocal(fdLoc); b.i64Const(0n); b.i32Const(0); b.getLocal(newoffLoc);
        b.callByName(fdSeekAlias); b.drop();

        b.i32Const(4); b.getLocal(sizeLoc); b.i32Add(); b.callByName(mallocName); b.setLocal(bufLoc);
        b.getLocal(bufLoc); b.getLocal(sizeLoc); b.i32Store(0, 2);

        b.i32Const(0); b.setLocal(totalLoc);

        b.block('void', endL);
        b.loop('void', topL);
        b.getLocal(totalLoc); b.getLocal(sizeLoc); b.i32GeS(); b.brIfTo(endL);

        b.getLocal(iovLoc); b.getLocal(bufLoc); b.i32Const(4); b.i32Add();
        b.getLocal(totalLoc); b.i32Add(); b.i32Store(0, 2);
        b.getLocal(iovLoc); b.getLocal(sizeLoc); b.getLocal(totalLoc); b.i32Sub(); b.i32Store(4, 2);

        b.getLocal(fdLoc); b.getLocal(iovLoc); b.i32Const(1); b.getLocal(nreadLoc);
        b.callByName(fdReadAlias); b.setLocal(errLoc);

        b.getLocal(errLoc); b.if_('void'); b.brTo(endL); b.end();

        b.getLocal(nreadLoc); b.i32Load(0, 2); b.i32Eqz();
        b.if_('void'); b.brTo(endL); b.end();

        b.getLocal(totalLoc); b.getLocal(nreadLoc); b.i32Load(0, 2); b.i32Add(); b.setLocal(totalLoc);
        b.brTo(topL);
        b.end();
        b.end();

        b.getLocal(bufLoc); b.getLocal(totalLoc); b.i32Store(0, 2);

        b.getLocal(newoffLoc); b.callByName(freeName);
        b.getLocal(iovLoc);    b.callByName(freeName);
        b.getLocal(nreadLoc);  b.callByName(freeName);

        b.getLocal(bufLoc); b.i32Const(4); b.i32Add();
    }, ['fd']);

    // __fs_write_str(fd: i32, str: i32) -> i32 (bytes escritos o -1)
    mod.addFunction(FS_WRITE_STR, ['i32', 'i32'], 'i32', (b) => {
        const fdLoc = 0;
        const strLoc = 1;
        const iovLoc = b.addLocal('iov', 'i32');
        const writtenLoc = b.addLocal('written', 'i32');
        const errLoc = b.addLocal('err', 'i32');
        const totalLoc = b.addLocal('total', 'i32');
        const lengthLoc = b.addLocal('length', 'i32');

        b.i32Const(8); b.callByName(mallocName); b.setLocal(iovLoc);
        b.i32Const(4); b.callByName(mallocName); b.setLocal(writtenLoc);
        b.getLocal(strLoc); b.i32Const(4); b.i32Sub(); b.i32Load(0, 2); b.setLocal(lengthLoc);
        b.i32Const(0); b.setLocal(totalLoc);

        b.block('void', 'fsws_end');
        b.loop('void', 'fsws_loop');
            b.getLocal(totalLoc); b.getLocal(lengthLoc); b.i32GeU(); b.brIfTo('fsws_end');
            b.getLocal(iovLoc); b.getLocal(strLoc); b.getLocal(totalLoc); b.i32Add(); b.i32Store(0, 2);
            b.getLocal(iovLoc); b.getLocal(lengthLoc); b.getLocal(totalLoc); b.i32Sub(); b.i32Store(4, 2);
            b.getLocal(fdLoc); b.getLocal(iovLoc); b.i32Const(1); b.getLocal(writtenLoc);
            b.callByName(fdWriteAlias); b.setLocal(errLoc);
            b.getLocal(errLoc); b.i32Eqz(); b.i32Eqz(); b.brIfTo('fsws_end');
            b.getLocal(writtenLoc); b.i32Load(0, 2); b.i32Eqz(); b.brIfTo('fsws_end');
            b.getLocal(totalLoc); b.getLocal(writtenLoc); b.i32Load(0, 2); b.i32Add(); b.setLocal(totalLoc);
            b.brTo('fsws_loop');
        b.end();
        b.end();

        b.getLocal(iovLoc);     b.callByName(freeName);
        b.getLocal(writtenLoc); b.callByName(freeName);

        b.getLocal(totalLoc); b.getLocal(lengthLoc); b.i32Eq();
        b.if_('i32'); b.getLocal(totalLoc); b.else_(); b.i32Const(-1); b.end();
    }, ['fd', 'str']);

    // __fs_exists(path: i32) -> i32 (1 o 0)
    mod.addFunction(FS_EXISTS, ['i32'], 'i32', (b) => {
        const pathLoc = 0;
        const fdLoc = b.addLocal('fd', 'i32');

        b.getLocal(pathLoc); b.callByName(FS_OPEN_READ); b.setLocal(fdLoc);
        b.getLocal(fdLoc); b.i32Const(0); b.i32GeS();
        b.if_('i32');
            b.getLocal(fdLoc); b.callByName(fdCloseAlias); b.drop();
            b.i32Const(1);
        b.else_();
            b.i32Const(0);
        b.end();
    }, ['path']);


    return {
        fsOpenRead: FS_OPEN_READ,
        fsOpenWrite: FS_OPEN_WRITE,
        fsReadAll: FS_READ_ALL,
        fsWriteStr: FS_WRITE_STR,
        fsExists: FS_EXISTS,
    };
}

export function makeFsWriteBytes(mod: ModuleBuilder, wasiFdWrite: string): string {
        const fnName = '__fs_write_bytes';
        mod.addFunction(fnName, ['i32', 'i32', 'i32'], 'i32', (b) => {
            const fd = 0, ptr = 1, size = 2;
            const total = b.addLocal('total', 'i32');
            const written = b.addLocal('written', 'i32');
            const err = b.addLocal('err', 'i32');
            b.i32Const(0); b.setLocal(total);
            b.block('void', 'fswb_end');
            b.getLocal(size); b.i32Const(0); b.i32LtS();
            b.if_('void'); b.i32Const(-1); b.setLocal(total); b.brTo('fswb_end'); b.end();
            b.loop('void', 'fswb_loop');
                b.getLocal(total); b.getLocal(size); b.i32GeU(); b.brIfTo('fswb_end');
                b.i32Const(512); b.getLocal(ptr); b.getLocal(total); b.i32Add(); b.i32Store(0, 2);
                b.i32Const(512); b.getLocal(size); b.getLocal(total); b.i32Sub(); b.i32Store(4, 2);
                b.getLocal(fd); b.i32Const(512); b.i32Const(1); b.i32Const(520);
                b.callByName(wasiFdWrite); b.setLocal(err);
                b.getLocal(err); b.i32Eqz(); b.i32Eqz(); b.brIfTo('fswb_end');
                b.i32Const(520); b.i32Load(0, 2); b.setLocal(written);
                b.getLocal(written); b.i32Eqz(); b.brIfTo('fswb_end');
                b.getLocal(total); b.getLocal(written); b.i32Add(); b.setLocal(total);
                b.brTo('fswb_loop');
            b.end();
            b.end();
            b.getLocal(total);
        });
        return fnName;
    }


// ─────────────────────────────────────────────────────────────
//  __get_args() -> i32  (argumentos del usuario, sin argv[0])
//  Llama a wasi args_sizes_get + args_get y construye un array
//  de strings. El primer elemento WASI (nombre del módulo) se omite,
//  siguiendo la convención de main(string[] args) de C#.
//  Cada string es [len:4][bytes:N]; el array es [len:4][ptr:4*N].
// ─────────────────────────────────────────────────────────────
export function injectArgs(
    mod: ModuleBuilder,
    mallocName: string,
    freeName: string,
    argsSizesGetAlias: string,
    argsGetAlias: string,
): { getArgs: string } {
    const GET_ARGS = '__get_args';

    mod.addFunction(GET_ARGS, [], 'i32', (b) => {
        const argcPtrLoc    = b.addLocal('argc_ptr', 'i32');
        const bufSizePtrLoc = b.addLocal('buf_size_ptr', 'i32');
        const argcLoc       = b.addLocal('argc', 'i32');
        const userArgcLoc   = b.addLocal('user_argc', 'i32');
        const bufSizeLoc    = b.addLocal('buf_size', 'i32');
        const argvPtrLoc    = b.addLocal('argv_ptr', 'i32');
        const bufPtrLoc     = b.addLocal('buf_ptr', 'i32');
        const resultLoc     = b.addLocal('result', 'i32');
        const iLoc          = b.addLocal('i', 'i32');
        const strPtrLoc     = b.addLocal('str_ptr', 'i32');
        const strLenLoc     = b.addLocal('str_len', 'i32');
        const strObjLoc     = b.addLocal('str_obj', 'i32');
        const jLoc          = b.addLocal('j', 'i32');

        // ── 1. args_sizes_get ──
        b.i32Const(4); b.callByName(mallocName); b.setLocal(argcPtrLoc);
        b.i32Const(4); b.callByName(mallocName); b.setLocal(bufSizePtrLoc);
        b.getLocal(argcPtrLoc); b.getLocal(bufSizePtrLoc); b.callByName(argsSizesGetAlias); b.drop();
        b.getLocal(argcPtrLoc); b.i32Load(0, 2); b.setLocal(argcLoc);
        b.getLocal(bufSizePtrLoc); b.i32Load(0, 2); b.setLocal(bufSizeLoc);
        b.getLocal(argcLoc); b.i32Const(1); b.i32Sub(); b.setLocal(userArgcLoc);
        b.getLocal(userArgcLoc); b.i32Const(0); b.i32LtS();
        b.if_('void'); b.i32Const(0); b.setLocal(userArgcLoc); b.end();

        // ── 2. Allocate argv y buf ──
        b.getLocal(argcLoc); b.i32Const(4); b.i32Mul(); b.callByName(mallocName); b.setLocal(argvPtrLoc);
        b.getLocal(bufSizeLoc); b.callByName(mallocName); b.setLocal(bufPtrLoc);

        // ── 3. args_get ──
        b.getLocal(argvPtrLoc); b.getLocal(bufPtrLoc); b.callByName(argsGetAlias); b.drop();

        // ── 4. Construir array de strings ──
        //    [argc:4][str_ptr:4 * argc]
        b.getLocal(userArgcLoc); b.i32Const(4); b.i32Mul(); b.i32Const(4); b.i32Add();
        b.callByName(mallocName); b.setLocal(resultLoc);
        b.getLocal(resultLoc); b.getLocal(userArgcLoc); b.i32Store(0, 2);

        // ── 5. Copiar cada arg a su propio [len:4][bytes:N] ──
        b.i32Const(0); b.setLocal(iLoc);
        b.block('void', 'args_loop_end');
        b.loop('void', 'args_loop');
            b.getLocal(iLoc); b.getLocal(userArgcLoc); b.i32GeU(); b.brIfTo('args_loop_end');

            // argv[i]
            b.getLocal(argvPtrLoc); b.getLocal(iLoc); b.i32Const(1); b.i32Add();
            b.i32Const(4); b.i32Mul(); b.i32Add();
            b.i32Load(0, 2); b.setLocal(strPtrLoc);

            // Longitud (hasta \0)
            b.i32Const(0); b.setLocal(strLenLoc);
            b.block('void', 'len_end');
            b.loop('void', 'len_loop');
                b.getLocal(strPtrLoc); b.getLocal(strLenLoc); b.i32Add();
                b.i32Load8U(0, 0); b.i32Eqz(); b.brIfTo('len_end');
                b.getLocal(strLenLoc); b.i32Const(1); b.i32Add(); b.setLocal(strLenLoc);
                b.brTo('len_loop');
            b.end(); b.end();

            // [len:4][bytes:N]
            b.getLocal(strLenLoc); b.i32Const(4); b.i32Add();
            b.callByName(mallocName); b.setLocal(strObjLoc);
            b.getLocal(strObjLoc); b.getLocal(strLenLoc); b.i32Store(0, 2);

            // Copiar bytes
            b.i32Const(0); b.setLocal(jLoc);
            b.block('void', 'copy_end');
            b.loop('void', 'copy_loop');
                b.getLocal(jLoc); b.getLocal(strLenLoc); b.i32GeU(); b.brIfTo('copy_end');
                b.getLocal(strObjLoc); b.i32Const(4); b.i32Add(); b.getLocal(jLoc); b.i32Add();
                b.getLocal(strPtrLoc); b.getLocal(jLoc); b.i32Add(); b.i32Load8U(0, 0);
                b.i32Store8(0, 0);
                b.getLocal(jLoc); b.i32Const(1); b.i32Add(); b.setLocal(jLoc);
                b.brTo('copy_loop');
            b.end(); b.end();

            // Guardar el puntero al string en el array
            // (strObjLoc + 4, porque un string es el puntero a los bytes,
            // con su longitud en ptr-4)
            b.getLocal(resultLoc); b.i32Const(4); b.i32Add();
            b.getLocal(iLoc); b.i32Const(4); b.i32Mul(); b.i32Add();
            b.getLocal(strObjLoc); b.i32Const(4); b.i32Add();
            b.i32Store(0, 2);

            b.getLocal(iLoc); b.i32Const(1); b.i32Add(); b.setLocal(iLoc);
            b.brTo('args_loop');
        b.end(); b.end();

        // ── 6. Liberar temporales ──
        b.getLocal(argcPtrLoc);    b.callByName(freeName);
        b.getLocal(bufSizePtrLoc); b.callByName(freeName);
        b.getLocal(argvPtrLoc);    b.callByName(freeName);
        b.getLocal(bufPtrLoc);     b.callByName(freeName);

        // ── 7. Devolver pointer al data del array (resultLoc + 4) ──
        b.getLocal(resultLoc); b.i32Const(4); b.i32Add();
    });

    return { getArgs: GET_ARGS };
}