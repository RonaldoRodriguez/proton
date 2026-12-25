// Runtime helpers injected into the generated WebAssembly module.

import { ModuleBuilder } from '../compiler.ts';

export function injectStringRuntime(mod: ModuleBuilder): { strEq: string } {
    const STR_EQ = '__str_eq';
    mod.addFunction(STR_EQ, ['i32', 'i32'], 'i32', (b) => {
        const a     = 0;
        const bb    = 1;
        const lenA  = b.addLocal('lenA', 'i32');
        const lenB  = b.addLocal('lenB', 'i32');
        const iLoc  = b.addLocal('i', 'i32');

        b.getLocal(a);  b.i32Const(4); b.i32Sub(); b.i32Load(0, 2); b.setLocal(lenA);
        b.getLocal(bb); b.i32Const(4); b.i32Sub(); b.i32Load(0, 2); b.setLocal(lenB);

        b.getLocal(lenA); b.getLocal(lenB); b.i32Ne();
        b.if_('void'); b.i32Const(0); b.return_(); b.end();

        b.i32Const(0); b.setLocal(iLoc);
        b.block('void', 'eq_end');
        b.loop('void', 'eq_top');
            b.getLocal(iLoc); b.getLocal(lenA); b.i32GeU();
            b.brIfTo('eq_end');
            b.getLocal(a);  b.getLocal(iLoc); b.i32Add(); b.i32Load8U(0, 0);
            b.getLocal(bb); b.getLocal(iLoc); b.i32Add(); b.i32Load8U(0, 0);
            b.i32Ne();
            b.if_('void'); b.i32Const(0); b.return_(); b.end();
            b.getLocal(iLoc); b.i32Const(1); b.i32Add(); b.setLocal(iLoc);
            b.brTo('eq_top');
        b.end();
        b.end();
        b.i32Const(1);
    }, ['a', 'b']);
    return { strEq: STR_EQ };
}

// ─────────────────────────────────────────────────────────────
//  __wasi_write_buf(ptr, len) -> void
// ─────────────────────────────────────────────────────────────
export function injectIntToString(mod: ModuleBuilder, bufOffset: number): { i32ToStr: string } {
    const FN = '__i32_to_string';
    const REV = bufOffset + 16;

    mod.addFunction(FN, ['i32'], 'i32', (b) => {
        const v     = 0;
        const neg   = b.addLocal('neg', 'i32');
        const i     = b.addLocal('i', 'i32');
        const j     = b.addLocal('j', 'i32');
        const digit = b.addLocal('digit', 'i32');

        b.getLocal(v); b.i32Eqz();
        b.if_('void');
            b.i32Const(bufOffset); b.i32Const(48); b.i32Store8(0, 0);
            b.i32Const(1); b.return_();
        b.end();

        b.getLocal(v); b.i32Const(0); b.i32LtS();
        b.setLocal(neg);

        b.getLocal(neg);
        b.if_('void');
            b.i32Const(0); b.getLocal(v); b.i32Sub(); b.setLocal(v);
        b.end();

        b.i32Const(0); b.setLocal(i);
        b.block('void', 'i32digits_done');
        b.loop('void', 'i32digits_loop');
            b.getLocal(v); b.i32Eqz(); b.brIfTo('i32digits_done');
            b.i32Const(48);
            b.getLocal(v); b.i32Const(10); b.i32RemU();
            b.i32Add();
            b.setLocal(digit);
            b.i32Const(REV); b.getLocal(i); b.i32Add();
            b.getLocal(digit); b.i32Store8(0, 0);
            b.getLocal(v); b.i32Const(10); b.i32DivU(); b.setLocal(v);
            b.getLocal(i); b.i32Const(1); b.i32Add(); b.setLocal(i);
            b.brTo('i32digits_loop');
        b.end();
        b.end();

        b.getLocal(neg);
        b.if_('void');
            b.i32Const(REV); b.getLocal(i); b.i32Add();
            b.i32Const(45); b.i32Store8(0, 0);
            b.getLocal(i); b.i32Const(1); b.i32Add(); b.setLocal(i);
        b.end();

        b.i32Const(0); b.setLocal(j);
        b.block('void', 'i32rev_done');
        b.loop('void', 'i32rev_loop');
            b.getLocal(j); b.getLocal(i); b.i32GeU(); b.brIfTo('i32rev_done');
            b.i32Const(bufOffset); b.getLocal(j); b.i32Add();
            b.i32Const(REV);
            b.getLocal(i); b.i32Const(1); b.i32Sub(); b.getLocal(j); b.i32Sub();
            b.i32Add();
            b.i32Load8U(0, 0); b.i32Store8(0, 0);
            b.getLocal(j); b.i32Const(1); b.i32Add(); b.setLocal(j);
            b.brTo('i32rev_loop');
        b.end();
        b.end();
        b.getLocal(i);
    }, ['value']);

    return { i32ToStr: FN };
}

