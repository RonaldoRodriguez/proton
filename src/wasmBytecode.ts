import { SIMD_CONST_SUBOP, SIMD_LANE, SIMD_MEMARG, SIMD_MEMARG_LANE, SIMD_NOIMM, SIMD_SHUFFLE_SUBOP, simdNaturalAlign, simdNaturalAlignLane } from './wasmSimd.ts';
import type { IRInstruction, ValueType } from './compiler.ts';

export const OP = {
    UNREACHABLE: 0x00, NOP: 0x01,
    BLOCK: 0x02, LOOP: 0x03, IF: 0x04, ELSE: 0x05, END: 0x0B,
    BR: 0x0C, BR_IF: 0x0D, BR_TABLE: 0x0E,
    RETURN: 0x0F, CALL: 0x10, CALL_INDIRECT: 0x11, CALL_REF: 0x14, RETURN_CALL_REF: 0x15,
    DROP: 0x1A, SELECT: 0x1B, SELECT_T: 0x1C,
    LOCAL_GET: 0x20, LOCAL_SET: 0x21, LOCAL_TEE: 0x22,
    GLOBAL_GET: 0x23, GLOBAL_SET: 0x24,
    TABLE_GET: 0x25, TABLE_SET: 0x26,
    I32_LOAD: 0x28, I64_LOAD: 0x29, F32_LOAD: 0x2A, F64_LOAD: 0x2B,
    I32_LOAD8_S: 0x2C, I32_LOAD8_U: 0x2D,
    I32_LOAD16_S: 0x2E, I32_LOAD16_U: 0x2F,
    I64_LOAD8_S: 0x30, I64_LOAD8_U: 0x31,
    I64_LOAD16_S: 0x32, I64_LOAD16_U: 0x33,
    I64_LOAD32_S: 0x34, I64_LOAD32_U: 0x35,
    I32_STORE: 0x36, I64_STORE: 0x37, F32_STORE: 0x38, F64_STORE: 0x39,
    I32_STORE8: 0x3A, I32_STORE16: 0x3B,
    I64_STORE8: 0x3C, I64_STORE16: 0x3D, I64_STORE32: 0x3E,
    MEMORY_SIZE: 0x3F, MEMORY_GROW: 0x40,
    I32_CONST: 0x41, I64_CONST: 0x42, F32_CONST: 0x43, F64_CONST: 0x44,
    I32_EQZ: 0x45, I64_EQZ: 0x50,
    I32_EQ: 0x46, I32_NE: 0x47,
    I32_LT_S: 0x48, I32_LT_U: 0x49,
    I32_GT_S: 0x4A, I32_GT_U: 0x4B,
    I32_LE_S: 0x4C, I32_LE_U: 0x4D,
    I32_GE_S: 0x4E, I32_GE_U: 0x4F,
    I64_EQ: 0x51, I64_NE: 0x52,
    I64_LT_S: 0x53, I64_LT_U: 0x54,
    I64_GT_S: 0x55, I64_GT_U: 0x56,
    I64_LE_S: 0x57, I64_LE_U: 0x58,
    I64_GE_S: 0x59, I64_GE_U: 0x5A,
    F32_EQ: 0x5B, F32_NE: 0x5C,
    F32_LT: 0x5D, F32_GT: 0x5E,
    F32_LE: 0x5F, F32_GE: 0x60,
    F64_EQ: 0x61, F64_NE: 0x62,
    F64_LT: 0x63, F64_GT: 0x64,
    F64_LE: 0x65, F64_GE: 0x66,
    I32_CLZ: 0x67, I32_CTZ: 0x68, I32_POPCNT: 0x69,
    I32_ADD: 0x6A, I32_SUB: 0x6B, I32_MUL: 0x6C,
    I32_DIV_S: 0x6D, I32_DIV_U: 0x6E,
    I32_REM_S: 0x6F, I32_REM_U: 0x70,
    I32_AND: 0x71, I32_OR: 0x72, I32_XOR: 0x73,
    I32_SHL: 0x74, I32_SHR_S: 0x75, I32_SHR_U: 0x76,
    I32_ROTL: 0x77, I32_ROTR: 0x78,
    I64_CLZ: 0x79, I64_CTZ: 0x7A, I64_POPCNT: 0x7B,
    I64_ADD: 0x7C, I64_SUB: 0x7D, I64_MUL: 0x7E,
    I64_DIV_S: 0x7F, I64_DIV_U: 0x80,
    I64_REM_S: 0x81, I64_REM_U: 0x82,
    I64_AND: 0x83, I64_OR: 0x84, I64_XOR: 0x85,
    I64_SHL: 0x86, I64_SHR_S: 0x87, I64_SHR_U: 0x88,
    I64_ROTL: 0x89, I64_ROTR: 0x8A,
    F32_ABS: 0x8B, F32_NEG: 0x8C,
    F32_CEIL: 0x8D, F32_FLOOR: 0x8E,
    F32_TRUNC: 0x8F, F32_NEAREST: 0x90,
    F32_SQRT: 0x91,
    F32_ADD: 0x92, F32_SUB: 0x93, F32_MUL: 0x94, F32_DIV: 0x95,
    F32_MIN: 0x96, F32_MAX: 0x97, F32_COPYSIGN: 0x98,
    F64_ABS: 0x99, F64_NEG: 0x9A,
    F64_CEIL: 0x9B, F64_FLOOR: 0x9C,
    F64_TRUNC: 0x9D, F64_NEAREST: 0x9E,
    F64_SQRT: 0x9F,
    F64_ADD: 0xA0, F64_SUB: 0xA1, F64_MUL: 0xA2, F64_DIV: 0xA3,
    F64_MIN: 0xA4, F64_MAX: 0xA5, F64_COPYSIGN: 0xA6,
    I32_WRAP_I64: 0xA7,
    I32_TRUNC_F32_S: 0xA8, I32_TRUNC_F32_U: 0xA9,
    I32_TRUNC_F64_S: 0xAA, I32_TRUNC_F64_U: 0xAB,
    I64_EXTEND_I32_S: 0xAC, I64_EXTEND_I32_U: 0xAD,
    I64_TRUNC_F32_S: 0xAE, I64_TRUNC_F32_U: 0xAF,
    I64_TRUNC_F64_S: 0xB0, I64_TRUNC_F64_U: 0xB1,
    F32_CONVERT_I32_S: 0xB2, F32_CONVERT_I32_U: 0xB3,
    F32_CONVERT_I64_S: 0xB4, F32_CONVERT_I64_U: 0xB5,
    F32_DEMOTE_F64: 0xB6,
    F64_CONVERT_I32_S: 0xB7, F64_CONVERT_I32_U: 0xB8,
    F64_CONVERT_I64_S: 0xB9, F64_CONVERT_I64_U: 0xBA,
    F64_PROMOTE_F32: 0xBB,
    I32_REINTERPRET_F32: 0xBC,
    I64_REINTERPRET_F64: 0xBD,
    F32_REINTERPRET_I32: 0xBE,
    F64_REINTERPRET_I64: 0xBF,
    REF_NULL: 0xD0, REF_IS_NULL: 0xD1, REF_FUNC: 0xD2,

    MISC_PREFIX: 0xFC,
    SAT_I32_TRUNC_SAT_F32_S: 0x00, SAT_I32_TRUNC_SAT_F32_U: 0x01,
    SAT_I32_TRUNC_SAT_F64_S: 0x02, SAT_I32_TRUNC_SAT_F64_U: 0x03,
    SAT_I64_TRUNC_SAT_F32_S: 0x04, SAT_I64_TRUNC_SAT_F32_U: 0x05,
    SAT_I64_TRUNC_SAT_F64_S: 0x06, SAT_I64_TRUNC_SAT_F64_U: 0x07,
    MEMORY_INIT: 0x08, DATA_DROP: 0x09, MEMORY_COPY: 0x0A, MEMORY_FILL: 0x0B,
    TABLE_INIT: 0x0C, ELEM_DROP: 0x0D, TABLE_COPY: 0x0E,
    TABLE_GROW: 0x0F, TABLE_SIZE: 0x10, TABLE_FILL: 0x11,

    SIMD_PREFIX: 0xFD,
} as const;

