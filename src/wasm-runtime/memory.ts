import { ModuleBuilder } from '../compiler.ts';

export const HEADER_BYTES = 8;
export const FOOTER_BYTES = 8;
export const OVERHEAD = HEADER_BYTES + FOOTER_BYTES;
export const MIN_PAYLOAD = 8;

export interface AllocatorRefs {
    malloc: string;
    free: string;
    heapStart: string;
    heapTop: string;
    heapLimit: string;
}

export function injectAllocator(
    mod: ModuleBuilder,
    heapStart: number,
    heapLimit: number,
): AllocatorRefs {
    const MALLOC  = '__malloc';
    const FREE    = '__free';
    const G_START = '__heap_start';
    const G_TOP   = '__heap_top';
    const G_LIMIT = '__heap_limit';

    mod.addGlobal(G_START, 'i32', true, heapStart);
    mod.addGlobal(G_TOP,   'i32', true, heapStart);
    mod.addGlobal(G_LIMIT, 'i32', true, heapLimit);

    mod.addFunction(MALLOC, ['i32'], 'i32', (b) => {
        const size     = 0;
        const aligned  = b.addLocal('aligned', 'i32');
        const block    = b.addLocal('block', 'i32');
        const sz       = b.addLocal('sz', 'i32');
        const flg      = b.addLocal('flg', 'i32');
        const need     = b.addLocal('need', 'i32');
        const leftover = b.addLocal('leftover', 'i32');
        const newBlk   = b.addLocal('newBlk', 'i32');

        b.getLocal(size); b.i32Const(7); b.i32Add();
        b.i32Const(-8);   b.i32And();
        b.setLocal(aligned);

        b.globalGet(G_START); b.setLocal(block);

        b.block('i32', 'done');
            b.block('void', 'scan_end');
            b.loop('void', 'scan_loop');
                b.getLocal(block);
                b.globalGet(G_TOP);
                b.i32GeU();
                b.brIfTo('scan_end');

                b.getLocal(block); b.i32Load(0, 2); b.setLocal(sz);
                b.getLocal(block); b.i32Load(4, 2); b.setLocal(flg);

                b.getLocal(flg); b.i32Eqz();
                b.if_('void');
                    b.getLocal(sz); b.getLocal(aligned); b.i32GeU();
                    b.if_('void');
                        b.getLocal(sz);
                        b.getLocal(aligned);
                        b.i32Const(OVERHEAD + MIN_PAYLOAD);
                        b.i32Add();
                        b.i32GeU();
                        b.if_('void');
                            b.getLocal(sz);
                            b.i32Const(OVERHEAD);
                            b.i32Sub();
                            b.getLocal(aligned);
                            b.i32Sub();
                            b.setLocal(leftover);

                            b.getLocal(block); b.getLocal(aligned); b.i32Store(0, 2);
                            b.getLocal(block); b.i32Const(1);       b.i32Store(4, 2);
                            b.getLocal(block); b.i32Const(HEADER_BYTES); b.i32Add();
                            b.getLocal(aligned); b.i32Add();
                            b.getLocal(aligned); b.i32Store(0, 2);

                            b.getLocal(block); b.i32Const(OVERHEAD); b.i32Add();
                            b.getLocal(aligned); b.i32Add(); b.setLocal(newBlk);

                            b.getLocal(newBlk); b.getLocal(leftover); b.i32Store(0, 2);
                            b.getLocal(newBlk); b.i32Const(0);        b.i32Store(4, 2);
                            b.getLocal(newBlk); b.i32Const(HEADER_BYTES); b.i32Add();
                            b.getLocal(leftover); b.i32Add();
                            b.getLocal(leftover); b.i32Store(0, 2);
                        b.else_();
                            b.getLocal(block); b.i32Const(1); b.i32Store(4, 2);
                        b.end();

                        b.getLocal(block); b.i32Const(HEADER_BYTES); b.i32Add();
                        b.brTo('done');
                    b.end();
                b.end();

                b.getLocal(block); b.i32Const(OVERHEAD); b.i32Add();
                b.getLocal(sz);    b.i32Add();
                b.setLocal(block);
                b.brTo('scan_loop');
            b.end();
            b.end();

            b.getLocal(aligned); b.i32Const(OVERHEAD); b.i32Add();
            b.setLocal(need);

            b.globalGet(G_TOP); b.getLocal(need); b.i32Add();
            b.globalGet(G_LIMIT);
            b.i32GtU();
            b.if_('void'); b.unreachable(); b.end();

            b.globalGet(G_TOP); b.setLocal(block);
            b.globalGet(G_TOP); b.getLocal(need); b.i32Add(); b.globalSet(G_TOP);

            b.getLocal(block); b.getLocal(aligned); b.i32Store(0, 2);
            b.getLocal(block); b.i32Const(1);       b.i32Store(4, 2);
            b.getLocal(block); b.i32Const(HEADER_BYTES); b.i32Add();
            b.getLocal(aligned); b.i32Add();
            b.getLocal(aligned); b.i32Store(0, 2);

            b.getLocal(block); b.i32Const(HEADER_BYTES); b.i32Add();
        b.end();
    }, ['size']);

    mod.addFunction(FREE, ['i32'], null, (b) => {
        const p         = 0;
        const header    = b.addLocal('header', 'i32');
        const size      = b.addLocal('size', 'i32');
        const flags     = b.addLocal('flags', 'i32');
        const next      = b.addLocal('next', 'i32');
        const nextFlags = b.addLocal('nextFlags', 'i32');
        const nextSize  = b.addLocal('nextSize', 'i32');
        const prevSize  = b.addLocal('prevSize', 'i32');
        const prevHdr   = b.addLocal('prevHdr', 'i32');
        const prevFlags = b.addLocal('prevFlags', 'i32');

        b.getLocal(p); b.i32Const(0); b.i32LeS();
        b.if_('void'); b.return_(); b.end();

        b.getLocal(p); b.i32Const(HEADER_BYTES); b.i32Sub(); b.setLocal(header);

        b.getLocal(header); b.i32Load(4, 2); b.setLocal(flags);
        b.getLocal(flags); b.i32Eqz();
        b.if_('void'); b.return_(); b.end();

        b.getLocal(header); b.i32Load(0, 2); b.setLocal(size);

        b.block('void', 'fw_done');
        b.loop('void', 'fw_loop');
            b.getLocal(header); b.i32Const(OVERHEAD); b.i32Add();
            b.getLocal(size);   b.i32Add(); b.setLocal(next);
            b.getLocal(next); b.globalGet(G_TOP); b.i32GeU();
            b.brIfTo('fw_done');
            b.getLocal(next); b.i32Load(4, 2); b.setLocal(nextFlags);
            b.getLocal(nextFlags); b.i32Eqz(); b.i32Eqz();
            b.brIfTo('fw_done');
            b.getLocal(next); b.i32Load(0, 2); b.setLocal(nextSize);
            b.getLocal(size); b.i32Const(OVERHEAD); b.i32Add();
            b.getLocal(nextSize); b.i32Add(); b.setLocal(size);
            b.brTo('fw_loop');
        b.end();
        b.end();

        b.block('void', 'bw_done');
        b.loop('void', 'bw_loop');
            b.getLocal(header); b.globalGet(G_START); b.i32LeU();
            b.brIfTo('bw_done');
            b.getLocal(header); b.i32Const(FOOTER_BYTES); b.i32Sub();
            b.i32Load(0, 2);
            b.setLocal(prevSize);
            b.getLocal(header); b.i32Const(OVERHEAD); b.i32Sub();
            b.getLocal(prevSize); b.i32Sub(); b.setLocal(prevHdr);
            b.getLocal(prevHdr); b.globalGet(G_START); b.i32LtU();
            b.brIfTo('bw_done');
            b.getLocal(prevHdr); b.i32Load(4, 2); b.setLocal(prevFlags);
            b.getLocal(prevFlags); b.i32Eqz(); b.i32Eqz();
            b.brIfTo('bw_done');
            b.getLocal(size); b.i32Const(OVERHEAD); b.i32Add();
            b.getLocal(prevSize); b.i32Add(); b.setLocal(size);
            b.getLocal(prevHdr); b.setLocal(header);
            b.brTo('bw_loop');
        b.end();
        b.end();

        b.getLocal(header); b.getLocal(size); b.i32Store(0, 2);
        b.getLocal(header); b.i32Const(0);    b.i32Store(4, 2);
        b.getLocal(header); b.i32Const(HEADER_BYTES); b.i32Add();
        b.getLocal(size);   b.i32Add();
        b.getLocal(size);   b.i32Store(0, 2);
        b.return_();
    }, ['p']);

    return {
        malloc: MALLOC,
        free: FREE,
        heapStart: G_START,
        heapTop: G_TOP,
        heapLimit: G_LIMIT,
    };
}

// ─────────────────────────────────────────────────────────────
//  __str_eq(a, b) -> i32  (1 si iguales por contenido)
// ─────────────────────────────────────────────────────────────
export function injectLocalArena(
    mod: ModuleBuilder,
    arenaStart: number,
): { arenaTop: string } {
    const TOP = '__larena_top';
    mod.addGlobal(TOP, 'i32', true, arenaStart);
    return { arenaTop: TOP };
}

// ─────────────────────────────────────────────────────────────
//  __read_line() -> i32  (string ptr)
//  Lee una línea de stdin vía wasi_fd_read. Descarta \n y \r finales.
//  El resultado es un string con prefijo de longitud en el heap.
// ─────────────────────────────────────────────────────────────