// ─────────────────────────────────────────────────────────────
//  __f64_to_string(value: f64) -> len    ("N.MM")
// ─────────────────────────────────────────────────────────────
export function injectFloatToString(mod: ModuleBuilder, bufOffset: number): { f64ToStr: string } {
    const FN = '__f64_to_string';

    mod.addFunction(FN, ['f64'], 'i32', (b) => {
        const negL      = b.addLocal('neg', 'i32');
        const intPartL  = b.addLocal('intPart', 'i32');
        const fracPartL = b.addLocal('fracPart', 'i32');
        const lenL      = b.addLocal('len', 'i32');
        const posL      = b.addLocal('pos', 'i32');

        b.getLocal(0); b.f64Const(0.0); b.f64Lt();
        b.setLocal(negL);
        b.getLocal(negL);
        b.if_('void');
            b.getLocal(0); b.f64Neg(); b.setLocal(0);
        b.end();

        b.getLocal(0); b.f64Trunc(); b.i32TruncF64S();
        b.setLocal(intPartL);

        b.getLocal(0);
        b.getLocal(0); b.f64Trunc();
        b.f64Sub();
        b.f64Const(100.0); b.f64Mul();
        b.f64Const(0.5);   b.f64Add();
        b.i32TruncF64S();
        b.setLocal(fracPartL);

        b.getLocal(fracPartL); b.i32Const(100); b.i32GeS();
        b.if_('void');
            b.getLocal(intPartL); b.i32Const(1); b.i32Add(); b.setLocal(intPartL);
            b.i32Const(0); b.setLocal(fracPartL);
        b.end();

        b.getLocal(intPartL);
        b.callByName('__i32_to_string');
        b.setLocal(lenL);

        b.i32Const(bufOffset); b.getLocal(lenL); b.i32Add();
        b.i32Const(46); b.i32Store8(0, 0);
        b.getLocal(lenL); b.i32Const(1); b.i32Add(); b.setLocal(lenL);

        b.i32Const(bufOffset); b.getLocal(lenL); b.i32Add();
        b.getLocal(fracPartL); b.i32Const(10); b.i32DivU();
        b.i32Const(48); b.i32Add();
        b.i32Store8(0, 0);
        b.getLocal(lenL); b.i32Const(1); b.i32Add(); b.setLocal(lenL);

        b.i32Const(bufOffset); b.getLocal(lenL); b.i32Add();
        b.getLocal(fracPartL); b.i32Const(10); b.i32RemU();
        b.i32Const(48); b.i32Add();
        b.i32Store8(0, 0);
        b.getLocal(lenL); b.i32Const(1); b.i32Add(); b.setLocal(lenL);

        b.getLocal(negL);
        b.if_('void');
            b.getLocal(lenL); b.setLocal(posL);
            b.block('void', 'f64shift_end');
            b.loop('void', 'f64shift_loop');
                b.getLocal(posL); b.i32Eqz(); b.brIfTo('f64shift_end');
                b.i32Const(bufOffset); b.getLocal(posL); b.i32Add();
                b.i32Const(bufOffset); b.getLocal(posL); b.i32Const(1); b.i32Sub(); b.i32Add();
                b.i32Load8U(0, 0); b.i32Store8(0, 0);
                b.getLocal(posL); b.i32Const(1); b.i32Sub(); b.setLocal(posL);
                b.brTo('f64shift_loop');
            b.end();
            b.end();
            b.i32Const(bufOffset); b.i32Const(45); b.i32Store8(0, 0);
            b.getLocal(lenL); b.i32Const(1); b.i32Add(); b.setLocal(lenL);
        b.end();

        b.getLocal(lenL);
    }, ['value']);

    return { f64ToStr: FN };
}