export const opToType: Record<number, ValueType> = {
    0x7F: 'i32', 0x7E: 'i64', 0x7D: 'f32', 0x7C: 'f64',
    0x7B: 'v128',
    0x70: 'funcref', 0x6F: 'externref',
};

export function encodeLEB128(n: number): number[] {
    if (!Number.isFinite(n) || n < 0) throw new Error(`encodeLEB128: valor inválido ${n}`);
    let bytes: number[] = [];
    let value = n >>> 0;
    do {
        let byte = value & 0x7F;
        value >>>= 7;
        if (value !== 0) byte |= 0x80;
        bytes.push(byte);
    } while (value !== 0);
    return bytes;
}

export function encodeSignedLEB128(value: number | bigint): number[] {
    const bytes: number[] = [];
    if (typeof value === 'bigint') {
        let val = value;
        let more = true;
        while (more) {
            let byte = Number(val & 0x7Fn);
            val >>= 7n;
            if ((val === 0n && (byte & 0x40) === 0) || (val === -1n && (byte & 0x40) !== 0)) {
                more = false;
            } else {
                byte |= 0x80;
            }
            bytes.push(byte);
        }
    } else {
        let val = value | 0;
        let more = true;
        while (more) {
            let byte = val & 0x7F;
            val >>= 7;
            if ((val === 0 && (byte & 0x40) === 0) || (val === -1 && (byte & 0x40) !== 0)) {
                more = false;
            } else {
                byte |= 0x80;
            }
            bytes.push(byte);
        }
    }
    return bytes;
}