// ─────────────────────────────────────────────────────────────
//  __i64_to_string(value: i64) -> len   (signed)
// ─────────────────────────────────────────────────────────────
export function injectI64ToString(mod: ModuleBuilder, bufOffset: number, revOffset: number): { i64ToStr: string } {
    const FN = '__i64_to_string';

    mod.addFunction(FN, ['i64'], 'i32', (b) => {
        const v     = 0;
        const neg   = b.addLocal('neg', 'i32');
        const i     = b.addLocal('i', 'i32');
        const j     = b.addLocal('j', 'i32');
        const digit = b.addLocal('digit', 'i32');

        b.getLocal(v); b.i64Eqz();
        b.if_('void');
            b.i32Const(bufOffset); b.i32Const(48); b.i32Store8(0, 0);
            b.i32Const(1); b.return_();
        b.end();

        b.getLocal(v); b.i64Const(0); b.i64LtS();
        b.setLocal(neg);

        b.getLocal(neg);
        b.if_('void');
            b.i64Const(0); b.getLocal(v); b.i64Sub(); b.setLocal(v);
        b.end();

        b.i32Const(0); b.setLocal(i);
        b.block('void', 'i64digits_done');
        b.loop('void', 'i64digits_loop');
            b.getLocal(v); b.i64Eqz(); b.brIfTo('i64digits_done');
            b.i32Const(48);
            b.getLocal(v); b.i64Const(10); b.i64RemU();
            b.i32WrapI64(); b.i32Add();
            b.setLocal(digit);
            b.i32Const(revOffset); b.getLocal(i); b.i32Add();
            b.getLocal(digit); b.i32Store8(0, 0);
            b.getLocal(v); b.i64Const(10); b.i64DivU(); b.setLocal(v);
            b.getLocal(i); b.i32Const(1); b.i32Add(); b.setLocal(i);
            b.brTo('i64digits_loop');
        b.end();
        b.end();

        b.getLocal(neg);
        b.if_('void');
            b.i32Const(revOffset); b.getLocal(i); b.i32Add();
            b.i32Const(45); b.i32Store8(0, 0);
            b.getLocal(i); b.i32Const(1); b.i32Add(); b.setLocal(i);
        b.end();

        b.i32Const(0); b.setLocal(j);
        b.block('void', 'i64rev_done');
        b.loop('void', 'i64rev_loop');
            b.getLocal(j); b.getLocal(i); b.i32GeU(); b.brIfTo('i64rev_done');
            b.i32Const(bufOffset); b.getLocal(j); b.i32Add();
            b.i32Const(revOffset);
            b.getLocal(i); b.i32Const(1); b.i32Sub(); b.getLocal(j); b.i32Sub();
            b.i32Add();
            b.i32Load8U(0, 0); b.i32Store8(0, 0);
            b.getLocal(j); b.i32Const(1); b.i32Add(); b.setLocal(j);
            b.brTo('i64rev_loop');
        b.end();
        b.end();
        b.getLocal(i);
    }, ['value']);

    return { i64ToStr: FN };
}