export function encodeName(str: string): number[] {
    const bytes = new TextEncoder().encode(str);
    return [...encodeLEB128(bytes.length), ...bytes];
}

export function typeToOp(t: ValueType): number {
    const map: Record<ValueType, number> = {
        i32: 0x7F, i64: 0x7E, f32: 0x7D, f64: 0x7C,
        v128: 0x7B,
        funcref: 0x70, externref: 0x6F,
    };
    if (!(t in map)) throw new Error(`Tipo no válido: ${t}`);
    return map[t];
}

export function refTypeToOp(t: 'funcref' | 'externref'): number {
    return t === 'funcref' ? 0x70 : 0x6F;
}

export function floatToBytes(value: number, bits: 32 | 64): number[] {
    const buf = new ArrayBuffer(bits / 8);
    const view = new DataView(buf);
    if (bits === 32) view.setFloat32(0, value, true);
    else view.setFloat64(0, value, true);
    return Array.from(new Uint8Array(buf));
}

export function toI32(value: number | bigint): number {
    if (value === undefined || value === null) {
        console.error('toI32 con valor inválido:', value);
        console.trace();
        throw new Error('toI32: valor inválido');
    }
    return Number(BigInt.asIntN(32, BigInt(value)));
}

export function toI64(value: number | bigint): bigint {
    if (value === undefined || value === null) {
        console.error('toI64 con valor inválido:', value);
        console.trace();
        throw new Error('toI64: valor inválido');
    }
    return BigInt.asIntN(64, BigInt(value));
}

// ─────────────────────────────────────────────────────────────────────────────

function naturalAlign(op: string): number {
    switch (op) {
        case 'I32_LOAD': case 'I32_STORE':
        case 'F32_LOAD': case 'F32_STORE':
        case 'I64_LOAD32_S': case 'I64_LOAD32_U': case 'I64_STORE32':
            return 2;
        case 'I64_LOAD': case 'I64_STORE':
        case 'F64_LOAD': case 'F64_STORE':
            return 3;
        case 'I32_LOAD16_S': case 'I32_LOAD16_U': case 'I32_STORE16':
        case 'I64_LOAD16_S': case 'I64_LOAD16_U': case 'I64_STORE16':
            return 1;
        default:
            return 0;
    }
}