// ─────────────────────────────────────────────────────────────
//  __u64_to_string(value: i64) -> len   (unsigned)
// ─────────────────────────────────────────────────────────────
export function injectU64ToString(mod: ModuleBuilder, bufOffset: number, revOffset: number): { u64ToStr: string } {
    const FN = '__u64_to_string';

    mod.addFunction(FN, ['i64'], 'i32', (b) => {
        const v     = 0;
        const i     = b.addLocal('i', 'i32');
        const j     = b.addLocal('j', 'i32');
        const digit = b.addLocal('digit', 'i32');

        b.getLocal(v); b.i64Eqz();
        b.if_('void');
            b.i32Const(bufOffset); b.i32Const(48); b.i32Store8(0, 0);
            b.i32Const(1); b.return_();
        b.end();

        b.i32Const(0); b.setLocal(i);
        b.block('void', 'u64digits_done');
        b.loop('void', 'u64digits_loop');
            b.getLocal(v); b.i64Eqz(); b.brIfTo('u64digits_done');
            b.i32Const(48);
            b.getLocal(v); b.i64Const(10); b.i64RemU();
            b.i32WrapI64(); b.i32Add();
            b.setLocal(digit);
            b.i32Const(revOffset); b.getLocal(i); b.i32Add();
            b.getLocal(digit); b.i32Store8(0, 0);
            b.getLocal(v); b.i64Const(10); b.i64DivU(); b.setLocal(v);
            b.getLocal(i); b.i32Const(1); b.i32Add(); b.setLocal(i);
            b.brTo('u64digits_loop');
        b.end();
        b.end();

        b.i32Const(0); b.setLocal(j);
        b.block('void', 'u64rev_done');
        b.loop('void', 'u64rev_loop');
            b.getLocal(j); b.getLocal(i); b.i32GeU(); b.brIfTo('u64rev_done');
            b.i32Const(bufOffset); b.getLocal(j); b.i32Add();
            b.i32Const(revOffset);
            b.getLocal(i); b.i32Const(1); b.i32Sub(); b.getLocal(j); b.i32Sub();
            b.i32Add();
            b.i32Load8U(0, 0); b.i32Store8(0, 0);
            b.getLocal(j); b.i32Const(1); b.i32Add(); b.setLocal(j);
            b.brTo('u64rev_loop');
        b.end();
        b.end();
        b.getLocal(i);
    }, ['value']);

    return { u64ToStr: FN };
}