export function emitirBytecode(ir: IRInstruction[]): number[] {
    const bytes: number[] = [];
    for (const instr of ir) {
        switch (instr.op) {
            case 'UNREACHABLE': bytes.push(OP.UNREACHABLE); break;
            case 'NOP': bytes.push(OP.NOP); break;
            case 'BLOCK': case 'LOOP': case 'IF': {
                const op = instr.op === 'BLOCK' ? OP.BLOCK : instr.op === 'LOOP' ? OP.LOOP : OP.IF;
                bytes.push(op);
                const bt = instr.blocktype;
                if (bt === 0x40 || bt === 0x7F || bt === 0x7E || bt === 0x7D || bt === 0x7C || bt === 0x7B || bt === 0x70 || bt === 0x6F) {
                    bytes.push(bt);
                } else {
                    bytes.push(...encodeSignedLEB128(bt));
                }
                break;
            }
            case 'ELSE': bytes.push(OP.ELSE); break;
            case 'END': bytes.push(OP.END); break;
            case 'BR': bytes.push(OP.BR, ...encodeLEB128(instr.depth)); break;
            case 'BR_IF': bytes.push(OP.BR_IF, ...encodeLEB128(instr.depth)); break;
            case 'BR_TABLE':
                bytes.push(OP.BR_TABLE);
                bytes.push(...encodeLEB128(instr.labels.length));
                for (const label of instr.labels) bytes.push(...encodeLEB128(label));
                bytes.push(...encodeLEB128(instr.default));
                break;
            case 'RETURN': bytes.push(OP.RETURN); break;
            case 'CALL': bytes.push(OP.CALL, ...encodeLEB128(instr.index)); break;
            case 'CALL_INDIRECT': bytes.push(OP.CALL_INDIRECT, ...encodeLEB128(instr.typeIdx), 0x00); break;
            case 'CALL_REF': bytes.push(OP.CALL_REF, ...encodeLEB128(instr.typeIdx)); break;
            case 'RETURN_CALL_REF': bytes.push(OP.RETURN_CALL_REF, ...encodeLEB128(instr.typeIdx)); break;
            case 'DROP': bytes.push(OP.DROP); break;
            case 'SELECT': bytes.push(OP.SELECT); break;
            case 'SELECT_T': {
                bytes.push(OP.SELECT_T, ...encodeLEB128(instr.types.length));
                for (const t of instr.types) bytes.push(typeToOp(t));
                break;
            }
            case 'LOCAL_GET': bytes.push(OP.LOCAL_GET, ...encodeLEB128(instr.index)); break;
            case 'LOCAL_SET': bytes.push(OP.LOCAL_SET, ...encodeLEB128(instr.index)); break;
            case 'LOCAL_TEE': bytes.push(OP.LOCAL_TEE, ...encodeLEB128(instr.index)); break;
            case 'GLOBAL_GET': bytes.push(OP.GLOBAL_GET, ...encodeLEB128(instr.index as number)); break;
            case 'GLOBAL_SET': bytes.push(OP.GLOBAL_SET, ...encodeLEB128(instr.index as number)); break;
            case 'TABLE_GET': bytes.push(OP.TABLE_GET, ...encodeLEB128(instr.tableIdx ?? 0)); break;
            case 'TABLE_SET': bytes.push(OP.TABLE_SET, ...encodeLEB128(instr.tableIdx ?? 0)); break;
            case 'TABLE_GROW': bytes.push(OP.MISC_PREFIX, OP.TABLE_GROW, ...encodeLEB128(instr.tableIdx ?? 0)); break;
            case 'TABLE_SIZE': bytes.push(OP.MISC_PREFIX, OP.TABLE_SIZE, ...encodeLEB128(instr.tableIdx ?? 0)); break;
            case 'TABLE_FILL': bytes.push(OP.MISC_PREFIX, OP.TABLE_FILL, ...encodeLEB128(instr.tableIdx ?? 0)); break;
            case 'TABLE_COPY': bytes.push(OP.MISC_PREFIX, OP.TABLE_COPY, ...encodeLEB128(instr.dstIdx), ...encodeLEB128(instr.srcIdx)); break;
            case 'TABLE_INIT': bytes.push(OP.MISC_PREFIX, OP.TABLE_INIT, ...encodeLEB128(instr.tableIdx), ...encodeLEB128(instr.elemIdx)); break;
            case 'ELEM_DROP': bytes.push(OP.MISC_PREFIX, OP.ELEM_DROP, ...encodeLEB128(instr.elemIdx)); break;
            case 'MEMORY_INIT': bytes.push(OP.MISC_PREFIX, OP.MEMORY_INIT, ...encodeLEB128(instr.dataIdx), 0x00); break;
            case 'DATA_DROP': bytes.push(OP.MISC_PREFIX, OP.DATA_DROP, ...encodeLEB128(instr.dataIdx)); break;
            case 'MEMORY_FILL': bytes.push(OP.MISC_PREFIX, OP.MEMORY_FILL, 0x00); break;
            case 'MEMORY_COPY': bytes.push(OP.MISC_PREFIX, OP.MEMORY_COPY, 0x00, 0x00); break;

            // ─── SIMD ────────────────────────────────────────────────────
            case 'SIMD_NOIMM': {
                const sub = SIMD_NOIMM[instr.name];
                if (sub === undefined) throw new Error(`SIMD_NOIMM desconocido: ${instr.name}`);
                bytes.push(OP.SIMD_PREFIX, ...encodeLEB128(sub));
                break;
            }
            case 'SIMD_MEMARG': {
                const sub = SIMD_MEMARG[instr.name];
                if (sub === undefined) throw new Error(`SIMD_MEMARG desconocido: ${instr.name}`);
                const align = ((instr.align !== undefined && instr.align !== 0) ? instr.align : simdNaturalAlign(instr.name));
                bytes.push(OP.SIMD_PREFIX, ...encodeLEB128(sub),
                           ...encodeLEB128(align),
                           ...encodeLEB128(instr.offset ?? 0));
                break;
            }
            case 'SIMD_MEMARG_LANE': {
                const sub = SIMD_MEMARG_LANE[instr.name];
                if (sub === undefined) throw new Error(`SIMD_MEMARG_LANE desconocido: ${instr.name}`);
                const align = ((instr.align !== undefined && instr.align !== 0) ? instr.align : simdNaturalAlignLane(instr.name));
                bytes.push(OP.SIMD_PREFIX, ...encodeLEB128(sub),
                           ...encodeLEB128(align),
                           ...encodeLEB128(instr.offset ?? 0),
                           instr.lane);
                break;
            }
            case 'SIMD_LANE': {
                const sub = SIMD_LANE[instr.name];
                if (sub === undefined) throw new Error(`SIMD_LANE desconocido: ${instr.name}`);
                bytes.push(OP.SIMD_PREFIX, ...encodeLEB128(sub), instr.lane);
                break;
            }
            case 'SIMD_CONST':
                bytes.push(OP.SIMD_PREFIX, ...encodeLEB128(SIMD_CONST_SUBOP), ...instr.bytes);
                break;
            case 'SIMD_SHUFFLE':
                bytes.push(OP.SIMD_PREFIX, ...encodeLEB128(SIMD_SHUFFLE_SUBOP), ...instr.lanes);
                break;

            case 'I32_LOAD': case 'I64_LOAD': case 'F32_LOAD': case 'F64_LOAD':
            case 'I32_LOAD8_S': case 'I32_LOAD8_U': case 'I32_LOAD16_S': case 'I32_LOAD16_U':
            case 'I64_LOAD8_S': case 'I64_LOAD8_U': case 'I64_LOAD16_S': case 'I64_LOAD16_U':
            case 'I64_LOAD32_S': case 'I64_LOAD32_U':
            case 'I32_STORE': case 'I64_STORE': case 'F32_STORE': case 'F64_STORE':
            case 'I32_STORE8': case 'I32_STORE16':
            case 'I64_STORE8': case 'I64_STORE16': case 'I64_STORE32': {
                const opName = instr.op as string;
                const opcode = (OP as any)[opName] as number;
                const align = ((instr as any).align !== undefined && (instr as any).align !== 0)
                    ? (instr as any).align
                    : naturalAlign(opName);
                bytes.push(opcode, ...encodeLEB128(align), ...encodeLEB128((instr as any).offset ?? 0));
                break;
            }

            case 'MEMORY_SIZE': bytes.push(OP.MEMORY_SIZE, 0x00); break;
            case 'MEMORY_GROW': bytes.push(OP.MEMORY_GROW, 0x00); break;
            case 'FUNCTION_INDEX_BY_NAME':
                throw new Error('FUNCTION_INDEX_BY_NAME debe ser resuelto antes de emitir bytecode');
            case 'ENV_ADDR_BY_NAME':
                throw new Error('ENV_ADDR_BY_NAME debe ser resuelto antes de emitir bytecode');
            case 'I32_CONST': bytes.push(OP.I32_CONST, ...encodeSignedLEB128(toI32(instr.val))); break;
            case 'I64_CONST': bytes.push(OP.I64_CONST, ...encodeSignedLEB128(toI64(instr.val))); break;
            case 'F32_CONST': bytes.push(OP.F32_CONST, ...floatToBytes(instr.val, 32)); break;
            case 'F64_CONST': bytes.push(OP.F64_CONST, ...floatToBytes(instr.val, 64)); break;
            case 'I32_DATA_CONST': bytes.push(OP.I32_CONST, ...encodeSignedLEB128(toI32(instr.val))); break;

            case 'I32_CLZ': bytes.push(OP.I32_CLZ); break;
            case 'I32_CTZ': bytes.push(OP.I32_CTZ); break;
            case 'I32_POPCNT': bytes.push(OP.I32_POPCNT); break;
            case 'I64_CLZ': bytes.push(OP.I64_CLZ); break;
            case 'I64_CTZ': bytes.push(OP.I64_CTZ); break;
            case 'I64_POPCNT': bytes.push(OP.I64_POPCNT); break;
            case 'I32_ROTL': bytes.push(OP.I32_ROTL); break;
            case 'I32_ROTR': bytes.push(OP.I32_ROTR); break;
            case 'I64_ROTL': bytes.push(OP.I64_ROTL); break;
            case 'I64_ROTR': bytes.push(OP.I64_ROTR); break;
            case 'I32_EQZ': bytes.push(OP.I32_EQZ); break;
            case 'I64_EQZ': bytes.push(OP.I64_EQZ); break;
            case 'I32_EQ': bytes.push(OP.I32_EQ); break;
            case 'I32_NE': bytes.push(OP.I32_NE); break;
            case 'I32_LT_S': bytes.push(OP.I32_LT_S); break;
            case 'I32_LT_U': bytes.push(OP.I32_LT_U); break;
            case 'I32_GT_S': bytes.push(OP.I32_GT_S); break;
            case 'I32_GT_U': bytes.push(OP.I32_GT_U); break;
            case 'I32_LE_S': bytes.push(OP.I32_LE_S); break;
            case 'I32_LE_U': bytes.push(OP.I32_LE_U); break;
            case 'I32_GE_S': bytes.push(OP.I32_GE_S); break;
            case 'I32_GE_U': bytes.push(OP.I32_GE_U); break;
            case 'I32_ADD': bytes.push(OP.I32_ADD); break;
            case 'I32_SUB': bytes.push(OP.I32_SUB); break;
            case 'I32_MUL': bytes.push(OP.I32_MUL); break;
            case 'I32_DIV_S': bytes.push(OP.I32_DIV_S); break;
            case 'I32_DIV_U': bytes.push(OP.I32_DIV_U); break;
            case 'I32_REM_S': bytes.push(OP.I32_REM_S); break;
            case 'I32_REM_U': bytes.push(OP.I32_REM_U); break;
            case 'I32_AND': bytes.push(OP.I32_AND); break;
            case 'I32_OR': bytes.push(OP.I32_OR); break;
            case 'I32_XOR': bytes.push(OP.I32_XOR); break;
            case 'I32_SHL': bytes.push(OP.I32_SHL); break;
            case 'I32_SHR_S': bytes.push(OP.I32_SHR_S); break;
            case 'I32_SHR_U': bytes.push(OP.I32_SHR_U); break;
            case 'I64_EQ': bytes.push(OP.I64_EQ); break;
            case 'I64_NE': bytes.push(OP.I64_NE); break;
            case 'I64_LT_S': bytes.push(OP.I64_LT_S); break;
            case 'I64_LT_U': bytes.push(OP.I64_LT_U); break;
            case 'I64_GT_S': bytes.push(OP.I64_GT_S); break;
            case 'I64_GT_U': bytes.push(OP.I64_GT_U); break;
            case 'I64_LE_S': bytes.push(OP.I64_LE_S); break;
            case 'I64_LE_U': bytes.push(OP.I64_LE_U); break;
            case 'I64_GE_S': bytes.push(OP.I64_GE_S); break;
            case 'I64_GE_U': bytes.push(OP.I64_GE_U); break;
            case 'I64_ADD': bytes.push(OP.I64_ADD); break;
            case 'I64_SUB': bytes.push(OP.I64_SUB); break;
            case 'I64_MUL': bytes.push(OP.I64_MUL); break;
            case 'I64_DIV_S': bytes.push(OP.I64_DIV_S); break;
            case 'I64_DIV_U': bytes.push(OP.I64_DIV_U); break;
            case 'I64_REM_S': bytes.push(OP.I64_REM_S); break;
            case 'I64_REM_U': bytes.push(OP.I64_REM_U); break;
            case 'I64_AND': bytes.push(OP.I64_AND); break;
            case 'I64_OR': bytes.push(OP.I64_OR); break;
            case 'I64_XOR': bytes.push(OP.I64_XOR); break;
            case 'I64_SHL': bytes.push(OP.I64_SHL); break;
            case 'I64_SHR_S': bytes.push(OP.I64_SHR_S); break;
            case 'I64_SHR_U': bytes.push(OP.I64_SHR_U); break;

            case 'F32_ABS': bytes.push(OP.F32_ABS); break;
            case 'F32_NEG': bytes.push(OP.F32_NEG); break;
            case 'F32_CEIL': bytes.push(OP.F32_CEIL); break;
            case 'F32_FLOOR': bytes.push(OP.F32_FLOOR); break;
            case 'F32_TRUNC': bytes.push(OP.F32_TRUNC); break;
            case 'F32_NEAREST': bytes.push(OP.F32_NEAREST); break;
            case 'F32_SQRT': bytes.push(OP.F32_SQRT); break;
            case 'F32_ADD': bytes.push(OP.F32_ADD); break;
            case 'F32_SUB': bytes.push(OP.F32_SUB); break;
            case 'F32_MUL': bytes.push(OP.F32_MUL); break;
            case 'F32_DIV': bytes.push(OP.F32_DIV); break;
            case 'F32_MIN': bytes.push(OP.F32_MIN); break;
            case 'F32_MAX': bytes.push(OP.F32_MAX); break;
            case 'F32_COPYSIGN': bytes.push(OP.F32_COPYSIGN); break;
            case 'F32_EQ': bytes.push(OP.F32_EQ); break;
            case 'F32_NE': bytes.push(OP.F32_NE); break;
            case 'F32_LT': bytes.push(OP.F32_LT); break;
            case 'F32_GT': bytes.push(OP.F32_GT); break;
            case 'F32_LE': bytes.push(OP.F32_LE); break;
            case 'F32_GE': bytes.push(OP.F32_GE); break;

            case 'F64_ABS': bytes.push(OP.F64_ABS); break;
            case 'F64_NEG': bytes.push(OP.F64_NEG); break;
            case 'F64_CEIL': bytes.push(OP.F64_CEIL); break;
            case 'F64_FLOOR': bytes.push(OP.F64_FLOOR); break;
            case 'F64_TRUNC': bytes.push(OP.F64_TRUNC); break;
            case 'F64_NEAREST': bytes.push(OP.F64_NEAREST); break;
            case 'F64_SQRT': bytes.push(OP.F64_SQRT); break;
            case 'F64_ADD': bytes.push(OP.F64_ADD); break;
            case 'F64_SUB': bytes.push(OP.F64_SUB); break;
            case 'F64_MUL': bytes.push(OP.F64_MUL); break;
            case 'F64_DIV': bytes.push(OP.F64_DIV); break;
            case 'F64_MIN': bytes.push(OP.F64_MIN); break;
            case 'F64_MAX': bytes.push(OP.F64_MAX); break;
            case 'F64_COPYSIGN': bytes.push(OP.F64_COPYSIGN); break;
            case 'F64_EQ': bytes.push(OP.F64_EQ); break;
            case 'F64_NE': bytes.push(OP.F64_NE); break;
            case 'F64_LT': bytes.push(OP.F64_LT); break;
            case 'F64_GT': bytes.push(OP.F64_GT); break;
            case 'F64_LE': bytes.push(OP.F64_LE); break;
            case 'F64_GE': bytes.push(OP.F64_GE); break;

            case 'I32_WRAP_I64': bytes.push(OP.I32_WRAP_I64); break;
            case 'I32_TRUNC_F32_S': bytes.push(OP.I32_TRUNC_F32_S); break;
            case 'I32_TRUNC_F32_U': bytes.push(OP.I32_TRUNC_F32_U); break;
            case 'I32_TRUNC_F64_S': bytes.push(OP.I32_TRUNC_F64_S); break;
            case 'I32_TRUNC_F64_U': bytes.push(OP.I32_TRUNC_F64_U); break;
            case 'I64_TRUNC_F32_S': bytes.push(OP.I64_TRUNC_F32_S); break;
            case 'I64_TRUNC_F32_U': bytes.push(OP.I64_TRUNC_F32_U); break;
            case 'I64_TRUNC_F64_S': bytes.push(OP.I64_TRUNC_F64_S); break;
            case 'I64_TRUNC_F64_U': bytes.push(OP.I64_TRUNC_F64_U); break;
            case 'F32_CONVERT_I32_S': bytes.push(OP.F32_CONVERT_I32_S); break;
            case 'F32_CONVERT_I32_U': bytes.push(OP.F32_CONVERT_I32_U); break;
            case 'F32_CONVERT_I64_S': bytes.push(OP.F32_CONVERT_I64_S); break;
            case 'F32_CONVERT_I64_U': bytes.push(OP.F32_CONVERT_I64_U); break;
            case 'F64_CONVERT_I32_S': bytes.push(OP.F64_CONVERT_I32_S); break;
            case 'F64_CONVERT_I32_U': bytes.push(OP.F64_CONVERT_I32_U); break;
            case 'F64_CONVERT_I64_S': bytes.push(OP.F64_CONVERT_I64_S); break;
            case 'F64_CONVERT_I64_U': bytes.push(OP.F64_CONVERT_I64_U); break;
            case 'F32_DEMOTE_F64': bytes.push(OP.F32_DEMOTE_F64); break;
            case 'F64_PROMOTE_F32': bytes.push(OP.F64_PROMOTE_F32); break;
            case 'I32_REINTERPRET_F32': bytes.push(OP.I32_REINTERPRET_F32); break;
            case 'I64_REINTERPRET_F64': bytes.push(OP.I64_REINTERPRET_F64); break;
            case 'F32_REINTERPRET_I32': bytes.push(OP.F32_REINTERPRET_I32); break;
            case 'F64_REINTERPRET_I64': bytes.push(OP.F64_REINTERPRET_I64); break;
            case 'I64_EXTEND_I32_S': bytes.push(OP.I64_EXTEND_I32_S); break;
            case 'I64_EXTEND_I32_U': bytes.push(OP.I64_EXTEND_I32_U); break;

            case 'I32_TRUNC_SAT_F32_S': bytes.push(OP.MISC_PREFIX, OP.SAT_I32_TRUNC_SAT_F32_S); break;
            case 'I32_TRUNC_SAT_F32_U': bytes.push(OP.MISC_PREFIX, OP.SAT_I32_TRUNC_SAT_F32_U); break;
            case 'I32_TRUNC_SAT_F64_S': bytes.push(OP.MISC_PREFIX, OP.SAT_I32_TRUNC_SAT_F64_S); break;
            case 'I32_TRUNC_SAT_F64_U': bytes.push(OP.MISC_PREFIX, OP.SAT_I32_TRUNC_SAT_F64_U); break;
            case 'I64_TRUNC_SAT_F32_S': bytes.push(OP.MISC_PREFIX, OP.SAT_I64_TRUNC_SAT_F32_S); break;
            case 'I64_TRUNC_SAT_F32_U': bytes.push(OP.MISC_PREFIX, OP.SAT_I64_TRUNC_SAT_F32_U); break;
            case 'I64_TRUNC_SAT_F64_S': bytes.push(OP.MISC_PREFIX, OP.SAT_I64_TRUNC_SAT_F64_S); break;
            case 'I64_TRUNC_SAT_F64_U': bytes.push(OP.MISC_PREFIX, OP.SAT_I64_TRUNC_SAT_F64_U); break;

            case 'REF_NULL': bytes.push(OP.REF_NULL, refTypeToOp(instr.type)); break;
            case 'REF_IS_NULL': bytes.push(OP.REF_IS_NULL); break;
            case 'REF_FUNC': bytes.push(OP.REF_FUNC, ...encodeLEB128(instr.index)); break;

            case 'CALL_BY_NAME':
            case 'REF_FUNC_BY_NAME':
                throw new Error(`${instr.op} debe ser resuelto antes de emitir bytecode`);
            default:
                throw new Error(`Opcode IR desconocido: ${(instr as any).op}`);
        }
    }
    return bytes;
}