// ─────────────────────────────────────────────────────────────
//  Conversores numérico → heap-string (con prefijo de longitud)
//  Retornan i32 ptr al primer byte de data.
// ─────────────────────────────────────────────────────────────
export function injectHeapStringConv(
    mod: ModuleBuilder,
    bufOffset: number,
    i32ToStrName: string,
    f64ToStrName: string,
    i64ToStrName: string,
    u64ToStrName: string,
    mallocName: string,
): { i32ToHeap: string; f64ToHeap: string; i64ToHeap: string; u64ToHeap: string } {
    const I32H = '__i32_to_heap_string';
    const F64H = '__f64_to_heap_string';
    const I64H = '__i64_to_heap_string';
    const U64H = '__u64_to_heap_string';

    mod.addFunction(I32H, ['i32'], 'i32', (b) => {
        const lenL = b.addLocal('len', 'i32'), blockL = b.addLocal('block', 'i32'), iL = b.addLocal('i', 'i32');
        const topL = 'i32h_top', endL = 'i32h_end';
        b.getLocal(0); b.callByName(i32ToStrName); b.setLocal(lenL);
        b.getLocal(lenL); b.i32Const(4); b.i32Add(); b.callByName(mallocName); b.setLocal(blockL);
        b.getLocal(blockL); b.getLocal(lenL); b.i32Store(0, 2);
        b.i32Const(0); b.setLocal(iL);
        b.block('void', endL);
        b.loop('void', topL);
            b.getLocal(iL); b.getLocal(lenL); b.i32GeU(); b.brIfTo(endL);
            b.getLocal(blockL); b.i32Const(4); b.i32Add(); b.getLocal(iL); b.i32Add();
            b.i32Const(bufOffset); b.getLocal(iL); b.i32Add(); b.i32Load8U(0, 0);
            b.i32Store8(0, 0);
            b.getLocal(iL); b.i32Const(1); b.i32Add(); b.setLocal(iL);
            b.brTo(topL);
        b.end(); b.end();
        b.getLocal(blockL); b.i32Const(4); b.i32Add();
    }, ['value']);

    mod.addFunction(F64H, ['f64'], 'i32', (b) => {
        const lenL = b.addLocal('len', 'i32'), blockL = b.addLocal('block', 'i32'), iL = b.addLocal('i', 'i32');
        const topL = 'f64h_top', endL = 'f64h_end';
        b.getLocal(0); b.callByName(f64ToStrName); b.setLocal(lenL);
        b.getLocal(lenL); b.i32Const(4); b.i32Add(); b.callByName(mallocName); b.setLocal(blockL);
        b.getLocal(blockL); b.getLocal(lenL); b.i32Store(0, 2);
        b.i32Const(0); b.setLocal(iL);
        b.block('void', endL);
        b.loop('void', topL);
            b.getLocal(iL); b.getLocal(lenL); b.i32GeU(); b.brIfTo(endL);
            b.getLocal(blockL); b.i32Const(4); b.i32Add(); b.getLocal(iL); b.i32Add();
            b.i32Const(bufOffset); b.getLocal(iL); b.i32Add(); b.i32Load8U(0, 0);
            b.i32Store8(0, 0);
            b.getLocal(iL); b.i32Const(1); b.i32Add(); b.setLocal(iL);
            b.brTo(topL);
        b.end(); b.end();
        b.getLocal(blockL); b.i32Const(4); b.i32Add();
    }, ['value']);

    mod.addFunction(I64H, ['i64'], 'i32', (b) => {
        const lenL = b.addLocal('len', 'i32'), blockL = b.addLocal('block', 'i32'), iL = b.addLocal('i', 'i32');
        const topL = 'i64h_top', endL = 'i64h_end';
        b.getLocal(0); b.callByName(i64ToStrName); b.setLocal(lenL);
        b.getLocal(lenL); b.i32Const(4); b.i32Add(); b.callByName(mallocName); b.setLocal(blockL);
        b.getLocal(blockL); b.getLocal(lenL); b.i32Store(0, 2);
        b.i32Const(0); b.setLocal(iL);
        b.block('void', endL);
        b.loop('void', topL);
            b.getLocal(iL); b.getLocal(lenL); b.i32GeU(); b.brIfTo(endL);
            b.getLocal(blockL); b.i32Const(4); b.i32Add(); b.getLocal(iL); b.i32Add();
            b.i32Const(bufOffset); b.getLocal(iL); b.i32Add(); b.i32Load8U(0, 0);
            b.i32Store8(0, 0);
            b.getLocal(iL); b.i32Const(1); b.i32Add(); b.setLocal(iL);
            b.brTo(topL);
        b.end(); b.end();
        b.getLocal(blockL); b.i32Const(4); b.i32Add();
    }, ['value']);

    mod.addFunction(U64H, ['i64'], 'i32', (b) => {
        const lenL = b.addLocal('len', 'i32'), blockL = b.addLocal('block', 'i32'), iL = b.addLocal('i', 'i32');
        const topL = 'u64h_top', endL = 'u64h_end';
        b.getLocal(0); b.callByName(u64ToStrName); b.setLocal(lenL);
        b.getLocal(lenL); b.i32Const(4); b.i32Add(); b.callByName(mallocName); b.setLocal(blockL);
        b.getLocal(blockL); b.getLocal(lenL); b.i32Store(0, 2);
        b.i32Const(0); b.setLocal(iL);
        b.block('void', endL);
        b.loop('void', topL);
            b.getLocal(iL); b.getLocal(lenL); b.i32GeU(); b.brIfTo(endL);
            b.getLocal(blockL); b.i32Const(4); b.i32Add(); b.getLocal(iL); b.i32Add();
            b.i32Const(bufOffset); b.getLocal(iL); b.i32Add(); b.i32Load8U(0, 0);
            b.i32Store8(0, 0);
            b.getLocal(iL); b.i32Const(1); b.i32Add(); b.setLocal(iL);
            b.brTo(topL);
        b.end(); b.end();
        b.getLocal(blockL); b.i32Const(4); b.i32Add();
    }, ['value']);

    return { i32ToHeap: I32H, f64ToHeap: F64H, i64ToHeap: I64H, u64ToHeap: U64H };
}

// ─────────────────────────────────────────────────────────────
//  __larena_top : arena de objetos locales
//  Región [arenaStart, ...) reservada por el caller.
// ─────────────────────────────────────────────────────────────
